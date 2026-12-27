import express from 'express';
import { handle } from '../../lib/http.js';
import { getTimeline } from './service.js';

const router = express.Router();

router.get('/', handle(async (req, res) => res.send(await getTimeline({ kind: req.query.kind }))));

export default router;
