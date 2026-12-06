// Result processor: consumes extracted page data from the results queue,
// saves/updates the Page, marks the frontier URL completed, normalizes
// discovered links, deduplicates, and enqueues new URLs.
//
// Run with:  npm run processor

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { connectDatabase } from '../config/database.js';
import { connectRabbitMQ, getChannel, consume, closeRabbitMQ } from '../config/rabbitmq.js';
import { setupQueues, RESULTS_QUEUE, taskQueueName, buildTaskMessage, publishCrawlTask } from '../queue/publisher.js';
import { normalizeUrl, getDomain, isCrawlableUrl } from '../crawler/urlNormalizer.js';
import { ConsistentHashRing } from '../utils/consistentHashing.js';
import { hydrateBloomFilter, bloomMightContain, bloomAdd } from '../utils/bloomStore.js';
import Page from '../models/Page.js';
import Url from '../models/Url.js';

const WORKER_COUNT = Number(process.env.WORKER_COUNT || 3);
const VIRTUAL_NODES = Number(process.env.VIRTUAL_NODES || 10);
const MAX_NEW_URLS_PER_PAGE = Number(process.env.MAX_NEW_URLS_PER_PAGE || 50);

let ring;

async function handleResult(result) {
  const { url, normalizedUrl, domain } = result;
  if (!normalizedUrl) throw new Error('Result missing normalizedUrl');

  // 1. Save / update the page document (upsert → no duplicate page records).
  await Page.updateOne(
    { normalizedUrl },
    {
      $set: {
        url,
        domain,
        title: result.title || '',
        description: result.description || '',
        headings: result.headings || [],
        content: result.content || '',
        outgoingLinks: result.outgoingLinks || [],
        httpStatus: result.httpStatus || 0,
        crawledAt: result.crawledAt ? new Date(result.crawledAt) : new Date(),
      },
      $setOnInsert: { normalizedUrl },
    },
    { upsert: true }
  );

  // 2. Mark frontier URL completed.
  await Url.updateOne(
    { normalizedUrl },
    { $set: { status: 'completed', lastCrawledAt: new Date(), lastError: null } }
  );

  // 3. Normalize + dedupe discovered links, then enqueue new ones.
  const discovered = result.outgoingLinks || [];
  let added = 0;

  for (const raw of discovered) {
    if (added >= MAX_NEW_URLS_PER_PAGE) break;

    const norm = normalizeUrl(raw);
    if (!norm || !isCrawlableUrl(norm)) continue;

    // Bloom filter fast path; Mongo unique index is the final check.
    if (bloomMightContain(norm)) continue;

    try {
      const doc = await Url.create({
        url: raw,
        normalizedUrl: norm,
        domain: getDomain(norm),
        status: 'pending',
      });
      bloomAdd(norm);
      added++;

      // Eagerly hand new URLs to a worker queue (also picked up by the
      // scheduler if this publish fails — pending status is the fallback).
      const queueName = ring.getNode(doc.domain) || taskQueueName(0);
      await publishCrawlTask(
        queueName,
        buildTaskMessage({ url: doc.url, normalizedUrl: doc.normalizedUrl, domain: doc.domain, queueName })
      );
    } catch (err) {
      // 11000 = duplicate key → already known, ignore.
      if (err?.code !== 11000) throw err;
    }
  }

  console.log(`[processor] Stored ${normalizedUrl} (+${added} new URLs)`);
}

async function main() {
  await connectDatabase();
  await connectRabbitMQ();
  await setupQueues(WORKER_COUNT);
  await hydrateBloomFilter();
  ring = new ConsistentHashRing(
    Array.from({ length: WORKER_COUNT }, (_, i) => taskQueueName(i)),
    VIRTUAL_NODES
  );

  const ch = await getChannel('processor');
  await consume(ch, RESULTS_QUEUE, handleResult, { prefetch: 5 });

  console.log(`[processor] Listening on ${RESULTS_QUEUE}`);

  const shutdown = async () => {
    await closeRabbitMQ();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(`[processor] Fatal: ${err.message}`);
    process.exit(1);
  });
}
