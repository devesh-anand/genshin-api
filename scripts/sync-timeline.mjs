/**
 * Writes data/timeline.json: event and banner dates for the current version and the one before it.
 *
 *   node scripts/sync-timeline.mjs [--dry]
 *
 * Dates come from the Fandom wiki, corrected by the game's own notices (yatta.moe). Only entries
 * whose start and end are both published are written, so an announced banner appears once its dates
 * are out. No images and no R2 keys needed. The file changes only when an entry does.
 * Spiral Abyss and Imaginarium Theater run on fixed days: features/timeline/service.js computes them.
 */
import fs from 'fs/promises';
import path from 'path';
import { DATA_DIR } from '../lib/paths.js';
import { WIKI_API, fetchJSON, sleep } from './lib/discover.mjs';
import { applyNotices, eventListRows, parseEvent, parseWish, problems, templateFields } from './lib/timeline.mjs';

const FILE = path.join(DATA_DIR, 'timeline.json');
const NOTICES = 'https://gi.yatta.moe/assets/data/event.json';
const TITLES_PER_REQUEST = 50; // the wiki's limit
const dry = process.argv.includes('--dry');

async function wiki(params) {
   const res = await fetchJSON(`${WIKI_API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`);
   if (!res || res.error) throw new Error(`Wiki request failed: ${res?.error?.info ?? params.action}`);
   await sleep(300);
   return res;
}

const expand = async (text) => (await wiki({ action: 'expandtemplates', prop: 'wikitext', text })).expandtemplates.wikitext;

/** title → wikitext. Follows redirects; missing pages are left out. */
async function pages(titles) {
   const found = new Map();
   for (let i = 0; i < titles.length; i += TITLES_PER_REQUEST) {
      const { query } = await wiki({
         action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', redirects: '1',
         titles: titles.slice(i, i + TITLES_PER_REQUEST).join('|'),
      });
      for (const p of query.pages) {
         const content = p.revisions?.[0]?.slots?.main?.content;
         if (content) found.set(p.title, content);
      }
   }
   return found;
}

/** Every page that uses {{Wish}}, i.e. every banner there has been. */
async function wishTitles() {
   const titles = [];
   let more = {};
   do {
      const res = await wiki({
         action: 'query', list: 'embeddedin', eititle: 'Template:Wish', einamespace: '0', eilimit: '500', ...more,
      });
      titles.push(...res.query.embeddedin.map((p) => p.title));
      more = res.continue;
   } while (more);
   return titles;
}

async function version(number) {
   const f = templateFields((await pages([`Version/${number}`])).get(`Version/${number}`), 'Version');
   if (!f?.title || !/^\d{4}-\d{2}-\d{2}$/.test(f.date ?? '')) throw new Error(`Can't read the wiki page of version ${number}`);
   return { version: number, name: f.title, start: `${f.date} 11:00:00+08:00`, prev: f.prev };
}

const current = await version((await expand('{{CurrentVersion|version=no}}')).trim());
const previous = await version(current.prev);
const versions = [previous, current].map(({ version, name, start }) => ({ version, name, start }));
const since = previous.start.slice(0, 10);

const banners = (await wishTitles()).filter((t) => {
   const suffix = t.split('/').at(-1);
   return /^\d{4}-/.test(suffix) ? suffix >= since : suffix === current.version;
});
const events = eventListRows(await expand('{{Event List}}')).filter((r) => r.end && r.end >= since).map((r) => r.title);

const parsed = [
   ...[...await pages(banners)].map(([title, text]) => parseWish(title, text)),
   ...[...await pages(events)].map(([title, text]) => parseEvent(title, text)),
].filter(Boolean);

const notices = await fetchJSON(NOTICES);
if (!notices) throw new Error('Failed to fetch the in-game notices');
const { entries, corrections } = applyNotices(parsed, notices, versions);
entries.sort((a, b) => a.start.localeCompare(b.start) || a.key.localeCompare(b.key));

for (const c of corrections) console.log(`  Corrected from the in-game notice: ${c}`);
const bad = problems(entries);
if (bad.length) throw new Error(`Refusing to write the timeline:\n  ${bad.join('\n  ')}`);

const old = await fs.readFile(FILE, 'utf8').then(JSON.parse).catch(() => null);
const same = old && JSON.stringify([old.versions, old.entries]) === JSON.stringify([versions, entries]);
console.log(`  ${entries.length} entries since version ${previous.version}${same ? ', nothing new' : ''}`);
if (!same && !dry) {
   await fs.writeFile(FILE, `${JSON.stringify({ updated_at: new Date().toISOString(), versions, entries }, null, 2)}\n`);
}
