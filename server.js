import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  REPORT_VERSION,
  ValidationError,
  canonicalStringify,
  computeBoq,
  computeSlab,
  normalizeBoqInputs,
  normalizeSlabInputs,
  previewBoq,
  previewSlab,
  buildSlabAssumptions,
  buildSlabDisclaimers,
  buildBoqAssumptions,
  buildBoqDisclaimers,
} from "./lib/calc.js";
import { FiberRpcClient } from "./lib/fiber.js";
import {
  PAYMENT_AMOUNT_CKB,
  PAYMENT_AMOUNT_SHANNONS,
  PaymentService,
  NotFoundError,
  sha256Hex,
} from "./lib/payments.js";
import { ReportStore } from "./lib/store.js";

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPORT_ID_PATTERN = /^SC-\d{8}-[A-F0-9]{8}$/;
const MAX_BODY_BYTES = 100_000;
const FIBER_CURRENCIES = new Set(["Fibt", "Fibb", "Fibd"]);

class HttpError extends Error {
  constructor(status, message, code = "REQUEST_ERROR") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

function parseInteger(value, fallback, { name, min, max }) {
  if (value === undefined || value === null || value === "") return fallback;
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) throw new Error(`Invalid integer for ${name}.`);
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

function parseRpcUrl(value, fallback, name) {
  const text = value === undefined || value === null || value === "" ? fallback : String(value).trim();
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`Invalid URL for ${name}.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must use http or https.`);
  }
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/$/, "");
}

function safeOrigin(urlText) {
  try {
    const parsed = new URL(urlText);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
  } catch {
    return "(invalid URL)";
  }
}

export function loadConfig(env = process.env, overrides = {}) {
  const currencyRaw = env.FIBER_CURRENCY === undefined || env.FIBER_CURRENCY === "" ? "Fibt" : String(env.FIBER_CURRENCY).trim();
  if (!FIBER_CURRENCIES.has(currencyRaw)) {
    throw new Error("FIBER_CURRENCY must be Fibt, Fibb or Fibd.");
  }

  // Render (and similar hosts) inject PORT and expect the process to bind all interfaces.
  const portEnvSet = env.PORT !== undefined && env.PORT !== null && String(env.PORT).trim() !== "";
  const defaultHost = portEnvSet ? "0.0.0.0" : "127.0.0.1";

  const config = {
    port: overrides.port ?? parseInteger(env.PORT, 3000, { name: "PORT", min: 0, max: 65535 }),
    host: overrides.host ?? (env.HOST && env.HOST.trim() ? env.HOST.trim() : defaultHost),
    merchantRpcUrl: overrides.merchantRpcUrl ?? parseRpcUrl(env.MERCHANT_RPC_URL, "http://127.0.0.1:8227", "MERCHANT_RPC_URL"),
    payerRpcUrl: overrides.payerRpcUrl ?? parseRpcUrl(env.PAYER_RPC_URL, "http://127.0.0.1:8237", "PAYER_RPC_URL"),
    currency: currencyRaw,
    invoiceExpirySeconds: overrides.invoiceExpirySeconds ?? parseInteger(env.INVOICE_EXPIRY_SECONDS, 600, {
      name: "INVOICE_EXPIRY_SECONDS",
      min: 1,
      max: 86400,
    }),
    rpcTimeoutMs: overrides.rpcTimeoutMs ?? parseInteger(env.RPC_TIMEOUT_MS, 3000, {
      name: "RPC_TIMEOUT_MS",
      min: 50,
      max: 60000,
    }),
    pollIntervalMs: overrides.pollIntervalMs ?? parseInteger(env.PAYMENT_POLL_INTERVAL_MS, 500, {
      name: "PAYMENT_POLL_INTERVAL_MS",
      min: 1,
      max: 60000,
    }),
    unlockWaitMs: overrides.unlockWaitMs ?? parseInteger(env.UNLOCK_WAIT_MS, 3500, {
      name: "UNLOCK_WAIT_MS",
      min: 0,
      max: 120000,
    }),
    dataDir: overrides.dataDir ?? (env.DATA_DIR && env.DATA_DIR.trim() ? path.resolve(env.DATA_DIR) : path.join(ROOT_DIR, "data")),
    publicDir: overrides.publicDir ?? path.join(ROOT_DIR, "public"),
    rootDir: ROOT_DIR,
  };

  return config;
}

