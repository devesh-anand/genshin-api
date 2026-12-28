import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';

const rateLimiter = rateLimit({
   windowMs: 60 * 1000, // 1 minute
   max: 100,
   standardHeaders: true,
   legacyHeaders: false,
   keyGenerator: rateLimitKey, // real client IP, incl. behind Cloudflare (lib/clientIp.js)
   message: { error: 'Too many requests. Please try again in a minute.' },
});

export default rateLimiter;

/**
 * Tighter limit for /showcase: each miss costs a request to Enka.Network, which rate-limits us
 * in turn. 10 lookups a minute per IP is plenty for a person and stops UID enumeration.
 */
export const showcaseRateLimiter = rateLimit({
   windowMs: 60 * 1000,
   max: 10,
   standardHeaders: true,
   legacyHeaders: false,
   keyGenerator: rateLimitKey,
   message: { error: 'Too many showcase lookups. Please try again in a minute.' },
});

/**
 * New private keys only (`create: true` on an upload): there is no sign-up, so this is what stops
 * one address from filling the database with empty or fake players. Generous for shared addresses.
 */
export const newPlayerRateLimiter = rateLimit({
   windowMs: 60 * 60 * 1000,
   max: 20,
   standardHeaders: true,
   legacyHeaders: false,
   keyGenerator: rateLimitKey,
   skip: (req) => req.body?.create !== true,
   message: { error: 'Too many new wish pages from this network. Please try again in an hour.' },
});

/** Opening the approval page can make us fetch an address the caller chose (features/oauth/clientDocument.js). */
export const appRequestRateLimiter = rateLimit({
   windowMs: 60 * 1000,
   max: 20,
   standardHeaders: true,
   legacyHeaders: false,
   keyGenerator: rateLimitKey,
   message: { error: 'Too many connection requests. Please try again in a minute.' },
});
