import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openQuoteStore } from './quote-store.js';
import { ingestSamples } from './samples.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputPath = resolve(process.env.OUTPUT_PATH || resolve(root, 'outputs/routing_results.json'));
const { client, name, quotes } = await openQuoteStore();
let batch;
try {
  batch = await ingestSamples(quotes);
} finally {
  await client.close();
}
const { results, inserted } = batch;

await mkdir(dirname(outputPath), { recursive: true });
const tempPath = `${outputPath}.${randomUUID()}.tmp`;
try {
  await writeFile(tempPath, `${JSON.stringify(results, null, 2)}\n`, { flag: 'wx' });
  await rename(tempPath, outputPath);
} finally {
  await rm(tempPath, { force: true });
}

const counts = Map.groupBy(results, ({ status }) => status);
console.log(`Wrote ${results.length} results to ${outputPath}`);
console.log(`Inserted ${inserted} new quotes in ${name}; ${results.length - inserted} already present`);
for (const status of ['specialist_only', 'approver_required', 'duplicate']) {
  console.log(`${status}: ${counts.get(status)?.length ?? 0}`);
}
