# ITAM Design

Authoritative spec: `docs/requirements.md`. Environment facts: `docs/ENVIRONMENT.md` (Node 21, no Docker daemon, no local Postgres, `embedded-postgres` works, Playwright chromium works, `pg_dump` not on PATH).

## 1. Overview and locked technology stack

ITAM is a three-tier web app: a React SPA, a stateless Express REST API (one process, horizontally scalable except in-memory rate limiting), and PostgreSQL as the single source of truth. All business rules live in a backend service layer that runs each mutation in one DB transaction. Database constraints, partial unique indexes and triggers back every critical invariant, so a service bug cannot corrupt data. The audit log and the asset history are written in the same transaction as the change they describe.

| Concern | Choice (locked on approval) |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui (Radix), lucide-react, TanStack Query v5, TanStack Table v8 (headless, server-side mode), React Router v6, react-hook-form + zod (`@hookform/resolvers`), Recharts, sonner (toasts), date-fns, signature_pad (drawn signature). Tests: Vitest + React Testing Library; Playwright smoke test. |
| Backend | Node 20+ (dev machine 21), Express 4, TypeScript (ESM, `tsx` for dev, `tsc` for build), zod, pino + pino-http, helmet, cors, express-rate-limit, multer (memory storage), file-type (magic bytes), exceljs, pdfkit, `@node-rs/argon2`, nodemailer, swagger-ui-express with an OpenAPI 3.1 document generated from the zod schemas via `@asteasolutions/zod-to-openapi`, optional `@sentry/node`. |
| Database | PostgreSQL 17 (pin `embedded-postgres@17.x`, the latest 17 tag from `npm view embedded-postgres versions`; Docker image `postgres:17-alpine`). Driver `pg`. No ORM. |
| Migrations | `node-pg-migrate` with plain SQL migration files. |
| Tests | Vitest + Supertest against real Postgres via `embedded-postgres`. |
| Storage | `StorageDriver` interface: local disk (default) and S3-compatible (`@aws-sdk/client-s3`). |

### Migration tool decision
Options: Knex, Prisma Migrate, node-pg-migrate. The schema depends on partial unique indexes, CHECK constraints, deferred constraint triggers, append-only triggers and role grants. Prisma cannot express most of these in its schema language and also brings a generated client we do not want. Knex's builder needs `raw()` for the same features. **node-pg-migrate with `.sql` files** is chosen: migrations are plain, reviewable SQL, ordered by timestamp prefix, support `-- Up Migration` / `-- Down Migration` sections, and run via CLI or programmatically (used by test global setup). Data access is `pg` with hand-written parameterized SQL in per-module repository files and a small typed helper (`db.query<T>(sql, params)`). There is no string interpolation of values; dynamic sort columns are mapped through a whitelist object.

### Cross-cutting conventions
- Primary keys are `uuid DEFAULT gen_random_uuid()` (built in since PG13). Exceptions: `audit_logs.id` and `asset_history.id` are `bigint GENERATED ALWAYS AS IDENTITY`.
- `timestamptz` for instants. `date` for business dates (purchase date, assignment date). The `pg` type parser returns `date` as a `YYYY-MM-DD` string (no timezone shifts). Money is `numeric(14,2)`, returned to JSON as a decimal string, formatted client-side with `Intl.NumberFormat('en-IN')` for INR (otherwise the currency's default locale).
- Application time zone setting `app_timezone` (default `Asia/Kolkata`) defines "this month" and "today" for dashboard/notifications (`(now() AT TIME ZONE tz)::date`).
- No case-sensitive uniqueness on emails/codes: unique indexes use `lower(col)`.
- Every mutable table has `created_at`, `updated_at` (maintained by a shared `set_updated_at()` trigger). Business rows have `is_active` or a status, never hard delete. FKs are `ON DELETE RESTRICT` throughout.
- Search is `ILIKE` with the user string escaped for `% _ \`, using `lower()` btree indexes for prefix lookups on codes. `pg_trgm` is not used (contrib availability in the embedded build is not guaranteed). Expected volume (tens of thousands of assets) is fine for sequential `ILIKE` on narrow columns.
- Optimistic concurrency: `assets`, `employees`, `vendors`, `purchases` carry `version int`. PATCH requires the client's `version`; a mismatch returns 409 `STALE_VERSION`.

## 2. Architecture and folder layout

```
C:/Project/Assets
  README.md  docker-compose.yml  .env.example  .gitignore (.pgdata, node_modules, storage, backups)
  docs/ (requirements.md design.md ENVIRONMENT.md DEPLOYMENT.md ADMIN_SETUP.md BACKUP_RESTORE section in DEPLOYMENT.md)
  backend/
    package.json  tsconfig.json  Dockerfile  .env.example  vitest.config.ts  migrate.config
    migrations/   (SQL, timestamp-prefixed, see §3.14)
    scripts/      dev-db.mjs  create-super-admin.ts  seed.ts  seed-demo.ts  db-setup.ts  backup.ts  restore.ts
    src/
      server.ts            (bootstrap, listen, graceful shutdown, scheduler start)
      app.ts               (createApp(deps): middleware chain, routes; used by Supertest)
      config/env.ts        (zod env schema; process exits on invalid)
      config/permissions.ts (PERMISSIONS constant + default role matrix: single source for seed, middleware types, OpenAPI)
      db/pool.ts  db/tx.ts (withTx, retry on 40001/40P01, max 3)  db/types.ts (pg parsers)
      http/errors.ts (AppError + codes)  http/errorHandler.ts  http/pagination.ts  http/validate.ts (zod middleware)
      middleware/ requestId.ts  session.ts  csrf.ts  requirePermission.ts  rateLimits.ts  originCheck.ts  uploads.ts
      audit/auditService.ts   history/historyService.ts
      storage/ StorageDriver.ts  LocalDiskDriver.ts  S3Driver.ts  index.ts  fileService.ts (validate+store+stream)
      modules/
        auth/ (login logout me change-password forgot reset)   users/  roles/
        departments/  locations/  categories/  employees/  assets/  vendors/  purchases/
        assignments/  returns/  reassignments/  stock/  maintenance/  documents/
        approvals/  settings/  notifications/  dashboard/  search/  auditLogs/
        (each: routes.ts, schemas.ts (zod + OpenAPI), service.ts, repo.ts)
      domain/ assetStateMachine.ts  assetId.ts  money.ts
      reports/ registry.ts  builder.ts (ExcelJS)  definitions/*.ts (16)  templates.ts (import templates)
      imports/ assetImport.ts  employeeImport.ts  parser.ts  batchStore.ts
      pdf/ handoverReceipt.ts  returnReceipt.ts
      jobs/ scheduler.ts  notificationJob.ts  cleanupJob.ts
      openapi/ registry.ts  document.ts
    tests/ globalSetup.ts  helpers/ (app, db, auth, factories)  *.test.ts
  frontend/
    package.json  vite.config.ts (dev proxy /api -> :4000)  tailwind.config.ts  Dockerfile  nginx.conf  .env.example
    src/ main.tsx  App.tsx  routes.tsx
      api/ client.ts (fetch wrapper: credentials, CSRF header, error mapping)  queries/*.ts (TanStack hooks per module)
      auth/ AuthProvider.tsx  usePermission.ts  RequirePermission.tsx
      components/ ui/ (shadcn)  layout/ (AppShell Sidebar Topbar GlobalSearch NotificationBell ThemeToggle)
                  data/ (DataTable FilterBar Pagination StatusBadge EmptyState TableSkeleton ConfirmDialog MoneyText DateText)
                  forms/ (EmployeePicker AssetMultiPicker SignaturePad FileDropzone)
      pages/ (see §12)  lib/ (format.ts, cn.ts)  styles/
    tests/ (Vitest)  e2e/ (Playwright)
```

Request pipeline (in order): `requestId` -> pino-http -> helmet -> cors (allowlist from `CORS_ORIGINS`, credentials true) -> global rate limit -> `express.json({limit:'1mb'})` -> cookie parser -> `originCheck` (unsafe methods) -> `session` (loads session + user + permission set, sliding idle) -> `csrf` (unsafe methods) -> route (`requirePermission`, `validate`) -> service -> `errorHandler`. `/api/health`, `/api/auth/login`, `/api/auth/forgot-password`, `/api/auth/reset-password` skip `session`/`csrf` (login still passes `originCheck`).

## 3. Database design

### 3.1 Conventions for enums
Enums are `text` columns with CHECK constraints (not Postgres ENUM types), so adding a value is a one-line migration. Allowed values are mirrored in `domain/` TypeScript unions generated from one constants file; a test asserts DB CHECK values equal the TS arrays.

### 3.2 Auth and RBAC
```sql
roles(id uuid pk, key text unique not null CHECK (key ~ '^[a-z_]+$'), name text not null, description text, is_system bool not null default false, created_at, updated_at)
permissions(key text pk, group_name text not null, description text not null)
role_permissions(role_id uuid fk roles, permission_key text fk permissions, pk(role_id, permission_key))
users(id uuid pk, email text not null, full_name text not null, password_hash text not null, role_id uuid not null fk roles,
      is_active bool not null default true, failed_login_count int not null default 0, locked_until timestamptz,
      last_login_at timestamptz, must_change_password bool not null default false, created_at, updated_at, version int not null default 1)
  UNIQUE INDEX users_email_uq ON users (lower(email))
sessions(token_hash text pk /* sha256 hex of cookie value */, user_id uuid not null fk users, csrf_token text not null,
         created_at timestamptz not null default now(), last_seen_at timestamptz not null, expires_at timestamptz not null,
         revoked_at timestamptz, ip inet, user_agent text)
  INDEX sessions_user_idx (user_id) WHERE revoked_at IS NULL
password_reset_tokens(id uuid pk, user_id fk users, token_hash text not null unique, expires_at timestamptz not null, used_at timestamptz, created_at, requested_ip inet)
```

### 3.3 Reference data
```sql
departments(id, name text not null, is_active bool default true, created_at, updated_at)  UNIQUE (lower(name))
asset_locations(id, name text not null, type text not null CHECK (type IN ('office','storage')),
                parent_location_id uuid fk asset_locations NULL, address text, is_active bool default true, created_at, updated_at,
                CHECK ((type='office' AND parent_location_id IS NULL) OR type='storage'))
  UNIQUE (lower(name))   -- storage rows: parent must be type 'office' (enforced by trigger asset_locations_parent_chk)
asset_categories(id, name text not null, code text not null CHECK (code ~ '^[A-Z]{2,5}$'), description text, is_active bool default true, created_at, updated_at)
  UNIQUE (lower(name)); UNIQUE (code)
