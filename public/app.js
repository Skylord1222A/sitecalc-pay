import {
  ACCESSORIES,
  BOQ_TEMPLATES,
  CURRENCIES,
  DEFAULT_SLAB_INPUTS,
  MAX_BOQ_ROWS,
  canonicalStringify,
  formatMoney,
  normalizeBoqInputs,
  normalizeSlabInputs,
  previewBoq,
  previewSlab,
} from "/calc.js";
import { byId, el, prefersReducedMotion, svgIcon } from "/dom.js";
import {
  buildBoqCsv,
  buildSlabCsv,
  csvFilename,
  downloadCsv,
  formatDateTime,
  formatQty,
  historyTitle,
  renderBoqReport,
  renderReceipt,
  renderSlabReport,
  toolName,
} from "/reports.js";

const STORAGE_KEYS = {
  rates: "sitecalc.rates.v1",
  slabDraft: "sitecalc.slabDraft.v1",
  boqDraft: "sitecalc.boqDraft.v1",
  accessoriesDraft: "sitecalc.accessoriesDraft.v1",
  accessoriesByReport: "sitecalc.accessoriesByReport.v1",
  history: "sitecalc.history.v1",
  active: "sitecalc.active.v1",
  activeTab: "sitecalc.activeTab.v1",
};

const POLL_INTERVAL_MS = 2000;
const MAX_HISTORY_ENTRIES = 50;
const REPORT_ID_PATTERN = /^SC-\d{8}-[A-F0-9]{8}$/;
const TOOLS = ["slab", "boq"];

const DEFAULT_BOQ_DRAFT = {
  contingencyPct: 10,
  currency: "NGN",
  rows: [
    { item: "Cement, 50 kg bags", unit: "bags", qty: 20, unitPrice: 9500 },
    { item: "Sharp sand", unit: "m³", qty: 3, unitPrice: 25000 },
  ],
};

const PAYMENT_BADGES = {
  unpaid: { text: "Unpaid", tone: "neutral" },
  pending: { text: "Awaiting confirmation", tone: "info" },
  failed: { text: "Payment failed", tone: "danger" },
  expired: { text: "Invoice expired", tone: "warn" },
  cancelled: { text: "Invoice cancelled", tone: "warn" },
  inconsistent: { text: "Needs review", tone: "danger" },
  offline: { text: "Nodes offline", tone: "danger" },
  paid: { text: "Paid · unlocked", tone: "success" },
};

const state = {
  tab: "slab",
  config: { amountCkb: 1, amountShannons: "100000000", currency: "Fibt" },
  health: null,
  slabAccessoriesDraft: { bindingWire: false, brcMesh: false, dpm: false, nails: false },
  accessoriesByReport: {},
  sessions: { slab: null, boq: null },
  previews: { slab: null, boq: null },
  showErrors: { slab: false, boq: false },
  busy: { slab: null, boq: null },
  timers: { slab: null, boq: null },
  renderedKeys: { slab: null, boq: null },
  payErrors: { slab: null, boq: null },
  boq: { rows: [], nextId: 1 },
  history: [],
  historyBusy: new Set(),
};

/* ---------- Small helpers ---------- */

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cap(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function storageGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function storageSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function storageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

let toastTimer = null;
function showToast(message, kind = "info") {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.toggle("is-error", kind === "error");
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 4400);
}

function run(promise) {
  Promise.resolve(promise).catch((error) => {
    console.error(error);
    showToast("Something went wrong. Please retry.", "error");
  });
}

async function apiJson(path, { method = "GET", body } = {}) {
  const options = { method, cache: "no-store", headers: { Accept: "application/json" } };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  let data = null;
  let parseError = false;
  try {
    data = await response.json();
  } catch {
    parseError = true;
  }
  return { status: response.status, ok: response.ok, body: data, parseError };
}

function serverMessage(result, fallback) {
  const body = result?.body;
  if (isPlainObject(body)) {
    if (typeof body.error === "string") return body.error;
    if (typeof body.message === "string") return body.message;
    if (typeof body.payment?.message === "string") return body.payment.message;
  }
  return fallback;
}

/* ---------- Health ---------- */

function healthSummary(health) {
  if (!health) return "Fiber node status unknown.";
  if (health.serverUnreachable) return "SiteCalc Pay server unreachable — Fiber node status unknown.";
  const nodes = health.nodes || {};
  if (health.ok) {
    const versions = [nodes.merchant?.version, nodes.payer?.version].filter(
      (value) => typeof value === "string" && value.length > 0,
    );
    return `Merchant and payer Fiber nodes reachable${versions.length ? ` · Fiber ${versions[0]}` : ""}`;
  }
  const offline = ["merchant", "payer"].filter((name) => !nodes[name]?.reachable);
  if (offline.length === 0) return "Fiber nodes are not ready.";
  return `${offline.map(cap).join(" and ")} Fiber node${offline.length === 1 ? "" : "s"} unreachable — unlock unavailable.`;
}

function applyHealth(health) {
  state.health = health;
  const chip = byId("health-chip");
  const label = byId("health-label");
  chip.classList.remove("is-checking", "is-online", "is-offline");
  if (!health) {
    chip.classList.add("is-offline");
    label.textContent = "Fiber status unavailable";
    chip.title = "Fiber node status is unknown.";
  } else if (health.ok) {
    chip.classList.add("is-online");
    label.textContent = "Fiber nodes online";
    chip.title = healthSummary(health);
  } else if (health.serverUnreachable) {
    chip.classList.add("is-offline");
    label.textContent = "Server unreachable";
    chip.title = healthSummary(health);
  } else {
    chip.classList.add("is-offline");
    const nodes = health.nodes || {};
    const offline = ["merchant", "payer"].filter((name) => !nodes[name]?.reachable);
    label.textContent =
      offline.length >= 2 ? "Fiber nodes offline" : `${cap(offline[0] || "fiber")} node offline`;
    chip.title = healthSummary(health);
  }

  for (const tool of TOOLS) {
    const line = document.querySelector(`.js-node-health[data-tool="${tool}"]`);
    if (!line) continue;
    line.classList.remove("is-checking", "is-online", "is-offline");
    if (!health || !health.ok) {
      line.classList.add("is-offline");
      line.textContent =
        health && health.serverUnreachable
          ? "SiteCalc Pay server did not respond — Fiber node status unknown."
          : healthSummary(health);
    } else {
      line.classList.add("is-online");
      line.textContent = healthSummary(health);
    }
  }
  for (const tool of TOOLS) {
    const payHealth = byId(`${tool}-pay-health`);
    const session = state.sessions[tool];
    if (session && session.locked && session.payment?.status === "offline") {
      payHealth.hidden = false;
      payHealth.textContent = healthSummary(health);
    } else {
      payHealth.hidden = true;
      payHealth.textContent = "";
    }
  }
}

async function refreshHealth({ silent = false } = {}) {
  const chip = byId("health-chip");
  if (!silent) {
    chip.classList.remove("is-online", "is-offline");
    chip.classList.add("is-checking");
    byId("health-label").textContent = "Checking Fiber nodes…";
  }
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!isPlainObject(body) || typeof body.ok !== "boolean") throw new Error("Unexpected health response.");
    applyHealth(body);
    return body;
  } catch {
    const offline = {
      ok: false,
      status: "offline",
      serverUnreachable: true,
      checkedAt: null,
      nodes: {
        merchant: { name: "merchant", reachable: false },
        payer: { name: "payer", reachable: false },
      },
    };
    applyHealth(offline);
    return offline;
  }
}

/* ---------- Server config ---------- */

async function loadServerConfig() {
  try {
    const result = await apiJson("/api/config", { method: "GET" });
    if (result.status !== 200 || !isPlainObject(result.body) || !isPlainObject(result.body.payment)) return;
    state.config = {
      amountCkb: Number(result.body.payment.amountCkb) || 1,
      amountShannons: typeof result.body.payment.amountShannons === "string" ? result.body.payment.amountShannons : "100000000",
      currency: typeof result.body.payment.currency === "string" ? result.body.payment.currency : "Fibt",
    };
    applyPaymentConfigToUi();
  } catch {
    /* defaults already reflect the documented 1 CKB / Fibt setup */
  }
}

