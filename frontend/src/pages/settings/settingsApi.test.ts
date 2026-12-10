import { describe, expect, it } from 'vitest';
import { diffSettings, type AppSettings } from './settingsApi';

const base: AppSettings = {
  default_currency: 'INR',
  supported_currencies: ['INR', 'USD'],
  app_timezone: 'Asia/Kolkata',
  warranty_expiry_days: 30,
  low_stock_threshold_default: 2,
  low_stock_thresholds: {},
  approval_workflow_enabled: false,
  session_idle_minutes: 30,
  session_absolute_hours: 12,
  notification_refresh_minutes: 15,
  company_name: '',
  receipt_footer: '',
};

describe('diffSettings', () => {
  it('returns only changed keys', () => {
    expect(diffSettings(base, { ...base, approval_workflow_enabled: true, supported_currencies: ['INR', 'USD'] })).toEqual({
      approval_workflow_enabled: true,
    });
  });
  it('returns empty when nothing changed', () => {
    expect(diffSettings(base, { ...base })).toEqual({});
  });
});