asset_id_counters(category_id uuid pk fk asset_categories, last_value int not null default 0 CHECK (last_value >= 0))
application_settings(key text pk, value jsonb not null, updated_by uuid fk users, updated_at timestamptz)
stored_files(id uuid pk, storage_key text not null unique, driver text not null CHECK (driver IN ('local','s3')), original_name text not null,
             mime_type text not null CHECK (mime_type IN ('application/pdf','image/png','image/jpeg')), size_bytes int not null CHECK (size_bytes > 0),
             sha256 text not null, uploaded_by uuid fk users, created_at)
```
`code` is immutable once any asset exists in the category (trigger `asset_categories_code_immutable`) because it is baked into issued Asset IDs. A trigger inserts the `asset_id_counters` row when a category is created (and the seed handles existing rows).

### 3.4 Employees
```sql
employees(id uuid pk, employee_code text not null, full_name text not null, work_email text not null,
          department_id uuid not null fk, designation text, location_id uuid fk asset_locations (must be type office; validated in service),
          joining_date date, contact_number text, status text not null default 'active' CHECK (status IN ('active','inactive','resigned')),
          exit_date date, status_reason text, profile_photo_file_id uuid fk stored_files, remarks text,
          created_by uuid fk users, created_at, updated_at, version int not null default 1,
          CHECK (exit_date IS NULL OR status <> 'active'))
  UNIQUE (lower(employee_code)); UNIQUE (lower(work_email))
  INDEX (status), (department_id), (location_id), (lower(full_name) text_pattern_ops), (updated_at DESC)
