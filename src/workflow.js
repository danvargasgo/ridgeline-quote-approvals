export const stages = {
  review: 'specialist_review',
  escalation: 'escalation_pending',
  release: 'specialist_release',
  released: 'released',
  rejected: 'rejected',
  duplicate: 'duplicate',
  pricing: 'pricing_required',
};

const approvalTransitions = {
  [stages.escalation]: { stage: stages.release, action: 'escalation_approved' },
  [stages.release]: { stage: stages.released, action: 'specialist_release_approved' },
};

const terminalStages = new Set([stages.released, stages.rejected, stages.duplicate]);

export function isSpecialist(actor) {
  return actor.role === 'quote_specialist';
}

export function canViewQuote(actor, quote) {
  return isSpecialist(actor) || actor.approver_id === quote.approver_id;
}

export function auditEvent({ actor, action, version, before, after, ...details }) {
  return {
    actor,
    action,
    timestamp: new Date(),
    quote_version: version,
    before_stage: before,
    after_stage: after,
    ...details,
  };
}

export function newQuote(draft, routing) {
  const version = 1;
  const duplicate = routing.status === 'duplicate';
  let stage = stages.review;
  if (duplicate) stage = stages.duplicate;
  else if (routing.net_total === null) stage = stages.pricing;

  return {
    ...routing,
    draft,
    version,
    stage,
    audit_history: [
      auditEvent({ actor: 'system', action: 'processed', version, before: null, after: 'received' }),
      auditEvent({
        actor: 'system',
        action: duplicate ? 'duplicate_detected' : 'routed',
        version,
        before: 'received',
        after: stage,
        routing_status: routing.status,
        approver_id: routing.approver_id,
        duplicate_of: routing.duplicate_of,
      }),
    ],
  };
}

export class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function decide(quote, actor, decision, body = {}) {
  const stage = quote.stage;
  if (terminalStages.has(stage)) {
    throw new RequestError(409, 'invalid_stage', `Decisions are closed at stage ${stage}.`);
  }

  const authorized = stage === stages.escalation
    ? actor.approver_id === quote.approver_id
    : isSpecialist(actor);
  if (!authorized) {
    throw new RequestError(403, 'forbidden', 'This user cannot act at the current stage.');
  }

  if (typeof body?.expected_stage !== 'string') {
    throw new RequestError(400, 'expected_stage_required', 'Provide expected_stage from the quote.');
  }
  if (body.expected_stage !== stage) {
    throw new RequestError(409, 'invalid_stage', `Expected stage does not match current stage ${stage}.`);
  }
  if (decision === 'reject') return { stage: stages.rejected, action: 'rejected' };

  if (stage === stages.pricing || quote.net_total === null) {
    throw new RequestError(409, 'pricing_required', 'A priced revision is required before approval.');
  }
  if (stage !== stages.review) {
    const transition = approvalTransitions[stage];
    if (transition) return transition;
    throw new RequestError(409, 'invalid_stage', `Cannot approve at stage ${stage}.`);
  }

  const flags = quote.specialist_review_flags;
  if (flags.length > 0 && body.confirm_exceptions !== true) {
    throw new RequestError(400, 'exceptions_confirmation_required', 'Confirm the flagged exceptions before approving review.');
  }
  const escalated = quote.status === 'approver_required';
  if (escalated && !quote.approver_id) {
    throw new RequestError(409, 'approver_required', 'An assigned approver is required before escalation.');
  }
  return {
    stage: escalated ? stages.escalation : stages.released,
    action: 'specialist_review_approved',
    ...(flags.length > 0 && { confirmed_exceptions: flags }),
  };
}
