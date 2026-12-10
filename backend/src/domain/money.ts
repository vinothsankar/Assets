import type pg from 'pg';

export const FALLBACK_CURRENCY = 'INR';

const MINOR_DIGITS = 2;

/** Rounds a decimal string or number to 2 places (half away from zero) without float drift for strings. */
function toFixed2(amount: string | number): { negative: boolean; whole: string; frac: string } {
  const raw = typeof amount === 'number' ? amount.toFixed(MINOR_DIGITS + 4) : amount.trim();
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(raw);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new RangeError(`Invalid amount: ${String(amount)}`);
  let whole = (m[2] || '0').replace(/^0+(?=\d)/, '');
  const digits = (m[3] ?? '').padEnd(MINOR_DIGITS + 1, '0');
  let frac = digits.slice(0, MINOR_DIGITS);
  if (digits.charCodeAt(MINOR_DIGITS) >= 53) {
    // round up: add one minor unit
    const combined = (BigInt(whole + frac) + 1n).toString().padStart(MINOR_DIGITS + 1, '0');
    whole = combined.slice(0, -MINOR_DIGITS);
    frac = combined.slice(-MINOR_DIGITS);
  }
  const isZero = /^0+$/.test(whole) && /^0+$/.test(frac);
  return { negative: m[1] === '-' && !isZero, whole, frac };
}

/** Indian grouping (last three digits, then pairs): 1234567 -> 12,34,567. */
function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole;
  const head = whole.slice(0, -3);
  const tail = whole.slice(-3);
  return `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${tail}`;
}

function groupWestern(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats a money amount with exactly 2 decimals. INR uses Indian digit grouping
 * (12,34,567.00); other currencies use thousands grouping. No currency symbol is added.
 */
export function formatAmount(amount: string | number, currency: string = FALLBACK_CURRENCY): string {
  const { negative, whole, frac } = toFixed2(amount);
  const grouped = currency.toUpperCase() === 'INR' ? groupIndian(whole) : groupWestern(whole);
  return `${negative ? '-' : ''}${grouped}.${frac}`;
}

/** Same as `formatAmount` with the ISO currency code prefixed: "INR 12,34,567.00". */
export function formatMoney(amount: string | number, currency: string = FALLBACK_CURRENCY): string {
  return `${currency.toUpperCase()} ${formatAmount(amount, currency)}`;
}

/** Reads the default currency from application_settings (INR when missing or malformed). */
export async function getDefaultCurrency(db: Pick<pg.Pool, 'query'>): Promise<string> {
  const { rows } = await db.query<{ value: unknown }>(
    `SELECT value FROM application_settings WHERE key = 'default_currency'`,
  );
  const v = rows[0]?.value;
  return typeof v === 'string' && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : FALLBACK_CURRENCY;
}