```

### 3.5 Vendors, purchases
```sql
vendors(id, name text not null, contact_person, email, phone, address, gst_number text CHECK (gst_number IS NULL OR gst_number ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
        website text, remarks, is_active bool default true, created_at, updated_at, version int)   UNIQUE (lower(name))
purchases(id, vendor_id uuid not null fk, invoice_number text, po_number text, purchase_date date not null,
          currency char(3) not null CHECK (currency ~ '^[A-Z]{3}$'), tax_amount numeric(14,2) not null default 0 CHECK (tax_amount >= 0),
          total_amount numeric(14,2) not null CHECK (total_amount >= 0), remarks, created_by fk users, created_at, updated_at, version int)
  UNIQUE (vendor_id, lower(invoice_number)) WHERE invoice_number IS NOT NULL
  INDEX (vendor_id), (purchase_date)
purchase_items(id, purchase_id uuid not null fk, asset_id uuid not null UNIQUE fk assets, unit_price numeric(14,2) not null CHECK (unit_price >= 0), line_no int not null,
               UNIQUE (purchase_id, line_no))   INDEX (purchase_id)
```
`purchases.total_amount = SUM(unit_price) + tax_amount`, recomputed by the service whenever items or tax change (inside the same transaction). The currency of an asset is its purchase's currency.

### 3.6 Assets
```sql
assets(id uuid pk, asset_tag text not null UNIQUE,  -- 'LAP-0001'
       category_id uuid not null fk, name text not null, brand text, model text, serial_number text,
       specifications text, description text,
       condition text not null CHECK (condition IN ('new','good','fair','damaged')),
       status text not null default 'available' CHECK (status IN ('available','assigned','reserved','under_repair','lost','retired')),
       status_reason text, assigned_employee_id uuid fk employees,
       office_location_id uuid fk asset_locations, storage_location_id uuid fk asset_locations,
       warranty_start date, warranty_expiry date, remarks text,
       created_by uuid fk users, created_at, updated_at, version int not null default 1,
       CHECK ((status = 'assigned') = (assigned_employee_id IS NOT NULL)),
       CHECK (warranty_expiry IS NULL OR warranty_start IS NULL OR warranty_expiry >= warranty_start),
       CHECK (status NOT IN ('lost','retired') OR status_reason IS NOT NULL))
  UNIQUE INDEX assets_serial_uq ON assets (lower(serial_number)) WHERE serial_number IS NOT NULL
  INDEX (category_id, status), (status), (office_location_id), (storage_location_id), (assigned_employee_id) WHERE assigned_employee_id IS NOT NULL,
        (warranty_expiry) WHERE warranty_expiry IS NOT NULL, (lower(brand)), (lower(model)), (created_at DESC)
```
Serial numbers are trimmed; empty string is stored as NULL (service) and a `CHECK (serial_number <> '')` backs this. Serial uniqueness includes retired assets (a serial identifies one physical unit forever). `asset_tag`, `category_id` are immutable (trigger `assets_immutable_cols`). Hard DELETE on `assets`, `asset_assignments`, `asset_returns`, `asset_history` is blocked by a `BEFORE DELETE` trigger (`forbid_delete()`).

Status transition enforcement in DB: table `asset_status_transitions(from_status text, to_status text, pk(from_status,to_status))` seeded in the migration with the table in §5, and trigger `assets_status_guard BEFORE UPDATE OF status ON assets` raising `ERRCODE 'P0001', MESSAGE 'ILLEGAL_STATUS_TRANSITION'` when `NEW.status <> OLD.status` and the pair is absent. The service uses the same table (loaded from `domain/assetStateMachine.ts`; a test asserts parity with the DB table).

### 3.7 Assignments, returns, reservations, maintenance
```sql
asset_assignments(id uuid pk, batch_id uuid not null,            -- groups assets assigned together (one receipt)
  asset_id uuid not null fk, employee_id uuid not null fk,
  assignment_date date not null, assigned_at timestamptz not null default now(), assigned_by uuid not null fk users,
  condition_at_assignment text not null CHECK (condition_at_assignment IN ('new','good','fair','damaged')),
  accessories_included text, remarks text,
  acknowledgement_type text CHECK (acknowledgement_type IN ('typed','drawn')), acknowledgement_name text, acknowledgement_file_id uuid fk stored_files,
  reassigned_from_assignment_id uuid fk asset_assignments, reassignment_group_id uuid,
  returned_at timestamptz,
  exit_flag text CHECK (exit_flag IN ('return_pending','lost')), exit_flag_at timestamptz, exit_flag_by uuid fk users,
  created_at, updated_at,
  CHECK (returned_at IS NULL OR returned_at >= assigned_at),
  CHECK (exit_flag <> 'lost' OR returned_at IS NOT NULL),
  CHECK ((acknowledgement_type = 'typed' AND acknowledgement_name IS NOT NULL) OR (acknowledgement_type = 'drawn' AND acknowledgement_file_id IS NOT NULL) OR acknowledgement_type IS NULL))
  UNIQUE INDEX asg_one_active_per_asset ON asset_assignments (asset_id) WHERE returned_at IS NULL
  INDEX (employee_id) WHERE returned_at IS NULL, (employee_id, assigned_at DESC), (asset_id, assigned_at DESC), (batch_id), (reassignment_group_id)

asset_returns(id uuid pk, assignment_id uuid not null UNIQUE fk, asset_id fk, employee_id fk,
  returned_on date not null, returned_at timestamptz not null default now(), received_by uuid not null fk users,
  condition_at_return text not null CHECK (condition_at_return IN ('new','good','fair','damaged','lost')),
  resulting_status text not null CHECK (resulting_status IN ('available','under_repair','lost','retired','assigned')), -- 'assigned' = reassigned onward
  accessories_returned text, missing_accessories text, damage_details text, remarks text,
  reassignment_group_id uuid, created_at,
  CHECK (condition_at_return <> 'damaged' OR damage_details IS NOT NULL))
  INDEX (employee_id, returned_at DESC), (asset_id, returned_at DESC), (returned_on)

asset_reservations(id, asset_id fk, reserved_by uuid not null fk users, intended_employee_id uuid fk employees, intended_name text, notes text,
  reserved_at timestamptz default now(), released_at timestamptz, released_by uuid fk users, release_note text,
  CHECK (released_at IS NULL OR released_by IS NOT NULL))
  UNIQUE INDEX res_one_open_per_asset ON asset_reservations (asset_id) WHERE released_at IS NULL
asset_maintenance(id, asset_id fk, source text CHECK (source IN ('return','manual')), return_id uuid fk asset_returns, issue text not null,
  opened_at timestamptz default now(), opened_by fk users, repair_vendor_id uuid fk vendors, cost numeric(14,2) CHECK (cost >= 0), currency char(3),
  closed_at timestamptz, closed_by fk users, outcome text CHECK (outcome IN ('repaired','beyond_repair','lost')), resolution_notes text,
  CHECK ((closed_at IS NULL) = (outcome IS NULL)))
  UNIQUE INDEX maint_one_open_per_asset ON asset_maintenance (asset_id) WHERE closed_at IS NULL
asset_documents(id, asset_id uuid fk NULL, purchase_id uuid fk NULL, doc_type text not null CHECK (doc_type IN ('invoice','warranty','other')),
  file_id uuid not null fk stored_files, title text, uploaded_by fk users, uploaded_at timestamptz default now(), archived_at timestamptz, archived_by fk users,
  CHECK (asset_id IS NOT NULL OR purchase_id IS NOT NULL))   INDEX (asset_id), (purchase_id)
```
A deferred constraint trigger (`asset_assignment_consistency`, `DEFERRABLE INITIALLY DEFERRED`, on `asset_assignments` and `assets`) verifies at commit that `assets.assigned_employee_id` equals the employee of the single open assignment (or NULL when none). This catches any service bug that updates one table but not the other. Reservation vs. status is validated the same way (`status='reserved'` iff one open reservation exists).

Employee assets-at-exit: "pending return" = open assignment with `exit_flag='return_pending'` (or open assignment of a non-active employee without flag, which the service forbids but the report also tolerates). "Lost by employee" = closed assignment with `exit_flag='lost'`.

### 3.8 History, audit, approvals, notifications, imports
```sql
asset_history(id bigint identity pk, asset_id uuid not null fk, event_type text not null CHECK (event_type IN
  ('created','updated','purchased','assigned','returned','reassigned','status_changed','condition_changed','location_moved','reserved','released',
   'repair_opened','repair_closed','document_added','document_archived','imported')),
  occurred_at timestamptz not null default now(), actor_id uuid fk users, employee_id uuid fk employees,
  from_status text, to_status text, from_location_id uuid, to_location_id uuid, ref_type text, ref_id uuid, summary text not null, details jsonb)
  INDEX (asset_id, occurred_at DESC, id DESC)     -- append-only (triggers as audit_logs)
audit_logs(id bigint identity pk, occurred_at timestamptz not null default now(), user_id uuid fk users NULL, user_email text, action text not null,
  record_type text not null, record_id text, previous_value jsonb, new_value jsonb, remarks text, ip inet, user_agent text, request_id text)
  INDEX (occurred_at DESC), (user_id, occurred_at DESC), (record_type, record_id), (action)
approval_requests(id, action text CHECK (action IN ('retire','mark_lost','bulk_update')), payload jsonb not null, status text not null default 'pending'
  CHECK (status IN ('pending','approved','rejected','failed')), requested_by fk users, requested_at, decided_by fk users, decided_at, decision_note, result jsonb,
  CHECK (decided_by IS NULL OR decided_by <> requested_by))
notifications(id, type text not null CHECK (type IN ('warranty_expiring','warranty_expired','pending_return','resigned_with_assets','under_repair','low_stock','missing_info')),
  severity text CHECK (severity IN ('info','warning','critical')), dedupe_key text not null UNIQUE, title text not null, message text not null,
  ref_type text, ref_id text, created_at, updated_at, resolved_at timestamptz)   INDEX (type) WHERE resolved_at IS NULL
notification_states(notification_id fk, user_id fk, read_at timestamptz, dismissed_at timestamptz, pk(notification_id, user_id))
import_batches(id uuid pk, kind text CHECK (kind IN ('assets','employees')), uploaded_by fk users, original_name text, status text CHECK (status IN ('previewed','committed','expired','discarded')),
  rows jsonb not null, errors jsonb not null, summary jsonb not null, committed_at, expires_at timestamptz not null, created_at)
```

### 3.9 Audit and history immutability mechanism
Two layers, both mandatory:
1. **Triggers** on `audit_logs` and `asset_history`: `BEFORE UPDATE OR DELETE ... FOR EACH ROW EXECUTE FUNCTION forbid_mutation()` and `BEFORE TRUNCATE ... FOR EACH STATEMENT` raising `ERRCODE '42501' MESSAGE 'audit_logs is append-only'`. Triggers fire for the owner and superusers too (unless `session_replication_role=replica`, which only a superuser can set; production never runs the app as superuser).
2. **Privileges**: two DB roles. `itam_owner` runs migrations (`DATABASE_MIGRATION_URL`). `itam_app` (used by the API, `DATABASE_URL`) gets `SELECT, INSERT, UPDATE, DELETE` on business tables but only `SELECT, INSERT` on `audit_logs` and `asset_history` (plus `USAGE` on their sequences); no DDL, no TRUNCATE. `scripts/db-setup.ts` does: create roles if missing (passwords from env) -> `node-pg-migrate up` as owner -> `scripts/grants.sql` (idempotent GRANT/REVOKE) -> seed. The test global setup runs the same sequence, so tests exercise the real privileges.
The API exposes only `GET /audit-logs`, `GET /audit-logs/:id`, `GET /audit-logs/export`. No route can write them directly; only `auditService.record(client, entry)`, which requires the transaction client (so it cannot be called outside a transaction).

### 3.10 Per-category ID counter
`domain/assetId.ts: allocateAssetTags(client, categoryId, n)` runs inside the asset-creating transaction:
```sql
UPDATE asset_id_counters SET last_value = last_value + $2 WHERE category_id = $1 RETURNING last_value, (SELECT code FROM asset_categories WHERE id = $1) AS code;
```
The UPDATE takes a row lock held until commit, so concurrent creators in the same category serialize and receive disjoint ranges; different categories do not contend. Tags are `code + '-' + lpad(n::text, 4, '0')` for `n` from `last-$2+1` to `last`; beyond 9999 the number simply gets longer (`LAP-10000`). A rolled-back transaction rolls the counter back too, which is safe because those numbers were never persisted or shown. Issued tags are never reused because assets are never deleted and `asset_tag` is UNIQUE; the counter only moves forward. An inactive category keeps its counter. A trigger blocks `UPDATE asset_id_counters SET last_value = <lower>` (`last_value` may only increase). Test: 20 parallel creates yield 20 distinct sequential tags; retire then create yields a new number.

### 3.11 Zone derivation (Office Stock location kinds)
The five stock "kinds" are derived, not stored, from `assets.status`, via SQL view `v_asset_stock_zone(asset_id, zone)`: `available -> office_available_stock`, `assigned -> assigned_to_employee`, `under_repair -> under_repair`, `reserved -> reserved_stock`, `retired`/`lost -> retired_disposed` (the UI separates `lost` as its own count within this zone). Physical placement is `office_location_id` / `storage_location_id`. This avoids two sources of truth that could disagree.

### 3.12 Indexes summary
Beyond the above: `employees(lower(full_name) text_pattern_ops)`, `vendors(lower(name))`, `purchases(purchase_date)`, `asset_assignments(assigned_at)`, `asset_returns(returned_on)`, `audit_logs(occurred_at)`, `notifications(type) WHERE resolved_at IS NULL`. Sorting columns exposed by the API each have an index or are on small tables.

### 3.13 Settings keys (application_settings, JSON values, validated by a zod map in `settings/schemas.ts`)
`default_currency` ("INR"), `supported_currencies` (["INR","USD","EUR","GBP","AED","SGD"]), `app_timezone`, `warranty_expiry_days` (30, 1..365), `low_stock_threshold_default` (3), `low_stock_thresholds` (map category_id -> int), `approval_workflow_enabled` (false), `session_idle_minutes` (30), `session_absolute_hours` (12), `notification_refresh_minutes` (15), `company_name` (for receipts), `receipt_footer`. Default currency must be in the supported list; removing a currency used by any purchase is rejected (409).

### 3.14 Migration files (`backend/migrations/`)
`0001_extensions_functions.sql` (set_updated_at, forbid_mutation, forbid_delete) · `0002_auth_rbac.sql` · `0003_reference_data.sql` (departments, locations, categories, counters, settings, stored_files) · `0004_employees.sql` · `0005_vendors_purchases.sql` (purchase_items FK to assets is added in 0006) · `0006_assets.sql` (+ transitions table, triggers) · `0007_assignments_returns.sql` · `0008_stock_maintenance_documents.sql` · `0009_history_audit.sql` (+ immutability triggers) · `0010_notifications_approvals_imports.sql` · `0011_views.sql` (stock zone, dashboard helpers). Each has a `Down` section for dev rollback. Migrations never contain seed data; seeding is `scripts/seed.ts`.

### 3.15 Idempotent seed (`scripts/seed.ts`, run by `db-setup` and on container start, safe to repeat)
All inserts use `ON CONFLICT DO NOTHING` (or `DO UPDATE` for permission descriptions). Content: all permissions from `config/permissions.ts`; the four system roles (`super_admin`, `it_admin`, `it_manager`, `viewer`); `role_permissions` for a role are inserted **only when the role row was newly created by this run**, so admin edits survive re-seeding; `super_admin` always receives every permission key (including new ones). Six categories with counters; departments (IT, HR, Finance, Sales, Marketing, Operations, Engineering, Admin); locations (Head Office, Storage Room A, Storage Room B, IT Cabinet); default settings. Demo data lives only in `scripts/seed-demo.ts` (`npm run seed:demo`), refuses to run when `NODE_ENV=production` unless `--force`.

## 4. Business rules and the asset state machine

### 4.1 Statuses
`available, assigned, reserved, under_repair, lost, retired`. "Purchased" is the creation event (history event `purchased`/`created`); creation always yields `available`.

### 4.2 Allowed transitions (this table is seeded into `asset_status_transitions`; anything else is rejected with 409 `ILLEGAL_STATUS_TRANSITION`)

| From \ To | available | assigned | reserved | under_repair | lost | retired |
|---|---|---|---|---|---|---|
| (created) | initial | no | no | no | no | no |
| available | - | **assign** | **reserve** | send to repair | mark lost (reason) | retire (reason) |
| assigned | **return** (cond. new/good/fair) | reassign (status unchanged, no transition) | no | **return** (cond. damaged, or chosen) | **return** with condition lost (reason) | **return** with outcome retired (reason) |
| reserved | **release** | no (release first) | - | no | no | no |
| under_repair | repair closed `repaired` | no | no | - | repair closed `lost` (reason) | repair closed `beyond_repair` (reason) or retire (reason) |
| lost | found/restore (reason, requires condition) | no | no | no | - | retire (reason) |
| retired | no (terminal) | no | no | no | no | - |

Rows in the DB table: (available,assigned) (available,reserved) (available,under_repair) (available,lost) (available,retired) (assigned,available) (assigned,under_repair) (assigned,lost) (assigned,retired) (reserved,available) (under_repair,available) (under_repair,lost) (under_repair,retired) (lost,available) (lost,retired). `assigned -> lost/retired` exist in the table only because they are reachable through the **return flow**; the direct status endpoint (`POST /assets/:id/status`) rejects any request whose current status is `assigned` with 422 `RETURN_REQUIRED_FIRST`. So "cannot retire/lose an assigned asset without return first" holds at both service and (as a transaction-scoped guard) DB level: the guard trigger additionally requires, for `assigned -> lost|retired|available|under_repair`, that the same transaction has closed the open assignment (checked by the deferred consistency trigger at commit: status != assigned implies no open assignment and `assigned_employee_id IS NULL`, enforced by the CHECK).

Return outcomes by condition (service, `returns/service.ts`):
| condition_at_return | default status | allowed `resultingStatus` choices | extra requirements |
|---|---|---|---|
| new, good, fair | available | available, under_repair, retired | retired needs reason in remarks |
| damaged | under_repair (opens `asset_maintenance` source=return) | under_repair, retired | `damageDetails` required |
| lost | lost | lost | remarks required (reason); sets assignment `exit_flag='lost'` |
`assets.condition` is set to the return condition except for `lost` (unchanged). Reserved assets cannot be returned (they have no assignment).

Other lifecycle rules: only `available` assets can be assigned or reserved; `reserved` assets cannot be assigned, moved to repair, or lost until released; location moves are allowed for `available`, `reserved`, `under_repair`, `lost`(no), i.e. not for `assigned`, `lost`, `retired` (409 `MOVE_NOT_ALLOWED`); retiring requires `reason` (min 3 chars); `retired` is terminal; a lost asset can be "found" back to `available` only by `assets.status_change` with reason and condition.

### 4.3 Transactions and locking
All mutations use `withTx(fn)` (READ COMMITTED; retry up to 3 times on `40001` serialization and `40P01` deadlock; other errors rethrow).

**Global lock order** (prevents deadlocks): (1) employee rows, `FOR SHARE` when only needed to be active, `FOR UPDATE` when changing the employee; (2) asset rows by ascending `id` (`SELECT ... WHERE id = ANY($1) ORDER BY id FOR UPDATE`); (3) counters; (4) other rows.

**Assign** (`POST /assignments`): lock employee `FOR SHARE` -> check `status='active'` (else 422 `EMPLOYEE_NOT_ACTIVE`) -> lock requested assets in id order -> every asset must be `available` (else 409 `ASSET_NOT_AVAILABLE` with `details.assets=[{assetId,tag,status}]`; reserved assets say `reserved`) -> insert assignments (one `batch_id`) -> `UPDATE assets SET status='assigned', assigned_employee_id` -> history rows -> audit rows -> commit. Whole request is all-or-nothing. Backstop: a unique violation `asg_one_active_per_asset` (23505) is mapped to 409 `ASSET_ALREADY_ASSIGNED`. Concurrency test: two simultaneous requests for one asset produce exactly one 201 and one 409; the loser blocks on the row lock, then sees `assigned`.

**Return** (`POST /returns`): lock assets in id order -> find each open assignment (`FOR UPDATE`) -> validate condition/outcome rules -> set `returned_at`, insert `asset_returns`, update asset (status, condition, `assigned_employee_id=NULL`), maybe insert `asset_maintenance` -> history/audit. Already returned asset: 409 `ASSET_NOT_ASSIGNED`. Optionally `employeeId` in the body must match the assignment's employee (else 422 `EMPLOYEE_MISMATCH`).

**Reassign** (`POST /reassignments`): lock new employee `FOR SHARE` (active) -> lock asset `FOR UPDATE` -> open assignment must exist and its employee must differ from the new one (422 `SAME_EMPLOYEE`) -> condition must be new/good/fair (422 `REASSIGN_REQUIRES_USABLE_CONDITION`; damaged/lost go through the return flow) -> close old assignment, insert `asset_returns` (`resulting_status='assigned'`, same `reassignment_group_id`), insert new assignment with `reassigned_from_assignment_id` = old id and the same `reassignment_group_id`, set `assigned_employee_id` to the new employee, update condition, history events `returned` + `reassigned`, audit. The asset status stays `assigned`, so the deferred consistency trigger passes and no transition is evaluated.

**Employee deactivation / resignation** (`PATCH /employees/:id/status`): lock employee `FOR UPDATE` -> list open assignments -> for target status `inactive|resigned` each open assignment must be listed in `dispositions` as `return_pending` (sets `exit_flag='return_pending'`, `exit_flag_at/by`), else 422 `EMPLOYEE_HAS_ACTIVE_ASSIGNMENTS` listing them. Actual returns use the return endpoint beforehand (single request can return many assets). Reactivating (`active`) clears `return_pending` flags of open assignments. `DELETE /employees/:id` does not exist; `POST /employees/:id/deactivate` is just the status endpoint. The employee page and the pending-return report surface the flagged assets; notifications `pending_return` / `resigned_with_assets` are generated.

**Reserve / release / move / repair**: reserve: lock asset, require `available`, insert reservation, status -> `reserved`. Release: lock asset, require open reservation, set `released_*`, status -> `available`. Move: lock asset, validate target locations (active, storage's parent equals office when both given), update, history `location_moved` with from/to. Repair open (manual): `available -> under_repair` creates open maintenance. Repair close: requires outcome; `repaired` requires `condition` (new/good/fair) -> available; `beyond_repair` requires reason -> retired; `lost` -> lost.

**Approval workflow** (setting `approval_workflow_enabled`, default false). When true, `POST /assets/:id/status` with target `retired|lost`, and `POST /assets/bulk-update` containing a status change to `retired|lost`, do not execute; they insert an `approval_requests` row (`202 Accepted`, body `{approvalRequestId}`). A user with `approvals.decide` who is not the requester approves (the service re-validates everything against current state and executes in one transaction; if it no longer validates the request becomes `failed` with `result.error`) or rejects. DB CHECK enforces requester != decider.

## 5. Auth, session and CSRF

**Decision: server-side sessions in PostgreSQL with an opaque httpOnly cookie, plus synchronizer CSRF token and Origin check.** Alternatives: short-lived JWT + refresh token. Rejected because the app is a first-party SPA behind one origin; sessions give immediate revocation (user deactivation, password reset, role change take effect on the next request), enforce idle timeout trivially, keep tokens out of JavaScript, and avoid refresh-rotation complexity. The cost is one indexed DB lookup per request, acceptable here.

- Login: `POST /auth/login {email, password}`. Argon2id (`@node-rs/argon2`, m=19456 KiB, t=2, p=1). Lookup is by `lower(email)`. On unknown user, verify against a dummy hash to equalize timing. Same message `INVALID_CREDENTIALS` (401) for unknown user, wrong password or inactive user. 5 consecutive failures set `locked_until = now()+15min` (423 `ACCOUNT_LOCKED`; counter resets on success). On success: new random 32-byte session token (base64url) set as cookie `itam_sid` (`HttpOnly; Secure` (when `NODE_ENV=production` or `COOKIE_SECURE=true`); `SameSite=Lax; Path=/`; no `Max-Age`, so a session cookie), `sessions` row stores `sha256(token)`; fresh `csrf_token` (random 32 bytes). Session rotation: any existing session id sent with login is revoked.
- Expiry: absolute `session_absolute_hours` (12) and idle `session_idle_minutes` (30), both from settings (cached 60s). `last_seen_at` is updated at most once per minute. Expired/revoked -> 401 `SESSION_EXPIRED`; the cookie is cleared.
- Logout revokes the session. Password change and reset revoke all of the user's other sessions. User deactivation or role change revokes all of the user's sessions.
- CSRF: `GET /auth/me` and the login response return `csrfToken`. SPA sends `X-CSRF-Token` on POST/PUT/PATCH/DELETE; middleware compares with constant-time equality to `sessions.csrf_token` (403 `CSRF_INVALID`). Additionally `originCheck` rejects unsafe requests whose `Origin` (or `Referer` fallback) host is not in `CORS_ORIGINS` plus the request's own host (403 `ORIGIN_NOT_ALLOWED`). Login is protected by the Origin check only (no session yet). `SameSite=Lax` is a third layer. File downloads are GET (safe, cookie-auth, no CSRF needed) and are only exposed through permission-checked routes.
- Password reset: `POST /auth/forgot-password {email}` always returns 202 with the same body. If the user exists and is active: generate 32-byte token, store `sha256`, expiry 60 min, invalidate earlier unused tokens, email the link `${APP_BASE_URL}/reset-password?token=...` via nodemailer using `SMTP_*` env; if `SMTP_HOST` is unset (dev), log the link at `info` level with message `PASSWORD_RESET_LINK (dev fallback)` (never in production logs: when `NODE_ENV=production` and SMTP is unset, startup fails validation). `POST /auth/reset-password {token, newPassword}` validates unused and unexpired, sets the hash, marks used, revokes sessions, clears lockout. Admin-triggered reset (`POST /users/:id/reset-password`) either emails a reset link (default) or sets a temporary password flagged `must_change_password` (returned once in the response).
- Password policy (zod): 10..128 chars, at least one letter and one digit; not equal to email.
- Rate limits (`express-rate-limit`, in-memory store; documented limitation: use one API replica or move to a Redis store when scaling): global 300 req/min/IP; `/auth/login` 10 per 15 min per IP and per `ip+email`; `/auth/forgot-password` 5/hour per IP; `/auth/reset-password` 10/hour per IP. 429 returns the standard error with `Retry-After`. `trust proxy` is set from `TRUST_PROXY` env.
- First Super Admin: `npm run create-super-admin` reads `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` from env, or prompts interactively (readline, password hidden) when absent; refuses if the email exists unless `--reset-password`. Documented in `docs/ADMIN_SETUP.md`.

## 6. RBAC

Permission keys (`config/permissions.ts`; the enum is the only source for seed, middleware typing and UI):
`dashboard.view`; `employees.view`, `employees.create`, `employees.update`, `employees.status`, `employees.import`; `departments.manage`; `categories.view`, `categories.manage`; `locations.view`, `locations.manage`; `assets.view`, `assets.create`, `assets.update`, `assets.status`, `assets.bulk_update`, `assets.import`; `documents.view`, `documents.upload`, `documents.archive`; `vendors.view`, `vendors.manage`; `purchases.view`, `purchases.manage`; `assignments.view`, `assignments.create`; `returns.view`, `returns.create`; `reassignments.create`; `stock.view`, `stock.manage`; `reports.view` (non-financial reports), `reports.financial` (purchase/vendor/price reports), `reports.export` (download any permitted report); `audit.view`, `audit.export`; `users.view`, `users.manage`; `roles.view`, `roles.manage`; `settings.view`, `settings.manage`; `notifications.view`, `notifications.manage` (refresh/thresholds); `approvals.view`, `approvals.decide`.

Matrix (`Y` granted, `-` denied). Super Admin has all keys.

| Permission | Super Admin | IT Admin | IT Manager | Viewer |
|---|---|---|---|---|
| dashboard.view | Y | Y | Y | Y |
| employees.view | Y | Y | Y | Y (name, dept, location only; no contact number/remarks, masked server-side) |
| employees.create/update/status/import | Y | Y | - | - |
| departments.manage | Y | Y | - | - |
| categories.view | Y | Y | Y | Y |
| categories.manage | Y | Y | - | - |
| locations.view | Y | Y | Y | Y |
| locations.manage | Y | Y | - | - |
| assets.view | Y | Y | Y | Y (summary columns; no remarks/price) |
| assets.create/update/status/bulk_update/import | Y | Y | - | - |
| documents.view | Y | Y | Y | - |
| documents.upload/archive | Y | Y | - | - |
| vendors.view | Y | Y | Y | - |
| vendors.manage | Y | Y | - | - |
| purchases.view | Y | Y | Y | - |
| purchases.manage | Y | Y | - | - |
| assignments.view / returns.view | Y | Y | Y | - |
| assignments.create / returns.create / reassignments.create | Y | Y | - | - |
| stock.view | Y | Y | Y | Y |
| stock.manage | Y | Y | - | - |
| reports.view | Y | Y | Y | Y (only reports flagged `viewerSafe`) |
| reports.financial | Y | Y | Y | - |
| reports.export | Y | Y | Y | Y |
| audit.view / audit.export | Y | - | Y (view only; no export) | - |
| users.* / roles.manage / settings.manage | Y | - | - | - |
| roles.view / settings.view | Y | - | - | - |
| notifications.view | Y | Y | Y | Y |
| notifications.manage | Y | - | - | - |
| approvals.view | Y | Y (own requests) | Y | - |
| approvals.decide | Y | - | Y (only effective when the workflow is enabled) | - |

Note: `audit.export` is granted to Super Admin only (IT Manager has `audit.view`). Because Viewer has no `assignments.view`, viewer-safe reports exclude individual assignment/employee data and are limited to: Category-wise Asset, Department-wise Asset, Available Stock (counts only, no price columns). Field-level masking is implemented in the serializers (`serializeEmployee(emp, perms)`, `serializeAsset(asset, perms)`).

Enforcement: `requirePermission('assets.create')` is on every route (a unit test iterates the Express router stack and fails if any route outside the public allowlist lacks a permission guard, via a `route.meta.permission` registry shared with OpenAPI). 401 when no session, 403 `FORBIDDEN` with `details.required` when lacking. Frontend: `GET /auth/me` returns `permissions: string[]`; `usePermission('assets.create')`, `<Can permission=...>` hides buttons; sidebar items are hidden when the user lacks the page's `view` permission; routes are wrapped in `RequirePermission` (renders a 403 page). The UI is advisory, the API authoritative. Role permission editing: `PUT /roles/:id/permissions` (`roles.manage`) for non-`super_admin` roles; every change is audited; role changes revoke sessions of users in that role. Super Admin guard: cannot deactivate or demote the last active Super Admin (409 `LAST_SUPER_ADMIN`); users cannot deactivate themselves.

## 7. API contract

Base `/api`, JSON, UTF-8. `/api/docs` serves Swagger UI and `/api/openapi.json` the generated spec (docs endpoint open in dev, requires `settings.view` session in production unless `API_DOCS_PUBLIC=true`).

### 7.1 Conventions
- Success: single object `{ "data": {...} }`; list `{ "data": [...], "meta": { "page", "pageSize", "total", "sort" } }`; creation returns 201 with the created object; actions with no body return 204.
- Pagination: `page` (>=1, default 1), `pageSize` (1..100, default 25), `sort=field:asc|desc` (whitelisted per resource, default stable with `id` tie-breaker), `q` free search.
- **Error format (all errors)**: `{ "error": { "code": "ASSET_NOT_AVAILABLE", "message": "Human readable", "details": { ... }, "requestId": "uuid" } }`. Validation: 422 `VALIDATION_ERROR` with `details.fields = [{ path: "items.0.assetId", message: "..." }]`. Responses carry `X-Request-Id`.
- Status mapping: 400 malformed JSON `BAD_REQUEST`; 401 `UNAUTHENTICATED|SESSION_EXPIRED|INVALID_CREDENTIALS`; 403 `FORBIDDEN|CSRF_INVALID|ORIGIN_NOT_ALLOWED`; 404 `NOT_FOUND`; 409 conflicts (`ASSET_NOT_AVAILABLE`, `ASSET_ALREADY_ASSIGNED`, `ASSET_NOT_ASSIGNED`, `DUPLICATE_SERIAL`, `DUPLICATE_VALUE` (with `details.field`), `STALE_VERSION`, `ILLEGAL_STATUS_TRANSITION`, `LAST_SUPER_ADMIN`, `IN_USE`); 413 `FILE_TOO_LARGE`; 415 `UNSUPPORTED_FILE_TYPE`; 422 business-rule failures (`EMPLOYEE_NOT_ACTIVE`, `EMPLOYEE_HAS_ACTIVE_ASSIGNMENTS`, `RETURN_REQUIRED_FIRST`, `REASSIGN_REQUIRES_USABLE_CONDITION`, `SAME_EMPLOYEE`, `REASON_REQUIRED`, `REPORT_TOO_LARGE`, `IMPORT_EXPIRED`); 423 `ACCOUNT_LOCKED`; 429 `RATE_LIMITED`; 500 `INTERNAL` (message "Unexpected error", no stack when `NODE_ENV=production`; stack only in logs).
- DB error mapping in `errorHandler`: `23505` -> 409 (constraint name map: `assets_serial_uq` -> `DUPLICATE_SERIAL`, `asg_one_active_per_asset` -> `ASSET_ALREADY_ASSIGNED`, `*_uq` otherwise `DUPLICATE_VALUE` with field), `23503` -> 409 `IN_USE`, `23514` -> 422 `CONSTRAINT_VIOLATION`, trigger `ILLEGAL_STATUS_TRANSITION` -> 409, `40001/40P01` after retries -> 503 `RETRY_LATER`. Unknown errors: logged `error` with request id, reported to Sentry if `SENTRY_DSN` set.
- Logging: 4xx at `warn` (no body), 5xx at `error`; pino redacts `req.headers.cookie`, `authorization`, `password*`, `token*`, `x-csrf-token`.

### 7.2 Routes (permission key in brackets; all require session unless marked public)

Auth/session: `GET /health` (public: `{status, db}`; 503 if DB unreachable) · `POST /auth/login` (public) req `{email, password}` res `{data:{user:{id,email,fullName,role,mustChangePassword}, permissions[], csrfToken}}` · `POST /auth/logout` · `GET /auth/me` · `POST /auth/change-password {currentPassword,newPassword}` · `POST /auth/forgot-password` (public) · `POST /auth/reset-password` (public).

Users/roles: `GET/POST /users` [users.view/manage], `GET/PATCH /users/:id` (fullName, roleId, isActive), `POST /users/:id/reset-password` [users.manage], `GET /roles` [roles.view] (with permission keys), `GET /permissions` [roles.view], `PUT /roles/:id/permissions {permissionKeys[]}` [roles.manage].

Reference: `GET/POST /departments`, `PATCH /departments/:id` [departments.manage; GET needs employees.view or assets.view] · `GET/POST /locations`, `PATCH /locations/:id` [locations.view/manage] · `GET/POST /categories`, `PATCH /categories/:id` {name, description, isActive; code only on create} [categories.view/manage].

Employees: `GET /employees?q&departmentId&locationId&status&page&pageSize&sort` [employees.view] · `POST /employees` [employees.create] · `GET /employees/:id` (includes `assignedAssets[]`, `exitStatus`) · `PATCH /employees/:id` [employees.update] · `PATCH /employees/:id/status {status, reason?, exitDate?, dispositions?:[{assignmentId, action:'return_pending'}]}` [employees.status] · `GET /employees/:id/assignments?active=true|false` [assignments.view] (full history) · `POST /employees/:id/photo` multipart `file` [employees.update] · `GET /employees/:id/photo` [employees.view] · `POST /employees/import/preview` (multipart `file`) / `POST /employees/import/commit {batchId, mode}` [employees.import] · `GET /employees/import/template` [employees.import].

Assets: `GET /assets?q&categoryId&vendorId&status&condition&locationId&purchaseFrom&purchaseTo&warrantyBefore&page&pageSize&sort` [assets.view] · `POST /assets` [assets.create] body `{categoryId, name, brand?, model?, serialNumber?, specifications?, description?, condition, officeLocationId?, storageLocationId?, warrantyStart?, warrantyExpiry?, remarks?, purchase?: {purchaseId?} | {vendorId, invoiceNumber?, poNumber?, purchaseDate, currency?, unitPrice}, quantity?: 1..100}` (quantity > 1 creates N assets, serial must then be empty; response `data: Asset[]`) · `GET /assets/:id` (includes purchase, vendor, documents list, current assignment, open reservation, open maintenance) · `PATCH /assets/:id {version, ...editable fields}` (no status/tag/category) [assets.update] · `GET /assets/:id/history?page` (timeline from `asset_history`) [assets.view; viewer sees redacted summary] · `POST /assets/:id/status {to, reason?, condition?}` [assets.status] · `POST /assets/bulk-update {ids[1..200], changes:{status?, officeLocationId?, storageLocationId?, condition?}, reason?}` [assets.bulk_update], all-or-nothing, 422 `BULK_VALIDATION_FAILED` with `details.failures:[{assetId, code, message}]`, `status` limited to under_repair/lost/retired/available(from lost) and never `assigned`/`reserved` · `GET /assets/available?q&categoryId` (assignable: status available, no open reservation; max 50 results, search by tag/serial/name) [assignments.create] · import: `POST /assets/import/preview`, `POST /assets/import/commit`, `GET /assets/import/template` [assets.import].

Documents: `POST /assets/:id/documents` multipart `file` + fields `docType` (invoice|warranty|other), `title?` [documents.upload] · `POST /purchases/:id/documents` same · `GET /documents/:id/download?inline=1` [documents.view] (streams; see §8) · `POST /documents/:id/archive {reason}` [documents.archive].

Vendors: `GET/POST /vendors`, `GET/PATCH /vendors/:id` [vendors.view/manage] · `GET /vendors/:id/assets` [vendors.view] · `GET /vendors/:id/purchases`.

Purchases: `GET /purchases?vendorId&from&to&q` [purchases.view] · `POST /purchases` [purchases.manage] body `{vendorId, invoiceNumber?, poNumber?, purchaseDate, currency?, taxAmount?, remarks?, items:[{categoryId, name, brand?, model?, quantity (1..100), unitPrice, specifications?, serialNumbers?:string[] (length == quantity if given), condition?, officeLocationId?, storageLocationId?, warrantyStart?, warrantyExpiry?}]}` -> creates purchase + one asset per unit + purchase_items in one transaction; res `{purchase, assets:[{id, assetTag}]}` · `GET /purchases/:id` · `PATCH /purchases/:id {version, invoiceNumber?, poNumber?, purchaseDate?, taxAmount?, remarks?}` (items/prices editable via `PATCH /purchases/:id/items/:itemId {unitPrice}`; recomputes total).

Assignments: `GET /assignments?employeeId&assetId&active&from&to&q` [assignments.view] · `POST /assignments` [assignments.create] body `{employeeId, assignmentDate (<= today + 0), remarks?, acknowledgement?: {type:'typed', name} | {type:'drawn', pngBase64}, items:[{assetId, conditionAtAssignment?, accessoriesIncluded?}] (1..50, unique assetIds)}` res 201 `{batchId, assignments[]}`; `assignedBy` is always the session user (not accepted from client) · `GET /assignments/batches/:batchId/receipt.pdf` [assignments.view] (`Content-Disposition: attachment` unless `?inline=1`).

Returns: `GET /returns?employeeId&assetId&from&to` [returns.view] · `POST /returns` [returns.create] body `{returnedOn, receivedBy?: userId (default session user), remarks?, items:[{assetId, conditionAtReturn, resultingStatus?, accessoriesReturned?, missingAccessories?, damageDetails?, remarks?}] (1..50)}` res 201 `{returns[]}` · `GET /returns/:id/receipt.pdf` [returns.view].

Reassignments: `GET /reassignments?from&to&assetId` [assignments.view] · `POST /reassignments` [reassignments.create] body `{assetId, newEmployeeId, date, conditionAtReturn, accessoriesReturned?, missingAccessories?, returnRemarks?, newAssignment:{conditionAtAssignment?, accessoriesIncluded?, remarks?, acknowledgement?}}` res 201 `{return, assignment, reassignmentGroupId}`.

Stock: `GET /stock/summary` [stock.view] (counts by zone, by category x zone, by location x category) · `GET /stock/assets?zone&categoryId&locationId&page` · `POST /stock/reservations {assetId, intendedEmployeeId?, intendedName?, notes?}` [stock.manage] · `POST /stock/reservations/:id/release {note?}` · `GET /stock/reservations?open=true` · `POST /stock/moves {assetIds[1..100], officeLocationId, storageLocationId?, note?}` · maintenance: `GET /maintenance?open` [stock.view], `POST /assets/:id/repair {issue, repairVendorId?}` [assets.status], `POST /maintenance/:id/close {outcome, condition?, reason?, cost?, notes?}` [assets.status].

Approvals: `GET /approvals?status` [approvals.view] · `POST /approvals/:id/approve|reject {note?}` [approvals.decide].

Dashboard/search/notifications: `GET /dashboard` [dashboard.view] (§10) · `GET /search?q` (min 2 chars; sections assets/employees/vendors, 5 each, filtered to the sections the user may view) · `GET /notifications?includeDismissed=false` [notifications.view] · `POST /notifications/:id/read`, `/dismiss`, `POST /notifications/read-all` · `POST /notifications/refresh` [notifications.manage].

Reports: `GET /reports` (registry metadata filtered by permission) · `GET /reports/:key/preview?<filters>&limit=50` · `GET /reports/:key/export?<filters>` returns `.xlsx` (`Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) · permissions per definition.

