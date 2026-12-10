import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, type Paginated } from '@/api/client';
import type { Asset } from '@/pages/assets/api';

export const ASSIGNMENTS_KEY = ['assignments'] as const;
export const RETURNS_KEY = ['returns'] as const;

export const MAX_SIGNATURE_BYTES = 500 * 1024;
export const MAX_ASSETS_PER_ASSIGNMENT = 50;

export const ASSIGN_CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
export const RETURN_CONDITIONS = ['new', 'good', 'fair', 'damaged', 'lost'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];
export const DAMAGED_OUTCOMES = ['under_repair', 'retired', 'lost'] as const;

export interface AssignmentRow {
  id: string;
  batchId: string | null;
  assetId: string;
  assetTag: string;
  assetName: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  assignmentDate: string;
  assignedAt: string;
  conditionAtAssignment: string | null;
  accessoriesIncluded: string | null;
  remarks: string | null;
  acknowledgementType: string | null;
  acknowledgementName: string | null;
  returnedAt: string | null;
  exitFlag: string | null;
  status: 'open' | 'closed';
}

export interface ReturnRow {
  id: string;
  assignmentId: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  employeeId: string;
  employeeName: string;
  returnedOn: string;
  returnedAt: string;
  conditionAtReturn: string;
  resultingStatus: string;
  damageDetails: string | null;
  remarks: string | null;
}

/** The minimum an open assignment needs for return, reassignment and resignation flows. */
export interface AssignmentLite {
  id: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  employeeId?: string;
  employeeName?: string;
}

export type Acknowledgement = { type: 'typed'; name: string } | { type: 'drawn'; imageBase64: string };

export const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export function todayIso(now = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Approximate decoded size in bytes of a PNG data URL. */
export function dataUrlBytes(dataUrl: string) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

const dateNotFuture = (label: string) =>
  z
    .string()
    .min(1, `${label} is required`)
    .refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`)
    .refine((v) => !isRealDate(v) || v <= todayIso(), `${label} cannot be in the future`);

const acknowledgementSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('typed'),
      name: z.string().trim().min(1, 'Name is required').max(100, 'Name must be at most 100 characters'),
    }),
    z.object({
      type: z.literal('drawn'),
      imageBase64: z
        .string()
        .regex(/^data:image\/png;base64,/, 'Signature must be a PNG')
        .refine((v) => dataUrlBytes(v) <= MAX_SIGNATURE_BYTES, 'Signature must be at most 500 KB'),
    }),
  ])
  .nullable();

export const assignmentSchema = z.object({
  employeeId: z.string().min(1, 'Employee is required'),
  assetIds: z
    .array(z.string())
    .min(1, 'Select at least one asset')
    .max(MAX_ASSETS_PER_ASSIGNMENT, `Select at most ${MAX_ASSETS_PER_ASSIGNMENT} assets`),
  assignmentDate: dateNotFuture('Assignment date'),
  conditionAtAssignment: z.enum(ASSIGN_CONDITIONS, { message: 'Condition is required' }),
  accessoriesIncluded: z.string().trim().max(1000, 'Accessories must be at most 1000 characters'),
  remarks: z.string().trim().max(1000, 'Remarks must be at most 1000 characters'),
  acknowledgement: acknowledgementSchema,
});

export const returnSchema = z
  .object({
    assignmentId: z.string().min(1, 'Assignment is required'),
    conditionAtReturn: z.enum(RETURN_CONDITIONS, { message: 'Condition is required' }),
    damageDetails: z.string().trim().max(2000, 'Damage details must be at most 2000 characters'),
    damagedOutcome: z.string(),
    reason: z.string().trim().max(500, 'Reason must be at most 500 characters'),
    remarks: z.string().trim().max(1000, 'Remarks must be at most 1000 characters'),
  })
  .superRefine((v, ctx) => {
    if (v.conditionAtReturn === 'damaged' && v.damageDetails === '') {
      ctx.addIssue({ code: 'custom', path: ['damageDetails'], message: 'Damage details are required (1-2000 characters)' });
    }
    if (needsReturnReason(v.conditionAtReturn, v.damagedOutcome) && v.reason === '') {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Reason is required (1-500 characters)' });
    }
  });

/** Lost and retired outcomes need a reason (Req 5). */
export function needsReturnReason(condition: string, damagedOutcome: string) {
  return condition === 'lost' || (condition === 'damaged' && (damagedOutcome === 'lost' || damagedOutcome === 'retired'));
}

export const reassignSchema = z
  .object({
    newEmployeeId: z.string().min(1, 'New employee is required'),
    conditionAtReturn: z.enum(ASSIGN_CONDITIONS, { message: 'Condition is required' }),
    damageDetails: z.string().trim().max(2000, 'Damage details must be at most 2000 characters'),
    assignmentDate: dateNotFuture('Assignment date'),
    accessoriesIncluded: z.string().trim().max(1000, 'Accessories must be at most 1000 characters'),
    remarks: z.string().trim().max(1000, 'Remarks must be at most 1000 characters'),
  })
  .superRefine((v, ctx) => {
    if (v.conditionAtReturn === 'damaged' && v.damageDetails === '') {
      ctx.addIssue({ code: 'custom', path: ['damageDetails'], message: 'Damage details are required (1-2000 characters)' });
    }
  });

export const resolutionReasonSchema = z.string().trim().min(1, 'Reason is required').max(500, 'Reason must be at most 500 characters');

export function condLabel(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

export const assignmentReceiptUrl = (id: string) => `/api/assignments/${id}/receipt.pdf`;
export const returnReceiptUrl = (id: string) => `/api/returns/${id}/receipt.pdf`;

export function useAvailableAssetsPicker(enabled: boolean) {
  return useQuery({
    queryKey: ['assets', 'assign-picker'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Asset>>('/assets', { status: 'available', pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
  });
}

export function useActiveEmployeeOptions(enabled: boolean) {
  return useQuery({
    queryKey: ['lookups', 'employees-active'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<{ id: string; fullName: string }>>('/employees', { status: 'active', pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
    staleTime: 0,
  });
}

export function useOpenAssignments(enabled: boolean) {
  return useQuery({
    queryKey: [...ASSIGNMENTS_KEY, 'open-picker'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<AssignmentRow>>('/assignments', { status: 'open', pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
  });
}
