import assert from 'node:assert/strict';
import test from 'node:test';
import { canViewQuote, decide, newQuote } from '../src/workflow.js';

const specialist = { approver_id: 'S01', role: 'quote_specialist' };
const backup = { approver_id: 'U04', role: 'sales_operations_director' };
const manager = { approver_id: 'U01', role: 'regional_manager' };

function quote(overrides = {}) {
  return newQuote({ draft_id: 'DQ-TEST' }, {
    draft_id: 'DQ-TEST',
    status: 'specialist_only',
    approver_id: null,
    net_total: 75,
    specialist_review_flags: [],
    duplicate_of: null,
    ...overrides,
  });
}

test('a single specialist approval releases a specialist-only quote', () => {
  assert.deepEqual(decide(quote(), specialist, 'approve', { expected_stage: 'specialist_review' }), {
    stage: 'released', action: 'specialist_review_approved',
  });
});

test('flagged review requires explicit confirmation and records the reviewed exceptions', () => {
  const flags = [
    { line: 3, reason: 'extraction confidence 0.79' },
    { line: null, reason: 'stock unavailable after retries' },
  ];
  const escalated = quote({
    status: 'approver_required', approver_id: backup.approver_id, specialist_review_flags: flags,
  });
  const body = { expected_stage: 'specialist_review' };
  assert.throws(() => decide(escalated, specialist, 'approve', body), {
    status: 400, code: 'exceptions_confirmation_required',
  });
  assert.deepEqual(decide(escalated, specialist, 'approve', { ...body, confirm_exceptions: true }), {
    stage: 'escalation_pending', action: 'specialist_review_approved', confirmed_exceptions: flags,
  });
});

test('the routed backup can approve escalation and a specialist must release', () => {
  const pending = {
    ...quote({ status: 'approver_required', approver_id: backup.approver_id }),
    stage: 'escalation_pending',
  };
  assert.equal(canViewQuote(backup, pending), true);
  assert.equal(canViewQuote(manager, pending), false);
  assert.throws(() => decide(pending, manager, 'approve', { expected_stage: pending.stage }), {
    status: 403, code: 'forbidden',
  });
  assert.throws(() => decide(pending, specialist, 'approve', { expected_stage: pending.stage }), {
    status: 403, code: 'forbidden',
  });
  const decision = decide(pending, backup, 'approve', { expected_stage: pending.stage });
  assert.deepEqual(decision, { stage: 'specialist_release', action: 'escalation_approved' });

  const finalReview = { ...pending, stage: decision.stage };
  assert.throws(() => decide(finalReview, specialist, 'approve', { expected_stage: 'specialist_review' }), {
    status: 409, code: 'invalid_stage',
  });
  assert.deepEqual(decide(finalReview, specialist, 'approve', { expected_stage: finalReview.stage }), {
    stage: 'released', action: 'specialist_release_approved',
  });
});

test('missing pricing blocks approval, and a rejected quote cannot advance', () => {
  const unpriced = quote({ net_total: null });
  assert.equal(unpriced.stage, 'pricing_required');
  assert.throws(() => decide(unpriced, specialist, 'approve', { expected_stage: unpriced.stage }), {
    status: 409, code: 'pricing_required',
  });
  const rejected = decide(unpriced, specialist, 'reject', { expected_stage: unpriced.stage });
  assert.deepEqual(rejected, { stage: 'rejected', action: 'rejected' });
  assert.throws(() => decide({ ...unpriced, stage: rejected.stage }, specialist, 'approve', {
    expected_stage: rejected.stage,
  }), { status: 409, code: 'invalid_stage' });
});

test('duplicates are visible to specialists, audited, and closed to decisions', () => {
  const duplicate = quote({ status: 'duplicate', duplicate_of: 'DQ-ORIGINAL', net_total: null });
  assert.equal(canViewQuote(specialist, duplicate), true);
  assert.equal(duplicate.audit_history[1].action, 'duplicate_detected');
  assert.equal(duplicate.audit_history[1].duplicate_of, 'DQ-ORIGINAL');
  assert.throws(() => decide(duplicate, specialist, 'approve', { expected_stage: duplicate.stage }), {
    status: 409, code: 'invalid_stage',
  });
});