Audit: `GET /audit-logs?userId&action&recordType&recordId&from&to&q&page&pageSize` [audit.view] · `GET /audit-logs/:id` (full previous/new JSON) · `GET /audit-logs/export?...` [audit.export] (xlsx, max 50k rows).

Settings: `GET /settings` [settings.view] (public subset `GET /settings/public`: default currency, supported currencies, company name, for any session) · `PUT /settings {key: value,...}` [settings.manage] (validated by key; audited with previous values).

### 7.3 External input validation (zod at the route; unknown keys rejected with `.strict()`; strings trimmed)
| Input | Rules | On failure |
|---|---|---|
| email | required, trimmed, <=254, valid email, stored lower-cased for compare | 422 |
| password (login) | required, 1..128 | 401 generic after check |
| employeeCode | required, 1..32, `[A-Za-z0-9_-]+` | 422 / 409 duplicate |
| fullName, name | required, 1..120 | 422 |
| contactNumber | optional, 5..20 chars, `[0-9+() -]` | 422 |
| joiningDate / dates | `YYYY-MM-DD` real calendar date; assignment/return date not in the future; return date >= assignment date | 422 |
| asset name | required 1..150; brand/model optional <=80; serial optional <=100 (trimmed, empty -> null); specs/description optional <=2000; remarks <=1000 | 422 |
| warranty | expiry >= start | 422 |
| money (unitPrice, taxAmount, cost) | decimal string/number, >= 0, <= 999999999999.99, 2 decimals max | 422 |
| currency | must be in `supported_currencies` setting | 422 |
| ids | uuid | 422 |
| items arrays | assets 1..50 per assign/return, 1..100 per stock move, 1..200 per bulk update, unique ids | 422 |
| quantity | int 1..100 | 422 |
| reason (retire/lost/etc.) | required where stated, 3..500 | 422 `REASON_REQUIRED` |
| search `q` | optional <=100; `%_\` escaped | n/a |
| sort | must be in whitelist; else ignored? **rejected** | 422 |
| page/pageSize | ints in range | 422 |
| gstNumber | optional; GSTIN regex (uppercased) | 422 |
| website | optional; `http(s)://` URL <=200 | 422 |
| drawn signature | base64 PNG, decoded <=200 KB, magic bytes verified, 50..1000 px wide | 422 |
| JSON body | <=1 MB | 413 |

