export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" aria-busy="true" data-testid="loading-state" className="space-y-2 p-2">
      <span className="sr-only">{label}</span>
      <div className="h-6 w-1/3 animate-pulse rounded bg-muted" />
      <div className="h-6 w-full animate-pulse rounded bg-muted" />
      <div className="h-6 w-2/3 animate-pulse rounded bg-muted" />
    </div>
  );
}
