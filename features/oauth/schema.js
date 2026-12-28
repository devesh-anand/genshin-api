import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/** One row per app a player let in. Hangs off the private key's hash, because one key can hold several UIDs. */
export const oauthConnections = pgTable('oauth_connections', {
   id: integer().primaryKey().generatedAlwaysAsIdentity(),
   keyHash: text('key_hash').notNull(),              // players.key_hash; never the key
   app: text().notNull(),                            // shown to the player, e.g. 'Claude'
   scope: text().notNull(),                          // space-separated, e.g. 'wishes:read'
   clientHash: text('client_hash').notNull(),        // SHA-256 of the client_id, hex
   redirectUri: text('redirect_uri').notNull(),
   codeChallenge: text('code_challenge').notNull(),
   createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
   connectedAt: timestamp('connected_at', { withTimezone: true }), // null until the app collects its tokens
   lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
   expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), // moves forward on each refresh
}, (t) => [index('oauth_connections_key').on(t.keyHash), index('oauth_connections_expires').on(t.expiresAt)]);

/** Codes and tokens, stored only as hashes. */
export const oauthTokens = pgTable('oauth_tokens', {
   hash: text().primaryKey(),                        // SHA-256, hex
   connectionId: integer('connection_id').notNull().references(() => oauthConnections.id, { onDelete: 'cascade' }),
   kind: text().notNull(),                           // 'code' | 'access' | 'refresh'
   expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
   usedAt: timestamp('used_at', { withTimezone: true }), // codes and refresh tokens work once
}, (t) => [index('oauth_tokens_connection').on(t.connectionId)]);
