import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { USER_AGENT, isReleased, isReleasedOnWiki, wikiReleaseTime } from './source.mjs';

const NOW = Date.UTC(2026, 10, 22);
const secs = (ms) => Math.floor(ms / 1000);

describe('isReleased', () => {
   it('accepts a release time in the past (or exactly now)', () => {
      assert.equal(isReleased({ release: secs(NOW) - 86400 }, NOW), true);
      assert.equal(isReleased({ release: secs(NOW) }, NOW), true);
   });

   it('rejects future, missing and junk release times', () => {
      assert.equal(isReleased({ release: secs(NOW) + 3600 }, NOW), false);
      assert.equal(isReleased({}, NOW), false);
      assert.equal(isReleased(null, NOW), false);
      assert.equal(isReleased({ release: 0 }, NOW), false);
      assert.equal(isReleased({ release: 'soon' }, NOW), false);
   });
});

describe('wiki release dates', () => {
   const infobox = (date) => `{{Weapon Infobox\n|type           = Claymore\n|releaseDate    = ${date}\n|quality        = 4\n}}`;

   it('reads both forms the wiki uses', () => {
      assert.equal(wikiReleaseTime(infobox('2026-12-31')), Date.UTC(2026, 11, 31, 3));
      assert.equal(wikiReleaseTime(infobox('2025-09-30 18:00:00 GMT+8')), Date.UTC(2025, 8, 30, 10));
      assert.equal(wikiReleaseTime(infobox('2026-12-31 <!-- event start -->')), Date.UTC(2026, 11, 31, 3));
   });

   it('returns null for a missing, blank or unreadable date', () => {
      for (const text of [undefined, null, '', '{{Weapon Infobox\n|type = Bow\n}}', infobox(''), infobox('TBA'), infobox('December 31, 2026'), infobox('2026-13-45')]) {
         assert.equal(wikiReleaseTime(text), null, String(text));
      }
   });

   it('a weapon is released from its release time on, not before', () => {
      const time = Date.UTC(2026, 11, 31, 3);
      assert.equal(isReleasedOnWiki(infobox('2026-12-31'), time - 1), false);
      assert.equal(isReleasedOnWiki(infobox('2026-12-31'), time), true);
   });

   it('no readable date, or an Upcoming banner, means not released', () => {
      const later = Date.UTC(2027, 5, 1);
      assert.equal(isReleasedOnWiki(undefined, later), false);
      assert.equal(isReleasedOnWiki(infobox('TBA'), later), false);
      assert.equal(isReleasedOnWiki(`{{Stub}}\n{{Upcoming}}\n${infobox('2026-12-31')}`, later), false);
   });
});

describe('User-Agent', () => {
   it('names the project, not a browser', () => {
      assert.match(USER_AGENT, /genshin-api/);
      assert.match(USER_AGENT, /github\.com\/devesh-anand\/genshin-api/);
      assert.doesNotMatch(USER_AGENT, /Mozilla|Chrome|Safari/);
   });

   it('no script sends its own User-Agent string', () => {
      const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
      const files = [...fs.readdirSync(dir).map((f) => path.join(dir, f)), ...fs.readdirSync(path.join(dir, 'lib')).map((f) => path.join(dir, 'lib', f))]
         .filter((f) => f.endsWith('.mjs') && !f.endsWith(`lib${path.sep}source.mjs`));
      for (const f of files) {
         const src = fs.readFileSync(f, 'utf8');
         assert.doesNotMatch(src, /['"]User-Agent['"]\s*:\s*['"`]/, `${path.basename(f)} hard-codes a User-Agent`);
         assert.doesNotMatch(src, /Mozilla\/5\.0/, `${path.basename(f)} sends a browser User-Agent`);
      }
   });
});
