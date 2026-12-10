import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb } from "../database/db.js";
import { runWithStockCheckpoint } from "../database/stockTimeline.js";
import { parseBinarySupplierFile } from "./supplierFileBridge.js";
import { resolvePurchaseRate, resolveTradeTerms } from "./purchaseRate.js";
import { isMargInvoice, parseMargInvoiceRows } from "./margInvoice.js";

export { resolvePurchaseRate };

const EMPTY = String();
const QUOTE = String.fromCharCode(39);
const SQL_EMPTY = QUOTE + QUOTE;
const DQUOTE = String.fromCharCode(34);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

const FIELD_SYNONYMS = {
  // Exact matches only, and claimed first so "gst_rate"/"disc_rate" can't be read as the rate.
  discount_percent: ['dis', 'disc', 'discount', 'dis_per', 'disc_per', 'dis_percent', 'disc_percent', 'discount_percent', 'disc_rate', 'discount_rate', 'trade_disc', 'cd', 'td'],
  gst_percent: ['gst', 'gst_per', 'gst_percent', 'gst_rate', 'igst', 'igst_per', 'igst_percent', 'tax', 'tax_per', 'tax_percent', 'tax_rate'],
  cgst_percent: ['cgst', 'cgst_per', 'cgst_percent', 'cgst_rate'],
  sgst_percent: ['sgst', 'sgst_per', 'sgst_percent', 'sgst_rate'],
  name: [
    "item_name", "itemname", "product_name", "productname", "prod_name", "prodname", "product", "medicine_name",
    "medicine", "item", "items", "particulars", "particular", "description", "item_description", "drug_name",
    "name", "goods_description", "product_description",
  ],
  pack: ["pack", "pack_size", "packing", "pkg", "pck", "packsize", "unit"],
  batch: ["batch", "batch_no", "batch_number", "batchno", "bno", "b_no", "lot", "lot_no", "lotno", "batch_code"],
  expiry: ["expiry", "exp", "exp_date", "expiry_date", "expdt", "exp_dt", "expire", "expdate", "exp_month"],
  qty: ["qty", "quantity", "stock", "stock_qty", "qnty", "bill_qty", "inv_qty", "nos", "pcs", "issue_qty"],
  free_qty: ["f_qty", "free", "free_qty", "fqty", "fq", "sch", "scheme", "sch_qty", "bonus"],
  mrp: ["mrp", "m_r_p", "maximum_retail_price", "retail_price", "mrp_rs", "mrp_rate"],
  // Unit purchase price from supplier (PTR). Keep this strict — generic "rate"
  // columns (gst_rate, tax_rate) and barcodes must never land here.
  rate: [
    "ptr", "pts", "ftrate", "srate", "p_rate", "prate", "purchase_rate", "purch_rate",
    "buying_rate", "cost", "unit_rate", "net_rate", "trade_rate", "basic_rate", "pur_rate",
  ],
  amount: ["amount", "amt", "taxable", "net_amount", "line_amount", "net_value", "taxable_value"],
  hsn_code: ["hsn", "hsn_code", "hsncode", "hsn_sac", "sac"],
  rack_number: ["rack", "rack_no", "rack_number", "location", "shelf"],
  supplier_name: ["supplier_name", "supplier", "party_name", "distributor", "sold_by", "from"],
};

function normalizeHeader(header) {
  return String(header || EMPTY)
    .replace(/^\uFEFF/, EMPTY)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, EMPTY);
}

