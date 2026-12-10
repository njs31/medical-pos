// Reader for Marg ERP's e-invoice export (".csv" files some distributors email,
// e.g. 20261203_EMAIL1638_….csv). It has no column headers; each line starts with
// a record type:
//   H  invoice header  - invoice no, date, distributor
//   T  one line item   - product, batch, expiry, qty, free, rate, MRP, discount, amount
//   F  invoice footer  - totals
// Column positions below were checked against a real invoice: item amounts plus
// GST add up to the invoice total on the F line.

const H = { invoiceNo: 2, date: 3, supplier: 22 };
const T = {
  name: 5,
  batch: 8,
  expiry: 9, // DDMMYYYY, 00000000 = none
  gstPercent: 12,
  rate: 14, // billed rate per unit, before discount
  mrp: 16,
  qty: 20,
  free: 21,
  discountPercent: 22,
  amount: 25, // after discount, before GST
  gstAmount: 26,
  hsn: 38,
};
const F = { total: 1, gstTotal: 9 };

/** Best guess from the HSN tax code; blank keeps the app's default (Medicine). */
export function categoryFromHsn(hsn) {
  const code = String(hsn || '').replace(/\D/g, '');
  if (!code) return '';
  // Orthopaedic supports, splints, surgical instruments, bandages, gloves.
  if (/^(90|63|4015|3005|3006)/.test(code)) return 'Surgical';
  // Medicines stay Medicine; diagnostic strips/reagents and others are General.
  if (/^30/.test(code)) return '';
  return 'General';
}

function num(value) {
  const parsed = Number(String(value ?? '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** True when the parsed CSV rows look like a Marg H/T/F invoice export. */
export function isMargInvoice(rows = []) {
  const types = rows.map((row) => text(row?.[0]).toUpperCase());
  const firstType = types.find(Boolean);
  return firstType === 'H'
    && rows.some((row, i) => types[i] === 'T' && row.length > T.hsn);
}

/** "01042028" (DDMMYYYY) → "04/28"; "00000000" or blank → "". */
export function margExpiry(value) {
  const raw = text(value);
  const match = raw.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!match || /^0+$/.test(raw)) return '';
  const [, , month, year] = match;
  if (Number(month) < 1 || Number(month) > 12) return '';
  return `${month}/${year.slice(-2)}`;
}

/** "03122026" → "2026-12-03" */
function margDate(value) {
  const match = text(value).match(/^(\d{2})(\d{2})(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
}

/**
 * Marg puts "SALESMAN(FIRM NAME)" in the supplier field, e.g.
 * "SUMIT(SRI BALAJI TRADERS)" → "SRI BALAJI TRADERS".
 */
export function margSupplierName(value) {
  const raw = text(value);
  const inner = raw.match(/\(([^()]*[A-Za-z][^()]*)\)\s*$/);
  return inner ? text(inner[1]) : raw;
}

/**
 * Converts Marg rows into supplier-import items (same shape the other readers return).
 * Purchase rate = amount ÷ billed quantity, so trade discounts are included and
 * GST is not (same basis as the "taxable amount" other invoices give).
 */
export function parseMargInvoiceRows(rows = []) {
  const header = rows.find((row) => text(row?.[0]).toUpperCase() === 'H') || [];
  const footer = rows.find((row) => text(row?.[0]).toUpperCase() === 'F') || [];
  const supplier_name = margSupplierName(header[H.supplier]);

  const items = [];
  for (const row of rows) {
    if (text(row?.[0]).toUpperCase() !== 'T') continue;
    const name = text(row[T.name]);
    const qty = Math.round(num(row[T.qty]));
    const free = Math.round(num(row[T.free]));
    const stockQty = qty + free;
    if (!name || stockQty <= 0) continue;

    const amount = num(row[T.amount]);
    const rate = num(row[T.rate]);
    const unitCost = qty > 0 && amount > 0 ? amount / qty : rate;

    items.push({
      name,
      pack: '',
      hsn_code: text(row[T.hsn]),
      batch: text(row[T.batch]),
      expiry: margExpiry(row[T.expiry]),
      // Marg writes 00000000 when the product has no expiry (supports, slings…).
      no_expiry: /^0+$/.test(text(row[T.expiry])),
      mrp: num(row[T.mrp]),
      rate: Number(unitCost.toFixed(4)),
      purchase_rate: Number(unitCost.toFixed(4)),
      amount,
      sgst_percent: 0,
      cgst_percent: 0,
      stock_qty: stockQty,
      free_qty: free,
      // Distributor's rate before the extra discount, so the bill can be recalculated.
      bill_rate: rate > 0 ? rate : undefined,
      tablets_per_sheet: 0,
      supplier_name,
      item_category: categoryFromHsn(row[T.hsn]),
      rack_number: '',
      product_type: '',
      combination: '',
      source_hint: 'marg',
      // With no rate the cost comes from the amount, which already has the discount taken off.
      discount_percent: rate > 0 ? num(row[T.discountPercent]) : 0,
      gst_percent: num(row[T.gstPercent]),
      gst_amount: num(row[T.gstAmount]),
    });
  }

  const itemsAmount = items.reduce((sum, item) => sum + item.amount, 0);
  const itemsGst = items.reduce((sum, item) => sum + item.gst_amount, 0);
  const invoiceTotal = num(footer[F.total]);

  return {
    supplier_name,
    invoice_no: text(header[H.invoiceNo]),
    invoice_date: margDate(header[H.date]),
    items,
    totals: {
      items_amount: Number(itemsAmount.toFixed(2)),
      items_gst: Number(itemsGst.toFixed(2)),
      invoice_total: invoiceTotal,
      // Marg rounds the invoice total to the rupee.
      matches_invoice: invoiceTotal > 0 && Math.abs(itemsAmount + itemsGst - invoiceTotal) <= 1,
    },
  };
}
