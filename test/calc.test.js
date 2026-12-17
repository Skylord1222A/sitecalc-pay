// Local calculation tests for lib/calc.js.
// Pure Node tests — no network, no Fiber nodes, no payments.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOQ_TEMPLATES,
  CURRENCIES,
  DEFAULT_SLAB_INPUTS,
  DRY_FACTOR,
  MAX_BOQ_ROWS,
  REPORT_VERSION,
  ValidationError,
  buildBoqAssumptions,
  buildBoqDisclaimers,
  buildSlabAssumptions,
  buildSlabDisclaimers,
  canonicalStringify,
  computeBoq,
  computeSlab,
  normalizeBoqInputs,
  normalizeSlabInputs,
  previewBoq,
  previewSlab,
  round2,
} from "../lib/calc.js";
import { sha256Hex } from "../lib/payments.js";

const REFERENCE_SLAB = {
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

const REFERENCE_BOQ = {
  rows: [
    { item: "9-inch blocks", unit: "pcs", qty: 100, unitPrice: 500 },
    { item: "Cement, 50 kg bags", unit: "bags", qty: 10, unitPrice: 9500 },
  ],
  contingencyPct: 10,
  currency: "NGN",
};

function normalizeSlab(overrides = {}) {
  return normalizeSlabInputs({
    ...REFERENCE_SLAB,
    ...overrides,
    rates: { ...REFERENCE_SLAB.rates, ...(overrides.rates || {}) },
  });
}

function normalizeBoq(overrides = {}) {
  return normalizeBoqInputs({ ...REFERENCE_BOQ, ...overrides });
}

function expectValidationError(fn, pattern, label) {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof ValidationError, `${label}: expected ValidationError, got ${thrown}`);
  assert.match(thrown.message, pattern, `${label}: unexpected message "${thrown.message}"`);
}

/* ---------- Reference concrete slab ---------- */

test("reference slab 6 × 4 × 0.15 m, 1:2:4, 5% wastage matches the required numbers", () => {
  const inputs = normalizeSlab();
  const result = computeSlab(inputs);

  // Required acceptance numbers from the brief.
  assert.equal(result.volumes.wetNetM3, 3.6); // wet 3.60 m³
  assert.equal(result.volumes.dryGrossM3, 5.82); // dry incl. wastage 5.82 m³
  assert.equal(result.materials.cement.grossKg, 1197.5); // cement 1197.5 kg
  assert.equal(result.materials.cement.orderBags, 24); // order 24 bags
  assert.equal(result.materials.sand.grossM3, 1.66); // sand 1.66 m³
  assert.equal(result.materials.granite.grossM3, 3.33); // aggregate 3.33 m³

  assert.equal(result.dryFactor, 1.54);
  assert.equal(DRY_FACTOR, 1.54);
  assert.equal(result.dryFactor, DRY_FACTOR);
  assert.equal(result.currency, "NGN");
  assert.equal(result.truckSizeTonnes, 20);
  assert.equal(result.mixPreset, "1:2:4");
  assert.equal(result.mixLabel, "1 : 2 : 4");
  assert.deepEqual(result.ratio, { cement: 1, sand: 2, aggregate: 4 });
});

test("reference slab keeps net and gross quantities separate", () => {
  const result = computeSlab(normalizeSlab());

  assert.deepEqual(result.volumes, {
    wetNetM3: 3.6,
    wetGrossM3: 3.78,
    dryNetM3: 5.54,
    dryGrossM3: 5.82,
  });

  assert.equal(result.materials.cement.netKg, 1140.5);
  assert.equal(result.materials.cement.grossKg, 1197.5);
  assert.equal(result.materials.cement.bagSizeKg, 50);
  assert.equal(result.materials.cement.bagsExact, 23.95);
  assert.equal(result.materials.cement.orderBags, 24);
  assert.equal(result.materials.cement.orderedKg, 1200);

  assert.equal(result.materials.sand.netM3, 1.58);
  assert.equal(result.materials.sand.grossM3, 1.66);
  assert.equal(result.materials.sand.tonnes, 2.66);
  assert.equal(result.materials.sand.truckSizeTonnes, 20);
  assert.equal(result.materials.sand.trips, 1);

  assert.equal(result.materials.granite.netM3, 3.17);
  assert.equal(result.materials.granite.grossM3, 3.33);
  assert.equal(result.materials.granite.tonnes, 4.99);
  assert.equal(result.materials.granite.truckSizeTonnes, 20);
  assert.equal(result.materials.granite.trips, 1);

  assert.deepEqual(result.densities, { cementKgM3: 1440, sandTonnesM3: 1.6, graniteTonnesM3: 1.5 });
});

