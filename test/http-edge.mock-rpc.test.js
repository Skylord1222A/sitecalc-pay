// HTTP/API edge tests for SiteCalc Pay.
//
// IMPORTANT: Fiber JSON-RPC is MOCKED in this file via the in-memory test double in
// test-support/fiber-mock.js. No real Fiber nodes are contacted and no real CKB moves.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, createSiteCalcServer } from "../server.js";
import {
  SLAB_RAW,
  BOQ_RAW,
  closeServer,
  countCalls,
  createHarness,
  createReport,
  getFullReport,
  getStatus,
  request,
  unlockReport,
} from "../test-support/fiber-mock.js";

test("config defaults target the local Fiber RPC ports and 1 CKB Fibt", () => {
  const defaults = loadConfig({}, {});
  assert.equal(defaults.port, 3000);
  assert.equal(defaults.host, "127.0.0.1");
  assert.equal(defaults.merchantRpcUrl, "http://127.0.0.1:8227");
  assert.equal(defaults.payerRpcUrl, "http://127.0.0.1:8237");
  assert.equal(defaults.currency, "Fibt");
  assert.equal(defaults.invoiceExpirySeconds, 600);

  const overridden = loadConfig({
    PORT: "4321",
    HOST: "0.0.0.0",
    MERCHANT_RPC_URL: "http://127.0.0.1:9001/",
    PAYER_RPC_URL: "http://127.0.0.1:9002",
    FIBER_CURRENCY: "Fibb",
    INVOICE_EXPIRY_SECONDS: "120",
  });
  assert.equal(overridden.port, 4321);
  assert.equal(overridden.host, "0.0.0.0");
  assert.equal(overridden.merchantRpcUrl, "http://127.0.0.1:9001");
  assert.equal(overridden.payerRpcUrl, "http://127.0.0.1:9002");
  assert.equal(overridden.currency, "Fibb");
  assert.equal(overridden.invoiceExpirySeconds, 120);

  assert.throws(() => loadConfig({ FIBER_CURRENCY: "CKB" }), /FIBER_CURRENCY/);
  assert.throws(() => loadConfig({ MERCHANT_RPC_URL: "ws://127.0.0.1:8227" }), /MERCHANT_RPC_URL/);

  // Render sets PORT without HOST and expects a 0.0.0.0 bind.
  const render = loadConfig({ PORT: "10000" });
  assert.equal(render.port, 10000);
  assert.equal(render.host, "0.0.0.0");
  assert.equal(loadConfig({ PORT: "10000", HOST: "127.0.0.1" }).host, "127.0.0.1");
  assert.equal(loadConfig({ PORT: "10000", HOST: "::1" }).host, "::1");
  assert.equal(loadConfig({ PORT: "" }).host, "127.0.0.1");
  assert.equal(loadConfig({ HOST: "  " }).host, "127.0.0.1");
  assert.equal(loadConfig({ PORT: "10000" }, { host: "127.0.0.1" }).host, "127.0.0.1");
  assert.equal(loadConfig({}, { port: 0 }).host, "127.0.0.1");
});

