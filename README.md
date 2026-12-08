# Spidey — Distributed Web Crawler

A distributed web crawler built with **Node.js**, **MongoDB Atlas**, and **RabbitMQ**. It accepts seed URLs, distributes crawl tasks across multiple workers using consistent hashing, extracts page content with Axios + Cheerio, stores results in MongoDB Atlas, discovers new URLs, avoids duplicates with a Bloom Filter, respects robots.txt and per-domain politeness delays, and provides full-text search via **MongoDB Atlas Search**.

Backend-only. No frontend.

---

## Architecture & Workflow

```
                 ┌──────────────────────┐
  POST /api/seed │  API Server (Express)│  GET /api/search (Atlas Search)
  ──────────────►│  src/server.js       │◄─────────────────────────────
                 └──────────┬───────────┘
                            │ writes pending URLs
                            ▼
                 ┌──────────────────────┐        ┌─────────────────────┐
                 │  MongoDB Atlas       │◄──────►│  Bloom Filter       │
                 │  urls / pages /      │ hydrate│  (duplicate pre-check)
                 │  workers collections │        └─────────────────────┘
                 └──────────▲───────────┘
                            │ atomic claim (findOneAndUpdate)
                 ┌──────────┴───────────┐
                 │  Scheduler           │  robots.txt + politeness delay
                 │  src/scheduler/      │  consistent hash: domain → queue
                 └──────────┬───────────┘
                            │ persistent messages
                            ▼
                 ┌──────────────────────┐
                 │  RabbitMQ            │
                 │  spidey_crawl_0..N-1 │◄── workers consume (manual ack)
                 │  spidey_results      │◄── workers publish page data
                 │  spidey_dead         │◄── exhausted retries
                 └──────────┬───────────┘
                            │
              ┌─────────────┼─────────────┐
              ▼             ▼             ▼
         Worker 0       Worker 1      Worker 2     (fetch → parse → publish)
                            │
                            ▼
                 ┌──────────────────────┐
                 │  Result Processor    │  save Page, mark URL completed,
                 │  src/processor/      │  normalize + enqueue new links
                 └──────────────────────┘
```

**Flow:** seed URL → frontier (`pending`) → scheduler claims atomically → Bloom/robots/politeness checks → consistent hash assigns a worker queue → RabbitMQ task → worker fetches + parses → results queue → result processor stores the page and discovers new URLs → repeat.

### Key design points

- **Safe claiming:** the scheduler uses `findOneAndUpdate` to flip `pending → in_progress`, so multiple scheduler instances never claim the same URL. Stale `in_progress` rows (crashed workers) are re-claimed after 2 minutes.
- **Duplicate detection:** Bloom Filter (fast, probabilistic) as a pre-check; MongoDB's **unique index on `normalizedUrl`** is the final authority.
- **Consistent hashing:** SHA-256 ring with virtual nodes maps `domain → worker queue`. Adding/removing workers remaps only a fraction of domains.
- **Retries:** workers republish failed tasks with backoff (up to `MAX_RETRIES`), then dead-letter them. Messages are persistent; acks happen only after success or after the failure is fully handled.
- **Politeness:** `CRAWL_DELAY_MS` between requests per domain + robots.txt (cached 1h) + timeouts + response size cap + SSRF/private-IP blocking + redirect revalidation + non-HTML rejection.

---

## Technologies

| Concern | Technology |
|---|---|
| Runtime / language | Node.js, JavaScript (ES Modules) |
| API | Express.js |
| Database | MongoDB Atlas + Mongoose |
| Search | MongoDB Atlas Search (`$search`) |
| Queue | RabbitMQ + `amqplib` |
| HTTP | Axios |
| HTML parsing | Cheerio |
| Bloom filter | custom (`src/utils/bloomFilter.js`) |
| Consistent hashing | custom, SHA-256 (`src/utils/consistentHashing.js`) |
| Config | dotenv |

