Idempotent `*.sql` seed files, applied in filename order as the owner role by `db-setup`
and re-applied by the test helper after truncation. Use `INSERT ... ON CONFLICT DO NOTHING`.
