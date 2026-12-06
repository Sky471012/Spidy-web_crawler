import * as cheerio from 'cheerio';
import { resolveUrl, isCrawlableUrl } from './urlNormalizer.js';

// Extract structured data + outgoing links from an HTML document.
export function parsePage(html, baseUrl) {
  const $ = cheerio.load(html);

  const title =
    $('title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content') ||
    '';

  const description =
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    '';

  const headings = [];
  $('h1, h2, h3').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text) headings.push(text);
  });

  // Main textual content: prefer <main>/<article>, fall back to <body>.
  // Remove script/style/nav/footer first so noise is not indexed.
  const contentRoot = $('main').length ? $('main') : $('article').length ? $('article') : $('body');
  const clone = contentRoot.clone();
  clone.find('script, style, noscript, svg, nav, footer, header, form').remove();
  const content = clone
    .text()
    .replace(/\s+/g, ' ')
    .trim();

  // Outgoing links (absolute, unique, crawlable).
  const linkSet = new Set();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const resolved = resolveUrl(href, baseUrl);
    if (resolved && isCrawlableUrl(resolved)) {
      linkSet.add(resolved);
    }
  });

  return {
    title: title.slice(0, 500),
    description: description.slice(0, 1000),
    headings: headings.slice(0, 50),
    content: content.slice(0, 100000),
    outgoingLinks: [...linkSet],
  };
}