function applyPaymentConfigToUi() {
  const { amountCkb, currency } = state.config;
  for (const tool of TOOLS) {
    const amountEl = byId(`${tool}-pay-amount`);
    amountEl.replaceChildren(
      document.createTextNode(`${amountCkb} CKB `),
      el("span", {}, `· ${currency}`),
    );
    renderPaymentUi(tool);
  }
}

/* ---------- Tabs ---------- */

function switchTab(tool, { focus = false } = {}) {
  if (tool !== "slab" && tool !== "boq") return;
  state.tab = tool;
  try {
    localStorage.setItem(STORAGE_KEYS.activeTab, tool);
  } catch {
    /* storage unavailable */
  }
  for (const name of TOOLS) {
    const tab = byId(`tab-${name}`);
    const panel = byId(`panel-${name}`);
    const active = name === tool;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
    if (active && focus) tab.focus();
  }
}

function initTabs() {
  const order = ["slab", "boq"];
  order.forEach((tool) => {
    const tab = byId(`tab-${tool}`);
    tab.addEventListener("click", () => switchTab(tool));
    tab.addEventListener("keydown", (event) => {
      const currentIndex = order.indexOf(state.tab);
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = order[(currentIndex + 1) % order.length];
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = order[(currentIndex - 1 + order.length) % order.length];
      else if (event.key === "Home") next = order[0];
      else if (event.key === "End") next = order[order.length - 1];
      if (next) {
        event.preventDefault();
        switchTab(next, { focus: true });
      }
    });
  });
  let savedTab = null;
  try {
    savedTab = localStorage.getItem(STORAGE_KEYS.activeTab);
  } catch {
    savedTab = null;
  }
  switchTab(savedTab === "boq" ? "boq" : "slab");
}

/* ---------- Form error helpers ---------- */

