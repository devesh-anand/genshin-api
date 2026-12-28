/** MCP tools for wish histories — thin wrappers over ./service.js (no logic here). */
import { z } from '../../mcp/schema.js';
import { BANNERS } from './pity.js';
import { getPullsBrief, getWishesBrief, MAX_PAGE } from './service.js';

const uid = z.string().regex(/^[1-9]\d{8,9}$/).optional().describe(
   'Leave out for the player you are talking to: their app then asks them to connect their wishes once. ' +
   'Pass a UID (9 or 10 digits) for another player who made theirs public, or to pick one of several saved UIDs.'
);
/** Someone's own wishes need their approval; public ones, by UID, don't. */
const signIn = (args) => !args?.uid;

export async function tools() {
   return [
      {
         name: 'get_wishes',
         title: 'Get wish summary',
         signIn,
         description:
            'A player\'s wish (gacha) status per banner type: current pity, hard pity, whether the next 5★ is guaranteed, ' +
            '50/50s won and lost, average pulls per 5★, and the latest 5★ items with the pulls each took. Use for "what is ' +
            'my pity?", "am I guaranteed?" or "how lucky am I?". Data is as of `synced_at`: the player updates it with the ' +
            'traveler.moe desktop app. `at_least` means earlier pulls are unknown, so the count is a minimum; ' +
            '`guaranteed: null` means it can\'t be known yet.',
         inputSchema: { uid },
         handler: async (args, { user }) => getWishesBrief(user, args.uid),
      },
      {
         name: 'get_wish_history',
         title: 'Get wish history',
         signIn,
         description:
            'A player\'s individual wishes (pulls), newest first, with banner, item, rarity, server time and, for 4★ and 5★, ' +
            'how many pulls it took. Use for "when did I get Nahida?" or "what were my last 50 pulls?". Filter by rarity ' +
            'and banner to keep it short. For pity, guarantees and averages use get_wishes instead.',
         inputSchema: {
            uid,
            banner: z.enum(Object.keys(BANNERS)).optional().describe('Only this banner type. Default: all.'),
            rarity: z.number().int().min(3).max(5).optional().describe('Only this star rarity. Default: all.'),
            limit: z.number().int().min(1).max(MAX_PAGE).optional().describe('Max wishes to return (default 50).'),
            offset: z.number().int().min(0).optional().describe('Skip this many — pass next_offset from a previous call.'),
         },
         handler: async ({ uid: id, ...query }, { user }) => getPullsBrief(user, id, query),
      },
   ];
}
