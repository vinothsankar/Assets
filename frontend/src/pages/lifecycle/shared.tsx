import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

export const control = 'h-9 w-full rounded-md border bg-background px-3 text-sm';
export const area = 'min-h-16 w-full rounded-md border bg-background px-3 py-2 text-sm';

export { FormField as Field } from '@/components/FormField';

export function DialogShell({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  busy,
  formError,
  onSubmit,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  submitLabel: string;
  busy: boolean;
  formError: string | null;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className={`max-h-[90vh] overflow-y-auto ${wide ? 'sm:max-w-2xl' : ''}`}>
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">{description}</DialogDescription>
        <form onSubmit={onSubmit} noValidate className="mt-4 space-y-3">
          {children}
          {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>{submitLabel}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReceiptLink({ href, label }: { href: string; label: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} target="_blank" rel="noopener noreferrer" download>{label}</a>
    </Button>
  );
}
