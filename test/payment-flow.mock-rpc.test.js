// Payment-flow integration tests for SiteCalc Pay.
//
// IMPORTANT: every Fiber JSON-RPC call in this file goes to the in-memory test
// double in test-support/fiber-mock.js. The merchant and payer "nodes" are MOCKED
// HTTP JSON-RPC servers. No real Fiber nodes are contacted, no keys are used and
// no real CKB moves. The server-side Http/PaymentService code under test is real.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  BOQ_RAW,
  SLAB_RAW,
  MOCK_INVOICE_PREFIX,
  assertNoPreimages,
  callsOf,
  countCalls,
  createHarness,
  createReport,
  getFullReport,
  getStatus,
  preimagesFrom,
  request,
  sha256OfPreimage,
  unlockReport,
} from "../test-support/fiber-mock.js";

const REPORT_ID_PATTERN = /^SC-\d{8}-[A-F0-9]{8}$/;
const HASH_PATTERN = /^0x[0-9a-f]{64}$/;

function readStateText(dataDir) {
  return fs.readFileSync(path.join(dataDir, "state.json"), "utf8");
}

test("free preview is headline-only; created reports stay locked and leak no schedule", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;

  const slabPreview = await request(base, "/api/preview", { method: "POST", body: { tool: "slab", inputs: SLAB_RAW } });
  assert.equal(slabPreview.status, 200);
  assert.equal(slabPreview.body.ok, true);
  assert.equal(slabPreview.body.tool, "slab");
  assert.deepEqual(
    Object.keys(slabPreview.body.preview).sort(),
    ["currency", "headline", "mixLabel", "wastagePct", "wetVolumeM3", "wetVolumeText"],
  );
  assert.equal(slabPreview.body.preview.wetVolumeM3, 3.6);
  assert.equal(slabPreview.body.preview.wetVolumeText, "3.60");
  for (const forbidden of ["materials", "costs", "grossKg", "orderBags", "1197.5", "386004", "trips", "dryGrossM3"]) {
    assert.ok(!slabPreview.text.includes(forbidden), `slab preview leaked ${forbidden}`);
  }

  const boqPreview = await request(base, "/api/preview", { method: "POST", body: { tool: "boq", inputs: BOQ_RAW } });
  assert.equal(boqPreview.status, 200);
  assert.deepEqual(
    Object.keys(boqPreview.body.preview).sort(),
    ["contingencyPct", "currency", "headline", "headlineTotal", "itemCount"],
  );
  assert.equal(boqPreview.body.preview.headlineTotal, 159500);
  for (const forbidden of ["9-inch blocks", "Cement, 50 kg bags", "145000", "14500", "rows", "unitPrice", "qty"]) {
    assert.ok(!boqPreview.text.includes(forbidden), `BOQ preview leaked ${forbidden}`);
  }

  const created = await request(base, "/api/reports", { method: "POST", body: { tool: "slab", inputs: SLAB_RAW } });
  assert.equal(created.status, 201);
  const reportId = created.body.reportId;
  assert.match(reportId, REPORT_ID_PATTERN);
  assert.deepEqual(Object.keys(created.body).sort(), ["createdAt", "hash", "locked", "payment", "preview", "reportId", "tool"]);
  assert.equal(created.body.locked, true);
  assert.equal(created.body.tool, "slab");
  assert.match(created.body.hash, /^[0-9a-f]{64}$/);
  assert.equal(created.body.payment.status, "unpaid");
  assert.equal(created.body.payment.paymentStatus, null);
  assert.equal(created.body.payment.invoiceStatus, null);
  assert.equal(created.body.payment.paymentHash, null);
  assert.equal(created.body.payment.amountCkb, 1);
  assert.equal(created.body.payment.amountShannons, "100000000");
  assert.equal(created.body.payment.currency, "Fibt");
  assert.equal(created.body.payment.retryable, true);
  assert.equal(created.body.payment.message, "Payment required to unlock this report.");
  for (const forbidden of [
    "materials", "grossKg", "orderBags", "trips", "costs", "assumptions", "disclaimers",
    "receipt", "attempts", "preimage", "386004", "1197.5", "dryGrossM3",
  ]) {
    assert.ok(!created.text.includes(forbidden), `locked report leaked ${forbidden}`);
  }

  const described = await request(base, `/api/reports/${reportId}`);
  assert.equal(described.status, 200);
  assert.equal(described.body.locked, true);
  assert.equal(described.body.payment.status, "unpaid");
  assert.ok(!described.text.includes("1197.5"));

  const statusBeforePayment = await getStatus(base, reportId);
  assert.equal(statusBeforePayment.status, 402);
  assert.equal(statusBeforePayment.body.locked, true);
  assert.equal(statusBeforePayment.body.payment.status, "unpaid");

  const fullBefore = await getFullReport(base, reportId);
  assert.equal(fullBefore.status, 402);
  assert.equal(fullBefore.body.locked, true);
  assert.equal(fullBefore.body.error, "Report is locked until payment is verified by both Fiber nodes.");
  for (const forbidden of ["materials", "costs", "receipt", "assumptions", "1197.5"]) {
    assert.ok(!fullBefore.text.includes(forbidden), `locked /full leaked ${forbidden}`);
  }

  assert.equal(countCalls(merchant, "new_invoice"), 0);
  assert.equal(countCalls(payer, "send_payment"), 0);

  const invalidLength = await request(base, "/api/reports", {
    method: "POST",
    body: { tool: "slab", inputs: { ...SLAB_RAW, lengthM: 0 } },
  });
  assert.equal(invalidLength.status, 400);
  assert.equal(invalidLength.body.code, "INVALID_INPUT");
  assert.match(invalidLength.body.error, /Length/);

  const invalidTool = await request(base, "/api/reports", { method: "POST", body: { tool: "fence", inputs: SLAB_RAW } });
  assert.equal(invalidTool.status, 400);
  assert.equal(invalidTool.body.code, "INVALID_INPUT");

  const invalidBoq = await request(base, "/api/reports", {
    method: "POST",
    body: { tool: "boq", inputs: { ...BOQ_RAW, rows: [] } },
  });
  assert.equal(invalidBoq.status, 400);
  assert.equal(invalidBoq.body.code, "INVALID_INPUT");
});

