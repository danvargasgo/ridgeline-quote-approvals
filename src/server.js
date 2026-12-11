import { once } from 'node:events';
import { createApp } from './app.js';
import { openQuoteStore } from './quote-store.js';
import { ingestSamples, loadSampleReporting } from './samples.js';

const reporting = await loadSampleReporting();
const { client, name, quotes } = await openQuoteStore();
const port = Number(process.env.PORT || 3000);

try {
  if (process.argv.includes('--process-samples')) {
    const { results, inserted } = await ingestSamples(quotes, reporting);
    console.log(`Processed ${results.length} samples, ${inserted} new quotes in ${name}`);
  }

  const app = createApp({ quotes, approvers: reporting.approvers });
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(`Quote API listening on http://127.0.0.1:${server.address().port} (database ${name})`);

  const shutDown = () => server.close(() => client.close());
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
} catch (error) {
  await client.close();
  throw error;
}
