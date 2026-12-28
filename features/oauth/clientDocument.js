/**
 * Client ID Metadata Documents: an app's client_id is an https address holding a JSON description of the app
 * (draft-ietf-oauth-client-id-metadata-document; what the MCP spec prefers over registration).
 *
 * Anyone can make us fetch an address this way, so a fetch can only reach a public https site, on the default
 * port, without redirects, and is short, small, shared and cached. The address is checked on the connection
 * itself (`lookup`), so a name can't pass the check and then point somewhere else.
 */
import dns from 'dns';
import https from 'https';
import { BlockList, isIP } from 'net';
import { LRUCache } from 'lru-cache';
import { UnavailableError } from '../../lib/errors.js';

export const MAX_BYTES = 20 * 1024;
const MAX_URL = 500;
const TIMEOUT_MS = 4000;
const CONCURRENCY = 5;
const DEFAULT_TTL = 300; // seconds
const MAX_TTL = 24 * 60 * 60;
const USER_AGENT = 'genshin-api/1.0 (+https://api.traveler.moe; github.com/devesh-anand/genshin-api)';

// ── Which addresses ───────────────────────────────────────────────────────────

/** Not on the public internet (RFC 6890 and its registry). */
const special = new BlockList();
for (const [net, bits] of [
   ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
   ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) special.addSubnet(net, bits);
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) special.addSubnet(net, bits, 'ipv6');
/** The only IPv6 range in public use. Leaves out private, link-local and IPv4-in-IPv6 addresses. */
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address) {
   if (isIP(address) === 4) return !special.check(address);
   return isIP(address) === 6 && publicV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

/** dns.lookup() that fails when a name points anywhere private. */
export function publicLookup(hostname, options, callback, resolve = dns.lookup) {
   resolve(hostname, { ...options, all: true }, (err, found) => {
      if (err) return callback(err);
      if (!found.length || !found.every((a) => isPublicAddress(a.address))) return callback(new Error('not a public address'));
      return options.all ? callback(null, found) : callback(null, found[0].address, found[0].family);
   });
}

/** Whether a client_id is an address we would fetch, written exactly as a URL parser writes it. */
export function isClientUrl(id) {
   if (typeof id !== 'string' || id.length > MAX_URL || !URL.canParse(id)) return false;
   const url = new URL(id);
   return url.href === id && url.protocol === 'https:' && !url.port && !url.username && !url.password && !id.includes('#')
      && url.pathname !== '/' && url.hostname.includes('.') && !isIP(url.hostname);
}

// ── Fetching ──────────────────────────────────────────────────────────────────

const down = () => new UnavailableError('We could not reach this app\'s own page to check it. Try again shortly.', { retryAfter: 30 });

/** How long the site allows us to keep its answer, in seconds. */
export function ttlOf(cacheControl = '') {
   if (/\bno-(store|cache)\b/i.test(cacheControl)) return 0;
   const age = /\bmax-age=(\d+)/i.exec(cacheControl)?.[1];
   return Math.min(age === undefined ? DEFAULT_TTL : Number(age), MAX_TTL);
}

/** @returns {Promise<{ body: string, ttl: number }>} */
function download(id) {
   const { hostname, pathname, search } = new URL(id);
   return new Promise((resolve, reject) => {
      const req = https.request({
         hostname, port: 443, path: pathname + search, lookup: publicLookup, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS),
         headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      }, (res) => {
         const chunks = [];
         let size = 0;
         const fail = () => { req.destroy(); reject(down()); };
         if (res.statusCode !== 200) return fail(); // redirects included
         res.on('error', fail);
         res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BYTES) fail();
            else chunks.push(chunk);
         });
         return res.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), ttl: ttlOf(res.headers['cache-control']) }));
      });
      req.on('error', () => reject(down()));
      req.end();
   });
}

const cache = new LRUCache({ max: 200 });
const inFlight = new Map();

/**
 * An app's description, through `parse`. Only good answers are cached; whatever `parse` throws is passed on.
 * @template T
 * @param {string} id - passed isClientUrl()
 * @param {(document: unknown) => T} parse
 * @returns {Promise<T>}
 * @throws {UnavailableError} the site can't be reached, or may not be
 */
export async function getClientDocument(id, parse) {
   const hit = cache.get(id);
   if (hit) return hit;
   if (!inFlight.has(id)) {
      if (inFlight.size >= CONCURRENCY) throw down();
      inFlight.set(id, (async () => {
         const { body, ttl } = await download(id);
         let document = null;
         try { document = JSON.parse(body); } catch { /* parse() refuses null */ }
         const client = parse(document);
         if (ttl > 0) cache.set(id, client, { ttl: ttl * 1000 });
         return client;
      })().finally(() => inFlight.delete(id)));
   }
   return inFlight.get(id);
}
