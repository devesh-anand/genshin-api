import express from 'express';
import { handle, noStore } from '../../lib/http.js';
import * as oauth from './service.js';

/** OAuth clients read `error` as a code, not a sentence. */
// eslint-disable-next-line no-unused-vars
const oauthErrors = (err, req, res, next) => (err instanceof oauth.OAuthError
   ? res.status(err.status).send({ error: err.code, error_description: err.message })
   : next(err));

const router = express.Router();
router.use(noStore);
router.post('/register', handle(async (req, res) => res.status(201).send(oauth.registerClient(req.body))));
router.post('/token', handle(async (req, res) => res.send(await oauth.token(req.body))));
router.post('/revoke', handle(async (req, res) => {
   await oauth.revokeToken(req.body?.token);
   res.end();
}));
// For the website's approval page. Approving is POST /players/me/apps, which needs the private key.
router.get('/request', handle(async (req, res) => res.send(await oauth.describeRequest(req.query))));
router.use(oauthErrors);

export default router;

/** Discovery documents, at the paths clients look for. */
export const wellKnown = express.Router();
wellKnown.use(noStore);
wellKnown.get('/oauth-authorization-server', (req, res) => res.send(oauth.serverMetadata()));
wellKnown.get(['/oauth-protected-resource', '/oauth-protected-resource/mcp'], (req, res) =>
   res.send(oauth.resourceMetadata(req.get('host'))));
