import { assetReports } from './definitions/all.js';
import { getReport, registerReport } from './registry.js';
import type { ReportDefinition } from './types.js';

export const BUILT_IN_REPORTS: ReportDefinition<any>[] = assetReports;

for (const def of BUILT_IN_REPORTS) {
  if (!getReport(def.key)) registerReport(def);
}

export * from './registry.js';
export * from './service.js';
export * from './types.js';