function parseNumber(value, fallback = 0) {
  const normalized = String(value ?? EMPTY)
    .replace(/[\u20B9,\s]/g, EMPTY)
    .replace(/[^\d.-]/g, EMPTY)
    .trim();
  if (!normalized || normalized === "-" || normalized === ".") return fallback;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getLowStockThreshold(stockQty) {
  const qty = parseNumber(stockQty, 0);
  if (qty <= 0) return 0;
  return Math.max(1, Math.ceil(qty * 0.2));
}

export function normalizeExpiry(expiry) {
  const raw = String(expiry || EMPTY).trim().replace(/\s+/g, EMPTY);
  if (!raw || raw === "-" || raw === "--") return EMPTY;

  let match = raw.match(/^(\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (match) {
    const month = String(parseInt(match[1], 10)).padStart(2, "0");
    const year = match[2].length === 4 ? match[2].slice(-2) : match[2].padStart(2, "0");
    return month + "/" + year;
  }

  match = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (match) {
    const month = String(parseInt(match[2], 10)).padStart(2, "0");
    const year = match[3].length === 4 ? match[3].slice(-2) : match[3].padStart(2, "0");
    return month + "/" + year;
  }

  return raw;
}

function cleanProductName(name) {
  return String(name || EMPTY)
    .replace(/\(\d+(?:\.\d+)?\)\s*$/g, EMPTY)
    .replace(/\s+/g, " ")
    .trim();
}

function scoreHeader(header, synonyms, { exactOnly = false } = {}) {
  const h = normalizeHeader(header);
  if (!h) return 0;
  if (synonyms.includes(h)) return 100;
  // Bare "rate" alone is too ambiguous (gst_rate / tax_rate / discount_rate).
  if (h === "rate") return synonyms.includes("rate") ? 100 : 0;
  if (exactOnly) return 0;
  for (const syn of synonyms) {
    if (h === syn) return 100;
    // Prefer whole-token matches only (avoid SUPPLIER matching supplier_name via includes).
    const hParts = h.split("_");
    const sParts = syn.split("_");
    if (hParts.some((part) => sParts.includes(part) && part.length > 2)) return 60;
  }
  return 0;
}

function mapHeaders(headers) {
  const mapping = {};
  const used = new Set();
  const exactFields = new Set(['batch', 'expiry', 'qty', 'mrp', 'hsn_code', 'discount_percent', 'gst_percent', 'cgst_percent', 'sgst_percent']);

  for (const [field, synonyms] of Object.entries(FIELD_SYNONYMS)) {
    let best = { index: -1, score: 0 };
    headers.forEach((header, index) => {
      if (used.has(index)) return;
      const score = scoreHeader(header, synonyms, { exactOnly: exactFields.has(field) });
      if (score > best.score) best = { index, score };
    });
    const threshold = exactFields.has(field) ? 100 : 60;
    if (best.score >= threshold) {
      mapping[field] = best.index;
      used.add(best.index);
    }
  }

  // Explicit Sai Pharma / common pharma CSV aliases
  headers.forEach((header, index) => {
    if (used.has(index)) return;
    const h = normalizeHeader(header);
    if (!mapping.name && (h === 'item_name' || h === 'product_name' || h === 'medicine_name')) {
      mapping.name = index;
      used.add(index);
    }
    if (!mapping.rate && (h === 'ftrate' || h === 'ptr' || h === 'pts' || h === 'purchase_rate' || h === 'cost')) {
      mapping.rate = index;
      used.add(index);
    }
    // Only accept a bare "rate" column when nothing better matched.
    if (!mapping.rate && h === 'rate') {
      mapping.rate = index;
      used.add(index);
    }
    if (!mapping.free_qty && (h === 'f_qty' || h === 'free_qty' || h === 'free')) {
      mapping.free_qty = index;
      used.add(index);
    }
  });

  // A "net rate" already has the discount taken off; don't take it off twice.
  if (normalizeHeader(headers[mapping.rate]) === 'net_rate') delete mapping.discount_percent;
  return mapping;
}

function looksLikeDateName(name) {
  const value = String(name || EMPTY).trim();
  if (!value) return true;
  if (/^\d{1,2}[\/\-.]\d{1,2}([\/\-.]\d{2,4})?$/.test(value)) return true;
  if (/^\d{1,2}[\/\-.]\d{2,4}$/.test(value)) return true;
  if (/^\d{1,2}[- ]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[- ]?\d{2,4}$/i.test(value)) return true;
  return false;
}

function rowFromMappedValues(values, mapping, meta = {}) {
  const get = (field) => {
    const index = mapping[field];
    if (index == null) return EMPTY;
    return String(values[index] ?? EMPTY).trim();
  };

  const qty = Math.round(parseNumber(get('qty')));
  const freeQty = Math.round(parseNumber(get('free_qty')));
  const stockQty = qty + freeQty;
  const name = cleanProductName(get('name'));
  if (!name || looksLikeDateName(name) || stockQty <= 0) return null;

  // Build expiry from EXPIRY, or EXPDAY+EXPMONTH+EXPYEAR style columns if present in values via mapping only
  let expiry = normalizeExpiry(get('expiry'));
  if (!expiry && mapping.expday != null) {
    const day = get('expday');
    const month = get('expmonth');
    const year = get('expyear');
    if (month && year) expiry = normalizeExpiry(`${month}/${year}`);
    else if (day && month && year) expiry = normalizeExpiry(`${day}-${month}-${year}`);
  }

  const mrp = parseNumber(get('mrp'));
  const rate = parseNumber(get('rate'));
  const amount = parseNumber(get('amount'));
  const billedQty = qty > 0 ? qty : stockQty;
  // Distributor's rate before the extra discount (amount ÷ billed qty when no rate column is found).
  const billRate = resolvePurchaseRate({ rate, amount, qty: billedQty, mrp });
  const terms = resolveTradeTerms({
    rate: billRate,
    qty: billedQty,
    amount,
    discount: parseNumber(get('discount_percent')),
    gst: parseNumber(get('gst_percent')),
    cgst: parseNumber(get('cgst_percent')),
    sgst: parseNumber(get('sgst_percent')),
  });
  const purchaseRate = Number((billRate * (1 - terms.discount_percent / 100)).toFixed(4));

  return {
    name,
    pack: get('pack'),
    hsn_code: get('hsn_code'),
    batch: get('batch'),
    expiry,
    mrp,
    rate: purchaseRate,
    purchase_rate: purchaseRate,
    bill_rate: billRate,
    ...terms,
    amount,
    sgst_percent: 0,
    cgst_percent: 0,
    stock_qty: stockQty,
    free_qty: freeQty,
    reorder_level: getLowStockThreshold(stockQty),
    tablets_per_sheet: 0,
    supplier_name: get("supplier_name") || meta.supplier_name || EMPTY,
    item_category: 'Medicine',
    rack_number: get('rack_number'),
    product_type: 'Ethical',
    combination: EMPTY,
    source_hint: meta.source_hint || EMPTY,
  };
}

function parseCsvRows(content) {
  const rows = [];
  let row = [];
  let cell = EMPTY;
  let inQuotes = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];

    if (char === DQUOTE) {
      if (inQuotes && next === DQUOTE) {
        cell += DQUOTE;
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(cell);
      cell = EMPTY;
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => String(value).trim() !== EMPTY)) rows.push(row);
      row = [];
      cell = EMPTY;
      continue;
    }

    cell += char;
  }

  row.push(cell);
  if (row.some((value) => String(value).trim() !== EMPTY)) rows.push(row);
  return rows;
}

