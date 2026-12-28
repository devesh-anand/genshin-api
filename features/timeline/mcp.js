/** MCP tool for the timeline — a thin wrapper over ./service.js (no logic here). */
import { z } from '../../mcp/schema.js';
import { getSchedule, KINDS, SERVERS } from './service.js';

export async function tools() {
   return [
      {
         name: 'get_event_timeline',
         title: 'Get event timeline',
         description:
            'What is on in the game now and next: event wishes (banners) with the characters or weapons they feature, ' +
            'limited events, official web events, Spiral Abyss, Imaginarium Theater, Stygian Onslaught and the Battle Pass, each with its start, ' +
            'end and time left. Use for "who is on banner?", "what ends soon?" or "when does the Abyss reset?". Times ' +
            'differ per server, so pass the player\'s server if known. Only announced dates are listed; a banner that ' +
            'is missing has no published dates yet.',
         inputSchema: {
            server: z.enum(Object.keys(SERVERS)).optional().describe('Game server (default asia; TW/HK/Macao = asia).'),
            kind: z.enum(KINDS).optional().describe('Only this kind. "miliastra" is Miliastra Wonderland. Default: all.'),
         },
         handler: async (args) => getSchedule(args),
      },
   ];
}