### 7.4 Per-operation failure handling
| Operation | Failure | Class | Caller gets | Log |
|---|---|---|---|---|
| Any mutation | Validation | recoverable | 422 field list | none (debug) |
| Any mutation | Stale `version` | recoverable | 409 `STALE_VERSION` | warn |
| Create asset/purchase | Duplicate serial or invoice(vendor) | recoverable | 409 with `details.field` (+ conflicting asset tag for serial) | warn |
| Create asset/purchase | Counter row missing / DB down | fatal | 500 / 503; tx rolled back, uploaded file removed | error |
| Assign | Asset not available / reserved / already assigned (race) | recoverable | 409 with asset list; nothing assigned | warn |
| Assign | Employee inactive/resigned | recoverable | 422 `EMPLOYEE_NOT_ACTIVE` | warn |
| Return | Not assigned / mismatch / bad outcome | recoverable | 409 / 422 | warn |
| Reassign | Same employee, unusable condition, new employee inactive | recoverable | 422 | warn |
| Reserve/release/move | Wrong status, no open reservation | recoverable | 409 | warn |
| Employee status change | Active assignments undisposed | recoverable | 422 with assignment list | warn |
| Deadlock / serialization | after 3 retries | transient | 503 `RETRY_LATER` | warn per attempt, error final |
| Upload | Too large / wrong type / mismatched extension / corrupt | recoverable | 413 / 415 / 422 | warn |
| Upload | Storage driver failure | transient | 503 `STORAGE_UNAVAILABLE` | error |
| DB transaction after file stored | Rollback | recoverable | original error; best-effort `driver.delete(key)`; failure to delete logged `warn` and picked up by cleanup job (orphans with no `stored_files` row older than 1 day) | warn |
| Download | Not found / archived / lacking permission | recoverable | 404 / 403 (404 for archived to non-`documents.archive`) | warn on 403 |
| Download | File missing in storage but row exists | fatal data problem | 500 `FILE_MISSING` | error |
| PDF generation | Render error | fatal | 500 | error |
| Report export | Over `REPORT_MAX_ROWS` (50000) | recoverable | 422 `REPORT_TOO_LARGE` | warn |
| Import commit | Batch expired / already committed | recoverable | 422 `IMPORT_EXPIRED` / 409 | warn |
| Import commit | Row now invalid (state changed) | recoverable | 422 with per-row errors; mode `all_or_nothing` applies nothing | warn |
| Email send (reset) | SMTP failure | transient | response still 202 (no user enumeration); error logged; user can retry | error |
| Login | Locked / rate limited | recoverable | 423 / 429 | warn |
| Notification job | Failure | transient | none; next tick retries | error (not crash) |
| Audit write | Failure | fatal for the request | whole transaction rolls back, 500 | error |
| Startup | Invalid env, DB unreachable, pending migrations | fatal | process exits non-zero | fatal |

