import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'crypto';
import { sql } from 'drizzle-orm';
import { useTestDatabase } from '../../db/testing.js';
import { getDb } from '../../lib/db.js';
import { NotFoundError } from '../../lib/errors.js';
import * as svc from './service.js';

let cleanup;
before(async () => { cleanup = await useTestDatabase(); });
after(() => cleanup());

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const DAY = 24 * 60 * 60 * 1000;
const newOwner = () => randomBytes(32).toString('hex');
const code = (name) => (e) => e instanceof svc.OAuthError && e.code === name;

function request({ redirect = CLAUDE, name = 'Claude', ...rest } = {}) {
   const verifier = randomBytes(32).toString('base64url');
   const { client_id } = svc.registerClient({ redirect_uris: [redirect], client_name: name });
   const query = {
      client_id, redirect_uri: redirect, response_type: 'code', state: 's1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...rest,
   };
   return { query, verifier, client_id };
}

/** Approves and returns what the app would send to the token endpoint. */
async function approved(owner = newOwner(), opts) {
   const { query, verifier, client_id } = request(opts);
   const url = new URL((await svc.approve(owner, query)).redirect_to);
   return { owner, url, body: { grant_type: 'authorization_code', client_id, code: url.searchParams.get('code'), code_verifier: verifier, redirect_uri: query.redirect_uri } };
}
async function connected(owner, opts) {
   const a = await approved(owner, opts);
   return { owner: a.owner, client_id: a.body.client_id, ...(await svc.token(a.body)) };
}
const refresh = (c, opts) => svc.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: c.refresh_token }, opts);

describe('oauth: registration and requests', () => {
   it('sends players only to secure sites or apps on their own computer', () => {
      for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'myapp://cb', 'nonsense', 'https://a@claude.ai/', 'https://claude.ai/#x']) {
         assert.throws(() => svc.registerClient({ redirect_uris: [CLAUDE, uri] }), code('invalid_redirect_uri'), uri);
      }
      for (const uri of [CLAUDE, 'http://localhost/callback', 'http://127.0.0.1:33418/', 'cursor://anysphere.cursor-mcp/oauth/callback']) {
         assert.equal(svc.registerClient({ redirect_uris: [uri] }).token_endpoint_auth_method, 'none', uri);
      }
      assert.throws(() => svc.registerClient({}), code('invalid_client_metadata'));
   });

   it('names an app by its address, unless we know it; a claimed name counts only for local apps', async () => {
      const app = async (opts) => (await svc.describeRequest(request(opts).query)).app;
      assert.deepEqual(await app(), { name: 'Claude', host: 'claude.ai', published_by: null, known: true, local: false });
      assert.deepEqual(await app({ redirect: 'https://evil.example/cb', name: 'Claude' }), { name: 'evil.example', host: 'evil.example', published_by: null, known: false, local: false });
      assert.deepEqual(await app({ redirect: 'http://localhost/callback', name: 'Claude Code<b>' }), { name: 'Claude Codeb', host: null, published_by: null, known: false, local: true });
   });

   it('answers only at a registered address, ignoring the port of a local app', async () => {
      const local = request({ redirect: 'http://localhost/callback' }).query;
      assert.ok(await svc.describeRequest({ ...local, redirect_uri: 'http://localhost:51234/callback' }));
      await assert.rejects(svc.describeRequest({ ...local, redirect_uri: 'http://localhost:51234/other' }), code('invalid_request'));
      await assert.rejects(svc.describeRequest({ ...local, redirect_uri: CLAUDE }), code('invalid_request'));
      await assert.rejects(svc.describeRequest({ ...request().query, redirect_uri: `${CLAUDE}/x` }), code('invalid_request'));
      await assert.rejects(svc.describeRequest({ ...request().query, redirect_uri: 'https://claude.ai:444/api/mcp/auth_callback' }), code('invalid_request'));
   });

   it('refuses unknown apps, missing PKCE and other servers', async () => {
      const { query } = request();
      for (const [change, name] of [
         [{ client_id: undefined }, 'invalid_client'], [{ client_id: 'nope' }, 'invalid_client'],
         [{ client_id: Buffer.from('{"r":["javascript:alert(1)"]}').toString('base64url') }, 'invalid_client'],
         [{ code_challenge: undefined }, 'invalid_request'], [{ code_challenge_method: 'plain' }, 'invalid_request'],
         [{ response_type: 'token' }, 'unsupported_response_type'], [{ resource: 'https://evil.example/mcp' }, 'invalid_target'],
         [{ state: ['a', 'b'] }, 'invalid_request'],
      ]) await assert.rejects(svc.describeRequest({ ...query, ...change }), code(name), JSON.stringify(change));
      for (const resource of ['https://api.traveler.moe/mcp', 'https://genshin-api.deve.sh/mcp/']) assert.ok(await svc.describeRequest({ ...query, resource }));
   });

   it('cancel and approve both return state and iss to the app', async () => {
      const cancel = new URL((await svc.describeRequest(request().query)).cancel_url);
      const { url } = await approved();
      for (const u of [cancel, url]) {
         assert.equal(u.origin + u.pathname, CLAUDE);
         assert.equal(u.searchParams.get('state'), 's1');
         assert.equal(u.searchParams.get('iss'), svc.serverMetadata().issuer);
      }
      assert.equal(cancel.searchParams.get('error'), 'access_denied');
   });
});