function buildReport({ tool, rawInputs, now }) {
  if (tool !== "slab" && tool !== "boq") {
    throw new ValidationError("Tool must be 'slab' or 'boq'.");
  }

  const createdAt = now.toISOString();
  const dateText = createdAt.slice(0, 10);
  let inputs;
  let result;
  let preview;
  let assumptions;
  let disclaimers;

  if (tool === "slab") {
    inputs = normalizeSlabInputs(rawInputs);
    result = computeSlab(inputs);
    preview = previewSlab(inputs, result);
    assumptions = buildSlabAssumptions(inputs, result);
    disclaimers = buildSlabDisclaimers(dateText);
  } else {
    inputs = normalizeBoqInputs(rawInputs);
    result = computeBoq(inputs);
    preview = previewBoq(inputs, result);
    assumptions = buildBoqAssumptions(inputs, result);
    disclaimers = buildBoqDisclaimers(dateText);
  }

  const canonical = canonicalStringify({ version: REPORT_VERSION, tool, inputs, results: result });
  const hash = sha256Hex(canonical);
  return { tool, inputs, result, preview, assumptions, disclaimers, hash, createdAt };
}

function newReportId(store, now) {
  const datePart = now.toISOString().slice(0, 10).replaceAll("-", "");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const reportId = `SC-${datePart}-${randomBytes(4).toString("hex").toUpperCase()}`;
    if (!store.has(reportId)) return reportId;
  }
  throw new Error("Could not allocate a unique report ID.");
}

async function readJsonBody(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json.", "UNSUPPORTED_MEDIA_TYPE");
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(new HttpError(413, "Request body is too large.", "PAYLOAD_TOO_LARGE"));
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        reject(new HttpError(400, "Request body must be a JSON object.", "INVALID_JSON"));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        reject(new HttpError(400, "Invalid JSON body.", "INVALID_JSON"));
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        reject(new HttpError(400, "Request body must be a JSON object.", "INVALID_JSON"));
        return;
      }
      resolve(parsed);
    });
    req.on("error", () => {
      reject(new HttpError(400, "Request body could not be read.", "REQUEST_ERROR"));
    });
  });
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendText(res, status, text, headers = {}) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(text);
}

