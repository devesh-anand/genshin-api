/**
 * Players — who owns saved data for a UID, and who may see it. All logic lives here.
 * No HTTP (req/res) and no MCP types.
 *
 * There are no accounts. The desktop app creates a random private key; whoever holds it can read,
 * change and delete what was saved under it. Only its hash is stored. The UID on a row is just a
 * label until the player proves it is theirs by putting a code in their in-game signature. Proof is
 * required before anything can be made public, and each feature is shared separately, off by default.
 */
import { createHash, randomBytes, randomInt } from 'crypto';
import { NotFoundError, UnauthorizedError, ValidationError } from '../../lib/errors.js';
import { getShowcase, parseUid } from '../showcase/service.js';
import * as oauth from '../oauth/service.js';
import * as store from './store.js';

/** Features a player can make public. New ones start private for everyone. */
export const SHAREABLE = ['wishes'];
export const MAX_UIDS_PER_KEY = 10;
export const CODE_TTL_MS = 24 * 60 * 60 * 1000;

const KEY_BYTES = 32;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
const CODE_LENGTH = 8;

const REGIONS = {
   6: { server: 'america', utcOffset: -5 },
   7: { server: 'europe', utcOffset: 1 },
   8: { server: 'asia', utcOffset: 8 },
   9: { server: 'tw_hk_mo', utcOffset: 8 },
};

/** Game server from a UID. The ninth digit from the right names it (10-digit UIDs add a prefix). */
export function serverOf(uid) {
   return REGIONS[uid.at(-9)] ?? { server: 'china', utcOffset: 8 };
}

export const createKey = () => randomBytes(KEY_BYTES).toString('base64url');

/** @throws {UnauthorizedError} when the key is missing or malformed */
function hashKey(key) {
   if (!key) throw new UnauthorizedError('A private key is required.');
   if (!KEY_RE.test(key)) throw new UnauthorizedError('That private key is not valid.');
   return createHash('sha256').update(key).digest('hex');
}

/**
 * Reads also accept the access a player gave an app (oauth findAccess) in place of the key. Everything
 * else hashes a key, so an app can never change, share, reset or delete.
 * @param {string|{ keyHash: string, features: string[] }} who
 */
const readerHash = (who) => who?.keyHash ?? hashKey(who);

const unknownKey = () => new UnauthorizedError('This private link no longer works. It may have been reset or its data deleted.');
const notFound = () => new NotFoundError('Nothing is shared for this UID.');

/** What the owner sees about one of their UIDs. */
function toOwnerView(row) {
   return {
      uid: row.uid,
      server: serverOf(row.uid).server,
      synced_at: row.syncedAt?.toISOString() ?? null,
      verified: row.verifiedAt !== null,
      sharing: Object.fromEntries(SHAREABLE.map((f) => [f, row.sharing.includes(f)])),
   };
}

/** The caller's row for a UID. @throws {UnauthorizedError} unknown key · {NotFoundError} UID not under it */
async function requireOwned(key, uid) {
   const keyHash = hashKey(key);
   const id = parseUid(uid);
   const row = await store.findByKey(keyHash, id);
   if (row) return row;
   if (await store.countByKey(keyHash) === 0) throw unknownKey();
   throw new NotFoundError('That UID is not saved under this private link.');
}

/** Every UID saved under a key. @throws {UnauthorizedError} unknown key */
export async function listPlayers(who) {
   const rows = await store.listByKey(readerHash(who));
   if (!rows.length) throw unknownKey();
   return { players: rows.map(toOwnerView) };
}

/**
 * The row to save data under, creating it if needed. A key nobody has used is refused unless the
 * caller says it is new: otherwise an app still holding a reset key would quietly start a second copy.
 * @param {string} key
 * @param {string|number} uid
 * @param {{ create?: boolean }} [opts] - the key was just made
 */
export async function ensurePlayer(key, uid, { create = false } = {}) {
   const keyHash = hashKey(key);
   const id = parseUid(uid);
   const existing = await store.findByKey(keyHash, id);
   if (existing) return existing;
   const used = await store.countByKey(keyHash);
   if (used === 0 && !create) throw unknownKey();
   if (used >= MAX_UIDS_PER_KEY) throw new ValidationError(`One private link can hold at most ${MAX_UIDS_PER_KEY} UIDs.`);
   return store.insertPlayer({ keyHash, uid: id, utcOffset: serverOf(id).utcOffset });
}

export const markSynced = (playerId, at = new Date()) => store.updatePlayer(playerId, { syncedAt: at });

/**
 * The row whose `feature` data the caller may read: their own, or else the public one.
 * Unshared and unknown UIDs give the same error, so a UID's presence is never revealed.
 * @returns {Promise<{ player: object, owner: boolean }>}
 */
export async function findReadable(who, uid, feature) {
   const id = parseUid(uid);
   if (who && (who.features?.includes(feature) ?? true)) {
      const own = await store.findByKey(readerHash(who), id);
      if (own) return { player: own, owner: true };
   }
   const shared = await store.findVerified(id);
   if (!shared?.sharing.includes(feature)) throw notFound();
   return { player: shared, owner: false };
}

