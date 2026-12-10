import type { PreviewRow, RowError } from './api';

const th = 'px-3 py-2 text-left font-medium whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';

/** Shows every parsed row. Rows with errors are highlighted and list each row, column and reason. */
export function ImportPreviewTable({ rows, errors }: { rows: PreviewRow[]; errors: RowError[] }) {
  const byRow = new Map<number, RowError[]>();
  for (const e of errors) byRow.set(e.row, [...(byRow.get(e.row) ?? []), e]);
  const columns = rows.length > 0 ? Object.keys(rows[0]!.values) : [];

  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm" aria-label="Import preview">
        <thead className="bg-muted/50">
          <tr>
            <th className={th}>Row</th>
            {columns.map((c) => (
              <th key={c} className={th}>{c}</th>
            ))}
            <th className={th}>Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const errs = byRow.get(r.row) ?? [];
            const bad = new Set(errs.map((e) => e.column));
            return (
              <tr key={r.row} className={`border-t ${errs.length ? 'bg-red-50' : ''}`} data-testid={`import-row-${r.row}`}>
                <td className={td}>{r.row}</td>
                {columns.map((c) => (
                  <td key={c} className={`${td} ${bad.has(c) ? 'font-medium text-red-700' : ''}`}>
                    {r.values[c] ?? ''}
                  </td>
                ))}
                <td className="px-3 py-2">
                  {errs.length === 0 ? (
                    <span className="text-green-700">Valid</span>
                  ) : (
                    <ul className="list-disc pl-4 text-red-700">
                      {errs.map((e, i) => (
                        <li key={i}>Row {e.row}, {e.column}: {e.reason}</li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
