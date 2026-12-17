export const REPORT_VERSION = 1;
export const DRY_FACTOR = 1.54;
export const SAND_DENSITY_T_PER_M3 = 1.6;
export const GRANITE_DENSITY_T_PER_M3 = 1.5;
export const TRUCK_SIZES_TONNES = Object.freeze([10, 20, 30]);
export const MAX_BOQ_ROWS = 100;

export const MIX_PRESETS = Object.freeze({
  "1:1.5:3": Object.freeze({
    id: "1:1.5:3",
    label: "1 : 1.5 : 3",
    ratio: Object.freeze({ cement: 1, sand: 1.5, aggregate: 3 }),
    hint: "Rich mix",
  }),
  "1:2:4": Object.freeze({
    id: "1:2:4",
    label: "1 : 2 : 4",
    ratio: Object.freeze({ cement: 1, sand: 2, aggregate: 4 }),
    hint: "General slab mix",
  }),
  "1:3:6": Object.freeze({
    id: "1:3:6",
    label: "1 : 3 : 6",
    ratio: Object.freeze({ cement: 1, sand: 3, aggregate: 6 }),
    hint: "Leaner mix",
  }),
  custom: Object.freeze({
    id: "custom",
    label: "Custom",
    ratio: null,
    hint: "Your own parts",
  }),
});

export const CURRENCIES = Object.freeze([
  { code: "NGN", name: "Nigerian naira" },
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "Pound sterling" },
  { code: "GHS", name: "Ghanaian cedi" },
  { code: "KES", name: "Kenyan shilling" },
  { code: "ZAR", name: "South African rand" },
  { code: "XOF", name: "West African CFA franc" },
]);

export const ACCESSORIES = Object.freeze([
  { id: "bindingWire", label: "Binding wire" },
  { id: "brcMesh", label: "BRC mesh" },
  { id: "dpm", label: "DPM / polythene" },
  { id: "nails", label: "Nails" },
]);

export const DEFAULT_SLAB_INPUTS = Object.freeze({
  lengthM: 6,
  widthM: 4,
  thicknessM: 0.15,
  mixPreset: "1:2:4",
  ratio: Object.freeze({ cement: 1, sand: 2, aggregate: 4 }),
  wastagePct: 5,
  bagSizeKg: 50,
  waterCementRatio: 0.5,
  cementDensityKgM3: 1440,
  truckSizeTonnes: 20,
  currency: "NGN",
  rates: Object.freeze({
    cementPerBag: 9500,
    sandPerM3: 25000,
    granitePerM3: 35000,
  }),
});

