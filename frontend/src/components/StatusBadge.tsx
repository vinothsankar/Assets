import { cn } from '@/lib/utils';

type Entry = { label: string; className: string };

const tone = {
  green: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  blue: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  amber: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-300',
  orange: 'bg-orange-100 text-orange-900 dark:bg-orange-900/40 dark:text-orange-300',
  red: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  gray: 'bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-gray-200',
  purple: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
  teal: 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300',
};

export const STATUS_STYLES = {
  assetStatus: {
    available: { label: 'Available', className: tone.green },
    assigned: { label: 'Assigned', className: tone.blue },
    under_repair: { label: 'Under Repair', className: tone.amber },
    lost: { label: 'Lost', className: tone.red },
    retired: { label: 'Retired', className: tone.gray },
    reserved: { label: 'Reserved', className: tone.purple },
  },
  condition: {
    new: { label: 'New', className: tone.teal },
    good: { label: 'Good', className: tone.green },
    fair: { label: 'Fair', className: tone.amber },
    damaged: { label: 'Damaged', className: tone.red },
  },
  employeeStatus: {
    active: { label: 'Active', className: tone.green },
    inactive: { label: 'Inactive', className: tone.gray },
    resigned: { label: 'Resigned', className: tone.orange },
  },
} satisfies Record<string, Record<string, Entry>>;

export type StatusKind = keyof typeof STATUS_STYLES;

export function StatusBadge({
  kind,
  value,
  className,
}: {
  kind: StatusKind;
  value: string;
  className?: string;
}) {
  const entry = (STATUS_STYLES[kind] as Record<string, Entry>)[value];
  const label = entry?.label ?? value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span
      data-status={value}
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        entry?.className ?? tone.gray,
        className,
      )}
    >
      {label}
    </span>
  );
}
