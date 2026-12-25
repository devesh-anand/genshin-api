import { sql } from 'drizzle-orm';
import { integer, pgTable, smallint, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

/**
 * One row per (private key, UID). Everything saved for a player hangs off this row, so later
 * features share its ownership check and sharing switches. The key itself is never stored.
 */
export const players = pgTable('players', {
   id: integer().primaryKey().generatedAlwaysAsIdentity(),
   keyHash: text('key_hash').notNull(),              // SHA-256 of the private key, hex
   uid: text().notNull(),                            // a label until verified_at is set
   utcOffset: smallint('utc_offset').notNull(),      // game server's fixed offset, hours
   createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
   syncedAt: timestamp('synced_at', { withTimezone: true }),
   verifyCode: text('verify_code'),                  // to be placed in the in-game signature
   verifyExpiresAt: timestamp('verify_expires_at', { withTimezone: true }),
   verifiedAt: timestamp('verified_at', { withTimezone: true }),
   sharing: text().array().notNull().default(sql`'{}'::text[]`), // features shown publicly
}, (t) => [
   uniqueIndex('players_key_uid').on(t.keyHash, t.uid),
   // A UID has at most one proven owner: the public page reads this row.
   uniqueIndex('players_verified_uid').on(t.uid).where(sql`${t.verifiedAt} is not null`),
]);