test("reference slab water and cost estimate follow the stated method", () => {
  const result = computeSlab(normalizeSlab());

  assert.deepEqual(result.water, { waterCementRatio: 0.5, liters: 598.8, costed: false });

  // Cement is costed on ordered bags (24 × 9500), sand/granite on gross m³.
  assert.equal(result.materials.cement.cost, 228000);
  assert.equal(result.materials.sand.cost, 41580);
  assert.equal(result.materials.granite.cost, 116424);
  assert.deepEqual(result.costs, { cement: 228000, sand: 41580, granite: 116424, total: 386004 });
});

test("truck size selection changes trips per material", () => {
  // 20 × 10 × 0.2 m at 1:2:4, 5% wastage: wet 40, dry gross 64.68 m³.
  const base = { lengthM: 20, widthM: 10, thicknessM: 0.2 };

  const with10 = computeSlab(normalizeSlab({ ...base, truckSizeTonnes: 10 }));
  assert.equal(with10.truckSizeTonnes, 10);
  assert.equal(with10.materials.sand.truckSizeTonnes, 10);
  assert.equal(with10.materials.granite.truckSizeTonnes, 10);
  assert.equal(with10.materials.sand.grossM3, 18.48);
  assert.equal(with10.materials.sand.tonnes, 29.57);
  assert.equal(with10.materials.sand.trips, 3); // ceil(29.568 / 10)
  assert.equal(with10.materials.granite.grossM3, 36.96);
  assert.equal(with10.materials.granite.tonnes, 55.44);
  assert.equal(with10.materials.granite.trips, 6); // ceil(55.44 / 10)

  const with20 = computeSlab(normalizeSlab({ ...base, truckSizeTonnes: 20 }));
  assert.equal(with20.materials.sand.trips, 2); // ceil(29.568 / 20)
  assert.equal(with20.materials.granite.trips, 3); // ceil(55.44 / 20)

  const with30 = computeSlab(normalizeSlab({ ...base, truckSizeTonnes: 30 }));
  assert.equal(with30.materials.sand.trips, 1); // ceil(29.568 / 30)
  assert.equal(with30.materials.granite.trips, 2); // ceil(55.44 / 30)
});

test("zero wastage and alternate presets flow through wet/dry split", () => {
  // 1:1.5:3, 0% wastage, reference dimensions: dry = 3.6 × 1.54 = 5.544; parts total 5.5.
  const rich = computeSlab(
    normalizeSlab({ mixPreset: "1:1.5:3", wastagePct: 0, currency: "USD", rates: { cementPerBag: 10, sandPerM3: 20, granitePerM3: 30 } }),
  );
  assert.equal(rich.volumes.wetNetM3, 3.6);
  assert.equal(rich.volumes.wetGrossM3, 3.6);
  assert.equal(rich.volumes.dryNetM3, 5.54);
  assert.equal(rich.volumes.dryGrossM3, 5.54);
  assert.deepEqual(rich.ratio, { cement: 1, sand: 1.5, aggregate: 3 });
  assert.equal(rich.mixLabel, "1 : 1.5 : 3");
  // cement = 5.544 × (1/5.5) × 1440 = 1451.52 kg -> 1451.5; bags = 29.0304 -> 30
  assert.equal(rich.materials.cement.grossKg, 1451.5);
  assert.equal(rich.materials.cement.orderBags, 30);
  assert.equal(rich.materials.cement.cost, 300); // 30 × 10
  assert.equal(rich.costs.cement, 300);
  assert.equal(rich.water.liters, 725.8); // 1451.52 × 0.5 rounded to 1 dp
  assert.equal(rich.currency, "USD");

  const lean = computeSlab(normalizeSlab({ mixPreset: "1:3:6", wastagePct: 0 }));
  assert.deepEqual(lean.ratio, { cement: 1, sand: 3, aggregate: 6 });
  assert.equal(lean.mixLabel, "1 : 3 : 6");
  assert.equal(lean.volumes.dryGrossM3, 5.54);
  // cement = 5.544 × (1/10) × 1440 = 798.336 -> 798.3; bags = 15.96672 -> 16
  assert.equal(lean.materials.cement.grossKg, 798.3);
  assert.equal(lean.materials.cement.orderBags, 16);
});

