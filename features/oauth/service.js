/**
 * Lets an AI app read a player's data without ever holding their private key: OAuth 2.1 with PKCE, as
 * MCP clients expect it. All logic lives here. No HTTP (req/res) and no MCP types.
 *
 * There are still no accounts. The website's /connect page is the consent screen: the player's browser
 * sends the private key to approve (features/players connectApp), and the app gets its own tokens. They
 * can only read, only what their scope names, and stop working when the player disconnects the app, resets
 * the private link or deletes their data.
 *
 * An app's client_id is normally the address of its own description (CIMD, ./clientDocument.js). Older apps
 * register instead (RFC 7591, deprecated in MCP). Nothing is stored for either: a registered client_id is the
 * registration itself, encoded. All clients are public, so there is no secret to keep and nothing gained by forging one.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { AppError, NotFoundError } from '../../lib/errors.js';
import { getClientDocument, isClientUrl } from './clientDocument.js';
import * as store from './store.js';

/** Scope → the players feature it can read. New features need a new scope, so old approvals never cover them. */
export const SCOPES = { 'wishes:read': 'wishes' };
const SCOPE = Object.keys(SCOPES).join(' ');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const CODE_TTL_MS = 5 * MINUTE;
export const ACCESS_TTL_MS = DAY;         // checked in the database on every use, so it can still be cut off at once
export const REFRESH_TTL_MS = 90 * DAY;   // unused for this long = disconnected
export const REUSE_GRACE_MS = 2 * MINUTE; // an app that lost our answer may repeat a refresh
const KEEP_USED_MS = 7 * DAY;             // used refresh tokens kept to notice a stolen one
export const MAX_CONNECTIONS = 20;        // per private key

/** An error in OAuth's own format (RFC 6749 §5.2). */
export class OAuthError extends AppError {
   constructor(code, message) {
      super(message, 400);
      this.code = code;
   }
}

const hash = (s) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

// ── Addresses ─────────────────────────────────────────────────────────────────

/** Where this API is reached, main address first. The old one still serves /mcp. */
const origins = () => (process.env.API_ORIGINS || 'https://api.traveler.moe,https://genshin-api.deve.sh').split(',').map((s) => s.trim());
const site = () => process.env.SITE_URL || 'https://traveler.moe';
export const issuer = () => origins()[0];

/** The address a request came in on, if it is one of ours. */
const originFor = (host) => origins().find((o) => new URL(o).host === host) ?? issuer();

/** RFC 9728. `resource` must be the exact URL the player gave their app, so it follows the host. */
export const resourceMetadata = (host) => ({
   resource: `${originFor(host)}/mcp`,
   authorization_servers: [issuer()],
   scopes_supported: Object.keys(SCOPES),
   bearer_methods_supported: ['header'],
   resource_name: 'traveler.moe',
});

/** RFC 8414 */
export const serverMetadata = () => ({
   issuer: issuer(),
   authorization_endpoint: `${site()}/connect`,
   token_endpoint: `${issuer()}/oauth/token`,
   client_id_metadata_document_supported: true,
   registration_endpoint: `${issuer()}/oauth/register`, // for apps without CIMD
   revocation_endpoint: `${issuer()}/oauth/revoke`,
   scopes_supported: Object.keys(SCOPES),
   response_types_supported: ['code'],
   grant_types_supported: ['authorization_code', 'refresh_token'],
   token_endpoint_auth_methods_supported: ['none'],
   revocation_endpoint_auth_methods_supported: ['none'],
   code_challenge_methods_supported: ['S256'],
   authorization_response_iss_parameter_supported: true,
});

/**
 * The WWW-Authenticate value that makes an app offer sign-in. The metadata sits under /mcp because the old
 * address redirects everything else.
 */
export const challenge = (host, { expired = false } = {}) => [
   'Bearer error="invalid_token"',
   `error_description="${expired ? 'This connection has ended. Connect again.' : 'Connect your traveler.moe wishes to use this.'}"`,
   `resource_metadata="${originFor(host)}/mcp/oauth-protected-resource"`,
   `scope="${SCOPE}"`,
].join(', ');

