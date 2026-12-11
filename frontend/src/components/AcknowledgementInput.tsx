import { useEffect } from 'react';
import type { Acknowledgement } from '@/pages/lifecycle/api';

/**
 * Who acknowledged the handover: always the signed-in user, shown read-only. The server records the
 * name from the session as well, so it cannot be changed or faked from the browser.
 */
export function AcknowledgementInput({
  userName,
  onChange,
  error,
}: {
  /** Full name of the signed-in user (from the session). */
  userName: string;
  onChange: (ack: Acknowledgement | null) => void;
  error?: string;
}) {
  const name = userName.trim();
  useEffect(() => {
    onChange(name ? { type: 'typed', name } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Acknowledged by</legend>
      <label className="flex items-center gap-1 text-sm">
        <input type="radio" name="ack-mode" checked readOnly />
        My name
      </label>
      <input
        aria-label="Acknowledged by"
        className="h-9 w-full cursor-not-allowed rounded-md border bg-muted px-3 text-sm"
        value={userName}
        readOnly
        tabIndex={-1}
      />
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </fieldset>
  );
}