import { useForm } from 'react-hook-form';
import { LoadingState } from '@/components/LoadingState';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, apiGet, apiPatch, apiPost, applyFieldErrors } from '@/api/client';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import {
  EMPLOYEES_KEY,
  employeeSchema,
  useDepartments,
  useLocations,
  type Employee,
  type EmployeeFormValues,
  type Lookup,
} from './api';

const field = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

function Err({ msg }: { msg?: string }) {
  return msg ? (
    <p role="alert" className="mt-1 text-sm text-red-600">
      {msg}
    </p>
  ) : null;
}

/** Waits for the lookups so the select elements can show the saved values. */
export function EmployeeForm({ employee }: { employee: Employee | null }) {
  const departments = useDepartments();
  const locations = useLocations();
  if (departments.isLoading || locations.isLoading) return <LoadingState />;
  return (
    <EmployeeFormInner
      employee={employee}
      departments={departments.data ?? []}
      locations={locations.data ?? []}
    />
  );
}

function EmployeeFormInner({
  employee,
  departments,
  locations,
}: {
  employee: Employee | null;
  departments: Lookup[];
  locations: Lookup[];
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<EmployeeFormValues>({
    resolver: zodResolver(employeeSchema),
    defaultValues: {
      employeeCode: employee?.employeeCode ?? '',
      fullName: employee?.fullName ?? '',
      workEmail: employee?.workEmail ?? '',
      departmentId: employee?.departmentId ?? '',
      designation: employee?.designation ?? '',
      locationId: employee?.locationId ?? '',
      joiningDate: employee?.joiningDate ?? '',
      contactNumber: employee?.contactNumber ?? '',
      remarks: employee?.remarks ?? '',
    },
  });

  const save = useMutation({
    mutationFn: (v: EmployeeFormValues) =>
      employee
        ? apiPatch<Employee>(`/employees/${employee.id}`, { ...v, version: employee.version })
        : apiPost<Employee>('/employees', v),
  });

  const onSubmit = handleSubmit(async (v) => {
    try {
      const saved = await save.mutateAsync(v);
      await qc.invalidateQueries({ queryKey: EMPLOYEES_KEY });
      await qc.invalidateQueries({ queryKey: ['lookups'] });
      toast.success(employee ? 'Employee updated' : 'Employee created');
      navigate(`/employees/${saved.id}`);
    } catch (err) {
      if (applyFieldErrors(err, setError)) return;
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        toast.error('This employee was changed by someone else. Reload the page and try again.');
      } else {
        toast.error(err instanceof ApiError ? err.message : 'Could not save the employee');
      }
    }
  });

  const text = (id: keyof EmployeeFormValues, label: string, props: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`emp-${id}`} className="text-sm font-medium">{label}</label>
      <input
        id={`emp-${id}`}
        className={field}
        aria-invalid={!!errors[id]}
        {...props}
        {...register(id)}
      />
      <Err msg={errors[id]?.message} />
    </div>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="grid max-w-3xl gap-4 sm:grid-cols-2">
      {text('employeeCode', 'Employee code', { maxLength: 30 })}
      {text('fullName', 'Full name', { maxLength: 150 })}
      {text('workEmail', 'Work email', { type: 'email', maxLength: 254 })}
      {text('designation', 'Designation', { maxLength: 100 })}
      <div>
        <label htmlFor="emp-departmentId" className="text-sm font-medium">Department</label>
        <select id="emp-departmentId" className={field} aria-invalid={!!errors.departmentId} {...register('departmentId')}>
          <option value="">Select department</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        <Err msg={errors.departmentId?.message} />
      </div>
      <div>
        <label htmlFor="emp-locationId" className="text-sm font-medium">Office location</label>
        <select id="emp-locationId" className={field} aria-invalid={!!errors.locationId} {...register('locationId')}>
          <option value="">Select location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
        <Err msg={errors.locationId?.message} />
      </div>
      {text('joiningDate', 'Joining date', { type: 'date' })}
      {text('contactNumber', 'Contact number', { maxLength: 20 })}
      <div className="sm:col-span-2">
        <label htmlFor="emp-remarks" className="text-sm font-medium">Remarks</label>
        <textarea
          id="emp-remarks"
          rows={3}
          maxLength={1000}
          className={`${field} h-auto py-2`}
          {...register('remarks')}
        />
        <Err msg={errors.remarks?.message} />
      </div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="outline" onClick={() => navigate(employee ? `/employees/${employee.id}` : '/employees')}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>Save</Button>
      </div>
    </form>
  );
}

export function EmployeeCreatePage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Add employee</h1>
      <EmployeeForm employee={null} />
    </div>
  );
}

export function EmployeeEditPage() {
  const { id = '' } = useParams();
  const { data, isLoading, error } = useQuery({
    queryKey: [...EMPLOYEES_KEY, id],
    queryFn: ({ signal }) => apiGet<Employee>(`/employees/${id}`, undefined, signal),
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Edit employee</h1>
      <Link className="text-sm text-primary underline" to={`/employees/${id}`}>Back to employee</Link>
      {isLoading && <LoadingState />}
      {error && <p role="alert" className="text-sm text-red-600">Could not load the employee.</p>}
      {data && <EmployeeForm key={data.version} employee={data} />}
    </div>
  );
}
