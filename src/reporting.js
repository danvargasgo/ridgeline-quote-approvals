import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';

export function contractKey(customerId, partNumber) {
  return JSON.stringify([customerId, partNumber]);
}

export async function loadReporting(directory) {
  const loadTable = async (name) => parse(
    await readFile(join(directory, name), 'utf8'),
    { bom: true, columns: true, skip_empty_lines: true },
  );

  const [products, customers, contracts, approvers, metadata] = await Promise.all([
    loadTable('products.csv'),
    loadTable('customers.csv'),
    loadTable('contract_prices.csv'),
    loadTable('approvers.csv'),
    readFile(join(directory, 'export_metadata.json'), 'utf8').then(JSON.parse),
  ]);

  return {
    products: new Map(products.map((row) => [row.part_number, row])),
    customers: new Map(customers.map((row) => [row.customer_id, row])),
    contracts: Map.groupBy(contracts, (row) => contractKey(row.customer_id, row.part_number)),
    approvers: new Map(approvers.map((row) => [row.approver_id, row])),
    exportedAt: metadata.exported_at,
  };
}
