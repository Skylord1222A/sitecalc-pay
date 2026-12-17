// TEST DOUBLE — mock Fiber JSON-RPC nodes.
//
// This module implements a small in-memory stand-in for the merchant and payer
// Fiber JSON-RPC endpoints so server tests can exercise the real Http/PaymentService
// code paths without a Fiber network, without keys, and without moving any real CKB.
// No payment here is real; the tests that import this file mock RPC explicitly.
//
// The mock still enforces the two rules that matter to SiteCalc Pay:
//   - new_invoice derives the payment hash as SHA-256 of the supplied preimage.
//   - send_payment only accepts an invoice address issued by new_invoice.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createSiteCalcServer } from "../server.js";

export const SLAB_RAW = {
  lengthM: 6,
  widthM: 4,
  thicknessM: 0.15,
  mixPreset: "1:2:4",
  wastagePct: 5,
  bagSizeKg: 50,
  waterCementRatio: 0.5,
  cementDensityKgM3: 1440,
  truckSizeTonnes: 20,
  currency: "NGN",
  rates: { cementPerBag: 9500, sandPerM3: 25000, granitePerM3: 35000 },
};

export const BOQ_RAW = {
  rows: [
    { item: "9-inch blocks", unit: "pcs", qty: 100, unitPrice: 500 },
    { item: "Cement, 50 kg bags", unit: "bags", qty: 10, unitPrice: 9500 },
  ],
  contingencyPct: 10,
  currency: "NGN",
};

export const MOCK_INVOICE_PREFIX = "mock-invoice:";

export function sha256OfPreimage(preimage) {
  return `0x${createHash("sha256").update(Buffer.from(preimage.slice(2), "hex")).digest("hex")}`;
}

export function createMockFiberNode(name) {
  return {
    name,
    reachable: true,
    version: `${name}-mock-0.1`,
    nodeName: `${name}-test-node`,
    invoices: new Map(),
    payments: new Map(),
    calls: [],
    errors: {},
    behaviors: {},
    defaultInvoiceStatus: "Open",
    defaultPaymentStatus: "Inflight",
    onSendPayment: null,
    onGetInvoice: null,
  };
}

function dispatchMockRpc(node, method, params) {
  const injected = typeof node.errors[method] === "function" ? node.errors[method](params, node) : node.errors[method];
  if (injected) return { error: injected };

  const args = Array.isArray(params) && params[0] && typeof params[0] === "object" ? params[0] : {};

  switch (method) {
    case "node_info":
      return { result: { version: node.version, node_name: node.nodeName } };

    case "new_invoice": {
      const preimage = args.payment_preimage;
      if (typeof preimage !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(preimage)) {
        return { error: { code: -32602, message: "payment_preimage must be 32 bytes of hex" } };
      }
      const hash = sha256OfPreimage(preimage);
      const invoice = {
        hash,
        address: `${MOCK_INVOICE_PREFIX}${hash}`,
        preimage,
        amount: args.amount,
        currency: args.currency,
        description: args.description,
        expiry: args.expiry,
        hashAlgorithm: args.hash_algorithm,
        status: node.defaultInvoiceStatus || "Open",
      };
      node.invoices.set(hash, invoice);
      return {
        result: {
          invoice_address: invoice.address,
          status: invoice.status,
          invoice: {
            data: {
              payment_hash: hash,
              amount: invoice.amount,
              currency: invoice.currency,
              description: invoice.description,
            },
            status: invoice.status,
          },
        },
      };
    }

    case "get_invoice": {
      const invoice = node.invoices.get(args.payment_hash);
      if (!invoice) return { error: { code: -32602, message: "invoice not found" } };
      if (typeof node.onGetInvoice === "function") node.onGetInvoice(invoice, node);
      return {
        result: {
          status: invoice.status,
          invoice: { data: { payment_hash: invoice.hash }, status: invoice.status },
        },
      };
    }

    case "cancel_invoice": {
      const invoice = node.invoices.get(args.payment_hash);
      if (!invoice) return { error: { code: -32602, message: "invoice not found" } };
      if (!node.behaviors.cancelReturnsOpen && invoice.status === "Open") invoice.status = "Cancelled";
      return {
        result: {
          status: invoice.status,
          invoice: { data: { payment_hash: invoice.hash }, status: invoice.status },
        },
      };
    }

    case "send_payment": {
      const address = args.invoice;
      if (typeof address !== "string" || !address.startsWith(MOCK_INVOICE_PREFIX)) {
        return { error: { code: -32602, message: "invalid invoice address" } };
      }
      const hash = address.slice(MOCK_INVOICE_PREFIX.length);
      const payment = {
        hash,
        status: node.defaultPaymentStatus || "Inflight",
        fee: "0x3e8",
        failedError: node.behaviors.failedError || null,
      };
      node.payments.set(hash, payment);
      if (typeof node.onSendPayment === "function") node.onSendPayment(hash, node);
      return {
        result: {
          status: payment.status,
          payment_hash: hash,
          fee: payment.fee,
          ...(payment.failedError ? { failed_error: payment.failedError } : {}),
        },
      };
    }

    case "get_payment": {
      const payment = node.payments.get(args.payment_hash);
      if (!payment) return { error: { code: -32602, message: "payment not found" } };
      return {
        result: {
          status: payment.status,
          payment_hash: payment.hash,
          fee: payment.fee,
          ...(payment.failedError ? { failed_error: payment.failedError } : {}),
        },
      };
    }

    default:
      return { error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

export async function listenMockNode(node) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (!node.reachable) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "mock Fiber node offline (test double)" }));
        return;
      }
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid JSON" }));
        return;
      }
      const method = message?.method;
      const params = Array.isArray(message?.params) ? message.params : [];
      node.calls.push({ method, params });
      const outcome = dispatchMockRpc(node, method, params);
      const payload = {
        jsonrpc: "2.0",
        id: message?.id ?? null,
        ...(outcome.error ? { error: outcome.error } : { result: outcome.result }),
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  node.url = `http://127.0.0.1:${server.address().port}`;
  node.server = server;
  return server;
}