test("unlock creates one fresh 1 CKB Fibt invoice naming the report and waits for both confirmations", async (t) => {
  const { app, merchant, payer, dataDir } = await createHarness(t);
  const base = app.baseUrl;
  const responseTexts = [];

  const report = await createReport(base);
  const reportId = report.reportId;

  const pending = await unlockReport(base, reportId);
  responseTexts.push(pending.text);
  assert.equal(pending.status, 202);
  assert.equal(pending.body.locked, true);
  assert.equal(pending.body.reportId, reportId);
  assert.equal(pending.body.preview.wetVolumeText, "3.60");

  const newInvoiceCalls = callsOf(merchant, "new_invoice");
  assert.equal(newInvoiceCalls.length, 1);
  const invoiceParams = newInvoiceCalls[0].params[0];
  assert.equal(invoiceParams.amount, "0x5f5e100");
  assert.equal(BigInt(invoiceParams.amount), 100000000n);
  assert.equal(invoiceParams.currency, "Fibt");
  assert.equal(invoiceParams.description, `SiteCalc Pay report ${reportId}`);
  assert.equal(invoiceParams.expiry, "0x258");
  assert.equal(invoiceParams.hash_algorithm, "sha256");
  assert.match(invoiceParams.payment_preimage, HASH_PATTERN);

  const preimage = invoiceParams.payment_preimage;
  const paymentHash = sha256OfPreimage(preimage);
  assert.match(paymentHash, HASH_PATTERN);
  const invoice = merchant.invoices.get(paymentHash);
  assert.ok(invoice, "mock merchant must hold the invoice keyed by sha256(preimage)");
  assert.equal(invoice.status, "Open");
  assert.equal(invoice.address, `${MOCK_INVOICE_PREFIX}${paymentHash}`);

  const sendCalls = callsOf(payer, "send_payment");
  assert.equal(sendCalls.length, 1);
  assert.equal(sendCalls[0].params[0].invoice, invoice.address);

  assert.equal(pending.body.payment.status, "pending");
  assert.equal(pending.body.payment.paymentStatus, "Inflight");
  assert.equal(pending.body.payment.invoiceStatus, "Open");
  assert.equal(pending.body.payment.paymentHash, paymentHash);
  assert.equal(pending.body.payment.invoiceAddress, invoice.address);
  assert.equal(pending.body.payment.retryable, false);
  assert.equal(pending.body.payment.message, "Waiting for payer payment Success and merchant invoice Paid.");
  const storedAttempt = app.store.get(reportId).attempts[0];
  assert.equal(pending.body.payment.expiresAt, storedAttempt.expiresAt);
  assert.equal(
    new Date(storedAttempt.expiresAt).getTime() - new Date(storedAttempt.createdAt).getTime(),
    600_000,
  );

  for (const forbidden of ["materials", "grossKg", "orderBags", "386004", "assumptions", "receipt"]) {
    assert.ok(!pending.text.includes(forbidden), `pending unlock leaked ${forbidden}`);
  }
  assert.ok(!pending.text.includes(preimage));
  assert.equal((await getFullReport(base, reportId)).status, 402);

  // Payer Success alone is not enough.
  payer.payments.get(paymentHash).status = "Success";
  const payerOnly = await getStatus(base, reportId);
  responseTexts.push(payerOnly.text);
  assert.equal(payerOnly.status, 202);
  assert.equal(payerOnly.body.locked, true);
  assert.equal(payerOnly.body.payment.status, "pending");
  assert.equal(payerOnly.body.payment.paymentStatus, "Success");
  assert.equal(payerOnly.body.payment.invoiceStatus, "Open");
  assert.equal(payerOnly.body.payment.message, "Payer reports Success; waiting for merchant invoice to become Paid.");
  assert.equal((await getFullReport(base, reportId)).status, 402);

  // Merchant Paid alone is not enough either.
  payer.payments.get(paymentHash).status = "Inflight";
  merchant.invoices.get(paymentHash).status = "Paid";
  const merchantOnly = await getStatus(base, reportId);
  responseTexts.push(merchantOnly.text);
  assert.equal(merchantOnly.status, 202);
  assert.equal(merchantOnly.body.locked, true);
  assert.equal(merchantOnly.body.payment.status, "pending");
  assert.equal(merchantOnly.body.payment.paymentStatus, "Inflight");
  assert.equal(merchantOnly.body.payment.invoiceStatus, "Paid");
  assert.equal(
    merchantOnly.body.payment.message,
    "Merchant invoice is Paid; waiting for payer payment status to become Success.",
  );
  assert.equal((await getFullReport(base, reportId)).status, 402);

  // Both confirmations -> unlocked.
  payer.payments.get(paymentHash).status = "Success";
  const unlocked = await getStatus(base, reportId);
  responseTexts.push(unlocked.text);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.locked, false);
  assert.equal(unlocked.body.report.reportId, reportId);
  assert.equal(unlocked.body.report.tool, "slab");
  assert.equal(unlocked.body.report.hash, report.hash);
  assert.equal(unlocked.body.report.inputs.lengthM, 6);
  assert.equal(unlocked.body.report.results.volumes.wetNetM3, 3.6);
  assert.equal(unlocked.body.report.results.volumes.wetGrossM3, 3.78);
  assert.equal(unlocked.body.report.results.volumes.dryNetM3, 5.54);
  assert.equal(unlocked.body.report.results.volumes.dryGrossM3, 5.82);
  assert.equal(unlocked.body.report.results.materials.cement.grossKg, 1197.5);
  assert.equal(unlocked.body.report.results.materials.cement.orderBags, 24);
  assert.equal(unlocked.body.report.results.materials.sand.grossM3, 1.66);
  assert.equal(unlocked.body.report.results.materials.granite.grossM3, 3.33);
  assert.equal(unlocked.body.report.results.costs.total, 386004);
  assert.ok(Array.isArray(unlocked.body.report.assumptions) && unlocked.body.report.assumptions.length > 0);
  const disclaimers = unlocked.body.report.disclaimers;
  assert.deepEqual(Object.keys(disclaimers).sort(), ["accessories", "priceValidity", "quantity"]);
  assert.match(disclaimers.quantity, /not a structural design/i);
  assert.match(disclaimers.priceValidity, /not live quotations/i);
  assert.ok(disclaimers.priceValidity.includes(report.createdAt.slice(0, 10)));

  const receipt = unlocked.body.report.receipt;
  assert.equal(receipt.reportId, reportId);
  assert.equal(receipt.reportHash, report.hash);
  assert.equal(receipt.paymentHash, paymentHash);
  assert.equal(receipt.amountCkb, 1);
  assert.equal(receipt.amountShannons, "100000000");
  assert.equal(receipt.currency, "Fibt");
  assert.equal(receipt.tool, "slab");
  assert.equal(receipt.reportDate, report.createdAt);
  assert.equal(receipt.paymentStatus, "Success");
  assert.equal(receipt.invoiceStatus, "Paid");
  assert.ok(!Number.isNaN(Date.parse(receipt.paidAt)));

  assert.equal(unlocked.body.payment.status, "paid");
  assert.equal(unlocked.body.payment.paymentStatus, "Success");
  assert.equal(unlocked.body.payment.invoiceStatus, "Paid");
  assert.equal(unlocked.body.payment.paymentHash, paymentHash);
  assert.equal(unlocked.body.payment.paidAt, receipt.paidAt);
  assert.equal(unlocked.body.payment.amountCkb, 1);
  assert.equal(unlocked.body.payment.amountShannons, "100000000");
  assert.equal(unlocked.body.payment.currency, "Fibt");
  assert.equal(unlocked.body.payment.feeShannons, "1000");

  // Polling never minted another invoice or payment.
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);

  const full = await getFullReport(base, reportId);
  responseTexts.push(full.text);
  assert.equal(full.status, 200);
  assert.equal(full.body.locked, false);
  assert.equal(full.body.report.receipt.paymentHash, paymentHash);
  assert.equal(full.body.report.receipt.paidAt, receipt.paidAt);

  const described = await request(base, `/api/reports/${reportId}`);
  assert.equal(described.status, 200);
  assert.equal(described.body.locked, false);
  assert.equal(described.body.report.receipt.paymentHash, paymentHash);

  for (const text of responseTexts) assertNoPreimages(text, [preimage], "API response");
  const stateText = readStateText(dataDir);
  assertNoPreimages(stateText, [preimage], "state.json");
  assert.ok(!/payment_?preimage/i.test(stateText), "state.json must not persist preimage fields");
  const stored = app.store.get(reportId);
  assert.equal(stored.status, "unlocked");
  assert.equal(stored.attempts.length, 1);
  assert.equal(stored.attempts[0].status, "paid");
  assert.equal(stored.attempts[0].paymentHash, paymentHash);
});