test("server with PORT env binds 0.0.0.0 and still serves on loopback", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sitecalc-pay-bind-"));
  const instance = createSiteCalcServer({
    env: { PORT: "0" },
    merchantRpcUrl: "http://127.0.0.1:1",
    payerRpcUrl: "http://127.0.0.1:1",
    dataDir,
  });
  t.after(async () => {
    await closeServer(instance.server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  assert.equal(instance.config.host, "0.0.0.0");
  await new Promise((resolve, reject) => {
    instance.server.once("error", reject);
    instance.server.listen(instance.config.port, instance.config.host, resolve);
  });
  assert.equal(instance.server.address().address, "0.0.0.0");
  const port = instance.server.address().port;
  assert.ok(port > 0);
  const res = await request(`http://127.0.0.1:${port}`, "/api/config");
  assert.equal(res.status, 200);
  assert.equal(res.body.payment.amountCkb, 1);
  assert.equal(res.body.invoiceExpirySeconds, 600);
});

test("health reports both mocked nodes or an honest offline status per node", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;

  const online = await request(base, "/api/health");
  assert.equal(online.status, 200);
  assert.equal(online.body.ok, true);
  assert.equal(online.body.status, "online");
  assert.equal(online.body.nodes.merchant.name, "merchant");
  assert.equal(online.body.nodes.merchant.reachable, true);
  assert.equal(online.body.nodes.merchant.version, "merchant-mock-0.1");
  assert.equal(online.body.nodes.merchant.nodeName, "merchant-test-node");
  assert.equal(online.body.nodes.payer.reachable, true);
  assert.equal(online.body.nodes.payer.version, "payer-mock-0.1");
  assert.equal(online.body.nodes.payer.nodeName, "payer-test-node");
  assert.equal(online.body.payment.amountCkb, 1);
  assert.equal(online.body.payment.amountShannons, "100000000");
  assert.equal(online.body.payment.currency, "Fibt");
  assert.ok(!Number.isNaN(Date.parse(online.body.checkedAt)));

  payer.reachable = false;
  const payerDown = await request(base, "/api/health");
  assert.equal(payerDown.status, 503);
  assert.equal(payerDown.body.ok, false);
  assert.equal(payerDown.body.status, "offline");
  assert.equal(payerDown.body.nodes.merchant.reachable, true);
  assert.equal(payerDown.body.nodes.payer.reachable, false);
  assert.match(payerDown.body.nodes.payer.error, /HTTP 503/);
  assert.equal(payerDown.body.payment.currency, "Fibt");

  merchant.reachable = false;
  const bothDown = await request(base, "/api/health");
  assert.equal(bothDown.status, 503);
  assert.equal(bothDown.body.ok, false);
  assert.equal(bothDown.body.nodes.merchant.reachable, false);
  assert.equal(bothDown.body.nodes.payer.reachable, false);

  // The rest of the app still works while nodes are offline: config, preview, report creation.
  const config = await request(base, "/api/config");
  assert.equal(config.status, 200);
  const preview = await request(base, "/api/preview", { method: "POST", body: { tool: "slab", inputs: SLAB_RAW } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preview.wetVolumeText, "3.60");

  const report = await createReport(base);
  const offlineUnlock = await unlockReport(base, report.reportId);
  assert.equal(offlineUnlock.status, 503);
  assert.equal(offlineUnlock.body.locked, true);
  assert.equal(offlineUnlock.body.reportId, report.reportId);
  assert.equal(offlineUnlock.body.payment.status, "offline");
  assert.equal(offlineUnlock.body.payment.retryable, true);
  assert.equal(
    offlineUnlock.body.payment.message,
    "Fiber nodes are offline. Unlock is unavailable until both the merchant and payer nodes respond.",
  );
  assert.equal(offlineUnlock.body.health.ok, false);
  assert.equal(offlineUnlock.body.health.nodes.merchant.reachable, false);
  assert.equal(offlineUnlock.body.health.nodes.payer.reachable, false);
  assert.equal(countCalls(merchant, "new_invoice"), 0);
  assert.equal(countCalls(payer, "send_payment"), 0);
  assert.equal((await getFullReport(base, report.reportId)).status, 402);

  // Once both nodes are reachable again the same report can create its invoice and proceed.
  merchant.reachable = true;
  payer.reachable = true;
  const recovered = await unlockReport(base, report.reportId);
  assert.equal(recovered.status, 202);
  assert.equal(recovered.body.locked, true);
  assert.equal(recovered.body.payment.status, "pending");
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
});

test("pending attempts degrade honestly when nodes go offline and recover on later polls", async (t) => {
  const { app, merchant, payer } = await createHarness(t);
  const base = app.baseUrl;

  const report = await createReport(base);
  const reportId = report.reportId;
  const pending = await unlockReport(base, reportId);
  assert.equal(pending.status, 202);
  const paymentHash = pending.body.payment.paymentHash;

  merchant.reachable = false;
  payer.reachable = false;

  const offlineRetry = await unlockReport(base, reportId);
  assert.equal(offlineRetry.status, 503);
  assert.equal(offlineRetry.body.locked, true);
  assert.equal(offlineRetry.body.payment.status, "offline");
  assert.equal(offlineRetry.body.payment.paymentHash, paymentHash);
  assert.equal(offlineRetry.body.payment.retryable, true);
  assert.equal(offlineRetry.body.health.ok, false);
  assert.equal(countCalls(merchant, "new_invoice"), 1, "offline retry must not create a replacement invoice");
  assert.equal(countCalls(payer, "send_payment"), 1);
  assert.equal(countCalls(merchant, "cancel_invoice"), 0);

  const statusOffline = await getStatus(base, reportId);
  assert.equal(statusOffline.status, 202);
  assert.equal(statusOffline.body.locked, true);
  assert.equal(statusOffline.body.payment.status, "pending");
  assert.equal(statusOffline.body.payment.retryable, false);
  assert.equal(statusOffline.body.payment.paymentHash, paymentHash);
  assert.match(statusOffline.body.payment.message, /Status check problem/);
  assert.match(statusOffline.body.payment.warning, /HTTP 503/);
  assert.equal((await getFullReport(base, reportId)).status, 402);

  merchant.reachable = true;
  payer.reachable = true;
  payer.payments.get(paymentHash).status = "Success";
  merchant.invoices.get(paymentHash).status = "Paid";
  const unlocked = await getStatus(base, reportId);
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.locked, false);
  assert.equal(unlocked.body.payment.paymentHash, paymentHash);
  assert.equal(unlocked.body.report.receipt.paymentHash, paymentHash);
  assert.equal(countCalls(merchant, "new_invoice"), 1);
  assert.equal(countCalls(payer, "send_payment"), 1);
});

test("static app shell is served with a strict CSP and print stylesheet", async (t) => {
  const { app } = await createHarness(t);
  const base = app.baseUrl;

  const index = await request(base, "/");
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /^text\/html/);
  assert.equal(index.headers.get("x-content-type-options"), "nosniff");
  assert.equal(index.headers.get("x-frame-options"), "DENY");
  assert.equal(index.headers.get("referrer-policy"), "no-referrer");
  assert.match(index.headers.get("permissions-policy"), /camera=\(\)/);
  const csp = index.headers.get("content-security-policy");
  for (const directive of [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ]) {
    assert.ok(csp.includes(directive), `CSP missing: ${directive}`);
  }
  assert.ok(!csp.includes("unsafe-inline"));
  assert.ok(!csp.includes("unsafe-eval"));
  assert.match(index.text, /<title>SiteCalc Pay/);
  assert.match(index.text, /<script type="module" src="\/app\.js"><\/script>/);
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(index.text), "index.html must not contain inline scripts");

  const css = await request(base, "/styles.css");
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /^text\/css/);
  assert.ok(css.text.includes("@media print"));
  assert.ok(css.text.includes("@page"));
  assert.ok(css.text.includes(".report-footer"));
  const printBlock = css.text.slice(css.text.indexOf("@media print"));
  const printFooterRule = /\.report-footer\s*\{([^}]*)\}/.exec(printBlock);
  assert.ok(printFooterRule, "print stylesheet should style .report-footer");
  assert.ok(!/position:\s*fixed/.test(printFooterRule[1]), "print footer must stay in normal flow so it does not overprint content or create a footer-only page");

  const assets = [
    ["/index.html", /^text\/html/],
    ["/app.js", /^text\/javascript/],
    ["/dom.js", /^text\/javascript/],
    ["/reports.js", /^text\/javascript/],
    ["/calc.js", /^text\/javascript/],
    ["/favicon.svg", /^image\/svg\+xml/],
  ];
  for (const [pathname, contentType] of assets) {
    const res = await request(base, pathname);
    assert.equal(res.status, 200, `${pathname} should be served`);
    assert.match(res.headers.get("content-type"), contentType, `${pathname} content type`);
    assert.ok(res.text.length > 0, `${pathname} should not be empty`);
  }

  const head = await request(base, "/app.js", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.text, "");

  const unknownStatic = await request(base, "/secrets.txt");
  assert.equal(unknownStatic.status, 404);
  assert.match(unknownStatic.headers.get("content-type"), /^text\/plain/);

  const staticPost = await request(base, "/", { method: "POST", rawBody: "x" });
  assert.equal(staticPost.status, 405);
  assert.equal(staticPost.headers.get("allow"), "GET, HEAD");
});

