// Route mounting + consistent error responses.

import { Router } from 'express';
import {
  seedUrls,
  getFrontier,
  getStats,
  getPages,
  getPageById,
  searchHandler,
  retryUrl,
} from './handlers.js';

const router = Router();

// Wrap async handlers so rejected promises reach the error middleware.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.post('/seed', wrap(seedUrls));
router.get('/frontier', wrap(getFrontier));
router.get('/stats', wrap(getStats));
router.get('/pages', wrap(getPages));
router.get('/pages/:id', wrap(getPageById));
router.get('/search', wrap(searchHandler));
router.post('/retry/:id', wrap(retryUrl));

// 404 for unknown API routes
router.use((req, res) => {
  res.status(404).json({ error: `Not found: ${req.method} ${req.originalUrl}` });
});

// Central error handler → consistent { error } JSON.
export function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) console.error(`[api] ${err.stack || err.message}`);
  res.status(status).json({ error: err.message || 'Internal server error' });
}

export default router;
