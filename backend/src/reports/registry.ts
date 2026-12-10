import type { ReportDefinition } from './types.js';

const definitions = new Map<string, ReportDefinition<any>>();

export function registerReport<F>(def: ReportDefinition<F>): void {
  if (definitions.has(def.key)) throw new Error(`Report "${def.key}" is already registered`);
  definitions.set(def.key, def);
}

export function unregisterReport(key: string): void {
  definitions.delete(key);
}

export function getReport(key: string): ReportDefinition<any> | undefined {
  return definitions.get(key);
}

/** Definitions the given permission set may see (the definition's own permission is required). */
export function listReportsFor(permissions: ReadonlySet<string>): ReportDefinition<any>[] {
  return [...definitions.values()].filter((d) => permissions.has(d.permission));
}

export function allReports(): ReportDefinition<any>[] {
  return [...definitions.values()];
}