test("API request validation: wrong methods, media types, body limits and malformed ids", async (t) => {
  const { app, merchant } = await createHarness(t);
  const base = app.baseUrl;

  const config = await request(base, "/api/config");
  assert.equal(config.status, 200);
  assert.deepEqual(config.body.payment, { amountCkb: 1, amountShannons: "100000000", currency: "Fibt" });
  assert.equal(config.body.invoiceExpirySeconds, 600);
  assert.equal(config.body.reportVersion, 1);

  const methodChecks = [
    ["POST", "/api/config", "GET"],
    ["POST", "/api/health", "GET"],
    ["GET", "/api/preview", "POST"],
    ["GET", "/api/reports", "POST"],
  ];
  for (const [method, pathname, allow] of methodChecks) {
    const res = await request(base, pathname, { method });
    assert.equal(res.status, 405, `${method} ${pathname}`);
    assert.equal(res.headers.get("allow"), allow, `Allow header for ${method} ${pathname}`);
  }

  const unknownApi = await request(base, "/api/nope");
  assert.equal(unknownApi.status, 404);
  assert.deepEqual(unknownApi.body, { error: "API route not found.", code: "NOT_FOUND" });

  const wrongType = await request(base, "/api/preview", {
    method: "POST",
    rawBody: JSON.stringify({ tool: "slab", inputs: SLAB_RAW }),
    headers: { "content-type": "text/plain" },
  });
  assert.equal(wrongType.status, 415);
  assert.equal(wrongType.body.code, "UNSUPPORTED_MEDIA_TYPE");

  const badJson = await request(base, "/api/preview", {
    method: "POST",
    rawBody: "{not json",
    headers: { "content-type": "application/json" },
  });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, "INVALID_JSON");

  const emptyBody = await request(base, "/api/preview", {
    method: "POST",
    rawBody: "   ",
    headers: { "content-type": "application/json" },
  });
  assert.equal(emptyBody.status, 400);
  assert.equal(emptyBody.body.code, "INVALID_JSON");

  const arrayBody = await request(base, "/api/preview", {
    method: "POST",
    rawBody: "[]",
    headers: { "content-type": "application/json" },
  });
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.body.code, "INVALID_JSON");

  const huge = await request(base, "/api/preview", {
    method: "POST",
    rawBody: JSON.stringify({ tool: "slab", inputs: SLAB_RAW, pad: "x".repeat(110_000) }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(huge.status, 413);
  assert.equal(huge.body.code, "PAYLOAD_TOO_LARGE");

  const invalidTool = await request(base, "/api/preview", { method: "POST", body: { tool: "roof", inputs: {} } });
  assert.equal(invalidTool.status, 400);
  assert.deepEqual(invalidTool.body, { error: "Tool must be 'slab' or 'boq'.", code: "INVALID_INPUT" });

  const invalidSlab = await request(base, "/api/preview", {
    method: "POST",
    body: { tool: "slab", inputs: { ...SLAB_RAW, mixPreset: "1:9:9" } },
  });
  assert.equal(invalidSlab.status, 400);
  assert.equal(invalidSlab.body.code, "INVALID_INPUT");
  assert.match(invalidSlab.body.error, /Mix preset/);

  const invalidBoq = await request(base, "/api/preview", {
    method: "POST",
    body: { tool: "boq", inputs: { ...BOQ_RAW, rows: [{ item: "Cement", unit: "bags", qty: 0, unitPrice: 10 }] } },
  });
  assert.equal(invalidBoq.status, 400);
  assert.equal(invalidBoq.body.code, "INVALID_INPUT");
  assert.match(invalidBoq.body.error, /Row 1 quantity/);

  // Missing/unknown reports and bad methods on report routes.
  const missingReport = await request(base, "/api/reports/SC-20260101-DEADBEEF");
  assert.equal(missingReport.status, 404);
  assert.equal(missingReport.body.code, "NOT_FOUND");

  const malformedId = await request(base, "/api/reports/not-a-report/full");
  assert.equal(malformedId.status, 404);

  const report = await createReport(base);
  const reportId = report.reportId;

  const fullPost = await request(base, `/api/reports/${reportId}/full`, { method: "POST", body: {} });
  assert.equal(fullPost.status, 405);
  assert.equal(fullPost.headers.get("allow"), "GET");

  const statusPost = await request(base, `/api/reports/${reportId}/status`, { method: "POST", body: {} });
  assert.equal(statusPost.status, 405);
  assert.equal(statusPost.headers.get("allow"), "GET");

  const describePost = await request(base, `/api/reports/${reportId}`, { method: "POST", body: {} });
  assert.equal(describePost.status, 405);
  assert.equal(describePost.headers.get("allow"), "GET");

  const unlockGet = await request(base, `/api/reports/${reportId}/unlock`);
  assert.equal(unlockGet.status, 405);
  assert.equal(unlockGet.headers.get("allow"), "POST");

  const unlockNoBody = await request(base, `/api/reports/${reportId}/unlock`, { method: "POST", rawBody: "{}" });
  assert.equal(unlockNoBody.status, 415);
  assert.equal(unlockNoBody.body.code, "UNSUPPORTED_MEDIA_TYPE");

  const unlockArray = await request(base, `/api/reports/${reportId}/unlock`, {
    method: "POST",
    rawBody: "[]",
    headers: { "content-type": "application/json" },
  });
  assert.equal(unlockArray.status, 400);
  assert.equal(unlockArray.body.code, "INVALID_JSON");

  const unlockMissing = await request(base, "/api/reports/SC-20260101-DEADBEEF/unlock", { method: "POST", body: {} });
  assert.equal(unlockMissing.status, 404);

  const statusMissing = await request(base, "/api/reports/SC-20260101-DEADBEEF/status");
  assert.equal(statusMissing.status, 404);

  // None of the malformed requests above created an invoice.
  assert.equal(countCalls(merchant, "new_invoice"), 0);
});
