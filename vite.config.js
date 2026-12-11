import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { defineConfig } from 'vite';

const identities = parse(
  readFileSync(new URL('./data-pack/reporting_db/approvers.csv', import.meta.url), 'utf8'),
  { columns: true },
).map(({ approver_id, name, role }) => ({ approver_id, name, role }));

export default defineConfig({
  root: fileURLToPath(new URL('./client/', import.meta.url)),
  define: { DEMO_IDENTITIES: JSON.stringify(identities) },
  esbuild: { jsx: 'automatic' },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${process.env.PORT || 3000}` },
  },
});
