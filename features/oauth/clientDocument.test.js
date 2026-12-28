import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import https from 'https';
import { createHash } from 'crypto';
import { UnavailableError } from '../../lib/errors.js';
import { isClientUrl, isPublicAddress, MAX_BYTES, publicLookup, ttlOf } from './clientDocument.js';
import * as oauth from './service.js';

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

// As Claude publishes them (December 2026); ChatGPT's from its documentation
const documents = {
   [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
   [CLAUDE_CODE]: { client_id: CLAUDE_CODE, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
   [CHATGPT]: {
      client_id: CHATGPT, client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
   },
};

const query = (client_id, redirect_uri) => ({
   client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update('v').digest('base64url'),
});

describe('client documents: which addresses may be fetched', () => {
   it('only plain https addresses with a path, on a named public host', () => {
      for (const id of [CLAUDE, 'https://app.example.com/a.json?v=1']) assert.ok(isClientUrl(id), id);
      for (const id of [
         'http://claude.ai/x', 'https://claude.ai', 'https://claude.ai/', 'https://claude.ai:8443/x', 'https://a:b@claude.ai/x', 'https://claude.ai/x#y', 'https://claude.ai/x#',
         'https://claude.ai/a/../x', 'https://127.0.0.1/x', 'https://2130706433/x', 'https://[::1]/x', 'https://localhost/x', 'https://CLAUDE.ai/x', `https://claude.ai/${'x'.repeat(500)}`, undefined, 5,
      ]) assert.ok(!isClientUrl(id), String(id));
   });

   it('never an address inside a network', () => {
      for (const a of ['160.79.104.10', '8.8.8.8', '2606:4700::1111']) assert.ok(isPublicAddress(a), a);
      for (const a of [
         '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
         '::1', '::', 'fd12::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', 'nonsense',
      ]) assert.ok(!isPublicAddress(a), a);
   });

   it('refuses a name when any of its addresses is private', async () => {
      const lookup = (addresses, options = {}) => new Promise((resolve) => {
         publicLookup('x.example', options, (err, ...rest) => resolve(err ? 'refused' : rest), (h, o, cb) => cb(null, addresses.map((address) => ({ address, family: 4 }))));
      });
      assert.deepEqual(await lookup(['8.8.8.8']), ['8.8.8.8', 4]);
      assert.deepEqual(await lookup(['8.8.8.8'], { all: true }), [[{ address: '8.8.8.8', family: 4 }]]);
      assert.equal(await lookup(['8.8.8.8', '10.0.0.1']), 'refused');
      assert.equal(await lookup([]), 'refused');
   });

   it('keeps an answer only as long as the site allows, a day at most', () => {
      assert.equal(ttlOf('public, max-age=300'), 300);
      assert.equal(ttlOf('max-age=99999999'), 86400);
      assert.equal(ttlOf('no-store'), 0);
      assert.equal(ttlOf(undefined), 300);
   });
});

describe('client documents: from address to approval page', () => {
   let server, fetches;
   const other = {}; // address → handler, for misbehaving sites
   before(async () => {
      server = http.createServer((req, res) => {
         const url = `https://${req.headers.host}${req.url}`;
         fetches.push(url);
         if (other[url]) return other[url](res);
         res.setHeader('Cache-Control', 'public, max-age=300');
         return res.end(JSON.stringify(documents[url]));
      }).listen(0);
      await new Promise((r) => server.once('listening', r));
      fetches = [];
      // Same request, sent to the local server instead of the internet
      mock.method(https, 'request', ({ lookup, agent, hostname, ...options }, cb) => {
         assert.equal(lookup, publicLookup);
         return http.request({ ...options, host: '127.0.0.1', port: server.address().port, headers: { ...options.headers, host: hostname } }, cb);
      });
   });
   after(() => { mock.restoreAll(); server.closeAllConnections(); server.close(); });

   it('recognises Claude, ChatGPT and Claude Code, and fetches each once', async () => {
      const show = async (id, redirect) => (await oauth.describeRequest(query(id, redirect))).app;
      assert.deepEqual(await show(CLAUDE, CALLBACK), { name: 'Claude', host: 'claude.ai', published_by: 'claude.ai', known: true, local: false });
      assert.deepEqual(await show(CHATGPT, 'https://chatgpt.com/connector_platform_oauth_redirect'), { name: 'ChatGPT', host: 'chatgpt.com', published_by: 'chatgpt.com', known: true, local: false });
      assert.deepEqual(await show(CLAUDE_CODE, 'http://localhost:51234/callback'), { name: 'Claude Code', host: null, published_by: 'claude.ai', known: false, local: true });
      fetches.length = 0;
      await show(CLAUDE, CALLBACK);
      assert.deepEqual(fetches, []);
   });

   it('answers only at an address the app listed', async () => {
      await assert.rejects(oauth.describeRequest(query(CLAUDE, 'https://evil.example/cb')), (e) => e.code === 'invalid_request');
   });

   it("a site can't borrow a known app's name", async () => {
      const id = 'https://evil.example/client.json';
      documents[id] = { client_id: id, client_name: 'Claude', redirect_uris: ['https://evil.example/cb', 'javascript:alert(1)', CALLBACK] };
      assert.deepEqual((await oauth.describeRequest(query(id, 'https://evil.example/cb'))).app, { name: 'evil.example', host: 'evil.example', published_by: 'evil.example', known: false, local: false });
      assert.equal((await oauth.describeRequest(query(id, CALLBACK))).app.known, false);
      await assert.rejects(oauth.describeRequest(query(id, 'javascript:alert(1)')), (e) => e.code === 'invalid_request');
   });

   it('refuses descriptions that are wrong, and does not remember them', async () => {
      const id = 'https://broken.example/client.json';
      const good = { client_id: id, client_name: 'Broken', redirect_uris: ['https://broken.example/cb'] };
      const ask = () => oauth.describeRequest(query(id, 'https://broken.example/cb'));
      for (const bad of [
         null, [], { ...good, client_id: CLAUDE }, { ...good, client_name: undefined }, { ...good, redirect_uris: [] },
         { ...good, client_secret: 'x' }, { ...good, token_endpoint_auth_method: 'private_key_jwt' },
      ]) {
         documents[id] = bad;
         await assert.rejects(ask(), (e) => e.code === 'invalid_client', JSON.stringify(bad));
      }
      documents[id] = good;
      assert.ok(await ask());
   });

   it('gives up on redirects, errors, big answers and broken connections', async () => {
      for (const [name, handler] of Object.entries({
         redirect: (res) => { res.writeHead(302, { location: CLAUDE }); res.end(); },
         missing: (res) => { res.writeHead(404); res.end('{}'); },
         big: (res) => res.end(' '.repeat(MAX_BYTES + 1)),
         dropped: (res) => { res.write('{'); setTimeout(() => res.destroy(), 20); },
      })) {
         const id = `https://${name}.example/client.json`;
         other[id] = handler;
         await assert.rejects(oauth.describeRequest(query(id, CALLBACK)), UnavailableError, name);
      }
   });

   it('people arriving together share one fetch, and a flood is refused', async () => {
      const id = 'https://busy.example/client.json';
      documents[id] = { client_id: id, client_name: 'Busy', redirect_uris: ['https://busy.example/cb'] };
      fetches.length = 0;
      await Promise.all([1, 2, 3].map(() => oauth.describeRequest(query(id, 'https://busy.example/cb'))));
      assert.deepEqual(fetches, [id]);

      const flood = Array.from({ length: 8 }, (_, i) => {
         const url = `https://flood${i}.example/client.json`;
         documents[url] = { client_id: url, client_name: 'Flood', redirect_uris: [CALLBACK] };
         return oauth.describeRequest(query(url, CALLBACK));
      });
      const refused = (await Promise.allSettled(flood)).filter((r) => r.status === 'rejected');
      assert.equal(refused.length, 3);
      assert.ok(refused.every((r) => r.reason instanceof UnavailableError));
   });
});
