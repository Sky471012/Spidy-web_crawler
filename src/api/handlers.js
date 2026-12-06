// REST API handlers. All handlers follow (req, res) => ... and errors are
// funneled through the async wrapper + errorHandler in routes.js/server.js.

import mongoose from 'mongoose';
import Url from '../models/Url.js';
import Page from '../models/Page.js';
import Worker from '../models/Worker.js';
import { normalizeUrl, getDomain, isCrawlableUrl } from '../crawler/urlNormalizer.js';
import { bloomAdd } from '../utils/bloomStore.js';
import { searchPages } from '../search/searchService.js';

const isValidId = (id) => mongoose.isValidObjectId(id);

// --- POST /api/seed ---------------------------------------------------------
export async function seedUrls(req, res) {
  const { urls } = req.body || {};
  if (!Array.isArray(urls) || urls.length === 0) {
    return res.status(400).json({ error: 'Body must be { urls: ["https://..."] }' });
  }
  if (urls.length > 100) {
    return res.status(400).json({ error: 'Maximum 100 seed URLs per request' });
  }

  const added = [];
  const skipped = [];
  const invalid = [];

  for (const raw of urls) {
    if (typeof raw !== 'string' || !raw.trim()) {
      invalid.push(raw);
      continue;
    }
    const normalized = normalizeUrl(raw.trim());
    if (!normalized || !isCrawlableUrl(normalized)) {
      invalid.push(raw);
      continue;
    }
    const domain = getDomain(normalized);
    try {
      const doc = await Url.create({ url: raw.trim(), normalizedUrl: normalized, domain, status: 'pending' });
      bloomAdd(normalized);
      added.push(doc.normalizedUrl);
    } catch (err) {
      if (err?.code === 11000) skipped.push(normalized); // already known
      else throw err;
    }
  }

  res.status(201).json({ added: added.length, skipped: skipped.length, invalid: invalid.length, urls: added });
}

// --- GET /api/frontier ------------------------------------------------------
export async function getFrontier(req, res) {
  const { status = 'pending', page = 1, limit = 25 } = req.query;
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const filter = {};
  if (['pending', 'in_progress', 'completed', 'failed'].includes(status)) {
    filter.status = status;
  }

  const [items, total] = await Promise.all([
    Url.find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .select('-__v')
      .lean(),
    Url.countDocuments(filter),
  ]);

  res.json({ total, page: safePage, limit: safeLimit, urls: items });
}

// --- GET /api/stats ---------------------------------------------------------
export async function getStats(req, res) {
  const [byStatus, pageCount, workerCount, recentWorkers] = await Promise.all([
    Url.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Page.countDocuments(),
    Worker.countDocuments({ status: { $ne: 'offline' } }),
    Worker.find({}).sort({ lastHeartbeat: -1 }).limit(10).select('workerId queueName status lastHeartbeat').lean(),
  ]);

  const statuses = { pending: 0, in_progress: 0, completed: 0, failed: 0 };
  for (const row of byStatus) statuses[row._id] = row.count;
  const totalUrls = Object.values(statuses).reduce((a, b) => a + b, 0);

  res.json({
    frontier: { total: totalUrls, ...statuses },
    pages: pageCount,
    workers: { active: workerCount, recent: recentWorkers },
  });
}

// --- GET /api/pages ---------------------------------------------------------
export async function getPages(req, res) {
  const { page = 1, limit = 20, domain } = req.query;
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);

  const filter = {};
  if (domain) filter.domain = String(domain).toLowerCase();

  const [items, total] = await Promise.all([
    Page.find(filter)
      .sort({ crawledAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .select('-__v -content')
      .lean(),
    Page.countDocuments(filter),
  ]);

  res.json({ total, page: safePage, limit: safeLimit, pages: items });
}

// --- GET /api/pages/:id -----------------------------------------------------
export async function getPageById(req, res) {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ error: 'Invalid page id' });

  const doc = await Page.findById(id).select('-__v').lean();
  if (!doc) return res.status(404).json({ error: 'Page not found' });
  res.json({ page: doc });
}

// --- GET /api/search?q= -----------------------------------------------------
export async function searchHandler(req, res) {
  const { q, page, limit, domain } = req.query;
  const result = await searchPages(q, { page, limit, domain });
  res.json(result);
}

// --- POST /api/retry/:id ----------------------------------------------------
export async function retryUrl(req, res) {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ error: 'Invalid url id' });

  const doc = await Url.findById(id);
  if (!doc) return res.status(404).json({ error: 'URL not found' });
  if (doc.status !== 'failed') {
    return res.status(400).json({ error: `Only failed URLs can be retried (current: ${doc.status})` });
  }

  // Reset to pending; the scheduler will claim and republish it.
  doc.status = 'pending';
  doc.retryCount = 0;
  doc.lastError = null;
  doc.claimedAt = null;
  doc.claimedBy = null;
  await doc.save();

  res.json({ message: 'URL queued for retry', url: { id: doc._id, normalizedUrl: doc.normalizedUrl, status: doc.status } });
}
