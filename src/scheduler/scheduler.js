// Scheduler: claims pending URLs from MongoDB, checks the Bloom Filter,
// applies domain politeness, maps domains to worker queues via consistent
// hashing, and publishes persistent crawl tasks to RabbitMQ.
//
// Run with:  npm run scheduler
// (It is safe to run multiple scheduler instances: claiming is atomic.)

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { connectDatabase } from '../config/database.js';
import { connectRabbitMQ, closeRabbitMQ } from '../config/rabbitmq.js';
import { setupQueues, taskQueueName, buildTaskMessage, publishCrawlTask } from '../queue/publisher.js';
import { ConsistentHashRing } from '../utils/consistentHashing.js';
import { hydrateBloomFilter, bloomMightContain, bloomAdd } from '../utils/bloomStore.js';
import { waitForDomainDelay, isAllowedByRobots } from './politeness.js';
import Url from '../models/Url.js';

const WORKER_COUNT = Number(process.env.WORKER_COUNT || 3);
const VIRTUAL_NODES = Number(process.env.VIRTUAL_NODES || 10);
const BATCH_SIZE = Number(process.env.SCHEDULER_BATCH_SIZE || 10);
const POLL_INTERVAL_MS = Number(process.env.SCHEDULER_POLL_MS || 2000);
const STALE_CLAIM_MS = 2 * 60 * 1000; // re-claim in_progress rows older than 2 min
const SCHEDULER_ID = `scheduler-${process.pid}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ring;

function buildRing() {
  const queues = Array.from({ length: WORKER_COUNT }, (_, i) => taskQueueName(i));
  ring = new ConsistentHashRing(queues, VIRTUAL_NODES);
}

// Atomically claim one pending URL. Uses findOneAndUpdate so concurrent
// schedulers can never claim the same document twice.
async function claimUrl() {
  // First, recover URLs stuck in_progress (worker crashed mid-task).
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);

  let doc = await Url.findOneAndUpdate(
    {
      $or: [
        { status: 'pending' },
        { status: 'in_progress', claimedAt: { $lt: staleBefore } },
      ],
    },
    {
      $set: { status: 'in_progress', claimedAt: now, claimedBy: SCHEDULER_ID },
    },
    { sort: { createdAt: 1 }, new: true }
  );

  return doc;
}

async function scheduleOne(doc) {
  // 1. Bloom filter pre-check (fast false-positive-tolerant duplicate check).
  if (bloomMightContain(doc.normalizedUrl)) {
    // Might be a duplicate. Confirm against MongoDB before dropping:
    // if a Page already exists for this URL, skip; otherwise it was only a
    // false positive (or a failed earlier attempt) — allow the crawl.
    const alreadyCrawled = await existsPage(doc.normalizedUrl);
    if (alreadyCrawled) {
      await Url.updateOne({ _id: doc._id }, { $set: { status: 'completed' } });
      return { scheduled: false, reason: 'duplicate' };
    }
  }
  bloomAdd(doc.normalizedUrl);

  // 2. robots.txt check.
  const allowed = await isAllowedByRobots(doc.url);
  if (!allowed) {
    await Url.updateOne(
      { _id: doc._id },
      { $set: { status: 'failed', lastError: 'Blocked by robots.txt', lastCrawledAt: new Date() } }
    );
    return { scheduled: false, reason: 'robots' };
  }

  // 3. Domain politeness delay (shared across scheduler instances in-process;
  //    workers also serialize per queue, so cross-process jitter is bounded).
  await waitForDomainDelay(doc.domain);

  // 4. Consistent hash: domain → worker queue.
  const queueName = ring.getNode(doc.domain) || taskQueueName(0);

  // 5. Publish persistent task.
  const message = buildTaskMessage({
    url: doc.url,
    normalizedUrl: doc.normalizedUrl,
    domain: doc.domain,
    queueName,
  });
  await publishCrawlTask(queueName, message);

  return { scheduled: true, queueName };
}

async function existsPage(normalizedUrl) {
  const Page = (await import('../models/Page.js')).default;
  return !!(await Page.exists({ normalizedUrl }));
}

async function runOnce() {
  let scheduled = 0;
  for (let i = 0; i < BATCH_SIZE; i++) {
    const doc = await claimUrl();
    if (!doc) break;
    try {
      const result = await scheduleOne(doc);
      if (result.scheduled) scheduled++;
      console.log(`[scheduler] ${result.scheduled ? 'Scheduled' : 'Skipped'} ${doc.normalizedUrl}${result.queueName ? ` → ${result.queueName}` : ` (${result.reason})`}`);
    } catch (err) {
      console.error(`[scheduler] Error on ${doc.normalizedUrl}: ${err.message}`);
      // Return to pending so another scheduler can pick it up.
      await Url.updateOne(
        { _id: doc._id },
        { $set: { status: 'pending', claimedAt: null, claimedBy: null, lastError: err.message } }
      );
    }
  }
  return scheduled;
}

async function main() {
  await connectDatabase();
  await connectRabbitMQ();
  await setupQueues(WORKER_COUNT);
  await hydrateBloomFilter();
  buildRing();

  console.log(`[scheduler] ${SCHEDULER_ID} started (workers=${WORKER_COUNT}, vnodes=${VIRTUAL_NODES})`);

  // Main loop: claim → politeness → hash → publish.
  let running = true;
  const stop = () => { running = false; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (running) {
    try {
      const count = await runOnce();
      if (count === 0) await sleep(POLL_INTERVAL_MS);
    } catch (err) {
      console.error(`[scheduler] Loop error: ${err.message}`);
      await sleep(POLL_INTERVAL_MS);
    }
  }

  await closeRabbitMQ();
  process.exit(0);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(`[scheduler] Fatal: ${err.message}`);
    process.exit(1);
  });
}
