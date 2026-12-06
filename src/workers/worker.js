// Distributed worker: consumes crawl tasks from its RabbitMQ queue,
// fetches + parses the page, publishes results, then acknowledges.
//
// Usage:  node src/workers/worker.js [queueIndex]
//         WORKER_COUNT=3 → queue indexes 0,1,2
//
// Retry model: on failure the worker republishes the task to its own queue
// after a backoff (simple retry). Retries are exhausted → dead-letter queue
// + frontier marked failed. The message is acked only after success or after
// the failure has been fully handled (retried/dead-lettered).

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { connectDatabase } from '../config/database.js';
import { connectRabbitMQ, getChannel, consume, closeRabbitMQ } from '../config/rabbitmq.js';
import { setupQueues, taskQueueName, publishResult, publishCrawlTask, publishToDeadLetter } from '../queue/publisher.js';
import { fetchPage } from '../crawler/fetcher.js';
import { parsePage } from '../crawler/parser.js';
import { normalizeUrl, getDomain } from '../crawler/urlNormalizer.js';
import Url from '../models/Url.js';
import Worker from '../models/Worker.js';
import { heartbeat } from '../scheduler/heartbeats.js';

const MAX_RETRIES = Number(process.env.MAX_RETRIES || 3);
const BASE_RETRY_DELAY_MS = Number(process.env.CRAWL_DELAY_MS || 2000) * 3;
const WORKER_COUNT = Number(process.env.WORKER_COUNT || 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function processTask(task) {
  const { url, taskId } = task;
  const queueName = task.queueName || taskQueueName(0);
  const normalizedUrl = task.normalizedUrl || normalizeUrl(url);
  const domain = task.domain || getDomain(url);

  try {
    if (!url) throw new Error('Task missing url');

    const { html, status, finalUrl } = await fetchPage(url);
    const parsed = parsePage(html, finalUrl);

    await publishResult({
      taskId,
      url,
      normalizedUrl,
      domain,
      httpStatus: status,
      crawledAt: new Date().toISOString(),
      ...parsed,
    });
    // Success → consume() acks the message.
  } catch (err) {
    const message = err?.message || String(err);
    console.error(`[worker:${queueName}] Failed ${url}: ${message}`);

    const currentRetry = Number(task.retryCount || 0);
    if (currentRetry < MAX_RETRIES) {
      const retryTask = { ...task, retryCount: currentRetry + 1 };
      // Exponential-ish backoff so we do not hammer a failing site.
      await sleep(BASE_RETRY_DELAY_MS * (currentRetry + 1));
      await publishCrawlTask(queueName, retryTask);
    } else {
      await publishToDeadLetter({ ...task, error: message, failedAt: new Date().toISOString() });
      if (normalizedUrl) {
        await Url.updateOne(
          { normalizedUrl },
          { $set: { status: 'failed', lastError: message, lastCrawledAt: new Date() } }
        );
      }
    }
    // Failure handled → ack (no infinite redelivery loop). Crash recovery for
    // tasks lost mid-retry is the scheduler's stale in_progress re-claim.
  }
}

async function main() {
  const queueIndex = Number(process.argv[2] ?? process.env.WORKER_INDEX ?? 0);
  const queueName = taskQueueName(queueIndex);
  const workerId = `${queueName}-${process.pid}`;

  await connectDatabase();
  await connectRabbitMQ();
  await setupQueues(WORKER_COUNT);

  const ch = await getChannel(`worker-${queueIndex}`);
  await consume(ch, queueName, processTask, { prefetch: 1 });

  await Worker.updateOne(
    { workerId },
    { $set: { queueName, status: 'idle', lastHeartbeat: new Date() } },
    { upsert: true }
  );
  const stopHeartbeat = heartbeat(workerId, queueName);

  console.log(`[worker] ${workerId} listening on ${queueName}`);

  const shutdown = async () => {
    console.log(`[worker] ${workerId} shutting down`);
    stopHeartbeat();
    await Worker.updateOne({ workerId }, { $set: { status: 'offline' } });
    await closeRabbitMQ();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(`[worker] Fatal: ${err.message}`);
    process.exit(1);
  });
}