## 8. File storage and upload validation

`StorageDriver { put(key, buffer, {contentType}): Promise<void>; getStream(key): Promise<Readable>; delete(key): Promise<void>; exists(key): Promise<boolean> }`. `LocalDiskDriver` writes under `STORAGE_LOCAL_DIR` (default `./storage`, outside any served path and in `.gitignore`/Docker volume), keys like `2025/06/<uuid>` (no extension, no user input), mode 0600, rejects keys with `..`. `S3Driver` uses `@aws-sdk/client-s3` with `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, private bucket, SSE default. Selected by `STORAGE_DRIVER=local|s3`. A shared contract test runs against the local driver and (when `S3_TEST_ENDPOINT` is set) S3.

Upload pipeline (`fileService.store(buffer, originalName, kind)`): multer memory storage, `limits.fileSize` = `UPLOAD_MAX_BYTES` (10 MB documents; 2 MB profile photos; 200 KB signatures), one file per request. Then: `fileTypeFromBuffer` (magic bytes) must be `application/pdf`, `image/png` or `image/jpeg` (else 415); the original extension (lower-cased) must be one of `pdf, png, jpg, jpeg` and consistent with the detected type (else 415 `EXTENSION_MISMATCH`); profile photos and signatures must be images; PDFs must start with `%PDF-`. Reported client `Content-Type` is ignored. A SHA-256 is stored. Original filename is sanitized (strip path separators and control chars, max 150) and used only for the download header and display. Store with random key, insert `stored_files`, `asset_documents`, `asset_history` (`document_added`) and audit row in one transaction.

Download route: checks the session permission (`documents.view` for asset/purchase documents; `employees.view` for photos; signatures are returned only inside receipts), resolves `stored_files` through `asset_documents` (so a bare file id is never addressable), refuses archived documents unless the user has `documents.archive`, streams with `Content-Type` from the DB, `Content-Disposition` (`attachment` default, `inline` only when `inline=1` for PDF/PNG/JPG), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: sandbox; default-src 'none'`. Every download is audited at action `document.download` (invoices are financial documents). No static file middleware exists. Unauthorized access (no session) -> 401; no permission (Viewer) -> 403; both are tested.

## 9. Report registry, Excel export, templates

`reports/registry.ts` exports `reportRegistry: Record<ReportKey, ReportDefinition>`; adding a report means adding one file in `reports/definitions/`.
```ts
interface ReportDefinition<F> {
  key: string; title: string; description: string;
  permission: 'reports.view' | 'reports.financial';   // plus reports.export for download
  viewerSafe: boolean;
  filters: ZodSchema<F>;                // subset of: dateFrom, dateTo, dateField, categoryId, employeeId, departmentId, locationId, vendorId, status, condition, warrantyWithinDays
  filterMeta: FilterField[];            // drives the UI filter form (label, type, source endpoint)
  columns: ColumnDef[];                 // {key, header, width, type: 'text'|'date'|'datetime'|'integer'|'money'|'status', moneyCurrencyKey?}
  query(db, filters, opts:{limit?, offset?}): Promise<{ rows: Row[] }>;   // single parameterized SQL, WHERE built from filters
  summary?(rows, filters): SummarySheet;  // e.g. counts by status, totals by currency
  sheets?: SheetDef[];                  // default [Summary (if summary), Detail]
}
```
`builder.ts` builds the workbook with ExcelJS: sheet 1 `Summary` (title block rows: report title, "Generated: <date/time in app tz> by <user>", "Filters: <human readable>, "No filters" if none", totals) then `Detail` sheet with title block (3 rows), blank, bold white-on-dark header row, `views: [{state:'frozen', ySplit: headerRow}]`, `autoFilter` over header + data, column widths from definition (min 10, max 60), date format `dd-mmm-yyyy`, datetime `dd-mmm-yyyy hh:mm`, money number format `#,##,##0.00` for INR and `#,##0.00` for others (Excel locale grouping `[$₹-4009] #,##,##0.00` for INR), integers `#,##0`. Money cells are numeric (not text). The filename is `<report-key>_<YYYYMMDD-HHmm>.xlsx`. Export applies the same filters as preview; "export all" = no filters. If the row count exceeds `REPORT_MAX_ROWS` (50000, env) respond 422. Preview calls `query` with `limit` 50 and returns `{columns, rows, total, appliedFilters}` (total via a count query using the same WHERE).

