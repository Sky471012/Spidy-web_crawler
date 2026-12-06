// Shared Bloom Filter instance, hydrated from MongoDB on startup so a
// restart does not lose all duplicate-detection knowledge.
//
// Note: the Bloom Filter is only a fast pre-check. MongoDB's unique index on
// normalizedUrl remains the final duplicate authority.

import { BloomFilter } from './bloomFilter.js';
import Url from '../models/Url.js';

const BLOOM_SIZE = Number(process.env.BLOOM_SIZE || 500000);
const BLOOM_HASHES = Number(process.env.BLOOM_HASHES || 5);
const HYDRATE_LIMIT = 100000;

let filter = new BloomFilter(BLOOM_SIZE, BLOOM_HASHES);
let hydrated = false;

// Load all known normalized URLs into the filter (bounded for very large DBs).
export async function hydrateBloomFilter() {
  if (hydrated) return filter;
  const cursor = Url.find({}, { normalizedUrl: 1, _id: 0 }).lean().cursor();
  let count = 0;
  for await (const doc of cursor) {
    if (doc.normalizedUrl) filter.add(doc.normalizedUrl);
    count++;
    if (count >= HYDRATE_LIMIT) break;
  }
  hydrated = true;
  console.log(`[bloom] Hydrated with ${count} URLs`);
  return filter;
}

export function getBloomFilter() {
  return filter;
}

export function bloomMightContain(normalizedUrl) {
  return filter.mightContain(normalizedUrl);
}

export function bloomAdd(normalizedUrl) {
  filter.add(normalizedUrl);
}