test("custom mix ratio is honored and labelled", () => {
  const inputs = normalizeSlabInputs({
    ...REFERENCE_SLAB,
    mixPreset: "custom",
    wastagePct: 0,
    ratio: { cement: "1", sand: "1", aggregate: "2" },
  });
  const result = computeSlab(inputs);

  assert.deepEqual(result.ratio, { cement: 1, sand: 1, aggregate: 2 });
  assert.equal(result.mixLabel, "Custom (1 : 1 : 2)");
  // dry = 3.6 × 1.54 = 5.544; each quarter = 1.386
  assert.equal(result.materials.cement.grossKg, 1995.8); // 1.386 × 1440 = 1995.84 -> 1 dp
  assert.equal(result.materials.cement.orderBags, 40); // 39.9168 bags -> 40
  assert.equal(result.materials.sand.grossM3, 1.39);
  assert.equal(result.materials.granite.grossM3, 2.77);
});

test("preset mix ignores supplied ratio parts, custom requires them", () => {
  const preset = normalizeSlab({
    mixPreset: "1:3:6",
    ratio: { cement: 9, sand: 9, aggregate: 9 },
  });
  assert.deepEqual(preset.ratio, { cement: 1, sand: 3, aggregate: 6 });

  const custom = normalizeSlabInputs({
    ...REFERENCE_SLAB,
    mixPreset: "custom",
    ratio: { cement: 1, sand: 2, aggregate: 3.5 },
  });
  assert.deepEqual(custom.ratio, { cement: 1, sand: 2, aggregate: 3.5 });
});

test("numeric strings and lowercase currency are normalized for slab inputs", () => {
  const inputs = normalizeSlabInputs({
    lengthM: " 6 ",
    widthM: "4.0",
    thicknessM: "0.15",
    mixPreset: "1:2:4",
    wastagePct: "5",
    bagSizeKg: "50",
    waterCementRatio: "0.5",
    cementDensityKgM3: "1440",
    truckSizeTonnes: "20",
    currency: "ngn",
    rates: { cementPerBag: "9500", sandPerM3: "25000", granitePerM3: "35000" },
  });
  assert.equal(inputs.lengthM, 6);
  assert.equal(inputs.widthM, 4);
  assert.equal(inputs.currency, "NGN");
  assert.equal(inputs.truckSizeTonnes, 20);
  assert.deepEqual(inputs.rates, { cementPerBag: 9500, sandPerM3: 25000, granitePerM3: 35000 });
});

test("frozen defaults still validate and compute", () => {
  const inputs = normalizeSlabInputs(DEFAULT_SLAB_INPUTS);
  const result = computeSlab(inputs);
  assert.equal(result.volumes.wetNetM3, 3.6);
  assert.equal(result.materials.cement.orderBags, 24);
});

/* ---------- Quick BOQ ---------- */

test("reference BOQ totals follow line amounts, subtotal, contingency and total", () => {
  const inputs = normalizeBoq();
  const result = computeBoq(inputs);

  assert.equal(result.currency, "NGN");
  assert.equal(result.contingencyPct, 10);
  assert.deepEqual(result.rows, [
    { line: 1, item: "9-inch blocks", unit: "pcs", qty: 100, unitPrice: 500, amount: 50000 },
    { line: 2, item: "Cement, 50 kg bags", unit: "bags", qty: 10, unitPrice: 9500, amount: 95000 },
  ]);
  assert.deepEqual(result.totals, { subtotal: 145000, contingencyAmount: 14500, total: 159500 });
});

test("BOQ line amounts are rounded before summing and contingency is 0% friendly", () => {
  const inputs = normalizeBoq({
    rows: [
      { item: "Clip A", unit: "pc", qty: 1, unitPrice: 0.005 },
      { item: "Clip B", unit: "pc", qty: 1, unitPrice: 0.005 },
    ],
    contingencyPct: 0,
  });
  const result = computeBoq(inputs);
  assert.equal(result.rows[0].amount, 0.01);
  assert.equal(result.rows[1].amount, 0.01);
  assert.equal(result.totals.subtotal, 0.02); // sum of rounded lines, not round(0.01)
  assert.equal(result.totals.contingencyAmount, 0);
  assert.equal(result.totals.total, 0.02);

  const withContingency = computeBoq(
    normalizeBoq({
      rows: [{ item: "Cable", unit: "m", qty: 3, unitPrice: 1000 }],
      contingencyPct: 7.5,
    }),
  );
  assert.equal(withContingency.totals.subtotal, 3000);
  assert.equal(withContingency.totals.contingencyAmount, 225);
  assert.equal(withContingency.totals.total, 3225);
});

