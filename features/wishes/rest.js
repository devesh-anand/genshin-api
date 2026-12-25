import express from 'express';
import { bearerKey, handle, noStore } from '../../lib/http.js';
import * as wishes from './service.js';

/** Room for a full batch of pulls as HoYoverse sends them (about 220 bytes each). */
export const SYNC_BODY_LIMIT = '256kb';

const router = express.Router();
router.use(noStore);

// Saving and exporting need `Authorization: Bearer <private key>`. Reading works without it for
// UIDs whose owner made their wishes public.
router.post('/sync', handle(async (req, res) => res.send(await wishes.syncPulls(bearerKey(req), req.body))));
router.get('/:uid', handle(async (req, res) => res.send(await wishes.getWishes(bearerKey(req), req.params.uid))));
router.get('/:uid/pulls', handle(async (req, res) =>
   res.send(await wishes.getPulls(bearerKey(req), req.params.uid, req.query))));
router.get('/:uid/export', handle(async (req, res) => {
   const file = await wishes.exportUigf(bearerKey(req), req.params.uid);
   res.set('Content-Disposition', `attachment; filename="wishes-${file.hk4e[0].uid}.json"`);
   res.send(file);
}));

export default router;
