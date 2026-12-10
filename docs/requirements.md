# ITAM Requirements (authoritative spec)

## 1. Summary
Build a production-ready IT Asset Management System (ITAM) for an IT technology company. IT Admins and management use it to maintain, track, assign, retrieve and manage all IT assets across their lifecycle. It must show: assets owned; stock available; which employees hold assets; returned assets; damaged, lost, under-repair and retired assets; when and where assets were purchased; invoices and vendor details; complete assignment and return history; ownership and movement history. It must be easy to use, scalable, secure and easy to update.

The goal is a fully functional end-to-end system with a REAL PostgreSQL database and real business logic. It is not a static dashboard or prototype. Every button, form, filter, assignment, return, report and upload must work. No critical workflow may use mock or hardcoded data. Dashboard statistics are computed from DB records.

### Assumptions
- The original brief was truncated in section I (Excel functionality, "Include meaningfu..."). It is completed as: exports include meaningful column headers, summary totals, an applied-filters block, and date/status filters (see R-REP).
- "Reserved" is an asset status in addition to the brief's Available/Assigned/Under Repair/Lost/Retired (required by Office Stock).
- Single tenant, single company. Currency default INR.
- "Purchased" in the lifecycle is the creation event; a newly created asset always starts as Available.

## 2. Stack (decided, locked)
- Frontend: React + TypeScript + Vite + Tailwind CSS + shadcn/ui (Radix), TanStack Query, React Router, react-hook-form + zod, Recharts. Responsive (desktop/tablet/mobile), light theme default, optional dark mode.
- Backend: Node.js + Express + TypeScript, REST, OpenAPI/Swagger at `/api/docs`, zod validation, centralized error handler, pino logging, helmet, CORS config, rate limiting, CSRF protection suited to the auth approach.
- PostgreSQL with a migration tool (designer chooses), FKs, constraints, indexes, transactions.
- Auth: email+password (argon2/bcrypt), httpOnly cookie sessions or short-lived JWT+refresh, session expiry, token-based password reset (SMTP via config; dev fallback logs the link), login rate limiting.
- Excel: ExcelJS for exports; ExcelJS/xlsx for imports.
- File storage: abstraction; local-disk private driver default, S3-compatible driver selectable by env; files never served statically, only via authenticated permission-checked endpoints; validate MIME by magic bytes, extension and size limit (PDF/PNG/JPG only); randomized storage names.
- Tests: Vitest or Jest + Supertest against a real PostgreSQL test DB (per docs/ENVIRONMENT.md: `embedded-postgres`; Docker daemon not running, no local Postgres). Frontend component/unit tests for key forms plus a Playwright smoke test if feasible.

## 3. Functional Requirements

### R-CAT Asset categories
1. DB-driven. Admin can add, edit and deactivate categories without code changes.
2. Seed: Laptop (LAP), Mouse (MOU), Keyboard (KEY), Monitor (MON), Headset (HDS), Docking Station (DOC). Each has a code prefix.
3. Each physical asset has a unique auto-generated Asset ID per category (LAP-0001, MOU-0001, ...) from a concurrency-safe per-category counter (counter row locked in a transaction).
4. IDs are never reused, even when the asset is retired.
5. Serial numbers are unique where provided (partial unique index).

### R-DASH Dashboard
1. KPI cards: Total Assets, Total Assets Assigned, Available Assets in Office, Assets Under Repair, Damaged Assets, Retired Assets, Total Employees, Assets Purchased This Month.
2. Charts: distribution by category; assigned vs available; distribution by department; monthly purchases; assignment trends; condition breakdown.
3. Recent activity: recently added assets, recently assigned, recently returned, recently updated employee records.
4. Quick actions: Add New Asset, Add Employee, Assign Asset, Return Asset, Export Reports.
5. Notifications panel.
6. All statistics are DB aggregates computed dynamically.

