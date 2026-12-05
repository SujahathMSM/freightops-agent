# FreightOps Agent

An agent that checks freight carrier invoices before they are paid and re-billed to the customer.

A carrier invoice comes in. The agent reads it with an LLM, checks it against the shipment and the agreed rates, and then either approves it on its own or puts it in front of an operator with a short explanation of what is wrong. Approved invoices are reshaped into the lines that customer wants to see and sent on the day that customer accepts invoices.

Each invoice runs as a **Temporal workflow**, so a review can wait a day, escalate when nobody acts, and survive worker restarts in the middle of all that.

```
TypeScript · Temporal · Postgres · Next.js (App Router, server actions) · Ollama (local LLM) · Zod · Vitest
```

## What it does

```mermaid
flowchart LR
  A[Invoice text] --> B[Extract<br/>LLM + schema]
  B -->|fails twice| R
  B --> C[Check<br/>deterministic]
  C -->|no findings,<br/>under limit| D[Auto-approve]
  C -->|any finding| R[Operator review<br/>signal]
  R -->|no action in 24h| E[Escalate,<br/>keep waiting]
  E --> R
  R -->|reject| X[Rejected]
  R -->|approve| D2[Approved]
  D --> F[Apply customer rules]
  D2 --> F
  F -->|customer only takes<br/>invoices on Fridays| S[Durable timer]
  S --> P[Post]
  F --> P
```

**Checks** (`packages/core/src/validate.ts`):

| Finding | Meaning |
|---|---|
| `CONTAINER_INVALID` | Container number fails the ISO 6346 check digit (OCR or extraction typo) |
| `SHIPMENT_NOT_FOUND` | Valid container number, but no shipment of ours |
| `DUPLICATE_INVOICE` | Same carrier already sent this invoice number |
| `DUPLICATE_CHARGE` | Same charge type billed twice under different wording |
| `RATE_MISMATCH` | Amount differs from the agreed rate by more than 0.5% (min 1.00) |
| `UNAGREED_CHARGE` | Charge not in the quote (typically demurrage/detention). Needs evidence |
| `UNMAPPED_CHARGE` | Charge the agent could not classify |
| `TOTAL_MISMATCH` | Lines don't add up to the printed total |
| `CURRENCY_MISMATCH` | Invoiced in a different currency than quoted |
| `EXTRACTION_FAILED` | The model couldn't produce valid output, so a person reads the document |

**Customer rules** (`packages/core/src/rules.ts`): merge lines ("THC origin + destination → Port handling"), rename lines, only send on a given weekday, and a per-customer auto-approve ceiling.

**Memory**: when an operator corrects a charge type during review ("Container cleaning fee" from Kestrel → `DETENTION`), it is stored as an alias for that carrier. The next invoice with that wording gets the right type from memory, without asking the model, and the console shows that it came from memory.

## Screenshots

**Invoice queue.** What needs a person, and why.
![Invoice queue](docs/screenshots/01-invoice-queue.png)

**Review page.** Original document next to the extraction; the unmapped charge is highlighted, and changing its type teaches the agent.
![Invoice review](docs/screenshots/02-invoice-review.png)

**Customer rules and learned memory.** An operator mapped Kestrel's "Container cleaning fee" to `OCEAN_FREIGHT`, a deliberately wrong correction to test the guardrails.
![Customers and memory](docs/screenshots/03-customers-and-memory.png)

**Memory applied, and caught.** When the same invoice arrives again, the line gets its charge type from memory instead of the model ("charge type from operator memory"). The checks still run on the result: the invoice is flagged as a `DUPLICATE_INVOICE`, and the bad mapping shows up as a `DUPLICATE_CHARGE` because ocean freight is now billed twice. A wrong lesson would only pass the checks if the amount happened to match the agreed rate for a charge type not already on the invoice, which is why every use of memory is also marked in the UI.
![Memory applied](docs/screenshots/06-memory-applied.png)

**Temporal: one workflow per invoice.** Running ones are waiting for a review or for the customer's invoicing day.
![Temporal workflows](docs/screenshots/04-temporal-workflows.png)

**Temporal event history of one invoice.** Read it bottom-up: `assess` routes it to review, a 1-day escalation timer starts, the operator's `review` signal arrives and cancels it, the customer lines are prepared, and a 6-day timer holds the invoice until Friday. The full export is in [`docs/temporal-event-history.json`](docs/temporal-event-history.json).
![Temporal event history](docs/screenshots/05-temporal-event-history.png)

## Design decisions

