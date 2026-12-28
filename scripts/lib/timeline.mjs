/**
 * Parsing for scripts/sync-timeline.mjs: wiki pages and in-game notices → data/timeline.json entries.
 * Pure functions, no network. See docs/data-pipeline.md, "Timeline".
 *
 * Times are what the game writes: a wall clock that each server reads in its own time zone
 * ("2027-01-05 17:59:59"). Moments that are the same everywhere, such as a version going live,
 * carry an offset instead ("2026-12-16 11:00:00+08:00").
 */

const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** The wiki writes "no end date" as a year far in the future. */
const NO_END_YEAR = 2049;
const DAY = 86400000;
/** The longest real event ran 336 days; a mistyped year adds 365. */
const MAX_DAYS = 350;

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const asMs = (time) => Date.parse(`${time.slice(0, 10)}T${time.slice(11, 19)}Z`);

const ENTITIES = { amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—' };
export function decodeEntities(s) {
   return s
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&([a-z]+);/g, (whole, name) => ENTITIES[name] ?? whole);
}

/** `|key = value` pairs of the first {{name}} template on the page, HTML comments dropped. Null if absent. */
export function templateFields(wikitext, name) {
   const text = stripComments(String(wikitext ?? ''));
   const start = text.search(new RegExp(`\\{\\{\\s*${name}\\s*\\n`));
   if (start < 0) return null;
   const end = text.indexOf('\n}}', start);
   const fields = {};
   for (const line of text.slice(start, end < 0 ? undefined : end).split('\n')) {
      const m = /^\s*\|\s*([\w]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) fields[m[1]] = decodeEntities(m[2]);
   }
   return fields;
}

/** An infobox time plus its optional "GMT+8" offset → our format, or null when unset or unreadable. */
export function wikiTime(value, offset) {
   if (!DATE_TIME.test(value ?? '') || Number.isNaN(asMs(value))) return null;
   if (!offset) return value;
   const m = /^(?:GMT|UTC)([+-])(\d{1,2})$/.exec(offset);
   return m ? `${value}${m[1]}${m[2].padStart(2, '0')}:00` : null;
}

const list = (value) => (value ?? '').split(';').map((s) => s.trim()).filter((s) => s && !/^Unknown\b/.test(s));

const WISH_KINDS = { 'Character Event': 'character-wish', 'Weapon Event': 'weapon-wish', Chronicled: 'chronicled-wish' };

/** Who a banner features. A Chronicled Wish has no rate-up group, so all its 5★s count. */
function featured(wikitext) {
   const pool = templateFields(wikitext, 'Wish Pool') ?? {};
   const rateUp = pool.character_5_F || pool.weapon_5_F;
   const pick = (rarity) => {
      const suffix = rateUp ? '_F' : '';
      if (!rateUp && rarity !== 5) return [];
      return ['character', 'weapon'].flatMap((type) =>
         list(pool[`${type}_${rarity}${suffix}`]).map((name) => ({ type, name, rarity })));
   };
   return [...pick(5), ...pick(4)];
}