// ── Apps ──────────────────────────────────────────────────────────────────────

/** Hosts whose name we vouch for. Anything else is shown to the player by its address. */
const KNOWN_APPS = {
   'claude.ai': 'Claude', 'claude.com': 'Claude', 'chatgpt.com': 'ChatGPT',
   'vscode.dev': 'VS Code', 'insiders.vscode.dev': 'VS Code', 'www.cursor.com': 'Cursor', 'cursor.com': 'Cursor',
};
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const APP_SCHEMES = ['cursor:', 'vscode:', 'vscode-insiders:']; // desktop apps that open their own links

const isLoopback = (url) => url.protocol === 'http:' && LOOPBACK.includes(url.hostname);
const isLocal = (url) => isLoopback(url) || APP_SCHEMES.includes(url.protocol);

/** Where a player may be sent back to: a secure site, or an app on their own computer. Never javascript: and the like. */
function parseRedirect(uri) {
   const url = URL.canParse(uri) ? new URL(uri) : null;
   if (!url || url.hash || url.username || url.password) return null;
   return url.protocol === 'https:' || isLocal(url) ? url : null;
}

const clientSchema = z.object({
   redirect_uris: z.array(z.string().max(500)).min(1).max(10),
   client_name: z.string().max(200).optional(),
});
const MAX_CLIENT_ID = 4000;

/** A name an app gives itself, safe to show. */
const cleanName = (name) => name?.replace(/[^\p{L}\p{N} .()_-]/gu, '').trim().slice(0, 60) || undefined;

/** RFC 7591. @param {object} input - the app's metadata; fields we don't use are ignored */
export function registerClient(input) {
   const parsed = clientSchema.safeParse(input ?? {});
   if (!parsed.success) throw new OAuthError('invalid_client_metadata', 'Send 1 to 10 redirect_uris.');
   const { redirect_uris, client_name } = parsed.data;
   if (!redirect_uris.every(parseRedirect)) {
      throw new OAuthError('invalid_redirect_uri', 'Every redirect_uri must be https, or an app on the same computer.');
   }
   const name = cleanName(client_name);
   const client_id = Buffer.from(JSON.stringify({ n: name, r: redirect_uris })).toString('base64url');
   if (client_id.length > MAX_CLIENT_ID) throw new OAuthError('invalid_client_metadata', 'Those redirect_uris are too long.');
   return {
      client_id,
      ...(name && { client_name: name }),
      redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
   };
}

const documentSchema = z.object({
   client_id: z.string(),
   client_name: z.string().max(200),
   redirect_uris: z.array(z.string()).min(1).max(50),
   token_endpoint_auth_method: z.string().optional(),
   token_endpoint_auth_methods_supported: z.array(z.string()).optional(), // what ChatGPT's lists, next to a preference we may not support
   client_secret: z.undefined().optional(),
});

function parseDocument(clientId, document) {
   const { success, data } = documentSchema.safeParse(document);
   const methods = success ? data.token_endpoint_auth_methods_supported ?? [data.token_endpoint_auth_method ?? 'none'] : [];
   if (!success || data.client_id !== clientId || !methods.includes('none')) {
      throw new OAuthError('invalid_client', 'This app\'s own description is not valid, so we can\'t tell who is asking.');
   }
   return { client_id: clientId, client_name: cleanName(data.client_name), redirect_uris: data.redirect_uris.filter(parseRedirect), host: new URL(clientId).hostname };
}

/** `host` is who published the app's description; a registered app has none. */
async function readClient(clientId) {
   if (isClientUrl(clientId)) return getClientDocument(clientId, (document) => parseDocument(clientId, document));
   if (typeof clientId === 'string' && clientId.length <= MAX_CLIENT_ID) {
      try {
         const { n, r } = JSON.parse(Buffer.from(clientId, 'base64url').toString());
         const client = registerClient({ redirect_uris: r, client_name: n });
         if (client.client_id === clientId) return client;
      } catch { /* not one of ours */ }
   }
   throw new OAuthError('invalid_client', 'This app is not registered here. Remove the connection in the app and add it again.');
}

