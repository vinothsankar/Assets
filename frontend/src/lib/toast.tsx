import { toast as sonner, Toaster as SonnerToaster } from 'sonner';

/** Minimum time a toast stays visible, unless dismissed (Req 15.8). */
export const TOAST_DURATION_MS = 5000;

const opts = { duration: TOAST_DURATION_MS, closeButton: true };

export const toast = {
  success: (message: string) => sonner.success(message, opts),
  error: (message: string) => sonner.error(message, opts),
  info: (message: string) => sonner.info(message, opts),
};

export function Toaster() {
  return <SonnerToaster position="top-right" closeButton duration={TOAST_DURATION_MS} />;
}
