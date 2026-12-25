import { asc, count, eq } from 'drizzle-orm';
import { getDb } from '../../lib/db.js';
import { wishPulls } from './schema.js';

/** Data access only. Other features must go through ./service.js, not this file. */

/** Inserts pulls, skipping IDs already saved. @returns {Promise<number>} how many were new */
export async function insertPulls(playerId, pulls) {
   if (!pulls.length) return 0;
   const rows = await (await getDb()).insert(wishPulls)
      .values(pulls.map((p) => ({ ...p, playerId })))
      .onConflictDoNothing()
      .returning({ id: wishPulls.pullId });
   return rows.length;
}

export async function countPulls(playerId) {
   const [row] = await (await getDb()).select({ n: count() }).from(wishPulls).where(eq(wishPulls.playerId, playerId));
   return row.n;
}

/** All of a player's pulls, oldest first. IDs break ties: the ten pulls of a 10-wish share one time. */
export async function listPulls(playerId) {
   return (await getDb()).select().from(wishPulls).where(eq(wishPulls.playerId, playerId))
      .orderBy(asc(wishPulls.time), asc(wishPulls.pullId));
}
