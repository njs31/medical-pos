import { describe, expect, it } from 'vitest';
import { resolvePurchaseRate, resolveTradeTerms } from './purchaseRate.js';

describe('resolvePurchaseRate', () => {
  it('uses supplier unit rate when it is below MRP', () => {
    expect(resolvePurchaseRate({ rate: 32.18, mrp: 42.24 })).toBe(32.18);
    expect(resolvePurchaseRate({ rate: 160, mrp: 210 })).toBe(160);
  });

  it('rejects barcode-like costs that dwarf MRP', () => {
    expect(resolvePurchaseRate({ rate: 102836, mrp: 480 })).toBe(0);
    expect(resolvePurchaseRate({ rate: 1128154, mrp: 202.39 })).toBe(0);
  });

  it('falls back to amount/qty when unit rate is missing', () => {
    expect(resolvePurchaseRate({ rate: 0, amount: 320, qty: 10, mrp: 42 })).toBe(32);
  });

  it('rejects amount/qty fallback when it exceeds MRP', () => {
    expect(resolvePurchaseRate({ rate: 0, amount: 5000, qty: 1, mrp: 480 })).toBe(0);
  });
});

describe('resolveTradeTerms', () => {
  it('reads Dis. and GST as percentages whether or not the amount is after discount', () => {
    const line = { rate: 70.44, qty: 2, discount: 5, gst: 5 };
    expect(resolveTradeTerms({ ...line, amount: 140.88 })).toEqual({ discount_percent: 5, gst_percent: 5 });
    expect(resolveTradeTerms({ ...line, amount: 133.84 })).toEqual({ discount_percent: 5, gst_percent: 5 });
  });

  it('converts rupee columns and adds CGST to SGST', () => {
    expect(resolveTradeTerms({ rate: 100, qty: 5, amount: 470, discount: 30, gst: 23.5 })).toEqual({ discount_percent: 6, gst_percent: 5 });
    expect(resolveTradeTerms({ rate: 100, qty: 5, cgst: 2.5, sgst: 2.5 })).toEqual({ discount_percent: 0, gst_percent: 5 });
  });
});