export const BOQ_TEMPLATES = Object.freeze([
  Object.freeze({
    id: "blockwork",
    name: "Blockwork & plaster",
    description: "Blocks, cement, sand, binding wire and labour for a small blockwork job.",
    contingencyPct: 10,
    rows: Object.freeze([
      { item: "9-inch hollow blocks", unit: "pcs", qty: 450, unitPrice: 600 },
      { item: "Cement, 50 kg bags", unit: "bags", qty: 55, unitPrice: 9500 },
      { item: "Sharp sand (blockwork)", unit: "m³", qty: 12, unitPrice: 25000 },
      { item: "Plaster sand (fine)", unit: "m³", qty: 4, unitPrice: 28000 },
      { item: "Binding wire", unit: "kg", qty: 8, unitPrice: 2500 },
      { item: "Blockwork labour", unit: "m²", qty: 90, unitPrice: 2800 },
      { item: "Plastering labour", unit: "m²", qty: 180, unitPrice: 1600 },
    ]),
  }),
  Object.freeze({
    id: "slab",
    name: "Reinforced slab materials",
    description: "Concrete materials, mesh, damp-proof membrane, formwork and placing labour.",
    contingencyPct: 5,
    rows: Object.freeze([
      { item: "Cement, 50 kg bags", unit: "bags", qty: 45, unitPrice: 9500 },
      { item: "Sharp sand", unit: "m³", qty: 7, unitPrice: 25000 },
      { item: "Granite (19 mm)", unit: "m³", qty: 14, unitPrice: 35000 },
      { item: "BRC mesh A142", unit: "sheets", qty: 12, unitPrice: 42000 },
      { item: "DPM polythene 1000g", unit: "m²", qty: 100, unitPrice: 1800 },
      { item: "Timber formwork", unit: "m²", qty: 45, unitPrice: 4500 },
      { item: "Concrete labour (place & finish)", unit: "m³", qty: 15, unitPrice: 25000 },
    ]),
  }),
  Object.freeze({
    id: "roof",
    name: "Roof carcass (timber)",
    description: "Rafters, ridge members, nails, treatment and carpentry labour.",
    contingencyPct: 10,
    rows: Object.freeze([
      { item: "2x4 softwood rafters", unit: "pcs", qty: 80, unitPrice: 3500 },
      { item: "2x6 softwood ridge / hip", unit: "pcs", qty: 18, unitPrice: 6500 },
      { item: "Roofing nails", unit: "kg", qty: 12, unitPrice: 2500 },
      { item: "Twist nails / screws", unit: "kg", qty: 6, unitPrice: 3200 },
      { item: "Timber treatment", unit: "L", qty: 20, unitPrice: 4500 },
      { item: "Carpenter labour", unit: "m²", qty: 120, unitPrice: 2200 },
    ]),
  }),
  Object.freeze({
    id: "electrical",
    name: "Electrical rough-in",
    description: "Cables, conduits, boxes, accessories, board and electrician time.",
    contingencyPct: 5,
    rows: Object.freeze([
      { item: "2.5 mm² copper cable", unit: "coil", qty: 8, unitPrice: 48000 },
      { item: "1.5 mm² copper cable", unit: "coil", qty: 6, unitPrice: 32000 },
      { item: "20 mm PVC conduit", unit: "length", qty: 60, unitPrice: 2800 },
      { item: "PVC junction boxes", unit: "pcs", qty: 80, unitPrice: 700 },
      { item: "13A double sockets", unit: "pcs", qty: 24, unitPrice: 5500 },
      { item: "1-gang switches", unit: "pcs", qty: 20, unitPrice: 2500 },
      { item: "Distribution board", unit: "pcs", qty: 1, unitPrice: 95000 },
      { item: "Electrician labour", unit: "hr", qty: 80, unitPrice: 10000 },
    ]),
  }),
  Object.freeze({
    id: "plumbing",
    name: "Plumbing first fix",
    description: "PPR pipework, fittings, sanitary ware and plumber time.",
    contingencyPct: 10,
    rows: Object.freeze([
      { item: "20 mm PPR pipe", unit: "length", qty: 30, unitPrice: 5500 },
      { item: "25 mm PPR pipe", unit: "length", qty: 18, unitPrice: 7500 },
      { item: "PPR fittings (assorted)", unit: "pcs", qty: 80, unitPrice: 900 },
      { item: "WC suite", unit: "set", qty: 3, unitPrice: 145000 },
      { item: "Wash hand basin", unit: "set", qty: 2, unitPrice: 65000 },
      { item: "Shower mixer", unit: "set", qty: 2, unitPrice: 85000 },
      { item: "Plumber labour", unit: "hr", qty: 64, unitPrice: 9000 },
    ]),
  }),
]);

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const rounded = Math.round((scaled + Number.EPSILON * Math.sign(scaled)) ) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function round1(value) {
  return roundTo(value, 1);
}

export function round2(value) {
  return roundTo(value, 2);
}

function ceilWhole(value) {
  if (value <= 0) return 0;
  return Math.ceil(value - 1e-9);
}