---

## Project Structure

```text
web-crawler/
│
├── src/
│   ├── config/
│   │   ├── database.js          # MongoDB Atlas connection (with retries)
│   │   └── rabbitmq.js          # connection, channels, publish/consume helpers
│   ├── models/
│   │   ├── Url.js               # frontier (unique normalizedUrl)
│   │   ├── Page.js              # crawled pages
│   │   └── Worker.js            # optional worker heartbeats
│   ├── api/
│   │   ├── routes.js            # route mounting + error handling
│   │   └── handlers.js          # REST endpoint logic
│   ├── crawler/
│   │   ├── fetcher.js           # Axios fetch + SSRF guards + size/time limits
│   │   ├── parser.js            # Cheerio extraction
│   │   └── urlNormalizer.js     # normalize / resolve / classify URLs
│   ├── scheduler/
│   │   ├── scheduler.js         # claim → check → hash → publish loop
│   │   ├── politeness.js        # per-domain delay + robots.txt
│   │   └── heartbeats.js        # worker heartbeat helper
│   ├── workers/
│   │   ├── worker.js            # single worker process
│   │   └── startWorkers.js      # spawn WORKER_COUNT workers
│   ├── processor/
│   │   └── resultProcessor.js   # store pages + discover URLs
│   ├── queue/
│   │   └── publisher.js         # queue names + task/result publishing
│   ├── search/
│   │   └── searchService.js     # Atlas Search ($search) logic
│   ├── utils/
│   │   ├── bloomFilter.js       # Bloom filter implementation
│   │   ├── bloomStore.js        # shared filter, hydrated from MongoDB
│   │   └── consistentHashing.js # SHA-256 hash ring with virtual nodes
│   └── server.js                # API entry point
│
├── scripts/
│   └── verify.js                # import + smoke tests (no services needed)
├── .env.example
├── .gitignore
├── docker-compose.yml           # RabbitMQ only
├── package.json
└── README.md
```

---

## Installation

Prerequisites: **Node.js 18+**, **npm**, **Docker** (for RabbitMQ), a **MongoDB Atlas** cluster.

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# edit .env → set MONGODB_URI (Atlas connection string)

# 3. Start RabbitMQ
docker compose up -d

# 4. Verify modules load + smoke tests
npm run verify
```

### Environment configuration (`.env`)

```env
PORT=5000
MONGODB_URI=your_mongodb_atlas_connection_string
RABBITMQ_URL=amqp://localhost:5672

WORKER_COUNT=3          # number of worker queues/processes
VIRTUAL_NODES=10        # virtual nodes per worker on the hash ring
CRAWL_DELAY_MS=2000     # politeness delay per domain
MAX_RETRIES=3           # task retries before dead-lettering
REQUEST_TIMEOUT=10000   # HTTP timeout (ms)
MAX_RESPONSE_SIZE=5242880  # max response bytes (5 MB)
```

Optional: `SCHEDULER_BATCH_SIZE`, `SCHEDULER_POLL_MS`, `MAX_NEW_URLS_PER_PAGE`, `BLOOM_SIZE`, `BLOOM_HASHES`.

Never commit `.env` (it is gitignored).

---

## MongoDB Atlas Setup

1. Create a free cluster at [cloud.mongodb.com](https://cloud.mongodb.com).
2. **Database Access:** create a user with *Read and write to any database*.
3. **Network Access:** add your IP (`0.0.0.0/0` for quick local testing — tighten for production).
4. **Connect → Drivers:** copy the connection string, e.g.
   `mongodb+srv://user:pass@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority`
5. Put it in `.env` as `MONGODB_URI`.
6. Mongoose creates the collections and indexes on first run:
   - `urls`: **unique index on `normalizedUrl`**, indexes on `domain`, `status`
   - `pages`: unique `normalizedUrl`, indexes on `url`, `domain`

Indexes are declared in `src/models/Url.js` and `src/models/Page.js`.