function clearInvalid(root) {
  for (const node of root.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute("aria-invalid");
}

function hideFormError(tool) {
  const errorEl = byId(`${tool}-form-error`);
  errorEl.hidden = true;
  errorEl.textContent = "";
  clearInvalid(tool === "slab" ? byId("slab-form") : byId("boq-form-card"));
  state.showErrors[tool] = false;
}

function focusFirstInvalid(tool) {
  const root = tool === "slab" ? byId("slab-form") : byId("boq-form-card");
  const errorEl = byId(`${tool}-form-error`);
  if (!errorEl.hidden) {
    errorEl.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  }
  const invalid = root.querySelector('[aria-invalid="true"]');
  if (invalid) invalid.focus({ preventScroll: true });
}

/* ---------- Slab form ---------- */

const SLAB_FIELD_RULES = [
  ["length", "slab-length"],
  ["width", "slab-width"],
  ["thickness", "slab-thickness"],
  ["mix preset", "slab-mix"],
  ["cement parts", "slab-ratio-cement"],
  ["sand parts", "slab-ratio-sand"],
  ["aggregate parts", "slab-ratio-aggregate"],
  ["wastage", "slab-wastage"],
  ["bag size", "slab-bag-size"],
  ["water/cement", "slab-wc"],
  ["cement density", "slab-density"],
  ["truck size", "slab-truck"],
  ["cement price", "slab-rate-cement"],
  ["sand price", "slab-rate-sand"],
  ["granite price", "slab-rate-granite"],
  ["currency", "slab-currency"],
];

function setSelectValue(id, value, fallback) {
  const select = byId(id);
  const text = value === undefined || value === null ? "" : String(value);
  const hasOption = Array.from(select.options).some((option) => option.value === text);
  select.value = hasOption ? text : fallback;
}

function populateCurrencies(select, selected) {
  const codes = CURRENCIES.map((currency) => currency.code);
  const wanted = typeof selected === "string" ? selected.toUpperCase() : "";
  if (wanted && !codes.includes(wanted)) codes.push(wanted);
  select.replaceChildren();
  for (const code of codes) {
    const meta = CURRENCIES.find((currency) => currency.code === code);
    select.append(el("option", { value: code }, meta ? `${code} — ${meta.name}` : code));
  }
  select.value = wanted && codes.includes(wanted) ? wanted : codes[0];
}

function loadSavedRates() {
  const defaults = {
    currency: DEFAULT_SLAB_INPUTS.currency,
    cementPerBag: DEFAULT_SLAB_INPUTS.rates.cementPerBag,
    sandPerM3: DEFAULT_SLAB_INPUTS.rates.sandPerM3,
    granitePerM3: DEFAULT_SLAB_INPUTS.rates.granitePerM3,
  };
  const saved = storageGet(STORAGE_KEYS.rates, null);
  if (!isPlainObject(saved)) return defaults;
  const numeric = (value, fallback) => {
    const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    return typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 1e9 ? number : fallback;
  };
  const currency =
    typeof saved.currency === "string" && /^[A-Za-z]{3}$/.test(saved.currency.trim())
      ? saved.currency.trim().toUpperCase()
      : defaults.currency;
  return {
    currency,
    cementPerBag: numeric(saved.cementPerBag, defaults.cementPerBag),
    sandPerM3: numeric(saved.sandPerM3, defaults.sandPerM3),
    granitePerM3: numeric(saved.granitePerM3, defaults.granitePerM3),
  };
}

function readSlabRaw() {
  return {
    lengthM: byId("slab-length").value,
    widthM: byId("slab-width").value,
    thicknessM: byId("slab-thickness").value,
    mixPreset: byId("slab-mix").value,
    ratio: {
      cement: byId("slab-ratio-cement").value,
      sand: byId("slab-ratio-sand").value,
      aggregate: byId("slab-ratio-aggregate").value,
    },
    wastagePct: byId("slab-wastage").value,
    bagSizeKg: byId("slab-bag-size").value,
    waterCementRatio: byId("slab-wc").value,
    cementDensityKgM3: byId("slab-density").value,
    truckSizeTonnes: byId("slab-truck").value,
    currency: byId("slab-currency").value,
    rates: {
      cementPerBag: byId("slab-rate-cement").value,
      sandPerM3: byId("slab-rate-sand").value,
      granitePerM3: byId("slab-rate-granite").value,
    },
  };
}

function fillSlabForm(inputs) {
  const setValue = (id, value) => {
    byId(id).value = value === undefined || value === null ? "" : String(value);
  };
  setValue("slab-length", inputs.lengthM);
  setValue("slab-width", inputs.widthM);
  setValue("slab-thickness", inputs.thicknessM);
  setValue("slab-ratio-cement", inputs.ratio?.cement ?? DEFAULT_SLAB_INPUTS.ratio.cement);
  setValue("slab-ratio-sand", inputs.ratio?.sand ?? DEFAULT_SLAB_INPUTS.ratio.sand);
  setValue("slab-ratio-aggregate", inputs.ratio?.aggregate ?? DEFAULT_SLAB_INPUTS.ratio.aggregate);
  setValue("slab-wastage", inputs.wastagePct);
  setValue("slab-bag-size", inputs.bagSizeKg);
  setValue("slab-wc", inputs.waterCementRatio);
  setValue("slab-density", inputs.cementDensityKgM3);
  setValue("slab-rate-cement", inputs.rates?.cementPerBag);
  setValue("slab-rate-sand", inputs.rates?.sandPerM3);
  setValue("slab-rate-granite", inputs.rates?.granitePerM3);
  setSelectValue("slab-mix", inputs.mixPreset, "1:2:4");
  setSelectValue("slab-truck", inputs.truckSizeTonnes, "20");
  const currencySelect = byId("slab-currency");
  const currency = typeof inputs.currency === "string" ? inputs.currency.toUpperCase() : "NGN";
  currencySelect.value = Array.from(currencySelect.options).some((option) => option.value === currency)
    ? currency
    : "NGN";
  syncCustomRatio();
}

function syncCustomRatio() {
  byId("slab-custom-ratio").hidden = byId("slab-mix").value !== "custom";
}

function saveSlabDraft() {
  const raw = readSlabRaw();
  storageSet(STORAGE_KEYS.slabDraft, {
    lengthM: raw.lengthM,
    widthM: raw.widthM,
    thicknessM: raw.thicknessM,
    mixPreset: raw.mixPreset,
    ratio: raw.ratio,
    wastagePct: raw.wastagePct,
    bagSizeKg: raw.bagSizeKg,
    waterCementRatio: raw.waterCementRatio,
    cementDensityKgM3: raw.cementDensityKgM3,
    truckSizeTonnes: raw.truckSizeTonnes,
  });
}

function saveRatesFromForm() {
  const raw = readSlabRaw();
  storageSet(STORAGE_KEYS.rates, {
    currency: raw.currency,
    cementPerBag: raw.rates.cementPerBag,
    sandPerM3: raw.rates.sandPerM3,
    granitePerM3: raw.rates.granitePerM3,
  });
}

function initSlabForm() {
  const savedRates = loadSavedRates();
  const merged = {
    ...clone(DEFAULT_SLAB_INPUTS),
    ratio: clone(DEFAULT_SLAB_INPUTS.ratio),
    currency: savedRates.currency,
    rates: {
      cementPerBag: savedRates.cementPerBag,
      sandPerM3: savedRates.sandPerM3,
      granitePerM3: savedRates.granitePerM3,
    },
  };
  const savedDraft = storageGet(STORAGE_KEYS.slabDraft, null);
  if (isPlainObject(savedDraft)) {
    for (const key of [
      "lengthM",
      "widthM",
      "thicknessM",
      "wastagePct",
      "bagSizeKg",
      "waterCementRatio",
      "cementDensityKgM3",
    ]) {
      const value = savedDraft[key];
      if (value !== undefined && value !== null && value !== "") merged[key] = value;
    }
    if (["1:1.5:3", "1:2:4", "1:3:6", "custom"].includes(savedDraft.mixPreset)) merged.mixPreset = savedDraft.mixPreset;
    if (["10", "20", "30"].includes(String(savedDraft.truckSizeTonnes ?? ""))) {
      merged.truckSizeTonnes = savedDraft.truckSizeTonnes;
    }
    if (isPlainObject(savedDraft.ratio)) {
      for (const part of ["cement", "sand", "aggregate"]) {
        const value = savedDraft.ratio[part];
        if (value !== undefined && value !== null && value !== "") merged.ratio[part] = value;
      }
    }
  }
  populateCurrencies(byId("slab-currency"), merged.currency);
  fillSlabForm(merged);

  const savedAccessories = storageGet(STORAGE_KEYS.accessoriesDraft, null);
  for (const accessory of ACCESSORIES) {
    state.slabAccessoriesDraft[accessory.id] = Boolean(isPlainObject(savedAccessories) && savedAccessories[accessory.id]);
  }
  for (const checkbox of byId("slab-accessories-form").querySelectorAll('input[type="checkbox"]')) {
    checkbox.checked = Boolean(state.slabAccessoriesDraft[checkbox.dataset.accessory]);
  }
}

function resetSlabRates() {
  populateCurrencies(byId("slab-currency"), DEFAULT_SLAB_INPUTS.currency);
  byId("slab-rate-cement").value = String(DEFAULT_SLAB_INPUTS.rates.cementPerBag);
  byId("slab-rate-sand").value = String(DEFAULT_SLAB_INPUTS.rates.sandPerM3);
  byId("slab-rate-granite").value = String(DEFAULT_SLAB_INPUTS.rates.granitePerM3);
  saveRatesFromForm();
  onSlabChanged();
  showToast("Unit rates reset to the built-in sample defaults.");
}

function setSlabPreview(preview, inputs) {
  const valueEl = byId("slab-preview-value");
  const subEl = byId("slab-preview-sub");
  const stickyVal = byId("slab-sticky-value");
  if (!preview) {
    valueEl.textContent = "—";
    subEl.textContent = "Complete or correct the inputs to update the free preview.";
    stickyVal.textContent = "—";
    return;
  }
  valueEl.textContent = `${preview.wetVolumeText} m³`;
  stickyVal.textContent = `${preview.wetVolumeText} m³`;
  subEl.textContent = `${formatQty(inputs.lengthM)} × ${formatQty(inputs.widthM)} × ${formatQty(inputs.thicknessM)} m · mix ${preview.mixLabel} · ${formatQty(inputs.wastagePct)}% wastage`;
}

function renderSlabErrors(message) {
  const errorEl = byId("slab-form-error");
  errorEl.textContent = message;
  errorEl.hidden = false;
  clearInvalid(byId("slab-form"));
  const lower = message.toLowerCase();
  const rule = SLAB_FIELD_RULES.find(([needle]) => lower.includes(needle));
  if (rule) {
    const field = byId(rule[1]);
    if (field) field.setAttribute("aria-invalid", "true");
  }
}

function refreshSlab() {
  let inputs;
  try {
    inputs = normalizeSlabInputs(readSlabRaw());
    const preview = previewSlab(inputs);
    state.previews.slab = { inputs, preview };
    setSlabPreview(preview, inputs);
    hideFormError("slab");
    return true;
  } catch (error) {
    state.previews.slab = null;
    setSlabPreview(null, null);
    if (state.showErrors.slab) renderSlabErrors(error?.message || "Check the slab inputs.");
    else clearInvalid(byId("slab-form"));
    return false;
  }
}

function onSlabChanged() {
  refreshSlab();
  renderPaymentUi("slab");
  updateStaleBanner("slab");
}

/* ---------- BOQ editor ---------- */

function nextRowId() {
  const id = `row-${state.boq.nextId}`;
  state.boq.nextId += 1;
  return id;
}

function initBoqForm() {
  const saved = storageGet(STORAGE_KEYS.boqDraft, null);
  const draft =
    isPlainObject(saved) && Array.isArray(saved.rows) && saved.rows.length > 0 ? saved : clone(DEFAULT_BOQ_DRAFT);
  state.boq.nextId = 1;
  state.boq.rows = draft.rows.slice(0, MAX_BOQ_ROWS).map((row) => ({
    id: nextRowId(),
    item: row?.item ?? "",
    unit: row?.unit ?? "",
    qty: row?.qty ?? "",
    unitPrice: row?.unitPrice ?? "",
  }));
  if (state.boq.rows.length === 0) {
    state.boq.rows.push({ id: nextRowId(), item: "", unit: "", qty: "", unitPrice: "" });
  }
  populateCurrencies(byId("boq-currency"), typeof draft.currency === "string" ? draft.currency : "NGN");
  byId("boq-contingency").value =
    draft.contingencyPct === undefined || draft.contingencyPct === null ? "10" : String(draft.contingencyPct);
  renderBoqTemplates();
  renderBoqRows();
}

function renderBoqTemplates() {
  const container = byId("boq-templates");
  container.replaceChildren();
  for (const template of BOQ_TEMPLATES) {
    container.append(
      el(
        "button",
        {
          className: "template-btn",
          type: "button",
          title: template.description,
          on: { click: () => applyBoqTemplate(template.id) },
        },
        el("strong", {}, template.name),
        el("small", {}, template.description),
        el("span", { className: "template-meta" }, `${template.rows.length} lines · ${template.contingencyPct}% contingency`),
      ),
    );
  }
}

function makeBoqField({ field, label, value, className, type = "text", inputmode = null, placeholder = null, attrs = {}, onInput }) {
  const input = el("input", {
    type,
    value: value === undefined || value === null ? "" : String(value),
    inputmode,
    placeholder,
    autocomplete: "off",
    spellcheck: field === "item" ? "true" : "false",
    dataset: { field },
    attrs: { "aria-label": label, ...attrs },
    on: { input: () => onInput(input.value) },
  });
  return el("label", { className: `field ${className}` }, el("span", {}, label), input);
}

function buildBoqRow(row, index, totalRows) {
  const number = index + 1;
  const rowEl = el("div", { className: "boq-row", dataset: { rowId: row.id } });
  rowEl.append(
    makeBoqField({
      field: "item",
      label: "Item",
      value: row.item,
      className: "boq-field-item",
      placeholder: "e.g. Cement, 50 kg bags",
      onInput: (value) => handleBoqRowInput(row.id, "item", value),
    }),
    makeBoqField({
      field: "unit",
      label: "Unit",
      value: row.unit,
      className: "boq-field-unit",
      placeholder: "bags",
      onInput: (value) => handleBoqRowInput(row.id, "unit", value),
    }),
    makeBoqField({
      field: "qty",
      label: "Qty",
      value: row.qty,
      className: "boq-field-qty",
      type: "number",
      inputmode: "decimal",
      placeholder: "0",
      attrs: { min: "0", step: "any" },
      onInput: (value) => handleBoqRowInput(row.id, "qty", value),
    }),
    makeBoqField({
      field: "unitPrice",
      label: "Unit price",
      value: row.unitPrice,
      className: "boq-field-price",
      type: "number",
      inputmode: "decimal",
      placeholder: "0.00",
      attrs: { min: "0", step: "any" },
      onInput: (value) => handleBoqRowInput(row.id, "unitPrice", value),
    }),
    el(
      "div",
      { className: "boq-row-side" },
      el(
        "span",
        { className: "boq-locked-amount", title: "Line amount is shown once the report is unlocked" },
        svgIcon("lock"),
        "Amount locked",
      ),
      el(
        "button",
        {
          className: "icon-btn boq-remove",
          type: "button",
          disabled: totalRows <= 1,
          title: totalRows <= 1 ? "At least one line item is required" : "Remove line item",
          attrs: { "aria-label": `Remove line item ${number}` },
          on: { click: () => removeBoqRow(row.id) },
        },
        svgIcon("x"),
      ),
    ),
  );
  return rowEl;
}

function renderBoqRows(focusRowId = null) {
  const container = byId("boq-rows");
  container.replaceChildren();
  state.boq.rows.forEach((row, index) => {
    container.append(buildBoqRow(row, index, state.boq.rows.length));
  });
  const addBtn = byId("boq-add-row");
  addBtn.disabled = state.boq.rows.length >= MAX_BOQ_ROWS;
  addBtn.title = addBtn.disabled ? `A BOQ sheet can contain at most ${MAX_BOQ_ROWS} rows` : "Add line item";
  if (focusRowId) {
    const input = container.querySelector(`[data-row-id="${focusRowId}"] [data-field="item"]`);
    if (input) input.focus();
  }
}

function handleBoqRowInput(rowId, field, value) {
  const row = state.boq.rows.find((item) => item.id === rowId);
  if (!row) return;
  row[field] = value;
  afterBoqChanged();
}

function addBoqRow() {
  if (state.boq.rows.length >= MAX_BOQ_ROWS) {
    showToast(`A BOQ sheet can contain at most ${MAX_BOQ_ROWS} rows.`, "error");
    return;
  }
  const row = { id: nextRowId(), item: "", unit: "", qty: "", unitPrice: "" };
  state.boq.rows.push(row);
  renderBoqRows(row.id);
  afterBoqChanged();
}

function removeBoqRow(rowId) {
  if (state.boq.rows.length <= 1) return;
  state.boq.rows = state.boq.rows.filter((row) => row.id !== rowId);
  renderBoqRows();
  afterBoqChanged();
}

function applyBoqTemplate(templateId) {
  const template = BOQ_TEMPLATES.find((item) => item.id === templateId);
  if (!template) return;
  state.boq.rows = template.rows.map((row) => ({
    id: nextRowId(),
    item: row.item,
    unit: row.unit,
    qty: String(row.qty),
    unitPrice: String(row.unitPrice),
  }));
  byId("boq-contingency").value = String(template.contingencyPct);
  byId("boq-currency").value = "NGN";
  renderBoqRows();
  afterBoqChanged();
  showToast(`Loaded “${template.name}” — sample rates only, edit them for your site.`);
}

function readBoqRaw() {
  return {
    rows: state.boq.rows.map((row) => ({
      item: row.item,
      unit: row.unit,
      qty: row.qty,
      unitPrice: row.unitPrice,
    })),
    contingencyPct: byId("boq-contingency").value,
    currency: byId("boq-currency").value,
  };
}

function saveBoqDraft() {
  const raw = readBoqRaw();
  storageSet(STORAGE_KEYS.boqDraft, {
    rows: raw.rows,
    contingencyPct: raw.contingencyPct,
    currency: raw.currency,
  });
}

function setBoqPreview(preview) {
  const valueEl = byId("boq-preview-value");
  const subEl = byId("boq-preview-sub");
  const stickyVal = byId("boq-sticky-value");
  if (!preview) {
    valueEl.textContent = "—";
    subEl.textContent = "Complete every line item to see the estimated total.";
    stickyVal.textContent = "—";
    return;
  }
  const money = formatMoney(preview.headlineTotal, preview.currency);
  valueEl.textContent = money;
  stickyVal.textContent = money;
  subEl.textContent = `${preview.itemCount} line ${preview.itemCount === 1 ? "item" : "items"} · ${formatQty(preview.contingencyPct)}% contingency included · ${preview.currency}`;
}

function markBoqError(message) {
  const root = byId("boq-form-card");
  clearInvalid(root);
  const rowMatch = /^Row (\d+) (item|unit|quantity|unit price)/i.exec(message);
  if (rowMatch) {
    const index = Number(rowMatch[1]) - 1;
    const fieldByLabel = { item: "item", unit: "unit", quantity: "qty", "unit price": "unitPrice" };
    const fieldKey = fieldByLabel[rowMatch[2].toLowerCase()];
    const row = state.boq.rows[index];
    if (row && fieldKey) {
      const input = byId("boq-rows").querySelector(`[data-row-id="${row.id}"] [data-field="${fieldKey}"]`);
      if (input) input.setAttribute("aria-invalid", "true");
    }
    return;
  }
  const lower = message.toLowerCase();
  if (lower.includes("contingency")) byId("boq-contingency").setAttribute("aria-invalid", "true");
  else if (lower.includes("currency")) byId("boq-currency").setAttribute("aria-invalid", "true");
}

function refreshBoq() {
  try {
    const inputs = normalizeBoqInputs(readBoqRaw());
    const preview = previewBoq(inputs);
    state.previews.boq = { inputs, preview };
    setBoqPreview(preview);
    hideFormError("boq");
    return true;
  } catch (error) {
    state.previews.boq = null;
    setBoqPreview(null);
    if (state.showErrors.boq) {
      const message = error?.message || "Check the BOQ rows.";
      const errorEl = byId("boq-form-error");
      errorEl.textContent = message;
      errorEl.hidden = false;
      markBoqError(message);
    } else {
      clearInvalid(byId("boq-form-card"));
    }
    return false;
  }
}

function afterBoqChanged() {
  saveBoqDraft();
  refreshBoq();
  renderPaymentUi("boq");
  updateStaleBanner("boq");
}

function currentUnlocked(tool) {
  const session = state.sessions[tool];
  return session && session.unlocked && !session.locked ? session.unlocked : null;
}

function derivePreview(tool, report) {
  try {
    return tool === "slab" ? previewSlab(report.inputs, report.results) : previewBoq(report.inputs, report.results);
  } catch {
    return null;
  }
}

function isStale(tool) {
  const session = state.sessions[tool];
  if (!session || !session.inputs) return false;
  const current = state.previews[tool];
  if (!current) return Boolean(session.unlocked && !session.locked);
  try {
    return canonicalStringify(session.inputs) !== canonicalStringify(current.inputs);
  } catch {
    return true;
  }
}

function isReplaceableTerminal(tool) {
  const session = state.sessions[tool];
  if (!session || session.locked !== true) return false;
  return ["failed", "expired", "cancelled", "unpaid"].includes(session.payment?.status || "unpaid");
}

function persistActive() {
  const active = {};
  for (const tool of TOOLS) {
    const session = state.sessions[tool];
    if (session && session.reportId) {
      active[tool] = { reportId: session.reportId, inputs: session.inputs ?? null };
    }
  }
  if (active.slab || active.boq) storageSet(STORAGE_KEYS.active, active);
  else storageRemove(STORAGE_KEYS.active);
  state.mutationVersion = (state.mutationVersion || 0) + 1;
}

function seedAccessoriesForReport(reportId, overwrite = false) {
  if (!isPlainObject(state.accessoriesByReport[reportId]) || overwrite) {
    state.accessoriesByReport[reportId] = { ...state.slabAccessoriesDraft };
    storageSet(STORAGE_KEYS.accessoriesByReport, state.accessoriesByReport);
  }
}

function handleAccessoryToggle(reportId, accessoryId, checked) {
  if (!isPlainObject(state.accessoriesByReport[reportId])) state.accessoriesByReport[reportId] = {};
  state.accessoriesByReport[reportId][accessoryId] = Boolean(checked);
  storageSet(STORAGE_KEYS.accessoriesByReport, state.accessoriesByReport);
}

function checkedAccessoriesFor(reportId) {
  const map = state.accessoriesByReport[reportId];
  if (!isPlainObject(map)) return [];
  return ACCESSORIES.filter((accessory) => map[accessory.id]).map((accessory) => accessory.id);
}

/* ---------- Payment panel ---------- */

function computeAction(tool) {
  const session = state.sessions[tool];
  const stale = isStale(tool);
  const amount = state.config.amountCkb;
  const unlocked = Boolean(currentUnlocked(tool));

  if (unlocked) {
    if (!stale) return { kind: "done" };
    return {
      kind: "create",
      primaryLabel: `Create new report — ${amount} CKB`,
      stickyLabel: `New report — ${amount} CKB`,
    };
  }
  if (!session) {
    return {
      kind: "create",
      primaryLabel: `Unlock full report — ${amount} CKB`,
      stickyLabel: `Unlock — ${amount} CKB`,
    };
  }
  if (stale && isReplaceableTerminal(tool)) {
    return {
      kind: "create",
      primaryLabel: `Create new report — ${amount} CKB`,
      stickyLabel: `New report — ${amount} CKB`,
    };
  }
  const status = session.payment?.status || "unpaid";
  switch (status) {
    case "pending":
      return {
        kind: "pending",
        primaryLabel: "Waiting for Fiber confirmation…",
        stickyLabel: "Awaiting confirmation…",
      };
    case "inconsistent":
      return { kind: "resume", primaryLabel: "Re-check payment", stickyLabel: "Re-check" };
    case "offline":
      return { kind: "resume", primaryLabel: "Retry — check nodes", stickyLabel: "Retry" };
    case "unpaid":
      return {
        kind: "resume",
        primaryLabel: `Unlock full report — ${amount} CKB`,
        stickyLabel: `Unlock — ${amount} CKB`,
      };
    case "failed":
    case "expired":
    case "cancelled":
      return {
        kind: "resume",
        primaryLabel: `Retry unlock — ${amount} CKB`,
        stickyLabel: `Retry — ${amount} CKB`,
      };
    default:
      return { kind: "resume", primaryLabel: "Check payment status", stickyLabel: "Check status" };
  }
}

function clearButtonBusy(btn) {
  const spinner = btn.querySelector(".spinner");
  if (spinner) spinner.remove();
  const icon = btn.querySelector("svg");
  if (icon) icon.hidden = false;
  btn.disabled = false;
}

function setButtonBusy(btn, labelEl, labelText) {
  btn.disabled = true;
  const icon = btn.querySelector("svg");
  if (icon) icon.hidden = true;
  btn.insertBefore(el("span", { className: "spinner", "aria-hidden": "true" }), btn.firstChild);
  if (labelEl) labelEl.textContent = labelText;
}

function setExpiryLabel(dd, text) {
  const dt = dd.closest("div")?.querySelector("dt");
  if (dt) dt.textContent = text;
}

function renderPaymentUi(tool) {
  const session = state.sessions[tool];
  const stale = isStale(tool);
  const busy = state.busy[tool];
  const unlockedBody = currentUnlocked(tool);
  const badge = byId(`${tool}-pay-badge`);
  const payStatus = byId(`${tool}-pay-status`);
  const messageEl = byId(`${tool}-pay-message`);
  const paymentDd = byId(`${tool}-pay-payment-status`);
  const invoiceDd = byId(`${tool}-pay-invoice-status`);
  const hashDd = byId(`${tool}-pay-hash`);
  const expiryDd = byId(`${tool}-pay-expiry`);
  const warningEl = byId(`${tool}-pay-warning`);
  const payHealth = byId(`${tool}-pay-health`);
  const errorEl = byId(`${tool}-pay-error`);

  payHealth.hidden = true;
  payHealth.textContent = "";
  warningEl.hidden = true;
  warningEl.textContent = "";
  badge.hidden = false;

  if (!session) {
    badge.className = "status-badge is-neutral";
    badge.textContent = PAYMENT_BADGES.unpaid.text;
    payStatus.hidden = true;
    messageEl.textContent = "";
    paymentDd.textContent = "—";
    invoiceDd.textContent = "—";
    hashDd.textContent = "—";
    setExpiryLabel(expiryDd, "Invoice expiry");
    expiryDd.textContent = "—";
  } else {
    const payment = session.payment || {};
    const unlocked = Boolean(unlockedBody);
    const status = unlocked ? "paid" : payment.status || "unpaid";
    const badgeInfo = PAYMENT_BADGES[status] || PAYMENT_BADGES.unpaid;
    badge.className = `status-badge is-${badgeInfo.tone}`;
    badge.textContent = badgeInfo.text;
    payStatus.hidden = false;

    if (unlocked) {
      messageEl.textContent = stale
        ? "Payment verified for this unlocked report. The form now has different inputs — create a new report to unlock updated numbers."
        : "Verified: payer payment Success and merchant invoice Paid. The full report is unlocked below — reopening it from history is free.";
      paymentDd.textContent = payment.paymentStatus || "Success";
      invoiceDd.textContent = payment.invoiceStatus || "Paid";
      hashDd.textContent = payment.paymentHash || "—";
      setExpiryLabel(expiryDd, "Paid at");
      expiryDd.textContent = formatDateTime(payment.paidAt);
    } else {
      const baseMessage = payment.message || "Payment required to unlock this report.";
      if (stale) {
        messageEl.textContent = isReplaceableTerminal(tool)
          ? "Form inputs changed. This locked report keeps its original figures — create a new report for the updated numbers."
          : `${baseMessage} Form inputs changed, but this report keeps its original figures; settle this payment check before creating another report.`;
      } else {
        messageEl.textContent = baseMessage;
      }
      paymentDd.textContent = payment.paymentStatus ?? "—";
      invoiceDd.textContent = payment.invoiceStatus ?? "—";
      hashDd.textContent = payment.paymentHash || "—";
      setExpiryLabel(expiryDd, "Invoice expiry");
      expiryDd.textContent = payment.expiresAt ? formatDateTime(payment.expiresAt) : "—";
      if (payment.warning) {
        warningEl.textContent = String(payment.warning);
        warningEl.hidden = false;
      }
      if (status === "offline") {
        payHealth.textContent = healthSummary(state.health);
        payHealth.hidden = false;
      }
    }
  }

  if (state.payErrors[tool]) {
    errorEl.textContent = state.payErrors[tool];
    errorEl.hidden = false;
  } else {
    errorEl.textContent = "";
    errorEl.hidden = true;
  }

  const action = computeAction(tool);
  const primaryBtn = byId(`${tool}-primary-btn`);
  const primaryLabel = byId(`${tool}-primary-label`);
  const secondaryBtn = byId(`${tool}-secondary-btn`);
  const stickyBtn = byId(`${tool}-sticky-btn`);
  const stickyLabel = byId(`${tool}-sticky-label`);
  const stickyBar = byId(`${tool}-sticky-bar`);

  clearButtonBusy(primaryBtn);
  clearButtonBusy(stickyBtn);
  secondaryBtn.hidden = true;
  secondaryBtn.disabled = false;
  if (secondaryBtn.querySelector(".spinner")) secondaryBtn.replaceChildren();

  if (action.kind === "done") {
    primaryBtn.hidden = true;
    stickyBar.hidden = true;
    return;
  }
  primaryBtn.hidden = false;
  stickyBar.hidden = false;

  if (busy === "create" || busy === "unlock") {
    setButtonBusy(
      primaryBtn,
      primaryLabel,
      busy === "create" ? "Creating report & invoice…" : "Checking Fiber payment…",
    );
    setButtonBusy(stickyBtn, stickyLabel, busy === "create" ? "Creating…" : "Checking…");
    return;
  }

  if (action.kind === "pending") {
    primaryLabel.textContent = action.primaryLabel;
    primaryBtn.disabled = true;
    stickyLabel.textContent = action.stickyLabel;
    stickyBtn.disabled = true;
    secondaryBtn.hidden = false;
    secondaryBtn.disabled = busy === "status";
    secondaryBtn.replaceChildren();
    if (busy === "status") {
      secondaryBtn.append(el("span", { className: "spinner", "aria-hidden": "true" }), el("span", {}, "Checking status…"));
    } else {
      secondaryBtn.append(document.createTextNode("Check status now"));
    }
    return;
  }

  primaryLabel.textContent = action.primaryLabel;
  primaryBtn.disabled = false;
  stickyLabel.textContent = action.stickyLabel;
  stickyBtn.disabled = false;
}

function setPayError(tool, message) {
  state.payErrors[tool] = message || null;
  renderPaymentUi(tool);
}

/* ---------- Report shell, stale banner, history ---------- */

function renderReportShell(tool) {
  const shell = byId(`${tool}-report-shell`);
  const unlocked = currentUnlocked(tool);
  if (!unlocked) {
    shell.hidden = true;
    state.renderedKeys[tool] = null;
    return;
  }
  const report = unlocked.report;
  const key = `${report.reportId}:${report.hash}`;
  if (state.renderedKeys[tool] !== key) {
    renderReceipt(byId(`${tool}-receipt`), unlocked);
    if (tool === "slab") {
      renderSlabReport(byId("slab-report"), unlocked, {
        checkedAccessories: new Set(checkedAccessoriesFor(report.reportId)),
        onAccessoryToggle: (accessoryId, checked) => handleAccessoryToggle(report.reportId, accessoryId, checked),
      });
    } else {
      renderBoqReport(byId("boq-report"), unlocked);
    }
    state.renderedKeys[tool] = key;
  }
  shell.hidden = false;
}

function updateStaleBanner(tool) {
  const banner = byId(`${tool}-stale-banner`);
  const session = state.sessions[tool];
  if (!session || !isStale(tool)) {
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  if (currentUnlocked(tool)) {
    banner.textContent =
      "Form inputs changed since this unlocked report was created. The report below still shows the original figures — export it any time, or create a new report for updated numbers.";
  } else if (isReplaceableTerminal(tool)) {
    banner.textContent =
      "Form inputs changed since this locked report was created. It still uses the original figures — create a new report for the updated numbers. Nothing was charged for this locked report.";
  } else {
    banner.textContent =
      "Form inputs changed, but this report keeps its original figures. Finish verifying or retrying this payment before creating another report.";
  }
  banner.hidden = false;
}

function renderAfterSessionChange(tool) {
  renderReportShell(tool);
  updateStaleBanner(tool);
  renderPaymentUi(tool);
}

function renderEverything() {
  for (const tool of TOOLS) renderAfterSessionChange(tool);
}

function renderHistory() {
  const list = byId("history-list");
  const empty = byId("history-empty");
  const count = byId("history-count");
  list.replaceChildren();
  const entries = state.history;
  count.textContent = `${entries.length} ${entries.length === 1 ? "report" : "reports"}`;
  empty.hidden = entries.length > 0;
  list.hidden = entries.length === 0;
  for (const entry of entries) {
    const busy = state.historyBusy.has(entry.reportId);
    const openBtn = el(
      "button",
      {
        className: "btn btn-primary btn-small",
        type: "button",
        disabled: busy,
        dataset: { historyOpen: entry.reportId },
        on: { click: () => run(openHistoryReport(entry.tool, entry.reportId)) },
      },
      busy ? "Opening…" : "Open report — free",
    );
    list.append(
      el(
        "article",
        { className: "history-item" },
        el(
          "div",
          { className: "history-item-head" },
          el("span", { className: "history-id" }, String(entry.reportId)),
          el("span", { className: "status-badge is-success" }, "Unlocked"),
        ),
        el("p", { className: "history-tool" }, entry.title || toolName(entry.tool)),
        el(
          "dl",
          { className: "history-meta" },
          el("dt", {}, "Tool"),
          el("dd", {}, toolName(entry.tool)),
          el("dt", {}, "Amount"),
          el("dd", {}, `${entry.amountCkb ?? 1} CKB · ${entry.currency || ""}`),
          el("dt", {}, "Paid"),
          el("dd", {}, formatDateTime(entry.paidAt)),
          el("dt", {}, "Report hash"),
          el("dd", { className: "mono" }, entry.reportHash || "—"),
          el("dt", {}, "Payment hash"),
          el("dd", { className: "mono" }, entry.paymentHash || "—"),
        ),
        el("div", { className: "history-actions" }, openBtn),
      ),
    );
  }
}

/* ---------- Polling helpers ---------- */

function clearTimer(tool) {
  const id = state.timers[tool];
  if (id) {
    clearTimeout(id);
    state.timers[tool] = null;
  }
}

function schedulePoll(tool) {
  clearTimer(tool);
  const session = state.sessions[tool];
  if (!session || session.locked !== true || session.payment?.status !== "pending") return;
  const reportId = session.reportId;
  state.timers[tool] = setTimeout(() => {
    state.timers[tool] = null;
    const current = state.sessions[tool];
    if (!current || current.reportId !== reportId || current.locked !== true) return;
    if (current.payment?.status !== "pending") return;
    if (state.busy[tool]) {
      schedulePoll(tool);
      return;
    }
    run(checkStatus(tool));
  }, POLL_INTERVAL_MS);
}

/* ---------- Unlock flows ---------- */

function addHistoryFromUnlocked(body) {
  const report = body?.report || {};
  const payment = body?.payment || {};
  const receipt = report.receipt || {};
  if (!REPORT_ID_PATTERN.test(String(report.reportId || ""))) return;
  const entry = {
    reportId: report.reportId,
    tool: report.tool,
    createdAt: report.createdAt,
    paidAt: payment.paidAt ?? receipt.paidAt ?? report.createdAt,
    amountCkb: payment.amountCkb ?? receipt.amountCkb ?? 1,
    currency: payment.currency ?? receipt.currency ?? state.config.currency,
    paymentHash: payment.paymentHash ?? receipt.paymentHash ?? "",
    reportHash: report.hash,
    title: historyTitle(report.tool, report),
  };
  const index = state.history.findIndex((item) => item.reportId === entry.reportId);
  if (index >= 0) state.history.splice(index, 1);
  state.history.unshift(entry);
  if (state.history.length > MAX_HISTORY_ENTRIES) state.history.length = MAX_HISTORY_ENTRIES;
  storageSet(STORAGE_KEYS.history, state.history);
  renderHistory();
}

function scrollToReport(tool) {
  const shell = byId(`${tool}-report-shell`);
  setTimeout(() => {
    if (!shell.hidden) {
      shell.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    }
  }, 80);
}

function applyUnlocked(tool, body) {
  const report = body.report;
  const previous = state.sessions[tool];
  clearTimer(tool);
  state.sessions[tool] = {
    tool,
    reportId: report.reportId,
    locked: false,
    unlocked: body,
    payment: body.payment,
    preview: previous?.preview || derivePreview(tool, report),
    hash: report.hash,
    createdAt: report.createdAt,
    inputs: clone(report.inputs),
    stale: false,
  };
  state.busy[tool] = null;
  state.payErrors[tool] = null;
  state.renderedKeys[tool] = null;
  if (tool === "slab") seedAccessoriesForReport(report.reportId, false);
  addHistoryFromUnlocked(body);
  persistActive();
  renderAfterSessionChange(tool);
  showToast("Payment verified — report unlocked.");
  scrollToReport(tool);
}

async function handleFlowResponse(tool, reportId, result) {
  const session = state.sessions[tool];
  if (!session || session.reportId !== reportId) return;
  const { status, body } = result;

  if (status === 200 && isPlainObject(body) && body.locked === false && isPlainObject(body.report)) {
    applyUnlocked(tool, body);
    return;
  }

  if ((status === 202 || status === 402 || status === 503) && isPlainObject(body) && body.locked === true) {
    if (isPlainObject(body.health)) applyHealth(body.health);
    session.locked = true;
    session.unlocked = null;
    if (isPlainObject(body.payment)) session.payment = body.payment;
    if (isPlainObject(body.preview)) session.preview = body.preview;
    if (typeof body.hash === "string") session.hash = body.hash;
    if (typeof body.createdAt === "string") session.createdAt = body.createdAt;
    state.busy[tool] = null;
    if (session.payment?.status === "pending") schedulePoll(tool);
    else clearTimer(tool);
    persistActive();
    renderAfterSessionChange(tool);
    return;
  }

  state.busy[tool] = null;
  if (status === 404) {
    clearTimer(tool);
    state.sessions[tool] = null;
    state.renderedKeys[tool] = null;
    state.payErrors[tool] = null;
    persistActive();
    renderAfterSessionChange(tool);
    showToast("This report was not found on the server. It may have been removed.", "error");
    return;
  }
  state.payErrors[tool] = serverMessage(result, `Unexpected server response (HTTP ${status}).`);
  renderAfterSessionChange(tool);
}

async function checkStatus(tool) {
  const session = state.sessions[tool];
  if (!session || session.locked !== true) return;
  if (state.busy[tool]) return;
  const reportId = session.reportId;
  clearTimer(tool);
  state.payErrors[tool] = null;
  state.busy[tool] = "status";
  renderPaymentUi(tool);
  let result;
  try {
    result = await apiJson(`/api/reports/${encodeURIComponent(reportId)}/status`, { method: "GET" });
  } catch {
    const current = state.sessions[tool];
    if (current && current.reportId === reportId) {
      state.busy[tool] = null;
      state.payErrors[tool] =
        "Could not check payment status. The report is still locked — press “Check status now” to try again.";
      renderPaymentUi(tool);
    }
    return;
  }
  await handleFlowResponse(tool, reportId, result);
}

async function requestUnlock(tool, reportId, busyKind) {
  clearTimer(tool);
  state.busy[tool] = busyKind;
  renderPaymentUi(tool);
  let result;
  try {
    result = await apiJson(`/api/reports/${encodeURIComponent(reportId)}/unlock`, { method: "POST", body: {} });
  } catch {
    const current = state.sessions[tool];
    if (current && current.reportId === reportId) {
      state.busy[tool] = null;
      state.payErrors[tool] =
        "Could not reach the SiteCalc Pay server to check the payment. Nothing changed — retry when the server is reachable.";
      renderAfterSessionChange(tool);
    }
    return;
  }
  await handleFlowResponse(tool, reportId, result);
}

async function unlockExisting(tool) {
  const session = state.sessions[tool];
  if (!session || session.locked !== true || state.busy[tool]) return;
  state.payErrors[tool] = null;
  await requestUnlock(tool, session.reportId, "unlock");
}

async function createNewReport(tool) {
  const previewState = state.previews[tool];
  if (!previewState || state.busy[tool]) return;
  const inputsAtClick = clone(previewState.inputs);
  state.busy[tool] = "create";
  renderPaymentUi(tool);
  let result;
  try {
    result = await apiJson("/api/reports", { method: "POST", body: { tool, inputs: inputsAtClick } });
  } catch {
    state.busy[tool] = null;
    setPayError(
      tool,
      "Could not reach the SiteCalc Pay server to create the report. Check that the server is running, then retry.",
    );
    return;
  }
  if (result.status !== 201 || !isPlainObject(result.body) || typeof result.body.reportId !== "string") {
    state.busy[tool] = null;
    if (result.status === 400) {
      state.showErrors[tool] = true;
      if (tool === "slab") refreshSlab();
      else refreshBoq();
      focusFirstInvalid(tool);
    }
    setPayError(tool, serverMessage(result, `Could not create the report (HTTP ${result.status}).`));
    return;
  }
  const summary = result.body;
  clearTimer(tool);
  state.sessions[tool] = {
    tool,
    reportId: summary.reportId,
    locked: true,
    unlocked: null,
    payment: summary.payment,
    preview: summary.preview,
    hash: summary.hash,
    createdAt: summary.createdAt,
    inputs: inputsAtClick,
    stale: false,
  };
  state.renderedKeys[tool] = null;
  state.payErrors[tool] = null;
  persistActive();
  renderAfterSessionChange(tool);
  await requestUnlock(tool, summary.reportId, "unlock");
}

async function handlePrimary(tool) {
  if (state.busy[tool]) return;
  state.payErrors[tool] = null;
  const action = computeAction(tool);

  if (action.kind === "create") {
    state.showErrors[tool] = true;
    const valid = tool === "slab" ? refreshSlab() : refreshBoq();
    renderPaymentUi(tool);
    updateStaleBanner(tool);
    if (!valid) {
      focusFirstInvalid(tool);
      return;
    }
    await createNewReport(tool);
    return;
  }
  if (action.kind === "resume") {
    renderPaymentUi(tool);
    await unlockExisting(tool);
    return;
  }
  if (action.kind === "pending") {
    await checkStatus(tool);
  }
}

/* ---------- History ---------- */

async function openHistoryReport(tool, reportId) {
  if (state.historyBusy.has(reportId)) return;
  if (state.busy[tool]) {
    showToast("Wait for the current payment check on this tool to finish.", "error");
    return;
  }
  const session = state.sessions[tool];
  if (session && session.locked === true) {
    const status = session.payment?.status;
    if (["pending", "inconsistent", "offline"].includes(status)) {
      showToast("This tool has an unfinished payment check. Resolve it on its tab before opening another report.", "error");
      return;
    }
  }
  state.historyBusy.add(reportId);
  renderHistory();
  try {
    const result = await apiJson(`/api/reports/${encodeURIComponent(reportId)}/full`, { method: "GET" });
    if (
      result.status === 200 &&
      isPlainObject(result.body) &&
      result.body.locked === false &&
      isPlainObject(result.body.report)
    ) {
      const body = result.body;
      const report = body.report;
      clearTimer(tool);
      state.sessions[tool] = {
        tool,
        reportId: report.reportId,
        locked: false,
        unlocked: body,
        payment: body.payment,
        preview: derivePreview(tool, report),
        hash: report.hash,
        createdAt: report.createdAt,
        inputs: clone(report.inputs),
        stale: false,
      };
      state.busy[tool] = null;
      state.payErrors[tool] = null;
      state.renderedKeys[tool] = null;
      if (tool === "slab") seedAccessoriesForReport(report.reportId, false);
      persistActive();
      switchTab(tool);
      renderAfterSessionChange(tool);
      showToast("Unlocked report reopened — no charge.");
      scrollToReport(tool);
    } else if (result.status === 402) {
      showToast("That report is still locked on the server. Its full contents need a verified payment.", "error");
    } else if (result.status === 404) {
      showToast("Report not found on the server. This local entry points to a report the server no longer has.", "error");
    } else {
      showToast(serverMessage(result, `Could not open the report (HTTP ${result.status}).`), "error");
    }
  } catch {
    showToast("Could not reach the SiteCalc Pay server. Try opening the report again when it is reachable.", "error");
  } finally {
    state.historyBusy.delete(reportId);
    renderHistory();
  }
}

/* ---------- Local data + restore ---------- */

function initLocalData() {
  const savedHistory = storageGet(STORAGE_KEYS.history, []);
  if (Array.isArray(savedHistory)) {
    state.history = savedHistory
      .filter(
        (entry) =>
          isPlainObject(entry) &&
          typeof entry.reportId === "string" &&
          (entry.tool === "slab" || entry.tool === "boq"),
      )
      .slice(0, MAX_HISTORY_ENTRIES);
  }
  const savedAccessories = storageGet(STORAGE_KEYS.accessoriesByReport, {});
  if (isPlainObject(savedAccessories)) {
    for (const [reportId, value] of Object.entries(savedAccessories)) {
      if (!isPlainObject(value)) continue;
      const map = {};
      for (const accessory of ACCESSORIES) map[accessory.id] = Boolean(value[accessory.id]);
      state.accessoriesByReport[reportId] = map;
    }
  }
}

async function restoreActiveSessions() {
  const stored = storageGet(STORAGE_KEYS.active, null);
  if (!isPlainObject(stored)) return;
  const versionAtStart = state.mutationVersion || 0;
  const nextStored = { ...stored };
  let changed = false;

  for (const tool of TOOLS) {
    const entry = stored[tool];
    if (!isPlainObject(entry) || typeof entry.reportId !== "string" || !REPORT_ID_PATTERN.test(entry.reportId)) continue;
    let result;
    try {
      result = await apiJson(`/api/reports/${encodeURIComponent(entry.reportId)}`, { method: "GET" });
    } catch {
      continue;
    }
    if (result.status === 404) {
      delete nextStored[tool];
      changed = true;
      continue;
    }
    if (result.status !== 200 || !isPlainObject(result.body)) continue;
    if (state.sessions[tool] || state.busy[tool]) continue;
    const body = result.body;

    if (body.locked === false && isPlainObject(body.report)) {
      const report = body.report;
      state.sessions[tool] = {
        tool,
        reportId: report.reportId,
        locked: false,
        unlocked: body,
        payment: body.payment,
        preview: derivePreview(tool, report),
        hash: report.hash,
        createdAt: report.createdAt,
        inputs: clone(report.inputs),
        stale: false,
      };
      if (tool === "slab") seedAccessoriesForReport(report.reportId, false);
      if (!state.history.some((item) => item.reportId === report.reportId)) addHistoryFromUnlocked(body);
      nextStored[tool] = { reportId: report.reportId, inputs: report.inputs };
      changed = true;
      renderAfterSessionChange(tool);
    } else if (body.locked === true) {
      state.sessions[tool] = {
        tool,
        reportId: body.reportId,
        locked: true,
        unlocked: null,
        payment: body.payment,
        preview: body.preview,
        hash: body.hash,
        createdAt: body.createdAt,
        inputs: isPlainObject(entry.inputs) ? entry.inputs : null,
        stale: false,
      };
      if (body.payment?.status === "pending") schedulePoll(tool);
      renderAfterSessionChange(tool);
    }
  }

  if (changed && (state.mutationVersion || 0) === versionAtStart) {
    if (nextStored.slab || nextStored.boq) storageSet(STORAGE_KEYS.active, nextStored);
    else storageRemove(STORAGE_KEYS.active);
  }
}

/* ---------- Print / CSV ---------- */

function printToolReport(tool) {
  const unlocked = currentUnlocked(tool);
  if (!unlocked) return;
  const originalTitle = document.title;
  document.title = `SiteCalc-${tool}-${unlocked.report.reportId}`;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    document.title = originalTitle;
    window.removeEventListener("afterprint", restore);
  };
  window.addEventListener("afterprint", restore);
  window.print();
  setTimeout(restore, 1200);
}

function exportCsv(tool) {
  const unlocked = currentUnlocked(tool);
  if (!unlocked) return;
  const report = unlocked.report;
  if (tool === "slab") {
    downloadCsv(csvFilename("slab", report.reportId), buildSlabCsv(unlocked, checkedAccessoriesFor(report.reportId)));
  } else {
    downloadCsv(csvFilename("boq", report.reportId), buildBoqCsv(unlocked));
  }
  showToast("CSV export downloaded.");
}

/* ---------- Event wiring ---------- */

function handleSlabFormEvent(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("#slab-accessories-form")) return;
  if (target.id === "slab-mix") syncCustomRatio();
  if (target.id === "slab-currency" || target.id.startsWith("slab-rate-")) saveRatesFromForm();
  else saveSlabDraft();
  onSlabChanged();
}

