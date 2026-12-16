import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitTalents, talentSlots } from './talents.mjs';

const t = (type, name, skillId) => ({ type, name, skillId });
const names = (list) => list.map((x) => x.name ?? x.from.name);

// Vesna's layout: nameless buttons before the burst, then four passives
const PLACEHOLDERS = {
   0: t(0, 'Attack', 1), 1: t(0, 'Skill', 2), 2: t(0, ''), 3: t(0, ''), 5: t(1, 'Burst', 5),
   6: t(2, 'A1'), 7: t(2, 'A4'), 8: t(2, 'Auto 1'), 10: t(2, 'Auto 2'),
};

describe('splitTalents', () => {
   it('skips nameless placeholders and keeps every passive', () => {
      const s = splitTalents(PLACEHOLDERS);
      assert.deepEqual([s.normal.name, s.skill.name, s.burst.name], ['Attack', 'Skill', 'Burst']);
      assert.deepEqual(names(s.passives), ['A1', 'A4', 'Auto 1', 'Auto 2']);
      assert.deepEqual(s.others, []);
   });

   it('keeps an extra combat action out of the burst slot', () => {
      const s = splitTalents({ 0: t(0, 'Attack'), 1: t(0, 'Skill'), 3: t(0, 'Special Jump'), 4: t(1, 'Burst'), 5: t(2, 'A1'), 6: t(2, 'A4') });
      assert.equal(s.burst.name, 'Burst');
      assert.deepEqual(names(s.others), ['Special Jump']);
   });

   it('orders numerically, not as text', () => {
      assert.equal(splitTalents(PLACEHOLDERS).passives.at(-1).name, 'Auto 2'); // key 10 sorts after 8
   });

   it('throws instead of returning blanks', () => {
      assert.throws(() => splitTalents({}), /unexpected talent list/);
      assert.throws(() => splitTalents({ 0: t(0, 'Attack'), 1: t(0, 'Skill'), 2: t(1, ''), 3: t(2, 'A1'), 4: t(2, 'A4') }), /unexpected talent list/);
   });
});

describe('talentSlots', () => {
   it('types and ids only the levelable talents; one image file per slot', () => {
      const s = talentSlots({ ...PLACEHOLDERS, 4: t(0, 'Sprint', 4) });
      assert.deepEqual(s.skillTalents.map((x) => [x.fields.type, x.fields.id]),
         [['NORMAL_ATTACK', 1], ['ELEMENTAL_SKILL', 2], ['ELEMENTAL_BURST', 5], [undefined, undefined]]);
      assert.deepEqual(s.passiveTalents.map((x) => x.fields.level), [1, 4, undefined, undefined]);
      const files = [...s.skillTalents, ...s.passiveTalents].map((x) => x.file);
      assert.equal(new Set(files).size, files.length);
      assert.deepEqual(files.slice(-2), ['talent-passive-0.png', 'talent-passive-extra-3.png']);
   });
});
