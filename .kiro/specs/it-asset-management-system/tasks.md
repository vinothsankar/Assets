# Implementation Plan: IT Asset Management System (ITAM)

## Overview

Implementation language: TypeScript (React + Vite frontend in `frontend/`, Express + `pg` backend in `backend/`). The design already uses TypeScript, so no language choice is needed.

The plan follows four delivery phases:

- **Phase 1** (tasks 1-8): foundation, auth, dashboard, employees, categories, asset inventory.
- **Phase 2** (tasks 9-11): vendors, purchases, invoice uploads, assignments, returns, reassignment.
- **Phase 3** (tasks 12-16): office stock, reports, Excel export/import, notifications.
- **Phase 4** (tasks 17-23): RBAC, audit logs, advanced filtering, security hardening, automated tests, deployment prep.

Environment constraints (`docs/ENVIRONMENT.md`): Node 21, no Docker daemon and no local PostgreSQL. Dev and tests use `embedded-postgres` (pin a stable 16.x or 17.x tag, avoid Postgres 19-only features). `pg_dump` comes from the binaries bundled in `node_modules/@embedded-postgres/*/native/bin`. Playwright chromium is installed.

## Tasks

- [x] 1. Project foundation
  - [x] 1.1 Scaffold the backend
    - Create `backend/` with `package.json`, `tsconfig.json`, Vitest config, ESLint, and the folder layout from `docs/design.md` (`src/modules`, `src/domain`, `src/core`, `src/db`, `src/storage`, `src/reports`, `src/jobs`).
    - Add the zod-validated env loader (`config/env.ts`) that exits non-zero and names failing variables without values.
    - Add the Express app factory with the request pipeline skeleton: request id, `pino-http` with redaction of cookie, password and token values, helmet with CSP, CORS allowlist, JSON body limit, 404 handler.
    - Add a module loader that auto-registers `src/modules/*/routes.ts`, so later tasks do not edit a shared router file.
    - Add `GET /api/health`.
    - Add `.pgdata` and `backend/storage` to `.gitignore`.
    - _Requirements: 17.1, 17.3, 17.8, 17.10_

  - [x] 1.2 Set up embedded-postgres dev DB, migrations and test harness
    - Add `scripts/dev-db.mjs` per `docs/ENVIRONMENT.md` (persistent `.pgdata`, port 54320, creates database `itam`).
    - Add the `node-pg-migrate` setup and a `db-setup` script that creates the owner role and the restricted `itam_app` role, runs migrations, applies grants and seeds.
    - Add Vitest global setup that starts a non-persistent embedded-postgres on a free port with a temp directory, runs `db-setup`, and stops it in teardown.
    - Add test helpers: Supertest app factory, truncate-and-reseed for non-audit tables, authenticated client helper.
    - _Requirements: 18.1, 17.12_

  - [x] 1.3 Scaffold the frontend shell
    - Create `frontend/` with Vite, React, TypeScript, Tailwind, shadcn/ui, TanStack Query and Table, React Router, react-hook-form, zod, sonner, Vitest and React Testing Library.
    - Build `api/client.ts` (credentials, CSRF header, error-code to field-error mapping), `AppShell`, `Sidebar` with exactly the 12 items in order, `Topbar`, route registry, and shared components: `DataTable` (server mode, page sizes 10/25/50/100), `StatusBadge`, `EmptyState`, `TableSkeleton`, `ConfirmDialog`, `MoneyText`, `DateText`, toast helper (visible at least 5 seconds).
    - Make the sidebar a closed-by-default drawer at 767 px or less.
    - _Requirements: 15.1, 15.5, 15.6, 15.7, 15.8, 15.10, 15.11, 15.12_