test("unlock polls in-request until confirmed or the wait window closes", async (t) => {
  const { app, merchant, payer } = await createHarness(t, { unlockWaitMs: 1500, pollIntervalMs: 15 });
  const base = app.baseUrl;

  // Case A: payer confirms at once, merchant invoice flips to Paid on the third poll.
  payer.defaultPaymentStatus = "Success";
  merchant.defaultInvoiceStatus = "Open";
  let invoicePolls = 0;
  merchant.onGetInvoice = (invoice) => {
    invoicePolls += 1;
    if (invoicePolls >= 3) invoice.status = "Paid";
  };

  const reportA = await createReport(base);
  const unlocked = await unlockReport(base, reportA.reportId);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.locked, false);
  assert.ok(invoicePolls >= 3, `expected at least 3 invoice polls, saw ${invoicePolls}`);
  assert.ok(countCalls(payer, "get_payment") >= 3);
  assert.equal(unlocked.body.payment.paymentStatus, "Success");
  assert.equal(unlocked.body.payment.invoiceStatus, "Paid");
  const preimageA = preimagesFrom(merchant)[0];
  assert.equal(unlocked.body.payment.paymentHash, sha256OfPreimage(preimageA));
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);

  // Case B: nothing confirms within the window -> 202 pending, then a later status poll unlocks.
  merchant.onGetInvoice = null;
  merchant.defaultInvoiceStatus = "Open";
  payer.defaultPaymentStatus = "Inflight";
  const beforePolls = countCalls(merchant, "get_invoice");
  const reportB = await createReport(base);
  const pending = await unlockReport(base, reportB.reportId);
  assert.equal(pending.status, 202);
  assert.equal(pending.body.locked, true);
  assert.equal(pending.body.payment.status, "pending");
  assert.ok(countCalls(merchant, "get_invoice") - beforePolls >= 2, "expected repeated polling inside the wait window");
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);

  const hashB = pending.body.payment.paymentHash;
  payer.payments.get(hashB).status = "Success";
  merchant.invoices.get(hashB).status = "Paid";
  const after = await getStatus(base, reportB.reportId);
  assert.equal(after.status, 200);
  assert.equal(after.body.locked, false);
  assert.equal(after.body.payment.paymentHash, hashB);
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);
});