export function closeServer(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  });
}

export async function createHarness(t, overrides = {}) {
  const merchant = createMockFiberNode("merchant");
  const payer = createMockFiberNode("payer");
  await listenMockNode(merchant);
  await listenMockNode(payer);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sitecalc-pay-test-"));
  const appServers = new Set();

  const startApp = async (appOverrides = {}) => {
    const instance = createSiteCalcServer({
      env: {},
      port: 0,
      host: "127.0.0.1",
      merchantRpcUrl: merchant.url,
      payerRpcUrl: payer.url,
      dataDir,
      unlockWaitMs: 0,
      pollIntervalMs: 5,
      rpcTimeoutMs: 2000,
      invoiceExpirySeconds: 600,
      ...overrides,
      ...appOverrides,
    });
    await new Promise((resolve, reject) => {
      instance.server.once("error", reject);
      instance.server.listen(0, "127.0.0.1", resolve);
    });
    appServers.add(instance.server);
    return {
      ...instance,
      baseUrl: `http://127.0.0.1:${instance.server.address().port}`,
      close: async () => {
        appServers.delete(instance.server);
        await closeServer(instance.server);
      },
    };
  };

  const app = await startApp();

  t.after(async () => {
    for (const server of [...appServers]) await closeServer(server);
    await closeServer(merchant.server);
    await closeServer(payer.server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  return { merchant, payer, dataDir, app, startApp };
}

export async function request(baseUrl, pathname, { method = "GET", body, rawBody, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  let payload;
  if (body !== undefined) {
    requestHeaders["content-type"] = "application/json";
    payload = JSON.stringify(body);
  } else if (rawBody !== undefined) {
    payload = rawBody;
  }
  const response = await fetch(`${baseUrl}${pathname}`, { method, headers: requestHeaders, body: payload });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, body: json };
}

export function callsOf(node, method) {
  return node.calls.filter((call) => call.method === method);
}

export function countCalls(node, method) {
  return callsOf(node, method).length;
}

export function preimagesFrom(merchant) {
  return callsOf(merchant, "new_invoice").map((call) => call.params[0].payment_preimage);
}

export function readState(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8"));
}

export function assertNoPreimages(text, preimages, label) {
  for (const preimage of preimages) {
    if (preimage && text.includes(preimage)) {
      throw new Error(`${label} leaked a payment_preimage`);
    }
  }
}

export async function createReport(baseUrl, tool = "slab", inputs = SLAB_RAW) {
  const created = await request(baseUrl, "/api/reports", { method: "POST", body: { tool, inputs } });
  if (created.status !== 201) {
    throw new Error(`createReport expected 201, got ${created.status}: ${created.text}`);
  }
  return created.body;
}

export function unlockReport(baseUrl, reportId) {
  return request(baseUrl, `/api/reports/${reportId}/unlock`, { method: "POST", body: {} });
}

export function getStatus(baseUrl, reportId) {
  return request(baseUrl, `/api/reports/${reportId}/status`, { method: "GET" });
}

export function getFullReport(baseUrl, reportId) {
  return request(baseUrl, `/api/reports/${reportId}/full`, { method: "GET" });
}
