import { calculateBillTotals } from './calculations.js';
import { formatCurrency } from './formatters.js';

// Uses the bill's own maths, so a warning shows exactly when the Profit column is negative.
function profitAt(item, discount, billDiscount) {
  return calculateBillTotals([{ ...item, discount }], billDiscount).items[0].profit;
}

/**
 * Highest item discount (to 0.1%) that doesn't sell below cost. 100 when the cost is
 * unknown, and null when the item loses money even with no item discount.
 */
export function maxItemDiscount(item, billDiscount = 0) {
  const loses = (discount) => profitAt(item, discount, billDiscount) < 0;
  if (!loses(100)) return 100;
  if (loses(0)) return null;

  // Profit only falls as the discount rises, so search tenths of a percent.
  let safe = 0;
  let losing = 1000;
  while (losing - safe > 1) {
    const middle = Math.floor((safe + losing) / 2);
    if (loses(middle / 10)) losing = middle;
    else safe = middle;
  }
  return safe / 10;
}

/** The discount to apply when staff type one: never negative, never enough to make a loss. */
export function capItemDiscount(item, requested, billDiscount = 0) {
  const wanted = Math.max(0, Math.min(100, Number(requested) || 0));
  if (wanted === 0 || !(profitAt(item, wanted, billDiscount) < 0)) return wanted;
  return maxItemDiscount(item, billDiscount) ?? 0;
}

/**
 * Null when the item makes no loss, or its purchase cost is unknown.
 * A loss can still appear after the discount was set, e.g. when the MRP is edited.
 */
export function checkItemLoss(item, billDiscount = 0) {
  const profit = profitAt(item, item.discount, billDiscount);
  if (profit == null || profit >= 0) return null;
  return { loss: -profit, maxDiscount: maxItemDiscount(item, billDiscount) };
}

export function itemLossWarning(item, billDiscount = 0) {
  const result = checkItemLoss(item, billDiscount);
  if (!result) return null;

  const loss = `Loss of ${formatCurrency(result.loss)}.`;
  if (result.maxDiscount > 0) return `${loss} Reduce discount to ${result.maxDiscount}% or less.`;
  if (result.maxDiscount === 0) return `${loss} Remove the discount.`;
  if (profitAt(item, 0, 0) >= 0) {
    return `${loss} The ${Number(billDiscount)}% bill discount alone takes this below cost.`;
  }
  return `${loss} Cost is higher than MRP, so check both prices.`;
}
