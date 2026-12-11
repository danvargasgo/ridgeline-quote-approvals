import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { processQuotes, sampleTime } from '../src/process-quotes.js';
import { loadReporting } from '../src/reporting.js';

const rules = JSON.parse(await readFile(new URL('../config/approval-rules.json', import.meta.url)));
const reporting = await loadReporting(fileURLToPath(new URL('../data-pack/reporting_db/', import.meta.url)));

function draft(overrides = {}) {
  return {
    draft_id: 'D1',
    rfq_id: 'RFQ1',
    customer_id: 'C1001',
    created_at: sampleTime,
    proposed_discount_pct: 15,
    lines: [{
      line: 1, part_number: 'RL109071', quantity: 1, unit: 'EA', extraction_confidence: 0.85,
    }],
    ...overrides,
  };
}

const getStock = async (parts) => new Map(parts.map((part) => [
  part, { state: 'available', quantities: [1, 0, 0], asOf: sampleTime },
]));

for (const [name, discount, quantity, customerId, status, approverId, meetsAmountRule] of [
  ['15% is specialist-only', 15, 1, 'C1002', 'specialist_only', null, false],
  ['just above 15% rounds to 15% but goes to the regional manager', 15.001, 1, 'C1002', 'approver_required', 'U01', false],
  ['25% goes to the Central manager backup', 25, 1, 'C1001', 'approver_required', 'U04', false],
  ['just above 25% goes to the VP below the amount threshold', 25.001, 1, 'C1001', 'approver_required', 'U05', false],
  ['above 25% goes to the VP even when the amount qualifies for manager', 26, 40, 'C1001', 'approver_required', 'U05', true],
]) {
  test(name, async () => {
    const input = draft({ proposed_discount_pct: discount, customer_id: customerId });
    input.lines[0].quantity = quantity;
    const [result] = await processQuotes({ drafts: [input], reporting, rules, getStock });
    assert.equal(result.status, status);
    assert.equal(result.approver_id, approverId);
    assert.equal(result.net_total >= 25000, meetsAmountRule);
    assert.equal(result.effective_discount_pct, Math.round(discount * 100) / 100);
    assert.deepEqual(result.specialist_review_flags, []);
  });
}

test('the $25,000 boundary routes to the regional manager starting at the exact threshold', async () => {
  for (const [listPrice, expectedApprover] of [
    ['24999.99', null],
    ['25000.00', 'U01'],
    ['25000.01', 'U01'],
  ]) {
    const input = draft({ proposed_discount_pct: 0, customer_id: 'C1002' });
    const part = input.lines[0].part_number;
    const products = new Map(reporting.products);
    products.set(part, { ...products.get(part), list_price: listPrice });
    const [result] = await processQuotes({
      drafts: [input], reporting: { ...reporting, products }, rules, getStock,
    });
    assert.equal(result.net_total, Number(listPrice));
    assert.equal(result.effective_discount_pct, 0);
    assert.equal(result.status, expectedApprover ? 'approver_required' : 'specialist_only');
    assert.equal(result.approver_id, expectedApprover);
  }
});

test('the configured net threshold is inclusive and uses the unrounded amount', async () => {
  const [result] = await processQuotes({
    drafts: [draft({ proposed_discount_pct: 0 })],
    reporting,
    rules: { ...rules, regionalManagerNetUsdAtLeast: 1174 },
    getStock,
  });
  assert.equal(result.net_total, 1174);
  assert.equal(result.approver_id, 'U04');

  const [below] = await processQuotes({
    drafts: [draft({ proposed_discount_pct: 0.0001 })],
    reporting,
    rules: { ...rules, regionalManagerNetUsdAtLeast: 1174 },
    getStock,
  });
  assert.equal(below.net_total, 1174);
  assert.equal(below.status, 'specialist_only');
});

test('contract prices are applied before the discount and compared with the full list total', async () => {
  const { drafts } = JSON.parse(await readFile(new URL('../data-pack/draft_quotes.json', import.meta.url)));
  const results = await processQuotes({ drafts, reporting, rules, getStock });
  const byId = new Map(results.map((result) => [result.draft_id, result]));
  assert.equal(byId.get('DQ-24103').net_total, 728.80);
  assert.equal(byId.get('DQ-24103').effective_discount_pct, 26.22);
  assert.equal(byId.get('DQ-24103').approver_id, 'U05');
  assert.equal(byId.get('DQ-24106').net_total, 47652);
  assert.equal(byId.get('DQ-24106').approver_id, 'U04');
  assert.equal(byId.get('DQ-24107').net_total, 456.54);
  assert.match(byId.get('DQ-24107').specialist_review_flags[0].reason, /expired contract/);
  assert.equal(byId.get('DQ-24110').duplicate_of, 'DQ-24102');
});

test('deduplication preserves order, repeated lines, units, and the receipt window', async () => {
  const line = draft().lines[0];
  const other = { ...line, part_number: 'RL170292', line: 2 };
  const repeated = { ...line, line: 3 };
  const drafts = [
    draft({ draft_id: 'duplicate', lines: [other, repeated, line] }),
    draft({ draft_id: 'single', lines: [line, other] }),
    draft({
      draft_id: 'original', created_at: '2026-10-11T09:30:00-05:00', lines: [line, other, repeated],
    }),
    draft({
      draft_id: 'outside', created_at: '2026-10-12T09:30:01-05:00', lines: [line, other, repeated],
    }),
    draft({ draft_id: 'different unit', lines: [{ ...line, unit: 'BX' }, other, repeated] }),
    draft({ draft_id: 'different quantity', lines: [{ ...line, quantity: 2 }, other, repeated] }),
    draft({ draft_id: 'different rfq', rfq_id: 'RFQ2', lines: [line, other, repeated] }),
  ];
  const results = await processQuotes({ drafts, reporting, rules, getStock });
  assert.deepEqual(results.map(({ draft_id }) => draft_id), drafts.map(({ draft_id }) => draft_id));
  assert.deepEqual(results.map(({ duplicate_of }) => duplicate_of), [
    'original', null, null, null, null, null, null,
  ]);
  assert.deepEqual(results[0], {
    draft_id: 'duplicate',
    status: 'duplicate',
    net_total: null,
    effective_discount_pct: null,
    approver_id: null,
    specialist_review_flags: [],
    duplicate_of: 'original',
  });
});

test('freshness, confidence, missing parts, and unavailable stock have distinct flags', async () => {
  const { drafts } = JSON.parse(await readFile(new URL('../data-pack/draft_quotes.json', import.meta.url)));
  const [result] = await processQuotes({
    drafts: [drafts.find(({ draft_id }) => draft_id === 'DQ-24109')],
    reporting: { ...reporting, exportedAt: '2026-10-10T21:29:59-05:00' },
    rules,
    getStock: async (parts) => {
      const stock = await getStock(parts);
      stock.set('RL107944', {
        state: 'available', quantities: [0, 0, 0], asOf: '2026-10-11T09:29:59-05:00',
      });
      stock.set('RL172063', { state: 'missing' });
      stock.delete('RL149009');
      return stock;
    },
  });
  assert.deepEqual(result.specialist_review_flags, [
    { line: null, reason: 'reporting data older than 36 hours' },
    { line: 3, reason: 'extraction confidence 0.79' },
    { line: 3, reason: 'part RL172063 missing from stock API' },
    { line: 6, reason: 'zero stock for RL107944 across all warehouses' },
    { line: 6, reason: 'stock for RL107944 older than 24 hours' },
    { line: null, reason: 'stock unavailable after retries' },
  ]);
  assert.equal(result.approver_id, 'U04');
});
