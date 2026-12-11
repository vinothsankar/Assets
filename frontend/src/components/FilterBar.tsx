import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';

export const FILTER_DEBOUNCE_MS = 300;
const control = 'h-10 w-full rounded-md border bg-background px-3 text-sm sm:h-9';

export interface FilterOption {
  value: string;
  label: string;
}

export interface FilterField {
  /** Query-string key and key in the values object. */
  key: string;
  label: string;
  /** DOM id for the control (label association). */
  id: string;
  type: 'search' | 'select' | 'date';
  placeholder?: string;
  /** select: label of the empty option, e.g. "All categories". */
  allLabel?: string;
  options?: FilterOption[];
  /** search: apply on submit (button) instead of while typing. */
  submit?: boolean;
  maxLength?: number;
}

export type FilterValues = Record<string, string>;

/** Holds filter values for a list page; `onChange` fires on any change (use it to reset to page 1). */
export function useFilterState<T extends FilterValues>(initial: T, onChange?: () => void) {
  const [values, setValues] = useState<T>(initial);
  const set = useCallback(
    (key: string, value: string) => {
      setValues((v) => (v[key] === value ? v : { ...v, [key]: value }));
      onChange?.();
    },
    [onChange],
  );
  const clear = useCallback(() => {
    setValues(initial);
    onChange?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChange]);
  const active = Object.values(values).some((v) => v !== '');
  return { values, set, clear, active };
}

function SearchInput({
  field,
  value,
  onCommit,
}: {
  field: FilterField;
  value: string;
  onCommit: (v: string) => void;
}) {
  const [text, setText] = useState(value);

  // Follow external changes (Clear filters).
  useEffect(() => {
    setText((t) => (t.trim() === value ? t : value));
  }, [value]);

  useEffect(() => {
    if (field.submit) return;
    const trimmed = text.trim();
    if (trimmed === value) return;
    const t = setTimeout(() => onCommit(trimmed), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const input = (
    <div className="filter-wide sm:col-auto">
      <label htmlFor={field.id} className="mb-1 block text-sm font-medium">{field.label}</label>
      <input
        id={field.id}
        type="search"
        className={`${control} sm:w-64`}
        placeholder={field.placeholder}
        maxLength={field.maxLength ?? 100}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
    </div>
  );
  if (!field.submit) return input;
  return (
    <form
      className="filter-wide flex items-end gap-2 sm:col-auto"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onCommit(text.trim());
      }}
    >
      {input}
      <Button type="submit" variant="outline">Search</Button>
    </form>
  );
}

/** Reusable server-side filter bar: debounced search, selects and date inputs plus "Clear filters". */
export function FilterBar({
  fields,
  values,
  onChange,
  onClear,
}: {
  fields: FilterField[];
  values: FilterValues;
  onChange: (key: string, value: string) => void;
  onClear: () => void;
}) {
  const active = fields.some((f) => (values[f.key] ?? '') !== '');
  return (
    <div className="filter-row" role="search">
      {fields.map((f) => {
        const value = values[f.key] ?? '';
        if (f.type === 'search') {
          return <SearchInput key={f.key} field={f} value={value} onCommit={(v) => onChange(f.key, v)} />;
        }
        return (
          <div key={f.key}>
            <label htmlFor={f.id} className="mb-1 block text-sm font-medium">{f.label}</label>
            {f.type === 'select' ? (
              <select id={f.id} className={control} value={value} onChange={(e) => onChange(f.key, e.target.value)}>
                <option value="">{f.allLabel ?? 'All'}</option>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            ) : (
              <input
                id={f.id}
                type="date"
                className={control}
                value={value}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            )}
          </div>
        );
      })}
      {active && <Button variant="outline" className="filter-wide sm:col-auto" onClick={onClear}>Clear filters</Button>}
    </div>
  );
}