- [x] 2. Core schema and shared backend services
  - [x] 2.1 Write the identity, reference and asset-core migrations
    - Tables: `roles`, `permissions`, `role_permissions`, `users`, `sessions`, `password_reset_tokens`, `departments`, `asset_locations`, `asset_categories`, `asset_id_counters`, `employees`, `assets`, `asset_status_transitions`, `asset_history`, `audit_logs`, `application_settings`.
    - Constraints: case-insensitive unique indexes (category name, category code, employee code, work email, asset serial), CHECKs (`assigned` iff `assigned_employee_id`, `lost`/`retired` need `status_reason`, warranty expiry >= start, tag counter <= 9999), `version` columns.
    - Triggers: reject UPDATE, DELETE and TRUNCATE on `audit_logs` and `asset_history`; enforce the status transition table; revoke those privileges from `itam_app`.
    - Seed: four roles with fixed permission sets, permission keys, the six categories (LAP, MOU, KEY, MON, HDS, DOC) with counters at 0, transition table, default settings (INR, timezone, thresholds).
    - _Requirements: 1.1, 1.3, 1.7, 3.1, 3.5, 3.11, 11.1, 11.7, 12.1, 13.3_

  - [x] 2.2 Implement shared core services
    - `AppError` and the central error handler (stable codes, Postgres error mapping, generic 500 with request id, no stack in production).
    - `withTx` with retry of 40001 and 40P01 up to 3 times (50-500 ms backoff), then 503.
    - `validate(zod)` middleware for body, query and params returning 400 with per-field reasons.
    - Pagination helper (default 25, max 200, `{ data, page, pageSize, total }`) and sort-column whitelist helper.
    - `recordAudit` and `recordHistory` (require a tx client).
    - `domain/assetStateMachine.ts` with `assertTransition` matching the DB table.
    - _Requirements: 3.8, 3.9, 3.10, 11.1, 11.2, 11.6, 13.1, 13.5, 17.1, 17.2, 17.9, 17.11, 17.13_

  - [x] 2.3 Write property test for the state machine
    - **Property 7: State machine closure**
    - Test a 6x6 grid against the expected table, parity with the DB transition table, and `retired` having no outgoing transition (fast-check).
    - **Validates: Requirements 11.1, 11.2, 11.3**

  - [x] 2.4 Write property test for append-only history
    - **Property 10: Append-only audit**
    - Using the `itam_app` role, attempt UPDATE, DELETE and TRUNCATE on `audit_logs` and `asset_history` with generated rows; assert rejection and unchanged rows.
    - **Validates: Requirements 13.3, 11.7**

- [x] 3. Authentication and sessions
  - [x] 3.1 Implement login, logout, session and CSRF middleware
    - argon2id hashing, uniform auth-failed response for unknown email, wrong password and inactive account (equalize timing), lockout after 5 failures in 15 minutes for 15 minutes.
    - 256-bit random session token, store only its SHA-256, cookie httpOnly, SameSite=Lax, Secure in production, idle expiry 30 minutes, absolute expiry 12 hours (configurable).
    - Per-session CSRF token and Origin allowlist check on POST, PUT, PATCH, DELETE.
    - `requirePermission(key)` middleware, `GET /auth/me` returning permissions, role evaluated on every request.
    - Auth-route rate limit (10/min per IP) and global limit (300/min) with 429 and retry-after.
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.13, 12.6, 12.12, 17.4, 17.5_

  - [x] 3.2 Implement password change, forgot and reset
    - Change password (12-128 characters) revoking other sessions; forgot-password with generic response; single-use reset token (hashed, 60 minute expiry); reset revokes all sessions.
    - Nodemailer mailer; when SMTP is not configured, log the reset link.
    - _Requirements: 16.7, 16.8, 16.9, 16.10, 16.11, 16.12_

  - [x] 3.3 Add the first Super_Admin seed CLI
    - `npm run create-admin -- --email --password`: creates one active Super_Admin with a hashed password only if none exists; never logs the password.
    - _Requirements: 12.9_

  - [x] 3.4 Write integration tests for auth
    - Lockout (including correct password while locked), uniform failure content, idle and absolute expiry, session revocation on password change, reset token single use and expiry, CSRF and Origin rejection.
    - _Requirements: 16.2, 16.3, 16.5, 16.6, 16.7, 16.11, 16.13_

  - [x] 3.5 Build frontend auth
    - `AuthProvider`, `usePermission(key)`, `RequirePermission` route guard and element wrapper, login, forgot-password and reset-password pages (reachable without a session), change-password form, session-expired redirect.
    - _Requirements: 15.15, 12.7, 16.7_