test("rejected send_payment stays locked; retry cancels the open invoice and replaces it with a fresh preimage", async (t) => {
  const { app, merchant, payer, dataDir } = await createHarness(t);
  const base = app.baseUrl;
  const texts = [];

  const report = await createReport(base);
  const reportId = report.reportId;

  payer.errors.send_payment = { code: -32000, message: "mock rejection: insufficient balance" };
  const rejected = await unlockReport(base, reportId);
  texts.push(rejected.text);
  assert.equal(rejected.status, 402);
  assert.equal(rejected.body.locked, true);
  assert.equal(rejected.body.payment.status, "failed");
  assert.equal(rejected.body.payment.paymentStatus, "SendError");
  assert.equal(rejected.body.payment.invoiceStatus, "Open");
  assert.equal(rejected.body.payment.retryable, true);
  assert.match(rejected.body.payment.message, /rejected send_payment/);
  assert.match(rejected.body.payment.message, /mock rejection: insufficient balance/);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);

  const firstPreimage = preimagesFrom(merchant)[0];
  const firstHash = sha256OfPreimage(firstPreimage);
  assert.ok(!rejected.text.includes(firstPreimage));
  assert.equal(merchant.invoices.get(firstHash).status, "Open");

  delete payer.errors.send_payment;
  const pending = await unlockReport(base, reportId);
  texts.push(pending.text);
  assert.equal(pending.status, 202);
  assert.equal(pending.body.locked, true);
  assert.equal(pending.body.payment.status, "pending");

  const cancelCalls = callsOf(merchant, "cancel_invoice");
  assert.equal(cancelCalls.length, 1);
  assert.equal(cancelCalls[0].params[0].payment_hash, firstHash);
  assert.equal(merchant.invoices.get(firstHash).status, "Cancelled");

  const preimages = preimagesFrom(merchant);
  assert.equal(preimages.length, 2);
  assert.notEqual(preimages[0], preimages[1]);
  const secondHash = sha256OfPreimage(preimages[1]);
  assert.notEqual(secondHash, firstHash);
  assert.equal(pending.body.payment.paymentHash, secondHash);
  assert.equal(pending.body.payment.invoiceAddress, `${MOCK_INVOICE_PREFIX}${secondHash}`);
  assert.equal(merchant.invoices.get(secondHash).description, `SiteCalc Pay report ${reportId}`);
  assert.equal(countCalls(payer, "send_payment"), 2);
  assert.equal(JSON.parse(readStateText(dataDir)).reports[reportId].attempts.length, 2);

  payer.payments.get(secondHash).status = "Success";
  merchant.invoices.get(secondHash).status = "Paid";
  const unlocked = await getStatus(base, reportId);
  texts.push(unlocked.text);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.locked, false);
  assert.equal(unlocked.body.report.receipt.paymentHash, secondHash);
  assert.equal(unlocked.body.report.results.materials.cement.orderBags, 24);
  assert.equal(countCalls(merchant, "new_invoice"), 2);

  for (const text of texts) assertNoPreimages(text, preimages, "API response");
  assertNoPreimages(readStateText(dataDir), preimages, "state.json");
});

