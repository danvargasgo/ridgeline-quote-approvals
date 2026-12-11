import { setTimeout as delay } from 'node:timers/promises';

const batchSize = 50;
const attempts = 3;
const timeoutMs = 1000;
const backoffMs = 250;

function parseBatch(batch, parts) {
  if (!Array.isArray(batch?.items) || !Array.isArray(batch?.not_found)) return null;

  const items = new Map(batch.items.map((item) => [item?.part_number, item]));
  const missing = new Set(batch.not_found);
  const readings = new Map();
  for (const part of parts) {
    const item = items.get(part);
    if (missing.has(part) && !item) {
      readings.set(part, { state: 'missing' });
      continue;
    }

    if (missing.has(part) || !item?.warehouses || typeof item.warehouses !== 'object' ||
        Array.isArray(item.warehouses) || !Number.isFinite(Date.parse(item.as_of))) return null;
    const quantities = Object.values(item.warehouses);
    if (quantities.length === 0 ||
        quantities.some((quantity) => !Number.isFinite(quantity) || quantity < 0)) return null;
    readings.set(part, { state: 'available', quantities, asOf: item.as_of });
  }
  return readings;
}

async function fetchBatch(baseUrl, parts) {
  const url = new URL('/v1/stock', baseUrl);
  url.searchParams.set('part_numbers', parts.join(','));

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const signal = AbortSignal.timeout(timeoutMs);
    let failure;
    try {
      const response = await fetch(url, { signal });
      if (response.ok) {
        failure = `HTTP ${response.status}, invalid stock response`;
        const readings = parseBatch(await response.json(), parts);
        if (readings) return readings;
      } else {
        failure = `HTTP ${response.status}`;
        await response.body?.cancel();
      }
    } catch (error) {
      if (signal.aborted || error?.name === 'TimeoutError') {
        failure = `timeout after ${timeoutMs} ms`;
      } else {
        failure ??= 'network error';
      }
    }

    const message = `[stock] Attempt ${attempt}/${attempts} failed (${failure})`;
    if (attempt < attempts) {
      const waitMs = backoffMs * 2 ** (attempt - 1);
      console.error(`${message}. Retrying in ${waitMs} ms.`);
      await delay(waitMs);
    } else {
      console.error(`${message}. Retries exhausted. Continuing with stock unavailable.`);
    }
  }
  return new Map();
}

export async function loadStock(baseUrl, partNumbers) {
  const parts = [...new Set(partNumbers)];
  const stock = new Map();

  for (let offset = 0; offset < parts.length; offset += batchSize) {
    const batch = await fetchBatch(baseUrl, parts.slice(offset, offset + batchSize));
    for (const [part, reading] of batch) stock.set(part, reading);
  }

  // A part absent from this map had no usable answer.
  return stock;
}
