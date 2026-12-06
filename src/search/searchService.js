// MongoDB Atlas Search service. Kept separate from crawling logic.
//
// Requires an Atlas Search index named "default" on the pages collection —
// see README for the index definition. If the index is missing/not ready,
// we return a helpful 503 instead of crashing.

import Page from '../models/Page.js';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

// Build the $search stage: text match with fuzzy matching, optionally
// filtered by domain. Scoring is done by Atlas Search (searchScore).
function buildSearchStage(query, { domain } = {}) {
  const textClause = {
    text: {
      query,
      path: ['title', 'description', 'content'],
      fuzzy: { maxEdits: 2, prefixLength: 1 },
    },
  };

  if (domain) {
    return {
      $search: {
        index: 'default',
        compound: {
          must: [textClause],
          filter: [{ equals: { path: 'domain', value: domain } }],
        },
      },
    };
  }

  return {
    $search: {
      index: 'default',
      ...textClause,
    },
  };
}

/**
 * Search crawled pages with Atlas Search.
 * @param {string} q search query
 * @param {object} opts { page = 1, limit = 10, domain }
 * @returns {Promise<{results, total, page, limit}>}
 */
export async function searchPages(q, { page = 1, limit = DEFAULT_LIMIT, domain } = {}) {
  const query = String(q || '').trim();
  if (!query) {
    const e = new Error('Query parameter "q" is required');
    e.status = 400;
    throw e;
  }

  const safeLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const safePage = Math.max(Number(page) || 1, 1);
  const skip = (safePage - 1) * safeLimit;

  const pipeline = [
    buildSearchStage(query, { domain }),
    {
      $facet: {
        results: [
          { $sort: { score: { $meta: 'searchScore' } } },
          { $skip: skip },
          { $limit: safeLimit },
          {
            $project: {
              title: 1,
              url: 1,
              domain: 1,
              description: 1,
              crawledAt: 1,
              score: { $meta: 'searchScore' },
            },
          },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ];

  try {
    const [aggResult] = await Page.aggregate(pipeline).allowDiskUse(true);
    return {
      results: aggResult?.results || [],
      total: aggResult?.total?.[0]?.count || 0,
      page: safePage,
      limit: safeLimit,
    };
  } catch (err) {
    if (isSearchIndexError(err)) {
      const e = new Error(
        'Atlas Search index "default" is missing or not ready on the pages collection. ' +
          'Create it in MongoDB Atlas (see README → MongoDB Atlas Search Index).'
      );
      e.status = 503;
      e.code = 'SEARCH_INDEX_NOT_READY';
      throw e;
    }
    throw err;
  }
}

function isSearchIndexError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('index does not exist') ||
    msg.includes('searchnotenabled') ||
    msg.includes('textsearchnotenabled') ||
    (msg.includes('$search') && msg.includes('index')) ||
    err?.code === 68
  );
}