test("BOQ normalization trims text and accepts numeric strings", () => {
  const inputs = normalizeBoqInputs({
    rows: [{ item: "  Sand  ", unit: " m³ ", qty: "2.5", unitPrice: "25000" }],
    contingencyPct: "5",
    currency: "usd",
  });
  assert.deepEqual(inputs.rows, [{ item: "Sand", unit: "m³", qty: 2.5, unitPrice: 25000 }]);
  assert.equal(inputs.contingencyPct, 5);
  assert.equal(inputs.currency, "USD");
});

test("every bundled BOQ template is valid and computes", () => {
  assert.equal(BOQ_TEMPLATES.length, 5);
  const ids = new Set();
  for (const template of BOQ_TEMPLATES) {
    assert.ok(!ids.has(template.id), `duplicate template id ${template.id}`);
    ids.add(template.id);
    assert.ok(template.rows.length > 0);
    const inputs = normalizeBoqInputs({
      rows: template.rows,
      contingencyPct: template.contingencyPct,
      currency: "NGN",
    });
    const result = computeBoq(inputs);
    assert.equal(result.rows.length, template.rows.length);
    assert.ok(result.totals.total > 0);
    assert.ok(result.totals.total >= result.totals.subtotal);
  }
});

/* ---------- Previews stay headline-only ---------- */

test("free previews expose only headline fields (no schedule, rates, costs or volumes)", () => {
  const slabInputs = normalizeSlab();
  const slabPreview = previewSlab(slabInputs);
  assert.deepEqual(Object.keys(slabPreview).sort(), [
    "currency",
    "headline",
    "mixLabel",
    "wastagePct",
    "wetVolumeM3",
    "wetVolumeText",
  ]);
  assert.equal(slabPreview.wetVolumeM3, 3.6);
  assert.equal(slabPreview.wetVolumeText, "3.60");
  assert.equal(slabPreview.currency, "NGN");
  assert.equal(slabPreview.headline, "3.60 m³ wet concrete");
  const slabText = JSON.stringify(slabPreview).toLowerCase();
  for (const forbidden of ["cement", "sand", "granite", "cost", "bags", "trips", "dry"]) {
    assert.ok(!slabText.includes(forbidden), `slab preview must not leak "${forbidden}"`);
  }

  const boqInputs = normalizeBoq();
  const boqPreview = previewBoq(boqInputs);
  assert.deepEqual(Object.keys(boqPreview).sort(), [
    "contingencyPct",
    "currency",
    "headline",
    "headlineTotal",
    "itemCount",
  ]);
  assert.equal(boqPreview.headlineTotal, 159500);
  assert.equal(boqPreview.itemCount, 2);
  assert.equal(boqPreview.currency, "NGN");
  assert.match(boqPreview.headline, /159,500/);
  const boqText = JSON.stringify(boqPreview).toLowerCase();
  for (const forbidden of ["rows", "blocks", "cement", "amount", "subtotal"]) {
    assert.ok(!boqText.includes(forbidden), `BOQ preview must not leak "${forbidden}"`);
  }
});

/* ---------- Canonical JSON + hashing ---------- */

