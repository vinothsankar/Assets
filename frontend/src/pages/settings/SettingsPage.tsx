import { useEffect, useState } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Link } from 'react-router-dom';
import { ApiError, toFieldErrors } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { ApprovalsList } from './ApprovalsList';
import { diffSettings, useSaveSettings, useSettings, type AppSettings } from './settingsApi';

const input = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

function SettingsForm({ saved }: { saved: AppSettings }) {
  const canManage = usePermission('settings.manage');
  const save = useSaveSettings();
  const [draft, setDraft] = useState<AppSettings>(saved);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => setDraft(saved), [saved]);

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const num = (k: keyof AppSettings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(k, (e.target.value === '' ? NaN : Number(e.target.value)) as never);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const patch = diffSettings(saved, draft);
    if (Object.keys(patch).length === 0) {
      toast.success('No changes to save');
      return;
    }
    try {
      await save.mutateAsync(patch);
      setErrors({});
      toast.success('Settings saved');
    } catch (err) {
      setErrors(toFieldErrors(err));
      toast.error(err instanceof ApiError ? err.message : 'Could not save settings');
    }
  };

  const text = (k: keyof AppSettings, label: string) => (
    <div>
      <label htmlFor={`s-${k}`} className="text-sm font-medium">{label}</label>
      <input
        id={`s-${k}`}
        className={input}
        disabled={!canManage}
        value={String(draft[k] ?? '')}
        onChange={(e) => set(k, e.target.value as never)}
        aria-invalid={!!errors[k]}
      />
      {errors[k] && <p role="alert" className="mt-1 text-sm text-red-600">{errors[k]}</p>}
    </div>
  );
  const number = (k: keyof AppSettings, label: string) => (
    <div>
      <label htmlFor={`s-${k}`} className="text-sm font-medium">{label}</label>
      <input
        id={`s-${k}`}
        type="number"
        className={input}
        disabled={!canManage}
        value={Number.isNaN(draft[k]) ? '' : String(draft[k])}
        onChange={num(k)}
        aria-invalid={!!errors[k]}
      />
      {errors[k] && <p role="alert" className="mt-1 text-sm text-red-600">{errors[k]}</p>}
    </div>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="grid max-w-2xl gap-4 sm:grid-cols-2">
      {text('company_name', 'Company name')}
      {text('default_currency', 'Default currency')}
      <div>
        <label htmlFor="s-supported_currencies" className="text-sm font-medium">Supported currencies (comma separated)</label>
        <input
          id="s-supported_currencies"
          className={input}
          disabled={!canManage}
          value={draft.supported_currencies.join(', ')}
          onChange={(e) =>
            set('supported_currencies', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))
          }
        />
        {errors.supported_currencies && (
          <p role="alert" className="mt-1 text-sm text-red-600">{errors.supported_currencies}</p>
        )}
      </div>
      {text('app_timezone', 'Timezone')}
      {number('warranty_expiry_days', 'Warranty expiry alert (days)')}
      {number('low_stock_threshold_default', 'Default low-stock threshold')}
      {number('session_idle_minutes', 'Session idle timeout (minutes)')}
      {number('session_absolute_hours', 'Session lifetime (hours)')}
      {number('notification_refresh_minutes', 'Notification refresh (minutes)')}
      {text('receipt_footer', 'Receipt footer')}
      <div className="flex items-center gap-2 sm:col-span-2">
        <input
          id="s-approval"
          type="checkbox"
          disabled={!canManage}
          checked={draft.approval_workflow_enabled}
          onChange={(e) => set('approval_workflow_enabled', e.target.checked)}
        />
        <label htmlFor="s-approval" className="text-sm font-medium">
          Require approval for retire, lost and bulk status updates by IT Manager
        </label>
      </div>
      {canManage && (
        <div className="sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>Save settings</Button>
        </div>
      )}
    </form>
  );
}

export function SettingsPage() {
  const { data, isLoading, error } = useSettings();
  const canViewApprovals = usePermission('approvals.view');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      {isLoading && <LoadingState label="Loading settings" />}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error instanceof ApiError ? error.message : 'Could not load settings.'}
        </p>
      )}
      {data && <SettingsForm saved={data} />}
      {canViewApprovals && <ApprovalsList />}
      <ul className="list-disc pl-5 text-sm">
        <li>
          <Link className="text-primary underline" to="/settings/categories">
            Asset categories
          </Link>
        </li>
        <li>
          <Link className="text-primary underline" to="/settings/locations">
            Locations and departments
          </Link>
        </li>
      </ul>
    </div>
  );
}
