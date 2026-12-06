// URL normalization + validation helpers.
// Normalization makes duplicate detection reliable: same page => same string.

// Normalize a URL: lowercase host, strip default ports, strip fragments,
// remove common tracking params, sort remaining query params, ensure trailing
// consistency for the root path.
export function normalizeUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null; // invalid URL
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  // Lowercase scheme + host, drop default ports.
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === 'http:' && url.port === '80') ||
      (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }

  // Remove fragment (it does not identify a different page).
  url.hash = '';

  // Strip tracking query params.
  const DROP_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid'];
  const params = [...url.searchParams.entries()].filter(([k]) => !DROP_PARAMS.includes(k.toLowerCase()));
  params.sort((a, b) => a[0].localeCompare(b[0]));
  url.search = '';
  for (const [k, v] of params) url.searchParams.append(k, v);

  // Normalize path: collapse duplicate slashes and remove trailing slash (except root).
  let path = url.pathname.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  url.pathname = path;

  return url.toString();
}

export function getDomain(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// Resolve a possibly-relative href against a base URL. Returns null if invalid.
export function resolveUrl(href, baseUrl) {
  if (!href) return null;
  try {
    const resolved = new URL(href, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

// Basic check: only crawl http/https links pointing at public hosts.
// The fetcher does the full SSRF/IP check before every request.
export function isCrawlableUrl(rawUrl) {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) return false;
  const ext = getExtension(normalized);
  // Skip obvious non-HTML resources by extension.
  const SKIP_EXT = [
    '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico',
    '.pdf', '.zip', '.gz', '.tar', '.rar', '.7z',
    '.mp3', '.mp4', '.avi', '.mov', '.wmv', '.mkv',
    '.css', '.js', '.json', '.xml', '.rss',
    '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.exe', '.dmg', '.deb', '.rpm', '.apk',
    '.woff', '.woff2', '.ttf', '.eot', '.otf',
  ];
  return !SKIP_EXT.some((e) => ext.endsWith(e));
}

function getExtension(urlString) {
  try {
    const path = new URL(urlString).pathname;
    const match = path.match(/\.[a-z0-9]+$/i);
    return match ? match[0].toLowerCase() : '';
  } catch {
    return '';
  }
}