export function detectSupplierFromFileName(fileName = EMPTY) {
  const base = String(fileName || EMPTY).replace(/\.[^.]+$/, EMPTY);
  const parts = base.split(/[_\-]+/).map((part) => part.trim()).filter(Boolean);
  const hit = parts.findIndex(
    (part) => /pharma|distribut|agency|agencies|enterprise/i.test(part) && !/dharvi|polyclinic|medical/i.test(part),
  );
  if (hit < 0) return EMPTY;
  if (/\s/.test(parts[hit])) return cleanProductName(parts[hit]);

  // "SHESHADRI_PHARMA_DISTRIBUTORS_20261130_…" puts one word in each part, so
  // take the whole run of words around the hit, not just "PHARMA".
  const isNameWord = (part) => /^[A-Za-z&.]+$/.test(part || EMPTY)
    && !/^(dharvi|polyclinic|medicals?|invoice|inv|bill|email|csv)$/i.test(part);
  let start = hit;
  let end = hit;
  while (isNameWord(parts[start - 1])) start -= 1;
  while (isNameWord(parts[end + 1])) end += 1;
  return cleanProductName(parts.slice(start, end + 1).join(" "));
}

function looksLikeDistributorName(name = EMPTY) {
  return /pharma|distribut|agency|agencies|wholesaler|enterprise/i.test(String(name || EMPTY));
}

