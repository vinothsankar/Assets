import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ApiError, apiPost, applyFieldErrors } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { FileDropzone } from '@/components/FileDropzone';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { useAssetCategories } from '@/pages/assets/api';
import { useVendorOptions } from '@/pages/vendors/api';
import {
  FILE_ERROR_CODES,
  MAX_QUANTITY,
  MAX_SERIAL_LENGTH,
  PURCHASES_KEY,
  purchaseSchema,
  toPurchaseFormData,
  type Purchase,
  type PurchaseFormValues,
} from './api';

const field = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

function Err({ msg }: { msg?: string }) {
  return msg ? (
    <p role="alert" className="mt-1 text-sm text-red-600">
      {msg}
    </p>
  ) : null;
}

export function PurchaseCreatePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canUpload = usePermission('documents.upload');
  const vendors = useVendorOptions();
  const categories = useAssetCategories();
  const [invoice, setInvoice] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<PurchaseFormValues>({
    resolver: zodResolver(purchaseSchema),
    defaultValues: {
      vendorId: '',
      categoryId: '',
      name: '',
      brand: '',
      model: '',
      specifications: '',
      quantity: '1',
      unitCost: '',
      taxAmount: '',
      purchaseDate: '',
      invoiceNumber: '',
      poNumber: '',
      remarks: '',
      serialNumbers: [],
    },
  });

  const qtyText = watch('quantity');
  const qty = /^\d+$/.test((qtyText ?? '').trim()) ? Math.min(Number(qtyText), MAX_QUANTITY) : 0;

  const save = useMutation({
    mutationFn: (fd: FormData) => apiPost<Purchase>('/purchases', fd),
  });

  const onSubmit = handleSubmit(async (v) => {
    setFileError(null);
    try {
      const saved = await save.mutateAsync(toPurchaseFormData(v, invoice));
      await qc.invalidateQueries({ queryKey: PURCHASES_KEY });
      await qc.invalidateQueries({ queryKey: ['assets'] });
      toast.success('Purchase recorded');
      navigate(`/purchases/${saved.id}`);
    } catch (err) {
      if (err instanceof ApiError && FILE_ERROR_CODES.has(err.code)) {
        setFileError(err.message);
        return;
      }
      if (applyFieldErrors(err, setError)) return;
      toast.error(err instanceof ApiError ? err.message : 'Could not save the purchase');
    }
  });

  const text = (id: keyof PurchaseFormValues & string, label: string, props: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`pur-${id}`} className="text-sm font-medium">{label}</label>
      <input
        id={`pur-${id}`}
        className={field}
        aria-invalid={!!errors[id as keyof typeof errors]}
        {...props}
        {...register(id as never)}
      />
      <Err msg={(errors as Record<string, { message?: string } | undefined>)[id]?.message} />
    </div>
  );

  const serialErrors = errors.serialNumbers as unknown as
    | ({ message?: string } & Array<{ message?: string } | undefined>)
    | undefined;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Add purchase</h1>
      <form onSubmit={onSubmit} noValidate className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="pur-vendorId" className="text-sm font-medium">Vendor</label>
          <select id="pur-vendorId" className={field} aria-invalid={!!errors.vendorId} {...register('vendorId')}>
            <option value="">Select vendor</option>
            {vendors.data?.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
          <Err msg={errors.vendorId?.message} />
        </div>
        <div>
          <label htmlFor="pur-categoryId" className="text-sm font-medium">Category</label>
          <select id="pur-categoryId" className={field} aria-invalid={!!errors.categoryId} {...register('categoryId')}>
            <option value="">Select category</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <Err msg={errors.categoryId?.message} />
        </div>
        {text('name', 'Name', { maxLength: 200 })}
        {text('brand', 'Brand', { maxLength: 100, placeholder: 'e.g. Dell' })}
        {text('model', 'Model', { maxLength: 100, placeholder: 'e.g. Latitude 5440' })}
        {text('quantity', 'Quantity', { type: 'number', min: 1, max: MAX_QUANTITY, inputMode: 'numeric' })}
        {text('unitCost', 'Unit cost', { inputMode: 'decimal', placeholder: '0.00' })}
        {text('taxAmount', 'Tax amount', { inputMode: 'decimal', placeholder: '0.00' })}
        {text('purchaseDate', 'Purchase date', { type: 'date' })}
        {text('invoiceNumber', 'Invoice number', { maxLength: 100 })}
        {text('poNumber', 'PO number', { maxLength: 100 })}
        <div className="sm:col-span-2">
          <label htmlFor="pur-remarks" className="text-sm font-medium">Remarks</label>
          <textarea id="pur-remarks" rows={2} maxLength={1000} className={`${field} h-auto py-2`} {...register('remarks')} />
          <Err msg={errors.remarks?.message} />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="pur-specifications" className="text-sm font-medium">Specifications / description</label>
          <textarea
            id="pur-specifications"
            rows={3}
            maxLength={2000}
            placeholder="e.g. Intel i7, 16 GB RAM, 512 GB SSD"
            className={`${field} h-auto py-2`}
            {...register('specifications')}
          />
          <Err msg={errors.specifications?.message} />
        </div>
        {qty > 0 && (
          <fieldset className="sm:col-span-2">
            <legend className="text-sm font-medium">Serial numbers (optional)</legend>
            <p className="text-xs text-muted-foreground">Leave an entry blank if a unit has no serial number.</p>
            <ol className="mt-2 grid gap-2 sm:grid-cols-2">
              {Array.from({ length: qty }, (_, i) => (
                <li key={i}>
                  <label htmlFor={`pur-serial-${i}`} className="text-xs">Serial {i + 1}</label>
                  <input
                    id={`pur-serial-${i}`}
                    className={field}
                    maxLength={MAX_SERIAL_LENGTH}
                    aria-invalid={!!serialErrors?.[i]}
                    {...register(`serialNumbers.${i}` as const)}
                  />
                  <Err msg={serialErrors?.[i]?.message} />
                </li>
              ))}
            </ol>
            <Err msg={serialErrors?.message} />
          </fieldset>
        )}

        {canUpload && (
          <div className="sm:col-span-2">
            <FileDropzone
              id="pur-invoice"
              label="Invoice (optional)"
              value={invoice}
              onChange={(f) => {
                setInvoice(f);
                setFileError(null);
              }}
              error={fileError}
            />
          </div>
        )}

        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="outline" onClick={() => navigate('/purchases')}>Cancel</Button>
          <Button type="submit" disabled={isSubmitting}>Save</Button>
        </div>
      </form>
    </div>
  );
}
