import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../../lib/nameResolver.js';
import { findCharacterByExactName } from '../characters/service.js';
import { findWeaponByExactName, getWeapon } from '../weapons/service.js';
import { getCharacter } from '../characters/service.js';
import { FEATURED, STANDARD, wasFeatured } from './pool.js';
import { BANNERS, walkBanner } from './pity.js';

const T = '2026-06-01 12:00:00';
const three = (n) => Array.from({ length: n }, () => ({ rarity: 3, itemName: 'Cool Steel', time: T }));
const four = () => ({ rarity: 4, itemName: 'Bennett', time: T });
const five = (itemName, time = T) => ({ rarity: 5, itemName, time });

describe('wishes: standard pool', () => {
   it('every name is a real 5★ whose slug matches its name', async () => {
      for (const [kind, get] of [['character', getCharacter], ['weapon', getWeapon]]) {
         const names = new Set([...STANDARD[kind], ...FEATURED[kind].map(([n]) => n)]);
         for (const n of names) {
            const data = await get(n);
            assert.equal(data?.rarity, 5, n);
            assert.equal(slugify(data.name), n);
            assert.ok(STANDARD[kind].includes(n), `${n} is featured but not standard`);
         }
      }
   });

   it('feature windows are ordered dates', () => {
      for (const [n, from, to] of [...FEATURED.character, ...FEATURED.weapon]) assert.ok(from < to, n);
   });

   it('a standard item counts as featured only on its own banner', () => {
      assert.equal(wasFeatured('character', 'keqing', '2021-02-20 00:00:00'), true);
      assert.equal(wasFeatured('character', 'keqing', '2021-03-10 00:00:00'), false);
      assert.equal(wasFeatured('character', 'hu-tao', T), true);
      assert.equal(wasFeatured('weapon', 'skyward-spine', T), false);
   });

   it('exact-name lookup never guesses', async () => {
      assert.equal((await findCharacterByExactName('Hu Tao')).slug, 'hu-tao');
      assert.equal(await findCharacterByExactName('Hu'), null);
      assert.equal((await findWeaponByExactName("Amos' Bow")).slug, 'amos-bow');
   });
});

describe('wishes: pity', () => {
   it('an empty banner knows nothing', () => {
      const w = walkBanner('character', []);
      assert.deepEqual([w.pity, w.at_least, w.guaranteed, w.five_stars.length], [0, true, null, 0]);
   });

   it('counts reset on a 5★, and counts before the first one are minimums', () => {
      const w = walkBanner('character', [...three(60), five('Nahida'), ...three(43), five('Hu Tao'), ...three(5)]);
      assert.deepEqual(w.five_stars.map((f) => [f.pulls, f.at_least]), [[61, true], [44, false]]);
      assert.deepEqual([w.pity, w.at_least], [5, false]);
   });

   it('walks 50/50s: first unknown, then won, lost, guaranteed, won', () => {
      const w = walkBanner('character', ['Nahida', 'Hu Tao', 'Keqing', 'Furina', 'Xiao'].map((n) => five(n)));
      assert.deepEqual(w.five_stars.map((f) => f.result), [null, 'won', 'lost', 'guaranteed', 'won']);
      assert.equal(w.guaranteed, false);
      assert.equal(walkBanner('character', [five('Qiqi')]).guaranteed, true);
   });

   it('a 5★ does not reset the 4★ count, and a 4★ does not reset the 5★ count', () => {
      const w = walkBanner('standard', [four(), ...three(3), five('Jean'), ...three(2)]);
      assert.equal(w.pity_4, 6);
      assert.equal(walkBanner('standard', [...three(2), four()]).pity, 3);
   });

   it('banners without a featured item have no results', () => {
      for (const b of Object.keys(BANNERS).filter((k) => !BANNERS[k].featured)) {
         const w = walkBanner(b, [five('Jean'), five('Diluc')]);
         assert.equal(w.guaranteed, null, b);
         assert.ok(w.five_stars.every((f) => f.result === null), b);
      }
   });
});