**The LLM reads; code decides.** The model does the one thing code can't: turn a messy document into structured data. Everything involving money (sums, rate comparisons, duplicate detection, the approve/review decision) is plain TypeScript that can be unit-tested and gives the same answer every time. The model never decides whether something gets paid.

**No "confidence score" from the model.** LLM self-reported confidence isn't calibrated. The confidence signal is the cross-checks: does the container number pass its check digit, do the lines add up to the printed total, does every line map to a known charge that matches the agreed rate. If the model misreads a number, one of those almost always breaks, and the invoice goes to a person. Any finding, even a warning, means review. The agent only acts alone when there is nothing to explain.

**Structured output with one repair round, then hand it to a person.** Ollama is called with the JSON schema as `format`, which constrains decoding. If the output still fails Zod validation, the errors go back to the model once. Retrying the same prompt at temperature 0 would just return the same wrong answer, so after the repair round the activity throws a **non-retryable** `ExtractionError` and the workflow routes the invoice to review. Network and Ollama errors, on the other hand, are retryable and Temporal backs off on them. Two failure types, two policies.

**Workflows orchestrate, activities do the work.** `workflows.ts` contains no business logic and no I/O; it only decides what runs next. That keeps it deterministic for Temporal replay. Activities re-read state from Postgres instead of passing big payloads through workflow history, and each one is safe to run twice.

**The review is a signal, and the workflow writes the outcome.** The console never updates an invoice's status itself. It sends a `review` signal, and the waiting workflow applies it. A decision can't land on an invoice that isn't actually waiting, and a double-click is ignored.

**Time is a first-class input.** "Escalate after 24 hours" is `condition(..., '24 hours')`. "This customer only takes invoices on Fridays" is a `sleep()` until Friday 09:00 UTC. Both are durable timers that cost nothing while waiting and survive deploys. Without Temporal these become cron jobs plus status columns plus recovery code.

**Pure validation function → the eval harness runs the real code.** `validateInvoice` takes the invoice plus a context object (shipment, earlier invoice numbers) and touches nothing else. The evals call exactly what production calls, just with the context built from the seed data instead of Postgres.

**Everything is audited.** Every agent step and operator decision goes into `invoice_events`, shown as a timeline in the console.

## Evals

`npm run eval:generate` builds 48 invoices from three made-up carriers in three different layouts (a fixed-width table, a dotted list with `$`, and a bilingual German/English invoice with European number formatting `1.850,00`). 31 have problems planted on purpose, some with two at once. Labels come from what was planted, not from running the validator, so the eval can genuinely disagree with the code. It's seeded, so the dataset is identical on every run.

Two evals, because there are two different things that can go wrong:

| | `npm run eval:rules` | `npm run eval:e2e` |
|---|---|---|
| Input | Correct (labelled) extraction | Raw invoice text through the model |
| Measures | Do the checks catch every planted problem with no false alarms? | Does the model read correctly, and does the whole agent still catch the problems? |
| Needs | Nothing | Ollama |
| Runs in CI | Yes, must be 100% / 0 unsafe | No (local, per model) |

The headline number in both is **unsafe auto-approvals**: invoices with a planted problem that the agent would have approved with no human. That's the number that costs money. "Clean invoices sent to review anyway" is the other side: it costs operator time.

Current rules eval: 37/37 planted problems found, 0 false findings, 0 unsafe auto-approvals.

The e2e eval reports field-level accuracy (invoice number, container, total, line amounts, charge codes), repair-round count, failures and median latency per model, and writes `evals/results/e2e-<model>.md`. Run it with a couple of models and commit the results to compare them.

### Comparing models

The same eval runs against any provider; set `LLM_PROVIDER` (and the key) in `.env`:

| `LLM_PROVIDER` | Default model | Key | Structured output |
|---|---|---|---|
| `ollama` | `qwen2.5:7b` | none (local) | JSON schema as `format` |
| `anthropic` | `claude-sonnet-5-5` | `ANTHROPIC_API_KEY` | forced tool call with the schema as `input_schema` |
| `mistral` | `mistral-large-4` | `MISTRAL_API_KEY` | `response_format: json_schema` |
| `meta` (Meta Model API) | `muse-wonder-1.0` | `MODEL_API_KEY` | `response_format: json_schema` |
| `llama` (older Meta Llama API) | `Llama-4-Maverick-17B-128E-Instruct-FP8` | `LLAMA_API_KEY` | `json_schema`, falls back to `json_object` |
| `groq` | `llama-3.3-70b-versatile` | `GROQ_API_KEY` | `json_object` + schema in prompt |

