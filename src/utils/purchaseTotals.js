import { round2 } from './calculations.js';

// What a distributor bill should come to, worked out from its own lines:
//   rate × billed qty − extra discount + GST on the discounted amount.
// Free goods add stock but are not charged.

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function percent(value) {
  return Math.max(0, Math.min(100, num(value)));
}

/** Distributor's rate before the extra discount; falls back to the cost read from the file. */
export function billRate(row = {}) {
  return num(row.bill_rate ?? row.purchase_rate ?? row.rate);
}

export function billedQty(row = {}) {
  return Math.max(0, num(row.stock_qty) - num(row.free_qty));
}

export function purchaseLine(row = {}) {
  const gross = round2(billRate(row) * billedQty(row));
  const discount = round2(gross * (percent(row.discount_percent) / 100));
  const taxable = round2(gross - discount);
  const gst = round2(taxable * (percent(row.gst_percent) / 100));
  return { gross, discount, taxable, gst, total: round2(taxable + gst) };
}

/**
 * Totals in the order the printed bill shows them. GST is charged on the taxable
 * total of each GST rate, as bills do; rounding it line by line can land a rupee off.
 */
export function purchaseTotals(rows = []) {
  let gross = 0;
  let discount = 0;
  const taxableByRate = new Map();
  for (const row of rows) {
    const line = purchaseLine(row);
    const rate = percent(row.gst_percent);
    gross += line.gross;
    discount += line.discount;
    taxableByRate.set(rate, (taxableByRate.get(rate) || 0) + line.taxable);
  }

  let taxable = 0;
  let cgst = 0;
  for (const [rate, amount] of taxableByRate) {
    taxable += amount;
    cgst += round2((round2(amount) * rate) / 200);
  }
  taxable = round2(taxable);
  cgst = round2(cgst);
  const exact = round2(taxable + cgst * 2);
  const payable = Math.round(exact);
  return {
    gross: round2(gross),
    discount: round2(discount),
    taxable,
    cgst,
    sgst: cgst,
    exact,
    roundOff: round2(payable - exact),
    payable,
  };
}

/** Cost per unit after the extra discount, optionally with GST added. */
export function unitCost(row = {}, includeGst = false) {
  const net = billRate(row) * (1 - percent(row.discount_percent) / 100);
  const cost = includeGst ? net * (1 + percent(row.gst_percent) / 100) : net;
  return Number(cost.toFixed(4));
}

/** Distributors round the bill to the rupee, so up to ₹1 apart still matches. */
export function compareWithBill(exact, billTotal) {
  const bill = num(billTotal);
  if (bill <= 0) return null;
  const difference = round2(bill - exact);
  return { matches: Math.abs(difference) <= 1, difference };
}
