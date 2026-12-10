import { formatMoney } from '@/lib/format';

export function MoneyText({
  value,
  currency = 'INR',
  className,
}: {
  value: string | number | null | undefined;
  currency?: string;
  className?: string;
}) {
  return <span className={className}>{formatMoney(value, currency)}</span>;
}
