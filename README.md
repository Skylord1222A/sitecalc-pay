# SiteCalc Pay

SiteCalc Pay is a zero-dependency Node.js server with a single mobile-first page for two construction-planning calculators:

1. **Concrete slab estimator** — wet/dry volumes, cement bags to order, sand and granite in m³ and truck trips, water, and a cost estimate.
2. **Quick BOQ sheet** — editable line items, templates, contingency and totals.

The preview is free and shows only a headline (wet volume or estimated total). The itemised schedule, order quantities, costs, printable/PDF report and CSV export stay **locked** until a Fiber payment of **1 CKB** is verified by both the merchant and the payer Fiber nodes. Receipts and a local report history let buyers reopen unlocked reports for free.

## Hosted demo

A hosted instance is available at **https://sitecalc-pay.onrender.com**.

- **Works there:** both calculators and the free headline preview.
- **Not available there:** Fiber payment and unlock. The hosted instance has no Fiber nodes attached, so `/api/health` reports offline and unlock stays unavailable. The paid report, receipt, PDF and CSV flow requires running locally with your merchant and payer Fiber nodes as described below.

## Who it is for

- Builders, site supervisors and small contractors pricing a slab pour or a short bill of quantities.
- Quantity surveyors and estimators who want a fast, offline-friendly planning sheet with explicit assumptions.
- Developers evaluating a pay-per-report flow powered by [Fiber](https://github.com/nervosnetwork/fiber) JSON-RPC micropayments.

It is a planning calculator, not a structural design service and not an accounting or contract system.

## Run

Requirements: Node.js **20 or newer**. There are no npm dependencies, so there is nothing to install.

```bash
npm start          # node server.js
# open http://127.0.0.1:3000
```

Configuration is read from environment variables (no `.env` file is loaded by the app):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the SiteCalc Pay server |
| `HOST` | `127.0.0.1` locally; `0.0.0.0` when `PORT` is set | Bind address. An explicit `HOST` always wins; setting `PORT` without `HOST` (as Render does) binds all interfaces |
| `MERCHANT_RPC_URL` | `http://127.0.0.1:8227` | Merchant Fiber node JSON-RPC endpoint |
| `PAYER_RPC_URL` | `http://127.0.0.1:8237` | Payer Fiber node JSON-RPC endpoint |
| `FIBER_CURRENCY` | `Fibt` | Invoice currency code: `Fibt`, `Fibb` or `Fibd` |
| `INVOICE_EXPIRY_SECONDS` | `600` | Invoice expiry sent to `new_invoice` and shown in the UI |
| `RPC_TIMEOUT_MS` | `3000` | Per-request timeout when talking to either Fiber node |
| `PAYMENT_POLL_INTERVAL_MS` | `500` | Delay between polls of both nodes while confirming a payment |
| `UNLOCK_WAIT_MS` | `3500` | How long an `unlock` request keeps polling before returning `202 pending` |
| `DATA_DIR` | `./data` | Directory for `state.json` (reports, payment attempts, receipts) |

Both Fiber RPC endpoints should be local or otherwise private. SiteCalc Pay never needs wallet keys or passwords; it only calls the JSON-RPC methods listed below. Do not expose the Fiber RPC ports to the public internet.

## Fiber payment usage

SiteCalc Pay talks JSON-RPC 2.0 over HTTP to two Fiber nodes:

- **Merchant node** (default `http://127.0.0.1:8227`): `node_info`, `new_invoice`, `get_invoice`, `cancel_invoice`
- **Payer node** (default `http://127.0.0.1:8237`): `node_info`, `send_payment`, `get_payment`

### Flow

1. `POST /api/reports` validates inputs, computes the full report, stores it in `locked` state and returns only the report ID, hash and preview.
2. `POST /api/reports/:id/unlock` (JSON body, e.g. `{}`):
   - Checks `node_info` on both nodes. If either is unreachable, returns `503` with an honest offline status and creates no invoice.
   - Generates a fresh 32-byte `payment_preimage` and derives `payment_hash = sha256(preimage)`. The preimage is never persisted or returned.
   - Creates a merchant invoice with `new_invoice`: amount `1 CKB` = `100000000` shannons (`0x5f5e100`), currency `Fibt` (configurable), expiry from config, `hash_algorithm: "sha256"`, and description `SiteCalc Pay report <REPORT_ID>`.
   - Verifies that the returned invoice address exists and that the node's payment hash equals `sha256(preimage)`.
   - Calls `send_payment` on the payer node with that invoice address.
   - Polls `get_payment` and `get_invoice` at least once and until `UNLOCK_WAIT_MS` elapses. It returns `202 pending` if still unconfirmed, or `402` with the exact terminal status.
3. The report unlocks **only** when the payer payment status is `Success` **and** the merchant invoice status is `Paid`. Any other combination leaves the report locked.

Invoice statuses used: `Open`, `Cancelled`, `Expired`, `Received`, `Paid`. Payment statuses used: `Created`, `Inflight`, `Success`, `Failed`, plus the local `SendError` marker when the payer node rejects `send_payment` with a JSON-RPC error.

### Idempotency, retries and held-for-review states

Everything is keyed by report ID and serialized with a per-report async lock, so paying the same invoice twice or clicking unlock repeatedly can never double-unlock or double-charge.

- **Already unlocked**: `unlock`, `/status`, `/full` and `GET /api/reports/:id` return the stored receipt from local state. No RPC call is needed, so reopening an unlocked report stays free even if the nodes are offline.
- **Pending** (`Inflight`/`Open`, `Success`/`Open`, `Inflight`/`Paid`): the UI shows the exact per-node status and keeps polling the same invoice. Unlock retries resume polling the same invoice instead of creating another.
- **Terminal retry statuses** (`failed`, `expired`, `cancelled`): before any replacement invoice is created, the server re-checks the previous invoice:
  - `Paid` or `Received`: resumes confirming that same attempt (it may already be paid).
  - `Open`: calls `cancel_invoice` and requires confirmation that the invoice is `Cancelled` or `Expired`. If cancellation fails or the invoice is still open, the server returns `402` and **does not** create a new invoice, to avoid a double charge.
  - `Expired` or `Cancelled`: safe to issue a new invoice with a fresh preimage.
- **Inconsistent cross-node states** (`Success` + `Expired`/`Cancelled`, or `Failed` + `Paid`/`Received`): the report is held locked for review. Retries only re-poll the same invoice — no new invoice is created automatically and the attempt is never charged again.
- **Offline**: an already-unlocked report stays readable; a locked report returns `503 offline` and keeps its existing attempt and payment hash untouched.

`Fibt` is the usual Fiber testnet currency code; `Fibb` and `Fibd` are also accepted via `FIBER_CURRENCY`. Use whichever code your Fiber node deployment expects.

### No fake payments, no mock mode

The browser UI has no mock or demo payment mode. It always calls the real server, which always talks to the configured Fiber RPC endpoints. If the nodes are down, the UI shows an offline state and unlock stays unavailable.

The automated integration tests are the only place Fiber is mocked: `test-support/fiber-mock.js` is an in-process HTTP JSON-RPC **test double** with no network, no keys and no real CKB. Test files that use it are named `*.mock-rpc.test.js` and say so at the top. The automated suite never moves real CKB; the only live payments are the two local Fiber unlocks recorded under [Live local unlock proof](#live-local-unlock-proof). You must run it against your own merchant and payer Fiber nodes to move real (or testnet) CKB.

## Live local unlock proof

On 2026-12-17 the full paid flow was run locally against two live Fiber nodes (merchant RPC `127.0.0.1:8227`, payer RPC `127.0.0.1:8237`, node version `0.10.1`, currency `Fibt`). Exactly two payments were made — 2 CKB total, fee `0` — and each report unlocked only when the payer reported `Success` and the merchant invoice reported `Paid`.

| Tool | Report ID | Report SHA-256 | Payment hash | Amount | Paid at (UTC) |
| --- | --- | --- | --- | --- | --- |
| Slab | `SC-20261217-53B10EEB` | `20dde94a3b92913eeb2f76f6c1ba4db68884bdc73381ad544f49dcf3ab81438b` | `0xcc39658dad8841f6f660237396195821028423ace8c44ad8f8ab4572a1ef7f2b` | 1 CKB (`100000000` shannons) | 2026-12-17T05:01:31.658Z |
| BOQ | `SC-20261217-BAC7E917` | `0cb33eb12ced05b327dd9a5bb6d5e2eaea77e572e8f94cb4dd4640c9a7e22545` | `0x5f8890d56e1d7992c11977341eea1986bbd42ae283ca59f4ef66efe7e213eb2c` | 1 CKB (`100000000` shannons) | 2026-12-17T05:01:49.605Z |

Supporting evidence from the same run:

- Direct Fiber checks: payer `get_payment` status `Success` with fee `0x0`; merchant `get_invoice` status `Paid`, amount `0x5f5e100` (1 CKB), description `SiteCalc Pay report <REPORT_ID>`, and an invoice payment hash equal to the payment hash in the table.
- Balances moved by exactly 200,000,000 shannons: payer `0x94443ce00 → 0x93e4ded00 → 0x938580c00`, merchant `0xbebc200 → 0x11e1a300 → 0x17d78400`. Channel state `ChannelReady`, no pending TLCs after settlement.
- Both reports returned `402` while unpaid, then the itemised report and receipt after payment. The slab total was `₦386,004` and the BOQ total was `₦159,500` (reference examples below).
- These are local Fiber `Fibt` nodes, not mainnet funds. Payment preimages are never printed, returned or persisted.

## Hard-test summary

A hard-test pass covered the local server (`http://127.0.0.1:3000`) with both live Fiber nodes:

| Check | Result | Evidence |
| --- | --- | --- |
| Health endpoint | PASS | `GET /api/health` → `200`, both nodes reachable (`0.10.1`), `ok: true`, payment `1 CKB Fibt`; `/api/config` → `200` |
| Invalid inputs rejected | PASS | 13 invalid live preview/report payloads → `400 INVALID_INPUT`; malformed JSON → `400 INVALID_JSON`; `text/plain` → `415 UNSUPPORTED_MEDIA_TYPE`; unknown/malformed report IDs → `404 NOT_FOUND`; no balances moved |
| Unpaid stays locked | PASS | fresh reports `201` locked; `/full` → `402`; `/status` → `402` with `paymentHash: null` |
| Slab unlock (`Success` + `Paid`) | PASS | one `POST /unlock` → `200` in ~560 ms; see proof table |
| BOQ unlock (`Success` + `Paid`) | PASS | one `POST /unlock` → `200` in ~549 ms; see proof table |
| Duplicate unlock and reopen are free | PASS | repeated `/unlock` → `200` with identical payload in 2–21 ms, no new RPC, balances unchanged; `/full` and browser history reopen make no unlock request |
| Restart persistence | PASS | app restarted while Fiber nodes stayed up; `/full` payloads byte-identical after restart; duplicate unlock still free; receipts/history intact (10/10 restart checks) |
| PDF print view | PASS | slab report → 2 pages (251,729 bytes), BOQ report → 1 page (189,324 bytes); decoded PDF text contains all line items, costs, assumptions, disclaimers, report/payment hashes and the footer at the end of the last page |
| CSV export | PASS | slab `sitecalc-slab-SC-20261217-53B10EEB.csv` (3,550 bytes) and BOQ `sitecalc-boq-SC-20261217-BAC7E917.csv` (1,530 bytes): UTF-8 BOM, CRLF, correct content |
| Mobile viewport | PASS | 390×844: no horizontal overflow on the top, slab report and BOQ report views; action buttons ≥46 px tall |
| Browser UI | PASS | 19/19 headless Chrome checks: history, reopen, receipt, report content, print media, PDF, CSV, reload restore, mobile, zero console errors, zero unlock requests on reopen |
| Payments made | PASS | exactly 2 live payments, 2 CKB total, fee 0 |

One real bug was found and fixed during this pass: the print/PDF footer used `position: fixed; bottom: -13mm`, which Chrome painted over page-2 content. It now stays in normal flow (commit `9227366`), with a CSS regression test, and the PDFs were rasterised to confirm the clean output. A few initial failures were assertion mistakes in the throwaway test harness (not app behaviour) and were corrected in the harness. Test scripts and temporary artifacts live outside the repository.

## Calculation methods

### Concrete slab estimator

Inputs: length `L`, width `W`, thickness `T` in metres; mix preset `1:1.5:3`, `1:2:4`, `1:3:6` or a custom `cement:sand:aggregate` ratio; wastage % (default 5, 0 allowed); dry factor fixed at `1.54`; cement density default `1440 kg/m³`; bag size default `50 kg`; water/cement ratio default `0.5`; truck size `10`, `20` or `30` tonnes; currency; unit rates.

```
wetNet      = L × W × T
wetGross    = wetNet × (1 + wastage% / 100)
dryNet      = wetNet × 1.54
dryGross    = wetGross × 1.54

partVolume(dry, part) = dry × part / (cement + sand + aggregate)
cement net kg   = partVolume(dryNet, cementParts) × cementDensity
cement gross kg = partVolume(dryGross, cementParts) × cementDensity
bagsExact       = cement gross kg / bagSizeKg
orderBags       = ceil(bagsExact)          # whole bags, rounded up
ordered kg      = orderBags × bagSizeKg

sand net m³     = partVolume(dryNet, sandParts)
sand gross m³   = partVolume(dryGross, sandParts)
sand tonnes     = sand gross m³ × 1.6      # assumed bulk density
sand trips      = ceil(sand tonnes / truckSizeTonnes)

granite net m³   = partVolume(dryNet, aggregateParts)
granite gross m³ = partVolume(dryGross, aggregateParts)
granite tonnes   = granite gross m³ × 1.5
granite trips    = ceil(granite tonnes / truckSizeTonnes)

water litres    = cement gross kg × waterCementRatio   # informational, not costed

cement cost  = orderBags × rate per bag
sand cost    = sand gross m³ × rate per m³
granite cost = granite gross m³ × rate per m³
total cost   = cement cost + sand cost + granite cost
```

Raw (unrounded) volumes drive the later steps; displayed volumes are rounded to 2 decimals, cement kg and water litres to 1 decimal, and money to 2 decimals. Truck trips are rounded up to whole loads separately for sand and granite.

**Worked example** — 6 m × 4 m × 0.15 m, mix `1:2:4`, 5% wastage, 50 kg bags, 1440 kg/m³, w/c 0.5, 20 t truck:

| Quantity | Net | Gross (with wastage) |
| --- | --- | --- |
| Wet volume | 3.60 m³ | 3.78 m³ |
| Dry volume (× 1.54) | 5.54 m³ | 5.82 m³ |
| Cement | 1140.5 kg | **1197.5 kg** → 23.95 bags → **order 24 bags** (1200 kg) |
| Sand | 1.58 m³ | **1.66 m³** → 2.66 t → 1 trip (20 t truck) |
| Granite | 3.17 m³ | **3.33 m³** → 4.99 t → 1 trip (20 t truck) |
| Water | — | 598.8 L (from gross cement, informational) |

With sample rates of ₦9,500 per bag, ₦25,000 per m³ of sand and ₦35,000 per m³ of granite: cement ₦228,000 + sand ₦41,580 + granite ₦116,424 = **₦386,004**.

### Quick BOQ sheet

Inputs: 1–100 rows of `item`, `unit`, `quantity`, `unitPrice`; contingency %; currency.

```
line amount       = round2(qty × unitPrice)     # each line rounded before summing
subtotal          = round2(sum of line amounts)
contingencyAmount = round2(subtotal × contingency% / 100)
total             = round2(subtotal + contingencyAmount)
```

Five editable templates are included (concrete slab materials, block wall, simple room finishing, roofing, site preliminaries). Sample template rates are examples only.

Reference check: 100 pcs @ ₦500 = ₦50,000; 10 bags @ ₦9,500 = ₦95,000; subtotal ₦145,000; 10% contingency ₦14,500; total **₦159,500**.

### Rates, accessories and currencies

- Unit rates are editable in the form and saved in `localStorage` as local defaults for next time.
- The slab accessories checklist (binding wire, BRC mesh, DPM/polythene, nails) is a site reminder only. No quantities or costs are computed for those items and they are excluded from the estimated total.
- Supported display currencies: NGN, USD, EUR, GBP, GHS, KES, ZAR, XOF.

## Report, receipt and local history

Unlocked reports include:

- Net and gross quantities shown separately, with the calculation method for each material.
- A materials/cost schedule, sand and granite haulage trips for the selected truck size, and informational water volume.
- Assumptions list, report date, and a price-validity disclaimer stating that unit rates are user-entered assumptions as of that date, not live quotations (plus a quantity-estimate disclaimer stating the output is not a structural design).
- Report ID and SHA-256 hash in the on-screen report, CSV and print/PDF footer.
- Print stylesheet (`@media print` / `@page`) for a clean PDF via the browser's print dialog, and a CSV export beside it.

The receipt panel shows report ID, the SHA-256 hash of the canonical JSON of `{version, tool, inputs, results}` (sorted keys), payment hash, amount (1 CKB), currency and paid time. Local history (last 50 reports) is stored in the browser; **Open report — free** fetches the already-unlocked report from the server without any new invoice or charge.

## HTTP API

All API requests and responses are JSON unless noted. Errors have the shape `{ "error": "…", "code": "…" }`.

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/config` | Payment amount/currency, invoice expiry, report version |
| `GET` | `/api/health` | `200` if both Fiber nodes answer `node_info`, otherwise `503`; includes per-node reachability, version and node name |
| `POST` | `/api/preview` | Free headline preview only (`{tool, inputs}`) |
| `POST` | `/api/reports` | `201` locked report summary with report ID, preview, hash and payment info (no schedule) |
| `GET` | `/api/reports/:id` | Locked summary or unlocked report + receipt |
| `GET` | `/api/reports/:id/full` | `200` unlocked report + receipt, or `402` locked |
| `POST` | `/api/reports/:id/unlock` | JSON body required (e.g. `{}`). Creates/resumes the payment and returns `200` unlocked, `202` pending, `402` terminal/inconsistent, or `503` offline |
| `GET` | `/api/reports/:id/status` | Polls the current attempt: `200` unlocked, `202` pending, `402` terminal/unpaid, or `404` |

A malformed or unknown report ID on any `/api/reports/:id…` route returns `404`.

Request rules: `Content-Type: application/json` is required for JSON endpoints (`415` otherwise), bodies are limited to 100,000 bytes (`413`), invalid or non-object JSON is `400`, invalid calculator inputs are `400` with `code: "INVALID_INPUT"`, and wrong methods are `405` with an `Allow` header.

Static files (`/`, `/index.html`, `/styles.css`, `/app.js`, `/dom.js`, `/reports.js`, `/calc.js`, `/favicon.svg`) are served with a strict Content-Security-Policy (`default-src 'self'`, no inline scripts or styles) and `nosniff` / frame-deny headers.

## Tests

```bash
npm test           # node --test
```

The suite has no dependencies and runs in a few seconds:

- `test/calc.test.js` — pure calculation, validation, canonical JSON/hash, preview and disclaimer tests.
- `test/payment-flow.mock-rpc.test.js` — end-to-end server payment state machine against the mock Fiber RPC test double.
- `test/http-edge.mock-rpc.test.js` — health/offline behavior, static headers/CSP, request validation and error codes against the same mock.

**Current status:** `npm test` runs **35 tests, 35 pass, 0 fail** (exit code 0).

**Mocking disclosure:** all tests that touch Fiber use mocked JSON-RPC — the two `*.mock-rpc.test.js` files replace the Fiber nodes with the in-memory test double in `test-support/fiber-mock.js`, and the pure-calculation tests in `test/calc.test.js` make no network or RPC calls at all. No real Fiber node, wallet key or CKB is involved in `npm test`. What is covered: invoice amount (`0x5f5e100` = 1 CKB), `Fibt` currency, report ID in the invoice description, fresh preimage/hash matching, unlock only when payer `Success` and invoice `Paid`, pending/failed/expired/cancelled/inconsistent statuses, cancel-before-replace retries, offline degradation, concurrent/sequential idempotency, free reopen after restart, and BOQ unlock. What is **not** covered by the automated suite: live Fiber node compatibility, real payment settlement, and browser UI automation — those were exercised separately by the live local hard-test (see [Live local unlock proof](#live-local-unlock-proof) and [Hard-test summary](#hard-test-summary)) and are not part of `npm test`.

## Project layout

```
server.js                 zero-dependency HTTP server, static hosting, JSON API
lib/calc.js               shared calculations (also served to the browser as /calc.js)
lib/fiber.js              Fiber JSON-RPC client and response parsing
lib/payments.js           payment state machine, idempotency, locks, serialization
lib/store.js              single-file JSON persistence (DATA_DIR/state.json)
public/index.html         single page app shell
public/app.js             UI logic (forms, previews, payment polling, reports, history)
public/dom.js             small DOM/SVG helper (no innerHTML)
public/reports.js         printable report, receipt, CSV builders
public/styles.css         mobile-first styles + print stylesheet
test/                     node:test suites
test-support/fiber-mock.js  in-memory Fiber JSON-RPC test double (tests only)
```

## Data and privacy

- Server state lives in `DATA_DIR/state.json`: reports, inputs/results, payment attempts (payment hash, invoice address, statuses, timestamps, fee) and receipts. Payment preimages are never written to disk and are never returned by the API.
- Browser state lives in `localStorage`: saved unit rates (`sitecalc.rates.v1`), drafts (`sitecalc.slabDraft.v1`, `sitecalc.boqDraft.v1`, `sitecalc.accessoriesDraft.v1`), per-report accessory ticks (`sitecalc.accessoriesByReport.v1`), history (`sitecalc.history.v1`), and active report pointers/tab (`sitecalc.active.v1`, `sitecalc.activeTab.v1`).
- There are no accounts, cookies, analytics or third-party requests.

## Validation and status

- Early validation: **5 QS/engineers stated willingness to pay** — stated willingness-to-pay only, not a paid commitment or usage evidence.
- **No users and no revenue yet.** The hosted demo is a free preview; the only completed payments are the two local test unlocks recorded above.

## Honest limits

- **Not a structural design.** Outputs are quantity and cost estimates only. Slab thickness, concrete grade, reinforcement, ground conditions, curing and supervision must be specified or approved by a qualified engineer. The printed report says so.
- **Not live pricing.** Unit rates and the currency are user-entered planning assumptions; the report prints a price-validity disclaimer with the report date. Verify local prices before buying.
- **Fixed modelling assumptions.** Dry factor 1.54, sand density 1.6 t/m³, granite density 1.5 t/m³, nominal volume-based mix ratios and whole-bag rounding are simplifications. Wastage is applied to all materials together before the dry factor. Water is informational and not costed.
- **Accessories are a checklist only.** Binding wire, BRC mesh, DPM/polythene and nails have no formula, quantity or cost, and are excluded from totals.
- **No automated refunds or dispute resolution.** Cross-node inconsistencies are surfaced as `inconsistent`, held locked, and left for the operator to resolve using the Fiber nodes; the app never auto-replaces such an invoice.
- **The paywall gates server-issued reports, not arithmetic.** The estimator formulas and `/calc.js` are intentionally public so the preview works in the browser; anyone can recompute quantities themselves. What is paid for is the stored, hashed, itemised report, receipt and printable/CSV output. There is no login or DRM.
- **Single-process storage.** `state.json` is a local JSON file with an in-process per-report lock; it is not suitable for multiple app instances sharing one data directory, and there are no backups or retention controls beyond the files you keep.
- **Local history is per-browser.** Clearing `localStorage` loses the history list, though unlocked reports remain on the server and can be reopened by report ID via the API/UI history only while that history entry exists.
- **Fiber RPC compatibility is not guaranteed across versions.** The client parses common Fiber JSON-RPC response shapes (including `invoice_address`, `invoice.data.payment_hash`, and enum-style statuses) and ignores “not found” lookup errors. It has been exercised end to end against local Fiber `0.10.1` nodes for `node_info`, `new_invoice`, `send_payment`, `get_payment` and `get_invoice` (see [Live local unlock proof](#live-local-unlock-proof)); `cancel_invoice` and the terminal/inconsistent retry paths have only been exercised against the mock. Confirm against your node versions before using real funds.
- **Tests do not move real CKB.** `npm test` uses mocked Fiber RPC, and the mock's `fee` value is fixed test data. The two payments recorded in [Live local unlock proof](#live-local-unlock-proof) are the only live payments, made on local Fiber nodes; mainnet behavior is unverified.