test("canonical JSON is key-order independent and hash-stable", () => {
  const a = { version: REPORT_VERSION, tool: "slab", inputs: { b: 2, a: 1 }, results: { z: [1, 2], a: "x" } };
  const b = { results: { a: "x", z: [1, 2] }, inputs: { a: 1, b: 2 }, tool: "slab", version: REPORT_VERSION };
  const c = { results: { a: "x", z: [2, 1] }, inputs: { a: 1, b: 2 }, tool: "slab", version: REPORT_VERSION };

  assert.equal(canonicalStringify(a), canonicalStringify(b));
  assert.notEqual(canonicalStringify(a), canonicalStringify(c));
  assert.equal(canonicalStringify({ n: -0 }), '{"n":0}');
  assert.equal(canonicalStringify({ skip: undefined, keep: null }), '{"keep":null}');
  assert.throws(() => canonicalStringify({ bad: Number.NaN }), TypeError);
  assert.throws(() => canonicalStringify(Infinity), TypeError);
  assert.throws(() => canonicalStringify({ fn: () => {} }), TypeError);

  assert.equal(sha256Hex(canonicalStringify(a)), sha256Hex(canonicalStringify(b)));
  assert.notEqual(sha256Hex(canonicalStringify(a)), sha256Hex(canonicalStringify(c)));
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("round2 handles ordinary and sub-cent values deterministically", () => {
  assert.equal(round2(1.004), 1);
  assert.equal(round2(1.006), 1.01);
  assert.equal(round2(0.004), 0);
  assert.equal(round2(0.006), 0.01);
  assert.equal(round2(0.005), 0.01);
  assert.equal(round2(159500), 159500);
});

test("assumptions and disclaimers include date-bound price validity", () => {
  const slabInputs = normalizeSlab();
  const slabResults = computeSlab(slabInputs);
  const slabAssumptions = buildSlabAssumptions(slabInputs, slabResults);
  assert.ok(Array.isArray(slabAssumptions) && slabAssumptions.length >= 4);
  assert.ok(slabAssumptions.some((line) => line.includes("1.54")));
  const slabDisclaimers = buildSlabDisclaimers("2026-12-17");
  assert.match(slabDisclaimers.quantity, /not a structural design/i);
  assert.match(slabDisclaimers.priceValidity, /2026-12-17/);
  assert.match(slabDisclaimers.priceValidity, /not live quotations/i);
  assert.match(slabDisclaimers.accessories, /checklist/i);

  const boqInputs = normalizeBoq();
  const boqResults = computeBoq(boqInputs);
  const boqAssumptions = buildBoqAssumptions(boqInputs, boqResults);
  assert.ok(Array.isArray(boqAssumptions) && boqAssumptions.length >= 4);
  assert.ok(boqAssumptions.some((line) => line.includes("subtotal")));
  const boqDisclaimers = buildBoqDisclaimers("2026-12-17");
  assert.match(boqDisclaimers.quantity, /not a structural design/i);
  assert.match(boqDisclaimers.priceValidity, /2026-12-17/);
});

/* ---------- Invalid input rejection ---------- */

test("invalid slab inputs are rejected with clear messages", () => {
  const cases = [
    ["null inputs", null, /Slab inputs must be an object/],
    ["array inputs", [], /Slab inputs must be an object/],
    ["string inputs", "slab", /Slab inputs must be an object/],
    ["zero length", { ...REFERENCE_SLAB, lengthM: 0 }, /Length must be at least 0\.01/],
    ["negative width", { ...REFERENCE_SLAB, widthM: -1 }, /Width must be at least 0\.01/],
    ["empty thickness", { ...REFERENCE_SLAB, thicknessM: "" }, /Thickness must be a number/],
    ["unit-suffixed length", { ...REFERENCE_SLAB, lengthM: "6m" }, /Length must be a number/],
    ["NaN length", { ...REFERENCE_SLAB, lengthM: Number.NaN }, /Length must be a finite number/],
    ["boolean length", { ...REFERENCE_SLAB, lengthM: true }, /Length must be a number/],
    ["thickness too big", { ...REFERENCE_SLAB, thicknessM: 11 }, /Thickness must not exceed 10/],
    ["wastage negative", { ...REFERENCE_SLAB, wastagePct: -1 }, /Wastage % must be at least 0/],
    ["wastage over 100", { ...REFERENCE_SLAB, wastagePct: 101 }, /Wastage % must not exceed 100/],
    ["bag size zero", { ...REFERENCE_SLAB, bagSizeKg: 0 }, /Bag size must be at least 1/],
    ["w/c too low", { ...REFERENCE_SLAB, waterCementRatio: 0.1 }, /Water\/cement ratio must be at least 0\.2/],
    ["w/c too high", { ...REFERENCE_SLAB, waterCementRatio: 2 }, /Water\/cement ratio must not exceed 1\.5/],
    ["cement density too low", { ...REFERENCE_SLAB, cementDensityKgM3: 100 }, /Cement density must be at least 500/],
    ["unknown mix preset", { ...REFERENCE_SLAB, mixPreset: "1:2:3" }, /Mix preset must be/],
    ["custom without ratio", { ...REFERENCE_SLAB, mixPreset: "custom" }, /Custom mix ratio requires cement, sand and aggregate parts/],
    ["custom zero part", { ...REFERENCE_SLAB, mixPreset: "custom", ratio: { cement: 0, sand: 2, aggregate: 4 } }, /Cement parts must be at least 0\.1/],
    ["bad truck size", { ...REFERENCE_SLAB, truckSizeTonnes: 15 }, /Truck size must be 10, 20 or 30 tonnes/],
    ["short currency", { ...REFERENCE_SLAB, currency: "US" }, /Currency must be a 3-letter currency code/],
    ["numeric currency", { ...REFERENCE_SLAB, currency: "123" }, /Currency must be a 3-letter currency code/],
    ["missing rates", { ...REFERENCE_SLAB, rates: undefined }, /Unit rates are required/],
    ["negative cement rate", { ...REFERENCE_SLAB, rates: { ...REFERENCE_SLAB.rates, cementPerBag: -5 } }, /Cement price per bag must be at least 0/],
    ["missing granite rate", { ...REFERENCE_SLAB, rates: { cementPerBag: 9500, sandPerM3: 25000 } }, /Granite price per m³ must be a number/],
    ["text sand rate", { ...REFERENCE_SLAB, rates: { ...REFERENCE_SLAB.rates, sandPerM3: "cheap" } }, /Sand price per m³ must be a number/],
  ];

  for (const [label, input, pattern] of cases) {
    expectValidationError(() => normalizeSlabInputs(input), pattern, label);
  }
});

test("invalid BOQ inputs are rejected with clear messages", () => {
  const row = { item: "Blocks", unit: "pcs", qty: 1, unitPrice: 100 };
  const cases = [
    ["null inputs", null, /BOQ inputs must be an object/],
    ["missing rows", { contingencyPct: 10, currency: "NGN" }, /BOQ rows must be an array/],
    ["empty rows", { rows: [], contingencyPct: 10, currency: "NGN" }, /Add at least one BOQ row/],
    [
      "too many rows",
      { rows: Array.from({ length: MAX_BOQ_ROWS + 1 }, () => ({ ...row })), contingencyPct: 10, currency: "NGN" },
      /at most 100 rows/,
    ],
    ["row not object", { rows: ["Blocks"], contingencyPct: 10, currency: "NGN" }, /Row 1 must be an object/],
    ["blank item", { rows: [{ ...row, item: "   " }], contingencyPct: 10, currency: "NGN" }, /Row 1 item is required/],
    ["numeric item", { rows: [{ ...row, item: 42 }], contingencyPct: 10, currency: "NGN" }, /Row 1 item must be text/],
    [
      "item too long",
      { rows: [{ ...row, item: "x".repeat(121) }], contingencyPct: 10, currency: "NGN" },
      /Row 1 item must be 120 characters or fewer/,
    ],
    ["blank unit", { rows: [{ ...row, unit: "" }], contingencyPct: 10, currency: "NGN" }, /Row 1 unit is required/],
    ["zero qty", { rows: [{ ...row, qty: 0 }], contingencyPct: 10, currency: "NGN" }, /Row 1 quantity must be greater than 0/],
    ["negative qty", { rows: [{ ...row, qty: -2 }], contingencyPct: 10, currency: "NGN" }, /Row 1 quantity must be greater than 0/],
    ["comma qty", { rows: [{ ...row, qty: "1,000" }], contingencyPct: 10, currency: "NGN" }, /Row 1 quantity must be a number/],
    ["hex qty", { rows: [{ ...row, qty: "0x10" }], contingencyPct: 10, currency: "NGN" }, /Row 1 quantity must be a number/],
    ["negative unit price", { rows: [{ ...row, unitPrice: -1 }], contingencyPct: 10, currency: "NGN" }, /Row 1 unit price must be at least 0/],
    [
      "second row qty error",
      { rows: [row, { ...row, qty: 0 }], contingencyPct: 10, currency: "NGN" },
      /Row 2 quantity must be greater than 0/,
    ],
    ["contingency negative", { rows: [row], contingencyPct: -1, currency: "NGN" }, /Contingency % must be at least 0/],
    ["contingency over 100", { rows: [row], contingencyPct: 150, currency: "NGN" }, /Contingency % must not exceed 100/],
    ["contingency empty", { rows: [row], contingencyPct: "", currency: "NGN" }, /Contingency % must be a number/],
    ["short currency", { rows: [row], contingencyPct: 10, currency: "N" }, /Currency must be a 3-letter currency code/],
  ];

  for (const [label, input, pattern] of cases) {
    expectValidationError(() => normalizeBoqInputs(input), pattern, label);
  }
});

test("known currency list is present for the UI", () => {
  const codes = CURRENCIES.map((currency) => currency.code);
  assert.ok(codes.includes("NGN"));
  assert.ok(codes.includes("USD"));
  assert.ok(codes.every((code) => /^[A-Z]{3}$/.test(code)));
});