- [x] 4. Categories and asset tags
  - [x] 4.1 Implement the tag allocator and categories module
    - `allocateAssetTags(tx, categoryId, n)` using the row-locked counter update, `<code>-NNNN` zero-padded, 1 <= n <= 500, rejection past 9999, 404 `CATEGORY_NOT_FOUND`, inactive-category rejection.
    - Categories CRUD API (`/categories`) with name/code validation, case-insensitive uniqueness, code prefix immutable once any tag was issued, deactivation instead of delete, audit entries.
    - Frontend category management page (Settings area).
    - _Requirements: 1.1, 1.2, 1.4, 1.5, 1.7, 1.8, 1.10, 1.11, 1.12_

  - [x] 4.2 Write property test for asset tags
    - **Property 1: Unique tag**
    - Parallel creation batches across categories yield unique, consecutive, never-reissued tags; failed transactions roll back the counter; retired assets keep their tags.
    - **Validates: Requirements 1.4, 1.5, 1.6, 1.7**

- [x] 5. Employees
  - [x] 5.1 Implement the employees API
    - CRUD with field limits, 422 per-field errors, 409 on duplicate code or email (case-insensitive), `version` optimistic locking, deactivate without delete (409 `EMPLOYEE_DELETE_NOT_ALLOWED`).
    - Search by name or code, filters by department and location, server pagination, `departments` and `asset_locations` lookup endpoints.
    - Profile photo upload hook (PNG or JPG up to 2 MB) wired after task 9.2.
    - Detail endpoints: open-assignment assets and full assignment history, newest first.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10_

  - [x] 5.2 Build the employee screens
    - List with search, filters, pagination; create and edit form with inline validation; detail page with current assets, assignment history, exit date, status and exit flag; status badges; delete not offered.
    - _Requirements: 2.4, 2.5, 2.7, 15.9, 15.10_

  - [x] 5.3 Write integration tests for employees
    - Create, validation errors, duplicate code or email, search and filter, pagination limits, delete rejection.
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 18.1_

- [x] 6. Asset inventory
  - [x] 6.1 Implement the assets API
    - Create (status Available, condition default New, tag from allocator, duplicate serial 409 with no tag consumed), edit with `STALE_VERSION`, warranty date validation, no delete endpoint.
    - List with text search (tag, serial, brand, model), filters (category, vendor, purchase date range, status, location), whitelisted sort (validation error otherwise), page size 1-200.
    - History timeline endpoint (newest first), 404 for unknown asset.
    - Record `created` history and audit entries in the same transaction.
    - _Requirements: 1.4, 1.9, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 13.1_

  - [x] 6.2 Write property test for serial uniqueness
    - **Property 12: Serial uniqueness**
    - Generated serials with case and whitespace variants: the second creation is rejected, consumes no tag, and changes nothing.
    - **Validates: Requirements 1.9, 9.9**

  - [x] 6.3 Build the asset screens
    - List with search, filters, server sort and pagination, status and condition badges; create and edit form; detail page with specifications, warranty, location, current holder and history timeline.
    - _Requirements: 3.1, 3.6, 3.7, 3.12, 15.5, 15.9, 15.10_

- [x] 7. Dashboard
  - [x] 7.1 Implement the dashboard API
    - Single endpoint computing the 8 KPIs, 6 charts (12-month windows in the app timezone), four recent-activity lists (10 each) and the unread notification summary from SQL aggregates, run in parallel, with zeros for empty data.
    - _Requirements: 14.1, 14.2, 14.3, 14.8, 14.10_

  - [x] 7.2 Build the dashboard page
    - KPI cards, six Recharts charts, recent-activity lists, quick actions (Add New Asset, Add Employee, Assign Asset, Return Asset, Export Reports) hidden or disabled by permission, loading skeletons, empty states, error state with retry that never shows stale figures.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.9, 14.10_

  - [x] 7.3 Write property test for dashboard fidelity
    - **Property 14: Dashboard fidelity**
    - Seed random assets, employees and assignments; each KPI equals a direct SQL count.
    - **Validates: Requirements 14.8, 18.9**