/** The UID to use when the caller named none. @throws {ValidationError} several are saved */
export async function onlyUid(who) {
   const { players } = await listPlayers(who);
   if (players.length > 1) {
      throw new ValidationError(`Several UIDs are saved. Pass one: ${players.map((p) => `${p.uid} (${p.server})`).join(', ')}.`);
   }
   return players[0].uid;
}

/** The caller's own row, for owner-only reads such as exports. */
export const findOwned = (key, uid) => requireOwned(key, uid);

/** Public profile: which features this UID shares. @throws {NotFoundError} when none */
export async function getPublicPlayer(uid) {
   const row = await store.findVerified(parseUid(uid));
   const shared = SHAREABLE.filter((f) => row?.sharing.includes(f));
   if (!shared.length) throw notFound();
   return { uid: row.uid, server: serverOf(row.uid).server, shared };
}

/** Swaps the key for a new one; the old link and every connected app stop working at once. */
export async function resetKey(key) {
   await oauth.disconnectAll(hashKey(key)); // first: a failure in between must not leave an app connected
   const next = createKey();
   if (await store.replaceKey(hashKey(key), hashKey(next)) === 0) throw unknownKey();
   return { key: next };
}

/** Deletes a UID and everything saved for it. */
export async function removePlayer(key, uid) {
   const row = await requireOwned(key, uid);
   await store.deletePlayer(row.keyHash, row.uid);
   // The same key may start again later; an app connected to the deleted data must not come back with it
   if (await store.countByKey(row.keyHash) === 0) await oauth.disconnectAll(row.keyHash);
}

// ── Connected apps ────────────────────────────────────────────────────────────

/** The hash of a key that has something saved. @throws {UnauthorizedError} */
async function requireKnown(key) {
   const keyHash = hashKey(key);
   if (await store.countByKey(keyHash) === 0) throw unknownKey();
   return keyHash;
}

/** Lets an app read this player's data. @param {object} request - what the app opened the approval page with */
export const connectApp = async (key, request) => oauth.approve(await requireKnown(key), request);
export const listApps = async (key) => ({ apps: await oauth.listConnections(await requireKnown(key)) });
export const disconnectApp = async (key, id) => oauth.disconnect(await requireKnown(key), id);

/** Step 1 of proving a UID: a code for the player to put in their in-game signature. */
export async function startVerification(key, uid, { now = Date.now() } = {}) {
   const row = await requireOwned(key, uid);
   if (row.verifiedAt) return { verified: true };
   // Keep an unexpired code: the player may already have typed it into the game.
   if (row.verifyCode && row.verifyExpiresAt.getTime() > now) {
      return { verified: false, code: row.verifyCode, expires_at: row.verifyExpiresAt.toISOString() };
   }
   const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
   const expires = new Date(now + CODE_TTL_MS);
   await store.updatePlayer(row.id, { verifyCode: code, verifyExpiresAt: expires });
   return { verified: false, code, expires_at: expires.toISOString() };
}

/**
 * Step 2: look for the code in the signature (via Enka.Network, which refreshes every minute or so).
 * Not there yet is a normal answer, not an error.
 * @param {{ lookup?: typeof getShowcase, now?: number }} [opts] - tests inject both
 */
export async function checkVerification(key, uid, { lookup = getShowcase, now = Date.now() } = {}) {
   const row = await requireOwned(key, uid);
   if (row.verifiedAt) return { verified: true };
   if (!row.verifyCode || row.verifyExpiresAt.getTime() <= now) {
      throw new ValidationError('That code has expired. Start again to get a new one.');
   }
   const { player, cached_until } = await lookup(row.uid);
   if (!player.signature.toLowerCase().includes(row.verifyCode)) {
      return { verified: false, signature: player.signature, check_again_at: cached_until };
   }
   await store.markVerified(row.id, row.uid, new Date(now));
   return { verified: true };
}

/**
 * Turns public sharing on or off per feature, e.g. { wishes: true }. Features left out don't change.
 * @throws {ValidationError} unknown feature, or sharing a UID that isn't verified
 */
export async function setSharing(key, uid, changes) {
   const entries = Object.entries(changes ?? {});
   if (!entries.length || entries.some(([f, on]) => !SHAREABLE.includes(f) || typeof on !== 'boolean')) {
      throw new ValidationError(`Send true or false for: ${SHAREABLE.join(', ')}.`);
   }
   const row = await requireOwned(key, uid);
   if (!row.verifiedAt && entries.some(([, on]) => on)) {
      throw new ValidationError('Prove this UID is yours before making anything public.');
   }
   const next = { ...toOwnerView(row).sharing, ...Object.fromEntries(entries) };
   return toOwnerView(await store.updatePlayer(row.id, { sharing: SHAREABLE.filter((f) => next[f]) }));
}
