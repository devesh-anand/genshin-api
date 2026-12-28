import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
   applyNotices, eventListRows, noticeWindow, parseEvent, parseWish, problems, templateFields, wikiTime,
} from './timeline.mjs';

const wish = (over = {}) => {
   const f = {
      name: 'Test Banner 2026-12-16', type: 'Character Event', duration: 'event', time_start: '2026-12-16 11:00:00',
      time_start_offset: 'GMT+8', time_end: '2027-01-05 17:59:59', link: 'https://genshin.hoyoverse.com/en/news/detail/1', ...over,
   };
   return `{{Wish\n${Object.entries(f).map(([k, v]) => `|${k} = ${v}`).join('\n')}\n}}\n{{Wish Pool\n` +
      '|character_5_F = Nahida\n|character_4_F = Layla; Sucrose; Unknown Character\n|character_5   = Diluc; Jean\n}}';
};
const event = (over = {}) => {
   const f = {
      name: 'Test Event', type: 'In-Game', time_known: 'yes', time_start: '2026-12-18 10:00:00', time_end: '2026-12-28 03:59:59', ...over,
   };
   return `{{Event\n${Object.entries(f).map(([k, v]) => `|${k} = ${v}`).join('\n')}\n}}`;
};

describe('timeline: wiki pages', () => {
   it('templateFields ignores comments and other templates', () => {
      assert.deepEqual(templateFields('{{Wish\n|a = 1\n|b = <!--2-->\n}}\n{{Wish Pool\n|c = 3\n}}', 'Wish'), { a: '1', b: '' });
      assert.equal(templateFields('nothing', 'Wish'), null);
   });

   it('wikiTime keeps server times bare and puts the offset on global ones', () => {
      assert.equal(wikiTime('2027-01-05 17:59:59'), '2027-01-05 17:59:59');
      assert.equal(wikiTime('2026-12-16 11:00:00', 'GMT+8'), '2026-12-16 11:00:00+08:00');
      for (const bad of ['', undefined, 'TBA', '2027-01-05']) assert.equal(wikiTime(bad), null);
      assert.equal(wikiTime('2026-12-16 11:00:00', 'somewhere'), null);
   });

   it('parseWish reads dates and only the rate-up items', () => {
      const w = parseWish('Test Banner/2026-12-16', wish());
      assert.equal(w.key, 'test-banner-2026-12-16');
      assert.equal(w.name, 'Test Banner');
      assert.equal(w.kind, 'character-wish');
      assert.deepEqual(w.featured.map((f) => `${f.name} ${f.rarity}`), ['Nahida 5', 'Layla 4', 'Sucrose 4']);
   });

   it('a banner without published dates is left out, even when a comment guesses them', () => {
      assert.equal(parseWish('Test Banner/7.3', wish({ duration: 'unknown<!--event-->', time_start: '<!--2027-01-05 18:00:00-->' })), null);
      assert.equal(parseWish('Test Banner/7.3', wish({ time_end: '<!--2027-01-26 14:59:59-->' })), null);
   });

   it('a Chronicled Wish features every 5★ in it', () => {
      const page = wish({ type: 'Chronicled' }).replace('|character_5_F = Nahida\n|character_4_F = Layla; Sucrose; Unknown Character\n', '');
      assert.deepEqual(parseWish('X/2026-12-16', page).featured.map((f) => f.name), ['Diluc', 'Jean']);
   });

   it('parseEvent sorts events into kinds and skips the ones nobody plans around', () => {
      const kind = (group) => parseEvent('E', event({ group }))?.kind;
      assert.equal(kind('Kamera'), 'event');
      assert.equal(kind('Stygian Onslaught'), 'endgame');
      assert.equal(kind('Battle Pass'), 'battle-pass');
      assert.equal(kind('Miliastra Wonderland'), 'miliastra');
      assert.equal(kind('Test Run'), undefined);
      assert.equal(parseEvent('E', event({ type: 'Web' })).kind, 'web-event');
      assert.equal(parseEvent('E', event({ type: 'Collaboration' })), null);
      assert.equal(parseEvent('E', event({ time_end: '2050-01-01 00:00:00' })), null);
      assert.equal(parseEvent('E', event({ group: 'Flagship' })).flagship, true);
   });

   it('only links to HoYoverse sites are kept', () => {
      assert.equal(parseEvent('E', event({ link: 'https://www.hoyolab.com/article/1' })).url, 'https://www.hoyolab.com/article/1');
      for (const link of ['https://example.com/', 'https://nothoyolab.com/', 'javascript:alert(1)']) {
         assert.equal(parseEvent('E', event({ link })).url, null);
      }
   });

   it('eventListRows reads titles and days, not images', () => {
      const html = '<tr><th>Event</th></tr><tr><td>[[File:A.png|250px|link=A/2026]]<br>[[A/2026|A]]</td>' +
         '<td data-sort-value="2026-12-18 10:00:002026-12-28 03:59:59">x</td></tr>' +
         '<tr><td>[[B|B]]</td><td data-sort-value="2020-09-28 10:00:00none">x</td></tr>';
      assert.deepEqual(eventListRows(html), [
         { title: 'A/2026', start: '2026-12-18', end: '2026-12-28' }, { title: 'B', start: '2020-09-28', end: null },
      ]);
   });
});

