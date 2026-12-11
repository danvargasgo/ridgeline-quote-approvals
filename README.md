# Ridgeline Quote Approvals

## Repository

[Public GitHub repository](https://github.com/danvargasgo/ridgeline-quote-approvals)

## How to Run

Use Node 22, Python 3.9 or later, and a running MongoDB instance. From the repository root, install dependencies and start the supplied stock mock in the first terminal.

```sh
npm ci
MOCK_FAILURE_RATE=0 python3 data-pack/mock_stock_api.py
```

Start Express in a second terminal.

```sh
npm start
```

In a third terminal, process the sample drafts and start the React app.

```sh
npm run process:samples
npm run dev:client
```

Open the [React review queue](http://127.0.0.1:5173). Vite proxies `/api` to Express on port `3000`. The sample command reads `data-pack/draft_quotes.json` and `data-pack/reporting_db/`, checks the stock mock on port `8080`, inserts new quotes into MongoDB, and writes `outputs/routing_results.json`.

Express and the sample command default to `mongodb://127.0.0.1:27017` and database `ridgeline_demo`. Set the same `MONGODB_URI` and `MONGODB_DB` for both when overriding those defaults. Export other overrides in the process that uses them. `STOCK_API_URL`, `REPORTING_DB_DIR`, and `OUTPUT_PATH` change the sample inputs and report destination. For a different Express port, set the same `PORT` in the Express and Vite terminals. The Python mock uses its own terminal's `PORT` and supports `MOCK_FAILURE_RATE` and `MOCK_LATENCY_MS`. See `.env.example` for the supported names.

Run the native Node test suite and build the static client into `client/dist/`.

```sh
npm test
npm run build
```

## Approach

The main decision is to automate routing and backup assignment while requiring a specialist to release every quote. A specialist-only quote needs one approval, which releases it. An escalated quote needs specialist review, approval from the resolved assignee, and final specialist release. The exported routing status and the workflow stage are stored separately.

Pricing uses a valid contract price when available and falls back to list price, with a flag for an expired contract. The proposed discount applies to the chosen base. Effective discount compares the resulting net total with the entire quote at list price. `config/approval-rules.json` routes above 25% to the VP first. Otherwise, above 15% or at least $25,000 goes to the regional manager. The processor uses unrounded amounts for routing and rounds exported dollars and percentages to two decimal places.

The API validates the demo `X-User-Id` against the approver CSV. Specialists can see all quotes and act on specialist stages. Other approvers see their assigned quotes, and only the resolved assignee can decide an escalation, even when a backup has a different directory role. Specialists explicitly confirm review flags before approving a flagged review. An unpriced quote needs a priced revision before approval. A rejection ends the workflow.

The demo uses the fictional RFQ drafts and read-only CSV snapshot, a supplied HTTP stock mock, and header-based identity in place of company SSO. Editing is a documented stub. A specialist edit would create a new quote version, run it through the same pricing and stock checks, and reroute it. The new version would restart specialist review once priced. Prior approvals would remain in the audit history and would be invalid for the new version. The demo records release without sending a customer message.

## Reliability

The sample clock is fixed at `2026-10-12T09:30:00-05:00` for contract validity, out-of-office coverage, and data freshness. Stock requests batch up to 50 distinct parts, with three attempts, a one-second timeout per attempt, and delays of 250 ms and 500 ms. Failures and retry exhaustion appear on stderr. An unavailable stock response leaves the quote in review and has a separate flag from an explicitly missing part. The processor also flags all-zero inventory, stock readings older than 24 hours, reporting exports older than 36 hours, and extraction confidence below 0.85.

Sample `created_at` stands in for receipt time. A draft repeats an original if its RFQ ID and order-independent part, quantity, and unit fingerprint match within 24 hours. The fingerprint keeps repeated line entries. Duplicates remain visible and create no second approval request. MongoDB sample imports insert by draft ID and preserve existing workflow and audit history when rerun.

Each MongoDB quote holds its audit history, including processing, routing or duplicate detection, and accepted human decisions. A decision supplies the expected stage. A single conditional update matches the quote ID, version, and stage, then changes the stage and appends the audit entry atomically. Each entry records the actor, action, timestamp, quote version, and before and after stages.

## Production

```mermaid
flowchart LR
    Extraction["RFQ extraction team"] -->|Draft quotes| API["Express quote service"]
    SAP["On-premises SAP"] -->|Nightly export| Reporting["Read-only reporting export"]
    API -->|Read products, customers, contracts, approvers| Reporting
    API -->|Read warehouse inventory| Stock["Stock API"]
    Staff["Specialists and approvers"] --> React["React review queue"]
    React -->|Staff sign-in| SSO["Company SSO"]
    React -->|Authenticated review requests| API
    API -->|Validate staff identity| SSO
    API <-->|Quotes, stages, and audit events| Mongo[("MongoDB workflow and audit")]
    API -->|Final human approval recorded| Release["Specialist release"]
    Release --> Delivery["Customer delivery worker"]
    Delivery --> Customer["Customer"]
```

- **Deployment.** Serve React and Express behind an internal gateway. Run Express and MongoDB on private networks. Reach the on-premises reporting export and the internal stock API over approved private connectivity, using read-only service identities and managed secrets. SAP publishes the export and receives no writes from the quote service. Deliver only a released quote version.
- **Monitoring.** Measure p50 and p95 from draft receipt to final specialist approval and queue wait by stage and region. Track the oldest pending quote, stale snapshots, unavailable stock batches, and delivery failures.
- **Rule changes.** Store versioned approval rules in a managed configuration store. Validate threshold order, directory roles, and backup mappings, then replay sample and boundary cases before activation. Record the rule version with each routing decision and support rollback by reactivating the previous version.
- **Next two weeks.** In week one, connect company SSO and private reporting and stock integrations, then validate permissions and outage behavior in staging. In week two, build versioned edits and approval invalidation, add an idempotent delivery worker for released quotes, and run a pilot with queue and approval-time dashboards.
