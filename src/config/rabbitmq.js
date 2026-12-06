import amqplib from 'amqplib';

const RECONNECT_DELAY_MS = 5000;

let connection = null;
let channels = {}; // channelName -> channel

// Connect to RabbitMQ with simple retry logic.
export async function connectRabbitMQ(url = process.env.RABBITMQ_URL) {
  if (connection) return connection;

  if (!url) throw new Error('RABBITMQ_URL is not set. Add it to your .env file.');

  let attempt = 0;
  while (true) {
    attempt++;
    try {
      connection = await amqplib.connect(url);
      console.log('[rabbitmq] Connected');

      connection.on('error', (err) => {
        console.error(`[rabbitmq] Connection error: ${err.message}`);
      });
      connection.on('close', () => {
        console.warn('[rabbitmq] Connection closed');
        connection = null;
        channels = {};
      });

      return connection;
    } catch (err) {
      console.error(`[rabbitmq] Connect failed (attempt ${attempt}): ${err.message}`);
      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS));
    }
  }
}

// Get (or lazily create) a named channel.
export async function getChannel(name = 'default') {
  if (channels[name] && channels[name].connection) return channels[name];
  const conn = await connectRabbitMQ();
  const ch = await conn.createChannel();
  channels[name] = ch;
  return ch;
}

// Declare a durable queue (idempotent).
export async function assertQueue(ch, queueName, options = {}) {
  await ch.assertQueue(queueName, { durable: true, ...options });
}

// Send a persistent message (survives broker restart).
export function publishToQueue(ch, queueName, message) {
  const ok = ch.sendToQueue(queueName, Buffer.from(JSON.stringify(message)), {
    persistent: true,
    contentType: 'application/json',
  });
  if (!ok) {
    // Internal buffer full: wait for drain.
    return new Promise((resolve) => ch.once('drain', resolve));
  }
  return Promise.resolve();
}

// Consume with manual acknowledgements.
export async function consume(ch, queueName, handler, { prefetch = 1 } = {}) {
  await ch.prefetch(prefetch);
  await ch.consume(queueName, async (msg) => {
    if (!msg) return;
    try {
      const content = JSON.parse(msg.content.toString());
      await handler(content, msg);
      ch.ack(msg);
    } catch (err) {
      console.error(`[rabbitmq] Handler error on ${queueName}: ${err.message}`);
      // Reject and requeue so the task is not lost (worker crash safety).
      ch.nack(msg, false, true);
    }
  });
  console.log(`[rabbitmq] Consuming queue: ${queueName}`);
}

export async function closeRabbitMQ() {
  try {
    if (connection) await connection.close();
  } catch {
    // ignore close errors
  }
  connection = null;
  channels = {};
}
