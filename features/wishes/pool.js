/**
 * Hand-kept: the standard 5★ pool, for telling a lost 50/50 (or 75/25) from a win.
 * Keys are slugified names. From the Fandom Wiki's Wanderlust Invocation and banner pages, 2026-12-25.
 * When a new 5★ joins the standard pool, add it to STANDARD and its own banner to FEATURED.
 */
export const STANDARD = {
   character: ['dehya', 'diluc', 'jean', 'keqing', 'mona', 'qiqi', 'tighnari', 'yumemizuki-mizuki'],
   weapon: [
      'amos-bow', 'aquila-favonia', 'lost-prayer-to-the-sacred-winds', 'primordial-jade-winged-spear', 'skyward-atlas',
      'skyward-blade', 'skyward-harp', 'skyward-pride', 'skyward-spine', 'wolfs-gravestone',
   ],
};

/**
 * Banners that featured a standard-pool item: [item, from, to], in the game server's local time.
 * Banners opening with a version update start at one moment worldwide, which is the evening before in
 * America. Those start at 15:00 the day before here; nothing else is open in that gap.
 */
export const FEATURED = {
   character: [
      ['keqing', '2021-02-17 18:00:00', '2021-03-02 15:59:59'],
      ['tighnari', '2022-08-23 15:00:00', '2022-09-09 17:59:59'],
      ['dehya', '2023-02-28 15:00:00', '2023-03-21 17:59:59'],
      ['yumemizuki-mizuki', '2025-02-11 15:00:00', '2025-03-04 17:59:59'],
   ],
   weapon: [
      ['amos-bow', '2020-09-27 15:00:00', '2020-10-18 17:59:59'],
      ['aquila-favonia', '2020-09-27 15:00:00', '2020-10-18 17:59:59'],
      ['lost-prayer-to-the-sacred-winds', '2020-10-20 18:00:00', '2020-11-10 14:59:59'],
      ['wolfs-gravestone', '2020-10-20 18:00:00', '2020-11-10 14:59:59'],
      ['skyward-harp', '2020-11-10 15:00:00', '2020-12-01 15:59:59'],
      ['skyward-atlas', '2020-12-22 15:00:00', '2021-01-12 15:59:59'],
      ['amos-bow', '2021-01-12 18:00:00', '2021-02-02 14:59:59'],
      ['skyward-pride', '2021-01-12 18:00:00', '2021-02-02 14:59:59'],
      ['primordial-jade-winged-spear', '2021-02-02 15:00:00', '2021-02-23 15:59:59'],
      ['wolfs-gravestone', '2021-02-23 18:00:00', '2021-03-16 14:59:59'],
      ['skyward-blade', '2021-03-16 15:00:00', '2021-04-06 15:59:59'],
      ['lost-prayer-to-the-sacred-winds', '2021-04-06 18:00:00', '2021-04-27 14:59:59'],
      ['skyward-harp', '2021-04-06 18:00:00', '2021-04-27 14:59:59'],
      ['aquila-favonia', '2021-05-18 18:00:00', '2021-06-08 14:59:59'],
      ['lost-prayer-to-the-sacred-winds', '2021-06-08 15:00:00', '2021-06-29 17:59:00'],
      ['skyward-pride', '2021-06-08 15:00:00', '2021-06-29 17:59:00'],
      ['skyward-atlas', '2021-06-29 18:00:00', '2021-07-20 14:59:59'],
      ['skyward-spine', '2021-07-20 15:00:00', '2021-08-10 17:59:00'],
      ['skyward-blade', '2021-08-10 18:00:00', '2021-08-31 14:59:59'],
      ['skyward-harp', '2021-12-14 18:00:00', '2022-01-04 14:59:59'],
      ['primordial-jade-winged-spear', '2022-01-04 15:00:00', '2022-01-25 17:59:59'],
      ['amos-bow', '2022-01-25 18:00:00', '2022-02-15 14:59:59'],
      ['primordial-jade-winged-spear', '2022-05-30 15:00:00', '2022-06-21 17:59:00'],
      ['lost-prayer-to-the-sacred-winds', '2022-07-12 15:00:00', '2022-08-02 17:59:59'],
      ['amos-bow', '2022-09-09 18:00:00', '2022-09-27 14:59:59'],
      ['primordial-jade-winged-spear', '2023-01-17 15:00:00', '2023-02-07 17:59:59'],
      ['amos-bow', '2023-05-02 18:00:00', '2023-05-23 14:59:59'],
      ['lost-prayer-to-the-sacred-winds', '2023-07-04 15:00:00', '2023-07-25 17:59:59'],
      ['primordial-jade-winged-spear', '2024-02-20 18:00:00', '2024-03-12 14:59:59'],
   ],
};

/** Whether a 5★ on an event banner was the featured one. `time` is 'YYYY-MM-DD HH:MM:SS', server time. */
export function wasFeatured(kind, item, time) {
   if (!STANDARD[kind].includes(item)) return true;
   return FEATURED[kind].some(([name, from, to]) => name === item && time >= from && time <= to);
}
