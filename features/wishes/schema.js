import { bigint, boolean, integer, pgTable, primaryKey, smallint, text, timestamp } from 'drizzle-orm/pg-core';
import { players } from '../players/schema.js';

/** One row per pull. Pity and 50/50 results are worked out on read, never stored. */
export const wishPulls = pgTable('wish_pulls', {
   playerId: integer('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
   pullId: bigint('pull_id', { mode: 'bigint' }).notNull(),   // HoYoverse's ID (19 digits: too big for a JS number)
   gachaType: smallint('gacha_type').notNull(),
   rarity: smallint().notNull(),
   itemId: integer('item_id'),                                // null when newer than our data
   itemType: text('item_type'),                               // 'character' | 'weapon'
   itemName: text('item_name').notNull(),
   time: timestamp({ withTimezone: false, mode: 'string' }).notNull(), // game server's local time, as the game shows it
   imported: boolean().notNull().default(false),               // from a file, not HoYoverse: easier to fake, so stats can leave it out
}, (t) => [primaryKey({ columns: [t.playerId, t.pullId] })]);