### R-EMP Employees
1. Fields: Employee ID, Full Name, Work Email, Department (managed departments table), Designation, Location/Office, Joining Date, Contact Number, Status (Active/Inactive/Resigned), optional Profile Photo (upload), Remarks.
2. Add, edit, view; search by name or ID; filter by department and location.
3. Show currently assigned assets, complete assignment history, exit and asset-return status.
4. An employee with active assignments cannot be deleted. Soft-delete/deactivate only.
5. Marking Resigned/Inactive while assets are assigned requires each asset to be returned or explicitly flagged on the assignment as `return_pending` or `lost`. Such items surface in the Employee Exit / Pending Asset Return report and in notifications.
6. Inactive/Resigned employees cannot receive new assignments.
7. Bulk import with row-level validation preview; import template.

### R-AST Assets
1. Basic: Asset ID (auto, unique), Category, Name, Brand, Model, Serial Number, Configuration/Specifications, Description.
2. Purchase: purchase date, price, currency, vendor (name/contact via vendor link), PO number, invoice number, invoice attachment (PDF/image), warranty start and expiry.
3. Inventory: office location, storage location, condition (New/Good/Fair/Damaged), status (Available/Assigned/Reserved/Under Repair/Lost/Retired), remarks.
4. Add, edit, view. Upload invoices and warranty documents (asset_documents).
5. Search by Asset ID, Serial Number, Brand, Model. Filter by category, vendor, purchase date, status, location. Server-side pagination and sorting.
6. Bulk import from Excel with downloadable template; row-level validation errors shown in a preview BEFORE saving; user chooses all-or-nothing or valid-rows-only, clearly shown.
7. Bulk update (status/location/condition for selected rows) respecting lifecycle rules.
8. Full asset history timeline: purchases, assignments, returns, reassignments, repairs, status changes, location moves, documents.

### R-ASG Assignment
1. Assign one or multiple assets to one employee in one transaction, or individually.
2. Form: employee (search by name/ID), assets (multi-select; dropdown shows ONLY Available, non-reserved assets), category, assignment date, assigned by (current user), condition at assignment, accessories included, remarks, optional acknowledgement/signature (typed name or drawn signature image).
3. Prevent double assignment: DB partial unique index on asset_assignments(asset_id) WHERE returned_at IS NULL plus row locking (SELECT ... FOR UPDATE); clear 409 error.
4. Auto-create the assignment record, set asset status Assigned, link to employee, record date and administrator, persist permanently. Maintain complete history.
5. Printable/downloadable PDF handover receipt (pdfkit or pdf-lib; no puppeteer).
6. Assignment is reachable from the employee page and the asset page.

### R-RET Returns
1. Dedicated module. Capture employee, asset, return date, received by, condition at return, accessories returned, missing accessories, damage details, remarks.
2. On return: close the active assignment (set returned_at, never delete); create asset_returns record; clear the active employee link; update condition; set status automatically (Good/New/Fair -> Available; Damaged -> Under Repair, creating an asset_maintenance record, or another allowed option chosen by the admin; Lost -> Lost).
3. Downloadable PDF return receipt.

### R-REA Reassignment
1. Select a currently assigned asset; show current employee; record return from current employee (with condition); select new employee (active only); confirm.
2. One transaction creates the return record and a NEW assignment record linked as a reassignment (reassignment group/parent reference). Both appear in history. Previous assignments are never overwritten. The asset keeps full ownership/movement history.

### R-STK Office Stock
1. Location kinds: Office Available Stock, Assigned to Employee, Under Repair, Reserved Stock, Retired/Disposed. asset_locations table for managed physical office/storage locations.
2. Track available stock by category and by physical location, with real-time counts.
3. Reserve assets for new employees (asset_reservations with optional intended employee/name, reserved_by, release action). Reserved assets cannot be assigned until released.
4. Move assets between office locations (recorded in history and audit). Release reservations.
5. Some assets stay in the office and are never assigned.

### R-VEN Vendors and Purchases
1. Vendor fields: name, contact person, email, phone, address, GST number (optional), website, remarks.
2. Purchases (purchases + purchase_items linking to assets): record purchase with vendor, invoice number, purchase date, PO number, amounts, currency, warranty details, invoice upload. One purchase can create multiple assets at once with auto IDs.
3. View all assets from a vendor. Vendor-wise purchase report.
4. Currency default INR, configurable in settings (supported list configurable). Amounts formatted correctly (Indian grouping for INR).

