// Domain politeness: per-domain delay tracking + robots.txt checking.
//
// - lastCrawledAt per domain ensures CRAWL_DELAY_MS between requests
//   to the same host.
// - robots.txt is fetched once per domain (cached with TTL) and parsed with
//   a tiny hand-rolled parser (no extra dependency).

import axios from 'axios';

const REQUEST_TIMEOUT = Number(process.env.REQUEST_TIMEOUT || 10000);
const CRAWL_DELAY_MS = Number(process.env.CRAWL_DELAY_MS || 2000);
const ROBOTS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// domain -> timestamp of last allowed request
const lastRequestByDomain = new Map();
// domain -> { rules, fetchedAt } | { disallowAll, fetchedAt } | null
const robotsCache = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait until the domain's politeness delay has elapsed, then reserve the slot.
export async function waitForDomainDelay(domain) {
  const now = Date.now();
  const last = lastRequestByDomain.get(domain) || 0;
  const wait = last + CRAWL_DELAY_MS - now;
  if (wait > 0) await sleep(wait);
  lastRequestByDomain.set(domain, Date.now());
}

// --- robots.txt -------------------------------------------------------------

function parseRobots(txt) {
  // Returns { userAgentRules: { '*': { allow: [], disallow: [] } } }
  const rules = {};
  let activeAgents = [];

  for (const rawLine of txt.split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      activeAgents.push(value.toLowerCase());
    } else if (field === 'disallow' || field === 'allow') {
      for (const agent of activeAgents) {
        if (!rules[agent]) rules[agent] = { allow: [], disallow: [] };
        // Empty disallow means "allow all"
        rules[agent][field].push(value);
      }
      // Rules apply to agents seen so far; reset after a rule block.
      activeAgents = [];
    }
  }
  return rules;
}

function findRules(rules, userAgent) {
  const ua = userAgent.toLowerCase();
  // Most specific matching agent first, then '*'.
  const keys = Object.keys(rules).filter((k) => k !== '*' && ua.includes(k));
  if (keys.length > 0) {
    keys.sort((a, b) => b.length - a.length);
    return rules[keys[0]];
  }
  return rules['*'] || null;
}

function pathAllowed(path, ruleSet) {
  if (!ruleSet) return true;
  // Longest match wins (standard robots.txt behaviour).
  let bestAllow = -1;
  let bestDisallow = -1;
  for (const p of ruleSet.allow) {
    if (p === '' ) continue;
    if (path.startsWith(p) && p.length > bestAllow) bestAllow = p.length;
  }
  for (const p of ruleSet.disallow) {
    if (p === '') continue; // empty disallow = allow all
    if (path.startsWith(p) && p.length > bestDisallow) bestDisallow = p.length;
  }
  if (bestDisallow === -1) return true;
  return bestAllow > bestDisallow;
}

// Fetch + cache robots.txt for a domain. Failures default to "allowed"
// (standard crawler behaviour for unreachable robots.txt).
export async function isAllowedByRobots(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }

  const origin = parsedUrl.origin;
  const cached = robotsCache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < ROBOTS_CACHE_TTL_MS) {
    return evaluate(cached, parsedUrl);
  }

  let entry;
  try {
    const res = await axios.get(`${origin}/robots.txt`, {
      timeout: REQUEST_TIMEOUT,
      responseType: 'text',
      headers: { 'User-Agent': 'SpideyCrawler/1.0' },
      validateStatus: (s) => s >= 200 && s < 400,
      maxContentLength: 100 * 1024, // robots.txt is small
    });
    entry = { rules: parseRobots(String(res.data || '')), fetchedAt: Date.now() };
  } catch {
    // 404 or network error → allow crawling (common convention).
    entry = { rules: null, fetchedAt: Date.now() };
  }

  robotsCache.set(origin, entry);
  return evaluate(entry, parsedUrl);
}

function evaluate(entry, parsedUrl) {
  if (!entry || !entry.rules) return true;
  const ruleSet = findRules(entry.rules, 'spidycrawler');
  return pathAllowed(parsedUrl.pathname + parsedUrl.search, ruleSet);
}

// Clear state (useful for tests / restarts).
export function resetPolitenessState() {
  lastRequestByDomain.clear();
  robotsCache.clear();
}