/** Apps on the player's computer pick a new port each time (RFC 8252 §7.3); everything else must match exactly. */
function sameRedirect(asked, registered) {
   if (asked === registered) return true;
   const [a, b] = [parseRedirect(asked), parseRedirect(registered)];
   if (!a || !b || !isLoopback(a) || !isLoopback(b)) return false;
   return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

// ── Approval ──────────────────────────────────────────────────────────────────

function withParams(uri, params) {
   const url = new URL(uri);
   for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
   return url.href;
}

const sameResource = (value) => origins().some((o) => value.replace(/\/$/, '') === `${o}/mcp`);

async function checkRequest(input) {
   const q = input ?? {};
   const client = await readClient(q.client_id);
   const redirectUri = q.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
   if (typeof redirectUri !== 'string' || !client.redirect_uris.some((r) => sameRedirect(redirectUri, r))) {
      throw new OAuthError('invalid_request', 'This app asked to be answered at an address it did not register.');
   }
   if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be "code".');
   if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge ?? '')) {
      throw new OAuthError('invalid_request', 'This app must use PKCE with S256.');
   }
   if (q.resource !== undefined && !(typeof q.resource === 'string' && sameResource(q.resource))) {
      throw new OAuthError('invalid_target', 'This app asked for access to a different server.');
   }
   if (q.state !== undefined && typeof q.state !== 'string') throw new OAuthError('invalid_request', 'state must be a string.');

   const url = new URL(redirectUri);
   const local = isLocal(url);
   const known = local || (client.host && client.host !== url.hostname) ? undefined : KNOWN_APPS[url.hostname];
   return {
      client,
      redirectUri,
      state: q.state,
      challenge: q.code_challenge,
      app: {
         name: known ?? (local ? client.client_name ?? null : url.hostname),
         host: local ? null : url.hostname,
         published_by: client.host ?? null,
         known: Boolean(known),
         local, // any program on the computer can use another's name and publisher; the page says so
      },
   };
}

/**
 * What the approval page shows, and where "Cancel" goes.
 * @param {object} query - the parameters the app opened the page with
 * @throws {OAuthError|UnavailableError} the request is broken or can't be checked: show the message, never redirect
 */
export async function describeRequest(query) {
   const r = await checkRequest(query);
   return {
      app: r.app,
      reads: Object.values(SCOPES),
      cancel_url: withParams(r.redirectUri, { error: 'access_denied', state: r.state, iss: issuer() }),
   };
}

/**
 * Records the player's yes. Called by the players feature, which has checked the private key.
 * @returns {Promise<{ redirect_to: string }>} where to send the browser, with the one-time code
 */
export async function approve(keyHash, query, { now = Date.now() } = {}) {
   const r = await checkRequest(query);
   const code = secret();
   const expiresAt = new Date(now + CODE_TTL_MS);
   await store.insertConnection({
      keyHash,
      app: r.app.name ?? 'An app on your computer',
      scope: SCOPE,
      clientHash: hash(r.client.client_id),
      redirectUri: r.redirectUri,
      codeChallenge: r.challenge,
      expiresAt,
   }, { hash: hash(code), kind: 'code', expiresAt });
   return { redirect_to: withParams(r.redirectUri, { code, state: r.state, iss: issuer() }) };
}

// ── Tokens ────────────────────────────────────────────────────────────────────

async function issueTokens(connection, now) {
   const [access, refresh] = [secret(), secret()];
   const refreshExpires = new Date(now + REFRESH_TTL_MS);
   await store.insertTokens(connection.id, [
      { hash: hash(access), kind: 'access', expiresAt: new Date(now + ACCESS_TTL_MS) },
      { hash: hash(refresh), kind: 'refresh', expiresAt: refreshExpires },
   ], {
      expiresAt: refreshExpires,
      ...(!connection.connectedAt && { connectedAt: new Date(now) }),
   }, { now: new Date(now), usedBefore: new Date(now - KEEP_USED_MS) });
   return {
      access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: connection.scope,
   };
}

