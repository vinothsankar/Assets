import type { ReportDefinition } from '../types.js';
import { availableStock } from './availableStock.js';
import {
  categoryWiseAssets,
  damagedAndRepairAssets,
  departmentWiseAssets,
  lostAndRetiredAssets,
  warrantyExpiry,
} from './assetReports.js';
import {
  assetAssignmentHistory,
  assetReassignmentHistory,
  assetReturnHistory,
  assignedAssets,
  employeeExitPendingReturns,
  employeeWiseAssets,
} from './assignmentReports.js';
import { completeAssetInventory } from './completeAssetInventory.js';
import { monthlyAssetPurchases, purchaseHistory, vendorWisePurchases } from './purchaseReports.js';

/** The 16 built-in report definitions (requirement 9.1). */
export const assetReports: ReportDefinition<any>[] = [
  completeAssetInventory,
  availableStock,
  assignedAssets,
  employeeWiseAssets,
  assetAssignmentHistory,
  assetReturnHistory,
  assetReassignmentHistory,
  categoryWiseAssets,
  vendorWisePurchases,
  purchaseHistory,
  warrantyExpiry,
  damagedAndRepairAssets,
  lostAndRetiredAssets,
  departmentWiseAssets,
  monthlyAssetPurchases,
  employeeExitPendingReturns,
];
