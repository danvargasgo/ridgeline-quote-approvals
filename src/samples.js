import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { processQuotes } from './process-quotes.js';
import { insertProcessedQuotes } from './quote-store.js';
import { loadReporting } from './reporting.js';
import { loadStock } from './stock.js';

export function loadSampleReporting() {
  return loadReporting(
    process.env.REPORTING_DB_DIR || fileURLToPath(new URL('../data-pack/reporting_db/', import.meta.url)),
  );
}

export async function ingestSamples(quotes, reportingPromise = loadSampleReporting()) {
  const stockUrl = process.env.STOCK_API_URL || 'http://127.0.0.1:8080';
  const [{ drafts }, reporting, rules] = await Promise.all([
    readFile(new URL('../data-pack/draft_quotes.json', import.meta.url), 'utf8').then(JSON.parse),
    reportingPromise,
    readFile(new URL('../config/approval-rules.json', import.meta.url), 'utf8').then(JSON.parse),
  ]);
  const results = await processQuotes({
    drafts,
    reporting,
    rules,
    getStock: (parts) => loadStock(stockUrl, parts),
  });
  const inserted = await insertProcessedQuotes(quotes, drafts, results);
  return { results, inserted };
}