const badGrant = () => new OAuthError('invalid_grant', 'That code or token is no longer valid. Connect again.');

/** A one-time token's row, if it belongs to this app and hasn't expired. */
async function findGrant(value, kind, clientId, now) {
   const row = typeof value === 'string' ? await store.findToken(hash(value), kind) : null;
   if (!row || row.token.expiresAt.getTime() <= now || row.connection.clientHash !== hash(String(clientId))) throw badGrant();
   return row;
}

async function exchangeCode(input, now) {
   const { token, connection } = await findGrant(input.code, 'code', input.client_id, now);
   if (!await store.useToken(token.hash, new Date(now))) {
      await store.deleteConnections([connection.id]); // used twice: someone else may have it
      throw badGrant();
   }
   const expected = Buffer.from(connection.codeChallenge);
   const actual = createHash('sha256').update(String(input.code_verifier ?? '')).digest('base64url');
   if (!timingSafeEqual(expected, Buffer.from(actual))) throw badGrant();
   if (input.redirect_uri !== undefined && input.redirect_uri !== connection.redirectUri) throw badGrant();

   const tokens = await issueTokens(connection, now);
   const all = await store.listByKey(connection.keyHash, new Date(now));
   await store.deleteConnections(all.slice(MAX_CONNECTIONS).map((c) => c.id));
   return tokens;
}

async function refreshTokens(input, now) {
   const { token, connection } = await findGrant(input.refresh_token, 'refresh', input.client_id, now);
   const fresh = !token.usedAt && await store.useToken(token.hash, new Date(now));
   if (!fresh && token.usedAt && now - token.usedAt.getTime() > REUSE_GRACE_MS) {
      await store.deleteConnections([connection.id]); // an old token turning up later was probably stolen
      throw badGrant();
   }
   return issueTokens(connection, now);
}

/** The token endpoint. @throws {OAuthError} */
export async function token(input, { now = Date.now() } = {}) {
   const body = input ?? {};
   if (body.resource !== undefined && !sameResource(String(body.resource))) {
      throw new OAuthError('invalid_target', 'That is a different server.');
   }
   if (body.grant_type === 'authorization_code') return exchangeCode(body, now);
   if (body.grant_type === 'refresh_token') return refreshTokens(body, now);
   throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

/** RFC 7009: an app signing itself out. Unknown tokens are not an error. */
export async function revokeToken(value) {
   if (typeof value !== 'string') return;
   const row = await store.findToken(hash(value), 'refresh') ?? await store.findToken(hash(value), 'access');
   if (row) await store.deleteConnections([row.connection.id]);
}

/**
 * Who an access token speaks for, or null when it is no good. Pass it to the players feature in place of
 * a private key: only its reads accept it.
 * @returns {Promise<{ keyHash: string, features: string[] } | null>}
 */
export async function findAccess(value, { now = Date.now() } = {}) {
   const row = value ? await store.findToken(hash(value), 'access') : null;
   if (!row || row.token.expiresAt.getTime() <= now) return null;
   const { connection } = row;
   if (!connection.lastUsedAt || now - connection.lastUsedAt.getTime() > 60 * MINUTE) await store.touch(connection.id, new Date(now));
   return { keyHash: connection.keyHash, features: connection.scope.split(' ').map((s) => SCOPES[s]).filter(Boolean) };
}

// ── What the player sees ──────────────────────────────────────────────────────

export async function listConnections(keyHash) {
   return (await store.listByKey(keyHash, new Date())).map((c) => ({
      id: c.id,
      app: c.app,
      connected_at: c.connectedAt.toISOString(),
      last_used_at: c.lastUsedAt?.toISOString() ?? null,
   }));
}

export async function disconnect(keyHash, id) {
   if (!/^\d{1,9}$/.test(String(id)) || !await store.deleteOwned(keyHash, Number(id))) throw new NotFoundError('That app is not connected.');
}

export const disconnectAll = (keyHash) => store.deleteByKey(keyHash);
