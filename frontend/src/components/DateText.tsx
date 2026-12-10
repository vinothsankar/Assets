import { formatDate } from '@/lib/format';

export function DateText({
  value,
  className,
}: {
  value: string | Date | null | undefined;
  className?: string;
}) {
  const text = formatDate(value);
  const iso = typeof value === 'string' ? value : value instanceof Date ? value.toISOString() : undefined;
  return iso && text !== '—' ? (
    <time dateTime={iso} className={className}>
      {text}
    </time>
  ) : (
    <span className={className}>{text}</span>
  );
}
