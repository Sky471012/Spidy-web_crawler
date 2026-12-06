// Quick syntax + import check for all modules (no external services needed).
// Run: npm run verify

const files = [
  '../src/config/database.js',
  '../src/config/rabbitmq.js',
  '../src/models/Url.js',
  '../src/models/Page.js',
  '../src/models/Worker.js',
  '../src/crawler/urlNormalizer.js',
  '../src/crawler/fetcher.js',
  '../src/crawler/parser.js',
  '../src/utils/bloomFilter.js',
  '../src/utils/bloomStore.js',
  '../src/utils/consistentHashing.js',
  '../src/scheduler/politeness.js',
  '../src/scheduler/heartbeats.js',
  '../src/scheduler/scheduler.js',
  '../src/workers/worker.js',
  '../src/workers/startWorkers.js',
  '../src/processor/resultProcessor.js',
  '../src/queue/publisher.js',
  '../src/search/searchService.js',
  '../src/api/handlers.js',
  '../src/api/routes.js',
  '../src/server.js',
];

let failed = 0;
for (const file of files) {
  try {
    await import(file);
    console.log(`ok   ${file}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${file}: ${err.message}`);
  }
}

// Unit smoke tests for Bloom Filter + consistent hashing.
const { BloomFilter } = await import('../src/utils/bloomFilter.js');
const { ConsistentHashRing } = await import('../src/utils/consistentHashing.js');
const { normalizeUrl, getDomain, isCrawlableUrl } = await import('../src/crawler/urlNormalizer.js');

const bf = new BloomFilter(1000, 5);
bf.add('https://example.com/');
if (!bf.mightContain('https://example.com/')) throw new Error('Bloom filter false negative');
if (bf.mightContain('https://never-added.com/')) {
  // possible but unlikely with these params; just warn
  console.log('warn bloom false positive on empty set (unusual but allowed)');
}

const ring = new ConsistentHashRing(['q0', 'q1', 'q2'], 10);
const a = ring.getNode('example.com');
const b = ring.getNode('example.com');
if (a !== b) throw new Error('Consistent hashing not deterministic');
const nodes = new Set(['q0', 'q1', 'q2']);
if (!nodes.has(a)) throw new Error('Ring returned unknown node');

const n1 = normalizeUrl('HTTPS://Example.COM:443/path/?utm_source=x&b=2&a=1#frag');
const n2 = normalizeUrl('https://example.com/path?a=1&b=2');
if (n1 !== n2) throw new Error(`normalizeUrl mismatch: ${n1} vs ${n2}`);
if (getDomain('https://WWW.Example.com/x') !== 'www.example.com') throw new Error('getDomain failed');
if (isCrawlableUrl('https://example.com/image.png')) throw new Error('isCrawlableUrl should reject .png');
if (!isCrawlableUrl('https://example.com/article')) throw new Error('isCrawlableUrl should allow article');

if (failed > 0) {
  console.error(`\n${failed} module(s) failed to import`);
  process.exit(1);
}
console.log('\nAll modules loaded + smoke tests passed.');
