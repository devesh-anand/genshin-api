/**
 * Timeline: when banners, events and endgame cycles start and end — all logic lives here.
 *
 * The game gives most times as a wall clock that each server reads in its own time zone, so one event
 * ends 13 hours later in America than in Asia. Results therefore carry one moment per server.
 */
import { loadTimeline } from './store.js';
import { findCharacterByExactName, toSearchResult as characterResult } from '../characters/service.js';
import { findWeaponByExactName, toSearchResult as weaponResult } from '../weapons/service.js';
import { ValidationError } from '../../lib/errors.js';

/** Game servers → UTC offset in hours. No daylight saving. TW/HK/Macao runs on Asia's clock. */
export const SERVERS = { asia: 8, europe: 1, america: -5 };

export const KINDS = [
   'character-wish', 'weapon-wish', 'chronicled-wish', 'other-wish', 'event', 'web-event', 'endgame', 'battle-pass', 'miliastra',
];

const HOUR = 3600000;

/** "2027-01-05 17:59:59" is that time on each server; with an offset it is one moment everywhere. */
export function toInstants(time) {
   const [, day, clock, offset] = /^(\S+) (\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})?$/.exec(time);
   const ms = Date.parse(`${day}T${clock}${offset ?? 'Z'}`);
   return Object.fromEntries(Object.entries(SERVERS).map(([server, hours]) =>
      [server, new Date(offset ? ms : ms - hours * HOUR).toISOString()]));
}

const RECURRING = [
   { key: 'spiral-abyss', name: 'Spiral Abyss', day: 16 },
   { key: 'imaginarium-theater', name: 'Imaginarium Theater', day: 1 },
];

/** Cycles that restart at 04:00 on a fixed day of the month: from the one running at `since` to the next one. */
export function recurringEntries(now = Date.now(), since = now) {
   const today = new Date(now);
   const from = new Date(since);
   const monthsBack = (today.getUTCFullYear() - from.getUTCFullYear()) * 12 + today.getUTCMonth() - from.getUTCMonth();
   const start = (day, month) => `${new Date(Date.UTC(today.getUTCFullYear(), month, day)).toISOString().slice(0, 10)} 04:00:00`;
   const end = (day, month) => `${new Date(Date.UTC(today.getUTCFullYear(), month, day)).toISOString().slice(0, 10)} 03:59:59`;
   return RECURRING.flatMap(({ key, name, day }) => {
      // The cycle running today began last month if its day hasn't come yet
      const next = today.getUTCMonth() + (today.getUTCDate() < day ? 0 : 1);
      const first = today.getUTCMonth() - monthsBack - (from.getUTCDate() < day ? 1 : 0);
      return Array.from({ length: next - first + 1 }, (_, i) => first + i).map((month) => ({
         key: `${key}-${start(day, month).slice(0, 10)}`, name, kind: 'endgame',
         start: start(day, month), end: end(day, month + 1), url: null,
      }));
   });
}

/** Featured names → records. A brand-new character may not be in our data yet: then only the name. */
async function resolveFeatured({ type, name, rarity }) {
   const isCharacter = type === 'character';
   const found = await (isCharacter ? findCharacterByExactName : findWeaponByExactName)(name);
   const record = found && (isCharacter ? characterResult : weaponResult)(found);
   return {
      type, key: record?.key ?? null, name: record?.name ?? name, rarity,
      ...(isCharacter && { element: record?.vision ?? null }),
      img: record?.img ?? null,
      ...(isCharacter && { art: found?.data.img?.banner ?? null }),
   };
}

/**
 * Everything on the timeline, earliest first.
 * @param {{ kind?: string }} [opts]
 * @param {number} [now] - ms since epoch
 * @returns {Promise<{ updated_at: string, servers: object, versions: object[], entries: object[] }>}
 *   starts_at / ends_at are ISO times keyed by server
 * @throws {ValidationError} unknown kind
 */
export async function getTimeline({ kind } = {}, now = Date.now()) {
   if (kind !== undefined && !KINDS.includes(kind)) {
      throw new ValidationError(`Unknown kind. Use one of: ${KINDS.join(', ')}.`);
   }
   const data = await loadTimeline();
   const since = Date.parse(toInstants(data.versions[0].start).asia);
   const entries = await Promise.all(
      [...data.entries, ...recurringEntries(now, since)]
         .filter((e) => !kind || e.kind === kind)
         .sort((a, b) => a.start.localeCompare(b.start) || a.key.localeCompare(b.key))
         .map(async ({ start, end, featured, flagship, noticed, url, ...e }) => ({
            ...e,
            flagship: Boolean(flagship),
            starts_at: toInstants(start),
            ends_at: toInstants(end),
            featured: await Promise.all((featured ?? []).map(resolveFeatured)),
            url,
         })),
   );
   return {
      updated_at: data.updated_at,
      servers: SERVERS,
      versions: data.versions.map(({ start, ...v }) => ({ ...v, starts_at: toInstants(start).asia })),
      entries,
   };
}

const DAY = 24 * HOUR;

/** "3d 7h", "5h 12m" */
export function duration(ms) {
   const [big, small, units] = ms >= DAY
      ? [ms / DAY, (ms % DAY) / HOUR, 'dh']
      : [ms / HOUR, (ms % HOUR) / 60000, 'hm'];
   return `${Math.floor(big)}${units[0]} ${Math.floor(small)}${units[1]}`;
}

/**
 * What is on now and next, for one server. Compact, for models.
 * @param {{ server?: keyof SERVERS, kind?: string }} [opts]
 */
export async function getSchedule({ server = 'asia', kind } = {}, now = Date.now()) {
   const { updated_at, versions, entries } = await getTimeline({ kind }, now);
   const rows = entries.map((e) => {
      const start = Date.parse(e.starts_at[server]);
      const end = Date.parse(e.ends_at[server]);
      return {
         start, end,
         row: {
            name: e.name, kind: e.kind, starts_at: e.starts_at[server], ends_at: e.ends_at[server],
            ...(start > now ? { starts_in: duration(start - now) } : { ends_in: duration(end - now) }),
            ...(e.featured.length > 0 && { featured: e.featured.map(({ key, name, rarity }) => ({ key, name, rarity })) }),
         },
      };
   }).filter((e) => e.end > now);
   return {
      server, now: new Date(now).toISOString(), version: versions.at(-1)?.version ?? null, dates_updated_at: updated_at,
      current: rows.filter((e) => e.start <= now).sort((a, b) => a.end - b.end).map((e) => e.row),
      upcoming: rows.filter((e) => e.start > now).sort((a, b) => a.start - b.start).map((e) => e.row),
   };
}
