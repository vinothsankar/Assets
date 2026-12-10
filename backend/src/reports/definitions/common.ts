import { z } from 'zod';

export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
export const ASSET_STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'] as const;

/** Collects parameterized WHERE conditions. */
export class Where {
  readonly params: unknown[] = [];
  private readonly parts: string[] = [];

  /** Adds a condition; every `?` is replaced by the same bound parameter. */
  add(cond: string, value: unknown): this {
    if (value === undefined || value === '') return this;
    this.params.push(value);
    this.parts.push(cond.replace(/\?/g, `$${this.params.length}`));
    return this;
  }

  raw(cond: string): this {
    this.parts.push(cond);
    return this;
  }

  get sql(): string {
    return this.parts.length ? `WHERE ${this.parts.join(' AND ')}` : '';
  }
}

export function countBy(rows: Record<string, unknown>[], key: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = String(r[key] ?? '');
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

export function sumMoney(rows: Record<string, unknown>[], key: string): string {
  const total = rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  return total.toFixed(2);
}