const officialUrl = (url) => (/^https:\/\/([\w-]+\.)*(hoyoverse|hoyolab)\.com\//.test(url ?? '') ? url : null);
const plainName = (name) => (name ?? '').replace(/\s+(\d{4}-\d{2}-\d{2}|\d+\.\d+)$/, '');
const slug = (title) => title.toLowerCase().replace(/['’"“”().,!:?]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function entry({ title, kind, fields, extra }) {
   const start = wikiTime(fields.time_start, fields.time_start_offset);
   const end = wikiTime(fields.time_end, fields.time_end_offset);
   const name = plainName(fields.name);
   if (!name || !start || !end || asMs(end) <= asMs(start) || Number(end.slice(0, 4)) >= NO_END_YEAR) return null;
   const base = slug(title.replace(/\/.*$/, '') === 'Battle Pass' ? name : title.replace(/\/.*$/, ''));
   return { key: `${base}-${start.slice(0, 10)}`, name, kind, start, end, ...extra, url: officialUrl(fields.link) };
}

/** A banner's wiki page → entry. Null until both of its dates are published. */
export function parseWish(title, wikitext) {
   const fields = templateFields(wikitext, 'Wish');
   if (!fields || fields.duration !== 'event') return null;
   const kind = WISH_KINDS[fields.type] ?? 'other-wish';
   return entry({ title, kind, fields, extra: { featured: featured(wikitext) } });
}

/** Not worth a line on a timeline: character trials, which repeat the banners. Shop rotations are skipped by title. */
const SKIPPED_GROUPS = new Set(['Test Run']);
const EVENT_TYPES = new Set(['In-Game', 'Web']);

/** An event's wiki page → entry. Null for skipped groups and events without an end. */
export function parseEvent(title, wikitext) {
   const fields = templateFields(wikitext, 'Event');
   if (!fields || !EVENT_TYPES.has(fields.type) || fields.time_known !== 'yes') return null;
   const groups = Object.keys(fields).filter((k) => /^group\d*$/.test(k)).map((k) => fields[k]);
   if (groups.some((g) => SKIPPED_GROUPS.has(g)) || title.startsWith('Raiment Collection')) return null;
   const kind =
      fields.type === 'Web' ? 'web-event'
      : groups.includes('Battle Pass') ? 'battle-pass'
      : groups.includes('Stygian Onslaught') ? 'endgame'
      : groups.some((g) => g?.startsWith('Miliastra')) ? 'miliastra'
      : 'event';
   return entry({ title, kind, fields, extra: groups.includes('Flagship') ? { flagship: true } : {} });
}

/** Page titles and start days in the {{Event List}} table. */
export function eventListRows(html) {
   return [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].flatMap(([, row]) => {
      const title = /\[\[(?!File:)([^\]|]+)\|/.exec(row)?.[1];
      const times = /data-sort-value="(\d{4}-\d{2}-\d{2}) [\d:]{7,8}(\d{4}-\d{2}-\d{2}|none)/.exec(row);
      return title && times ? [{ title: decodeEntities(title), start: times[1], end: times[2] === 'none' ? null : times[2] }] : [];
   });
}

// ── In-game notices (yatta's copy) ──────────────────────────────────────────

const NOTICE_WINDOW = new RegExp(
   String.raw`(?:(\d{4}/\d{2}/\d{2} \d{2}:\d{2})|Version (\d+\.\d+) update)\s*[-–—~]\s*(\d{4}/\d{2}/\d{2} \d{2}:\d{2})`);

/**
 * The first "from – to" in a notice. `start` is null when the notice says "After the Version 7.3
 * update", with that version in `version`. Null when there is no such range.
 */
export function noticeWindow(html) {
   const text = decodeEntities(decodeEntities(String(html ?? '')).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
   const m = NOTICE_WINDOW.exec(text);
   if (!m) return null;
   const time = (s, seconds) => `${s.replaceAll('/', '-')}:${seconds}`;
   return { start: m[1] ? time(m[1], '00') : null, version: m[2] ?? null, end: time(m[3], '59') };
}

const letters = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Corrects wiki dates with the game's own notices: the wiki is typed by hand and does get end dates
 * wrong. A notice counts only when its title names the entry and it starts on the same day, since
 * banners and events reuse names. Notices disappear when an event ends, so an entry one has confirmed is
 * marked `noticed` and keeps its saved dates from then on.
 * @param {object[]} entries
 * @param {Record<string, object>} notices - yatta's event.json
 * @param {{ version: string, start: string }[]} versions
 * @param {object[]} [saved] - the entries written last time
 * @returns {{ entries: object[], corrections: string[] }}
 */
export function applyNotices(entries, notices, versions, saved = []) {
   const official = Object.values(notices ?? {}).flatMap((n) => {
      const window = noticeWindow(n.description?.EN);
      if (!window) return [];
      const startDay = (window.start ?? versions.find((v) => v.version === window.version)?.start)?.slice(0, 10);
      return startDay ? [{ title: letters(`${n.name?.EN} ${n.nameFull?.EN}`), startDay, ...window }] : [];
   });
   const confirmed = new Map(saved.filter((e) => e.noticed).map((e) => [e.key, e]));
   const corrections = [];
   const fixed = entries.map((e) => {
      const name = letters(e.name.split(':')[0]);
      const match = official.find((o) => o.startDay === e.start.slice(0, 10) && o.title.includes(name));
      if (!match || asMs(match.end) <= asMs(e.start)) {
         const old = confirmed.get(e.key);
         return old ? { ...e, start: old.start, end: old.end, noticed: true } : e;
      }
      const next = { ...e, noticed: true };
      if (match.start && match.start.slice(0, 16) !== e.start.slice(0, 16)) next.start = match.start;
      if (match.end.slice(0, 16) !== e.end.slice(0, 16)) next.end = match.end;
      for (const side of ['start', 'end']) {
         if (next[side] !== e[side]) corrections.push(`${e.name}: ${side} ${e[side]} → ${next[side]}`);
      }
      return next;
   });
   return { entries: fixed, corrections };
}

/** Problems that should stop a sync rather than reach the site. Empty when fine. */
export function problems(entries) {
   const found = [];
   const seen = new Set();
   for (const e of entries) {
      const days = (asMs(e.end) - asMs(e.start)) / DAY;
      if (days <= 0 || days > MAX_DAYS) found.push(`${e.key}: lasts ${days.toFixed(1)} days`);
      if (seen.has(e.key)) found.push(`${e.key}: listed twice`);
      if (e.kind.endsWith('-wish') && !e.featured?.length) found.push(`${e.key}: a banner that features nobody`);
      seen.add(e.key);
   }
   if (!entries.some((e) => e.kind === 'character-wish')) found.push('no character banner at all');
   return found;
}