Override the model with `LLM_MODEL`. Hosted adapters retry 429/5xx with backoff, and `LLM_MIN_INTERVAL_MS` paces requests for free-tier rate limits. The report lists every misread value, so you can see where a model goes wrong, not just how often.

### Results (48 invoices, December 2026)

| Model | Where it runs | Line amounts | Charge codes | Invoice no. | Findings P / R | Unsafe auto-approvals | Median latency |
|---|---|---:|---:|---:|---:|---:|---:|
| `qwen3:4b-instruct` | local, RTX 2050 (4 GB) | 100% | 100% | 95.8% (2 misses) | 100% / 100% | 0 | 13.6 s |
| `claude-sonnet-5-5` | Anthropic API | 100% | 100% | 100% | 100% / 100% | 0 | 2.9 s |
| `muse-wonder-1.0` | Meta Model API | 100% | 100% | 100% | 100% / 100% | 0 | 10.3 s |
| `mistral-large-4` | Mistral API | 100% | 100% | 100% | 100% / 100% | 0 | 14.3 s |

No extraction failures or repair rounds for any model.

What this says, and what it doesn't:

- **The dataset is too clean to separate the hosted models.** All three got everything right. These are well-formed text invoices; real ones arrive as scanned PDFs with OCR noise, rotated tables and handwritten notes. A harder v2 dataset is the next step before using this to pick a model.
- **A 4B model on a laptop GPU is already good enough on this data.** Its two misreads were invoice numbers. Because the cross-checks don't depend on the invoice number (except duplicate detection), they didn't change any approve/review decision, but a wrong invoice number could hide a duplicate, which is why the field is scored.
- **With accuracy tied, the choice comes down to latency, cost and where data may go.** Sonnet was about 5x faster than the rest; the local model is free and keeps invoices on-premises.

## Running it

Requirements: Node 22, Docker, and Ollama if you want real extraction.

```bash
npm install
docker compose up -d                      # Postgres + Temporal dev server (UI: http://localhost:8233)
npm run db:migrate && npm run db:seed

ollama pull qwen2.5:7b                    # or qwen2.5:3b on a 4 GB GPU, set OLLAMA_MODEL
npm run worker                            # terminal 1
npm run console                           # terminal 2 → http://localhost:3000
npm run ingest -- --limit 10              # terminal 3: feed the dataset in
```

No GPU? Start the worker with `LLM_PROVIDER=replay npm run worker`. It returns the labelled answers for dataset invoices, so you can try the workflow, the review flow and memory without a model. It tells you nothing about extraction quality; that's what `eval:e2e` is for. (On Windows PowerShell: `$env:LLM_PROVIDER="replay"; npm run worker`.)

To watch escalation happen: `REVIEW_SLA="2 minutes" npm run ingest -- --limit 5`, leave them alone, and refresh the queue.

Tests:

```bash
npm test             # unit tests + workflow tests on Temporal's time-skipping server
npm run typecheck
npm run eval:rules
```

The workflow tests fast-forward through the 24-hour SLA and the wait until Friday in under a second each.

## Layout

```
packages/core/src
  schemas.ts        Zod schemas and domain types (charge codes, findings, rules)
  extract.ts        prompt, schema-constrained call, repair round, alias memory
  validate.ts       the checks (pure)
  policy.ts         auto-approve vs review (pure)
  rules.ts          customer line merging/renaming, send-day calculation (pure)
  containers.ts     ISO 6346 check digit
  db.ts             Postgres access
  llm/              Ollama adapter, replay (demo) and scripted (tests) stand-ins
apps/worker/src
  workflows.ts      processInvoice: orchestration only
  activities.ts     everything with I/O
  worker.ts, ingest.ts
apps/console/app    Next.js: queue, invoice review, customers & memory
db/migrations       SQL schema
evals/              dataset generator, rules eval, end-to-end eval
```

## Not done yet / limits

- **Text in, not PDFs.** Invoices arrive here as text (email body or OCR output). A PDF → text step (or a vision model) would go in front of `extract`.
- **The prompt hasn't been tuned against many real models yet.** The replay path and the eval harness are tested; real-model numbers come from running `eval:e2e`.
- **Times are UTC.** Real customer send days should use the customer's timezone.
- **Posting is a stub.** `post` marks the invoice posted; a real one calls billing with the invoice id as the idempotency key.
- **Approving after code corrections doesn't re-run the checks.** The operator's approval is final. Re-assessing and showing the diff would be the next step.
- **No auth on the console.** The reviewer name is typed in.
- Carriers, customers and invoices are all made up.
