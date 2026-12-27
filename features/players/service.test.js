import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { useTestDatabase } from '../../db/testing.js';
import { getDb } from '../../lib/db.js';
import { NotFoundError, UnauthorizedError, ValidationError } from '../../lib/errors.js';
import { createHash } from 'crypto';
import * as oauth from '../oauth/service.js';
import * as svc from './service.js';

let cleanup;
before(async () => { cleanup = await useTestDatabase(); });
after(() => cleanup());

let nextUid = 800000000;
const newUid = () => String(nextUid++);
const showing = (signature) => async (uid) => ({ player: { uid, signature }, cached_until: '2026-12-25T10:00:00.000Z' });

async function newPlayer(uid = newUid()) {
   const key = svc.createKey();
   await svc.ensurePlayer(key, uid, { create: true });
   return { key, uid };
}
async function verify({ key, uid }) {
   const { code } = await svc.startVerification(key, uid);
   assert.deepEqual(await svc.checkVerification(key, uid, { lookup: showing(`hi ${code.toUpperCase()}!`) }), { verified: true });
}

describe('players: private keys', () => {
   it('stores only a hash of the key', async () => {
      const { key, uid } = await newPlayer();
      const { rows } = await (await getDb()).execute(sql`select * from players where uid = ${uid}`);
      assert.equal(rows.length, 1);
      assert.ok(!JSON.stringify(rows).includes(key));
   });

   it('refuses missing, malformed and unknown keys', async () => {
      const uid = newUid();
      for (const key of [undefined, '', 'short', `${svc.createKey()}x`, svc.createKey()]) {
         await assert.rejects(svc.listPlayers(key), UnauthorizedError);
         await assert.rejects(svc.ensurePlayer(key, uid), UnauthorizedError);
      }
   });

   it('holds several UIDs under one key, up to a limit', async () => {
      const { key } = await newPlayer();
      for (let i = 1; i < svc.MAX_UIDS_PER_KEY; i++) await svc.ensurePlayer(key, newUid());
      assert.equal((await svc.listPlayers(key)).players.length, svc.MAX_UIDS_PER_KEY);
      await assert.rejects(svc.ensurePlayer(key, newUid()), ValidationError);
   });

   it('keeps two keys claiming one UID apart', async () => {
      const a = await newPlayer();
      const b = await newPlayer(a.uid);
      await svc.removePlayer(b.key, b.uid);
      assert.equal((await svc.listPlayers(a.key)).players.length, 1);
   });

   it('reset: the new key has everything, the old one is dead and cannot start again unnoticed', async () => {
      const { key, uid } = await newPlayer();
      const { key: next } = await svc.resetKey(key);
      assert.equal((await svc.listPlayers(next)).players[0].uid, uid);
      await assert.rejects(svc.listPlayers(key), UnauthorizedError);
      await assert.rejects(svc.ensurePlayer(key, uid), UnauthorizedError);
      await assert.rejects(svc.resetKey(key), UnauthorizedError);
   });

   it('first uploads racing on one key make one row', async () => {
      const key = svc.createKey();
      const uid = newUid();
      const rows = await Promise.all([1, 2, 3].map(() => svc.ensurePlayer(key, uid, { create: true })));
      assert.equal(new Set(rows.map((r) => r.id)).size, 1);
   });

   it('names the game server from the UID', () => {
      for (const [uid, server] of [['600000000', 'america'], ['700000000', 'europe'], ['800000000', 'asia'],
         ['1800000000', 'asia'], ['900000000', 'tw_hk_mo'], ['100000000', 'china']]) {
         assert.equal(svc.serverOf(uid).server, server, uid);
      }
   });
});