function wireSlabEvents() {
  const form = byId("slab-form");
  form.addEventListener("input", handleSlabFormEvent);
  form.addEventListener("change", handleSlabFormEvent);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(handlePrimary("slab"));
  });
  byId("slab-accessories-form").addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return;
    const accessoryId = target.dataset.accessory;
    if (!accessoryId || !(accessoryId in state.slabAccessoriesDraft)) return;
    state.slabAccessoriesDraft[accessoryId] = target.checked;
    storageSet(STORAGE_KEYS.accessoriesDraft, state.slabAccessoriesDraft);
  });
  byId("slab-reset-rates").addEventListener("click", resetSlabRates);
}

function wireBoqEvents() {
  byId("boq-contingency").addEventListener("input", afterBoqChanged);
  byId("boq-currency").addEventListener("change", afterBoqChanged);
  byId("boq-add-row").addEventListener("click", addBoqRow);
}

function wirePaymentActions() {
  for (const tool of TOOLS) {
    byId(`${tool}-primary-btn`).addEventListener("click", () => run(handlePrimary(tool)));
    byId(`${tool}-sticky-btn`).addEventListener("click", () => run(handlePrimary(tool)));
    byId(`${tool}-secondary-btn`).addEventListener("click", () => run(checkStatus(tool)));
  }
}

