import express from 'express';
import { bearerKey, handle, noStore } from '../../lib/http.js';
import * as players from './service.js';

const router = express.Router();
router.use(noStore);

// The caller's own UIDs. All need `Authorization: Bearer <private key>`.
router.get('/me', handle(async (req, res) => res.send(await players.listPlayers(bearerKey(req)))));
router.post('/me/reset-key', handle(async (req, res) => res.send(await players.resetKey(bearerKey(req)))));
// Before /me/:uid, which would take "apps" for a UID
router.get('/me/apps', handle(async (req, res) => res.send(await players.listApps(bearerKey(req)))));
router.post('/me/apps', handle(async (req, res) => res.send(await players.connectApp(bearerKey(req), req.body))));
router.delete('/me/apps/:id', handle(async (req, res) => {
   await players.disconnectApp(bearerKey(req), req.params.id);
   res.status(204).end();
}));
router.delete('/me/:uid', handle(async (req, res) => {
   await players.removePlayer(bearerKey(req), req.params.uid);
   res.status(204).end();
}));
router.post('/me/:uid/verify/start', handle(async (req, res) =>
   res.send(await players.startVerification(bearerKey(req), req.params.uid))));
router.post('/me/:uid/verify/check', handle(async (req, res) =>
   res.send(await players.checkVerification(bearerKey(req), req.params.uid))));
router.patch('/me/:uid/sharing', handle(async (req, res) =>
   res.send(await players.setSharing(bearerKey(req), req.params.uid, req.body))));

// What a UID shares publicly; 404 when nothing.
router.get('/:uid', handle(async (req, res) => res.send(await players.getPublicPlayer(req.params.uid))));

export default router;