---

## RabbitMQ Setup

```bash
docker compose up -d
```

- AMQP: `localhost:5672` (`RABBITMQ_URL`)
- Management UI: http://localhost:15672 (guest / guest)

Queues created by the app (all **durable**, messages **persistent**, **manual ack**):

| Queue | Purpose |
|---|---|
| `spidey_crawl_0..N-1` | per-worker crawl task queues (DLX → `spidey_dead`) |
| `spidey_results` | extracted page data (worker → processor) |
| `spidey_dead` | tasks that exhausted retries |

---

## MongoDB Atlas Search Index

Atlas Search does **not** create indexes automatically. Create one before using `/api/search`:

1. MongoDB Atlas → your cluster → **Atlas Search** → **Create Search Index**.
2. Choose **JSON Editor** (or Visual Editor), database `your DB name`, collection `pages`.
3. Paste this definition (index name must be `default`):

```json
{
  "analyzer": "lucene.standard",
  "searchAnalyzer": "lucene.standard",
  "mappings": {
    "dynamic": false,
    "fields": {
      "title":       { "type": "string", "analyzer": "lucene.standard", "norms": "include" },
      "description": { "type": "string", "analyzer": "lucene.standard", "norms": "include" },
      "content":     { "type": "string", "analyzer": "lucene.standard", "norms": "include" },
      "domain":      { "type": "string", "analyzer": "lucene.keyword" }
    }
  }
}
```

4. Click **Create Search Index**. Build takes a minute or two; the index shows **Ready** when done.

If the index is missing/not ready, `GET /api/search` returns `503` with a message pointing here — the crawler itself keeps working.