function readNumber(value, label, { min = -Infinity, max = Infinity, minExclusive = false } = {}) {
  let number;
  if (typeof value === "number") {
    number = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || !NUMBER_PATTERN.test(trimmed)) {
      throw new ValidationError(`${label} must be a number.`);
    }
    number = Number(trimmed);
  } else {
    throw new ValidationError(`${label} must be a number.`);
  }
  if (!Number.isFinite(number)) {
    throw new ValidationError(`${label} must be a finite number.`);
  }
  if (minExclusive ? number <= min : number < min) {
    throw new ValidationError(`${label} must be ${minExclusive ? "greater than" : "at least"} ${min}.`);
  }
  if (number > max) {
    throw new ValidationError(`${label} must not exceed ${max}.`);
  }
  return number;
}

function readText(value, label, { minLength = 1, maxLength = 120 } = {}) {
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be text.`);
  }
  const text = value.trim();
  if (text.length < minLength) {
    throw new ValidationError(`${label} is required.`);
  }
  if (text.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or fewer.`);
  }
  return text;
}

function readCurrency(value, label = "Currency") {
  const text = readText(value, label, { maxLength: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(text)) {
    throw new ValidationError(`${label} must be a 3-letter currency code.`);
  }
  return text;
}

export function normalizeSlabInputs(raw) {
  if (!isRecord(raw)) {
    throw new ValidationError("Slab inputs must be an object.");
  }

  const mixPreset = readText(raw.mixPreset, "Mix preset", { maxLength: 20 });
  if (!Object.prototype.hasOwnProperty.call(MIX_PRESETS, mixPreset)) {
    throw new ValidationError("Mix preset must be 1:1.5:3, 1:2:4, 1:3:6 or custom.");
  }

  let ratio;
  if (mixPreset === "custom") {
    if (!isRecord(raw.ratio)) {
      throw new ValidationError("Custom mix ratio requires cement, sand and aggregate parts.");
    }
    ratio = {
      cement: readNumber(raw.ratio.cement, "Cement parts", { min: 0.1, max: 100 }),
      sand: readNumber(raw.ratio.sand, "Sand parts", { min: 0.1, max: 100 }),
      aggregate: readNumber(raw.ratio.aggregate, "Aggregate parts", { min: 0.1, max: 100 }),
    };
  } else {
    const presetRatio = MIX_PRESETS[mixPreset].ratio;
    ratio = { cement: presetRatio.cement, sand: presetRatio.sand, aggregate: presetRatio.aggregate };
  }

  const truckSizeTonnes = readNumber(raw.truckSizeTonnes, "Truck size", { min: 10, max: 30 });
  if (!TRUCK_SIZES_TONNES.includes(truckSizeTonnes)) {
    throw new ValidationError("Truck size must be 10, 20 or 30 tonnes.");
  }

  if (!isRecord(raw.rates)) {
    throw new ValidationError("Unit rates are required.");
  }

  return {
    lengthM: readNumber(raw.lengthM, "Length", { min: 0.01, max: 1000 }),
    widthM: readNumber(raw.widthM, "Width", { min: 0.01, max: 1000 }),
    thicknessM: readNumber(raw.thicknessM, "Thickness", { min: 0.01, max: 10 }),
    mixPreset,
    ratio,
    wastagePct: readNumber(raw.wastagePct, "Wastage %", { min: 0, max: 100 }),
    bagSizeKg: readNumber(raw.bagSizeKg, "Bag size", { min: 1, max: 100 }),
    waterCementRatio: readNumber(raw.waterCementRatio, "Water/cement ratio", { min: 0.2, max: 1.5 }),
    cementDensityKgM3: readNumber(raw.cementDensityKgM3, "Cement density", { min: 500, max: 3000 }),
    truckSizeTonnes,
    currency: readCurrency(raw.currency),
    rates: {
      cementPerBag: readNumber(raw.rates.cementPerBag, "Cement price per bag", { min: 0, max: 1e9 }),
      sandPerM3: readNumber(raw.rates.sandPerM3, "Sand price per m³", { min: 0, max: 1e9 }),
      granitePerM3: readNumber(raw.rates.granitePerM3, "Granite price per m³", { min: 0, max: 1e9 }),
    },
  };
}

function ratioLabel(ratio) {
  const formatPart = (part) => {
    const rounded = roundTo(part, 4);
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  };
  return `${formatPart(ratio.cement)} : ${formatPart(ratio.sand)} : ${formatPart(ratio.aggregate)}`;
}

export function computeSlab(inputs) {
  const wetNetM3Raw = inputs.lengthM * inputs.widthM * inputs.thicknessM;
  const wasteMultiplier = 1 + inputs.wastagePct / 100;
  const wetGrossM3Raw = wetNetM3Raw * wasteMultiplier;
  const dryNetM3Raw = wetNetM3Raw * DRY_FACTOR;
  const dryGrossM3Raw = wetGrossM3Raw * DRY_FACTOR;

  const ratio = inputs.ratio;
  const ratioSum = ratio.cement + ratio.sand + ratio.aggregate;
  const partVolume = (dryVolumeM3, part) => (dryVolumeM3 * part) / ratioSum;

  const cementNetKgRaw = partVolume(dryNetM3Raw, ratio.cement) * inputs.cementDensityKgM3;
  const cementGrossKgRaw = partVolume(dryGrossM3Raw, ratio.cement) * inputs.cementDensityKgM3;
  const bagsExactRaw = cementGrossKgRaw / inputs.bagSizeKg;
  const orderBags = ceilWhole(bagsExactRaw);
  const orderedKgRaw = orderBags * inputs.bagSizeKg;

  const sandNetM3Raw = partVolume(dryNetM3Raw, ratio.sand);
  const sandGrossM3Raw = partVolume(dryGrossM3Raw, ratio.sand);
  const sandTonnesRaw = sandGrossM3Raw * SAND_DENSITY_T_PER_M3;
  const sandTrips = ceilWhole(sandTonnesRaw / inputs.truckSizeTonnes);

  const graniteNetM3Raw = partVolume(dryNetM3Raw, ratio.aggregate);
  const graniteGrossM3Raw = partVolume(dryGrossM3Raw, ratio.aggregate);
  const graniteTonnesRaw = graniteGrossM3Raw * GRANITE_DENSITY_T_PER_M3;
  const graniteTrips = ceilWhole(graniteTonnesRaw / inputs.truckSizeTonnes);

  const waterLitersRaw = cementGrossKgRaw * inputs.waterCementRatio;

  const cementCost = round2(orderBags * inputs.rates.cementPerBag);
  const sandCost = round2(sandGrossM3Raw * inputs.rates.sandPerM3);
  const graniteCost = round2(graniteGrossM3Raw * inputs.rates.granitePerM3);
  const totalCost = round2(cementCost + sandCost + graniteCost);

  const mixLabel = MIX_PRESETS[inputs.mixPreset]?.label === "Custom"
    ? `Custom (${ratioLabel(ratio)})`
    : MIX_PRESETS[inputs.mixPreset].label;

  return {
    currency: inputs.currency,
    dryFactor: DRY_FACTOR,
    mixPreset: inputs.mixPreset,
    mixLabel,
    ratio: { cement: ratio.cement, sand: ratio.sand, aggregate: ratio.aggregate },
    densities: {
      cementKgM3: inputs.cementDensityKgM3,
      sandTonnesM3: SAND_DENSITY_T_PER_M3,
      graniteTonnesM3: GRANITE_DENSITY_T_PER_M3,
    },
    truckSizeTonnes: inputs.truckSizeTonnes,
    volumes: {
      wetNetM3: round2(wetNetM3Raw),
      wetGrossM3: round2(wetGrossM3Raw),
      dryNetM3: round2(dryNetM3Raw),
      dryGrossM3: round2(dryGrossM3Raw),
    },
    materials: {
      cement: {
        netKg: round1(cementNetKgRaw),
        grossKg: round1(cementGrossKgRaw),
        bagSizeKg: inputs.bagSizeKg,
        bagsExact: round2(bagsExactRaw),
        orderBags,
        orderedKg: round1(orderedKgRaw),
        unitRate: inputs.rates.cementPerBag,
        cost: cementCost,
      },
      sand: {
        netM3: round2(sandNetM3Raw),
        grossM3: round2(sandGrossM3Raw),
        tonnes: round2(sandTonnesRaw),
        truckSizeTonnes: inputs.truckSizeTonnes,
        trips: sandTrips,
        unitRate: inputs.rates.sandPerM3,
        cost: sandCost,
      },
      granite: {
        netM3: round2(graniteNetM3Raw),
        grossM3: round2(graniteGrossM3Raw),
        tonnes: round2(graniteTonnesRaw),
        truckSizeTonnes: inputs.truckSizeTonnes,
        trips: graniteTrips,
        unitRate: inputs.rates.granitePerM3,
        cost: graniteCost,
      },
    },
    water: {
      waterCementRatio: inputs.waterCementRatio,
      liters: round1(waterLitersRaw),
      costed: false,
    },
    costs: {
      cement: cementCost,
      sand: sandCost,
      granite: graniteCost,
      total: totalCost,
    },
  };
}

export function previewSlab(normalizedInputs, results = computeSlab(normalizedInputs)) {
  return {
    wetVolumeM3: results.volumes.wetNetM3,
    wetVolumeText: results.volumes.wetNetM3.toFixed(2),
    mixLabel: results.mixLabel,
    wastagePct: normalizedInputs.wastagePct,
    currency: normalizedInputs.currency,
    headline: `${results.volumes.wetNetM3.toFixed(2)} m³ wet concrete`,
  };
}

export function normalizeBoqInputs(raw) {
  if (!isRecord(raw)) {
    throw new ValidationError("BOQ inputs must be an object.");
  }
  if (!Array.isArray(raw.rows)) {
    throw new ValidationError("BOQ rows must be an array.");
  }
  if (raw.rows.length < 1) {
    throw new ValidationError("Add at least one BOQ row.");
  }
  if (raw.rows.length > MAX_BOQ_ROWS) {
    throw new ValidationError(`A BOQ sheet can contain at most ${MAX_BOQ_ROWS} rows.`);
  }

  const rows = raw.rows.map((row, index) => {
    const rowNumber = index + 1;
    if (!isRecord(row)) {
      throw new ValidationError(`Row ${rowNumber} must be an object.`);
    }
    return {
      item: readText(row.item, `Row ${rowNumber} item`, { maxLength: 120 }),
      unit: readText(row.unit, `Row ${rowNumber} unit`, { maxLength: 16 }),
      qty: readNumber(row.qty, `Row ${rowNumber} quantity`, { min: 0, minExclusive: true, max: 1e9 }),
      unitPrice: readNumber(row.unitPrice, `Row ${rowNumber} unit price`, { min: 0, max: 1e9 }),
    };
  });

  return {
    rows,
    contingencyPct: readNumber(raw.contingencyPct, "Contingency %", { min: 0, max: 100 }),
    currency: readCurrency(raw.currency),
  };
}

export function computeBoq(inputs) {
  const rows = inputs.rows.map((row, index) => {
    const amountRaw = row.qty * row.unitPrice;
    return {
      line: index + 1,
      item: row.item,
      unit: row.unit,
      qty: row.qty,
      unitPrice: row.unitPrice,
      amount: round2(amountRaw),
    };
  });

  const subtotal = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  const contingencyAmount = round2((subtotal * inputs.contingencyPct) / 100);
  const total = round2(subtotal + contingencyAmount);

  return {
    currency: inputs.currency,
    contingencyPct: inputs.contingencyPct,
    rows,
    totals: {
      subtotal,
      contingencyAmount,
      total,
    },
  };
}

export function previewBoq(normalizedInputs, results = computeBoq(normalizedInputs)) {
  return {
    headlineTotal: results.totals.total,
    currency: normalizedInputs.currency,
    itemCount: normalizedInputs.rows.length,
    contingencyPct: normalizedInputs.contingencyPct,
    headline: `Estimated total ${formatMoney(results.totals.total, normalizedInputs.currency)}`,
  };
}

export function formatMoney(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`;
  }
}

export function buildSlabAssumptions(inputs, results) {
  return [
    `Wet volume = length × width × thickness. Dry volume = wet volume × (1 + wastage%) × ${DRY_FACTOR}.`,
    `Wastage of ${inputs.wastagePct}% is applied before the ${DRY_FACTOR} dry-volume factor and therefore increases cement, sand and granite together.`,
    `Mix proportions are by dry volume (cement : sand : granite = ${ratioLabel(inputs.ratio)}); each material volume = dry volume × its part ÷ total parts.`,
    `Cement mass = cement dry volume × ${inputs.cementDensityKgM3} kg/m³. Bags = gross cement mass ÷ ${inputs.bagSizeKg} kg; bags are rounded up to whole bags for ordering.`,
    `Sand is assumed at ${SAND_DENSITY_T_PER_M3.toFixed(2)} t/m³ and granite at ${GRANITE_DENSITY_T_PER_M3.toFixed(2)} t/m³ for truck-load estimates.`,
    `Truck trips = ceiling of (gross material tonnes ÷ ${inputs.truckSizeTonnes} t selected truck capacity); each material is rounded up to whole loads separately.`,
    `Mixing water is estimated as gross cement mass × w/c ${inputs.waterCementRatio} (1 kg water ≈ 1 litre). It is informational and is not costed.`,
    `Sand and granite costs use the calculated gross volumes; cement cost uses whole ordered bags. Unit rates and currency (${inputs.currency}) are user-entered.`,
  ];
}

export function buildSlabDisclaimers(dateText) {
  return {
    quantity: "Quantity estimate only — not a structural design. Slab thickness, concrete grade, reinforcement, ground bearing, shrinkage, curing and site supervision must be specified or approved by a qualified engineer.",
    priceValidity: `Price validity: unit rates are user-entered planning assumptions as of ${dateText}, not live quotations. Confirm current local prices, bag sizes, haulage and availability before ordering.`,
    accessories: "The accessories checklist is a site reminder only. No quantity or cost formula is applied to those items and they are excluded from the estimated total.",
  };
}

export function buildBoqAssumptions(inputs, results) {
  return [
    "Line amount = quantity × unit price, rounded to 2 decimals.",
    "Subtotal = sum of the rounded line amounts.",
    `Contingency = subtotal × ${inputs.contingencyPct}% (rounded to 2 decimals).`,
    "Estimated total = subtotal + contingency.",
    `All ${results.rows.length} line quantities, units, unit rates and currency (${inputs.currency}) are user-entered planning values.`,
    "No tax, overhead, profit, financing or haulage is added unless entered as its own row.",
  ];
}

export function buildBoqDisclaimers(dateText) {
  return {
    quantity: "Quantity estimate only — not a structural design, bill of quantities or contract document. Verify dimensions, specifications and workmanship with a qualified professional.",
    priceValidity: `Price validity: unit rates are user-entered planning assumptions as of ${dateText}, not live quotations. Confirm current local prices and availability before committing to purchase or construction.`,
  };
}

export function canonicalStringify(value) {
  if (value === null) return "null";
  const valueType = typeof value;
  if (valueType === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Canonical JSON does not support non-finite numbers.");
    }
    const normalized = Object.is(value, -0) ? 0 : value;
    return JSON.stringify(normalized);
  }
  if (valueType === "string" || valueType === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  if (valueType === "object") {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  throw new TypeError(`Unsupported value in canonical JSON: ${valueType}`);
}

export function toolLabel(tool) {
  return tool === "boq" ? "Quick BOQ sheet" : "Concrete slab estimator";
}
