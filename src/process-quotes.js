import Decimal from 'decimal.js';
import { contractKey } from './reporting.js';

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const hourMs = 3_600_000;
export const sampleTime = '2026-10-12T09:30:00-05:00';

function findDuplicates(drafts, windowHours) {
  const originals = new Map();
  const duplicates = new Map();
  const byReceipt = drafts.map((draft, index) => {
    const receivedAt = Date.parse(draft.created_at);
    if (!Number.isFinite(receivedAt)) throw new Error(`Invalid created_at for ${draft.draft_id}`);
    return { draft, index, receivedAt };
  }).sort((a, b) => a.receivedAt - b.receivedAt || a.index - b.index);

  for (const receipt of byReceipt) {
    const { draft, index, receivedAt } = receipt;
    const lines = draft.lines.map(({ part_number, quantity, unit }) => (
      JSON.stringify([part_number, new Money(quantity).toString(), unit])
    )).sort();
    const key = JSON.stringify([draft.rfq_id, lines]);
    const original = originals.get(key);

    if (original && receivedAt - original.receivedAt <= windowHours * hourMs) {
      duplicates.set(index, original.draft.draft_id);
    } else {
      originals.set(key, receipt);
    }
  }
  return duplicates;
}

function resolveApprover(approvers, role, region, today) {
  let approver = [...approvers.values()].find((row) => row.role === role && row.region === region);
  const visited = new Set();

  while (approver && !visited.has(approver.approver_id)) {
    visited.add(approver.approver_id);
    if (!(approver.out_of_office_from <= today && today <= approver.out_of_office_to)) {
      return approver.approver_id;
    }
    approver = approvers.get(approver.backup_approver_id);
  }
  return null;
}

export async function processQuotes({ drafts, reporting, rules, getStock, asOf = sampleTime }) {
  const now = Date.parse(asOf);
  const today = asOf.slice(0, 10);
  const exportedAt = Date.parse(reporting.exportedAt);
  const duplicates = findDuplicates(drafts, rules.duplicateWindowHours);
  const parts = drafts.flatMap((draft, index) => (
    duplicates.has(index) ? [] : draft.lines.map((line) => line.part_number)
  ));
  const stock = await getStock(parts);

  return drafts.map((draft, index) => {
    const result = {
      draft_id: draft.draft_id,
      status: 'specialist_only',
      net_total: null,
      effective_discount_pct: null,
      approver_id: null,
      specialist_review_flags: [],
      duplicate_of: duplicates.get(index) ?? null,
    };
    if (duplicates.has(index)) {
      result.status = 'duplicate';
      return result;
    }

    const flag = (line, reason) => result.specialist_review_flags.push({ line, reason });
    if (!Number.isFinite(exportedAt)) {
      flag(null, 'reporting export timestamp unavailable');
    } else if (now - exportedAt > rules.reportingMaxAgeHours * hourMs) {
      flag(null, `reporting data older than ${rules.reportingMaxAgeHours} hours`);
    }

    let listTotal = new Money(0);
    let baseTotal = new Money(0);
    let pricingComplete = true;
    let stockUnavailable = false;
    for (const line of draft.lines) {
      const { part_number: part, quantity, extraction_confidence: confidence } = line;
      if (confidence < rules.extractionConfidenceBelow) {
        flag(line.line, `extraction confidence ${confidence.toFixed(2)}`);
      }

      const product = reporting.products.get(part);
      if (product?.list_price && product.unit === line.unit) {
        const contracts = reporting.contracts.get(contractKey(draft.customer_id, part)) ?? [];
        const valid = contracts.find((row) => row.valid_from <= today && today <= row.valid_to);
        if (!valid && contracts.some((row) => row.valid_to < today)) {
          flag(line.line, `expired contract for ${part}; list price applied`);
        }
        listTotal = listTotal.plus(new Money(product.list_price).times(quantity));
        baseTotal = baseTotal.plus(new Money(valid?.contract_price ?? product.list_price).times(quantity));
      } else {
        pricingComplete = false;
        flag(line.line, `list price unavailable for ${part} in ${line.unit}`);
      }

      const reading = stock.get(part);
      if (!reading) {
        stockUnavailable = true;
      } else if (reading.state === 'missing') {
        flag(line.line, `part ${part} missing from stock API`);
      } else {
        if (reading.quantities.every((quantityOnHand) => quantityOnHand === 0)) {
          flag(line.line, `zero stock for ${part} across all warehouses`);
        }
        if (now - Date.parse(reading.asOf) > rules.stockMaxAgeHours * hourMs) {
          flag(line.line, `stock for ${part} older than ${rules.stockMaxAgeHours} hours`);
        }
      }
    }
    if (stockUnavailable) flag(null, 'stock unavailable after retries');
    if (!pricingComplete) return result;

    const discountFactor = new Money(1).minus(new Money(draft.proposed_discount_pct).div(100));
    const netTotal = baseTotal.times(discountFactor);
    const discountNumerator = listTotal.minus(netTotal).times(100);
    result.net_total = netTotal.toDecimalPlaces(2).toNumber();
    result.effective_discount_pct = listTotal.isZero()
      ? null
      : discountNumerator.div(listTotal).toDecimalPlaces(2).toNumber();

    const discountAbove = (threshold) => (
      !listTotal.isZero() && discountNumerator.gt(listTotal.times(threshold))
    );
    const needsVp = discountAbove(rules.vpDiscountPctAbove);
    if (needsVp || discountAbove(rules.regionalManagerDiscountPctAbove) ||
        netTotal.gte(rules.regionalManagerNetUsdAtLeast)) {
      result.status = 'approver_required';
      const role = needsVp ? 'vp_sales' : 'regional_manager';
      const region = needsVp ? 'ALL' : reporting.customers.get(draft.customer_id)?.region;
      result.approver_id = resolveApprover(reporting.approvers, role, region, today);
      if (!result.approver_id) flag(null, `no available ${role} approver`);
    }
    return result;
  });
}