Search implementation lives only in `src/search/searchService.js` (uses `$search` with `text`, `fuzzy`, `compound`, and `searchScore` ranking — not Mongo's basic `$text`).

---

## Running

Start each component in its own terminal (or process manager). Order matters loosely: RabbitMQ first, then API/processor/scheduler/workers.

```bash
# Terminal 0 — infrastructure
docker compose up -d

# Terminal 1 — API server
npm run server          # http://localhost:5000

# Terminal 2 — result processor
npm run processor

# Terminal 3 — scheduler (safe to run multiple instances)
npm run scheduler

# Terminal 4 — workers (spawns WORKER_COUNT processes)
npm run workers
# or a single worker with an explicit queue index:
node src/workers/worker.js 0
```

---

## Seeding URLs

**Bash / Linux / macOS:**
```bash
curl -X POST http://localhost:5000/api/seed \
  -H "Content-Type: application/json" \
  -d '{"urls": ["https://example.com", "https://www.iana.org/domains/reserved"]}'
```

**Windows PowerShell** (recommended — avoids quote-mangling):
```powershell
$body = @{ urls = @(
  "https://example.com",
  "https://www.iana.org/domains/reserved"
) } | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri http://localhost:5000/api/seed `
  -ContentType "application/json" -Body $body
```

**Windows PowerShell with `curl.exe`** (use `--%` so PowerShell doesn't strip the JSON quotes):
```powershell
curl.exe --% -X POST http://localhost:5000/api/seed -H "Content-Type: application/json" -d "{\"urls\":[\"https://example.com\",\"https://www.iana.org/domains/reserved\"]}"
```

> ⚠️ Plain `curl` in Windows PowerShell is an alias for `Invoke-WebRequest` and does not accept curl flags. Even `curl.exe` without `--%` mangles embedded `"` in JSON bodies, producing `Expected property name or '}' in JSON at position 1`.

**Response (201):**
```json
{
  "added": 2,
  "skipped": 0,
  "invalid": 0,
  "urls": ["https://example.com/", "https://www.iana.org/domains/reserved"]
}
```

Then watch the frontier fill with pages as scheduler → workers → processor run:

```bash
curl "http://localhost:5000/api/stats"
```
```powershell
Invoke-RestMethod http://localhost:5000/api/stats | ConvertTo-Json -Depth 5
```

---

## API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/seed` | Add seed URLs |
| `GET` | `/api/frontier` | View frontier URLs (`?status=pending&page=1&limit=25`) |
| `GET` | `/api/stats` | Crawler statistics |
| `GET` | `/api/pages` | List crawled pages (`?page=1&limit=20&domain=example.com`) |
| `GET` | `/api/pages/:id` | Page details |
| `GET` | `/api/search?q=` | Atlas Search (`?q=javascript&page=1&limit=10&domain=...`) |
| `POST` | `/api/retry/:id` | Requeue a failed URL |
| `GET` | `/health` | Health check |

Errors are consistent: `{ "error": "message" }` with an appropriate HTTP status.

### Examples

Each example shows bash `curl` first and the Windows PowerShell equivalent below it. PowerShell GETs work with either `Invoke-RestMethod` or `curl.exe` (no JSON body → no quote issues).

**Stats**
```bash
curl http://localhost:5000/api/stats
```
```powershell
Invoke-RestMethod http://localhost:5000/api/stats | ConvertTo-Json -Depth 5
```
```json
{
  "frontier": { "total": 42, "pending": 10, "in_progress": 2, "completed": 28, "failed": 2 },
  "pages": 28,
  "workers": { "active": 3, "recent": [ { "workerId": "spidey_crawl_0-1234", "queueName": "spidey_crawl_0", "status": "idle", "lastHeartbeat": "..." } ] }
}
```

**Frontier**
```bash
curl "http://localhost:5000/api/frontier?status=pending&limit=5"
```
```powershell
Invoke-RestMethod "http://localhost:5000/api/frontier?status=pending&limit=5" | ConvertTo-Json -Depth 5
```

**List pages**
```bash
curl "http://localhost:5000/api/pages?limit=5"
```
```powershell
Invoke-RestMethod "http://localhost:5000/api/pages?limit=5" | ConvertTo-Json -Depth 5
```

**Page details**
```bash
curl http://localhost:5000/api/pages/<id>
```
```powershell
Invoke-RestMethod "http://localhost:5000/api/pages/<id>" | ConvertTo-Json -Depth 5
```

**Search (Atlas Search, fuzzy, relevance-ranked, paginated)**
```bash
curl "http://localhost:5000/api/search?q=javascript&page=1&limit=10"
```
```powershell
Invoke-RestMethod "http://localhost:5000/api/search?q=javascript&page=1&limit=10" | ConvertTo-Json -Depth 5
```
```json
{
  "results": [
    {
      "_id": "...",
      "title": "JavaScript | MDN",
      "url": "https://developer.mozilla.org/en-US/docs/Web/JavaScript",
      "domain": "developer.mozilla.org",
      "description": "JavaScript (JS) is a lightweight interpreted language...",
      "crawledAt": "2026-12-06T10:00:00.000Z",
      "score": 12.45
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 10
}
```

**Retry a failed URL**
```bash
curl -X POST http://localhost:5000/api/retry/<id>
```
```powershell
Invoke-RestMethod -Method Post "http://localhost:5000/api/retry/<id>"
```
```json
{ "message": "URL queued for retry", "url": { "id": "...", "normalizedUrl": "https://example.com/", "status": "pending" } }
```

---

## Responsibilities at a Glance

| Component | File | Does |
|---|---|---|
| API server | `src/server.js` | REST endpoints, validation, stats, search |
| Scheduler | `src/scheduler/scheduler.js` | atomic claim, Bloom/robots/politeness, hash → publish |
| Worker | `src/workers/worker.js` | consume → fetch → parse → publish result → ack |
| Result processor | `src/processor/resultProcessor.js` | upsert Page, complete URL, discover + enqueue links |
| Search | `src/search/searchService.js` | Atlas Search only (no crawling logic) |

---

## License

MIT
