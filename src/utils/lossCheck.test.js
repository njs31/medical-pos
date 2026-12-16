import { describe, expect, it } from 'vitest';
import { calculateBillTotals } from './calculations.js';
import { capItemDiscount, checkItemLoss, itemLossWarning, maxItemDiscount } from './lossCheck.js';

const unit = (patch = {}) => ({ qty: 1, mrp: 140, rate: 140, purchase_rate: 98.7, discount: 0, ...patch });
// Strip of 10: MRP 100 and cost 70 per strip, stored per tablet.
const strip = (patch = {}) => ({
  qty: 10, mrp: 100, rate: 10, purchase_rate: 7, tablets_per_sheet: 10, item_category: 'Medicine', discount: 0, ...patch,
});
const profit = (item, bill = 0) => calculateBillTotals([item], bill).items[0].profit;

describe('loss warning on bill items', () => {
  it('stays quiet while the item makes a profit', () => {
    expect(checkItemLoss(unit({ discount: 10 }))).toBeNull();
    expect(itemLossWarning(strip({ discount: 20 }))).toBeNull();
  });

  it('allows selling exactly at cost', () => {
    expect(profit(strip({ discount: 30 }))).toBe(0);
    expect(checkItemLoss(strip({ discount: 30 }))).toBeNull();
  });

  it('gives the loss and highest safe discount for a single item', () => {
    expect(checkItemLoss(unit({ discount: 40 }))).toEqual({ loss: 14.7, maxDiscount: 29.5 });
    expect(itemLossWarning(unit({ discount: 40 }))).toMatch(/Loss of .*14\.70\. Reduce discount to 29\.5% or less\./);
  });

  it('gives the same limit for a strip, several strips and loose tablets', () => {
    expect(checkItemLoss(strip({ discount: 40 }))).toEqual({ loss: 10, maxDiscount: 30 });
    expect(checkItemLoss(strip({ discount: 40, qty: 30 }))).toEqual({ loss: 30, maxDiscount: 30 });
    expect(checkItemLoss(strip({ discount: 40, qty: 3 }))).toEqual({ loss: 3, maxDiscount: 30 });
  });

  it('lowers the limit when the whole bill is also discounted', () => {
    expect(checkItemLoss(strip({ discount: 25 }), 0)).toBeNull();
    const result = checkItemLoss(strip({ discount: 25 }), 10);
    expect(result.maxDiscount).toBe(22.2);
    expect(profit(strip({ discount: 22.2 }), 10)).toBeGreaterThanOrEqual(0);
  });

  it('handles a 100% discount', () => {
    expect(checkItemLoss(strip({ discount: 100 }))).toEqual({ loss: 70, maxDiscount: 30 });
  });

  it('asks to remove the discount when there is no margin to give', () => {
    const item = unit({ rate: 100, mrp: 100, purchase_rate: 100, discount: 5 });
    expect(checkItemLoss(item)).toEqual({ loss: 5, maxDiscount: 0 });
    expect(itemLossWarning(item)).toContain('Remove the discount');
  });

  it('does not blame the discount when the cost is above MRP', () => {
    const item = unit({ purchase_rate: 150, discount: 0 });
    expect(checkItemLoss(item)).toEqual({ loss: 10, maxDiscount: null });
    expect(itemLossWarning(item)).toContain('Cost is higher than MRP');
  });

  it('points to the bill discount when that alone causes the loss', () => {
    const message = itemLossWarning(strip(), 40);
    expect(message).toContain('40% bill discount');
  });

  it('ignores items with no purchase cost', () => {
    expect(checkItemLoss(unit({ purchase_rate: 0, discount: 90 }))).toBeNull();
  });

  it('suggests a limit that never loses money, and 0.1% more always does', () => {
    for (const rate of [3.33, 14.65, 58.9, 140, 514.12]) {
      for (const share of [0.35, 0.617, 0.7, 0.98]) {
        for (const qty of [1, 7, 15]) {
          for (const bill of [0, 5]) {
            const item = unit({ rate, qty, purchase_rate: Number((rate * share).toFixed(4)), discount: 100 });
            const { maxDiscount } = checkItemLoss(item, bill);
            if (maxDiscount == null) continue;
            expect(profit({ ...item, discount: maxDiscount }, bill)).toBeGreaterThanOrEqual(0);
            expect(profit({ ...item, discount: (maxDiscount * 10 + 1) / 10 }, bill)).toBeLessThan(0);
          }
        }
      }
    }
  });
});

describe('discount limit while typing', () => {
  it('keeps a discount that still makes money or breaks even', () => {
    expect(capItemDiscount(unit(), 10)).toBe(10);
    expect(capItemDiscount(strip(), 30)).toBe(30);
  });

  it('lowers a loss-making discount to the highest safe one', () => {
    expect(capItemDiscount(unit(), 40)).toBe(29.5);
    expect(capItemDiscount(strip(), 31)).toBe(30);
    expect(capItemDiscount(strip(), 100)).toBe(30);
  });

  it('counts the whole-bill discount too', () => {
    expect(capItemDiscount(strip(), 30, 10)).toBe(22.2);
  });

  it('allows no discount when the item is already at or below cost', () => {
    expect(capItemDiscount(unit({ purchase_rate: 140 }), 5)).toBe(0);
    expect(capItemDiscount(unit({ purchase_rate: 150 }), 5)).toBe(0);
  });

  it('only limits to 0-100 when the purchase cost is unknown', () => {
    const item = unit({ purchase_rate: 0 });
    expect(maxItemDiscount(item)).toBe(100);
    expect(capItemDiscount(item, 90)).toBe(90);
    expect(capItemDiscount(item, 150)).toBe(100);
  });

  it('treats blank, negative and invalid input as no discount', () => {
    for (const value of ['', -5, 'abc', undefined]) expect(capItemDiscount(unit(), value)).toBe(0);
  });

  it('never leaves a capped item at a loss', () => {
    for (let wanted = 0; wanted <= 100; wanted += 1) {
      for (const item of [unit(), strip(), strip({ qty: 3 })]) {
        expect(checkItemLoss({ ...item, discount: capItemDiscount(item, wanted, 5) }, 5)).toBeNull();
      }
    }
  });
});
