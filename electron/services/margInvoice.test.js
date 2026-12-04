import { describe, expect, it } from 'vitest';
import {
  categoryFromHsn,
  isMargInvoice,
  margExpiry,
  margSupplierName,
  parseMargInvoiceRows,
} from './margInvoice.js';

// Trimmed copy of a real Marg e-invoice export (buyer details removed).
const SAMPLE = [
  'H,1,A4307,03122026,,00000000,,1,,03122026,,,03122026,36-TELANGANA,0,0,,0,,,,,SUMIT(SRI BALAJI TRADERS),,,,S,,AHMI,,SHOP,,,<MARGERP FORMAT>',
  'T,GL,MOREPAN,MOR50T,,MOREPEN STRIPS BG-03 50T STRIP,,,AYLK01034,01042028,,,5,0,520,0.00,795,,0,,2,0,0,0,0,1040,52,0,0,G,,,,,,,,MARG1000694,38220090,MOREPEN STRIPS BG-03 50T STRIP,,520,520,520,0,,  0.00      E MY N #     520.00A2        0AUL,,,,',
  'T,GB,TYNOR,C01CAZ,,C01 Pouch Arm Sling (Tropical) (L),,,1230481,00000000,,,5,0,464,0.00,464,,0,,1,0,50,232,0,232,11.6,0,0,G,,,,,,,,MARG130,90211000,C01 Pouch Arm Sling (Tropical),,464,464,464,0,,  0.00      E MY N #     464.00A2        0AUL,,,,',
  'T,GB,TYNOR,E06KAZ,,E06 Wrist Brace with Thumb UNI,,,1241689,00000000,,,5,0,274,0.00,274,,0,,2,1,50,274,0,274,13.7,0,0,G,,,,,,,,MARG196,90211000,E06 Wrist Brace with Thumb UNI,,274,274,274,0,,  0.00      E MY N #     274.00A2        0AUL,,,,',
  'F,1623,1012.00,0,0,0,0,,0,77.30,',
].map((line) => line.split(','));

describe('Marg invoice reader', () => {
  it('recognises the H/T/F export and nothing else', () => {
    expect(isMargInvoice(SAMPLE)).toBe(true);
    expect(isMargInvoice([['Item Name', 'Batch', 'Qty'], ['DOLO', 'B1', '2']])).toBe(false);
    expect(isMargInvoice([['H', 'x'], ['T', 'short']])).toBe(false);
  });

  it('reads distributor, invoice and every item', () => {
    const invoice = parseMargInvoiceRows(SAMPLE);
    expect(invoice).toMatchObject({ supplier_name: 'SRI BALAJI TRADERS', invoice_no: 'A4307', invoice_date: '2026-12-03' });
    expect(invoice.items.map((i) => [i.name, i.batch, i.expiry, i.stock_qty, i.mrp, i.purchase_rate, i.item_category])).toEqual([
      ['MOREPEN STRIPS BG-03 50T STRIP', 'AYLK01034', '04/28', 2, 795, 520, 'General'],
      // 50% trade discount: billed ₹464, actually paid ₹232
      ['C01 Pouch Arm Sling (Tropical) (L)', '1230481', '', 1, 464, 232, 'Surgical'],
      // 2 billed + 1 free = 3 received; cost is per billed unit
      ['E06 Wrist Brace with Thumb UNI', '1241689', '', 3, 274, 137, 'Surgical'],
    ]);
    expect(invoice.items[0].hsn_code).toBe('38220090');
    expect(invoice.items.map((i) => i.no_expiry)).toEqual([false, true, true]);
    expect(invoice.totals).toMatchObject({ items_amount: 1546, items_gst: 77.3, matches_invoice: true });
  });

  it('flags item totals that do not match the invoice total', () => {
    const broken = SAMPLE.map((row) => (row[0] === 'F' ? ['F', '9999'] : row));
    expect(parseMargInvoiceRows(broken).totals.matches_invoice).toBe(false);
  });

  it('decodes Marg fields', () => {
    expect(margExpiry('01042028')).toBe('04/28');
    expect(margExpiry('00000000')).toBe('');
    expect(margExpiry('')).toBe('');
    expect(margSupplierName('SUMIT(SRI BALAJI TRADERS)')).toBe('SRI BALAJI TRADERS');
    expect(margSupplierName('HARSHA AGENCY')).toBe('HARSHA AGENCY');
    expect(categoryFromHsn('30049099')).toBe('');
    expect(categoryFromHsn('90211000')).toBe('Surgical');
    expect(categoryFromHsn('63079099')).toBe('Surgical');
    expect(categoryFromHsn('38220090')).toBe('General');
  });
});
