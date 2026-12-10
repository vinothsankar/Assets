import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, apiPost } from '@/api/client';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/auth/AuthProvider';
import { toast } from '@/lib/toast';

const FIELD = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

export const newPasswordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border bg-background p-6">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function FieldError({ message }: { message?: string }) {
  return message ? <p role="alert" className="mt-1 text-sm text-red-600">{message}</p> : null;
}

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'),
  password: z.string().min(1, 'Password is required'),
});

export function LoginPage() {
  const { status, login, sessionExpired } = useAuth();
  const location = useLocation();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });

  const from = (location.state as { from?: { pathname: string; search?: string } } | null)?.from;
  if (status === 'authenticated') {
    return <Navigate to={from ? `${from.pathname}${from.search ?? ''}` : '/'} replace />;
  }

  const onSubmit = handleSubmit(async (v) => {
    setFormError(null);
    try {
      await login(v.email, v.password);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
    }
  });

  return (
    <Card title="Sign in">
      {sessionExpired && (
        <p role="status" className="text-sm">Your session has expired. Sign in again to continue.</p>
      )}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="login-email" className="text-sm font-medium">Email</label>
          <input id="login-email" type="email" autoComplete="username" className={FIELD} {...register('email')} />
          <FieldError message={errors.email?.message} />
        </div>
        <div>
          <label htmlFor="login-password" className="text-sm font-medium">Password</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            className={FIELD}
            {...register('password')}
          />
          <FieldError message={errors.password?.message} />
        </div>
        {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
        <Button type="submit" className="w-full" disabled={isSubmitting}>Sign in</Button>
      </form>
      <Link to="/forgot-password" className="text-sm underline">Forgot password?</Link>
    </Card>
  );
}

const forgotSchema = z.object({ email: loginSchema.shape.email });

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof forgotSchema>>({ resolver: zodResolver(forgotSchema) });

  const onSubmit = handleSubmit(async (v) => {
    setFormError(null);
    try {
      await apiPost('/auth/forgot-password', { email: v.email });
      setSent(true);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not send the request. Try again.');
    }
  });

  return (
    <Card title="Forgot password">
      {sent ? (
        <p role="status" className="text-sm">
          If an account exists for that email, a reset link has been sent.
        </p>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="forgot-email" className="text-sm font-medium">Email</label>
            <input id="forgot-email" type="email" className={FIELD} {...register('email')} />
            <FieldError message={errors.email?.message} />
          </div>
          {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
          <Button type="submit" className="w-full" disabled={isSubmitting}>Send reset link</Button>
        </form>
      )}
      <Link to="/login" className="text-sm underline">Back to sign in</Link>
    </Card>
  );
}

const resetSchema = z
  .object({ newPassword: newPasswordSchema, confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof resetSchema>>({ resolver: zodResolver(resetSchema) });

  const onSubmit = handleSubmit(async (v) => {
    setFormError(null);
    try {
      await apiPost('/auth/reset-password', { token, newPassword: v.newPassword });
      toast.success('Password reset. Sign in with your new password.');
      navigate('/login', { replace: true });
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not reset the password. Try again.');
    }
  });

  if (!token) {
    return (
      <Card title="Reset password">
        <p role="alert" className="text-sm text-red-600">This reset link is invalid or incomplete.</p>
        <Link to="/forgot-password" className="text-sm underline">Request a new link</Link>
      </Card>
    );
  }

  return (
    <Card title="Reset password">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="reset-new" className="text-sm font-medium">New password</label>
          <input id="reset-new" type="password" autoComplete="new-password" className={FIELD} {...register('newPassword')} />
          <FieldError message={errors.newPassword?.message} />
        </div>
        <div>
          <label htmlFor="reset-confirm" className="text-sm font-medium">Confirm password</label>
          <input id="reset-confirm" type="password" autoComplete="new-password" className={FIELD} {...register('confirm')} />
          <FieldError message={errors.confirm?.message} />
        </div>
        {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
        <Button type="submit" className="w-full" disabled={isSubmitting}>Reset password</Button>
      </form>
    </Card>
  );
}

const changeSchema = z
  .object({ currentPassword: z.string().min(1, 'Current password is required'), newPassword: newPasswordSchema, confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });

export function ChangePasswordPage() {
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof changeSchema>>({ resolver: zodResolver(changeSchema) });

  const onSubmit = handleSubmit(async (v) => {
    setFormError(null);
    try {
      await apiPost('/auth/change-password', { currentPassword: v.currentPassword, newPassword: v.newPassword });
      toast.success('Password changed');
      reset();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not change the password. Try again.');
    }
  });

  return (
    <div className="max-w-sm space-y-4">
      <h1 className="text-2xl font-semibold">Change password</h1>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="cp-current" className="text-sm font-medium">Current password</label>
          <input id="cp-current" type="password" autoComplete="current-password" className={FIELD} {...register('currentPassword')} />
          <FieldError message={errors.currentPassword?.message} />
        </div>
        <div>
          <label htmlFor="cp-new" className="text-sm font-medium">New password</label>
          <input id="cp-new" type="password" autoComplete="new-password" className={FIELD} {...register('newPassword')} />
          <FieldError message={errors.newPassword?.message} />
        </div>
        <div>
          <label htmlFor="cp-confirm" className="text-sm font-medium">Confirm new password</label>
          <input id="cp-confirm" type="password" autoComplete="new-password" className={FIELD} {...register('confirm')} />
          <FieldError message={errors.confirm?.message} />
        </div>
        {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
        <Button type="submit" disabled={isSubmitting}>Change password</Button>
      </form>
    </div>
  );
}