The 16 reports (all include Summary + Detail unless noted):

| Key | Detail grain | Filters | Permission | Viewer safe | Summary |
|---|---|---|---|---|---|
| asset-inventory | asset | category, status, condition, location, vendor, dateFrom/To (purchase date) | reports.view | no | count by status and category |
| available-stock | available non-reserved asset | category, location | reports.view | yes | count by category x location |
| assigned-assets | open assignment | category, employee, department, location, dateFrom/To (assigned) | reports.view | no | count by department |
| employee-wise-assets | employee x open assets (one row per asset; employees without assets listed once) | employee, department, location, status | reports.view | no | assets per employee |
| assignment-history | assignment (open+closed) | employee, category, department, dateFrom/To | reports.view | no | count per month |
| return-history | return | employee, category, condition, dateFrom/To | reports.view | no | count by condition |
| reassignment-history | reassignment group (from employee, to employee, asset, dates) | employee, category, dateFrom/To | reports.view | no | count |
| category-wise-assets | category | status | reports.view | yes | totals by status columns |
| vendor-wise-purchases | vendor x purchase | vendor, dateFrom/To, currency | reports.financial | no | total per vendor per currency |
| purchase-history | purchase item | vendor, category, dateFrom/To | reports.financial | no | totals by currency |
| warranty-expiry | asset with expiry | category, vendor, warrantyWithinDays (default 90), status (include expired toggle) | reports.view | no | count by expiry bucket (expired, 0-30, 31-60, 61-90) |
| damaged-repair-assets | asset condition damaged or status under_repair (open maintenance fields) | category, location | reports.view | no | count |
| lost-retired-assets | asset status lost/retired with reason/date | category, status, dateFrom/To | reports.view | no | count |
| department-wise-assets | department x category counts | department | reports.view | yes | totals |
| monthly-purchases | month x currency (count, total) | dateFrom/To, category, vendor | reports.financial | no | grand totals |
| employee-exit-pending-returns | open assignment of inactive/resigned employee, or flagged `return_pending`; plus closed `lost` flag rows | department, employee, status | reports.view | no | count by employee status |

The viewer-safe set is exactly Category-wise, Department-wise and Available Stock, matching §6. Date range semantics are stated in each definition's `filterMeta` (`dateField` label shown in the UI). Templates (`reports/templates.ts`): asset import template (sheets `Instructions`, `Assets` with header, one sample row in italics, data validation lists: category names, condition, status limited to `available`, locations via hidden `Lists` sheet, vendor names, date validation) and employee import template (department, location, status lists). Both generated dynamically from DB reference data so dropdowns match current data.

## 10. Dashboard

`GET /dashboard` runs these queries concurrently (`Promise.all`, one pool client each, all read-only, each target <50 ms on indexed data):
- KPIs: `total_assets` = `count(*)` of all assets (including lost/retired, shown as such); `assigned` = status assigned; `available` = status available (reserved excluded; reserved shown separately in the stock page); `under_repair`; `damaged` = condition damaged and status not in (retired, lost); `retired`; `total_employees` = employees with status active; `purchased_this_month` = count of `purchase_items` whose purchase date is in the current month in `app_timezone`.
- Charts: by category (count by category and status); assigned vs available (+ reserved/under repair/lost/retired); by department (assigned assets grouped by employee department); monthly purchases (last 12 months: count and amount per currency; the chart plots count and the tooltip shows amounts in the default currency; other currencies listed); assignment trends (last 12 months, monthly: assignments created vs returns); condition breakdown (count by condition for non-retired non-lost assets).
- Recent: 8 latest assets by `created_at`; 8 latest assignments; 8 latest returns; 8 latest updated employees (`updated_at`); each with ids for links. Employee rows are masked for Viewer.
- Notifications count (unread active) comes from `/notifications`.
Dashboard tests compare each number against independent SQL on the test DB. TanStack Query refetches the dashboard every 60 s and on window focus ("real time" means current at load/refresh; no websocket).

## 11. Notifications

`notificationJob.run()` evaluates rules with set-based SQL and upserts into `notifications` keyed by `dedupe_key`, then sets `resolved_at = now()` on rows of managed types whose key was not produced in this run (and clears `resolved_at` plus deletes `notification_states` when a resolved key reappears, so dismissed alerts return only after they stop and recur). Rules: `warranty_expiring` (expiry within `warranty_expiry_days` and not yet expired, asset not retired/lost; key `warranty_expiring:<assetId>`, severity warning), `warranty_expired` (key per asset, severity critical when assigned/available), `pending_return` (open assignment with `return_pending`; key per assignment), `resigned_with_assets` (non-active employee with open assignments; key per employee, critical), `under_repair` (asset with open maintenance older than 0 days; key per asset, info), `low_stock` (available non-reserved count in an active category <= threshold from `low_stock_thresholds[categoryId]` or default; key per category, warning), `missing_info` (non-retired asset lacking serial, or purchase item/purchase date, or warranty expiry; one notification per asset listing the missing fields, info). Triggers: in-process scheduler (`jobs/scheduler.ts`, `setInterval` with `notification_refresh_minutes`, plus once at startup) guarded by `pg_try_advisory_lock(727001)` so multiple instances do not duplicate work; also invoked (fire-and-forget, errors logged) after assign/return/status/employee-status changes, and on demand via `POST /notifications/refresh`. `GET /notifications` returns active notifications joined with the current user's state; mark read/dismiss upserts `notification_states`. A cleanup job (daily) expires `import_batches`, deletes resolved notifications older than 90 days (notifications are not business records), and reports orphan files. Failures never crash the process.

## 12. Import validation-preview design

Flow: (1) `POST /assets/import/preview` multipart `file` (.xlsx only, <=5 MB, <=5000 data rows; magic-byte check that it is a ZIP with `xl/workbook.xml`) -> parser (`exceljs` reading the `Assets` sheet by header names, case-insensitive; unknown headers ignored with a warning; missing required header is a fatal 422 `IMPORT_BAD_TEMPLATE`) -> each row normalized and validated with the same zod schema as `POST /assets` plus cross-row checks (duplicate serial within the file, serial already in DB, category name/code exists and active, location/vendor name resolves, condition/status valid, warranty dates) -> stores normalized rows, errors and summary in `import_batches` (expires in 60 min) -> returns `{batchId, summary:{total, valid, invalid}, rows:[{rowNumber, status:'valid'|'invalid', data, errors:[{column, message}]}], expiresAt}` (paginated for large files via `GET /imports/:id/rows?status=invalid&page`). (2) UI shows the table with invalid rows highlighted and a choice, clearly labelled: **"Import valid rows only (N rows; M rows skipped)"** or **"All or nothing (import nothing if any row is invalid)"**; all-or-nothing is disabled with an explanatory message while invalid rows exist. (3) `POST /assets/import/commit {batchId, mode:'valid_only'|'all_or_nothing'}` re-validates every row inside one transaction (state may have changed; serial uniqueness is re-checked under the unique index), allocates tags per category in one counter UPDATE per category, inserts assets with history `imported`, audit entry per batch (summary) plus per-asset `asset.create` entries, marks the batch `committed`. In `valid_only` mode a row that became invalid between preview and commit is skipped and reported; in `all_or_nothing` any invalid row aborts everything (422 with rows). Imported assets always start `available` (a `status` column other than available/blank is a row error). Employees import is analogous (departments and locations resolved by name; duplicate code/email within file and DB; status default active). Imports cannot assign assets. Vendor/price/invoice columns create/attach purchases grouped by (vendor, invoice number).

## 13. Frontend design

Routing (React Router, lazy-loaded pages; `AppShell` has sidebar + topbar; unauthenticated users go to `/login`):
`/login`, `/forgot-password`, `/reset-password` (public) · `/` Dashboard · `/employees`, `/employees/new`, `/employees/:id` (tabs: Overview, Assigned Assets, History, Exit Status), `/employees/:id/edit`, `/employees/import` · `/assets`, `/assets/new`, `/assets/:id` (tabs: Details, Purchase, Documents, History timeline), `/assets/:id/edit`, `/assets/import` · `/assignments` (list + "Assign Assets" dialog/page `/assignments/new?employeeId=&assetId=`), `/assignments/reassign?assetId=` · `/returns` (list), `/returns/new?employeeId=&assetId=` · `/stock` (summary cards, by-category and by-location tables, reservations tab, moves, maintenance tab) · `/vendors`, `/vendors/new`, `/vendors/:id` (details, assets, purchases) · `/purchases`, `/purchases/new`, `/purchases/:id` · `/reports` (report list with filter form, preview table, Download button) · `/audit-logs` (+ side panel diff) · `/users` (tabs Users, Roles & Permissions matrix) · `/settings` (tabs General/Currency, Departments, Locations, Categories, Alerts & Thresholds, Workflow/Approvals) · `/approvals` (visible in sidebar under Audit Logs only when workflow enabled; not an extra item otherwise) · `/403`, `*` 404.

Sidebar (exact order, with permission gating): Dashboard, Employees, Assets, Asset Assignments, Asset Returns, Office Stock, Vendors, Purchases, Reports, Audit Logs, User Management, Settings. Top bar: hamburger (drawer under 1024 px), global search (debounced 250 ms, 2+ chars, grouped results, keyboard navigable), notification bell with unread count and popover, dark mode toggle (class strategy, persisted in `localStorage`, defaults to light), user menu (change password, logout).

Key components: `DataTable` (TanStack Table in manual mode; page/sort/filter state is synchronized to the URL query string and passed to TanStack Query keys; skeleton rows; empty state; below 768 px renders rows as stacked cards with the primary fields, with horizontal scroll fallback for wide detail tables), `FilterBar` (collapsible advanced filters), `StatusBadge` (fixed color map: available green, assigned blue, reserved violet, under_repair amber, lost red, retired gray; employee statuses likewise), `ConfirmDialog`, `EmployeePicker` (async combobox against `/employees?q`), `AssetMultiPicker` (async combobox against `/assets/available`, chips), `SignaturePad` (signature_pad canvas -> PNG base64; clear button; alternative typed name), `FileDropzone` (client-side type/size precheck mirroring server), `MoneyText`/`DateText` (Indian grouping/`dd MMM yyyy`). Forms use react-hook-form with zod resolvers sharing field rules with the API (rules copied to `frontend/src/schemas`, tested against fixtures); server `VALIDATION_ERROR.details.fields` are mapped back to inline field errors. Mutations show sonner toasts, invalidate affected query keys, and `409/422` errors show the server message plus affected assets. Auth: `AuthProvider` loads `/auth/me`, stores `csrfToken` in memory only, a 401 anywhere redirects to `/login?next=`. Dev: Vite proxy `/api` to `http://localhost:4000` (same-origin, so no CORS or cookie issues). Production: nginx serves the built SPA and proxies `/api` to the backend (same origin). CSP is set by the API (helmet: `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'`) and mirrored in nginx for the SPA. React escapes output; no `dangerouslySetInnerHTML`.

