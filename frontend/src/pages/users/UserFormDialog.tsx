import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, toFieldErrors, type FieldErrors } from '@/api/client';
import { toast } from '@/lib/toast';
import { DialogShell, Field, control } from '@/pages/lifecycle/shared';
import {
  createUserSchema,
  editUserSchema,
  useCreateUser,
  useUpdateUser,
  type RoleOption,
  type UserRow,
} from './api';

/** Create (user === null) or edit one account. The role list is whatever the server allows this user to assign. */
export function UserFormDialog({
  open,
  onOpenChange,
  user,
  assignableRoles,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: UserRow | null;
  assignableRoles: RoleOption[];
}) {
  const creating = user === null;
  const create = useCreateUser();
  const update = useUpdateUser();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFullName(user?.fullName ?? '');
    setEmail(user?.email ?? '');
    setRoleKey(user?.roleKey ?? assignableRoles[0]?.key ?? '');
    setPassword('');
    setErrors({});
    setFormError(null);
  }, [open, user, assignableRoles]);

  const canPickRole = creating || !!user?.capabilities.changeRole;
  // The current role is always listed, so an account whose role you may not change still displays it.
  const roleOptions =
    !creating && user && !assignableRoles.some((r) => r.key === user.roleKey)
      ? [{ key: user.roleKey, name: user.roleName }, ...assignableRoles]
      : assignableRoles;
  const busy = create.isPending || update.isPending;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = creating
      ? createUserSchema.safeParse({ fullName, email, roleKey, password })
      : editUserSchema.safeParse({ fullName, email, roleKey });
    if (!parsed.success) {
      const fe: FieldErrors = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setErrors(fe);
      return;
    }
    setErrors({});
    const v = parsed.data;
    try {
      if (creating) {
        await create.mutateAsync({ ...(v as { email: string; fullName: string; roleKey: string; password: string }) });
        toast.success(`User ${v.email.toLowerCase()} created. They must change the password at first sign-in.`);
      } else {
        const details: { email?: string; fullName?: string } = {};
        if (v.fullName !== user!.fullName) details.fullName = v.fullName;
        if (v.email.toLowerCase() !== user!.email.toLowerCase()) details.email = v.email;
        const roleChanged = canPickRole && v.roleKey !== user!.roleKey;
        if (Object.keys(details).length === 0 && !roleChanged) {
          onOpenChange(false);
          return;
        }
        await update.mutateAsync({
          id: user!.id,
          details: Object.keys(details).length ? details : undefined,
          roleKey: roleChanged ? v.roleKey : undefined,
        });
        toast.success('User updated');
      }
      onOpenChange(false);
    } catch (err) {
      const fe = toFieldErrors(err);
      if (err instanceof ApiError && err.code === 'EMAIL_IN_USE') fe.email = err.message;
      setErrors(fe);
      setFormError(Object.keys(fe).length === 0 ? (err instanceof ApiError ? err.message : 'Could not save the user') : null);
    }
  }

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={creating ? 'Create user' : 'Edit user'}
      description={
        creating
          ? 'The user signs in with this email and temporary password, and must change it at first sign-in.'
          : 'Change the name, email or role of this account.'
      }
      submitLabel={creating ? 'Create user' : 'Save changes'}
      busy={busy}
      formError={formError}
      onSubmit={submit}
    >
      <Field id="usr-name" label="Full name" error={errors.fullName}>
        <input id="usr-name" className={control} maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </Field>
      <Field id="usr-email" label="Email" error={errors.email}>
        <input id="usr-email" type="email" autoComplete="off" className={control} maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field id="usr-role" label="Role" error={errors.roleKey}>
        <select id="usr-role" className={control} value={roleKey} disabled={!canPickRole} onChange={(e) => setRoleKey(e.target.value)}>
          {roleOptions.map((r) => (
            <option key={r.key} value={r.key}>{r.name}</option>
          ))}
        </select>
        {!canPickRole && <p className="mt-1 text-xs text-muted-foreground">You cannot change the role of this account.</p>}
      </Field>
      {creating && (
        <Field id="usr-password" label="Temporary password" error={errors.password}>
          <input
            id="usr-password"
            type="password"
            autoComplete="new-password"
            className={control}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="mt-1 text-xs text-muted-foreground">At least 12 characters. Share it with the user securely.</p>
        </Field>
      )}
    </DialogShell>
  );
}