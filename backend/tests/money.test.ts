import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatAmount, formatMoney } from '../src/domain/money.js';

describe('money formatting', () => {
  it('uses Indian grouping for INR with 2 decimals', () => {
    expect(formatAmount('1234567', 'INR')).toBe('12,34,567.00');
    expect(formatAmount('999', 'INR')).toBe('999.00');
    expect(formatAmount('1000', 'INR')).toBe('1,000.00');
    expect(formatAmount('12345678.5', 'INR')).toBe('1,23,45,678.50');
    expect(formatAmount(0, 'INR')).toBe('0.00');
    expect(formatMoney('1234567.891', 'inr')).toBe('INR 12,34,567.89');
  });

  it('uses thousands grouping for other currencies and rounds half up', () => {
    expect(formatAmount('1234567.005', 'USD')).toBe('1,234,567.01');
    expect(formatAmount('999.999', 'USD')).toBe('1,000.00');
    expect(formatAmount('-1234.5', 'EUR')).toBe('-1,234.50');
  });

  it('rejects malformed amounts', () => {
    expect(() => formatAmount('abc')).toThrow(RangeError);
  });

  it('keeps the digits unchanged for any amount (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 999_999_999_99 }), (cents) => {
        const plain = (cents / 100).toFixed(2);
        for (const cur of ['INR', 'USD']) {
          const out = formatAmount(plain, cur);
          expect(out.replace(/,/g, '')).toBe(plain);
          expect(out).toMatch(/\.\d{2}$/);
        }
      }),
    );
  });
});