describe('oauth: tokens', () => {
   it('gives read access to the approved scope and stores only hashes', async () => {
      const c = await connected();
      assert.equal(c.scope, 'wishes:read');
      assert.deepEqual(await svc.findAccess(c.access_token), { keyHash: c.owner, features: ['wishes'] });
      const { rows } = await (await getDb()).execute(sql`select * from oauth_tokens`);
      assert.ok(!JSON.stringify(rows).includes(c.access_token) && !JSON.stringify(rows).includes(c.refresh_token));
   });

   it('a refresh token or code is not an access token', async () => {
      const { body } = await approved();
      const c = await connected();
      for (const t of [body.code, c.refresh_token, 'x', '', undefined]) assert.equal(await svc.findAccess(t), null);
   });

   it('a code needs its verifier, app and address, and expires', async () => {
      for (const change of [{ code_verifier: 'wrong' }, { code_verifier: undefined }, { client_id: 'other' }, { redirect_uri: 'https://claude.ai/other' }]) {
         const { body } = await approved();
         await assert.rejects(svc.token({ ...body, ...change }), code('invalid_grant'), JSON.stringify(change));
      }
      const { body } = await approved();
      await assert.rejects(svc.token(body, { now: Date.now() + svc.CODE_TTL_MS + 1 }), code('invalid_grant'));
   });

   it('a code used twice ends the connection', async () => {
      const { body } = await approved();
      const { access_token } = await svc.token(body);
      await assert.rejects(svc.token(body), code('invalid_grant'));
      assert.equal(await svc.findAccess(access_token), null);
   });

   it('refresh rotates; a quick repeat is forgiven, a late one ends the connection', async () => {
      const first = await connected();
      const second = await refresh(first);
      assert.ok(await svc.findAccess(second.access_token));
      const repeat = await refresh(first); // the app never got our answer
      assert.ok(await svc.findAccess(repeat.access_token) && await svc.findAccess(second.access_token));
      await assert.rejects(refresh(first, { now: Date.now() + svc.REUSE_GRACE_MS + 1000 }), code('invalid_grant'));
      assert.equal(await svc.findAccess(repeat.access_token), null);
   });

   it('two refreshes at the same moment both work', async () => {
      const c = await connected();
      for (const r of await Promise.all([refresh(c), refresh(c)])) assert.ok(await svc.findAccess(r.access_token));
   });

   it('access expires in a day; an unused connection in 90', async () => {
      const c = await connected();
      assert.equal(await svc.findAccess(c.access_token, { now: Date.now() + DAY + 1000 }), null);
      await assert.rejects(refresh(c, { now: Date.now() + 91 * DAY }), code('invalid_grant'));
   });

   it('refuses other grants, servers and apps', async () => {
      const c = await connected();
      await assert.rejects(svc.token(undefined), code('unsupported_grant_type'));
      await assert.rejects(svc.token({ grant_type: 'client_credentials' }), code('unsupported_grant_type'));
      await assert.rejects(refresh({ ...c, client_id: 'other' }), code('invalid_grant'));
      await assert.rejects(svc.token({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id, resource: 'https://evil.example' }), code('invalid_target'));
   });

   it('an app can sign itself out', async () => {
      const c = await connected();
      await svc.revokeToken('unknown');
      await svc.revokeToken(c.refresh_token);
      assert.equal(await svc.findAccess(c.access_token), null);
   });
});

describe('oauth: connected apps', () => {
   it('lists completed connections only, and disconnects just your own', async () => {
      const c = await connected();
      await approved(c.owner); // never collected
      const apps = await svc.listConnections(c.owner);
      assert.deepEqual(apps.map((a) => a.app), ['Claude']);
      await assert.rejects(svc.disconnect(newOwner(), apps[0].id), NotFoundError);
      await assert.rejects(svc.disconnect(c.owner, 'x'), NotFoundError);
      await svc.disconnect(c.owner, apps[0].id);
      assert.equal(await svc.findAccess(c.access_token), null);
      assert.deepEqual(await svc.listConnections(c.owner), []);
   });

   it('keeps the newest connections, up to a limit', async () => {
      const first = await connected();
      for (let i = 0; i < svc.MAX_CONNECTIONS; i++) await connected(first.owner);
      assert.equal((await svc.listConnections(first.owner)).length, svc.MAX_CONNECTIONS);
      assert.equal(await svc.findAccess(first.access_token), null);
   });
});
