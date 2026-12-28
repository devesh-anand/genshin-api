import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { getDb } from '../../lib/db.js';
import { oauthConnections as connections, oauthTokens as tokens } from './schema.js';

/** Data access only. Other features must go through ./service.js, not this file. */

/** Saves a connection with its one-time code, and clears out expired ones. */
export async function insertConnection(connection, code) {
   return (await getDb()).transaction(async (tx) => {
      await tx.delete(connections).where(lt(connections.expiresAt, new Date()));
      const [row] = await tx.insert(connections).values(connection).returning();
      await tx.insert(tokens).values({ ...code, connectionId: row.id });
      return row;
   });
}

/** A token of this kind with its connection, whether or not it is still good. */
export async function findToken(hash, kind) {
   const [row] = await (await getDb()).select({ token: tokens, connection: connections }).from(tokens)
      .innerJoin(connections, eq(tokens.connectionId, connections.id))
      .where(and(eq(tokens.hash, hash), eq(tokens.kind, kind)));
   return row ?? null;
}

/** Marks a one-time token used. @returns {Promise<boolean>} false when something else used it first */
export async function useToken(hash, at) {
   const rows = await (await getDb()).update(tokens).set({ usedAt: at })
      .where(and(eq(tokens.hash, hash), isNull(tokens.usedAt))).returning({ hash: tokens.hash });
   return rows.length > 0;
}

/** Adds a token pair, extends the connection, and drops tokens nobody needs any more. */
export async function insertTokens(connectionId, rows, changes, { now, usedBefore }) {
   await (await getDb()).transaction(async (tx) => {
      await tx.update(connections).set(changes).where(eq(connections.id, connectionId));
      await tx.delete(tokens).where(and(
         eq(tokens.connectionId, connectionId),
         or(lt(tokens.expiresAt, now), lt(tokens.usedAt, usedBefore)),
      ));
      await tx.insert(tokens).values(rows.map((r) => ({ ...r, connectionId })));
   });
}

export async function touch(id, at) {
   await (await getDb()).update(connections).set({ lastUsedAt: at }).where(eq(connections.id, id));
}

/** Connections an app actually completed, newest first. */
export async function listByKey(keyHash, now) {
   return (await getDb()).select().from(connections)
      .where(and(eq(connections.keyHash, keyHash), isNotNull(connections.connectedAt), gt(connections.expiresAt, now)))
      .orderBy(desc(connections.id));
}

export async function deleteConnections(ids) {
   if (ids.length) await (await getDb()).delete(connections).where(inArray(connections.id, ids));
}

/** @returns {Promise<boolean>} whether that key had that connection */
export async function deleteOwned(keyHash, id) {
   const rows = await (await getDb()).delete(connections)
      .where(and(eq(connections.keyHash, keyHash), eq(connections.id, id))).returning({ id: connections.id });
   return rows.length > 0;
}

export async function deleteByKey(keyHash) {
   await (await getDb()).delete(connections).where(eq(connections.keyHash, keyHash));
}