test("uncancellable or still-open old invoices block replacement; an expired one is replaced safely", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;

  const report = await createReport(base);
  const reportId = report.reportId;

  payer.errors.send_payment = { code: -32000, message: "rejected" };
  const rejected = await unlockReport(base, reportId);
  assert.equal(rejected.status, 402);
  delete payer.errors.send_payment;

  const firstPreimage = preimagesFrom(merchant)[0];
  const firstHash = sha256OfPreimage(firstPreimage);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);

  merchant.errors.cancel_invoice = { code: -32000, message: "cancel failed" };
  const cannotCancel = await unlockReport(base, reportId);
  assert.equal(cannotCancel.status, 402);
  assert.equal(cannotCancel.body.locked, true);
  assert.equal(cannotCancel.body.payment.status, "failed");
  assert.equal(cannotCancel.body.payment.retryable, true);
  assert.match(cannotCancel.body.payment.message, /still Open and could not be cancelled/);
  assert.match(cannotCancel.body.payment.message, /No new invoice was created/);
  assert.equal(cannotCancel.body.health.ok, true);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 1);
  assert.equal(merchant.invoices.get(firstHash).status, "Open");

  delete merchant.errors.cancel_invoice;
  merchant.behaviors.cancelReturnsOpen = true;
  const stillOpen = await unlockReport(base, reportId);
  assert.equal(stillOpen.status, 402);
  assert.equal(stillOpen.body.payment.status, "failed");
  assert.match(stillOpen.body.payment.message, /still Open and could not be cancelled/);
  assert.match(stillOpen.body.payment.message, /cancel_invoice returned status Open/);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 2);

  merchant.behaviors.cancelReturnsOpen = false;
  merchant.invoices.get(firstHash).status = "Expired";
  const replaced = await unlockReport(base, reportId);
  assert.equal(replaced.status, 202);
  assert.equal(replaced.body.locked, true);
  assert.equal(replaced.body.payment.status, "pending");
  assert.equal(countCalls(merchant, "cancel_invoice"), 2, "expired invoices must not be cancelled, only replaced");
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);

  const preimages = preimagesFrom(merchant);
  const secondHash = sha256OfPreimage(preimages[1]);
  assert.notEqual(preimages[0], preimages[1]);
  assert.notEqual(secondHash, firstHash);
  assert.equal(replaced.body.payment.paymentHash, secondHash);
  assert.equal(merchant.invoices.get(firstHash).status, "Expired");
  assert.equal(merchant.invoices.get(secondHash).status, "Open");

  payer.payments.get(secondHash).status = "Success";
  merchant.invoices.get(secondHash).status = "Paid";
  const unlocked = await getStatus(base, reportId);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.report.receipt.paymentHash, secondHash);
  for (const preview of [rejected, cannotCancel, stillOpen, replaced, unlocked]) {
    assertNoPreimages(preview.text, preimages, "API response");
  }
});

test("terminal failed, expired and cancelled statuses report exactly and retry replaces after a safe cancel or expiry", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;

  // 1) Payer payment Failed while invoice is Open -> failed; retry cancels and replaces.
  const r1 = await createReport(base);
  const p1 = await unlockReport(base, r1.reportId);
  assert.equal(p1.status, 202);
  const hash1a = p1.body.payment.paymentHash;
  payer.payments.get(hash1a).status = "Failed";
  payer.payments.get(hash1a).failedError = "route not found";
  const failed = await getStatus(base, r1.reportId);
  assert.equal(failed.status, 402);
  assert.equal(failed.body.locked, true);
  assert.equal(failed.body.payment.status, "failed");
  assert.equal(failed.body.payment.paymentStatus, "Failed");
  assert.equal(failed.body.payment.invoiceStatus, "Open");
  assert.equal(failed.body.payment.message, "route not found");
  assert.equal(failed.body.payment.retryable, true);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);

  const retryFailed = await unlockReport(base, r1.reportId);
  assert.equal(retryFailed.status, 202);
  assert.equal(retryFailed.body.payment.status, "pending");
  const hash1b = retryFailed.body.payment.paymentHash;
  assert.notEqual(hash1b, hash1a);
  assert.equal(countCalls(merchant, "cancel_invoice"), 1);
  assert.equal(callsOf(merchant, "cancel_invoice")[0].params[0].payment_hash, hash1a);
  assert.equal(merchant.invoices.get(hash1a).status, "Cancelled");
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);

  // 2) Merchant invoice Expired while payer did not succeed -> expired; retry replaces without cancel.
  const r2 = await createReport(base);
  const p2 = await unlockReport(base, r2.reportId);
  const hash2a = p2.body.payment.paymentHash;
  merchant.invoices.get(hash2a).status = "Expired";
  const expired = await getStatus(base, r2.reportId);
  assert.equal(expired.status, 402);
  assert.equal(expired.body.locked, true);
  assert.equal(expired.body.payment.status, "expired");
  assert.equal(expired.body.payment.paymentStatus, "Inflight");
  assert.equal(expired.body.payment.invoiceStatus, "Expired");
  assert.match(expired.body.payment.message, /expired before payment completed/);
  assert.equal(expired.body.payment.retryable, true);

  const retryExpired = await unlockReport(base, r2.reportId);
  assert.equal(retryExpired.status, 202);
  const hash2b = retryExpired.body.payment.paymentHash;
  assert.notEqual(hash2b, hash2a);
  assert.equal(countCalls(merchant, "cancel_invoice"), 1, "only report 1's retry should have cancelled");
  assert.equal(countCalls(merchant, "new_invoice"), 4);
  assert.equal(countCalls(payer, "send_payment"), 4);

  // 3) Merchant invoice Cancelled while payer did not succeed -> cancelled; retry replaces without cancel.
  const r3 = await createReport(base);
  const p3 = await unlockReport(base, r3.reportId);
  const hash3a = p3.body.payment.paymentHash;
  merchant.invoices.get(hash3a).status = "Cancelled";
  const cancelled = await getStatus(base, r3.reportId);
  assert.equal(cancelled.status, 402);
  assert.equal(cancelled.body.locked, true);
  assert.equal(cancelled.body.payment.status, "cancelled");
  assert.equal(cancelled.body.payment.paymentStatus, "Inflight");
  assert.equal(cancelled.body.payment.invoiceStatus, "Cancelled");
  assert.match(cancelled.body.payment.message, /cancelled before payment completed/);
  assert.equal(cancelled.body.payment.retryable, true);

  const retryCancelled = await unlockReport(base, r3.reportId);
  assert.equal(retryCancelled.status, 202);
  const hash3b = retryCancelled.body.payment.paymentHash;
  assert.notEqual(hash3b, hash3a);
  assert.equal(countCalls(merchant, "cancel_invoice"), 1);
  assert.equal(countCalls(merchant, "new_invoice"), 6);
  assert.equal(countCalls(payer, "send_payment"), 6);

  const allCancelHashes = callsOf(merchant, "cancel_invoice").map((call) => call.params[0].payment_hash);
  assert.deepEqual(allCancelHashes, [hash1a]);

  const preimages = preimagesFrom(merchant);
  assert.equal(new Set(preimages).size, 6, "every invoice attempt must use a fresh preimage");
  assert.equal(new Set(preimages.map(sha256OfPreimage)).size, 6);

  // A replaced invoice still unlocks once both nodes confirm.
  payer.payments.get(hash3b).status = "Success";
  merchant.invoices.get(hash3b).status = "Paid";
  const unlocked = await getStatus(base, r3.reportId);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.report.receipt.paymentHash, hash3b);
});

