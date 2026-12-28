/**
 * Wish history — saving pulls, pity and 50/50 results, and UIGF export. All logic lives here.
 * No HTTP (req/res) and no MCP types.
 *
 * Pulls are fetched from HoYoverse by the player's own desktop app; this API never sees the wish
 * link or its authkey, and must never accept one. Who owns a history, and who may read it, is
 * decided by the players feature.
 */
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../../lib/errors.js';
import { omitKeys } from '../../lib/objects.js';
import { paginate } from '../../lib/paginate.js';
import { findCharacterByExactName, findCharacterByGameId } from '../characters/service.js';
import { findWeaponByExactName, findWeaponByGameId } from '../weapons/service.js';
import { ensurePlayer, findOwned, findReadable, markSynced, onlyUid, serverOf } from '../players/service.js';
import { BANNERS, GACHA_TYPES, bannerOf, walkBanner } from './pity.js';
import * as store from './store.js';

export const FEATURE = 'wishes'; // the players feature's sharing switch
export const MAX_BATCH = 500;
export const MAX_PULLS = 50_000; // per UID
export const MAX_PAGE = 200;

const FIRST_CHARACTER_ID = 10_000_000; // game IDs: characters 10000002+, weapons 5 digits
const MAX_PULL_ID = 2n ** 63n - 1n;    // Postgres bigint
const GAME_LAUNCH = '2020-09-15';
const DAY_MS = 24 * 60 * 60 * 1000;

// ── Input ─────────────────────────────────────────────────────────────────────

/** The game and UIGF send numbers as strings, and '' for "unknown". */
const intLike = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const blankable = (schema) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());

/** 'YYYY-MM-DD HH:MM:SS', a real date the game could have written. */
const serverTime = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/, 'must look like 2026-12-25 18:00:00').refine((s) => {
   const ms = Date.parse(`${s.replace(' ', 'T')}Z`);
   return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(s.slice(0, 10))
      && s >= GAME_LAUNCH && ms < Date.now() + DAY_MS;
}, 'is not a possible wish date');

