/**
 * Rules for talking to data sources (yatta.moe, Enka.Network, the Fandom wiki).
 * Every script imports these instead of rolling its own.
 */

/**
 * One honest User-Agent for every request the scripts make: names the project and where to find
 * it. Never a browser string — sources should be able to see (and rate-limit or contact) us.
 */
export const USER_AGENT = 'genshin-api-sync/1.0 (+https://github.com/devesh-anand/genshin-api)';

/**
 * Only live content is ever added (see CLAUDE.md, "Content rules"). yatta gives characters a
 * `release` time in Unix seconds; a character counts as released only when that is present and
 * in the past. Missing or future → not released, never "probably fine".
 * @param {{ release?: number } | null | undefined} item - a yatta avatar (list entry or detail)
 * @param {number} [now] - ms since epoch
 */
export function isReleased(item, now = Date.now()) {
   const release = Number(item?.release);
   return Number.isFinite(release) && release > 0 && release * 1000 <= now;
}

/**
 * When a wiki page's infobox says its subject was released. yatta has no release time for weapons,
 * so this is the only date to check. The wiki writes `releaseDate` as a day ("2026-12-31") or with
 * a time ("2025-09-10 11:00:00 GMT+8"). A bare day counts from 11:00 GMT+8, when patches go live.
 * @param {string | null | undefined} wikitext - the page's source
 * @returns {number | null} ms since epoch; null when there is no date in one of those two forms
 */
export function wikiReleaseTime(wikitext) {
   const value = String(wikitext ?? '').match(/^\s*\|\s*releaseDate\s*=[ \t]*(.*)$/m)?.[1]
      .replace(/<!--.*?-->/g, '').trim();
   const parts = value?.match(/^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}:\d{2}) GMT([+-])(\d{1,2}))?$/);
   if (!parts) return null;
   const [, day, time = '11:00:00', sign = '+', hours = '8'] = parts;
   const ms = Date.parse(`${day}T${time}${sign}${hours.padStart(2, '0')}:00`);
   return Number.isNaN(ms) ? null : ms;
}

/**
 * isReleased() for content whose only date is on the wiki. Same rule: a missing or unreadable date
 * means not released, and so does the wiki's own {{Upcoming}} banner, whatever the date says.
 */
export function isReleasedOnWiki(wikitext, now = Date.now()) {
   if (/\{\{\s*Upcoming\b/i.test(wikitext ?? '')) return false;
   const time = wikiReleaseTime(wikitext);
   return time !== null && time <= now;
}
