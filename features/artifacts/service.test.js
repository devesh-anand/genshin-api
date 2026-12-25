// Runs against the real data/ directory — invariants only, no exact counts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as svc from './service.js';

describe('artifacts service', () => {
   it('listArtifacts returns entries and filters case-insensitively', async () => {
      const all = await svc.listArtifacts();
      assert.ok(all.length > 0);
      const value = all.find((e) => e.data.rarity != null)?.data.rarity;
      if (value != null) {
         const filtered = await svc.listArtifacts({ rarity: String(value).toUpperCase() });
         assert.ok(filtered.length > 0);
         assert.ok(filtered.every((e) => String(e.data.rarity).toLowerCase() === String(value).toLowerCase()));
      }
   });

   it('listArtifacts sorts by name', async () => {
      const names = (await svc.listArtifacts({ sort: 'name' })).map((e) => e.data.name).filter(Boolean);
      assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
   });

   it('getArtifact returns the full record, or null', async () => {
      assert.equal((await svc.getArtifact('a-day-carved-from-rising-winds'))?.constructor, Object);
      assert.equal(await svc.getArtifact('definitely-not-real'), null);
   });

   it('findArtifact resolves its own display name', async () => {
      const entry = await svc.getArtifact('a-day-carved-from-rising-winds');
      const { slug } = await svc.findArtifact(entry.name);
      assert.ok(slug, 'expected a confident match');
      assert.equal((await svc.getArtifact(slug)).name, entry.name);
   });

   it('labels bonuses by pieces needed: 1pc for one-piece sets, else 2pc and 4pc', async () => {
      for (const { slug, data } of await svc.listArtifacts()) {
         const expected = Object.keys(data.pieces).length === 1 ? ['1pc'] : ['2pc', '4pc'];
         assert.deepEqual(Object.keys(data.bonus), expected, slug);
         assert.ok(Object.values(data.bonus).every(Boolean), `${slug} has an empty bonus`);
      }
   });

   it('toSummary has a stable shape', async () => {
      const [entry] = await svc.listArtifacts();
      assert.deepEqual(Object.keys(svc.toSummary(entry)), ['key', 'name', 'rarity', 'bonus', 'img']);
   });
});

describe('artifacts service: model-facing helpers', () => {
   it('resolveArtifact finds entries by display name, or throws NotFoundError', async () => {
      const [first] = await svc.listArtifacts();
      const resolved = await svc.resolveArtifact(first.data.name).catch((e) => e);
      // Display names can be shared (→ ambiguous), so accept a match or a suggestion that includes it.
      assert.ok(resolved.slug === first.slug || resolved.suggestions?.includes(first.slug), JSON.stringify(resolved));
      await assert.rejects(svc.resolveArtifact('zzzzzzzzzz'), (e) => e.status === 404);
   });

   it('describeArtifact includes the key', async () => {
      const [first] = await svc.listArtifacts();
      assert.equal(svc.describeArtifact(first).key, first.slug);
   });
});
