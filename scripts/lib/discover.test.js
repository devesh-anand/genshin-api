import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { discoverNewWeapons, weaponIsReleased } from './discover.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const page = (date) => `{{Weapon Infobox\n|releaseDate = ${date}\n}}`;

/** Fake yatta's weapon list and the wiki. `pages`: weapon name → wikitext (absent = no such page). */
function fakeSources(weapons, pages) {
   globalThis.fetch = async (url) => {
      const { hostname, searchParams } = new URL(url);
      if (hostname === 'gi.yatta.moe') {
         return Response.json({ data: { items: Object.fromEntries(weapons.map((w) => [w.id, w])) } });
      }
      const title = searchParams.get('titles');
      const content = pages[title];
      return Response.json({
         query: { pages: [content === undefined ? { title, missing: true } : { title, revisions: [{ slots: { main: { content } } }] }] },
      });
   };
}

describe('discoverNewWeapons', () => {
   it('splits new weapons into released and unreleased', async () => {
      fakeSources(
         [
            { id: 1, name: 'Old Sword' },
            { id: 2, name: 'Live Sword' },
            { id: 3, name: 'Future Sword' },
            { id: 4, name: 'Pageless Sword' },
            { id: 310001, name: 'Sword Skin' },
         ],
         { 'Live Sword': page('2021-02-23'), 'Future Sword': page('2999-12-31') }
      );
      const { released, unreleased } = await discoverNewWeapons(new Set(['old-sword']));
      assert.deepEqual(released.map((w) => w.slug), ['live-sword']);
      assert.deepEqual(unreleased.map((w) => w.slug), ['future-sword', 'pageless-sword']);
   });
});

describe('weaponIsReleased', () => {
   it('throws when the wiki gives no answer, rather than calling the weapon unreleased', async () => {
      globalThis.fetch = async () => new Response(null, { status: 404 });
      await assert.rejects(weaponIsReleased('Any Sword'), /wiki page for Any Sword/);
   });
});
