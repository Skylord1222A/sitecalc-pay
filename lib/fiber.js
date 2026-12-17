function truncate(text, max = 240) {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export class RpcError extends Error {
  constructor(message, { kind = "rpc", code = null, method = null, httpStatus = null } = {}) {
    super(message);
    this.name = "RpcError";
    this.kind = kind;
    this.code = code;
    this.method = method;
    this.httpStatus = httpStatus;
  }
}

export function normalizeHash(value) {
  if (typeof value !== "string") return null;
  let hash = value.trim().toLowerCase();
  if (!hash) return null;
  if (!hash.startsWith("0x")) hash = `0x${hash}`;
  return /^0x[0-9a-f]{64}$/.test(hash) ? hash : null;
}

export function toHexQuantity(value) {
  const amount = BigInt(value);
  if (amount < 0n) throw new RangeError("Quantity must not be negative.");
  return `0x${amount.toString(16)}`;
}

function normalizeEnum(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    for (const key of ["status", "state", "state_name", "name"]) {
      if (typeof value[key] === "string") return value[key];
    }
    const keys = Object.keys(value);
    if (keys.length === 1) return keys[0];
  }
  return null;
}

function parseAmount(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return String(Math.trunc(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^0x[0-9a-f]+$/i.test(trimmed)) return BigInt(trimmed).toString();
    if (/^\d+$/.test(trimmed)) return trimmed;
  }
  return null;
}

export function extractInvoiceAddress(result) {
  return typeof result?.invoice_address === "string" && result.invoice_address.trim()
    ? result.invoice_address.trim()
    : null;
}

export function extractPaymentHash(result) {
  const candidates = [
    result?.invoice?.data?.payment_hash,
    result?.invoice?.payment_hash,
    result?.payment_hash,
    result?.invoice?.data?.paymentHash,
  ];
  for (const candidate of candidates) {
    const hash = normalizeHash(candidate);
    if (hash) return hash;
  }
  return null;
}

export function parseInvoiceResult(result) {
  return {
    status: normalizeEnum(result?.status) ?? normalizeEnum(result?.invoice?.status),
    paymentHash: extractPaymentHash(result),
  };
}

export function parsePaymentResult(result) {
  return {
    status: normalizeEnum(result?.status),
    paymentHash: normalizeHash(result?.payment_hash),
    feeShannons: parseAmount(result?.fee),
    failedError: typeof result?.failed_error === "string" ? truncate(result.failed_error, 300) : null,
  };
}

export class FiberRpcClient {
  constructor({ url, name, timeoutMs = 3000, fetchImpl = globalThis.fetch }) {
    if (typeof fetchImpl !== "function") {
      throw new TypeError("A fetch implementation is required.");
    }
    this.url = url;
    this.name = name;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.nextId = 1;
  }

  async call(method, params = []) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const rpcId = this.nextId;
    this.nextId += 1;

    let response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new RpcError(`Fiber ${this.name} node: ${method} timed out after ${this.timeoutMs} ms.`, {
          kind: "timeout",
          method,
        });
      }
      const reason = error?.cause?.code || error?.code || error?.name || "network error";
      throw new RpcError(`Fiber ${this.name} node unreachable during ${method} (${reason}).`, {
        kind: "network",
        method,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new RpcError(`Fiber ${this.name} node returned HTTP ${response.status} for ${method}.`, {
        kind: "http",
        method,
        httpStatus: response.status,
      });
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new RpcError(`Fiber ${this.name} node returned invalid JSON for ${method}.`, {
        kind: "invalid_response",
        method,
      });
    }

    if (!payload || typeof payload !== "object") {
      throw new RpcError(`Fiber ${this.name} node returned an empty response for ${method}.`, {
        kind: "invalid_response",
        method,
      });
    }

    if (payload.error) {
      const code = payload.error.code ?? null;
      const detail = truncate(payload.error.message ?? "JSON-RPC error");
      const suffix = code === null ? "" : ` (code ${code})`;
      throw new RpcError(`Fiber ${this.name} node rejected ${method}: ${detail}${suffix}`, {
        kind: "rpc",
        code,
        method,
      });
    }

    if (!Object.prototype.hasOwnProperty.call(payload, "result")) {
      throw new RpcError(`Fiber ${this.name} node response for ${method} has no result.`, {
        kind: "invalid_response",
        method,
      });
    }

    return payload.result;
  }

  nodeInfo() {
    return this.call("node_info", []);
  }

  newInvoice({ amountShannons, currency, description, paymentPreimage, expirySeconds }) {
    return this.call("new_invoice", [
      {
        amount: toHexQuantity(amountShannons),
        currency,
        description,
        payment_preimage: paymentPreimage,
        expiry: toHexQuantity(expirySeconds),
        hash_algorithm: "sha256",
      },
    ]);
  }

  getInvoice(paymentHash) {
    return this.call("get_invoice", [{ payment_hash: paymentHash }]);
  }

  cancelInvoice(paymentHash) {
    return this.call("cancel_invoice", [{ payment_hash: paymentHash }]);
  }

  sendPayment(invoiceAddress) {
    return this.call("send_payment", [{ invoice: invoiceAddress }]);
  }

  getPayment(paymentHash) {
    return this.call("get_payment", [{ payment_hash: paymentHash }]);
  }
}
