import { and, count, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../../lib/db.js';
import { players } from './schema.js';

/** Data access only. Other features must go through ./service.js, not this file. */

const mine = (keyHash, uid) => and(eq(players.keyHash, keyHash), eq(players.uid, uid));

export async function findByKey(keyHash, uid) {
   const [row] = await (await getDb()).select().from(players).where(mine(keyHash, uid));
   return row ?? null;
}

export async function listByKey(keyHash) {
   return (await getDb()).select().from(players).where(eq(players.keyHash, keyHash)).orderBy(players.id);
}

export async function countByKey(keyHash) {
   const [row] = await (await getDb()).select({ n: count() }).from(players).where(eq(players.keyHash, keyHash));
   return row.n;
}

/** The proven owner's row for a UID, or null. */
export async function findVerified(uid) {
   const [row] = await (await getDb()).select().from(players)
      .where(and(eq(players.uid, uid), sql`${players.verifiedAt} is not null`));
   return row ?? null;
}

/** Inserts the row unless it exists (two first uploads may race), then returns it. */
export async function insertPlayer({ keyHash, uid, utcOffset }) {
   await (await getDb()).insert(players).values({ keyHash, uid, utcOffset }).onConflictDoNothing();
   return findByKey(keyHash, uid);
}

export async function updatePlayer(id, values) {
   const [row] = await (await getDb()).update(players).set(values).where(eq(players.id, id)).returning();
   return row ?? null;
}

/** Makes this row the UID's only proven owner; an earlier owner stops sharing. */
export async function markVerified(id, uid, at) {
   return (await getDb()).transaction(async (tx) => {
      await tx.update(players).set({ verifiedAt: null, sharing: [] }).where(and(eq(players.uid, uid), ne(players.id, id)));
      const [row] = await tx.update(players)
         .set({ verifiedAt: at, verifyCode: null, verifyExpiresAt: null })
         .where(eq(players.id, id)).returning();
      return row ?? null;
   });
}

/** Moves every UID under one key to another. @returns {Promise<number>} rows moved */
export async function replaceKey(oldHash, newHash) {
   const rows = await (await getDb()).update(players).set({ keyHash: newHash })
      .where(eq(players.keyHash, oldHash)).returning({ id: players.id });
   return rows.length;
}

/** Deletes the player and, by cascade, everything saved for them. */
export async function deletePlayer(keyHash, uid) {
   const rows = await (await getDb()).delete(players).where(mine(keyHash, uid)).returning({ id: players.id });
   return rows.length > 0;
}
