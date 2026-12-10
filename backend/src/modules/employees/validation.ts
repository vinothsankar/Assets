import { z } from 'zod';

/** Field rules for employees, shared by the employees API and the Excel importer (requirement 2.16). */

export const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const dateStr = (label: string) =>
  z.string(`${label} is required`).refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`);
export const text = (label: string, max: number) =>
  z
    .string(`${label} is required`)
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);
export const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null));
export const uuid = (label: string) => z.string(`${label} is required`).uuid(`${label} is invalid`);

export const EMPLOYEE_STATUSES = ['active', 'inactive', 'resigned'] as const;
export const employeeStatusSchema = z.enum(EMPLOYEE_STATUSES, 'Status must be active, inactive or resigned');

export const employeeFieldShape = {
  employeeCode: text('Employee code', 30),
  fullName: text('Full name', 150),
  workEmail: z
    .string('Work email is required')
    .trim()
    .min(1, 'Work email is required')
    .max(254, 'Work email must be at most 254 characters')
    .email('Work email must be a valid email address'),
  departmentId: uuid('Department'),
  designation: text('Designation', 100),
  locationId: uuid('Office location'),
  joiningDate: dateStr('Joining date'),
  contactNumber: optText('Contact number', 20),
  remarks: optText('Remarks', 1000),
  exitDate: dateStr('Exit date').nullish(),
};

export const employeeCreateSchema = z.object({
  ...employeeFieldShape,
  status: employeeStatusSchema.default('active'),
});