function pickMostCommonSupplier(items = []) {
  const counts = new Map();
  for (const item of items) {
    const name = String(item?.supplier_name || EMPTY).trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  let best = EMPTY;
  let bestCount = 0;
  for (const [name, count] of counts.entries()) {
    if (count > bestCount) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

function resolveDetectedSupplier(fileNameSupplier, items = []) {
  const fromItems = pickMostCommonSupplier(items);
  // Prefer names that look like distributors (not shop/buyer party columns).
  if (looksLikeDistributorName(fileNameSupplier)) return fileNameSupplier;
  if (looksLikeDistributorName(fromItems)) return fromItems;
  return fileNameSupplier || fromItems || EMPTY;
}

function parseTabularContent(rows, meta = {}) {
  if (!rows.length) return [];

  let headerIndex = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, 12); i += 1) {
    const mapping = mapHeaders(rows[i]);
    const score = Object.keys(mapping).length + (mapping.name != null ? 5 : 0) + (mapping.qty != null ? 3 : 0);
    if (score > bestScore) {
      bestScore = score;
      headerIndex = i;
    }
  }

  const mapping = mapHeaders(rows[headerIndex]);
  if (mapping.name == null || mapping.qty == null) return [];

  const items = [];
  for (const values of rows.slice(headerIndex + 1)) {
    const item = rowFromMappedValues(values, mapping, meta);
    if (item) items.push(item);
  }
  return items;
}

function parseCsvBuffer(buffer, meta = {}) {
  return parseTabularContent(parseCsvRows(buffer.toString("utf8")), {
    ...meta,
    source_hint: meta.source_hint || "csv",
  });
}

/**
 * Same review rules the PDF/Excel worker applies, for rows that arrive without
 * them (CSV is parsed here rather than in the worker). Without this, a CSV row
 * missing a batch or cost would show as "Looks complete" in the preview.
 */
function annotateRowConfidence(item) {
  const warnings = [];
  if (!item.batch) warnings.push("No batch found");
  // Skip when the invoice itself says the product has no expiry (Marg 00000000).
  if (!item.expiry && !item.no_expiry) warnings.push("No expiry found");
  if (!parseNumber(item.mrp)) warnings.push("No MRP found");
  if (!parseNumber(item.purchase_rate || item.rate)) warnings.push("No cost found");

  const mrp = parseNumber(item.mrp);
  const cost = parseNumber(item.purchase_rate || item.rate);
  if (mrp && cost && cost > mrp) warnings.push("Cost is higher than MRP - check columns");
  if (parseNumber(item.stock_qty) > 5000) warnings.push("Unusually large quantity");
  if (item.name && String(item.name).trim().length < 4) warnings.push("Very short product name");

  const critical = warnings.some(
    (w) => w.startsWith("Cost is higher") || w === "Unusually large quantity",
  );
  const confidence = critical || warnings.length >= 3 ? "low" : warnings.length >= 1 ? "medium" : "high";

  return { ...item, warnings, confidence, needs_review: confidence !== "high" };
}

function matchAction(existingMedicines, item) {
  const nameKey = String(item.name || EMPTY).trim().toUpperCase();
  const batchKey = String(item.batch || EMPTY).trim().toUpperCase();
  const exact = existingMedicines.find(
    (row) =>
      String(row.name || EMPTY).trim().toUpperCase() === nameKey &&
      String(row.batch || EMPTY).trim().toUpperCase() === batchKey,
  );
  if (exact) {
    return {
      action: "update",
      match_id: exact.id,
      match_label: `Add +${item.stock_qty} to existing batch (current ${exact.stock_qty})`,
    };
  }

  const nameOnly = existingMedicines.find(
    (row) => String(row.name || EMPTY).trim().toUpperCase() === nameKey,
  );
  if (nameOnly) {
    return { action: "add_batch", match_id: null, match_label: "New batch for existing product" };
  }

  return { action: "add", match_id: null, match_label: "New product" };
}

function resolveWorkerPath() {
  const resources = process.resourcesPath || EMPTY;
  const candidates = [
    // Packaged installs: prefer real filesystem copies (ELECTRON_RUN_AS_NODE cannot read asar).
    resources ? path.join(resources, "supplierFileWorker.mjs") : EMPTY,
    resources ? path.join(resources, "app.asar.unpacked", "out", "main", "supplierFileWorker.mjs") : EMPTY,
    resources ? path.join(resources, "app.asar.unpacked", "supplierFileWorker.mjs") : EMPTY,
    // Dev / build output
    path.join(process.cwd(), "electron/services/supplierFileWorker.mjs"),
    path.join(process.cwd(), "out/main/supplierFileWorker.mjs"),
    path.join(MODULE_DIR, "supplierFileWorker.mjs"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!fsSync.existsSync(candidate)) continue;
    // Rewrite asar → asar.unpacked so the forked Node process can read the file.
    if (candidate.includes(`${path.sep}app.asar${path.sep}`)) {
      const unpacked = candidate.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
      if (fsSync.existsSync(unpacked)) return unpacked;
    }
    return candidate;
  }
  return candidates[0];
}

export async function parseSupplierFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const fileName = path.basename(filePath);
  const baseMeta = {
    file_name: fileName,
    supplier_name: detectSupplierFromFileName(fileName),
  };

  let items = [];
  let format = "unknown";
  let strategy = EMPTY;
  let diagnostics = {};

  let invoice = null;

  if (ext === ".csv" || ext === ".txt") {
    format = "csv";
    const buffer = await fs.readFile(filePath);
    const rows = parseCsvRows(buffer.toString("utf8"));
    if (isMargInvoice(rows)) {
      // Marg ERP e-invoice export: H/T/F records with no column headers.
      format = "marg";
      const marg = parseMargInvoiceRows(rows);
      items = marg.items;
      invoice = {
        invoice_no: marg.invoice_no,
        invoice_date: marg.invoice_date,
        totals: marg.totals,
      };
      strategy = [
        marg.invoice_no ? "Invoice " + marg.invoice_no : EMPTY,
        marg.totals.matches_invoice ? EMPTY : "item totals don't match the invoice total - check quantities",
      ].filter(Boolean).join(" · ");
    } else {
      items = parseCsvBuffer(buffer, baseMeta);
    }
  } else if (ext === ".xlsx" || ext === ".xls" || ext === ".pdf") {
    format = ext === ".pdf" ? "pdf" : "excel";
    const parsed = await parseBinarySupplierFile(filePath, ext, resolveWorkerPath());
    strategy = parsed.strategy || EMPTY;
    diagnostics = parsed.diagnostics || {};
    items = (parsed.items || []).map((item) => ({
      ...item,
      supplier_name: item.supplier_name || baseMeta.supplier_name,
    }));
  } else {
    throw new Error("Unsupported file type. Use PDF, CSV, XLS, or XLSX.");
  }

  if (!items.length) {
    // A scan or photo has no text to read, which is a different problem from a
    // layout we failed to understand - say which one it is.
    if (format === "pdf" && diagnostics.has_text_layer === false) {
      throw new Error(
        "This PDF has no readable text - it looks like a scan or photo of an invoice. " +
          "Ask the supplier for the digital PDF, Excel or CSV version, or type these items in manually.",
      );
    }
    throw new Error("Could not detect medicine rows in this file. Check the format and try again.");
  }

  const existing = getDb()
    .prepare(
      `SELECT id, name, batch, stock_qty, combination, tablets_per_sheet,
              product_type, rack_number, item_category, pack, hsn_code, reorder_level
       FROM medicines`,
    )
    .all();

  // Prefer an existing row that already has salt/combo filled for that product name.
  const priorByName = new Map();
  for (const row of existing) {
    const key = String(row.name || EMPTY).trim().toUpperCase();
    if (!key) continue;
    const prev = priorByName.get(key);
    const combo = String(row.combination || EMPTY).trim();
    if (!prev) {
      priorByName.set(key, row);
    } else if (!String(prev.combination || EMPTY).trim() && combo) {
      priorByName.set(key, row);
    }
  }

  const supplier_name = resolveDetectedSupplier(baseMeta.supplier_name, items);

  const preview = items.map((rawItem, index) => {
    const item = rawItem.confidence ? rawItem : annotateRowConfidence(rawItem);
    const match = matchAction(existing, item);
    const nameKey = String(item.name || EMPTY).trim().toUpperCase();
    const prior = priorByName.get(nameKey);
    return {
      ...item,
      combination: String(item.combination || EMPTY).trim() || String(prior?.combination || EMPTY).trim(),
      tablets_per_sheet: item.tablets_per_sheet || prior?.tablets_per_sheet || 0,
      product_type: item.product_type || prior?.product_type || "Ethical",
      rack_number: item.rack_number || prior?.rack_number || EMPTY,
      item_category: item.item_category || prior?.item_category || "Medicine",
      pack: item.pack || prior?.pack || EMPTY,
      hsn_code: item.hsn_code || prior?.hsn_code || EMPTY,
      reorder_level: item.reorder_level ?? prior?.reorder_level ?? 10,
      row_id: index + 1,
      selected: true,
      supplier_name: supplier_name || item.supplier_name || EMPTY,
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      confidence: item.confidence || "high",
      needs_review: item.needs_review === true,
      ...match,
    };
  });

  return {
    success: true,
    format,
    file_name: fileName,
    supplier_name,
    item_count: preview.length,
    review_count: preview.filter((row) => row.needs_review).length,
    strategy,
    invoice,
    items: preview,
  };
}