- [x] 8. Checkpoint - Phase 1 complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Vendors, purchases and documents
  - [x] 9.1 Write the Phase 2 migrations
    - Tables: `vendors`, `purchases`, `purchase_items`, `stored_files`, `asset_documents`, `asset_assignments` (partial unique index `asg_one_active_per_asset` on `asset_id` where `returned_at IS NULL`, `batch_id`, `reassignment_group_id`, `reassigned_from_assignment_id`, `exit_flag`, acknowledgement), `asset_returns` (unique `assignment_id`), `asset_reservations`, `asset_maintenance`.
    - Deferred constraint trigger `asset_assignment_consistency`; no DELETE grants on assignment and return tables.
    - _Requirements: 4.4, 5.2, 6.5, 8.1, 11.7_

  - [x] 9.2 Implement the storage driver and documents module
    - `StorageDriver` interface with a local-disk driver and an S3-compatible driver, random storage keys, private location.
    - Upload validation: magic-byte type must be PDF, PNG or JPG and agree with the extension, max 10 MB (2 MB for photos); write file first, then DB rows, remove the orphan on failure.
    - Permission-checked streaming download with `X-Content-Type-Options: nosniff`; 401 or 403 without content; archive endpoint; no static serving.
    - _Requirements: 3.14, 3.15, 8.7, 8.8, 17.6, 17.7, 17.14_

  - [x] 9.3 Implement the vendors API
    - CRUD with field and GST (15 alphanumeric) validation, case-insensitive unique name (409), delete blocked when purchases exist (409), vendor asset list (paginated), spend per vendor with optional date range.
    - Money formatting helper (currency from settings, 2 decimals, Indian grouping for INR).
    - _Requirements: 8.1, 8.2, 8.3, 8.9, 8.10, 8.11, 8.12_

  - [x] 9.4 Implement the purchases API
    - Create a purchase with N assets (1-500) in one transaction: validate vendor, category, date not in future, unit cost 0.00-999,999,999.99; allocate tags; assets start Available; rollback on any tag or serial failure; optional invoice upload stored via the driver.
    - List, detail and edit with `version`; history and audit entries per asset.
    - _Requirements: 8.4, 8.5, 8.6, 8.7, 8.8, 1.5, 1.9_

  - [x] 9.5 Write property test for file access
    - **Property 15: File access**
    - Downloads succeed only for authenticated roles holding the permission; unauthenticated gets 401, others 403 with no content; invalid magic bytes, extension mismatch and oversize files are rejected and nothing is stored.
    - **Validates: Requirements 17.6, 17.7, 17.14**

  - [x] 9.6 Build vendor and purchase screens
    - Vendor list, form, detail with assets and spend; purchase form (vendor, category, quantity, unit cost, serial entry, invoice upload via `FileDropzone`); purchase list and detail with documents.
    - _Requirements: 8.1, 8.4, 8.7, 8.9, 8.10_