describe('players: proving a UID and sharing', () => {
   it('nothing is public by default, and sharing needs proof first', async () => {
      const { key, uid } = await newPlayer();
      await assert.rejects(svc.getPublicPlayer(uid), NotFoundError);
      await assert.rejects(svc.setSharing(key, uid, { wishes: true }), ValidationError);
      await verify({ key, uid });
      await assert.rejects(svc.getPublicPlayer(uid), NotFoundError, 'proof alone shares nothing');
      assert.equal((await svc.setSharing(key, uid, { wishes: true })).sharing.wishes, true);
      assert.deepEqual((await svc.getPublicPlayer(uid)).shared, ['wishes']);
      await svc.setSharing(key, uid, { wishes: false });
      await assert.rejects(svc.getPublicPlayer(uid), NotFoundError);
   });

   it('a signature without the code is a "not yet", and the code stays the same', async () => {
      const { key, uid } = await newPlayer();
      const { code } = await svc.startVerification(key, uid);
      const r = await svc.checkVerification(key, uid, { lookup: showing('') });
      assert.equal(r.verified, false);
      assert.ok(r.check_again_at);
      assert.equal((await svc.startVerification(key, uid)).code, code);
   });

   it("one player's code never proves another's claim", async () => {
      const a = await newPlayer();
      const b = await newPlayer(a.uid);
      const { code } = await svc.startVerification(a.key, a.uid);
      await svc.startVerification(b.key, b.uid);
      assert.equal((await svc.checkVerification(b.key, b.uid, { lookup: showing(code) })).verified, false);
   });

   it('codes expire', async () => {
      const { key, uid } = await newPlayer();
      const { code } = await svc.startVerification(key, uid);
      const later = Date.now() + svc.CODE_TTL_MS + 1;
      await assert.rejects(svc.checkVerification(key, uid, { lookup: showing(code), now: later }), ValidationError);
      assert.notEqual((await svc.startVerification(key, uid, { now: later })).code, code);
   });

   it('the latest proof takes over a UID, and the earlier owner stops sharing', async () => {
      const a = await newPlayer();
      await verify(a);
      await svc.setSharing(a.key, a.uid, { wishes: true });
      await verify(await newPlayer(a.uid));
      await assert.rejects(svc.getPublicPlayer(a.uid), NotFoundError);
      const [mine] = (await svc.listPlayers(a.key)).players;
      assert.deepEqual([mine.verified, mine.sharing.wishes], [false, false]);
   });

   it('rejects unknown features and non-boolean switches', async () => {
      const p = await newPlayer();
      await verify(p);
      for (const bad of [undefined, {}, { builds: true }, { wishes: 'yes' }]) {
         await assert.rejects(svc.setSharing(p.key, p.uid, bad), ValidationError);
      }
   });
});

describe('players: connected apps', () => {
   const redirect = 'https://claude.ai/api/mcp/auth_callback';
   const verifier = 'v'.repeat(43);
   async function connect(key) {
      const { client_id } = oauth.registerClient({ redirect_uris: [redirect] });
      const { redirect_to } = await svc.connectApp(key, {
         client_id, response_type: 'code', code_challenge_method: 'S256',
         code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      const code = new URL(redirect_to).searchParams.get('code');
      return (await oauth.token({ grant_type: 'authorization_code', client_id, code, code_verifier: verifier })).access_token;
   }

   it('an app can read, and nothing else', async () => {
      const { key, uid } = await newPlayer();
      const access = await oauth.findAccess(await connect(key));
      assert.equal(await svc.onlyUid(access), uid);
      assert.equal((await svc.findReadable(access, uid, 'wishes')).owner, true);
      await assert.rejects(svc.findReadable(access, uid, 'later-feature'), NotFoundError);
      for (const act of [
         () => svc.ensurePlayer(access, uid), () => svc.findOwned(access, uid), () => svc.removePlayer(access, uid), () => svc.resetKey(access),
         () => svc.setSharing(access, uid, { wishes: false }), () => svc.startVerification(access, uid), () => svc.listApps(access), () => svc.connectApp(access, {}),
      ]) await assert.rejects(act(), UnauthorizedError);
   });

   it('asks which UID when several are saved', async () => {
      const { key, uid } = await newPlayer();
      const other = newUid();
      await svc.ensurePlayer(key, other);
      await assert.rejects(svc.onlyUid(key), (e) => e instanceof ValidationError && e.message.includes(uid) && e.message.includes(other));
   });

   it('resetting the link or deleting the last UID disconnects apps', async () => {
      const a = await newPlayer();
      const token = await connect(a.key);
      const { key } = await svc.resetKey(a.key);
      assert.equal(await oauth.findAccess(token), null);

      const second = newUid();
      await svc.ensurePlayer(key, second);
      const next = await connect(key);
      await svc.removePlayer(key, second);
      assert.ok(await oauth.findAccess(next), 'one UID is left');
      await svc.removePlayer(key, a.uid);
      await svc.ensurePlayer(key, a.uid, { create: true });
      assert.equal(await oauth.findAccess(next), null, 'must not come back with the same key');
   });
});