function wireReportActions() {
  for (const tool of TOOLS) {
    byId(`${tool}-print-btn`).addEventListener("click", () => printToolReport(tool));
    byId(`${tool}-csv-btn`).addEventListener("click", () => exportCsv(tool));
  }
}

function wireMisc() {
  byId("health-chip").addEventListener("click", () =>
    run(
      (async () => {
        const health = await refreshHealth();
        if (health?.ok) showToast("Both Fiber nodes are reachable.");
        else if (health?.serverUnreachable) showToast("SiteCalc Pay server did not respond.", "error");
        else showToast(healthSummary(health), "error");
      })(),
    ),
  );
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    for (const tool of TOOLS) {
      const session = state.sessions[tool];
      if (session?.locked === true && session.payment?.status === "pending" && !state.busy[tool]) {
        run(checkStatus(tool));
      }
    }
  });
}

/* ---------- Boot ---------- */

async function init() {
  initLocalData();
  initSlabForm();
  initBoqForm();
  initTabs();
  wireSlabEvents();
  wireBoqEvents();
  wirePaymentActions();
  wireReportActions();
  wireMisc();
  refreshSlab();
  refreshBoq();
  renderHistory();
  renderEverything();
  await Promise.allSettled([loadServerConfig(), refreshHealth(), restoreActiveSessions()]);
}

init().catch((error) => {
  console.error(error);
  showToast("SiteCalc Pay failed to start. Reload the page.", "error");
});