- [x] 10. Assignments, returns, reassignment and exit handling
  - [x] 10.1 Implement the assignment service
    - `POST /assignments`: 1-50 distinct tags, active employee, lock assets in id order with `FOR UPDATE`, require Available, map unique violation to 409 `ASSET_NOT_AVAILABLE`, shared `batch_id`, date not in future, optional acknowledgement (typed name 1-100 or drawn PNG up to 500 KB), history and audit per asset, all in one transaction.
    - `GET /assignments` with filters; 404 codes for unknown asset and employee.
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 4.6, 4.7, 4.10, 4.11, 4.12, 7.6_

  - [x] 10.2 Write property test for single active assignment
    - **Property 2: Single active assignment**
    - N parallel assign requests for one asset: exactly one 201, others 409, exactly one open assignment row.
    - **Validates: Requirements 4.3, 4.4, 18.2**

  - [x] 10.3 Write property test for status and employee consistency
    - **Property 3: Status/employee consistency**
    - After random operation sequences, `assigned` iff `assigned_employee_id` is set iff exactly one open assignment with the same employee.
    - **Validates: Requirements 4.5, 5.10**

  - [x] 10.4 Write property test that only available assets can be assigned
    - **Property 4: Only available assets can be assigned**
    - Assign against assets in every non-available status, including reserved, returns 409 and changes nothing.
    - **Validates: Requirements 4.3, 7.6, 18.3**

  - [x] 10.5 Implement the return service
    - `POST /returns`: close assignment (set `returned_at`, keep row), one `asset_returns` row, condition-to-status rules (New/Good/Fair to Available; Damaged requires details, defaults to Under_Repair with an `asset_maintenance` record, other admin choice validated against the state machine; lost requires reason), clear employee link, history and audit; `ALREADY_RETURNED` and `DAMAGE_DETAILS_REQUIRED` errors; full rollback on failure.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11_

  - [x] 10.6 Write property test for returns
    - **Property 5: Return closes, never deletes**
    - After a return the assignment row remains with `returned_at` set, exactly one return row references it, and a second return is rejected.
    - **Validates: Requirements 5.1, 5.2, 5.3**

  - [x] 10.7 Implement the reassignment service
    - `POST /reassignments`: lock asset, require Assigned, active and different employee, close old assignment, create new one with shared `reassignment_group_id` and `reassigned_from_assignment_id`, return event ordered before assignment event, one audit entry, full rollback on failure.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10_

  - [x] 10.8 Write property test for reassignment
    - **Property 6: Reassignment preserves history**
    - Assignment and return counts each grow by one; old assignment fields unchanged except `returned_at`; both events present with return first; concurrent reassignments allow exactly one.
    - **Validates: Requirements 6.1, 6.5, 6.6, 6.7, 6.9**

  - [x] 10.9 Implement the asset status endpoint and bulk update
    - `POST /assets/:id/status` using the state machine (`ILLEGAL_STATUS_TRANSITION`, `RETURN_REQUIRED_FIRST` for assigned assets, trimmed reason required for Lost and Retired), `POST /assets/bulk-update` (1-200 assets, per-asset rejection with tag and reason), history and audit in the same transaction.
    - _Requirements: 3.16, 3.17, 11.2, 11.3, 11.4, 11.5, 11.6_

  - [x] 10.10 Write property test for required reasons
    - **Property 8: Reason required**
    - Any asset reaching Lost or Retired has a non-empty trimmed `status_reason`; whitespace reasons are rejected and leave the asset unchanged.
    - **Validates: Requirements 11.4, 11.5**

  - [x] 10.11 Implement employee status change with exit handling
    - `POST /employees/:id/status` and `POST /assignments/:id/exit-flag`: require every open assignment to be returned, flagged `return_pending` or marked `lost` (reason 1-500), else 422 `ASSETS_UNRESOLVED` with tags; one transaction; flagged assignments stay open and Assigned.
    - Reject assignment to Inactive or Resigned employees.
    - _Requirements: 2.10, 2.11, 2.12, 2.13, 2.14, 2.15, 4.10_

  - [x] 10.12 Write property test for inactive employees
    - **Property 9: Inactive employees**
    - No assignment is created for non-active employees; status change with unresolved assets is rejected and leaves status and assignments unchanged.
    - **Validates: Requirements 2.10, 2.11, 2.12, 4.10**

  - [x] 10.13 Implement PDF receipts
    - `pdfkit` handover and return receipts (`/assignments/:id/receipt.pdf`, `/returns/:id/receipt.pdf`) with employee, tags, dates, condition and acknowledgement; generated within 5 seconds.
    - _Requirements: 4.8, 5.12_

  - [x] 10.14 Build lifecycle screens
    - Assignment form (multi-picker showing only Available assets, `SignaturePad`, typed-name option), reachable from the employee and asset detail pages; return form with condition and damage details; reassignment dialog; resignation dialog asking returned, return pending or lost per asset; receipt download buttons; confirmation dialogs; handling of `ASSET_NOT_AVAILABLE` by refreshing the picker.
    - _Requirements: 4.2, 4.9, 5.1, 6.1, 2.11, 15.7_

- [x] 11. Checkpoint - Phase 2 complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Office stock
  - [x] 12.1 Write the Phase 3 migrations
    - Tables: `notifications`, `notification_states`, `import_batches`, `approval_requests`; indexes for report and filter columns (status, category, location, warranty expiry, assignment by employee and asset, history by asset).
    - _Requirements: 9.8, 10.1, 10.5, 11.9_

  - [x] 12.2 Implement the stock service
    - Counts per category and office location by status (Retired excluded from available), filters by category, office and storage location, reserve (Available only, intended employee or name 1-100), release (409 if closed), move (422 if same location, previous and new location recorded), permission 403s, history and audit in the same transaction.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12_

  - [x] 12.3 Build the office stock screens
    - Stock summary by zone, category and location with filters; reserve, release and move dialogs; permission gating.
    - _Requirements: 7.1, 7.2, 7.3, 7.7, 7.9, 12.7_

  - [x] 12.4 Write integration tests for stock
    - Counts and filters, reserve then assign rejected with status staying Reserved, release, move, same-location rejection, 403 for unauthorized roles.
    - _Requirements: 7.1, 7.3, 7.6, 7.7, 7.10, 7.11, 18.3_

