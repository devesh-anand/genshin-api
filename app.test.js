// HTTP integration tests + structural checks that keep the codebase conventions honest.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { createApp, ROUTES } from './app.js';
import { ROOT_DIR } from './lib/paths.js';
import { useTestDatabase } from './db/testing.js';
import { createKey } from './features/players/service.js';

let server, base;
before(async () => {
   server = createApp({ rateLimit: false }).listen(0);
   await new Promise((r) => server.once('listening', r));
   base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (p) => {
   const res = await fetch(base + p);
   const type = res.headers.get('content-type') ?? '';
   return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
};

describe('REST API', () => {
   it('GET / says hello', async () => assert.equal((await get('/')).body, 'Welcome to genshin-api'));

   it('lists return slugs by default and summaries with ?details=true', async () => {
      for (const key of ['characters', 'weapons', 'artifacts', 'materials', 'enemies']) {
         const slugs = await get(`/${key}`);
         assert.equal(slugs.status, 200, key);
         assert.ok(slugs.body[key].length > 0 && typeof slugs.body[key][0] === 'string', key);
         const details = await get(`/${key}?details=true`);
         assert.equal(details.body[key][0].key, slugs.body[key][0], key);
      }
   });

   it('singular and plural mounts are equivalent', async () => {
      assert.deepEqual((await get('/character/nahida')).body, (await get('/characters/nahida')).body);
   });

   it('unknown entities are 404 with a message', async () => {
      for (const [p, msg] of [
         ['/characters/nope', 'Character not found.'],
         ['/weapons/nope', 'Weapon not found.'],
         ['/artifacts/nope', 'Artifact set not found.'],
         ['/materials/nope', 'Material not found.'],
         ['/enemies/nope', 'Enemy not found.'],
      ]) {
         const r = await get(p);
         assert.equal(r.status, 404, p);
         assert.deepEqual(r.body, { error: msg }, p);
      }
   });

   it('legacy character endpoints still work', async () => {
      assert.ok((await get('/characters/element/pyro')).body.characters.length > 0);
      assert.ok((await get('/characters/weapon/bow')).body.characters.length > 0);
      assert.ok((await get('/characters/imglist')).body.characters[0].key);
      assert.ok((await get('/characters/imglist/pyro')).body.characters[0].key);
   });

   it('search validates input and sets a 5-minute cache', async () => {
      assert.equal((await get('/search?q=a')).status, 400);
      const r = await get('/search?q=nahida');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
   });

   it('GET /weapons/:name includes stats at every level', async () => {
      const { status, body } = await get('/weapons/aqua-simulacra');
      assert.equal(status, 200);
      assert.equal(body.name, 'Aqua Simulacra'); // existing fields unchanged
      assert.equal(body.base_atk, 44.3);
      assert.deepEqual(body.stats.levels.at(-1), { level: 90, ascension: 6, atk: 542, sub_stat: 88.2 });
      assert.equal(body.stats.sub_stat.key, 'crit_dmg');
   });

   it('GET /timeline has a time per server, and rejects unknown kinds', async () => {
      const { status, body } = await get('/timeline?kind=endgame');
      assert.equal(status, 200);
      assert.deepEqual(Object.keys(body.entries[0].starts_at), Object.keys(body.servers));
      assert.ok(body.entries.every((e) => e.kind === 'endgame'));
      assert.equal((await get('/timeline?kind=nope')).status, 400);
   });

   it('health reports the showcase cache', async () => {
      const { body } = await get('/health');
      assert.ok(body.showcase_cache.max_entries > 0 && body.showcase_cache.max_bytes > 0);
      assert.ok(body.showcase_cache.bytes <= body.showcase_cache.max_bytes);
   });

   it('health is never cached', async () => {
      const r = await get('/health');
      assert.equal(r.body.status, 'ok');
      assert.equal(r.headers.get('cache-control'), 'no-store');
   });

   it('default cache header is 1 hour', async () => {
      assert.equal((await get('/weapons')).headers.get('cache-control'), 'public, max-age=3600');
   });
});

describe('REST planner', () => {
   const post = (p, body) =>
      fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
   const nahida = { type: 'character', name: 'nahida', level: { from: 1, to: 90 } };

   it('POST /planner/plan returns the plan', async () => {
      const res = await post('/planner/plan', { targets: [nahida] });
      assert.equal(res.status, 200);
      const plan = await res.json();
      assert.equal(plan.mora.ascension, 420000);
      assert.ok(plan.materials.some((m) => m.key === 'kalpalata-lotus' && m.quantity === 168));
   });

   it('POST /planner/plan applies an inventory', async () => {
      const plan = await (await post('/planner/plan', { targets: [nahida], inventory: { 'kalpalata lotus': 100 } })).json();
      assert.equal(plan.materials.find((m) => m.key === 'kalpalata-lotus').missing, 68);
   });

   it('POST /planner/farming groups by source and day', async () => {
      const res = await post('/planner/farming', { targets: [{ ...nahida, talents: { elemental_skill: { from: 1, to: 10 } } }], day: 'sunday' });
      assert.equal(res.status, 200);
      const f = await res.json();
      assert.equal(f.day, 'sunday');
      assert.ok(f.domains.length > 0);
   });

   it('invalid input is 400, unknown names are 404, GET is not allowed', async () => {
      assert.equal((await post('/planner/plan', { targets: [] })).status, 400);
      assert.equal((await post('/planner/plan', { targets: [{ type: 'character', name: 'nahida', level: { from: 90, to: 1 } }] })).status, 400);
      const missing = await post('/planner/plan', { targets: [{ type: 'character', name: 'zzzzzzzz', level: { from: 1, to: 2 } }] });
      assert.equal(missing.status, 404);
      assert.match((await missing.json()).error, /No character matches/);
      assert.equal((await fetch(base + '/planner/plan')).status, 404);
   });

   it('plans are not cached', async () => {
      assert.equal((await post('/planner/plan', { targets: [nahida] })).headers.get('cache-control'), null);
   });
});

describe('REST showcase', () => {
   // No network here: only paths that fail before any Enka request. Normalizing is covered
   // by features/showcase/service.test.js against a saved response.
   it('bad UIDs are 400 and errors are never cached', async () => {
      for (const uid of ['123', 'abcdefghi', '0123456789']) {
         const r = await get('/showcase/' + uid);
         assert.equal(r.status, 400);
         assert.match(r.body.error, /9 or 10 digits/);
         assert.equal(r.headers.get('cache-control'), 'no-store');
      }
   });
});

describe('REST players and wishes', () => {
   const UID = '800000000';
   const key = createKey();
   const call = (method, p, { body, auth = key } = {}) => fetch(base + p, {
      method,
      headers: { ...(auth && { authorization: `Bearer ${auth}` }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
   });
   // As long as HoYoverse's own records, to prove a full batch fits the body limit
   const pulls = Array.from({ length: 500 }, (_, i) => ({
      uid: UID, gacha_type: '301', item_id: '', count: '1', time: '2026-06-01 12:00:00', name: 'Prototype Rancour',
      lang: 'en-us', item_type: 'Weapon', rank_type: '4', id: String(1700000000000000000n + BigInt(i)),
   }));

   it('without a database they are 503, not cached, and game data still works', async () => {
      const r = await call('GET', '/players/me');
      assert.equal(r.status, 503);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal((await get('/characters/nahida')).status, 200);
   });

   describe('with a database', () => {
      let cleanup;
      before(async () => { cleanup = await useTestDatabase(); });
      after(() => cleanup());

      it('syncs a full batch, reads it back and exports it', async () => {
         const sync = await call('POST', '/wishes/sync', { body: { uid: UID, create: true, pulls } });
         assert.equal(sync.status, 200);
         assert.equal((await sync.json()).added, 500);
         const w = await call('GET', `/wishes/${UID}`);
         assert.equal((await w.json()).banners.character.total, 500);
         assert.equal((await (await call('GET', `/wishes/${UID}/pulls?limit=3`)).json()).items.length, 3);
         const file = await call('GET', `/wishes/${UID}/export`);
         assert.match(file.headers.get('content-disposition'), /wishes-800000000\.json/);
      });

      it('never lets a personal response be cached, errors included', async () => {
         for (const [p, auth, status] of [
            ['/players/me', key, 200], [`/wishes/${UID}`, key, 200], [`/wishes/${UID}/pulls`, key, 200], [`/wishes/${UID}/export`, key, 200],
            ['/players/me', null, 401], [`/wishes/${UID}`, null, 404], [`/wishes/${UID}/export`, null, 401], [`/players/${UID}`, null, 404],
         ]) {
            const r = await call('GET', p, { auth });
            assert.equal(r.status, status, p);
            assert.equal(r.headers.get('cache-control'), 'no-store', p);
         }
      });

      it('verification, sharing, reset and delete are wired up', async () => {
         const start = await (await call('POST', `/players/me/${UID}/verify/start`)).json();
         assert.ok(start.code);
         assert.equal((await call('PATCH', `/players/me/${UID}/sharing`, { body: { wishes: true } })).status, 400);
         const { key: next } = await (await call('POST', '/players/me/reset-key')).json();
         assert.equal((await call('GET', '/players/me')).status, 401);
         assert.equal((await call('DELETE', `/players/me/${UID}`, { auth: next })).status, 204);
         assert.equal((await call('GET', '/players/me', { auth: next })).status, 401);
      });
   });
});

describe('REST rate limiting', () => {
   it('limits new wish pages per address, but not later uploads', async () => {
      const cleanup = await useTestDatabase();
      const limited = createApp({ rateLimit: true }).listen(0);
      await new Promise((r) => limited.once('listening', r));
      const sync = (key, create) => fetch(`http://127.0.0.1:${limited.address().port}/wishes/sync`, {
         method: 'POST',
         headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-forwarded-for': '198.51.100.7' },
         body: JSON.stringify({ uid: '800000000', create, pulls: [] }),
      });
      try {
         const first = createKey();
         assert.equal((await sync(first, true)).status, 200);
         let res;
         for (let i = 0; i < 20; i++) res = await sync(createKey(), true);
         assert.equal(res.status, 429);
         assert.equal((await sync(first, false)).status, 200);
      } finally {
         limited.close();
         await cleanup();
      }
   });

   it('counts each client IP separately behind the proxy (trust proxy)', async () => {
      const limited = createApp({ rateLimit: true }).listen(0);
      await new Promise((r) => limited.once('listening', r));
      const url = `http://127.0.0.1:${limited.address().port}/health`;
      const as = (ip) => fetch(url, { headers: { 'x-forwarded-for': ip } });
      try {
         let res;
         for (let i = 0; i < 101; i++) res = await as('198.51.100.1');
         assert.equal(res.status, 429, 'client A should be limited after 100 requests');
         assert.equal((await as('198.51.100.2')).status, 200, 'client B must not share A\'s bucket');
      } finally {
         limited.close();
      }
   });
});

describe('codebase conventions', () => {
   const featuresDir = path.join(ROOT_DIR, 'features');
   const features = fs.readdirSync(featuresDir).filter((f) => fs.statSync(path.join(featuresDir, f)).isDirectory());
   const has = (f, file) => fs.existsSync(path.join(featuresDir, f, file));

   it('every feature has a service.js and a service.test.js', () => {
      for (const f of features) {
         assert.ok(has(f, 'service.js'), `features/${f}/service.js missing`);
         assert.ok(has(f, 'service.test.js'), `features/${f}/service.test.js missing`);
      }
   });

   it('every features/*/rest.js is mounted in app.js ROUTES', async () => {
      const mounted = new Set(ROUTES.map(([, router]) => router));
      for (const f of features.filter((f) => has(f, 'rest.js'))) {
         const { default: router } = await import(`./features/${f}/rest.js`);
         assert.ok(mounted.has(router), `features/${f}/rest.js is not in ROUTES (app.js)`);
      }
   });

   // Exception: a schema.js may import another schema.js, because foreign keys need the table object.
   it("features import other features only through their service.js", () => {
      for (const f of features) {
         for (const file of fs.readdirSync(path.join(featuresDir, f)).filter((x) => x.endsWith('.js'))) {
            const src = fs.readFileSync(path.join(featuresDir, f, file), 'utf8');
            for (const [, spec] of src.matchAll(/from\s+['"](\.\.\/[^'"]+)['"]/g)) {
               const m = /^\.\.\/([^/]+)\/(.+)$/.exec(spec);
               if (m && m[1] !== '..' && !spec.startsWith('../../')) {
                  if (file === 'schema.js' && m[2] === 'schema.js') continue;
                  assert.equal(m[2], 'service.js', `features/${f}/${file} imports ${spec} — use ../${m[1]}/service.js`);
               }
            }
         }
      }
   });

   it('services stay transport-agnostic (no express / req / res)', () => {
      for (const f of features) {
         const src = fs.readFileSync(path.join(featuresDir, f, 'service.js'), 'utf8');
         assert.ok(!/from ['"]express['"]/.test(src), `features/${f}/service.js imports express`);
         assert.ok(!/\b(req|res)\.(query|params|body|send|status)\b/.test(src), `features/${f}/service.js touches req/res`);
      }
   });
});
