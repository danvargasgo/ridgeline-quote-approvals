import express from 'express';
import { changeStage } from './quote-store.js';
import { canViewQuote, decide, isSpecialist, RequestError } from './workflow.js';

export function createApp({ quotes, approvers }) {
  const app = express();
  const router = express.Router();
  app.disable('x-powered-by');

  router.use((req, res, next) => {
    const actor = approvers.get(req.get('X-User-Id'));
    if (!actor) {
      throw new RequestError(401, 'unknown_identity', 'Provide a valid X-User-Id.');
    }
    req.actor = actor;
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/', async (req, res) => {
    const filter = isSpecialist(req.actor) ? {} : { approver_id: req.actor.approver_id };
    const rows = await quotes.find(filter, {
      projection: { _id: 0, draft: 0, audit_history: 0 },
    }).sort({ draft_id: 1 }).toArray();
    res.json(rows);
  });

  router.param('id', async (req, res, next, id) => {
    const quote = await quotes.findOne({ _id: id }, { projection: { _id: 0 } });
    if (!quote) throw new RequestError(404, 'quote_not_found', 'Quote not found.');
    if (!canViewQuote(req.actor, quote)) {
      throw new RequestError(403, 'forbidden', 'This user cannot access this quote.');
    }
    req.quote = quote;
    next();
  });

  router.get('/:id', (req, res) => res.json(req.quote));

  const json = express.json({ limit: '8kb' });
  for (const decision of ['approve', 'reject']) {
    router.post(`/:id/${decision}`, json, async (req, res) => {
      const transition = decide(req.quote, req.actor, decision, req.body);
      const updated = await changeStage(quotes, req.quote, req.actor, transition);
      if (!updated) {
        throw new RequestError(409, 'quote_changed', 'The quote changed. Fetch its current state before retrying.');
      }
      res.json(updated);
    });
  }

  app.use('/api/quotes', router);
  app.use((req, res) => res.status(404).json({ error: 'route_not_found', message: 'Route not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof RequestError) {
      return res.status(error.status).json({ error: error.code, message: error.message });
    }
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'Provide a valid JSON request body.' });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: 'body_too_large', message: 'Request body is too large.' });
    }
    console.error('Quote API request failed:', error.name);
    return res.status(500).json({ error: 'internal_error', message: 'The request could not be completed.' });
  });

  return app;
}