### R-REP Reports and Excel
1. Dedicated Reports module; all reports downloadable as .xlsx via ExcelJS with professional formatting: styled header, frozen header, auto-filter, column widths, date formats, currency number formats, title block (report name, applied filters, generation date), separate worksheets (e.g. Summary + Detail) where appropriate, meaningful column headers and summary totals.
2. Reports (16): Complete Asset Inventory; Available Stock; Assigned Assets; Employee-wise Asset; Asset Assignment History; Asset Return History; Asset Reassignment History; Category-wise Asset; Vendor-wise Purchase; Purchase History; Warranty Expiry; Damaged and Repair Assets; Lost and Retired Assets; Department-wise Asset; Monthly Asset Purchase; Employee Exit / Pending Asset Return.
3. Each supports export all, filtered export, date ranges, and filters by category/employee/department/location/status where relevant.
4. Excel import templates for assets and employees: data-validation dropdowns, sample row, instructions sheet.
5. Reports page shows an on-screen preview (first N rows) before download.
6. Report-registry design: one definition per report.

### R-NOT Notifications/alerts
1. Dynamic and/or scheduled; with dismissal/read state.
2. Types: warranty expiring within N days (default 30), warranty expired, assets pending return, resigned employees with assets assigned, assets under repair, low available stock per category (threshold), missing asset information (no serial/purchase date/warranty).
3. Thresholds configurable by admins in Settings (application_settings).

### R-LIFE Lifecycle and rules (service layer AND DB constraints)
1. Flow: Purchased -> Available -> Assigned -> Returned -> Available -> Reassigned; plus Reserved, Under Repair, Lost, Retired.
2. Explicit allowed-transition table. Only Available assets can be assigned. One active assignment per asset. Returns close assignments. Reassignment creates a new record.
3. Historical rows are never overwritten or hard-deleted. No hard delete of assets/assignments. Retired assets remain visible in reports.
4. Status updates automatically from transactions. Retire/Lost transitions require a reason and cannot be applied to currently assigned assets without a return first.

### R-RBAC Roles and permissions
1. Super Admin: everything including user management, settings, audit logs.
2. IT Admin: employees, assets, assign/return/reassign, stock, upload invoices, vendors/purchases, reports; NOT user management, settings, audit-log view.
3. IT Manager: read dashboard/inventory/assignments, reports, view audit history; approve sensitive transactions (retire/lost/bulk updates) if the approval-workflow setting is enabled (off by default).
4. Viewer/Management: read-only dashboard, inventory summaries, permitted reports.
5. Tables roles, permissions, role_permissions with permission keys; enforced on every API route via middleware AND reflected in UI (hide/disable).
6. User management UI: create/edit/deactivate users, assign roles, reset password.
7. Seed/CLI script to create the first Super Admin (env-driven or interactive), documented.

### R-AUD Audit logs
1. Append-only audit_logs: user, action type, record type, record id, previous value JSON, new value JSON, timestamp, remarks, IP/user agent.
2. Immutable: DB triggers and/or revoked privileges prevent UPDATE/DELETE; no API for edit/delete.
3. Written in the same transaction as the business change.
4. Covers asset create/update, assignment, return, reassignment, status changes, employee changes, purchase updates, document uploads, user/role/settings changes, stock moves/reservations, logins (optional).
5. Audit UI: filters (user, action, record type, date range), pagination, detail diff view, export.

### R-DB Data model
Normalized tables: users, roles, permissions, role_permissions, sessions, password_reset_tokens, employees, departments, asset_categories, assets, vendors, purchases, purchase_items, asset_assignments, asset_returns, asset_locations, asset_reservations, asset_maintenance, asset_documents, audit_logs, notifications, application_settings, ID counters. FKs, CHECK constraints for enums, indexes on search/filter columns, timestamps, soft-delete/active flags. Migrations plus idempotent seed (roles, permissions, categories, default settings, default departments/locations).

### R-UI UI
1. Sidebar navigation exactly: Dashboard, Employees, Assets, Asset Assignments, Asset Returns, Office Stock, Vendors, Purchases, Reports, Audit Logs, User Management, Settings.
2. Global search (assets, employees, vendors) in the top bar.
3. Data tables with server-side pagination, sorting, advanced filters; clear status badges; confirmation dialogs; toasts; inline form validation; loading skeletons; empty states; responsive tables; collapsible/drawer sidebar on mobile; dark mode toggle; login, forgot/reset password pages; minimal consistent palette.
4. Common operations in few clicks.

