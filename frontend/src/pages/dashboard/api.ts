import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@/api/client';

export interface DashboardKpis {
  totalAssets: number;
  assigned: number;
  available: number;
  underRepair: number;
  damaged: number;
  retired: number;
  totalEmployees: number;
  purchasedThisMonth: number;
}

export interface DashboardData {
  generatedAt: string;
  timezone: string;
  kpis: DashboardKpis;
  charts: {
    assetsByCategory: {
      categoryId: string;
      category: string;
      total: number;
      byStatus: Record<string, number>;
    }[];
    assignedVsAvailable: {
      assigned: number;
      available: number;
      reserved: number;
      underRepair: number;
      lost: number;
      retired: number;
    };
    assetsByDepartment: { departmentId: string; department: string; count: number }[];
    monthlyPurchases: { month: string; count: number; amounts: { currency: string; amount: string }[] }[];
    assignmentTrends: { month: string; assigned: number; returned: number }[];
    conditionBreakdown: { condition: string; count: number }[];
  };
  recent: {
    assets: { id: string; assetTag: string; name: string; category: string; status: string; createdAt: string }[];
    assignments: {
      id: string;
      assetId: string;
      assetTag: string;
      assetName: string;
      employeeId: string;
      employeeName: string;
      assignedAt: string;
    }[];
    returns: {
      id: string;
      assetId: string;
      assetTag: string;
      assetName: string;
      employeeId: string;
      employeeName: string;
      returnedAt: string;
      conditionAtReturn: string;
    }[];
    employees: {
      id: string;
      employeeCode: string;
      fullName: string;
      department: string;
      status: string;
      updatedAt: string;
    }[];
  };
  notifications: {
    unreadCount: number;
    items: {
      id: string;
      type: string;
      severity: string | null;
      title: string;
      message: string;
      refType: string | null;
      refId: string | null;
      createdAt: string;
    }[];
  };
}

export const DASHBOARD_KEY = ['dashboard'] as const;

/**
 * Figures are never kept across failures: no cache retention (gcTime 0), no retries, and the page
 * renders the error state whenever the query is in error even if an earlier response exists.
 */
export function useDashboard() {
  return useQuery({
    queryKey: DASHBOARD_KEY,
    queryFn: ({ signal }) => apiGet<DashboardData>('/dashboard', undefined, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
}
