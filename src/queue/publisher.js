// Queue naming + task publishing helpers shared by scheduler and workers.
//
// Topology:
//   spidey_crawl_0..N-1  durable task queues (one per worker)
//        |  workers consume, ack only after success/failure-handling
//        v
//   spidey_results       durable results queue (workers publish page data)
//        |  result processor consumes
//        v
//   spidey_dead          dead-letter queue (tasks that exhausted retries)
//
// Retry strategy: the worker republishes a failed task to its own task queue
// after a short delay (simple retry queue pattern). If the worker crashes
// mid-retry, the URL stays claimable in MongoDB and the scheduler re-claims
// stale in_progress rows, so tasks are never permanently lost.

import { getChannel, assertQueue, publishToQueue } from '../config/rabbitmq.js';

export const RESULTS_QUEUE = 'spidey_results';
export const TASK_QUEUE_PREFIX = 'spidey_crawl_';
export const DEAD_LETTER_QUEUE = 'spidey_dead';

export function taskQueueName(index) {
  return `${TASK_QUEUE_PREFIX}${index}`;
}

export function allTaskQueues(count) {
  return Array.from({ length: count }, (_, i) => taskQueueName(i));
}

// Declare all durable queues. Safe to call repeatedly (idempotent).
export async function setupQueues(workerCount) {
  const ch = await getChannel('setup');
  for (const q of allTaskQueues(workerCount)) {
    await assertQueue(ch, q, {
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': DEAD_LETTER_QUEUE,
      },
    });
  }
  await assertQueue(ch, RESULTS_QUEUE);
  await assertQueue(ch, DEAD_LETTER_QUEUE);
  console.log(`[queues] Ready (${workerCount} task queues, results, dead-letter)`);
}

// Simple message structure used everywhere.
export function buildTaskMessage({ url, normalizedUrl, domain, queueName, taskId, timestamp }) {
  return {
    url,
    normalizedUrl,
    domain,
    queueName,
    taskId: taskId || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    timestamp: timestamp || new Date().toISOString(),
  };
}

// Publish a crawl task to a specific worker queue (persistent message).
export async function publishCrawlTask(queueName, message) {
  const ch = await getChannel('publisher');
  await publishToQueue(ch, queueName, message);
}

// Publish extracted page data to the results queue.
export async function publishResult(result) {
  const ch = await getChannel('publisher');
  await publishToQueue(ch, RESULTS_QUEUE, result);
}

// Move an exhausted task to the dead-letter queue for inspection/replay.
export async function publishToDeadLetter(message) {
  const ch = await getChannel('publisher');
  await publishToQueue(ch, DEAD_LETTER_QUEUE, message);
}