- [x] 13. Reports
  - [x] 13.1 Build the report framework
    - `ReportDefinition` registry, `GET /reports`, `GET /reports/:key/preview` (page size 1-100, default 50, with total) and `GET /reports/:key/export`, ExcelJS builder with title block (name, filters or "None", generation time), bold filled frozen header, auto-filter, widths up to 60, `DD-MMM-YYYY` dates, currency format per settings, summary sheet, empty-result handling, row cap.
    - _Requirements: 9.2, 9.3, 9.4, 9.5, 9.6_

  - [x] 13.2 Implement the 16 report definitions
    - Complete Asset Inventory, Available Stock, Assigned Assets, Employee-wise Asset, Asset Assignment History, Asset Return History, Asset Reassignment History, Category-wise Asset, Vendor-wise Purchase, Purchase History, Warranty Expiry, Damaged and Repair Assets, Lost and Retired Assets, Department-wise Asset, Monthly Asset Purchase, Employee Exit / Pending Asset Return.
    - Each has a filter schema, columns, optional summary, and includes Retired assets unless filtered by status.
    - _Requirements: 9.1, 9.5, 11.8, 2.13_

  - [x] 13.3 Write property test for report integrity
    - **Property 17: Report integrity**
    - For each of the 16 reports and random filters: the export opens as valid xlsx with declared headers, and its row count equals the preview total.
    - **Validates: Requirements 9.3, 9.5, 18.4**

  - [x] 13.4 Build the reports screens
    - Report list, filter form per report, preview table, export button, empty state.
    - _Requirements: 9.2, 9.3, 9.6, 15.11_

- [x] 14. Excel import
  - [x] 14.1 Implement the importer
    - Template download for assets and employees (dropdowns for fixed-value columns, sample row, instructions sheet).
    - Preview: .xlsx only, max 5 MB and 5000 rows, row-level errors (row, column, reason), duplicate serials in file and against DB (case-insensitive, error on later row), writes only an `import_batches` row with 1 hour expiry.
    - Commit: `all_or_nothing` or `valid_only`, revalidate in the transaction, allocate tags, history and audit, 410 `BATCH_EXPIRED`, reject re-commit, report saved count and skipped rows.
    - Employee bulk import reuses employee validation.
    - _Requirements: 9.7, 9.8, 9.9, 9.10, 9.11, 9.12, 9.13, 9.14, 2.16_

  - [x] 14.2 Write property test for import preview
    - **Property 13: Import preview is side-effect free**
    - Preview leaves `assets` and `asset_id_counters` unchanged; any generated sheet with a duplicated serial yields an error on the later row; valid-rows-only commit saves exactly the error-free rows.
    - **Validates: Requirements 9.8, 9.9, 9.11, 18.5**

  - [x] 14.3 Build the import screens
    - File upload, `ImportPreviewTable` with row errors, mode selection, commit result summary, expired and already-committed messages.
    - _Requirements: 9.7, 9.8, 9.10, 9.11, 9.12, 9.14_

- [x] 15. Notifications
  - [x] 15.1 Implement notification computation and scheduler
    - Seven types with thresholds from settings (warranty days 1-365 default 30, low stock 0-1000 default 2), deduplicated by `dedupe_key`, resolve when the condition clears, keep per-user state on recompute.
    - Run every 15 minutes and within 60 seconds after committed changes to assets, assignments, employees, categories or settings (in-process change notifier fired after commit); on failure keep existing notifications, log, retry next run.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.6, 10.7, 10.8_

  - [x] 15.2 Implement the notifications API
    - List unresolved notifications per user, mark read and dismiss per user, 404 for unknown or resolved ids.
    - _Requirements: 10.4, 10.5, 10.9_

  - [x] 15.3 Build the notification UI
    - Bell with unread count in the topbar, dashboard notifications panel, read and dismiss actions.
    - _Requirements: 14.7, 10.5_

  - [x] 15.4 Write integration tests for notifications
    - Each of the seven types, threshold settings, resolve on change, no duplicates on recompute, per-user state, failure keeps state.
    - _Requirements: 10.1, 10.4, 10.5, 10.7, 10.8_