export function applySupplierImport(rows = [], options = {}) {
  const selected = (rows || []).filter((row) => row && row.selected !== false && String(row.name || EMPTY).trim());
  if (!selected.length) {
    throw new Error("No medicines selected for intake");
  }

  const supplierFallback = String(options.supplier_name || EMPTY).trim();
  const database = getDb();
  const label = [
    "Supplier stock intake - ",
    String(selected.length),
    " item",
    selected.length === 1 ? EMPTY : "s",
  ].join(EMPTY);

  return runWithStockCheckpoint(label, "supplier_import", () => {
    const findExact = database.prepare(
      "SELECT * FROM medicines WHERE UPPER(TRIM(name)) = UPPER(TRIM(?)) AND UPPER(TRIM(COALESCE(batch, " +
        SQL_EMPTY +
        "))) = UPPER(TRIM(?)) LIMIT 1",
    );
    const insert = database.prepare("\n      INSERT INTO medicines (\n        name, pack, hsn_code, batch, expiry, mrp, rate, purchase_rate,\n        sgst_percent, cgst_percent, stock_qty, reorder_level, tablets_per_sheet,\n        supplier_name, item_category, rack_number, product_type, combination\n      ) VALUES (\n        @name, @pack, @hsn_code, @batch, @expiry, @mrp, @rate, @purchase_rate,\n        0, 0, @stock_qty, @reorder_level, @tablets_per_sheet,\n        @supplier_name, @item_category, @rack_number, @product_type, @combination\n      )\n    ");
    const update = database.prepare(
      "UPDATE medicines SET " +
        "stock_qty = stock_qty + @add_qty, " +
        "mrp = CASE WHEN @mrp > 0 THEN @mrp ELSE mrp END, " +
        "rate = CASE WHEN @rate > 0 THEN @rate ELSE rate END, " +
        "purchase_rate = CASE WHEN @purchase_rate > 0 THEN @purchase_rate ELSE purchase_rate END, " +
        "expiry = CASE WHEN @expiry != " + SQL_EMPTY + " THEN @expiry ELSE expiry END, " +
        "pack = CASE WHEN @pack != " + SQL_EMPTY + " THEN @pack ELSE pack END, " +
        "hsn_code = CASE WHEN @hsn_code != " + SQL_EMPTY + " THEN @hsn_code ELSE hsn_code END, " +
        "rack_number = CASE WHEN @rack_number != " + SQL_EMPTY + " THEN @rack_number ELSE rack_number END, " +
        "supplier_name = CASE WHEN @supplier_name != " + SQL_EMPTY + " THEN @supplier_name ELSE supplier_name END, " +
        "item_category = CASE WHEN @item_category != " + SQL_EMPTY + " THEN @item_category ELSE item_category END, " +
        "product_type = CASE WHEN @product_type != " + SQL_EMPTY + " THEN @product_type ELSE product_type END, " +
        "combination = CASE WHEN @combination != " + SQL_EMPTY + " THEN @combination ELSE combination END, " +
        "tablets_per_sheet = CASE WHEN @tablets_per_sheet > 0 THEN @tablets_per_sheet ELSE tablets_per_sheet END, " +
        "reorder_level = CASE WHEN @reorder_level >= 0 THEN @reorder_level ELSE reorder_level END " +
        "WHERE id = @id",
    );

    let added = 0;
    let updated = 0;

    const tx = database.transaction((items) => {
      for (const row of items) {
        const stockQty = Math.round(parseNumber(row.stock_qty));
        const hasCustomReorder =
          row.reorder_level !== undefined &&
          row.reorder_level !== null &&
          String(row.reorder_level).trim() !== EMPTY;
        const tabletsPerSheet = parseNumber(row.tablets_per_sheet, 0);
        // Supplier files usually quote cost per strip/sheet. Internally we store
        // purchase_rate per sellable unit (tablet) when tabs/sheet is known —
        // same as the Inventory form — so bill profit = sell − cost is correct.
        let purchaseRate = parseNumber(row.purchase_rate || row.rate);
        if (
          (row.item_category || "Medicine") === "Medicine" &&
          tabletsPerSheet > 0 &&
          purchaseRate > 0
        ) {
          purchaseRate = Number((purchaseRate / tabletsPerSheet).toFixed(4));
        }

        const payload = {
          name: String(row.name || EMPTY).trim(),
          pack: String(row.pack || EMPTY).trim(),
          hsn_code: String(row.hsn_code || EMPTY).trim(),
          batch: String(row.batch || EMPTY).trim(),
          expiry: normalizeExpiry(row.expiry),
          mrp: parseNumber(row.mrp),
          rate: purchaseRate,
          purchase_rate: purchaseRate,
          stock_qty: stockQty,
          reorder_level: hasCustomReorder
            ? Math.max(0, Math.round(parseNumber(row.reorder_level)))
            : getLowStockThreshold(stockQty),
          tablets_per_sheet: tabletsPerSheet,
          supplier_name: String(row.supplier_name || supplierFallback || EMPTY).trim(),
          item_category: row.item_category || "Medicine",
          rack_number: String(row.rack_number || EMPTY).trim(),
          product_type: row.product_type || "Ethical",
          combination: String(row.combination || EMPTY).trim(),
        };

        if (!payload.name || payload.stock_qty <= 0) continue;

        const existing = findExact.get(payload.name, payload.batch);
        if (existing) {
          update.run({
            id: existing.id,
            add_qty: payload.stock_qty,
            mrp: payload.mrp,
            rate: payload.rate,
            purchase_rate: payload.purchase_rate,
            expiry: payload.expiry,
            pack: payload.pack,
            hsn_code: payload.hsn_code,
            rack_number: payload.rack_number,
            supplier_name: payload.supplier_name,
            item_category: payload.item_category,
            product_type: payload.product_type,
            combination: payload.combination,
            tablets_per_sheet: payload.tablets_per_sheet,
            reorder_level: payload.reorder_level,
          });
          updated += 1;
        } else {
          insert.run(payload);
          added += 1;
        }
      }
    });

    tx(selected);
    return { success: true, added, updated, total: added + updated };
  });
}
