/** Pity and 50/50 rules. Pure functions over pulls sorted oldest first. */
import { slugify } from '../../lib/nameResolver.js';
import { wasFeatured } from './pool.js';

/**
 * Banners that count pity together. `types` are the game's gacha_type values: 301 and 400 are the two
 * character banners running side by side. `featured` is the kind with a featured-item guarantee.
 */
export const BANNERS = {
   character: { types: [301, 400], hard_pity: 90, featured: 'character' },
   weapon: { types: [302], hard_pity: 80, featured: 'weapon' },
   chronicled: { types: [500], hard_pity: 90, featured: null },
   standard: { types: [200], hard_pity: 90, featured: null },
   beginner: { types: [100], hard_pity: null, featured: null }, // 20 pulls in total
};

export const GACHA_TYPES = Object.values(BANNERS).flatMap((b) => b.types);

const BANNER_OF = new Map(Object.entries(BANNERS).flatMap(([key, b]) => b.types.map((t) => [t, key])));
export const bannerOf = (gachaType) => BANNER_OF.get(gachaType);

/**
 * Walks one banner's pulls. Saved history rarely reaches back to a player's first pull, so counts up
 * to the first 5★ are minimums (`at_least`), and so is the first 5★'s result: a featured item might
 * have been a guarantee carried over from earlier, so its result is null.
 *
 * @param {keyof BANNERS} banner
 * @param {Array<{ rarity: number, itemName: string, time: string }>} pulls - oldest first
 * @returns {{ pity: number, at_least: boolean, pity_4: number, guaranteed: boolean|null,
 *   five_stars: Array<{ pull: object, pulls: number, at_least: boolean, result: 'won'|'lost'|'guaranteed'|null }>,
 *   counts: Map<object, number> }} counts: pulls taken for each 4★ and 5★
 */
export function walkBanner(banner, pulls) {
   const { featured } = BANNERS[banner];
   const fiveStars = [];
   const counts = new Map();
   let since5 = 0;
   let since4 = 0;
   let guaranteed = null; // unknown until the first 5★

   for (const pull of pulls) {
      since5++;
      since4++;
      if (pull.rarity === 4) {
         counts.set(pull, since4);
         since4 = 0;
      } else if (pull.rarity === 5) {
         let result = null;
         if (featured) {
            const hit = wasFeatured(featured, slugify(pull.itemName), pull.time);
            if (!hit) result = 'lost';
            else if (guaranteed !== null) result = guaranteed ? 'guaranteed' : 'won';
            guaranteed = !hit;
         }
         counts.set(pull, since5);
         fiveStars.push({ pull, pulls: since5, at_least: fiveStars.length === 0, result });
         since5 = 0;
      }
   }
   return { pity: since5, at_least: fiveStars.length === 0, pity_4: since4, guaranteed, five_stars: fiveStars, counts };
}