- [x] 16. Checkpoint - Phase 3 complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 17. Role-based access control
  - [x] 17.1 Finalize permissions and implement user management
    - Fixed permission matrix for Super_Admin, IT_Admin, IT_Manager, Viewer as specified; apply `requirePermission` to every route; denial logged; users API (create, edit, deactivate, role change, admin password reset) with audit entries without passwords; block removing the last active Super_Admin; no role editing endpoints.
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.8, 12.10, 12.11, 12.12_

  - [x] 17.2 Build user management and permission gating
    - User Management page (Super_Admin only), role assignment, deactivate, reset password; hide or disable controls and sidebar items the role lacks.
    - _Requirements: 12.7, 12.8, 15.1_

  - [x] 17.3 Write property test for RBAC
    - **Property 16: RBAC**
    - For every registered route and each of the four roles, access is granted iff the role's permission set holds the route's key; role change applies to the next request on an existing session.
    - **Validates: Requirements 12.6, 12.12, 18.6**

- [x] 18. Audit logs
  - [x] 18.1 Implement the audit log API
    - List with filters (user, action, record type, date range with validation), newest first, default 25 and max 100, entry detail with previous and new values, `.xlsx` export up to 50,000 rows (reject larger), permission checks.
    - _Requirements: 13.6, 13.7, 13.9, 13.10, 13.11_

  - [x] 18.2 Build the audit log screens
    - Filterable list and entry detail with a diff view marking fields added, removed or changed; export button.
    - _Requirements: 13.6, 13.8, 13.9_

  - [x] 18.3 Write property test for atomic audit
    - **Property 11: Atomic audit**
    - Every successful mutation writes the expected audit rows; failures (including an injected audit-write failure) leave neither the mutation nor audit rows.
    - **Validates: Requirements 13.1, 13.4, 13.5**

- [x] 19. Settings, approvals, search and advanced filtering
  - [x] 19.1 Implement settings and the approval workflow
    - Typed settings API (currency, timezone, thresholds, approval toggle, session timeouts) with audit; when enabled, retire, lost and bulk update by IT_Manager become pending `approval_requests` until a different user with approval permission approves; submitter cannot approve.
    - _Requirements: 11.9, 12.4, 13.2, 10.2, 10.3_

  - [x] 19.2 Implement global search
    - `GET /search?q=` returning up to 10 results each for assets, employees and vendors (min 2 characters), using lowercase-indexed ILIKE.
    - _Requirements: 15.2_

  - [x] 19.3 Build settings and approval screens
    - Settings page and pending approvals list with approve and reject.
    - _Requirements: 11.9, 15.1_

  - [x] 19.4 Build global search and advanced filter components
    - Topbar `GlobalSearch` (500 ms debounce, grouped results, no-results and error states keeping the text) and a reusable `FilterBar` with server-side filters wired into employee, asset, assignment, vendor, purchase and stock lists.
    - _Requirements: 15.2, 15.3, 15.4, 15.5, 3.7, 2.5_

  - [x] 19.5 Finish responsive layout, dark mode and accessibility
    - Dark mode persisted per browser, no horizontal scrolling or clipping at 1280, 768 and 375 px, field-adjacent validation messages that preserve input, unified empty and loading states across pages.
    - _Requirements: 15.9, 15.12, 15.13, 15.14_

- [x] 20. Security hardening
  - [x] 20.1 Review and harden the security controls
    - Confirm CSP, `X-Content-Type-Options` and clickjacking header on all responses including errors; rate limits and 429 bodies; startup env validation timing; log redaction; sort whitelists and parameterized SQL everywhere; production error responses without stack, path or SQL; `itam_app` privileges.
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.8, 17.9, 17.10, 13.3_

  - [x] 20.2 Write security tests
    - Headers on 200, 404 and 500 responses, rate-limit 429 with retry-after, invalid env exit, redaction, non-whitelisted sort handling, deadlock retry returning 503 after 3 attempts.
    - _Requirements: 17.3, 17.4, 17.5, 17.8, 17.9, 17.10, 17.11_

