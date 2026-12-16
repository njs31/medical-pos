/**
 * Cost = what you pay the supplier per unit.
 * MRP = what you sell at.
 * Reject barcodes, line totals, and mis-mapped columns.
 */
export function resolvePurchaseRate({ rate = 0, amount = 0, qty = 0, mrp = 0 } = {}) {
  const candidates = [];
  if (rate > 0) candidates.push(rate);
  if (amount > 0 && qty > 0) candidates.push(amount / qty);

  for (const candidate of candidates) {
    const cost = Number(candidate);
    if (!Number.isFinite(cost) || cost <= 0) continue;
    // Barcode / HSN / invoice totals are usually large integers with no paise.
    if (cost >= 10000 && Number.isInteger(cost)) continue;
    if (mrp > 0 && cost > mrp * 1.01) continue;
    return Number(cost.toFixed(4));
  }
  return 0;
}

const GST_SLABS = [0, 3, 5, 12, 18, 28, 40];
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

/**
 * Extra discount % and GST % for one invoice line. Printed headings ("Dis.", "GST")
 * don't say whether the column holds a percentage or rupees, so a value is only
 * treated as rupees when that is what the line's own amount works out to.
 */
export function resolveTradeTerms({ rate = 0, qty = 0, amount = 0, discount = 0, gst = 0, cgst = 0, sgst = 0 } = {}) {
  const gross = rate * qty;
  let discountPercent = discount > 0 ? discount : 0;
  if (gross > 0 && discountPercent > 0) {
    const fitsRupees = amount > 0 && near(amount, gross - discount, 0.06);
    const fitsPercent = amount > 0 && near(amount, gross * (1 - discount / 100), 0.06);
    if (discount > 100 || (fitsRupees && !fitsPercent)) discountPercent = (discount / gross) * 100;
  }
  if (discountPercent > 100) discountPercent = 0;

  const taxable = gross * (1 - discountPercent / 100);
  let gstPercent = gst > 0 ? gst : Math.max(0, cgst) + Math.max(0, sgst);
  if (gstPercent > 0 && !GST_SLABS.includes(gstPercent)) {
    const asRupees = taxable > 0 ? (gstPercent / taxable) * 100 : 0;
    gstPercent = GST_SLABS.find((slab) => slab > 0 && near(asRupees, slab, 0.3)) || 0;
  }
  return {
    discount_percent: Number(discountPercent.toFixed(2)),
    gst_percent: gstPercent,
  };
}