describe('timeline: in-game notices', () => {
   const versions = [{ version: '7.3', start: '2026-12-16 11:00:00+08:00' }];
   const notice = (name, html) => ({ 1: { name: { EN: name }, nameFull: { EN: name }, description: { EN: html } } });

   it('noticeWindow reads both ways a notice gives its dates', () => {
      assert.deepEqual(noticeWindow('<p>Event Duration: <t class="t_lc">2026/12/23 10:00</t>&nbsp;- <t>2027/01/26 03:59</t></p><p>2027/01/01 00:00 - 2027/01/02 03:59</p>'),
         { start: '2026-12-23 10:00:00', version: null, end: '2027-01-26 03:59:59' });
      assert.deepEqual(noticeWindow('After the Version 7.3 update — 2027/01/05 17:59'),
         { start: null, version: '7.3', end: '2027-01-05 17:59:59' });
      assert.equal(noticeWindow('Permanently available after the Version 7.0 update'), null);
   });

   it('a notice corrects a wrong end date and says so', () => {
      const e = parseEvent('Test Event', event({ time_start: '2026-12-16 11:00:00', time_start_offset: 'GMT+8', time_end: '2027-01-16 14:59:59' }));
      const { entries, corrections } = applyNotices([e], notice('"Test Event"', 'After the Version 7.3 update – 2027/01/26 14:59'), versions);
      assert.equal(entries[0].end, '2027-01-26 14:59:59');
      assert.equal(entries[0].start, '2026-12-16 11:00:00+08:00');
      assert.equal(corrections.length, 1);
   });

   it('dates a notice confirmed stay after the notice is gone', () => {
      const e = parseEvent('Test Event', event({ time_start: '2026-12-16 11:00:00', time_start_offset: 'GMT+8', time_end: '2027-01-16 14:59:59' }));
      const { entries: saved } = applyNotices([e], notice('"Test Event"', 'After the Version 7.3 update – 2027/01/26 14:59'), versions);
      assert.equal(applyNotices([e], {}, versions, saved).entries[0].end, '2027-01-26 14:59:59');
      assert.equal(applyNotices([e], {}, versions, [{ ...e, end: '2027-01-20 14:59:59' }]).entries[0].end, e.end);
   });

   it("another round's notice with the same name changes nothing", () => {
      const e = parseWish('Epitome Invocation/2027-01-05', wish({ name: 'Epitome Invocation', time_start: '2027-01-05 18:00:00', time_start_offset: '', time_end: '2027-01-26 14:59:59' }));
      const { entries, corrections } = applyNotices([e], notice('Event Wish "Epitome Invocation"', 'After the Version 7.3 update — 2027/01/05 17:59'), versions);
      assert.deepEqual(entries, [e]);
      assert.deepEqual(corrections, []);
   });
});

describe('timeline: problems', () => {
   it('is empty for good data and names what is wrong otherwise', () => {
      const good = parseWish('A/2026-12-16', wish());
      assert.deepEqual(problems([good]), []);
      assert.match(problems([good, good]).join(), /listed twice/);
      assert.match(problems([{ ...good, featured: [] }]).join(), /features nobody/);
      assert.match(problems([]).join(), /no character banner/);
   });
});