Responsive targets: 1280 (sidebar fixed, 4-column KPI grid), 768 (sidebar collapsed to icons or drawer, 2-column KPIs), 375 (drawer sidebar, single column, table cards). Screenshots at these widths are produced by the Playwright smoke script for Dashboard, Assets list and Assign form.

## 14. Test strategy

- **Backend integration (Vitest + Supertest, real Postgres)**. `tests/globalSetup.ts` starts `embedded-postgres` (`persistent:false`, temp dir, free port), creates roles, runs migrations and the seed into a template database `itam_tpl`, and tears down after. Each test file does `CREATE DATABASE t_<n> TEMPLATE itam_tpl` (needs no connections to the template), builds the app on that DB through `createApp`, and drops the DB afterward, so files run in parallel with no truncation (truncating `audit_logs` is blocked by design). Helpers: `loginAs(role)` returns an agent with cookie and CSRF header; factories create employees/assets/vendors via the service layer. If `TEST_DATABASE_URL` is set it is used instead (Docker Postgres in CI). Documented in README.
- Required test files (map to requirements §18): `employees`, `assets` (add, condition update, ID counter and never-reused, parallel creation), `purchases`, `documents` (upload, valid/invalid magic bytes, unauthorized and Viewer denial, archived), `assignments` (assign, multi-asset, duplicate, **concurrent assign via `Promise.all` of two requests -> one 201 one 409**, inactive employee), `returns` (each condition outcome, maintenance record), `reassignments` (two history rows, linkage, both in one transaction, rollback on failure by forcing an invalid new employee), `stock` (reserve/release/move, reserved not assignable, counts match SQL), `employee-exit` (resignation requires dispositions, report/notification), `reports` (each of the 16 exports opened with ExcelJS: sheet names, header row text, frozen pane, autofilter, row counts vs SQL, money cells numeric), `imports` (valid, invalid rows with row numbers, duplicate serial in file and in DB, both commit modes), `rbac` (table-driven: every role x every route group; plus route-guard completeness test), `audit` (entries created for each important action with before/after; as `itam_app`, `UPDATE`/`DELETE`/`TRUNCATE` on `audit_logs` and `asset_history` fail; as owner the trigger still blocks), `state-machine` (all 6x6 pairs against the transition table and the DB trigger), `auth` (login, lockout, session idle/absolute expiry with injected clock, CSRF rejection, reset flow with captured link), `settings`, `dashboard` (numbers equal independent SQL), `notifications`.
- **Unit tests** (no DB): `assetStateMachine`, tag formatting, zod schemas, money formatting, report column mapping, filename sanitization, error mapping.
- **Frontend (Vitest + RTL)**: EmployeeForm, AssetForm, AssignForm (multi-select, validation errors, server error mapping), ReturnForm, login form, `usePermission`/`Can`, DataTable URL sync. API calls are faked with `msw` only in component tests; no production code path uses mocks.
- **E2E**: Playwright smoke (`frontend/e2e/smoke.spec.ts`) against a real stack started by `npm run e2e:stack` (embedded Postgres + backend + Vite preview): login -> create employee -> create purchase with 2 assets -> assign -> duplicate assign shows error -> return -> reassign -> export a report (download parsed) -> audit log page shows entries; screenshots at 1280/768/375. An equivalent API script (`backend/scripts/e2e-flow.ts`) runs the same sequence with `fetch` as the fallback verification.
- CI order: typecheck both, lint, backend tests, frontend tests, frontend build, e2e.

## 15. Docker and backup design

`docker-compose.yml` services: `postgres` (`postgres:17-alpine`, volume `pgdata`, healthcheck `pg_isready`, init script creating `itam_owner`/`itam_app` roles from env), `backend` (multi-stage Node 20-alpine build; runs `node dist/scripts/db-setup.js && node dist/server.js`; volume `storage` at `/data/storage`; non-root user; healthcheck `GET /api/health`; depends_on postgres healthy), `frontend` (multi-stage: Vite build -> `nginx:alpine` with `nginx.conf` proxying `/api/` to `backend:4000`, SPA fallback, security headers, `client_max_body_size 12m`; port 8080), `backup` (profile `backup`, image `postgres:17-alpine` with a small shell loop/cron: `pg_dump -Fc -h postgres -U itam_owner itam > /backups/itam_$(date +%Y%m%d_%H%M%S).dump`, daily at `BACKUP_CRON` default 02:00, deletes dumps older than `BACKUP_RETENTION_DAYS` (default 14), also tars the `storage` volume read-only). Root `.env.example` holds compose variables; `backend/.env.example` and `frontend/.env.example` list every variable (`NODE_ENV, PORT, DATABASE_URL, DATABASE_MIGRATION_URL, APP_BASE_URL, CORS_ORIGINS, COOKIE_SECURE, TRUST_PROXY, STORAGE_DRIVER, STORAGE_LOCAL_DIR, S3_*, UPLOAD_MAX_BYTES, REPORT_MAX_ROWS, SMTP_HOST/PORT/USER/PASS/FROM, SENTRY_DSN, LOG_LEVEL, API_DOCS_PUBLIC, ADMIN_EMAIL/PASSWORD/NAME`; frontend: `VITE_API_BASE_URL` default `/api`). `env.ts` (zod) fails startup with a readable list of problems; in production it requires `APP_BASE_URL`, SMTP, `COOKIE_SECURE` not false, and rejects the placeholder passwords from `.env.example`.

Windows local dev (no Docker daemon): `cd backend; npm i; node scripts/dev-db.mjs` (embedded Postgres on 54320, data in `.pgdata`, creates database `itam`), then `npm run db:setup`, `npm run create-super-admin`, `npm run dev`; `cd frontend; npm i; npm run dev`. `backend/scripts/backup.ts` locates `pg_dump` in this order: `PG_DUMP_PATH`, PATH, bundled `node_modules/@embedded-postgres/<platform>/native/bin/pg_dump(.exe)` (the dev machine has no system `pg_dump`); `npm run backup` writes a custom-format dump plus a storage tarball (`tar`/zip via Node) to `BACKUP_DIR` and prunes by retention. `scripts/restore.ts <file>` runs `pg_restore --clean --if-exists --no-owner` after an explicit `--yes` confirmation. Windows Task Scheduler and cron examples go in `docs/DEPLOYMENT.md`, together with the restore procedure (stop backend, restore, run `db:setup` to re-apply grants, start, verify `/api/health` and a login) and a note that restoring a dump must be tested periodically.

Graceful shutdown (`server.ts`): on `SIGTERM/SIGINT` stop accepting connections, wait up to 15 s for in-flight requests, stop the scheduler, drain the pool, flush Sentry, exit 0 (1 on timeout).

## 16. Edge cases (explicit decisions)
- Asset with no purchase data is valid (legacy stock); `missing_info` notification covers it. A price without vendor is rejected.
- Two assets in one assign request that are the same id: 422. Asset appears twice in two concurrent requests: handled by row locks.
- Employee photo/audit: replacing a photo adds a new `stored_files` row and keeps the old file (history); the previous file is not served.
- Editing a closed assignment is impossible (no update route); corrections are made with a new return/assignment or remarks via audit-visible `PATCH /assignments/:id/remarks` (remarks only, audited, `assignments.create`).
- Category deactivation blocks new assets and creation of purchases for it, but existing assets, reports and filters still show it. Location/department deactivation: 409 `IN_USE` if non-retired assets/active employees reference it.
- Timezone: "assignmentDate not in future" compares against today in `app_timezone`.
- Employee `employeeCode` is unique case-insensitively and editable only by `employees.update`; changes are audited.
- Reservation of an asset for an employee does not assign it; the Assign form shows an "intended for this employee" hint but still requires the reservation to be released first. A "Release and assign" UI shortcut calls release, then assign, as two API calls (each atomic).
- Currency mismatch inside a purchase: not allowed (one currency per purchase). Reports group totals by currency and never sum across currencies.
- Large lists: all list endpoints are server-paginated; no endpoint returns unbounded rows except exports (capped).
- Demo seed never runs automatically.

## 17. Phase breakdown

**Phase 1: foundation** (backend + frontend scaffolding; `docs/ENVIRONMENT.md` setup). Migrations 0001-0006 and 0009 (audit/history tables and immutability triggers are needed early) , `db-setup`, seed, `dev-db.mjs`, env validation, error handler, logging, request id, auth (login/logout/me/change/forgot/reset, sessions, CSRF, rate limits), RBAC middleware and permission seed, users/roles minimal API and `create-super-admin`, audit and history services, departments, locations, categories (+ counters), employees (CRUD, status endpoint without dispositions UI details but rules enforced), assets (create, list/search/filter/sort, view, edit, status endpoint, history, ID generation), dashboard endpoint and page, app shell, login pages, Employees and Assets pages, tests for these. Exit: Super Admin logs in, creates employee and assets, dashboard numbers equal SQL.

**Phase 2: transactions**. Migrations 0005, 0007, 0008 (vendors, purchases, assignments, returns, documents, maintenance), vendors and purchases (multi-asset creation), `StorageDriver` + upload validation + secure download, assignments (multi, receipt PDF), returns (outcomes, maintenance, receipt), reassignment, employee disposition flow, frontend pages for all of these and assign/return from employee and asset pages. Tests: purchase, invoice upload and denial, assign, duplicate and concurrent, return, reassign, resignation, inactive employee, never-reused ID.

**Phase 3: stock, reports, imports, notifications**. Reservations, moves, stock summary and page, maintenance close, report registry with the 16 reports and ExcelJS builder, reports page with preview, import templates, asset and employee import preview/commit, bulk update, notification job, bell/panel, settings for thresholds. Tests: stock, reports (all 16), imports, notifications, bulk update.

**Phase 4: hardening and delivery**. User management and role matrix UI, settings UI complete (currencies, approval workflow, session timeouts), approvals flow, audit log UI with filters/diff/export, advanced filters on all lists, security review (CSP, headers, rate-limit tests, route-guard completeness test, privilege grants test), Swagger completeness, Dockerfiles, compose, nginx, backup/restore scripts, README, `DEPLOYMENT.md`, `ADMIN_SETUP.md`, `.env.example` files, Playwright smoke with the three screenshots, final run of the full test suite, frontend typecheck and build, E2E flow.