test("inconsistent cross-node states stay locked for review and never mint a new invoice", async (t) => {
  const { app, merchant, payer, dataDir } = await createHarness(t);
  const base = app.baseUrl;

  // Case A: payer Success while merchant invoice Expired or Cancelled.
  const r1 = await createReport(base);
  const id1 = r1.reportId;
  const p1 = await unlockReport(base, id1);
  const hash1 = p1.body.payment.paymentHash;
  payer.payments.get(hash1).status = "Success";
  merchant.invoices.get(hash1).status = "Expired";

  const inconsistentA = await getStatus(base, id1);
  assert.equal(inconsistentA.status, 402);
  assert.equal(inconsistentA.body.locked, true);
  assert.equal(inconsistentA.body.report, undefined);
  assert.equal(inconsistentA.body.payment.status, "inconsistent");
  assert.equal(inconsistentA.body.payment.paymentStatus, "Success");
  assert.equal(inconsistentA.body.payment.invoiceStatus, "Expired");
  assert.match(inconsistentA.body.payment.message, /Held locked for review/);
  assert.match(inconsistentA.body.payment.message, /no new invoice will be created/);
  assert.equal(inconsistentA.body.payment.retryable, true);
  assert.equal(inconsistentA.body.payment.paymentHash, hash1);

  const retryA = await unlockReport(base, id1);
  assert.equal(retryA.status, 402);
  assert.equal(retryA.body.locked, true);
  assert.equal(retryA.body.payment.status, "inconsistent");
  assert.equal(retryA.body.payment.paymentHash, hash1);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);

  merchant.invoices.get(hash1).status = "Cancelled";
  const inconsistentCancelled = await unlockReport(base, id1);
  assert.equal(inconsistentCancelled.status, 402);
  assert.equal(inconsistentCancelled.body.payment.status, "inconsistent");
  assert.equal(inconsistentCancelled.body.payment.invoiceStatus, "Cancelled");
  assert.match(inconsistentCancelled.body.payment.message, /Held locked for review/);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);
  assert.equal((await getFullReport(base, id1)).status, 402);

  const stored1 = app.store.get(id1);
  assert.equal(stored1.status, "locked");
  assert.equal(stored1.attempts.length, 1);
  assert.equal(stored1.attempts[0].status, "inconsistent");
  assert.equal(stored1.attempts[0].paymentHash, hash1);
  assert.equal(stored1.receipt, null);

  // Case B: payer Failed while merchant invoice already Paid.
  const r2 = await createReport(base);
  const id2 = r2.reportId;
  const p2 = await unlockReport(base, id2);
  const hash2 = p2.body.payment.paymentHash;
  payer.payments.get(hash2).status = "Failed";
  payer.payments.get(hash2).failedError = "insufficient funds";
  merchant.invoices.get(hash2).status = "Paid";

  const inconsistentB = await getStatus(base, id2);
  assert.equal(inconsistentB.status, 402);
  assert.equal(inconsistentB.body.locked, true);
  assert.equal(inconsistentB.body.payment.status, "inconsistent");
  assert.equal(inconsistentB.body.payment.paymentStatus, "Failed");
  assert.equal(inconsistentB.body.payment.invoiceStatus, "Paid");
  assert.match(inconsistentB.body.payment.message, /Held locked/);
  assert.match(inconsistentB.body.payment.message, /same invoice/);
  assert.equal(inconsistentB.body.payment.retryable, true);

  const retryB = await unlockReport(base, id2);
  assert.equal(retryB.status, 402);
  assert.equal(retryB.body.locked, true);
  assert.equal(retryB.body.payment.status, "inconsistent");
  assert.equal(retryB.body.payment.paymentHash, hash2);
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);
  assert.equal((await getFullReport(base, id2)).status, 402);

  const stored2 = app.store.get(id2);
  assert.equal(stored2.status, "locked");
  assert.equal(stored2.attempts.length, 1);
  assert.equal(stored2.attempts[0].status, "inconsistent");
  assert.equal(stored2.attempts[0].paymentHash, hash2);
  assert.equal(stored2.receipt, null);

  const preimages = preimagesFrom(merchant);
  assertNoPreimages(readStateText(dataDir), preimages, "state.json");
  for (const res of [inconsistentA, retryA, inconsistentCancelled, inconsistentB, retryB]) {
    assertNoPreimages(res.text, preimages, "API response");
  }
});

