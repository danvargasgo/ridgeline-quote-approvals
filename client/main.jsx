import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { isSpecialist, stages } from '../src/workflow.js';
import './style.css';

const identities = DEMO_IDENTITIES;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const auditTime = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium', timeStyle: 'medium',
});
const labels = {
  specialist_only: 'Specialist only',
  approver_required: 'Approver required',
  [stages.review]: 'Specialist review',
  [stages.escalation]: 'Escalation pending',
  [stages.release]: 'Specialist release',
  [stages.pricing]: 'Pricing required',
  specialist_review_approved: 'Specialist review approved',
  escalation_approved: 'Escalation approved',
  specialist_release_approved: 'Final release approved',
  duplicate_detected: 'Duplicate detected',
};
const label = (value) => labels[value] ?? (value ? value[0].toUpperCase() + value.slice(1) : '—');

async function request(actor, path = '', { signal, body } = {}) {
  const response = await fetch(`/api/quotes${path}`, {
    signal,
    method: body ? 'POST' : 'GET',
    headers: {
      'X-User-Id': actor.approver_id,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.message ?? `Quote API request failed (HTTP ${response.status}).`), {
      status: response.status,
    });
  }
  return data;
}

function QuotePanel({ id, actor, pending, setPending, onUpdate }) {
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const path = `/${encodeURIComponent(id)}`;

  useEffect(() => {
    const controller = new AbortController();
    request(actor, path, { signal: controller.signal })
      .then(setQuote)
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [actor, path]);

  if (!quote) {
    return error ? <p className="error" role="alert">{error}</p> : <p role="status">Loading quote…</p>;
  }

  const { stage, net_total: total, specialist_review_flags: flags } = quote;
  const canAct = stage === stages.escalation
    ? actor.approver_id === quote.approver_id
    : isSpecialist(actor) && [stages.review, stages.release, stages.pricing].includes(stage);
  const canApprove = canAct && stage !== stages.pricing && total !== null &&
    !(stage === stages.review && quote.status === 'approver_required' && !quote.approver_id);
  const needsConfirmation = canApprove && stage === stages.review && flags.length > 0;

  async function decide(action) {
    setPending(true);
    setError('');
    try {
      const updated = await request(actor, `${path}/${action}`, {
        body: {
          expected_stage: stage,
          ...(action === 'approve' && needsConfirmation && { confirm_exceptions: confirmed }),
        },
      });
      setQuote(updated);
      onUpdate(updated);
      setConfirmed(false);
    } catch (failure) {
      setError(failure.message);
      if (failure.status === 409) {
        setConfirmed(false);
        try {
          const current = await request(actor, path);
          setQuote(current);
          onUpdate(current);
        } catch (refreshFailure) {
          setError(`${failure.message} ${refreshFailure.message}`);
        }
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <article aria-labelledby="quote-title">
      <h2 id="quote-title">{id}</h2>
      <dl className="quote-fields">
        <div><dt>Routing status</dt><dd>{label(quote.status)}</dd></div>
        <div><dt>Workflow stage</dt><dd>{label(stage)}</dd></div>
        <div><dt>Net total</dt><dd>{total === null ? '—' : dollars.format(total)}</dd></div>
        <div><dt>Effective discount</dt><dd>{quote.effective_discount_pct === null
          ? '—' : `${quote.effective_discount_pct.toFixed(2)}%`}</dd></div>
        <div><dt>Routed approver</dt><dd>{quote.approver_id ?? '—'}</dd></div>
        {quote.duplicate_of && <div><dt>Duplicate of</dt><dd>{quote.duplicate_of}</dd></div>}
      </dl>

      <section aria-labelledby="flags-title">
        <h3 id="flags-title">Review flags</h3>
        {flags.length ? (
          <ul className="flags">
            {flags.map(({ line, reason }, index) => (
              <li key={index}>{line === null ? 'Quote' : `Line ${line}`} · {reason}</li>
            ))}
          </ul>
        ) : <p className="muted">No review flags.</p>}
      </section>

      {error && <p className="error" role="alert">{error}</p>}
      {canAct && (
        <section aria-label="Quote decision">
          {needsConfirmation && (
            <label className="confirm">
              <input type="checkbox" checked={confirmed} disabled={pending}
                onChange={(event) => setConfirmed(event.target.checked)} />
              I reviewed and confirm the flagged exceptions.
            </label>
          )}
          {stage === stages.pricing && <p>A priced revision is required before approval.</p>}
          {stage === stages.review && quote.status === 'approver_required' && !quote.approver_id &&
            <p>An assigned approver is required before escalation.</p>}
          <div className="actions">
            <button type="button" className="primary"
              disabled={pending || !canApprove || (needsConfirmation && !confirmed)}
              onClick={() => decide('approve')}>
              {stage === stages.release ? 'Approve release' : 'Approve'}
            </button>
            <button type="button" disabled={pending} onClick={() => decide('reject')}>Reject</button>
            {pending && <span role="status">Saving decision…</span>}
          </div>
        </section>
      )}

      <section aria-labelledby="audit-title">
        <h3 id="audit-title">Audit trail</h3>
        <ol className="audit">
          {quote.audit_history.map((event, index) => (
            <li key={index}>
              <div><strong>{label(event.action)}</strong> · {label(event.actor)}</div>
              <div>{label(event.before_stage)} → {label(event.after_stage)}</div>
              <small>Version {event.quote_version} · <time dateTime={event.timestamp}>
                {auditTime.format(new Date(event.timestamp))}
              </time></small>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}

function Queue({ actor, pending, setPending }) {
  const [quotes, setQuotes] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    request(actor, '', { signal: controller.signal })
      .then((rows) => {
        setQuotes(rows);
        setSelected(rows[0]?.draft_id ?? null);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [actor]);

  function updateQuote(updated) {
    setQuotes((rows) => rows.map((row) => row.draft_id === updated.draft_id
      ? { ...row, stage: updated.stage }
      : row));
  }

  return (
    <main className="queue">
      <section className="panel" aria-labelledby="queue-title">
        <h2 id="queue-title">Quotes</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {!quotes && !error && <p role="status">Loading quotes…</p>}
        {quotes?.length === 0 && <p>No quotes for this identity.</p>}
        {!!quotes?.length && (
          <ul className="quote-list">
            {quotes.map(({ draft_id, stage }) => (
              <li key={draft_id}>
                <button type="button" aria-pressed={selected === draft_id} disabled={pending}
                  onClick={() => setSelected(draft_id)}>
                  <strong>{draft_id}</strong><span>{label(stage)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {selected && (
        <div className="panel">
          <QuotePanel key={selected} id={selected} actor={actor}
            pending={pending} setPending={setPending} onUpdate={updateQuote} />
        </div>
      )}
    </main>
  );
}

function App() {
  const [identityId, setIdentityId] = useState('S01');
  const [pending, setPending] = useState(false);
  const actor = identities.find(({ approver_id }) => approver_id === identityId);

  return (
    <>
      <header className="bar">
        <div>
          <h1>Ridgeline Quote Approvals</h1>
          <label>
            Demo identity
            <select value={identityId} disabled={pending} onChange={(event) => setIdentityId(event.target.value)}>
              {identities.map(({ approver_id, name }) => (
                <option key={approver_id} value={approver_id}>{approver_id} · {name}</option>
              ))}
            </select>
          </label>
        </div>
      </header>
      <Queue key={identityId} actor={actor} pending={pending} setPending={setPending} />
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
