import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiPatch, apiPost, applyFieldErrors, ApiError, type Paginated } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';

export interface Category {
  id: string;
  name: string;
  code: string;
  description: string | null;
  isActive: boolean;
  tagsIssued: number;
  codeLocked: boolean;
}

export const categorySchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(50, 'Name must be at most 50 characters'),
  code: z.string().regex(/^[A-Z]{2,5}$/, 'Code must be 2 to 5 uppercase letters A-Z'),
  description: z.string().trim().max(500, 'Description must be at most 500 characters').optional(),
});
type FormValues = z.infer<typeof categorySchema>;

const KEY = ['categories'] as const;

function CategoryForm({
  category,
  onClose,
}: {
  category: Category | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(categorySchema),
    defaultValues: {
      name: category?.name ?? '',
      code: category?.code ?? '',
      description: category?.description ?? '',
    },
  });

  const save = useMutation({
    mutationFn: (v: FormValues) =>
      category ? apiPatch<Category>(`/categories/${category.id}`, v) : apiPost<Category>('/categories', v),
  });

  const onSubmit = handleSubmit(async (v) => {
    try {
      await save.mutateAsync(v);
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['lookups'] });
      toast.success(category ? 'Category updated' : 'Category created');
      onClose();
    } catch (err) {
      if (!applyFieldErrors(err, setError)) {
        toast.error(err instanceof ApiError ? err.message : 'Could not save the category');
      }
    }
  });

  const field = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div>
        <label htmlFor="cat-name" className="text-sm font-medium">Name</label>
        <input id="cat-name" className={field} aria-invalid={!!errors.name} {...register('name')} />
        {errors.name && <p role="alert" className="mt-1 text-sm text-red-600">{errors.name.message}</p>}
      </div>
      <div>
        <label htmlFor="cat-code" className="text-sm font-medium">Code prefix</label>
        <input
          id="cat-code"
          className={field}
          maxLength={5}
          disabled={category?.codeLocked}
          aria-invalid={!!errors.code}
          {...register('code', { setValueAs: (v: string) => v.toUpperCase() })}
        />
        {category?.codeLocked && (
          <p className="mt-1 text-xs text-muted-foreground">Locked: asset tags have already been issued.</p>
        )}
        {errors.code && <p role="alert" className="mt-1 text-sm text-red-600">{errors.code.message}</p>}
      </div>
      <div>
        <label htmlFor="cat-desc" className="text-sm font-medium">Description</label>
        <textarea id="cat-desc" rows={2} className={`${field} h-auto py-2`} {...register('description')} />
        {errors.description && (
          <p role="alert" className="mt-1 text-sm text-red-600">{errors.description.message}</p>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={isSubmitting}>Save</Button>
      </div>
    </form>
  );
}

export function CategoriesPage({ canManage = true }: { canManage?: boolean }) {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [toggling, setToggling] = useState<Category | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: [...KEY, page, pageSize],
    queryFn: ({ signal }) => apiGet<Paginated<Category>>('/categories', { page, pageSize }, signal),
  });

  async function toggle(c: Category) {
    try {
      await apiPatch(`/categories/${c.id}`, { isActive: !c.isActive });
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['lookups'] });
      toast.success(c.isActive ? 'Category deactivated' : 'Category activated');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update the category');
      throw err;
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Asset Categories</h1>
        {canManage && <Button onClick={() => setEditing('new')}>Add category</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">Could not load categories.</p>}
      <DataTable<Category>
        columns={[
          { accessorKey: 'name', header: 'Name', enableSorting: false },
          { accessorKey: 'code', header: 'Code', enableSorting: false },
          {
            id: 'status',
            header: 'Status',
            enableSorting: false,
            cell: ({ row }) => (
              <StatusBadge kind="employeeStatus" value={row.original.isActive ? 'active' : 'inactive'} />
            ),
          },
          { accessorKey: 'tagsIssued', header: 'Tags issued', enableSorting: false },
          ...(canManage
            ? [
                {
                  id: 'actions',
                  header: 'Actions',
                  enableSorting: false,
                  cell: ({ row }: { row: { original: Category } }) => (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing(row.original)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setToggling(row.original)}>
                        {row.original.isActive ? 'Deactivate' : 'Activate'}
                      </Button>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
        data={data?.data ?? []}
        total={data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        isLoading={isLoading}
        emptyMessage="No categories yet."
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogTitle className="text-lg font-semibold">
            {editing === 'new' ? 'Add category' : 'Edit category'}
          </DialogTitle>
          <DialogDescription className="sr-only">Category name, code prefix and description</DialogDescription>
          <div className="mt-4">
            {editing !== null && (
              <CategoryForm category={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toggling !== null}
        onOpenChange={(o) => !o && setToggling(null)}
        title={toggling?.isActive ? 'Deactivate category?' : 'Activate category?'}
        description={
          toggling?.isActive
            ? 'No new assets can be created in this category. Existing assets and tags are kept.'
            : undefined
        }
        confirmLabel={toggling?.isActive ? 'Deactivate' : 'Activate'}
        destructive={toggling?.isActive}
        onConfirm={async () => {
          if (toggling) await toggle(toggling);
        }}
      />
    </div>
  );
}
