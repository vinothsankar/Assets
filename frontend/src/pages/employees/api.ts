import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet } from '@/api/client';

export type EmployeeStatus = 'active' | 'inactive' | 'resigned';
export const EMPLOYEE_STATUSES: EmployeeStatus[] = ['active', 'inactive', 'resigned'];

export interface Employee {
  id: string;
  employeeCode: string;
  fullName: string;
  workEmail: string;
  departmentId: string;
  department: string;
  designation: string | null;
  locationId: string | null;
  location: string | null;
  joiningDate: string | null;
  contactNumber: string | null;
  status: EmployeeStatus;
  exitDate: string | null;
  statusReason: string | null;
  remarks: string | null;
  version: number;
}

export interface EmployeeAssignment {
  id: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  assignmentDate: string;
  assignedAt: string;
  returnedAt: string | null;
  conditionAtAssignment: string;
  exitFlag: string | null;
  exitFlagAt: string | null;
  remarks: string | null;
}

export interface Lookup {
  id: string;
  name: string;
}

export const EMPLOYEES_KEY = ['employees'] as const;

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const req = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

export const employeeSchema = z.object({
  employeeCode: req('Employee code', 30),
  fullName: req('Full name', 150),
  workEmail: req('Work email', 254).email('Work email must be a valid email address'),
  departmentId: z.string().min(1, 'Department is required').uuid('Department is invalid'),
  designation: req('Designation', 100),
  locationId: z.string().min(1, 'Office location is required').uuid('Office location is invalid'),
  joiningDate: z
    .string()
    .min(1, 'Joining date is required')
    .refine(isRealDate, 'Joining date must be a valid date (YYYY-MM-DD)'),
  contactNumber: z.string().trim().max(20, 'Contact number must be at most 20 characters'),
  remarks: z.string().trim().max(1000, 'Remarks must be at most 1000 characters'),
});
export type EmployeeFormValues = z.infer<typeof employeeSchema>;

export function useDepartments() {
  return useQuery({
    queryKey: ['lookups', 'departments'],
    queryFn: ({ signal }) => apiGet<{ data: Lookup[] }>('/departments', { isActive: true }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}

export function useLocations() {
  return useQuery({
    queryKey: ['lookups', 'locations'],
    queryFn: ({ signal }) => apiGet<{ data: Lookup[] }>('/locations', { isActive: true }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}
