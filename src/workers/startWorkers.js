// Spawn multiple worker processes (WORKER_COUNT) for convenience:
//   npm run workers

import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import 'dotenv/config';

const WORKER_COUNT = Number(process.env.WORKER_COUNT || 3);
const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'worker.js');

function startAll() {
  for (let i = 0; i < WORKER_COUNT; i++) {
    const child = spawn(process.execPath, [workerPath, String(i)], { stdio: 'inherit' });
    child.on('exit', (code) => {
      console.error(`[workers] Worker ${i} exited with code ${code}`);
      process.exit(code ?? 1);
    });
  }
  console.log(`[workers] Started ${WORKER_COUNT} workers`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) startAll();