- [x] 21. Automated tests and release gate
  - [x] 21.1 Write the end-to-end API acceptance test
    - Sequence: create Employee, create Purchase with Assets, Assign, duplicate Assign (rejected), Return, Reassign, export a Report, check Audit_Log; assert statuses per the state machine and a matching audit entry per business step. Also cover import commit, resignation with open assignments, and asset tag non-reuse after retirement.
    - _Requirements: 18.1, 18.7, 18.8, 18.9_

  - [x] 21.2 Write the Playwright smoke test
    - Login, create employee, create purchase with assets, assign, duplicate attempt rejected, return, report download; screenshots at 1280, 768 and 375 px.
    - _Requirements: 15.14, 18.8_

  - [x] 21.3 Add release gate scripts
    - `npm run verify` in both projects: type-check, lint, build, full test run with printed passed and failed counts, non-zero exit on any type error or failed test.
    - _Requirements: 18.10, 18.11_

- [x] 22. Deployment preparation
  - [x] 22.1 Add `.env.example` files and admin setup flow
    - `backend/.env.example` and `frontend/.env.example` listing every variable validated by `config/env.ts` (database URL, session secrets and timeouts, allowed origins, SMTP, storage driver and S3 settings, file size limits, report row cap, currency, timezone) with comments; wire `create-admin` and `db-setup` into npm scripts.
    - _Requirements: 17.8, 12.9_

  - [x] 22.2 Implement backup and restore scripts
    - Scheduled backup (at least every 24 hours) using the `pg_dump` binary bundled with embedded-postgres or the system binary, 30-day retention pruning, and a restore script.
    - _Requirements: 17.12_

  - [x] 22.3 Write a backup and restore test
    - Back up an embedded-postgres database, restore into a new database, and compare row counts of key tables.
    - _Requirements: 17.12_

  - [x] 22.4 Add container deployment files
    - Dockerfiles for backend and frontend (nginx), `docker-compose.yml` with postgres, backend, frontend and backup services. Files only; Docker is not available on the dev machine, so they are not run here.
    - _Requirements: 17.12_

  - [x] 22.5 Write deployment and operations documentation
    - `docs/DEPLOYMENT.md` and root `README.md`: local setup with embedded-postgres, env variables, first admin creation, migrations, backup and restore procedure, running tests and the release gate.
    - _Requirements: 17.12, 18.10, 18.11_

- [x] 23. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Requirement 18 expects the tests, so run them before release.
- Each task references granular requirement clauses for traceability. Requirements 15.x UI items are covered in the frontend task of each module.
- Routers are auto-registered by the module loader from task 1.1, and frontend routes by a route registry from task 1.3, so tasks in the same wave do not edit shared router files.
- Property tests use `fast-check` with Vitest against real PostgreSQL from `embedded-postgres`. Properties 1-17 each have exactly one sub-task.
- This workflow only produces planning artifacts. Begin implementation by opening this file and choosing "Start task" on a task.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3", "2.4", "3.1"] },
    { "id": 5, "tasks": ["3.2", "3.3", "4.1"] },
    { "id": 6, "tasks": ["3.4", "3.5", "4.2", "5.1"] },
    { "id": 7, "tasks": ["5.2", "5.3", "6.1"] },
    { "id": 8, "tasks": ["6.2", "6.3", "7.1"] },
    { "id": 9, "tasks": ["7.2", "7.3", "9.1"] },
    { "id": 10, "tasks": ["9.2", "9.3", "10.1", "10.5"] },
    { "id": 11, "tasks": ["9.4", "10.2", "10.3", "10.4", "10.6", "10.7", "10.9"] },
    { "id": 12, "tasks": ["9.5", "9.6", "10.8", "10.10", "10.11", "12.1", "12.2", "13.1"] },
    { "id": 13, "tasks": ["10.12", "10.13", "12.3", "12.4", "13.2", "14.1", "15.1"] },
    { "id": 14, "tasks": ["10.14", "13.3", "13.4", "14.2", "14.3", "15.2", "17.1", "18.1", "19.1", "19.2"] },
    { "id": 15, "tasks": ["15.3", "15.4", "17.2", "18.2", "18.3", "19.3", "19.4"] },
    { "id": 16, "tasks": ["17.3", "19.5", "20.1", "21.3", "22.2"] },
    { "id": 17, "tasks": ["20.2", "21.1", "21.2", "22.1", "22.3", "22.4"] },
    { "id": 18, "tasks": ["22.5"] }
  ]
}
```
