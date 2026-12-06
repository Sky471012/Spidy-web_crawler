import axios from 'axios';
import dns from 'node:dns/promises';
import net from 'node:net';
import { normalizeUrl } from './urlNormalizer.js';

const MAX_RESPONSE_SIZE = Number(process.env.MAX_RESPONSE_SIZE || 5 * 1024 * 1024);
const REQUEST_TIMEOUT = Number(process.env.REQUEST_TIMEOUT || 10000);

// --- SSRF protection -------------------------------------------------------
// Resolve the hostname and reject private/loopback/link-local/internal IPs.

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe80')) return true; // link-local
    // IPv4-mapped IPv6
    const v4 = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4) return isPrivateIp(v4[1]);
    return false;
  }
  return false;
}

async function assertPublicHost(hostname) {
  // Literal IP in URL
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error(`Blocked private/internal address: ${hostname}`);
    }
    return;
  }

  // Block obvious internal hostnames.
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') ||
      lower.endsWith('.local') || lower.endsWith('.internal')) {
    throw new Error(`Blocked internal hostname: ${hostname}`);
  }

  // Resolve DNS and check every address.
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`DNS lookup failed for ${hostname}`);
  }
  for (const { address } of addresses) {
    if (isPrivateIp(address)) {
      throw new Error(`Blocked private/internal address for ${hostname}: ${address}`);
    }
  }
}

// Re-validate a redirect destination to prevent SSRF via redirects.
async function validateRedirect(targetUrl) {
  const normalized = normalizeUrl(targetUrl);
  if (!normalized) throw new Error(`Invalid redirect target: ${targetUrl}`);
  const { hostname } = new URL(normalized);
  await assertPublicHost(hostname);
}

// --- Fetcher ---------------------------------------------------------------

// Fetch a URL and return { html, status, finalUrl }.
// Throws on network errors, timeouts, non-HTML, oversized bodies, SSRF blocks.
export async function fetchPage(rawUrl) {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) throw new Error(`Invalid URL: ${rawUrl}`);

  await assertPublicHost(new URL(normalized).hostname);

  const response = await axios.get(normalized, {
    timeout: REQUEST_TIMEOUT,
    maxRedirects: 5,
    responseType: 'text',
    // Cap response size; axios will throw when exceeded via validateStatus + manual check.
    headers: {
      'User-Agent': 'SpideyCrawler/1.0 (+https://github.com/spidey-crawler)',
      Accept: 'text/html,application/xhtml+xml',
    },
    validateStatus: (status) => status >= 200 && status < 400,
    // Decompress and cap size.
    maxContentLength: MAX_RESPONSE_SIZE,
    maxBodyLength: MAX_RESPONSE_SIZE,
  });

  // Revalidate the final URL after redirects (SSRF guard).
  const finalUrl = response.request?.res?.responseUrl || response.config?.url || normalized;
  await validateRedirect(finalUrl);

  const contentType = String(response.headers['content-type'] || '').toLowerCase();
  if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error(`Non-HTML content type: ${contentType}`);
  }

  let html = typeof response.data === 'string' ? response.data : String(response.data ?? '');
  if (Buffer.byteLength(html, 'utf8') > MAX_RESPONSE_SIZE) {
    throw new Error('Response exceeds MAX_RESPONSE_SIZE');
  }

  return {
    html,
    status: response.status,
    finalUrl,
  };
}