/** One pull, named as in HoYoverse's wish history and UIGF files. Other fields are ignored. */
const pullSchema = z.object({
   id: z.string().regex(/^\d{1,19}$/, 'must be the numeric pull ID, as a string').refine((s) => BigInt(s) <= MAX_PULL_ID, 'is too large'),
   uid: blankable(z.coerce.string()),
   gacha_type: intLike.refine((t) => GACHA_TYPES.includes(t), `must be one of ${GACHA_TYPES.join(', ')}`),
   time: serverTime,
   name: blankable(z.string().trim().min(1).max(100)),
   item_id: blankable(intLike.refine((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31, 'is not an item ID')),
   item_type: blankable(z.string().max(40)),
   rank_type: blankable(intLike.refine((n) => n >= 3 && n <= 5, 'must be 3, 4 or 5')),
   imported: z.boolean().optional(),
});

const syncSchema = z.object({
   uid: z.union([z.string(), z.number()]),
   create: z.boolean().optional(),
   pulls: z.array(pullSchema).max(MAX_BATCH, `at most ${MAX_BATCH} pulls at a time`),
});

const querySchema = z.object({
   banner: z.enum(Object.keys(BANNERS)).optional(),
   rarity: intLike.refine((n) => n >= 3 && n <= 5, 'must be 3, 4 or 5').optional(),
   limit: intLike.refine((n) => n >= 1 && n <= MAX_PAGE, `must be 1 to ${MAX_PAGE}`).default(50),
   offset: intLike.default(0),
});

function parse(schema, input) {
   const r = schema.safeParse(input ?? {});
   if (r.success) return r.data;
   const [issue] = r.error.issues;
   throw new ValidationError(`${issue.path.join('.') || 'request'}: ${issue.message}`);
}

// ── Items ─────────────────────────────────────────────────────────────────────

/** Our record for a pulled item, by ID if known, else by exact name. Null when newer than our data. */
async function findItem({ itemId, itemName }) {
   if (itemId) {
      const byId = itemId >= FIRST_CHARACTER_ID ? await findCharacterByGameId(itemId) : await findWeaponByGameId(itemId);
      if (byId) return { type: itemId >= FIRST_CHARACTER_ID ? 'character' : 'weapon', ...byId };
   }
   if (!itemName) return null;
   const character = await findCharacterByExactName(itemName);
   if (character) return { type: 'character', ...character };
   const weapon = await findWeaponByExactName(itemName);
   return weapon ? { type: 'weapon', ...weapon } : null;
}

/** A validated pull → its row. Our own record wins, so names are English whatever language was sent. */
async function toRow(p, index) {
   const item = await findItem({ itemId: p.item_id, itemName: p.name });
   const itemName = item?.data.name ?? p.name;
   const rarity = item?.data.rarity ?? p.rank_type;
   if (!itemName || !rarity) {
      throw new ValidationError(`pulls.${index}: unknown item, so it needs both name and rank_type`);
   }
   const type = p.item_type?.toLowerCase();
   return {
      pullId: BigInt(p.id),
      gachaType: p.gacha_type,
      rarity,
      itemId: Number(item?.data.id ?? p.item_id) || null,
      itemType: item?.type ?? (type === 'character' || type === 'weapon' ? type : null),
      itemName,
      time: p.time,
      imported: p.imported ?? false,
   };
}

async function toItem(row) {
   const item = await findItem(row);
   return {
      key: item?.slug ?? null,
      type: item?.type ?? row.itemType,
      name: row.itemName,
      rarity: row.rarity,
      img: item?.data.img?.icon ?? null,
   };
}

// ── Sync ──────────────────────────────────────────────────────────────────────

/** Newest saved pull ID per gacha_type, so an app on a new PC knows where to stop fetching. */
function latestIds(rows) {
   const latest = {};
   for (const r of rows) latest[r.gachaType] = String(r.pullId); // oldest first: the last one stays
   return latest;
}

/**
 * Saves a batch of pulls. Repeating a batch is harmless. An empty batch is allowed: it returns
 * `latest` before the first fetch.
 * @param {string} key - the player's private key
 * @param {{ uid: string, create?: boolean, pulls: object[] }} input
 */
export async function syncPulls(key, input) {
   const { uid, create, pulls } = parse(syncSchema, input);
   const stranger = pulls.findIndex((p) => p.uid !== undefined && p.uid !== String(uid).trim());
   if (stranger !== -1) throw new ValidationError(`pulls.${stranger}: belongs to a different UID`);
   const rows = await Promise.all(pulls.map(toRow));

   const player = await ensurePlayer(key, uid, { create });
   if (await store.countPulls(player.id) + rows.length > MAX_PULLS) {
      throw new ValidationError(`A history can hold at most ${MAX_PULLS} pulls.`);
   }
   const added = await store.insertPulls(player.id, rows);
   await markSynced(player.id);
   const saved = await store.listPulls(player.id);
   return { uid: player.uid, received: rows.length, added, total: saved.length, latest: latestIds(saved) };
}

// ── Reading ───────────────────────────────────────────────────────────────────

/** A player's pulls walked per banner: [{ banner, rows, walk }]. */
async function loadBanners(playerId) {
   const byBanner = Map.groupBy(await store.listPulls(playerId), (r) => bannerOf(r.gachaType));
   return Object.keys(BANNERS).map((banner) => {
      const rows = byBanner.get(banner) ?? [];
      return { banner, rows, walk: walkBanner(banner, rows) };
   });
}

async function toBannerSummary({ banner, rows, walk }) {
   // A minimum would drag the average down, so the first 5★ is left out of it
   const exact = walk.five_stars.filter((f) => !f.at_least);
   const results = (result) => walk.five_stars.filter((f) => f.result === result).length;
   return {
      total: rows.length,
      pity: walk.pity,
      at_least: walk.at_least,
      hard_pity: BANNERS[banner].hard_pity,
      pity_4: walk.pity_4,
      guaranteed: walk.guaranteed,
      average_5: exact.length ? Math.round((exact.reduce((n, f) => n + f.pulls, 0) / exact.length) * 10) / 10 : null,
      won: BANNERS[banner].featured ? results('won') : null,
      lost: BANNERS[banner].featured ? results('lost') : null,
      five_stars: (await Promise.all(walk.five_stars.map(async (f) => ({
         ...(await toItem(f.pull)), time: f.pull.time, pulls: f.pulls, at_least: f.at_least, result: f.result,
      })))).reverse(),
   };
}

/**
 * Pity, guarantee and 5★ history per banner.
 * @param {string|object|undefined} key - private key, or an app's access; without one, only a public history can be read
 */
export async function getWishes(key, uid) {
   const { player, owner } = await findReadable(key, uid, FEATURE);
   const banners = await loadBanners(player.id);
   return {
      uid: player.uid,
      server: serverOf(player.uid).server,
      utc_offset: player.utcOffset,
      owner,
      synced_at: player.syncedAt?.toISOString() ?? null,
      total: banners.reduce((n, b) => n + b.rows.length, 0),
      banners: Object.fromEntries(await Promise.all(banners.map(async (b) => [b.banner, await toBannerSummary(b)]))),
   };
}

/**
 * Pulls, newest first. `pulls` on a 4★ or 5★ is how many it took.
 * @param {{ banner?: string, rarity?: number|string, limit?: number|string, offset?: number|string }} query
 */
export async function getPulls(key, uid, query) {
   const { banner, rarity, limit, offset } = parse(querySchema, query);
   const { player, owner } = await findReadable(key, uid, FEATURE);
   const all = (await loadBanners(player.id))
      .filter((b) => !banner || b.banner === banner)
      .flatMap((b) => b.rows.map((row) => ({ row, banner: b.banner, pulls: b.walk.counts.get(row) ?? null })))
      .filter(({ row }) => !rarity || row.rarity === rarity)
      .sort((a, b) => (a.row.time === b.row.time
         ? (a.row.pullId < b.row.pullId ? 1 : -1)
         : (a.row.time < b.row.time ? 1 : -1)));
   const page = paginate(all, { limit, offset });
   return {
      uid: player.uid,
      owner,
      ...page,
      items: await Promise.all(page.items.map(async (p) => ({
         id: String(p.row.pullId), banner: p.banner, ...(await toItem(p.row)), time: p.row.time, pulls: p.pulls,
      }))),
   };
}

// ── For AI apps ───────────────────────────────────────────────────────────────

export const BRIEF_FIVE_STARS = 20; // per banner; a long history would flood the model

/**
 * An item without its image. A name we don't know is whatever was uploaded, so in someone else's history
 * it could be text aimed at the model: leave it out.
 */
const brief = (item, owner) => ({ ...omitKeys(item, ['img', 'id']), ...(!item.key && !owner && { name: 'Unknown item' }) });

/** Runs a read for the named UID, or for the caller's only one. */
async function readFor(who, uid, read) {
   try {
      return await read(uid ?? await onlyUid(who));
   } catch (err) {
      if (!(err instanceof NotFoundError) || who) throw err;
      throw new NotFoundError(`${err.message} If it is the player's own UID, call again without uid so they can connect their wishes.`);
   }
}

/** getWishes(), short enough for a model. `who`: an app's access, or null. */
export const getWishesBrief = (who, uid) => readFor(who, uid, async (id) => {
   const wishes = await getWishes(who, id);
   return {
      ...wishes,
      banners: Object.fromEntries(Object.entries(wishes.banners).filter(([, b]) => b.total).map(([name, b]) => [name, {
         ...b,
         five_star_total: b.five_stars.length,
         five_stars: b.five_stars.slice(0, BRIEF_FIVE_STARS).map((f) => brief(f, wishes.owner)),
      }])),
   };
});

/** getPulls(), without images and IDs. */
export const getPullsBrief = (who, uid, query) => readFor(who, uid, async (id) => {
   const page = await getPulls(who, id, query);
   return { ...page, items: page.items.map((p) => brief(p, page.owner)) };
});

const UIGF_TYPE = { 400: 301 }; // UIGF groups the two character banners, which share pity
const ITEM_TYPE = { character: 'Character', weapon: 'Weapon' };

/** The whole history as a UIGF 4.2 file (https://uigf.org/en/standards/uigf.html). Owner only. */
export async function exportUigf(key, uid, { now = Date.now() } = {}) {
   const player = await findOwned(key, uid);
   const rows = await store.listPulls(player.id);
   return {
      info: { export_timestamp: Math.floor(now / 1000), export_app: 'traveler.moe', export_app_version: '1.0', version: 'v4.2' },
      hk4e: [{
         uid: player.uid,
         timezone: player.utcOffset,
         lang: 'en-us',
         list: await Promise.all(rows.map(async (r) => ({
            uigf_gacha_type: String(UIGF_TYPE[r.gachaType] ?? r.gachaType),
            gacha_type: String(r.gachaType),
            item_id: String(r.itemId ?? (await findItem(r))?.data.id ?? ''),
            count: '1',
            time: r.time,
            name: r.itemName,
            item_type: ITEM_TYPE[r.itemType] ?? '',
            rank_type: String(r.rarity),
            id: String(r.pullId),
         }))),
      }],
   };
}
