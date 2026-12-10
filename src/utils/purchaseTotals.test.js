import { describe, expect, it } from 'vitest';
import { parseMargInvoiceRows } from '../../electron/services/margInvoice.js';
import { compareWithBill, purchaseLine, purchaseTotals, unitCost } from './purchaseTotals.js';

// [qty, rate, MRP, amount, GST] from a real Marg bill: 6% extra discount, 5% GST, total 3023.
const LINES = [
  [4, 67.05, 88, 252.11, 12.6], [2, 297.14, 390, 558.62, 27.94], [2, 170.66, 224, 320.84, 16.04],
  [1, 239.25, 314, 224.89, 11.24], [2, 391.7, 514.12, 736.4, 36.82], [1, 47.12, 58.9, 44.29, 2.22],
  [1, 124.5, 163.44, 117.03, 5.86], [2, 47.24, 62, 88.81, 4.44], [2, 83.2, 103.95, 156.42, 7.82],
  [1, 403.9, 530.16, 379.67, 18.98],
];

function margLine([qty, rate, mrp, amount, gst], index) {
  const row = Array(39).fill('');
  Object.assign(row, { 0: 'T', 5: `ITEM ${index}`, 12: '5', 14: rate, 16: mrp, 20: qty, 21: 0, 22: 6, 25: amount, 26: gst });
  return row.map(String);
}

describe('purchase bill totals', () => {
  it('recalculates a real distributor bill to the rupee', () => {
    const { items, totals } = parseMargInvoiceRows([['H'], ...LINES.map(margLine), ['F', '3023']]);
    const result = purchaseTotals(items);
    expect(result).toMatchObject({ gross: 3062.85, payable: 3023 });
    expect(Math.abs(result.discount - 183.77)).toBeLessThanOrEqual(0.05);
    expect(compareWithBill(result.exact, totals.invoice_total).matches).toBe(true);
  });

  it('matches every total printed on a real bill', () => {
    const rows = [[1, 142.86], [2, 70.44], [2, 97.53], [5, 52.4], [5, 53.44]]
      .map(([stock_qty, bill_rate]) => ({ stock_qty, bill_rate, discount_percent: 5, gst_percent: 5 }));
    expect(purchaseTotals(rows)).toEqual({
      gross: 1008, discount: 50.39, taxable: 957.61, cgst: 23.94, sgst: 23.94, exact: 1005.49, roundOff: -0.49, payable: 1005,
    });
  });

  it('takes the discount off before adding GST', () => {
    const row = { bill_rate: 100, stock_qty: 5, discount_percent: 6, gst_percent: 5 };
    expect(purchaseLine(row)).toEqual({ gross: 500, discount: 30, taxable: 470, gst: 23.5, total: 493.5 });
    expect(unitCost(row)).toBe(94);
    expect(unitCost(row, true)).toBe(98.7);
  });

  it('does not charge for free goods', () => {
    expect(purchaseLine({ bill_rate: 10, stock_qty: 12, free_qty: 2 }).total).toBe(100);
  });

  it('flags a bill that charges a smaller discount', () => {
    const row = { bill_rate: 100, stock_qty: 5, discount_percent: 6, gst_percent: 5 };
    expect(compareWithBill(purchaseTotals([row]).exact, 499)).toEqual({ matches: false, difference: 5.5 });
    expect(compareWithBill(493.5, '')).toBeNull();
  });
});
