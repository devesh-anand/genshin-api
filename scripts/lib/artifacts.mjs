import { cleanText } from './text.mjs';

// Pieces needed for each bonus, by how many bonuses the set has. The only one-bonus sets are the
// "Prayers" circlets, which are a single piece.
const PIECES_NEEDED = { 1: [1], 2: [2, 4] };

/**
 * yatta's affixList → { '2pc': text, '4pc': text } (or { '1pc': text } for one-piece sets).
 * Don't use yatta's levelList for the labels: it lists the rarities a set drops in, not piece counts.
 * Throws on any other number of bonuses, so a new kind of set gets looked at rather than mislabelled.
 */
export function setBonuses(affixList) {
   const texts = Object.values(affixList ?? {}).map(cleanText);
   const needed = PIECES_NEEDED[texts.length];
   if (!needed || texts.some((t) => !t)) throw new Error(`unexpected set bonuses: ${JSON.stringify(affixList)}`);
   return Object.fromEntries(needed.map((n, i) => [`${n}pc`, texts[i]]));
}
