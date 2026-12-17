import { createHash, randomBytes } from "node:crypto";
import {
  RpcError,
  extractInvoiceAddress,
  extractPaymentHash,
  parseInvoiceResult,
  parsePaymentResult,
} from "./fiber.js";

export const PAYMENT_AMOUNT_CKB = 1;
export const PAYMENT_AMOUNT_SHANNONS = "100000000";

export class NotFoundError extends Error {
  constructor(message = "Report not found.") {
    super(message);
    this.name = "NotFoundError";
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256Preimage(preimageHex) {
  return `0x${createHash("sha256").update(Buffer.from(preimageHex.slice(2), "hex")).digest("hex")}`;
}

export function freshPreimage() {
  return `0x${randomBytes(32).toString("hex")}`;
}

export function invoiceDescription(reportId) {
  return `SiteCalc Pay report ${reportId}`;
}

function isNotFoundError(error) {
  return error instanceof RpcError && /not found|does not exist|no such|unknown payment|unknown invoice/i.test(error.message);
}

export class PaymentService {
  constructor({ store, merchant, payer, config, now = () => new Date(), sleep = defaultSleep }) {
    this.store = store;
    this.merchant = merchant;
    this.payer = payer;
    this.config = config;
    this.now = now;
    this.sleep = sleep;
    this.locks = new Map();
  }

  paymentConfig() {
    return {
      amountCkb: PAYMENT_AMOUNT_CKB,
      amountShannons: PAYMENT_AMOUNT_SHANNONS,
      currency: this.config.currency,
    };
  }

  async withLock(reportId, fn) {
    const previous = this.locks.get(reportId) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(reportId, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(reportId) === tail) {
        this.locks.delete(reportId);
      }
    }
  }

  getReport(reportId) {
    return this.store.get(reportId);
  }

  currentAttempt(report) {
    if (!report || !Array.isArray(report.attempts) || report.attempts.length === 0) return null;
    if (report.currentAttemptId) {
      const found = report.attempts.find((attempt) => attempt.id === report.currentAttemptId);
      if (found) return found;
    }
    return report.attempts[report.attempts.length - 1] ?? null;
  }

  async health() {
    const [merchantResult, payerResult] = await Promise.allSettled([
      this.merchant.nodeInfo(),
      this.payer.nodeInfo(),
    ]);

    const describe = (name, result) => {
      if (result.status === "fulfilled") {
        const info = result.value && typeof result.value === "object" ? result.value : {};
        return {
          name,
          reachable: true,
          version: typeof info.version === "string" ? info.version : null,
          nodeName: typeof info.node_name === "string" ? info.node_name : null,
        };
      }
      const reason = result.reason;
      return {
        name,
        reachable: false,
        error: reason?.message ? String(reason.message) : "Node unreachable.",
      };
    };

    const merchant = describe("merchant", merchantResult);
    const payer = describe("payer", payerResult);
    const ok = merchant.reachable && payer.reachable;
    return {
      ok,
      status: ok ? "online" : "offline",
      checkedAt: this.now().toISOString(),
      nodes: { merchant, payer },
    };
  }

  serializeUnlocked(report) {
    const attempt = this.currentAttempt(report);
    const receipt = report.receipt;
    return {
      locked: false,
      report: {
        reportId: report.id,
        tool: report.tool,
        createdAt: report.createdAt,
        inputs: report.inputs,
        results: report.result,
        assumptions: report.assumptions,
        disclaimers: report.disclaimers,
        hash: report.hash,
        receipt,
      },
      payment: {
        status: "paid",
        paymentStatus: "Success",
        invoiceStatus: "Paid",
        paymentHash: receipt.paymentHash,
        invoiceAddress: attempt?.invoiceAddress ?? null,
        amountCkb: receipt.amountCkb,
        amountShannons: receipt.amountShannons,
        currency: receipt.currency,
        expiresAt: attempt?.expiresAt ?? null,
        paidAt: receipt.paidAt,
        feeShannons: attempt?.feeShannons ?? null,
      },
    };
  }

  serializeLocked(report, overrides = {}) {
    const attempt = this.currentAttempt(report);
    const payment = this.paymentConfig();

    let summary;
    if (!attempt) {
      summary = {
        status: "unpaid",
        paymentStatus: null,
        invoiceStatus: null,
        paymentHash: null,
        invoiceAddress: null,
        expiresAt: null,
        retryable: true,
        message: "Payment required to unlock this report.",
        warning: null,
      };
    } else {
      let status = attempt.status;
      let retryable = false;
      let message = attempt.message || "Waiting for payer payment Success and merchant invoice Paid.";
      if (status === "failed") {
        retryable = true;
        message = attempt.message || attempt.failureReason || attempt.sendError || "Payment failed.";
      } else if (status === "expired") {
        retryable = true;
        message = attempt.message || "Merchant invoice expired before payment completed.";
      } else if (status === "cancelled") {
        retryable = true;
        message = attempt.message || "Merchant invoice was cancelled before payment completed.";
      } else if (status === "inconsistent") {
        retryable = true;
        message = attempt.message || "Payment is inconsistent across the two nodes. Held locked for review.";
      } else if (status === "pending") {
        retryable = false;
      } else if (status === "paid") {
        status = "pending";
        retryable = false;
      }
      summary = {
        status,
        paymentStatus: attempt.paymentStatus ?? null,
        invoiceStatus: attempt.invoiceStatus ?? null,
        paymentHash: attempt.paymentHash,
        invoiceAddress: attempt.invoiceAddress,
        expiresAt: attempt.expiresAt,
        retryable,
        message,
        warning: attempt.rpcWarning || attempt.warning || null,
        feeShannons: attempt.feeShannons ?? null,
      };
    }

    Object.assign(summary, payment, overrides);

    return {
      locked: true,
      reportId: report.id,
      tool: report.tool,
      preview: report.preview,
      hash: report.hash,
      createdAt: report.createdAt,
      payment: summary,
    };
  }

  describe(report) {
    return report.status === "unlocked" ? this.serializeUnlocked(report) : this.serializeLocked(report);
  }

  lockedErrorBody(reportId, overrides) {
    const report = this.store.get(reportId);
    if (!report) throw new NotFoundError();
    return this.serializeLocked(report, overrides);
  }

  async ensureAttemptLocked(reportId) {
    const report = this.store.get(reportId);
    if (!report) throw new NotFoundError();
    if (report.status === "unlocked") return { kind: "unlocked" };

    const health = await this.health();
    if (!health.ok) return { kind: "offline", health };

    const attempt = this.currentAttempt(report);
    if (attempt) {
      if (attempt.status === "pending" || attempt.status === "inconsistent") {
        return { kind: "drive", attemptId: attempt.id, health };
      }

      let invoiceStatus;
      try {
        const rawInvoice = await this.merchant.getInvoice(attempt.paymentHash);
        const parsed = parseInvoiceResult(rawInvoice);
        if (parsed.paymentHash && parsed.paymentHash !== attempt.paymentHash) {
          throw new RpcError("Merchant node returned a mismatched payment hash for the previous invoice.", {
            kind: "invalid_response",
            method: "get_invoice",
          });
        }
        invoiceStatus = parsed.status;
      } catch (error) {
        return {
          kind: "error",
          httpStatus: 402,
          status: "failed",
          message: `Could not verify the previous invoice before retrying: ${error.message}`,
          retryable: true,
          health,
        };
      }

      if (invoiceStatus === "Paid" || invoiceStatus === "Received") {
        return { kind: "drive", attemptId: attempt.id, health };
      }

      if (invoiceStatus === "Open") {
        let cancelled = false;
        let cancelFailure = null;
        try {
          const cancelRaw = await this.merchant.cancelInvoice(attempt.paymentHash);
          const cancelInfo = parseInvoiceResult(cancelRaw);
          if (cancelInfo.status === "Cancelled" || cancelInfo.status === "Expired") {
            cancelled = true;
          } else {
            cancelFailure = `cancel_invoice returned status ${String(cancelInfo.status)}`;
          }
        } catch (error) {
          cancelFailure = error.message;
        }

        if (!cancelled) {
          try {
            const recheckRaw = await this.merchant.getInvoice(attempt.paymentHash);
            const recheck = parseInvoiceResult(recheckRaw);
            if (recheck.status === "Paid" || recheck.status === "Received") {
              return { kind: "drive", attemptId: attempt.id, health };
            }
            if (recheck.status === "Cancelled" || recheck.status === "Expired") {
              cancelled = true;
            } else {
              return {
                kind: "error",
                httpStatus: 402,
                status: "failed",
                message: `Previous invoice is still ${recheck.status || "open"} and could not be cancelled (${cancelFailure}). No new invoice was created, to avoid a double charge. Retry after it expires.`,
                retryable: true,
                health,
              };
            }
          } catch (error) {
            return {
              kind: "error",
              httpStatus: 402,
              status: "failed",
              message: `Previous invoice could not be cancelled (${cancelFailure}) or re-checked (${error.message}). No new invoice was created, to avoid a double charge.`,
              retryable: true,
              health,
            };
          }
        }
      } else if (invoiceStatus !== "Expired" && invoiceStatus !== "Cancelled") {
        return {
          kind: "error",
          httpStatus: 402,
          status: "failed",
          message: `Previous invoice returned an unrecognized status (${String(invoiceStatus)}). No new invoice was created.`,
          retryable: true,
          health,
        };
      }

      attempt.supersededAt = this.now().toISOString();
    }

    return this.createAndSendLocked(reportId, health);
  }

  async createAndSendLocked(reportId, health) {
    const report = this.store.get(reportId);
    let preimage = null;
    let paymentHash = null;
    let invoiceAddress = null;

    try {
      preimage = freshPreimage();
      paymentHash = sha256Preimage(preimage);
      const rawInvoice = await this.merchant.newInvoice({
        amountShannons: PAYMENT_AMOUNT_SHANNONS,
        currency: this.config.currency,
        description: invoiceDescription(report.id),
        paymentPreimage: preimage,
        expirySeconds: this.config.invoiceExpirySeconds,
      });
      invoiceAddress = extractInvoiceAddress(rawInvoice);
      const returnedHash = extractPaymentHash(rawInvoice);
      if (!invoiceAddress) {
        throw new RpcError("Merchant node did not return an invoice address.", {
          kind: "invalid_response",
          method: "new_invoice",
        });
      }
      if (returnedHash !== paymentHash) {
        throw new RpcError("Merchant node returned a payment hash that does not match the fresh preimage.", {
          kind: "invalid_response",
          method: "new_invoice",
        });
      }
    } catch (error) {
      preimage = null;
      return {
        kind: "error",
        httpStatus: 402,
        status: "failed",
        message: `Could not create merchant invoice: ${error.message}`,
        retryable: true,
        health,
      };
    }

    preimage = null;
    const baseTime = this.now();
    const createdAt = baseTime.toISOString();
    const expiresAt = new Date(baseTime.getTime() + this.config.invoiceExpirySeconds * 1000).toISOString();
    const attempt = {
      id: `att-${randomBytes(6).toString("hex")}`,
      paymentHash,
      invoiceAddress,
      description: invoiceDescription(report.id),
      amountCkb: PAYMENT_AMOUNT_CKB,
      amountShannons: PAYMENT_AMOUNT_SHANNONS,
      currency: this.config.currency,
      createdAt,
      updatedAt: createdAt,
      expiresAt,
      status: "pending",
      paymentStatus: null,
      invoiceStatus: null,
      failureReason: null,
      sendError: null,
      warning: null,
      rpcWarning: null,
      feeShannons: null,
      message: "Invoice created; asking the payer node to send payment.",
    };

    report.attempts.push(attempt);
    report.currentAttemptId = attempt.id;
    report.lastError = null;
    this.store.persist();

    try {
      const sendRaw = await this.payer.sendPayment(invoiceAddress);
      const parsed = parsePaymentResult(sendRaw);
      if (parsed.paymentHash && parsed.paymentHash !== paymentHash) {
        throw new RpcError("Payer node returned a different payment hash than the merchant invoice.", {
          kind: "invalid_response",
          method: "send_payment",
        });
      }
      if (parsed.status) attempt.paymentStatus = parsed.status;
      if (parsed.feeShannons !== null) attempt.feeShannons = parsed.feeShannons;
      if (parsed.failedError) attempt.failureReason = parsed.failedError;
      attempt.updatedAt = this.now().toISOString();
      attempt.message = "Payment submitted; waiting for payer payment Success and merchant invoice Paid.";
    } catch (error) {
      attempt.updatedAt = this.now().toISOString();
      if (error instanceof RpcError && error.kind === "rpc") {
        attempt.status = "failed";
        attempt.paymentStatus = "SendError";
        attempt.sendError = error.message;
        attempt.message = `Payer node rejected send_payment: ${error.message}`;
        attempt.failureReason = attempt.message;
      } else {
        attempt.status = "pending";
        attempt.sendError = error.message;
        attempt.warning = `Payer send_payment result was ambiguous (${error.message}); polling both nodes before any retry.`;
        attempt.message = attempt.warning;
      }
    }

    this.store.persist();
    return { kind: "drive", attemptId: attempt.id, health };
  }

  unlockLocked(report, attempt) {
    const paidAt = this.now().toISOString();
    attempt.status = "paid";
    attempt.paymentStatus = "Success";
    attempt.invoiceStatus = "Paid";
    attempt.failureReason = null;
    attempt.message = "Payment verified: payer payment Success and merchant invoice Paid.";
    attempt.updatedAt = paidAt;
    report.status = "unlocked";
    report.unlockedAt = paidAt;
    report.receipt = {
      reportId: report.id,
      reportHash: report.hash,
      paymentHash: attempt.paymentHash,
      amountCkb: PAYMENT_AMOUNT_CKB,
      amountShannons: PAYMENT_AMOUNT_SHANNONS,
      currency: this.config.currency,
      paidAt,
      tool: report.tool,
      reportDate: report.createdAt,
      paymentStatus: "Success",
      invoiceStatus: "Paid",
    };
    this.store.persist();
    return this.serializeUnlocked(report);
  }

  async pollOnceLocked(reportId, attemptId) {
    const report = this.store.get(reportId);
    if (!report) throw new NotFoundError();
    if (report.status === "unlocked") {
      return { final: true, httpStatus: 200, body: this.serializeUnlocked(report) };
    }

    const attempt = report.attempts.find((entry) => entry.id === attemptId);
    if (!attempt) {
      return { final: true, httpStatus: 402, body: this.serializeLocked(report) };
    }

    const [paymentResult, invoiceResult] = await Promise.allSettled([
      this.payer.getPayment(attempt.paymentHash),
      this.merchant.getInvoice(attempt.paymentHash),
    ]);

    const problems = [];

    if (paymentResult.status === "fulfilled") {
      const parsed = parsePaymentResult(paymentResult.value);
      if (parsed.paymentHash && parsed.paymentHash !== attempt.paymentHash) {
        problems.push("Payer node returned a payment hash that does not match this report.");
      } else {
        if (parsed.status) attempt.paymentStatus = parsed.status;
        if (parsed.feeShannons !== null) attempt.feeShannons = parsed.feeShannons;
        if (parsed.failedError) attempt.failureReason = parsed.failedError;
      }
    } else if (!isNotFoundError(paymentResult.reason)) {
      problems.push(paymentResult.reason?.message || "Payer status lookup failed.");
    }

    if (invoiceResult.status === "fulfilled") {
      const parsed = parseInvoiceResult(invoiceResult.value);
      if (parsed.paymentHash && parsed.paymentHash !== attempt.paymentHash) {
        problems.push("Merchant node returned a payment hash that does not match this report.");
      } else if (parsed.status) {
        attempt.invoiceStatus = parsed.status;
      } else {
        problems.push("Merchant invoice status was missing from the response.");
      }
    } else if (!isNotFoundError(invoiceResult.reason)) {
      problems.push(invoiceResult.reason?.message || "Merchant invoice lookup failed.");
    }

    attempt.updatedAt = this.now().toISOString();
    attempt.rpcWarning = problems.length > 0 ? problems.join(" ") : null;

    const payStatus = attempt.paymentStatus;
    const invStatus = attempt.invoiceStatus;

    // Unlock requires both confirmations: payer payment Success AND merchant invoice Paid.
    if (payStatus === "Success" && invStatus === "Paid") {
      const body = this.unlockLocked(report, attempt);
      return { final: true, httpStatus: 200, body };
    }

    let terminal = false;
    let message;

    if (invStatus === "Expired" || invStatus === "Cancelled") {
      if (payStatus === "Success") {
        terminal = true;
        attempt.status = "inconsistent";
        message = `Payer reports Success but merchant invoice is ${invStatus}. Held locked for review; no new invoice will be created.`;
      } else {
        terminal = true;
        attempt.status = invStatus === "Expired" ? "expired" : "cancelled";
        message = invStatus === "Expired"
          ? "Merchant invoice expired before payment completed. No report was unlocked."
          : "Merchant invoice was cancelled before payment completed. No report was unlocked.";
      }
    } else if (payStatus === "Failed") {
      if (invStatus === "Paid" || invStatus === "Received") {
        terminal = true;
        attempt.status = "inconsistent";
        message = `Payer reports Failed while merchant invoice is ${invStatus}. Held locked; retry only re-checks this same invoice and never charges it again.`;
      } else {
        terminal = true;
        attempt.status = "failed";
        message = attempt.failureReason || attempt.sendError || "Payer payment failed. No report was unlocked.";
      }
    } else if (payStatus === "SendError") {
      terminal = true;
      attempt.status = "failed";
      message = attempt.sendError || "Payer node rejected send_payment. No report was unlocked.";
    } else if (payStatus === "Success") {
      attempt.status = "pending";
      message = invStatus === "Paid"
        ? "Payment verified."
        : "Payer reports Success; waiting for merchant invoice to become Paid.";
    } else if (invStatus === "Paid") {
      attempt.status = "pending";
      message = "Merchant invoice is Paid; waiting for payer payment status to become Success.";
    } else {
      attempt.status = "pending";
      message = problems.length > 0
        ? `Waiting for payment confirmation. Status check problem: ${problems.join(" ")}`
        : "Waiting for payer payment Success and merchant invoice Paid.";
    }

    attempt.message = message;
    this.store.persist();

    if (terminal) {
      return {
        final: true,
        httpStatus: 402,
        body: this.serializeLocked(report, {
          status: attempt.status,
          message,
          retryable: true,
          warning: attempt.rpcWarning,
        }),
      };
    }

    return {
      final: false,
      httpStatus: 202,
      body: this.serializeLocked(report, {
        status: "pending",
        message,
        retryable: false,
        warning: attempt.rpcWarning,
      }),
    };
  }

  async driveAttempt(reportId, attemptId, waitMs) {
    const deadline = Date.now() + Math.max(0, waitMs);
    let snapshot;
    while (true) {
      snapshot = await this.withLock(reportId, () => this.pollOnceLocked(reportId, attemptId));
      if (snapshot.final) return snapshot;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return snapshot;
      await this.sleep(Math.min(this.config.pollIntervalMs, remaining));
    }
  }

  async unlock(reportId) {
    const start = await this.withLock(reportId, () => this.ensureAttemptLocked(reportId));

    if (start.kind === "unlocked") {
      const report = this.store.get(reportId);
      return { httpStatus: 200, body: this.serializeUnlocked(report) };
    }

    if (start.kind === "offline") {
      return {
        httpStatus: 503,
        body: {
          ...this.lockedErrorBody(reportId, {
            status: "offline",
            message: "Fiber nodes are offline. Unlock is unavailable until both the merchant and payer nodes respond.",
            retryable: true,
            warning: null,
          }),
          health: start.health,
        },
      };
    }

    if (start.kind === "error") {
      const body = this.lockedErrorBody(reportId, {
        status: start.status,
        message: start.message,
        retryable: start.retryable,
        warning: null,
      });
      return { httpStatus: start.httpStatus, body: { ...body, health: start.health } };
    }

    return this.driveAttempt(reportId, start.attemptId, this.config.unlockWaitMs);
  }

  async poll(reportId) {
    const report = this.store.get(reportId);
    if (!report) throw new NotFoundError();
    if (report.status === "unlocked") {
      return { httpStatus: 200, body: this.serializeUnlocked(report) };
    }
    const attempt = this.currentAttempt(report);
    if (!attempt) {
      return { httpStatus: 402, body: this.serializeLocked(report) };
    }
    return this.driveAttempt(reportId, attempt.id, 0);
  }
}
