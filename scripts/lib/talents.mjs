/**
 * Reads yatta's talent list by what each entry is, never by its position.
 *
 * yatta lists talents in game order, but the list isn't a fixed shape: it can hold nameless
 * placeholders (Vesna's sprint and jump buttons, Citlali's blank entry), extra combat actions
 * (Ayaka's sprint, Ororon's Special Jump) and three or more passives. Counting positions put
 * bursts in passive slots and dropped the last passive.
 */

/**
 * @param {Record<string, object> | object[]} talent - `talent` from yatta's /avatar/{id}
 * @returns {{ normal: object, skill: object, burst: object, others: object[], passives: object[] }}
 *   others: named combat actions besides the three levelable ones; passives: Ascension 1,
 *   Ascension 4, then the ones unlocked automatically
 * @throws if the normal attack, skill, burst or first two passives can't be identified — better no
 *   record than one with blanks in it
 */
export function splitTalents(talent) {
   const named = Object.entries(talent ?? {})
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, t]) => t)
      .filter((t) => t?.name?.trim());
   const [normal, skill, ...others] = named.filter((t) => t.type === 0);
   const bursts = named.filter((t) => t.type === 1);
   const passives = named.filter((t) => t.type === 2);
   if (!normal || !skill || bursts.length !== 1 || passives.length < 2) {
      throw new Error(`unexpected talent list: ${named.map((t) => `${t.type}:${t.name}`).join(', ') || 'empty'}`);
   }
   return { normal, skill, burst: bursts[0], others, passives };
}

/**
 * The slots a character record has, in order, each with the yatta talent that fills it.
 * `fields` is everything but the text and image; `file` is the image's name under `{slug}/`.
 */
export function talentSlots(talent) {
   const { normal, skill, burst, others, passives } = splitTalents(talent);
   return {
      skillTalents: [
         { from: normal, file: 'talent-1.png', fields: { unlock: 'Normal Attack', type: 'NORMAL_ATTACK', id: normal.skillId } },
         { from: skill, file: 'talent-skill.png', fields: { unlock: 'Elemental Skill', type: 'ELEMENTAL_SKILL', id: skill.skillId } },
         { from: burst, file: 'talent-burst.png', fields: { unlock: 'Elemental Burst', type: 'ELEMENTAL_BURST', id: burst.skillId } },
         // No `type` or `id`: those mark the three levelable talents
         ...others.map((t, i) => ({ from: t, file: `talent-other-${i + 1}.png`, fields: { unlock: 'Unlocked Automatically' } })),
      ],
      passiveTalents: passives.map((t, i) => {
         if (i === 0) return { from: t, file: 'talent-passive-1.png', fields: { unlock: 'Unlocked at Ascension 1', level: 1 } };
         if (i === 1) return { from: t, file: 'talent-passive-2.png', fields: { unlock: 'Unlocked at Ascension 4', level: 4 } };
         return { from: t, file: i === 2 ? 'talent-passive-0.png' : `talent-passive-extra-${i}.png`, fields: { unlock: 'Unlocked Automatically' } };
      }),
   };
}