export function createSiteCalcServer(options = {}) {
  const env = options.env ?? process.env;
  const config = loadConfig(env, options);
  const now = options.now ?? (() => new Date());
  const store = new ReportStore(config.dataDir);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const merchant = new FiberRpcClient({
    url: config.merchantRpcUrl,
    name: "merchant",
    timeoutMs: config.rpcTimeoutMs,
    fetchImpl,
  });
  const payer = new FiberRpcClient({
    url: config.payerRpcUrl,
    name: "payer",
    timeoutMs: config.rpcTimeoutMs,
    fetchImpl,
  });
  const payments = new PaymentService({
    store,
    merchant,
    payer,
    config,
    now,
    sleep: options.sleep,
  });

  const staticFiles = new Map([
    ["/", { file: path.join(config.publicDir, "index.html"), type: "text/html; charset=utf-8" }],
    ["/index.html", { file: path.join(config.publicDir, "index.html"), type: "text/html; charset=utf-8" }],
    ["/styles.css", { file: path.join(config.publicDir, "styles.css"), type: "text/css; charset=utf-8" }],
    ["/app.js", { file: path.join(config.publicDir, "app.js"), type: "text/javascript; charset=utf-8" }],
    ["/dom.js", { file: path.join(config.publicDir, "dom.js"), type: "text/javascript; charset=utf-8" }],
    ["/reports.js", { file: path.join(config.publicDir, "reports.js"), type: "text/javascript; charset=utf-8" }],
    ["/favicon.svg", { file: path.join(config.publicDir, "favicon.svg"), type: "image/svg+xml" }],
    ["/calc.js", { file: path.join(config.rootDir, "lib", "calc.js"), type: "text/javascript; charset=utf-8" }],
  ]);

  const securityHeaders = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  };

  function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method not allowed.", { allow: "GET, HEAD" });
      return;
    }
    const entry = staticFiles.get(pathname);
    if (!entry) {
      sendText(res, 404, "Not found.");
      return;
    }
    let content;
    try {
      content = fs.readFileSync(entry.file);
    } catch {
      sendText(res, 404, "Not found.");
      return;
    }
    res.writeHead(200, {
      "content-type": entry.type,
      "content-length": content.length,
      "cache-control": "no-cache",
      ...securityHeaders,
    });
    if (req.method === "HEAD") res.end();
    else res.end(content);
  }

  async function handleApi(req, res, pathname) {
    const method = req.method || "GET";

    if (pathname === "/api/config") {
      if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET" });
      return sendJson(res, 200, {
        payment: payments.paymentConfig(),
        invoiceExpirySeconds: config.invoiceExpirySeconds,
        reportVersion: REPORT_VERSION,
      });
    }

    if (pathname === "/api/health") {
      if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET" });
      const health = await payments.health();
      return sendJson(res, health.ok ? 200 : 503, {
        ...health,
        payment: payments.paymentConfig(),
      });
    }

    if (pathname === "/api/preview") {
      if (method !== "POST") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "POST" });
      const body = await readJsonBody(req);
      if (body.tool !== "slab" && body.tool !== "boq") {
        throw new ValidationError("Tool must be 'slab' or 'boq'.");
      }
      let preview;
      if (body.tool === "slab") {
        const inputs = normalizeSlabInputs(body.inputs);
        preview = previewSlab(inputs);
      } else {
        const inputs = normalizeBoqInputs(body.inputs);
        preview = previewBoq(inputs);
      }
      return sendJson(res, 200, { ok: true, tool: body.tool, preview });
    }

    if (pathname === "/api/reports") {
      if (method !== "POST") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "POST" });
      const body = await readJsonBody(req);
      const createdAt = now();
      const built = buildReport({ tool: body.tool, rawInputs: body.inputs, now: createdAt });
      const reportId = newReportId(store, createdAt);
      const report = {
        id: reportId,
        ...built,
        status: "locked",
        unlockedAt: null,
        receipt: null,
        attempts: [],
        currentAttemptId: null,
        lastError: null,
      };
      store.put(report);
      return sendJson(res, 201, payments.serializeLocked(report));
    }

    const match = /^\/api\/reports\/([^/]+)(?:\/(unlock|status|full))?$/.exec(pathname);
    if (match) {
      const reportId = match[1];
      const action = match[2] ?? null;
      if (!REPORT_ID_PATTERN.test(reportId)) {
        throw new NotFoundError("Report not found.");
      }
      const report = store.get(reportId);
      if (!report) throw new NotFoundError("Report not found.");

      if (action === null) {
        if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET" });
        return sendJson(res, 200, payments.describe(report));
      }

      if (action === "full") {
        if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET" });
        if (report.status !== "unlocked") {
          return sendJson(res, 402, {
            ...payments.serializeLocked(report),
            error: "Report is locked until payment is verified by both Fiber nodes.",
          });
        }
        return sendJson(res, 200, payments.serializeUnlocked(report));
      }

      if (action === "unlock") {
        if (method !== "POST") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "POST" });
        await readJsonBody(req);
        const result = await payments.unlock(reportId);
        return sendJson(res, result.httpStatus, result.body);
      }

      if (action === "status") {
        if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET" });
        const result = await payments.poll(reportId);
        return sendJson(res, result.httpStatus, result.body);
      }
    }

    return sendJson(res, 404, { error: "API route not found.", code: "NOT_FOUND" });
  }

  async function handleRequest(req, res) {
    let pathname;
    try {
      const url = new URL(req.url || "/", "http://localhost");
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, "Bad request.");
      return;
    }

    if (pathname.startsWith("/api/")) {
      try {
        await handleApi(req, res, pathname);
      } catch (error) {
        if (error instanceof ValidationError) {
          sendJson(res, 400, { error: error.message, code: "INVALID_INPUT" });
        } else if (error instanceof NotFoundError) {
          sendJson(res, 404, { error: error.message, code: "NOT_FOUND" });
        } else if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message, code: error.code });
        } else {
          console.error(`Unhandled API error: ${error?.message || "unknown error"}`);
          if (!res.headersSent) {
            sendJson(res, 500, { error: "Internal server error.", code: "INTERNAL" });
          } else {
            res.end();
          }
        }
      }
      return;
    }

    serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      console.error(`Request handling error: ${error?.message || "unknown error"}`);
      if (!res.headersSent) sendText(res, 500, "Internal server error.");
      else res.end();
    });
  });

  return { server, config, store, payments, merchant, payer };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const { server, config } = createSiteCalcServer();
    server.on("error", (error) => {
      console.error(`Server error: ${error.message}`);
      process.exitCode = 1;
    });
    server.listen(config.port, config.host, () => {
      console.log(`SiteCalc Pay listening on http://${config.host}:${config.port}`);
      console.log(`Merchant Fiber RPC: ${safeOrigin(config.merchantRpcUrl)}`);
      console.log(`Payer Fiber RPC:    ${safeOrigin(config.payerRpcUrl)}`);
      console.log(`Payment: ${PAYMENT_AMOUNT_CKB} CKB (${config.currency}, ${PAYMENT_AMOUNT_SHANNONS} shannons) · data: ${config.dataDir}`);
    });

    const shutdown = () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error(`Startup failed: ${error.message}`);
    process.exitCode = 1;
  }
}
