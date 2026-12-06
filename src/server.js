// Spidey — API server entry point.
// Starts Express + connects MongoDB Atlas. Scheduler / workers / processor
// run as separate processes (see package.json scripts).

import 'dotenv/config';
import express from 'express';
import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { closeRabbitMQ } from './config/rabbitmq.js';
import routes, { errorHandler } from './api/routes.js';
import { hydrateBloomFilter } from './utils/bloomStore.js';

const PORT = Number(process.env.PORT || 5000);

async function main() {
  await connectDatabase();
  // Hydrate the Bloom Filter so seeding + duplicate checks work immediately.
  await hydrateBloomFilter();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'spidey' }));
  app.use('/api', routes);
  app.use(errorHandler);

  const server = app.listen(PORT, () => {
    console.log(`[api] Spidey API server listening on http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    console.log('[api] Shutting down');
    server.close();
    await Promise.allSettled([disconnectDatabase(), closeRabbitMQ()]);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only start when executed directly (not when imported by tests/verify).
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(`[api] Fatal: ${err.message}`);
    process.exit(1);
  });
}