## 4. Non-Functional Requirements (security/production)
- Parameterized queries only; API input validation; XSS-safe rendering; security headers (CSP via helmet); CSRF protection; rate limiting (global + stricter auth); session expiry and idle timeout; secure cookies.
- Upload validation; permission-checked downloads (invoices only for permitted roles).
- Env config validated at startup (zod); centralized error handling with no stack leaks in production; structured logging with request IDs; health endpoint; optional Sentry via env DSN; transactional consistency; graceful shutdown.
- Automated DB backup (pg_dump or equivalent, scheduled via cron/Task Scheduler or docker service, with retention); restore procedure documented in docs/.
- Dockerfiles for backend and frontend; docker-compose.yml (postgres, backend, frontend/nginx, optional backup service).
- Works with an empty DB beyond reference seed. Optional demo-data seed clearly separate.
- UI usable at ~1280, 768 and 375 px.

## 5. Deliverables
Working frontend and backend; migrations + schema; seed data; Excel import/export; file uploads; auth/RBAC; tests; README (local dev on Windows and Docker); docs/DEPLOYMENT.md (deployment, backups/restore, env vars); docs/ADMIN_SETUP.md (first Super Admin, roles); `.env.example` for backend and frontend and root; docker-compose.yml; API docs at /api/docs.

## 6. Phases
- Phase 1: scaffolding, migrations, auth, RBAC foundation, dashboard, employees, departments, asset categories, asset inventory (ID generation, locations).
- Phase 2: vendors, purchases, document/invoice uploads with secure retrieval, assignments, returns, reassignment, PDF receipts.
- Phase 3: office stock/reservations/moves, reports + Excel exports, Excel imports with validation preview, notifications.
- Phase 4: finalize RBAC UI, audit logs UI + immutability, advanced filters, security hardening, tests, Docker/deployment docs, backup scripts.

## 7. Acceptance Criteria (verified against the running app with real Postgres)
1. IT Admin can add employees.
2. IT Admin can add assets and record purchase details.
3. Invoices are uploadable and retrievable only by authorized users; unauthorized access is denied.
4. Assets are assignable; assigning an already assigned asset returns 409 (including under concurrent requests).
5. Assigned assets are returnable; returned assets are reassignable; both transactions appear in history.
6. Office-only stock is maintainable (reserve/release/move); a reserved asset cannot be assigned.
7. Complete asset history is available.
8. Dashboard stats match DB records.
9. All 16 reports export valid .xlsx files (headers, rows, worksheets assertable).
10. Excel imports (assets, employees) validate with row-level errors in a preview before saving; duplicate serials are rejected.
11. Role permissions are enforced for each of the four roles.
12. Important operations are audit-logged; UPDATE/DELETE on audit_logs fails.
13. Asset IDs are never reused; inactive/resigned employees cannot receive assets; resignation with assigned assets requires return or return_pending/lost flag.
14. UI works at ~1280, 768 and 375 px widths (browser screenshots).
15. No critical workflow uses mock or hardcoded data.
16. Backend test suite passes against real PostgreSQL covering every item in the test list below; frontend build and typecheck pass.
17. End-to-end run (API script or Playwright): create employee -> create purchase+assets -> assign -> duplicate assign rejected -> return -> reassign -> export a report -> check audit log entries.

### Required automated tests
Create employee; add asset; record purchase; upload invoice (and unauthorized access denied); assign asset; prevent duplicate assignment (including concurrent-request test); return asset; reassign asset; office stock tracking (reserve/release/move; reserved cannot be assigned); update asset condition; Excel report generation (open xlsx, assert headers/rows/worksheets); bulk asset import (valid, invalid rows, duplicate serials); employee resignation with assigned assets; RBAC for each role; audit log creation and immutability; asset ID never reused; inactive employee cannot receive assets.

## 8. Out of Scope
- Multi-tenancy, SSO/LDAP, mobile native apps, barcode/QR scanning hardware, depreciation accounting, procurement approval beyond the optional sensitive-transaction approval flow, email notifications other than password reset, hard-deletion of any business record.
