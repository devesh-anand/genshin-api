// Runs against the real data/ directory — invariants only, no exact counts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as svc from './service.js';

const at = (iso) => Date.parse(iso);

describe('timeline service', () => {
   it('a server time is a different moment on each server; a global time is not', () => {
      assert.deepEqual(svc.toInstants('2027-01-05 17:59:59'), {
         asia: '2027-01-05T09:59:59.000Z', europe: '2027-01-05T16:59:59.000Z', america: '2027-01-05T22:59:59.000Z',
      });
      assert.deepEqual(new Set(Object.values(svc.toInstants('2026-12-16 11:00:00+08:00'))), new Set(['2026-12-16T03:00:00.000Z']));
   });

   it('Abyss and Theater: cycles run without a gap from the start date to the one after today', () => {
      for (const day of ['2026-12-27', '2027-01-01', '2027-01-16', '2027-02-28', '2028-02-29', '2027-01-31']) {
         const now = at(`${day}T12:00:00Z`);
         const since = at('2026-08-12T03:00:00Z');
         for (const name of ['Spiral Abyss', 'Imaginarium Theater']) {
            const runs = svc.recurringEntries(now, since).filter((e) => e.name === name)
               .map((e) => ({ start: at(svc.toInstants(e.start).asia), end: at(svc.toInstants(e.end).asia) }));
            assert.ok(runs[0].start <= since && since <= runs[0].end, `${name} on ${day}`);
            assert.ok(runs.at(-2).start <= now && now <= runs.at(-2).end, `${name} on ${day}`);
            for (let i = 1; i < runs.length; i++) assert.equal(runs[i - 1].end + 1000, runs[i].start);
         }
      }
      const abyss = svc.recurringEntries(at('2026-12-27T12:00:00Z')).filter((e) => e.name === 'Spiral Abyss');
      assert.deepEqual(abyss.map((e) => e.start.slice(0, 10)), ['2026-12-16', '2027-01-16']);
   });

   it('every entry has a known kind, a unique key and ends after it starts', async () => {
      const { entries, versions, updated_at } = await svc.getTimeline();
      assert.ok(entries.length > 0 && versions.length > 0 && !Number.isNaN(at(updated_at)));
      assert.equal(new Set(entries.map((e) => e.key)).size, entries.length);
      for (const e of entries) {
         assert.ok(svc.KINDS.includes(e.kind), e.key);
         for (const server of Object.keys(svc.SERVERS)) assert.ok(at(e.starts_at[server]) < at(e.ends_at[server]), e.key);
      }
   });

   it('banners feature someone, and most of them are in our data', async () => {
      const { entries } = await svc.getTimeline();
      const banners = entries.filter((e) => e.kind.endsWith('-wish'));
      assert.ok(banners.length > 0);
      for (const b of banners) assert.ok(b.featured.some((f) => f.rarity === 5), b.key);
      const all = banners.flatMap((b) => b.featured);
      assert.ok(all.filter((f) => f.key).length > all.length * 0.8);
   });

   it('filters by kind and rejects unknown ones', async () => {
      const { entries } = await svc.getTimeline({ kind: 'endgame' });
      assert.ok(entries.length > 0 && entries.every((e) => e.kind === 'endgame'));
      await assert.rejects(svc.getTimeline({ kind: 'nope' }), (e) => e.status === 400);
   });

   it('getSchedule splits current from upcoming and leaves out what is over', async () => {
      const { versions } = await svc.getTimeline();
      const now = at(versions.at(-1).starts_at) + 3 * 86400000;
      const s = await svc.getSchedule({ server: 'america' }, now);
      assert.equal(s.server, 'america');
      assert.ok(s.current.length > 0);
      assert.ok(s.current.every((e) => at(e.starts_at) <= now && at(e.ends_at) > now && e.ends_in));
      assert.ok(s.upcoming.every((e) => at(e.starts_at) > now && e.starts_in));
      assert.ok(s.current.some((e) => e.kind === 'character-wish'));
   });

   it('reaches back to version 7.0 without passing on bookkeeping fields', async () => {
      const { versions, entries } = await svc.getTimeline();
      assert.equal(versions[0].version, '7.0');
      for (const v of versions) {
         assert.ok(entries.some((e) => e.kind === 'character-wish' && e.starts_at.asia === v.starts_at), v.version);
      }
      assert.ok(entries.every((e) => !('noticed' in e)));
   });

   it('duration shows the two largest units', () => {
      assert.equal(svc.duration(3 * 86400000 + 7.9 * 3600000), '3d 7h');
      assert.equal(svc.duration(5 * 3600000 + 12 * 60000), '5h 12m');
      assert.equal(svc.duration(59000), '0h 0m');
   });
});
