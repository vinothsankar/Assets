import { useForm } from 'react-hook-form';
import { LoadingState } from '@/components/LoadingState';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, apiGet, apiPatch, apiPost, applyFieldErrors } from '@/api/client';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { GST_LENGTH, VENDORS_KEY, toVendorBody, vendorSchema, type Vendor, type VendorFormValues } from './api';

const field = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

function Err({ msg }: { msg?: string }) {
  return msg ? (
    <p role="alert" className="mt-1 text-sm text-red-600">
      {msg}
    </p>
  ) : null;
}

export function VendorForm({ vendor }: { vendor: Vendor | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<VendorFormValues>({
    resolver: zodResolver(vendorSchema),
    defaultValues: {
      name: vendor?.name ?? '',
      contactPerson: vendor?.contactPerson ?? '',
      email: vendor?.email ?? '',
      phone: vendor?.phone ?? '',
      address: vendor?.address ?? '',
      gstNumber: vendor?.gstNumber ?? '',
      website: vendor?.website ?? '',
      remarks: vendor?.remarks ?? '',
      isActive: vendor?.isActive ?? true,
    },
  });

  const save = useMutation({
    mutationFn: (v: VendorFormValues) =>
      vendor
        ? apiPatch<Vendor>(`/vendors/${vendor.id}`, { ...toVendorBody(v), isActive: v.isActive, version: vendor.version })
        : apiPost<Vendor>('/vendors', toVendorBody(v)),
  });

  const onSubmit = handleSubmit(async (v) => {
    try {
      const saved = await save.mutateAsync(v);
      await qc.invalidateQueries({ queryKey: VENDORS_KEY });
      await qc.invalidateQueries({ queryKey: ['lookups'] });
      toast.success(vendor ? 'Vendor updated' : 'Vendor created');
      navigate(`/vendors/${saved.id}`);
    } catch (err) {
      if (applyFieldErrors(err, setError)) return;
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        toast.error('This vendor was changed by someone else. Reload the page and try again.');
      } else {
        toast.error(err instanceof ApiError ? err.message : 'Could not save the vendor');
      }
    }
  });

  const text = (id: keyof Omit<VendorFormValues, 'isActive'>, label: string, props: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`ven-${id}`} className="text-sm font-medium">{label}</label>
      <input id={`ven-${id}`} className={field} aria-invalid={!!errors[id]} {...props} {...register(id)} />
      <Err msg={errors[id]?.message} />
    </div>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="grid max-w-3xl gap-4 sm:grid-cols-2">
      {text('name', 'Name', { maxLength: 150 })}
      {text('contactPerson', 'Contact person', { maxLength: 100 })}
      {text('email', 'Email', { type: 'email', maxLength: 254 })}
      {text('phone', 'Phone', { maxLength: 20 })}
      {text('gstNumber', 'GST number', { maxLength: GST_LENGTH, placeholder: '15 characters' })}
      {text('website', 'Website', { maxLength: 200, placeholder: 'https://' })}
      <div className="sm:col-span-2">
        <label htmlFor="ven-address" className="text-sm font-medium">Address</label>
        <textarea id="ven-address" rows={2} maxLength={500} className={`${field} h-auto py-2`} {...register('address')} />
        <Err msg={errors.address?.message} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="ven-remarks" className="text-sm font-medium">Remarks</label>
        <textarea id="ven-remarks" rows={3} maxLength={1000} className={`${field} h-auto py-2`} {...register('remarks')} />
        <Err msg={errors.remarks?.message} />
      </div>
      {vendor && (
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" {...register('isActive')} /> Active
        </label>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="outline" onClick={() => navigate(vendor ? `/vendors/${vendor.id}` : '/vendors')}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>Save</Button>
      </div>
    </form>
  );
}

export function VendorCreatePage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Add vendor</h1>
      <VendorForm vendor={null} />
    </div>
  );
}

export function VendorEditPage() {
  const { id = '' } = useParams();
  const { data, isLoading, error } = useQuery({
    queryKey: [...VENDORS_KEY, id],
    queryFn: ({ signal }) => apiGet<Vendor>(`/vendors/${id}`, undefined, signal),
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Edit vendor</h1>
      <Link className="text-sm text-primary underline" to={`/vendors/${id}`}>Back to vendor</Link>
      {isLoading && <LoadingState />}
      {error && <p role="alert" className="text-sm text-red-600">Could not load the vendor.</p>}
      {data && <VendorForm key={data.version} vendor={data} />}
    </div>
  );
}
