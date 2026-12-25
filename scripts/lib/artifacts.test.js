import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setBonuses } from './artifacts.mjs';

describe('setBonuses', () => {
   it('labels two bonuses 2pc and 4pc, and cleans the text', () => {
      assert.deepEqual(setBonuses({ 2150200: '<color=#FFD780FF>Energy Recharge</color> +20%', 2150201: 'Burst DMG up.' }),
         { '2pc': 'Energy Recharge +20%', '4pc': 'Burst DMG up.' });
   });

   it('labels a single bonus 1pc', () => {
      assert.deepEqual(setBonuses({ 2150110: 'Affected by Electro for 40% less time.' }),
         { '1pc': 'Affected by Electro for 40% less time.' });
   });

   it('rejects missing, empty or extra bonuses', () => {
      for (const bad of [undefined, {}, { 1: 'a', 2: '' }, { 1: 'a', 2: 'b', 3: 'c' }]) {
         assert.throws(() => setBonuses(bad), /unexpected set bonuses/);
      }
   });
});
