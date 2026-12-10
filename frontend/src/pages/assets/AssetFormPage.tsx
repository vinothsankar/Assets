import { useForm } from 'react-hook-form';
import { LoadingState } from '@/components/LoadingState';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, apiGet, apiPatch, apiPost, applyFieldErrors } from '@/api/client';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import {
  ASSETS_KEY,
  ASSET_CONDITIONS,
  ASSET_NAME_MAX,
  assetSchema,
  toAssetBody,
  useAssetCategories,
  useAssetLocations,
  type Asset,
  type AssetFormValues,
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

export function AssetForm({ asset }: { asset: Asset | null }) {
  const categories = useAssetCategories();
  const locations = useAssetLocations();
  if (categories.isLoading || locations.isLoading) return <LoadingState />;
  return <AssetFormInner asset={asset} categories={categories.data ?? []} locations={locations.data ?? []} />;
}

function AssetFormInner({
  asset,
  categories,
  locations,
}: {
  asset: Asset | null;
  categories: Lookup[];
  locations: Lookup[];
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<AssetFormValues>({
    resolver: zodResolver(assetSchema),
    defaultValues: {
      categoryId: asset?.categoryId ?? '',
      name: asset?.name ?? '',
      brand: asset?.brand ?? '',
      model: asset?.model ?? '',
      serialNumber: asset?.serialNumber ?? '',
      specifications: asset?.specifications ?? '',
      description: asset?.description ?? '',
      condition: asset?.condition ?? 'new',
      officeLocationId: asset?.officeLocationId ?? '',
      storageLocationId: asset?.storageLocationId ?? '',
      warrantyStart: asset?.warrantyStart ?? '',
      warrantyExpiry: asset?.warrantyExpiry ?? '',
      remarks: asset?.remarks ?? '',
    },
  });

  const save = useMutation({
    mutationFn: (v: AssetFormValues) =>
      asset
        ? apiPatch<Asset>(`/assets/${asset.id}`, { ...toAssetBody(v), version: asset.version })
        : apiPost<Asset>('/assets', { ...toAssetBody(v), categoryId: v.categoryId }),
  });

  const onSubmit = handleSubmit(async (v) => {
    try {
      const saved = await save.mutateAsync(v);
      await qc.invalidateQueries({ queryKey: ASSETS_KEY });
      toast.success(asset ? 'Asset updated' : 'Asset created');
      navigate(`/assets/${saved.id}`);
    } catch (err) {
      if (applyFieldErrors(err, setError)) return;
      if (err instanceof ApiError && err.code === 'STALE_VERSION') {
        toast.error('This asset was changed by someone else. Reload the page and try again.');
      } else {
        toast.error(err instanceof ApiError ? err.message : 'Could not save the asset');
      }
    }
  });

  const text = (id: keyof AssetFormValues, label: string, props: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`asset-${id}`} className="text-sm font-medium">{label}</label>
      <input id={`asset-${id}`} className={field} aria-invalid={!!errors[id]} {...props} {...register(id)} />
      <Err msg={errors[id]?.message} />
    </div>
  );

  const locationSelect = (id: 'officeLocationId' | 'storageLocationId', label: string) => (
    <div>
      <label htmlFor={`asset-${id}`} className="text-sm font-medium">{label}</label>
      <select id={`asset-${id}`} className={field} aria-invalid={!!errors[id]} {...register(id)}>
        <option value="">None</option>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>{l.name}</option>
        ))}
      </select>
      <Err msg={errors[id]?.message} />
    </div>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="grid max-w-3xl gap-4 sm:grid-cols-2">
      <div>
        <label htmlFor="asset-categoryId" className="text-sm font-medium">Category</label>
        {asset ? (
          <>
            <input id="asset-categoryId" className={field} value={asset.category} disabled readOnly />
            <input type="hidden" {...register('categoryId')} />
          </>
        ) : (
          <select id="asset-categoryId" className={field} aria-invalid={!!errors.categoryId} {...register('categoryId')}>
            <option value="">Select category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
        <Err msg={errors.categoryId?.message} />
      </div>
      {text('name', 'Name', { maxLength: ASSET_NAME_MAX })}
      {text('brand', 'Brand', { maxLength: 100 })}
      {text('model', 'Model', { maxLength: 100 })}
      {text('serialNumber', 'Serial number', { maxLength: 100 })}
      <div>
        <label htmlFor="asset-condition" className="text-sm font-medium">Condition</label>
        <select id="asset-condition" className={field} aria-invalid={!!errors.condition} {...register('condition')}>
          {ASSET_CONDITIONS.map((c) => (
            <option key={c} value={c}>{c.charAt(0).toUpperCase() + c.slice(1)}</option>
          ))}
        </select>
        <Err msg={errors.condition?.message} />
      </div>
      {locationSelect('officeLocationId', 'Office location')}
      {locationSelect('storageLocationId', 'Storage location')}
      {text('warrantyStart', 'Warranty start', { type: 'date' })}
      {text('warrantyExpiry', 'Warranty expiry', { type: 'date' })}
      <div className="sm:col-span-2">
        <label htmlFor="asset-specifications" className="text-sm font-medium">Specifications</label>
        <textarea
          id="asset-specifications"
          rows={3}
          maxLength={2000}
          className={`${field} h-auto py-2`}
          {...register('specifications')}
        />
        <Err msg={errors.specifications?.message} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="asset-description" className="text-sm font-medium">Description</label>
        <textarea
          id="asset-description"
          rows={2}
          maxLength={2000}
          className={`${field} h-auto py-2`}
          {...register('description')}
        />
        <Err msg={errors.description?.message} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="asset-remarks" className="text-sm font-medium">Remarks</label>
        <textarea id="asset-remarks" rows={2} maxLength={1000} className={`${field} h-auto py-2`} {...register('remarks')} />
        <Err msg={errors.remarks?.message} />
      </div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="outline" onClick={() => navigate(asset ? `/assets/${asset.id}` : '/assets')}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>Save</Button>
      </div>
    </form>
  );
}

export function AssetCreatePage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Add asset</h1>
      <AssetForm asset={null} />
    </div>
  );
}

export function AssetEditPage() {
  const { id = '' } = useParams();
  const { data, isLoading, error } = useQuery({
    queryKey: [...ASSETS_KEY, id],
    queryFn: ({ signal }) => apiGet<Asset>(`/assets/${id}`, undefined, signal),
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Edit asset</h1>
      <Link className="text-sm text-primary underline" to={`/assets/${id}`}>Back to asset</Link>
      {isLoading && <LoadingState />}
      {error && <p role="alert" className="text-sm text-red-600">Could not load the asset.</p>}
      {data && <AssetForm key={data.version} asset={data} />}
    </div>
  );
}