test("duplicate unlock is idempotent: concurrent or repeated calls never double-charge, and restart stays free", async (t) => {
  const { app, merchant, payer, dataDir, startApp } = await createHarness(t, {
    unlockWaitMs: 1500,
    pollIntervalMs: 10,
  });
  const base = app.baseUrl;

  payer.defaultPaymentStatus = "Success";
  payer.onSendPayment = (hash) => {
    const invoice = merchant.invoices.get(hash);
    if (invoice) invoice.status = "Paid";
  };

  const report = await createReport(base);
  const reportId = report.reportId;

  const [first, second] = await Promise.all([unlockReport(base, reportId), unlockReport(base, reportId)]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.body.locked, false);
  assert.equal(second.body.locked, false);
  assert.equal(first.body.report.reportId, reportId);
  assert.equal(second.body.report.reportId, reportId);
  assert.equal(first.body.payment.paymentHash, second.body.payment.paymentHash);
  assert.equal(first.body.report.receipt.paidAt, second.body.report.receipt.paidAt);
  assert.equal(first.body.payment.paidAt, second.body.payment.paidAt);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);

  const preimages = preimagesFrom(merchant);
  assert.equal(preimages.length, 1);
  const paymentHash = sha256OfPreimage(preimages[0]);
  assert.equal(first.body.payment.paymentHash, paymentHash);
  assertNoPreimages(first.text, preimages, "first unlock response");
  assertNoPreimages(second.text, preimages, "second unlock response");

  // Already-unlocked reports answer from local state even with both nodes down.
  merchant.reachable = false;
  payer.reachable = false;
  const offlineRetry = await unlockReport(base, reportId);
  assert.equal(offlineRetry.status, 200);
  assert.equal(offlineRetry.body.locked, false);
  assert.equal(offlineRetry.body.payment.paymentHash, paymentHash);
  assert.equal(offlineRetry.body.report.receipt.paidAt, first.body.report.receipt.paidAt);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);

  const statusAfter = await getStatus(base, reportId);
  assert.equal(statusAfter.status, 200);
  assert.equal(statusAfter.body.payment.paymentHash, paymentHash);
  assert.equal(statusAfter.body.report.receipt.paidAt, first.body.report.receipt.paidAt);

  const fullBeforeRestart = await getFullReport(base, reportId);
  assert.equal(fullBeforeRestart.status, 200);
  assert.equal(fullBeforeRestart.body.locked, false);
  assert.equal(fullBeforeRestart.body.report.hash, report.hash);
  assert.equal(fullBeforeRestart.body.report.receipt.paymentHash, paymentHash);

  // Restart the app on the same dataDir; reopening and duplicate unlock stay free.
  await app.close();
  const restarted = await startApp();
  const restartedBase = restarted.baseUrl;

  const described = await request(restartedBase, `/api/reports/${reportId}`);
  assert.equal(described.status, 200);
  assert.equal(described.body.locked, false);
  assert.equal(described.body.report.receipt.paymentHash, paymentHash);

  const fullAfterRestart = await getFullReport(restartedBase, reportId);
  assert.equal(fullAfterRestart.status, 200);
  assert.equal(fullAfterRestart.body.locked, false);
  assert.equal(fullAfterRestart.body.report.hash, report.hash);
  assert.equal(fullAfterRestart.body.report.receipt.paidAt, first.body.report.receipt.paidAt);
  assert.equal(fullAfterRestart.body.report.receipt.paymentHash, paymentHash);

  const duplicatedAfterRestart = await unlockReport(restartedBase, reportId);
  assert.equal(duplicatedAfterRestart.status, 200);
  assert.equal(duplicatedAfterRestart.body.payment.paymentHash, paymentHash);
  assert.equal(duplicatedAfterRestart.body.report.receipt.paidAt, first.body.report.receipt.paidAt);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assertNoPreimages(fullAfterRestart.text, preimages, "full report after restart");
  assertNoPreimages(readStateText(dataDir), preimages, "state.json");

  // A genuinely new report gets a brand-new preimage, invoice and hash.
  merchant.reachable = true;
  payer.reachable = true;
  const report2 = await createReport(restartedBase);
  const unlocked2 = await unlockReport(restartedBase, report2.reportId);
  assert.equal(unlocked2.status, 200);
  assert.equal(unlocked2.body.locked, false);
  assert.notEqual(unlocked2.body.payment.paymentHash, paymentHash);
  assert.equal(countCalls(merchant, "new_invoice"), 2);
  assert.equal(countCalls(payer, "send_payment"), 2);
  const preimages2 = preimagesFrom(merchant);
  assert.equal(preimages2.length, 2);
  assert.notEqual(preimages2[0], preimages2[1]);
  assert.equal(unlocked2.body.payment.paymentHash, sha256OfPreimage(preimages2[1]));

  const firstStill = await getFullReport(restartedBase, reportId);
  assert.equal(firstStill.status, 200);
  assert.equal(firstStill.body.report.receipt.paymentHash, paymentHash);
});

