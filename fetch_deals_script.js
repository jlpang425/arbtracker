// scripts/fetch-deals.js
// Called by GitHub Actions. Fetches new corporate actions via Claude,
// merges with existing deals.json, deduplicates by ticker, and writes
// the result back to public/deals.json.

import fetch from 'node-fetch';
import fs from 'fs';
import path from 'path';

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const OUT_FILE = path.resolve('public/deals.json');

if (!ANTHROPIC_API_KEY) {
  console.error('❌  ANTHROPIC_API_KEY secret is not set.');
  process.exit(1);
}

// ── Load existing deals ──────────────────────────────────────────────────────
let existingDeals = [];
if (fs.existsSync(OUT_FILE)) {
  try {
    existingDeals = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    console.log(`📂  Loaded ${existingDeals.length} existing deals from deals.json`);
  } catch (e) {
    console.warn('⚠️   Could not parse existing deals.json — starting fresh.');
  }
}
const existingTickers = new Set(existingDeals.map(d => d.ticker));

// ── Call Claude with web search ──────────────────────────────────────────────
const prompt = `You are a financial data assistant. Search the web and find recently announced US corporate actions NOT in this list: ${[...existingTickers].join(', ') || 'none yet'}.

Find 10-15 NEW deals announced in the last 30 days across:
M&A, Tender Offers, Odd Lot Tenders, Spin-offs, Stock Splits, Special Dividends, Share Buybacks, IPOs.

For each deal return these fields exactly:
- ticker       (string, target company ticker)
- company      (string, full legal name)
- type         (one of: M&A | Tender Offer | Odd Lot | Spin-off | Split | Dividend | Buyback | IPO)
- sector       (string)
- dealPrice    (number or null)
- status       (one of: Announced | Pending | Rumored | Completed)
- closeDate    (YYYY-MM-DD string or "TBD")
- acquirer     (string or "N/A")
- details      (string, 1-2 sentence summary)
- newsUrl      (string, URL to SEC filing or news article, or null)

Respond ONLY with a valid JSON array. No markdown, no backticks, no explanation.`;

console.log('🤖  Calling Claude claude-sonnet-4-20250514 with web search…');

let rawText = '';
try {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4000,
      tools: [{ type: 'web_search_20250305', name: 'web_search' }],
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  const data = await res.json();

  if (data.error) {
    console.error('❌  Anthropic API error:', data.error);
    process.exit(1);
  }

  rawText = (data.content || [])
    .filter(b => b.type === 'text')
    .map(b => b.text)
    .join('');

  console.log('✅  Claude responded.');
} catch (e) {
  console.error('❌  Fetch error calling Anthropic API:', e.message);
  process.exit(1);
}

// ── Parse JSON from Claude response ─────────────────────────────────────────
let fetched = [];
try {
  let clean = rawText.replace(/```json|```/g, '').trim();
  const start = clean.indexOf('[');
  const end   = clean.lastIndexOf(']');
  if (start === -1 || end === -1) throw new Error('No JSON array found in response.');
  clean = clean.slice(start, end + 1);
  fetched = JSON.parse(clean);
  console.log(`📊  Claude returned ${fetched.length} deals.`);
} catch (e) {
  console.error('❌  Failed to parse Claude response as JSON:', e.message);
  console.error('Raw response:\n', rawText.slice(0, 500));
  process.exit(1);
}

// ── Merge & deduplicate ──────────────────────────────────────────────────────
let added = 0;
const now = new Date().toISOString();

for (const d of fetched) {
  if (!d.ticker) continue;
  const ticker = d.ticker.toUpperCase().trim();
  if (existingTickers.has(ticker)) {
    console.log(`  ↩️   Skipping duplicate: ${ticker}`);
    continue;
  }
  existingDeals.unshift({
    id:           Date.now() + Math.random(),
    ticker,
    company:      d.company     || 'Unknown',
    type:         d.type        || 'M&A',
    sector:       d.sector      || 'N/A',
    currentPrice: 0,
    dealPrice:    parseFloat(d.dealPrice) || 0,
    spread:       null,
    status:       d.status      || 'Announced',
    closeDate:    d.closeDate   || 'TBD',
    acquirer:     d.acquirer    || 'N/A',
    details:      d.details     || '—',
    newsUrl:      d.newsUrl     || null,
    source:       'scheduled',
    priceSource:  'pending',
    edgarStatus:  'pending',
    edgarFilings: [],
    fetchedAt:    now,
  });
  existingTickers.add(ticker);
  added++;
  console.log(`  ✅  Added: ${ticker} (${d.type})`);
}

console.log(`\n🎉  ${added} new deal(s) added. Total: ${existingDeals.length}`);

// ── Write output ─────────────────────────────────────────────────────────────
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(existingDeals, null, 2), 'utf8');
console.log(`💾  Written to ${OUT_FILE}`);
