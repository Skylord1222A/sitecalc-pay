# SiteCalc Pay

SiteCalc Pay is a zero-dependency Node.js server with one mobile-first page. It has two construction-planning calculators:

1. **Concrete slab estimator** — wet/dry volumes, cement bags to order, sand and granite in m³ and truck trips, water, and a cost estimate.
2. **Quick BOQ sheet** — editable line items, templates, contingency and totals.

The preview is free and shows one headline only: wet volume or estimated total. The itemised schedule, order quantities, costs, printable/PDF report and CSV export stay locked. They unlock only after a **1 CKB** Fiber payment is verified by both the merchant and payer nodes. Unlocked reports can be reopened for free from the receipt history.

## Hosted demo

Hosted copy: **https://sitecalc-pay.onrender.com**

- Both calculators and the free headline preview work there.
- Fiber payment is offline there. The hosted instance has no Fiber nodes attached. `/api/health` reports offline and unlock is unavailable.
- The paid flow only works locally with your own merchant and payer Fiber nodes.

## Who it is for and the problem

- Builders, site supervisors and small contractors need a fast slab pour or short BOQ estimate.
- Quantity surveyors and estimators want clear assumptions they can check, not a black box.
- Developers can see a working pay-per-report flow over [Fiber](https://github.com/nervosnetwork/fiber) JSON-RPC micropayments.

Spreadsheets are easy to get wrong and full design software is heavy. SiteCalc Pay shows a free headline. The buyer pays 1 CKB only for the stored, hashed, itemised report, receipt, PDF and CSV. It is a planning calculator, not a structural design service and not an accounting or contract system.

## Run

Requires Node.js **20 or newer**. There are no npm dependencies.

```bash
node server.js     # or: npm start
# open http://127.0.0.1:3000
```

Settings come from environment variables. No `.env` file is loaded.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1`; `0.0.0.0` when `PORT` is set | Bind address. An explicit `HOST` wins |
| `MERCHANT_RPC_URL` | `http://127.0.0.1:8227` | Merchant Fiber node JSON-RPC |
| `PAYER_RPC_URL` | `http://127.0.0.1:8237` | Payer Fiber node JSON-RPC |
| `FIBER_CURRENCY` | `Fibt` | `Fibt`, `Fibb` or `Fibd` |
| `INVOICE_EXPIRY_SECONDS` | `600` | Invoice expiry |
| `RPC_TIMEOUT_MS` | `3000` | Per-request RPC timeout |
| `PAYMENT_POLL_INTERVAL_MS` | `500` | Delay between status polls |
| `UNLOCK_WAIT_MS` | `3500` | How long `unlock` polls before returning `202 pending` |
| `DATA_DIR` | `./data` | Directory for `state.json` |

Keep both Fiber RPC ports local or private. SiteCalc Pay never needs wallet keys or passwords. It only calls the JSON-RPC methods below.

## Fiber payment flow

- **Merchant node** (default `127.0.0.1:8227`): `node_info`, `new_invoice`, `get_invoice`, `cancel_invoice`
- **Payer node** (default `127.0.0.1:8237`): `node_info`, `send_payment`, `get_payment`

1. `POST /api/reports` validates inputs, computes the full report, stores it locked and returns only the report ID, hash and preview.
2. `POST /api/reports/:id/unlock` checks `node_info` on both nodes. If either is down it returns `503` and creates no invoice.
3. It makes a fresh 32-byte preimage and `payment_hash = sha256(preimage)`. The preimage is never stored or returned.
4. The merchant creates an invoice with `new_invoice`: 1 CKB = `100000000` shannons (`0x5f5e100`), currency `Fibt`, expiry from config, description `SiteCalc Pay report <REPORT_ID>`. The invoice address and payment hash are checked against `sha256(preimage)`.
5. The payer calls `send_payment` with that invoice address. The server polls `get_payment` and `get_invoice` until `UNLOCK_WAIT_MS`.
6. **The report unlocks only when the payer payment status is `Success` and the merchant invoice status is `Paid`.** Any other combination stays locked.

Statuses: invoice `Open`, `Cancelled`, `Expired`, `Received`, `Paid`; payment `Created`, `Inflight`, `Success`, `Failed`, plus local `SendError` when `send_payment` is rejected.

### Retries and idempotency (summary)

- A per-report lock and stored receipt stop double unlock or double charge. Repeated `unlock`, `/status`, `/full` and reopen return the stored receipt with no RPC and no charge.
- Pending keeps polling the same invoice. Failed, expired or cancelled attempts re-check the old invoice first. An open old invoice is cancelled before a replacement is issued. Inconsistent cross-node states stay locked for review and are never auto-replaced.
- If nodes are offline, unlocked reports stay readable. A locked report returns `503` and keeps its attempt unchanged.

### No fake payments, no mock mode

The UI has no mock or demo payment mode. It always calls the real server and configured Fiber endpoints. If nodes are down, the UI shows offline and unlock is unavailable. Only the automated tests mock Fiber, with an in-process test double named `test-support/fiber-mock.js`.

## Live local unlock proof

On 2026-12-17 the paid flow ran locally against two live Fiber nodes (RPC `127.0.0.1:8227` and `127.0.0.1:8237`, version `0.10.1`, currency `Fibt`). Exactly two payments were made: 2 CKB total, fee 0. Each report unlocked only after payer `Success` and merchant `Paid`.

| Tool | Report ID | Report SHA-256 | Payment hash | Paid at (UTC) |
| --- | --- | --- | --- | --- |
| Slab | `SC-20261217-53B10EEB` | `20dde94a3b92913eeb2f76f6c1ba4db68884bdc73381ad544f49dcf3ab81438b` | `0xcc39658dad8841f6f660237396195821028423ace8c44ad8f8ab4572a1ef7f2b` | 2026-12-17T05:01:31.658Z |
| BOQ | `SC-20261217-BAC7E917` | `0cb33eb12ced05b327dd9a5bb6d5e2eaea77e572e8f94cb4dd4640c9a7e22545` | `0x5f8890d56e1d7992c11977341eea1986bbd42ae283ca59f4ef66efe7e213eb2c` | 2026-12-17T05:01:49.605Z |

- Payer `get_payment` reported `Success`, fee `0x0`. Merchant `get_invoice` reported `Paid`, amount `0x5f5e100`, description `SiteCalc Pay report <ID>`.
- Balances moved 200,000,000 shannons each: payer down, merchant up. Channel state `ChannelReady`.
- Both reports returned `402` while unpaid, then the report and receipt. Slab total was ₦386,004. BOQ total was ₦159,500.
- These are local `Fibt` nodes, not mainnet funds. Preimages are never printed, returned or stored.

## Hard-test summary

The local server (`http://127.0.0.1:3000`) passed all checks with both live nodes:

- Health: `/api/health` returned `200`, `ok: true`, both nodes reachable. `/api/config` returned `200`.
- Invalid inputs: 13 invalid payloads returned `400 INVALID_INPUT`. Bad JSON returned `400`. Wrong content type returned `415`. Unknown or malformed report IDs returned `404`. No balance moved.
- Unpaid reports stayed locked: `/full` and `/status` returned `402`.
- Slab and BOQ unlocks returned `200` in about 560 ms and 549 ms.
- Repeat unlock and reopen returned identical data with no new RPC and no charge. Browser reopen made zero unlock requests.
- Restart: the app restarted while Fiber stayed up. `/full` payloads were byte-identical. Reopen stayed free. 10/10 checks passed.
- PDF: slab was 2 pages, BOQ was 1 page. Decoded text had all items, costs, assumptions, disclaimers, hashes and the footer at the end.
- CSV: slab 3,550 bytes, BOQ 1,530 bytes. Both used UTF-8 BOM and CRLF.
- Mobile 390×844: no horizontal overflow on top, slab report and BOQ report views.
- Browser UI: 19/19 headless Chrome checks passed with no console errors.
- Payments: exactly 2 live payments, 2 CKB total, fee 0.
- One real bug was fixed: the print footer used `position: fixed` and Chrome painted it over page-2 content. It now stays in normal flow (commit `9227366`), covered by a CSS regression test.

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

Raw (unrounded) volumes drive later steps. Displayed volumes round to 2 decimals, cement kg and water litres to 1 decimal, money to 2 decimals. Truck trips round up per material.

**Worked example** — 6 m × 4 m × 0.15 m, mix `1:2:4`, 5% wastage, 50 kg bags, 1440 kg/m³, w/c 0.5, 20 t truck:

| Quantity | Net | Gross (with wastage) |
| --- | --- | --- |
| Wet volume | 3.60 m³ | 3.78 m³ |
| Dry volume (× 1.54) | 5.54 m³ | 5.82 m³ |
| Cement | 1140.5 kg | **1197.5 kg** → 23.95 bags → **order 24 bags** (1200 kg) |
| Sand | 1.58 m³ | **1.66 m³** → 2.66 t → 1 trip (20 t truck) |
| Granite | 3.17 m³ | **3.33 m³** → 4.99 t → 1 trip (20 t truck) |
| Water | — | 598.8 L (from gross cement, informational) |

Sample rates: ₦9,500 per bag, ₦25,000 per m³ of sand, ₦35,000 per m³ of granite. Cement ₦228,000 + sand ₦41,580 + granite ₦116,424 = **₦386,004**.

### Quick BOQ sheet

Inputs: 1–100 rows of `item`, `unit`, `quantity`, `unitPrice`; contingency %; currency.

```
line amount       = round2(qty × unitPrice)     # each line rounded before summing
subtotal          = round2(sum of line amounts)
contingencyAmount = round2(subtotal × contingency% / 100)
total             = round2(subtotal + contingencyAmount)
```

Five editable templates are included: concrete slab materials, block wall, simple room finishing, roofing, site preliminaries. Sample rates are examples only.

Reference check: 100 pcs @ ₦500 = ₦50,000. 10 bags @ ₦9,500 = ₦95,000. Subtotal ₦145,000. 10% contingency ₦14,500. Total **₦159,500**.

### Rates, accessories and currencies

- Unit rates are editable and saved in `localStorage` as local defaults.
- The slab accessories checklist (binding wire, BRC mesh, DPM/polythene, nails) is a site reminder only. It has no quantities or costs and is excluded from totals.
- Display currencies: NGN, USD, EUR, GBP, GHS, KES, ZAR, XOF.

## Report, receipt and local history

Unlocked reports include net and gross quantities, a materials/cost schedule, haulage trips, water volume, assumptions, a price-validity disclaimer and a not-structural-design disclaimer. The report ID and SHA-256 hash appear on screen, in CSV and in the print/PDF footer. A print stylesheet produces a clean PDF, with a CSV export beside it. The receipt shows report ID, the SHA-256 hash of sorted-key canonical JSON `{version, tool, inputs, results}`, payment hash, amount (1 CKB), currency and paid time. Local history keeps the last 50 reports in the browser. **Open report — free** fetches the unlocked report from the server without a new invoice or charge.

## HTTP API

All API traffic is JSON. Errors use `{ "error": "…", "code": "…" }`.

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/config` | Payment amount/currency, expiry, report version |
| `GET` | `/api/health` | `200` if both nodes answer `node_info`, else `503` |
| `POST` | `/api/preview` | Free headline preview (`{tool, inputs}`) |
| `POST` | `/api/reports` | `201` locked summary: ID, preview, hash, payment info |
| `GET` | `/api/reports/:id` | Locked summary or unlocked report + receipt |
| `GET` | `/api/reports/:id/full` | `200` unlocked report + receipt, or `402` locked |
| `POST` | `/api/reports/:id/unlock` | JSON body (`{}`). `200` unlocked, `202` pending, `402` terminal, `503` offline |
| `GET` | `/api/reports/:id/status` | Poll: `200` unlocked, `202` pending, `402` unpaid, `404` unknown |

JSON endpoints require `Content-Type: application/json` (`415` otherwise). Bodies are capped at 100,000 bytes (`413`). Invalid JSON is `400`. Invalid calculator inputs are `400 INVALID_INPUT`. Wrong methods are `405` with `Allow`. Malformed or unknown report IDs are `404`.

Static files are served with a strict Content-Security-Policy (`default-src 'self'`, no inline scripts or styles) plus `nosniff` and frame-deny headers.

## Tests

```bash
npm test           # node --test
```

**35 tests, 35 pass, 0 fail, exit code 0.** The suite has no dependencies.

- `test/calc.test.js` — pure calculation, validation, canonical JSON/hash, preview and disclaimers.
- `test/payment-flow.mock-rpc.test.js` — payment state machine against the mock Fiber RPC test double.
- `test/http-edge.mock-rpc.test.js` — health/offline, headers/CSP, request validation and error codes against the same mock.

**Mocked-RPC disclosure:** tests that touch Fiber mock it with the in-memory double in `test-support/fiber-mock.js`. No real Fiber node, wallet key or CKB is involved in `npm test`. The live unlocks and browser UI checks above were a separate local hard-test and are not part of `npm test`.

## Data and privacy

Server state lives in `DATA_DIR/state.json`: reports, payment attempts and receipts. Payment preimages are never written to disk or returned by the API. Browser state lives in `localStorage`: rates, drafts, accessory ticks, history and active report. There are no accounts, cookies, analytics or third-party requests.

## Validation and status

- Early validation: **5 QS/engineers stated willingness to pay**. This is stated willingness-to-pay only, not a paid commitment. **No users and no revenue yet.** The hosted demo is a free preview. The only completed payments are the two local test unlocks above.

## Limits

- **Not a structural design.** Outputs are quantity and cost estimates only. A qualified engineer must approve slab thickness, grade, reinforcement, ground, curing and supervision.
- **Not live pricing.** Rates and currency are user-entered assumptions. The report prints a price-validity disclaimer with the report date.
- **Fixed assumptions.** Dry factor 1.54, sand 1.6 t/m³, granite 1.5 t/m³, volume-based mix ratios, wastage before dry factor, whole-bag rounding. Water is informational only.
- **Accessories are a checklist only.** No formula, quantity or cost. Excluded from totals.
- **No automated refunds or dispute resolution.** Inconsistent cross-node states are held locked for the operator. The app never auto-replaces a paid invoice.
- **The paywall gates the stored report, not the arithmetic.** `/calc.js` is public and there is no login or DRM.
- **Single-process storage.** One JSON file with an in-process lock. Not for multiple instances. No built-in backups or retention.
- **Local history is per-browser.** Clearing `localStorage` loses the history list. Unlocked reports stay on the server.
- **Fiber compatibility is not guaranteed across versions.** Tested end to end on local Fiber `0.10.1` for `node_info`, `new_invoice`, `send_payment`, `get_payment` and `get_invoice`. `cancel_invoice` and terminal/inconsistent retry paths are mock-tested only. Mainnet is unverified.
- **Tests do not move real CKB.** `npm test` uses mocked RPC. The two local unlocks are the only live payments.

## Roadmap

Not built yet. Possible next steps in rough order:

- Test against more Fiber node versions and a mainnet setup.
- Operator tools for refunds, disputes and held-for-review states.
- Shared database storage so more than one app instance can run safely.
- More calculators (block wall, roofing, finishing) on the same report and receipt flow.
- Saved projects and optional accounts for repeat buyers.
- Server-side PDF generation instead of relying on the browser print dialog.
