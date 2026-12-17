import { ACCESSORIES, formatMoney } from "/calc.js";
import { el, svgIcon, clear } from "/dom.js";

const numberFormatters = new Map();

export function formatNumber(value, minDecimals = 0, maxDecimals = minDecimals) {
  const key = `${minDecimals}:${maxDecimals}`;
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, {
      minimumFractionDigits: minDecimals,
      maximumFractionDigits: maxDecimals,
    });
    numberFormatters.set(key, formatter);
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? formatter.format(numeric) : "—";
}

export function formatQty(value) {
  return formatNumber(value, 0, 4);
}

function toDate(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(iso) {
  const date = toDate(iso);
  if (!date) return "—";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" });
}

export function formatDateTime(iso) {
  const date = toDate(iso);
  if (!date) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function toolName(tool) {
  return tool === "boq" ? "Quick BOQ sheet" : "Concrete slab estimator";
}

function tripText(trips) {
  return `${trips} ${trips === 1 ? "trip" : "trips"}`;
}

export function historyTitle(tool, report) {
  if (tool === "boq") {
    const count = report.results.rows.length;
    return `${formatMoney(report.results.totals.total, report.results.currency)} · ${count} line ${count === 1 ? "item" : "items"}`;
  }
  const volumes = report.results.volumes;
  const inputs = report.inputs;
  return `${formatNumber(volumes.wetNetM3, 2)} m³ wet concrete · ${formatQty(inputs.lengthM)} × ${formatQty(inputs.widthM)} × ${formatQty(inputs.thicknessM)} m`;
}

/* ---------- Building blocks ---------- */

function buildTable(columns, rows) {
  const table = el("table", { className: "report-table" });
  const headRow = el("tr");
  for (const column of columns) {
    const def = typeof column === "string" ? { label: column } : column;
    headRow.append(el("th", { className: def.num ? "num" : "", attrs: { scope: "col" } }, def.label));
  }
  table.append(el("thead", {}, headRow));

  const tbody = el("tbody");
  for (const row of rows) {
    const tr = el("tr", { className: row.total ? "is-total" : "" });
    row.cells.forEach((cell, index) => {
      const def = typeof columns[index] === "string" ? { label: columns[index] } : columns[index];
      const classes = [];
      if (cell.num || def.num) classes.push("num");
      if (cell.main) classes.push("report-main-cell");
      if (cell.strong) classes.push("cell-strong");
      const td = el("td", {
        className: classes.join(" "),
        attrs: { "data-label": def.label },
      });
      const text = cell.text === undefined || cell.text === null ? "" : String(cell.text);
      if (cell.main) td.append(el("span", { className: "cell-main" }, text));
      else if (text !== "") td.append(document.createTextNode(text));
      if (cell.sub) td.append(el("span", { className: "cell-sub" }, cell.sub));
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(tbody);
  return el("div", { className: "report-table-scroll" }, table);
}

function buildFacts(report, payment) {
  const receipt = report.receipt || {};
  const paidAt = payment.paidAt ?? receipt.paidAt ?? null;
  const paymentHash = payment.paymentHash ?? receipt.paymentHash ?? "";
  const amountCkb = payment.amountCkb ?? receipt.amountCkb ?? 1;
  const currency = payment.currency ?? receipt.currency ?? "";
  const fact = (label, value, { wide = false, mono = false, title = null } = {}) =>
    el(
      "div",
      { className: wide ? "report-fact-wide" : "" },
      el("dt", {}, label),
      el("dd", { className: mono ? "mono" : "", title: title || null }, value),
    );

  return el(
    "dl",
    { className: "report-facts" },
    fact("Report ID", report.reportId, { mono: true }),
    fact("Report date", formatDate(report.createdAt), { title: report.createdAt }),
    fact("Payment", `${amountCkb} CKB · ${currency}`),
    fact("Paid at", formatDateTime(paidAt), { title: paidAt || null }),
    fact("Payment hash", paymentHash, { wide: true, mono: true }),
    fact("Report SHA-256", report.hash, { wide: true, mono: true }),
  );
}

function buildReportHeader(report, payment) {
  return [
    el(
      "header",
      { className: "report-head" },
      el(
        "div",
        { className: "report-brand" },
        el("span", { className: "report-brand-mark", "aria-hidden": "true" }, svgIcon("layers")),
        "SiteCalc Pay",
      ),
      el(
        "div",
        { className: "report-head-tag" },
        el("span", { className: "status-badge is-success" }, svgIcon("check"), "Paid · unlocked"),
        el("span", { className: "mini-label" }, "Verified on Fiber"),
      ),
    ),
    el(
      "div",
      { className: "report-title-block" },
      el("p", { className: "report-kicker" }, "Unlocked quantity report"),
      el("h2", { className: "report-title" }, report.tool === "boq" ? "Bill of quantities estimate" : "Concrete slab quantity schedule"),
      el(
        "p",
        { className: "report-subtitle" },
        report.tool === "boq"
          ? `${report.inputs.rows.length} line ${report.inputs.rows.length === 1 ? "item" : "items"} · contingency ${formatQty(report.inputs.contingencyPct)}% · ${report.results.currency}`
          : `${formatQty(report.inputs.lengthM)} × ${formatQty(report.inputs.widthM)} × ${formatQty(report.inputs.thicknessM)} m slab · mix ${report.results.mixLabel} · ${formatQty(report.inputs.wastagePct)}% wastage · ${report.results.truckSizeTonnes} t truck`,
      ),
    ),
    buildFacts(report, payment),
  ];
}

function buildSection(title, small, ...children) {
  return el(
    "section",
    { className: "report-section" },
    el("h3", {}, title, small ? el("small", {}, ` ${small}`) : null),
    ...children,
  );
}

function buildAssumptions(assumptions) {
  return el(
    "ul",
    { className: "assumption-list" },
    assumptions.map((line) => el("li", {}, line)),
  );
}

function buildDisclaimers(disclaimers) {
  const items = [];
  function add(label, text) {
    if (!text) return;
    items.push(el("div", { className: "disclaimer-item" }, el("strong", {}, label), el("p", {}, text)));
  }
  add("Quantity disclaimer", disclaimers.quantity);
  add("Price validity & date", disclaimers.priceValidity);
  add("Accessories checklist", disclaimers.accessories);
  return el("div", { className: "disclaimer-box" }, items);
}

function buildFooter(report) {
  return el(
    "footer",
    { className: "report-footer" },
    el("span", {}, el("strong", {}, "Report ID "), report.reportId),
    el("span", {}, el("strong", {}, "SHA-256 "), report.hash),
    el("span", {}, "Quantity estimate only — not structural design"),
  );
}

function receiptFact(label, value, { wide = false, mono = false, title = null } = {}) {
  return el(
    "div",
    { className: wide ? "receipt-wide" : "" },
    el("dt", {}, label),
    el("dd", { className: mono ? "mono" : "", title: title || null }, value),
  );
}

/* ---------- Receipt ---------- */

export function renderReceipt(container, unlocked) {
  const { report, payment } = unlocked;
  const receipt = report.receipt || {};
  const paidAt = payment.paidAt ?? receipt.paidAt ?? null;
  const amountCkb = payment.amountCkb ?? receipt.amountCkb ?? 1;
  const currency = payment.currency ?? receipt.currency ?? "";
  const paymentHash = payment.paymentHash ?? receipt.paymentHash ?? "";

  clear(container);
  container.append(
    el(
      "div",
      { className: "receipt-head" },
      el(
        "div",
        { className: "receipt-title" },
        el("span", { className: "receipt-check", "aria-hidden": "true" }, svgIcon("check")),
        el("div", {}, el("p", { className: "eyebrow" }, "Payment verified"), el("h3", {}, "Receipt")),
      ),
      el("span", { className: "status-badge is-success" }, "Paid · Success"),
    ),
    el(
      "dl",
      { className: "receipt-grid" },
      receiptFact("Report ID", report.reportId, { mono: true }),
      receiptFact("Amount", `${amountCkb} CKB · ${currency}`),
      receiptFact("Paid at", formatDateTime(paidAt), { title: paidAt || null }),
      receiptFact("Tool", toolName(report.tool)),
      receiptFact("Payment hash", paymentHash, { wide: true, mono: true }),
      receiptFact("Report SHA-256 (canonical inputs + results)", report.hash, { wide: true, mono: true }),
    ),
  );
}

/* ---------- Concrete slab report ---------- */

function statCard(label, value, detail) {
  return el(
    "div",
    { className: "stat-card" },
    el("span", { className: "mini-label" }, label),
    el("div", { className: "stat-value" }, value),
    el("p", { className: "stat-detail" }, detail),
  );
}

function totalsLine(label, value, grand = false) {
  return el(
    "div",
    { className: grand ? "totals-line is-grand" : "totals-line" },
    el("span", {}, label),
    el("strong", {}, value),
  );
}

export function renderSlabReport(container, unlocked, options = {}) {
  const { report, payment } = unlocked;
  const inputs = report.inputs;
  const results = report.results;
  const volumes = results.volumes;
  const materials = results.materials;
  const costs = results.costs;
  const currency = results.currency;
  const checkedAccessories =
    options.checkedAccessories instanceof Set ? options.checkedAccessories : new Set(options.checkedAccessories || []);
  const onToggle = typeof options.onAccessoryToggle === "function" ? options.onAccessoryToggle : null;

  clear(container);
  container.append(...buildReportHeader(report, payment));

  const volumeRows = [
    {
      cells: [
        { text: "Wet volume (net)", main: true },
        { text: "L × W × T" },
        { text: `${formatNumber(volumes.wetNetM3, 2)} m³`, num: true, strong: true },
      ],
    },
    {
      cells: [
        { text: "Wet volume incl. wastage", main: true },
        { text: `wet × (1 + ${formatQty(inputs.wastagePct)}%)` },
        { text: `${formatNumber(volumes.wetGrossM3, 2)} m³`, num: true },
      ],
    },
    {
      cells: [
        { text: "Dry volume (net)", main: true },
        { text: `wet × ${results.dryFactor}` },
        { text: `${formatNumber(volumes.dryNetM3, 2)} m³`, num: true },
      ],
    },
    {
      cells: [
        { text: "Dry volume incl. wastage", main: true },
        { text: `wet incl. wastage × ${results.dryFactor}` },
        { text: `${formatNumber(volumes.dryGrossM3, 2)} m³`, num: true, strong: true },
      ],
    },
  ];
  container.append(
    buildSection(
      "Volume summary",
      "(net vs gross)",
      el(
        "p",
        { className: "report-lead" },
        `Wet volume is the free-preview headline. Wastage of ${formatQty(inputs.wastagePct)}% is applied before the ${results.dryFactor} dry-volume factor, so it increases cement, sand and granite together.`,
      ),
      buildTable(["Stage", "Basis", { label: "Volume", num: true }], volumeRows),
    ),
  );

  const materialRows = [
    {
      cells: [
        { text: "Cement", main: true, sub: `${formatQty(materials.cement.bagSizeKg)} kg bags · ${formatNumber(results.densities.cementKgM3, 0)} kg/m³` },
        { text: `${formatNumber(materials.cement.netKg, 1)} kg`, num: true },
        {
          text: `${formatNumber(materials.cement.grossKg, 1)} kg`,
          sub: `${formatNumber(materials.cement.bagsExact, 2)} bags`,
          num: true,
        },
        {
          text: `${materials.cement.orderBags} ${materials.cement.orderBags === 1 ? "bag" : "bags"}`,
          sub: `${formatNumber(materials.cement.orderedKg, 1)} kg ordered`,
          num: true,
          strong: true,
        },
        { text: formatMoney(materials.cement.unitRate, currency), sub: "per bag", num: true },
        { text: formatMoney(costs.cement, currency), num: true, strong: true },
      ],
    },
    {
      cells: [
        { text: "Sand", main: true, sub: `Fine aggregate · ${formatNumber(results.densities.sandTonnesM3, 2)} t/m³` },
        { text: `${formatNumber(materials.sand.netM3, 2)} m³`, num: true },
        {
          text: `${formatNumber(materials.sand.grossM3, 2)} m³`,
          sub: `${formatNumber(materials.sand.tonnes, 2)} t`,
          num: true,
        },
        {
          text: `${formatNumber(materials.sand.grossM3, 2)} m³`,
          sub: `${formatNumber(materials.sand.tonnes, 2)} t · ${tripText(materials.sand.trips)}`,
          num: true,
          strong: true,
        },
        { text: formatMoney(materials.sand.unitRate, currency), sub: "per m³", num: true },
        { text: formatMoney(costs.sand, currency), num: true, strong: true },
      ],
    },
    {
      cells: [
        { text: "Granite", main: true, sub: `Coarse aggregate · ${formatNumber(results.densities.graniteTonnesM3, 2)} t/m³` },
        { text: `${formatNumber(materials.granite.netM3, 2)} m³`, num: true },
        {
          text: `${formatNumber(materials.granite.grossM3, 2)} m³`,
          sub: `${formatNumber(materials.granite.tonnes, 2)} t`,
          num: true,
        },
        {
          text: `${formatNumber(materials.granite.grossM3, 2)} m³`,
          sub: `${formatNumber(materials.granite.tonnes, 2)} t · ${tripText(materials.granite.trips)}`,
          num: true,
          strong: true,
        },
        { text: formatMoney(materials.granite.unitRate, currency), sub: "per m³", num: true },
        { text: formatMoney(costs.granite, currency), num: true, strong: true },
      ],
    },
  ];
  container.append(
    buildSection(
      "Material split & order schedule",
      "(net and gross shown separately)",
      el(
        "p",
        { className: "report-lead" },
        "Net quantities exclude wastage; gross quantities include it. Cement is ordered in whole bags. Sand and granite order quantities are gross volumes, with loads rounded up separately for the selected truck.",
      ),
      buildTable(
        [
          "Material",
          { label: "Net quantity", num: true },
          { label: "Gross incl. wastage", num: true },
          { label: "Order quantity", num: true },
          { label: "Unit rate", num: true },
          { label: "Cost", num: true },
        ],
        materialRows,
      ),
    ),
  );

  container.append(
    buildSection(
      "Delivery & mixing",
      "(truck trips and water)",
      el(
        "div",
        { className: "stat-grid" },
        statCard(
          "Sand delivery",
          `${formatNumber(materials.sand.tonnes, 2)} t`,
          `${formatNumber(materials.sand.grossM3, 2)} m³ at ${formatNumber(results.densities.sandTonnesM3, 2)} t/m³ → ${tripText(materials.sand.trips)} on a ${materials.sand.truckSizeTonnes} t truck.`,
        ),
        statCard(
          "Granite delivery",
          `${formatNumber(materials.granite.tonnes, 2)} t`,
          `${formatNumber(materials.granite.grossM3, 2)} m³ at ${formatNumber(results.densities.graniteTonnesM3, 2)} t/m³ → ${tripText(materials.granite.trips)} on a ${materials.granite.truckSizeTonnes} t truck.`,
        ),
        statCard(
          "Mixing water",
          `${formatNumber(results.water.liters, 1)} L`,
          `w/c ${formatQty(results.water.waterCementRatio)} × ${formatNumber(materials.cement.grossKg, 1)} kg gross cement. Informational only — not costed.`,
        ),
      ),
    ),
  );

  container.append(
    buildSection(
      "Cost estimate",
      `(${currency})`,
      el(
        "div",
        { className: "totals-box" },
        totalsLine(`Cement — ${materials.cement.orderBags} ${materials.cement.orderBags === 1 ? "bag" : "bags"} × ${formatMoney(materials.cement.unitRate, currency)}`, formatMoney(costs.cement, currency)),
        totalsLine(`Sand — ${formatNumber(materials.sand.grossM3, 2)} m³ gross × ${formatMoney(materials.sand.unitRate, currency)}`, formatMoney(costs.sand, currency)),
        totalsLine(`Granite — ${formatNumber(materials.granite.grossM3, 2)} m³ gross × ${formatMoney(materials.granite.unitRate, currency)}`, formatMoney(costs.granite, currency)),
        totalsLine("Estimated material cost", formatMoney(costs.total, currency), true),
        el(
          "p",
          { className: "totals-note" },
          "Uses whole ordered cement bags, gross sand and granite volumes, and your entered unit rates. Water, accessories, reinforcement, formwork, labour, haulage, taxes and overheads are excluded.",
        ),
      ),
    ),
  );

  const checklistItems = ACCESSORIES.map((accessory) => {
    const inputId = `acc-${report.reportId}-${accessory.id}`;
    return el(
      "label",
      { className: "checklist-item", attrs: { for: inputId } },
      el("input", {
        type: "checkbox",
        id: inputId,
        checked: checkedAccessories.has(accessory.id),
        dataset: { accessory: accessory.id },
        on: onToggle
          ? {
              change: (event) => onToggle(accessory.id, event.target.checked),
            }
          : undefined,
      }),
      el("span", {}, accessory.label),
    );
  });
  container.append(
    buildSection(
      "Accessories checklist",
      "(site check only · not costed)",
      el("div", { className: "checklist" }, checklistItems),
      el(
        "p",
        { className: "checklist-note" },
        "Binding wire, BRC mesh, DPM/polythene and nails have no defensible quantity formula in this estimator, so they are a site reminder only and are excluded from the estimated total.",
      ),
    ),
  );

  container.append(buildSection("Assumptions & method", null, buildAssumptions(report.assumptions)));
  container.append(buildSection("Disclaimers & price validity", null, buildDisclaimers(report.disclaimers)));
  container.append(buildFooter(report));
}

/* ---------- Quick BOQ report ---------- */

export function renderBoqReport(container, unlocked) {
  const { report, payment } = unlocked;
  const inputs = report.inputs;
  const results = report.results;
  const currency = results.currency;
  const totals = results.totals;

  clear(container);
  container.append(...buildReportHeader(report, payment));

  const rows = results.rows.map((row) => ({
    cells: [
      { text: String(row.line) },
      { text: row.item, main: true },
      { text: row.unit },
      { text: formatQty(row.qty), num: true },
      { text: formatMoney(row.unitPrice, currency), num: true },
      { text: formatMoney(row.amount, currency), num: true, strong: true },
    ],
  }));

  container.append(
    buildSection(
      "Bill of quantities",
      `(${inputs.rows.length} ${inputs.rows.length === 1 ? "line" : "lines"})`,
      el(
        "p",
        { className: "report-lead" },
        "Line amount = quantity × unit price, rounded to 2 decimals. Subtotal is the sum of the rounded line amounts, then contingency is applied.",
      ),
      buildTable(
        [
          "Line",
          "Item",
          "Unit",
          { label: "Qty", num: true },
          { label: "Unit price", num: true },
          { label: "Amount", num: true },
        ],
        rows,
      ),
      el(
        "div",
        { className: "totals-box" },
        totalsLine("Subtotal (sum of rounded line amounts)", formatMoney(totals.subtotal, currency)),
        totalsLine(`Contingency (${formatQty(inputs.contingencyPct)}% of subtotal)`, formatMoney(totals.contingencyAmount, currency)),
        totalsLine("Estimated total", formatMoney(totals.total, currency), true),
        el(
          "p",
          { className: "totals-note" },
          "Contingency is calculated on the rounded subtotal. Taxes, overheads, profit, financing and haulage are excluded unless entered as their own rows.",
        ),
      ),
    ),
  );

  container.append(buildSection("Assumptions & method", null, buildAssumptions(report.assumptions)));
  container.append(buildSection("Disclaimers & price validity", null, buildDisclaimers(report.disclaimers)));
  container.append(buildFooter(report));
}

/* ---------- CSV export ---------- */

function csvGuard(text) {
  return /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const raw = csvGuard(String(value));
  if (/[",\r\n]/.test(raw) || /^\s|\s$/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

function csvRow(...cells) {
  return cells.map(csvCell).join(",");
}

export function buildSlabCsv(unlocked, checkedAccessories = []) {
  const { report, payment } = unlocked;
  const inputs = report.inputs;
  const results = report.results;
  const volumes = results.volumes;
  const materials = results.materials;
  const costs = results.costs;
  const checked =
    checkedAccessories instanceof Set ? checkedAccessories : new Set(checkedAccessories || []);
  const lines = [];
  const row = (...cells) => lines.push(csvRow(...cells));

  row("SiteCalc Pay", "Concrete slab report");
  row("Report ID", report.reportId);
  row("Report date", report.createdAt);
  row("Report SHA-256 (canonical inputs + results)", report.hash);
  row("Payment", `${payment.amountCkb} CKB (${payment.currency})`);
  row("Payment status", "Success / invoice Paid");
  row("Payment hash", payment.paymentHash);
  row("Paid at", payment.paidAt);
  row("");

  row("Inputs");
  row("Parameter", "Value");
  row("Length (m)", inputs.lengthM);
  row("Width (m)", inputs.widthM);
  row("Thickness (m)", inputs.thicknessM);
  row("Mix preset", inputs.mixPreset);
  row("Mix ratio (cement : sand : granite)", `${inputs.ratio.cement} : ${inputs.ratio.sand} : ${inputs.ratio.aggregate}`);
  row("Wastage (%)", inputs.wastagePct);
  row("Dry factor", results.dryFactor);
  row("Cement density (kg/m3)", inputs.cementDensityKgM3);
  row("Bag size (kg)", inputs.bagSizeKg);
  row("Water/cement ratio", inputs.waterCementRatio);
  row("Truck capacity (t)", inputs.truckSizeTonnes);
  row("Currency", inputs.currency);
  row("Cement rate per bag", inputs.rates.cementPerBag);
  row("Sand rate per m3", inputs.rates.sandPerM3);
  row("Granite rate per m3", inputs.rates.granitePerM3);
  row("");

  row("Volume summary");
  row("Stage", "Basis", "Volume (m3)");
  row("Wet volume (net)", "L * W * T", volumes.wetNetM3);
  row("Wet volume incl. wastage", `wet * (1 + wastage ${inputs.wastagePct}%)`, volumes.wetGrossM3);
  row("Dry volume (net)", `wet * ${results.dryFactor}`, volumes.dryNetM3);
  row("Dry volume incl. wastage", `wet incl. wastage * ${results.dryFactor}`, volumes.dryGrossM3);
  row("");

  row("Material schedule");
  row(
    "Material",
    "Net quantity",
    "Net unit",
    "Gross quantity",
    "Gross unit",
    "Order quantity",
    "Order unit",
    "Order detail",
    "Unit rate",
    "Currency",
    "Cost",
  );
  row(
    "Cement",
    materials.cement.netKg,
    "kg",
    materials.cement.grossKg,
    "kg",
    materials.cement.orderBags,
    "bags",
    `${materials.cement.orderBags} bags x ${materials.cement.bagSizeKg} kg = ${materials.cement.orderedKg} kg (${materials.cement.bagsExact} bags gross, rounded up)`,
    materials.cement.unitRate,
    results.currency,
    costs.cement,
  );
  row(
    "Sand",
    materials.sand.netM3,
    "m3",
    materials.sand.grossM3,
    "m3",
    materials.sand.grossM3,
    "m3",
    `${materials.sand.tonnes} t; ${tripText(materials.sand.trips)} on ${materials.sand.truckSizeTonnes} t truck`,
    materials.sand.unitRate,
    results.currency,
    costs.sand,
  );
  row(
    "Granite",
    materials.granite.netM3,
    "m3",
    materials.granite.grossM3,
    "m3",
    materials.granite.grossM3,
    "m3",
    `${materials.granite.tonnes} t; ${tripText(materials.granite.trips)} on ${materials.granite.truckSizeTonnes} t truck`,
    materials.granite.unitRate,
    results.currency,
    costs.granite,
  );
  row("");

  row("Delivery and water");
  row("Item", "Quantity", "Unit", "Detail");
  row("Sand delivery", materials.sand.tonnes, "t", `${formatNumber(materials.sand.tonnes, 2)} t over ${tripText(materials.sand.trips)} on ${materials.sand.truckSizeTonnes} t truck`);
  row("Granite delivery", materials.granite.tonnes, "t", `${formatNumber(materials.granite.tonnes, 2)} t over ${tripText(materials.granite.trips)} on ${materials.granite.truckSizeTonnes} t truck`);
  row("Mixing water", results.water.liters, "L", `w/c ${results.water.waterCementRatio}; informational, not costed`);
  row("");

  row("Cost estimate");
  row("Item", "Amount", "Currency");
  row("Cement", costs.cement, results.currency);
  row("Sand", costs.sand, results.currency);
  row("Granite", costs.granite, results.currency);
  row("Total estimated material cost", costs.total, results.currency);
  row("");

  row("Accessories checklist (site check only, not costed)");
  row("Item", "Site check");
  for (const accessory of ACCESSORIES) {
    row(accessory.label, checked.has(accessory.id) ? "Checked" : "Not checked / to verify");
  }
  row("");

  row("Assumptions");
  for (const line of report.assumptions) row(line);
  if (report.disclaimers.accessories) {
    row("");
    row("Accessories note", report.disclaimers.accessories);
  }
  row("");
  row("Disclaimers");
  row("Quantity", report.disclaimers.quantity);
  row("Price validity", report.disclaimers.priceValidity);

  return lines.join("\r\n");
}

export function buildBoqCsv(unlocked) {
  const { report, payment } = unlocked;
  const inputs = report.inputs;
  const results = report.results;
  const totals = results.totals;
  const lines = [];
  const row = (...cells) => lines.push(csvRow(...cells));

  row("SiteCalc Pay", "Quick BOQ report");
  row("Report ID", report.reportId);
  row("Report date", report.createdAt);
  row("Report SHA-256 (canonical inputs + results)", report.hash);
  row("Payment", `${payment.amountCkb} CKB (${payment.currency})`);
  row("Payment status", "Success / invoice Paid");
  row("Payment hash", payment.paymentHash);
  row("Paid at", payment.paidAt);
  row("");

  row("Inputs");
  row("Parameter", "Value");
  row("Contingency (%)", inputs.contingencyPct);
  row("Currency", inputs.currency);
  row("Line items", inputs.rows.length);
  row("");

  row("Bill of quantities");
  row("Line", "Item", "Unit", "Quantity", "Unit price", "Currency", "Amount");
  for (const line of results.rows) {
    row(line.line, line.item, line.unit, line.qty, line.unitPrice, results.currency, line.amount);
  }
  row("Subtotal", "", "", "", "", "", totals.subtotal);
  row(`Contingency (${inputs.contingencyPct}%)`, "", "", "", "", "", totals.contingencyAmount);
  row("Estimated total", "", "", "", "", "", totals.total);
  row("");

  row("Assumptions");
  for (const line of report.assumptions) row(line);
  row("");
  row("Disclaimers");
  row("Quantity", report.disclaimers.quantity);
  row("Price validity", report.disclaimers.priceValidity);

  return lines.join("\r\n");
}

export function csvFilename(tool, reportId) {
  return `sitecalc-${tool === "boq" ? "boq" : "slab"}-${reportId}.csv`;
}

export function downloadCsv(filename, csvText) {
  const blob = new Blob(["\uFEFF", csvText], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
