// Small shared helper: periodic worker heartbeat + domain politeness state.

import Worker from '../models/Worker.js';

export function heartbeat(workerId, queueName, intervalMs = 10000) {
  const timer = setInterval(async () => {
    try {
      await Worker.updateOne(
        { workerId },
        { $set: { lastHeartbeat: new Date(), queueName, status: 'busy' } }
      );
    } catch {
      // heartbeat failures are non-fatal
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
