import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPatch, apiPost, toFieldErrors, type FieldErrors } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';

interface Location {
  id: string;
  name: string;
  type: 'office' | 'storage';
  parentLocationId: string | null;
  address: string | null;
  isActive: boolean;
}
interface Department {
  id: string;
  name: string;
  isActive: boolean;
}

const input = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

function useInvalidate() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['manage'] }),
      qc.invalidateQueries({ queryKey: ['lookups'] }),
    ]);
}

function Err({ msg }: { msg?: string }) {
  return msg ? <p role="alert" className="mt-1 text-sm text-red-600">{msg}</p> : null;
}

function LocationForm({ item, offices, onClose }: { item: Location | null; offices: Location[]; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [name, setName] = useState(item?.name ?? '');
  const [type, setType] = useState<'office' | 'storage'>(item?.type ?? 'office');
  const [parent, setParent] = useState(item?.parentLocationId ?? '');
  const [address, setAddress] = useState(item?.address ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useMutation({
    mutationFn: (body: unknown) => (item ? apiPatch(`/locations/${item.id}`, body) : apiPost('/locations', body)),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErrors({ name: 'Name is required' });
    const body = item
      ? { name: name.trim(), address: address.trim() || null, ...(item.type === 'storage' ? { parentLocationId: parent || null } : {}) }
      : { name: name.trim(), type, address: address.trim() || null, parentLocationId: type === 'storage' ? parent || null : null };
    try {
      await save.mutateAsync(body);
      await invalidate();
      toast.success(item ? 'Location updated' : 'Location created');
      onClose();
    } catch (err) {
      const fe = toFieldErrors(err);
      setErrors(fe);
      if (Object.keys(fe).length === 0) toast.error(err instanceof ApiError ? err.message : 'Could not save the location');
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div>
        <label htmlFor="loc-type" className="text-sm font-medium">Type</label>
        <select id="loc-type" className={input} value={type} disabled={!!item} onChange={(e) => setType(e.target.value as 'office' | 'storage')}>
          <option value="office">Office location</option>
          <option value="storage">Storage location</option>
        </select>
        <Err msg={errors.type} />
      </div>
      <div>
        <label htmlFor="loc-name" className="text-sm font-medium">Name</label>
        <input id="loc-name" className={input} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <Err msg={errors.name} />
      </div>
      {type === 'storage' && (
        <div>
          <label htmlFor="loc-parent" className="text-sm font-medium">Office (optional)</label>
          <select id="loc-parent" className={input} value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">None</option>
            {offices.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
          <Err msg={errors.parentLocationId} />
        </div>
      )}
      <div>
        <label htmlFor="loc-address" className="text-sm font-medium">Address / notes</label>
        <textarea id="loc-address" rows={2} maxLength={300} className={`${input} h-auto py-2`} value={address} onChange={(e) => setAddress(e.target.value)} />
        <Err msg={errors.address} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>Save</Button>
      </div>
    </form>
  );
}

function DepartmentForm({ item, onClose }: { item: Department | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [name, setName] = useState(item?.name ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useMutation({
    mutationFn: (body: unknown) => (item ? apiPatch(`/departments/${item.id}`, body) : apiPost('/departments', body)),
  });
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErrors({ name: 'Name is required' });
    try {
      await save.mutateAsync({ name: name.trim() });
      await invalidate();
      toast.success(item ? 'Department updated' : 'Department created');
      onClose();
    } catch (err) {
      const fe = toFieldErrors(err);
      setErrors(fe);
      if (Object.keys(fe).length === 0) toast.error(err instanceof ApiError ? err.message : 'Could not save the department');
    }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div>
        <label htmlFor="dep-name" className="text-sm font-medium">Name</label>
        <input id="dep-name" className={input} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <Err msg={errors.name} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>Save</Button>
      </div>
    </form>
  );
}

function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        <div className="mt-4">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

export function LocationsPage() {
  const canLoc = usePermission('locations.manage');
  const canDep = usePermission('departments.manage');
  const invalidate = useInvalidate();
  const locations = useQuery({
    queryKey: ['manage', 'locations'],
    queryFn: ({ signal }) => apiGet<{ data: Location[] }>('/locations', undefined, signal),
    select: (r) => r.data,
  });
  const departments = useQuery({
    queryKey: ['manage', 'departments'],
    queryFn: ({ signal }) => apiGet<{ data: Department[] }>('/departments', undefined, signal),
    select: (r) => r.data,
  });
  const [editLoc, setEditLoc] = useState<Location | 'new' | null>(null);
  const [editDep, setEditDep] = useState<Department | 'new' | null>(null);
  const offices = (locations.data ?? []).filter((l) => l.type === 'office' && l.isActive);
  const nameOf = (id: string | null) => locations.data?.find((l) => l.id === id)?.name ?? '—';

  async function toggle(path: string, id: string, isActive: boolean) {
    try {
      await apiPatch(`${path}/${id}`, { isActive: !isActive });
      await invalidate();
      toast.success(isActive ? 'Deactivated' : 'Activated');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update');
    }
  }

  const th = 'px-3 py-2 text-left font-medium';
  const td = 'px-3 py-2';
  return (
    <div className="space-y-8">
      <div className="page-header">
        <h1 className="text-2xl font-semibold">Locations and departments</h1>
        <Link to="/settings" className="text-sm text-primary underline">Back to settings</Link>
      </div>

      <section aria-labelledby="loc-h" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="loc-h" className="text-lg font-semibold">Office and storage locations</h2>
          {canLoc && <Button onClick={() => setEditLoc('new')}>Add location</Button>}
        </div>
        {locations.error && <p role="alert" className="text-sm text-red-600">Could not load locations.</p>}
        <div className="overflow-x-auto rounded-md border">
          <table className="stack-table w-full text-sm" aria-label="Locations">
            <thead className="bg-muted/50">
              <tr><th className={th}>Name</th><th className={th}>Type</th><th className={th}>Office</th><th className={th}>Address</th><th className={th}>Status</th><th className={th} /></tr>
            </thead>
            <tbody>
              {(locations.data ?? []).map((l) => (
                <tr key={l.id} className="border-t">
                  <td data-label="Name" className={td}>{l.name}</td>
                  <td data-label="Type" className={`${td} capitalize`}>{l.type}</td>
                  <td data-label="Office" className={td}>{l.type === 'storage' ? nameOf(l.parentLocationId) : '—'}</td>
                  <td data-label="Address" className={td}>{l.address ?? '—'}</td>
                  <td data-label="Status" className={td}>{l.isActive ? 'Active' : 'Inactive'}</td>
                  <td className={`${td} space-x-2 text-right sm:whitespace-nowrap`}>
                    {canLoc && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditLoc(l)}>Edit</Button>
                        <Button size="sm" variant="outline" onClick={() => toggle('/locations', l.id, l.isActive)}>
                          {l.isActive ? 'Deactivate' : 'Activate'}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {locations.data?.length === 0 && (
                <tr><td className={td} colSpan={6}>No locations yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="dep-h" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="dep-h" className="text-lg font-semibold">Departments</h2>
          {canDep && <Button onClick={() => setEditDep('new')}>Add department</Button>}
        </div>
        {departments.error && <p role="alert" className="text-sm text-red-600">Could not load departments.</p>}
        <div className="overflow-x-auto rounded-md border">
          <table className="stack-table w-full text-sm" aria-label="Departments">
            <thead className="bg-muted/50">
              <tr><th className={th}>Name</th><th className={th}>Status</th><th className={th} /></tr>
            </thead>
            <tbody>
              {(departments.data ?? []).map((d) => (
                <tr key={d.id} className="border-t">
                  <td data-label="Name" className={td}>{d.name}</td>
                  <td data-label="Status" className={td}>{d.isActive ? 'Active' : 'Inactive'}</td>
                  <td className={`${td} space-x-2 text-right sm:whitespace-nowrap`}>
                    {canDep && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditDep(d)}>Edit</Button>
                        <Button size="sm" variant="outline" onClick={() => toggle('/departments', d.id, d.isActive)}>
                          {d.isActive ? 'Deactivate' : 'Activate'}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {departments.data?.length === 0 && (
                <tr><td className={td} colSpan={3}>No departments yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Modal open={!!editLoc} title={editLoc === 'new' ? 'Add location' : 'Edit location'} onClose={() => setEditLoc(null)}>
        {editLoc && <LocationForm item={editLoc === 'new' ? null : editLoc} offices={offices} onClose={() => setEditLoc(null)} />}
      </Modal>
      <Modal open={!!editDep} title={editDep === 'new' ? 'Add department' : 'Edit department'} onClose={() => setEditDep(null)}>
        {editDep && <DepartmentForm item={editDep === 'new' ? null : editDep} onClose={() => setEditDep(null)} />}
      </Modal>
    </div>
  );
}