test("BOQ report unlocks end to end through mocked RPC and reopening stays free", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;
  merchant.defaultInvoiceStatus = "Paid";
  payer.defaultPaymentStatus = "Success";

  const report = await createReport(base, "boq", BOQ_RAW);
  const reportId = report.reportId;
  assert.equal(report.tool, "boq");
  assert.equal(report.locked, true);
  assert.equal(report.preview.headlineTotal, 159500);
  assert.equal(report.preview.itemCount, 2);
  assert.equal(report.preview.contingencyPct, 10);
  assert.equal(report.preview.currency, "NGN");
  assert.equal(report.payment.status, "unpaid");
  for (const forbidden of [
    "9-inch blocks", "Cement, 50 kg bags", "145000", "14500", "rows", "results", "assumptions", "receipt",
    "unitPrice", "subtotal", "contingencyAmount", "qty",
  ]) {
    assert.ok(!JSON.stringify(report).includes(forbidden), `locked BOQ report leaked ${forbidden}`);
  }

  const unlocked = await unlockReport(base, reportId);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.locked, false);
  assert.equal(unlocked.body.report.tool, "boq");
  assert.equal(unlocked.body.report.reportId, reportId);
  assert.equal(unlocked.body.report.hash, report.hash);
  assert.equal(unlocked.body.payment.status, "paid");
  assert.equal(unlocked.body.payment.paymentStatus, "Success");
  assert.equal(unlocked.body.payment.invoiceStatus, "Paid");
  assert.equal(unlocked.body.payment.currency, "Fibt");
  assert.equal(unlocked.body.payment.amountCkb, 1);

  const invoiceParams = callsOf(merchant, "new_invoice")[0].params[0];
  assert.equal(invoiceParams.amount, "0x5f5e100");
  assert.equal(invoiceParams.currency, "Fibt");
  assert.equal(invoiceParams.description, `SiteCalc Pay report ${reportId}`);
  const preimage = invoiceParams.payment_preimage;
  const paymentHash = sha256OfPreimage(preimage);
  assert.equal(unlocked.body.payment.paymentHash, paymentHash);
  assert.equal(unlocked.body.report.receipt.paymentHash, paymentHash);
  assert.equal(unlocked.body.report.receipt.tool, "boq");
  assert.equal(unlocked.body.report.receipt.reportHash, report.hash);
  assert.equal(unlocked.body.report.receipt.reportDate, report.createdAt);

  const results = unlocked.body.report.results;
  assert.equal(results.rows.length, 2);
  assert.equal(results.rows[0].item, "9-inch blocks");
  assert.equal(results.rows[0].amount, 50000);
  assert.equal(results.rows[1].item, "Cement, 50 kg bags");
  assert.equal(results.rows[1].amount, 95000);
  assert.deepEqual(results.totals, { subtotal: 145000, contingencyAmount: 14500, total: 159500 });

  assert.ok(Array.isArray(unlocked.body.report.assumptions) && unlocked.body.report.assumptions.length > 0);
  const boqDisclaimers = unlocked.body.report.disclaimers;
  assert.deepEqual(Object.keys(boqDisclaimers).sort(), ["priceValidity", "quantity"]);
  assert.match(boqDisclaimers.quantity, /not a structural design/i);
  assert.match(boqDisclaimers.priceValidity, /not live quotations/i);
  assert.ok(boqDisclaimers.priceValidity.includes(report.createdAt.slice(0, 10)));

  const again = await unlockReport(base, reportId);
  assert.equal(again.status, 200);
  assert.equal(again.body.payment.paymentHash, paymentHash);
  assert.equal(again.body.report.receipt.paidAt, unlocked.body.report.receipt.paidAt);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(callsOf(payer, "send_payment")[0].params[0].invoice, `${MOCK_INVOICE_PREFIX}${paymentHash}`);

  const full = await getFullReport(base, reportId);
  assert.equal(full.status, 200);
  assert.equal(full.body.locked, false);
  assert.equal(full.body.report.results.totals.total, 159500);
  assertNoPreimages(unlocked.text, [preimage], "BOQ unlock response");
  assertNoPreimages(full.text, [preimage], "BOQ full response");
});
