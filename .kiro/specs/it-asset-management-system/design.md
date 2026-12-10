# Design Document: IT Asset Management System (ITAM)

Sources: `docs/requirements.md` (authoritative requirements), `docs/ENVIRONMENT.md` (Node 21, no Docker daemon, no local Postgres, `embedded-postgres` and Playwright chromium work), and the more detailed `docs/design.md` (schema DDL, migration list, folder layout). This spec design summarizes those decisions and adds the low-level algorithms. Where they differ, `docs/requirements.md` wins.

## Overview

ITAM is a three-tier web application. A React + TypeScript SPA talks to a stateless Express REST API. The API stores everything in PostgreSQL. Business rules live in a backend service layer where each mutation runs in one database transaction. The database repeats the critical invariants (partial unique indexes, CHECK constraints, triggers), so a service bug cannot corrupt data.

Three design rules drive the rest of the document:

1. **One transaction per business action.** Assign, return, reassign, import commit, purchase creation and status changes each write the business rows, the `asset_history` rows and the `audit_logs` rows in a single transaction.
2. **History is append-only.** Assignments and returns are closed, never deleted or overwritten. `audit_logs` and `asset_history` reject UPDATE, DELETE and TRUNCATE through triggers and revoked privileges.
3. **Concurrency is solved in the database.** Double assignment is blocked by a partial unique index plus `SELECT ... FOR UPDATE`. Asset IDs come from a row-locked per-category counter.

Language for all code in this document: TypeScript (the user named React, TypeScript and Node.js).

## Architecture

```mermaid
graph TD
    subgraph Browser
      SPA[React SPA<br/>Vite, Tailwind, shadcn/ui,<br/>TanStack Query, RHF + zod]
    end
    subgraph Backend [Express API - Node 20+]
      MW[Middleware chain<br/>requestId, pino, helmet, CORS, rate limit,<br/>session, CSRF, RBAC, zod validate]
      MOD[Modules<br/>auth, users, employees, assets, vendors,<br/>purchases, assignments, returns, reassignments,<br/>stock, documents, imports, reports,<br/>notifications, dashboard, audit, settings]
      DOM[Domain<br/>state machine, asset ID allocator, money]
      CORE[Shared services<br/>auditService, historyService, withTx]
      REP[Report registry + ExcelJS builder]
      PDF[pdfkit receipts]
      STO[StorageDriver<br/>local disk / S3]
      JOB[Scheduler<br/>notifications, cleanup]
    end
    DB[(PostgreSQL 17<br/>FKs, CHECKs, partial unique indexes,<br/>immutability triggers)]
    FS[(Private file store)]
    SPA -->|HTTPS JSON, cookie session, CSRF header| MW
    MW --> MOD
    MOD --> DOM
    MOD --> CORE
    MOD --> REP
    MOD --> PDF
    MOD --> STO
    JOB --> MOD
    CORE --> DB
    MOD --> DB
    STO --> FS
```

### Request pipeline

`requestId` -> `pino-http` -> `helmet` (CSP) -> `cors` (allowlist) -> global rate limit -> `express.json(1mb)` -> `originCheck` (unsafe methods) -> `session` (load session, user, permission set; sliding idle expiry) -> `csrf` (unsafe methods) -> `requirePermission(key)` -> `validate(zod)` -> service -> `errorHandler`. Login, forgot-password, reset-password and `/api/health` skip `session` and `csrf`.

### Key architectural decisions

| Decision | Choice | Reason |
|---|---|---|
| Data access | `pg` plus hand-written parameterized SQL, no ORM | Schema relies on partial unique indexes, deferred constraint triggers and row locks that ORMs express poorly. |
| Migrations | `node-pg-migrate` with SQL files | Reviewable plain SQL, runs programmatically in test setup. |
| Auth | httpOnly, Secure, SameSite=Lax session cookie holding a random token. DB stores the SHA-256 of the token. | Server-side revocation, idle timeout, no JWT refresh complexity. CSRF token per session sent in `X-CSRF-Token`. |
| Enums | `text` + CHECK | Adding a value is a one-line migration. |
| Stock zones | Derived from `assets.status` through a view | One source of truth for status. |
| Optimistic locking | `version` column on assets, employees, vendors, purchases | Stale edit returns 409 `STALE_VERSION`. |
| Tests | Vitest + Supertest on real Postgres from `embedded-postgres` | Docker daemon unavailable; DB behavior is part of the contract. |

## Sequence Diagrams

### Assign assets (one transaction, concurrency-safe)

```mermaid
sequenceDiagram
    participant UI as SPA
    participant API as AssignmentService
    participant DB as PostgreSQL
    UI->>API: POST /assignments {employeeId, assetIds[], ...}
    API->>DB: BEGIN
    API->>DB: SELECT employee (status must be active)
    API->>DB: SELECT assets WHERE id = ANY($1) ORDER BY id FOR UPDATE
    API->>API: verify each asset status = available
    API->>DB: INSERT asset_assignments (batch_id shared)
    Note over DB: partial unique index (asset_id) WHERE returned_at IS NULL
    API->>DB: UPDATE assets SET status='assigned', assigned_employee_id
    API->>DB: INSERT asset_history, audit_logs
    API->>DB: COMMIT
    DB-->>API: ok or unique_violation 23505
    API-->>UI: 201 {batchId, assignments} or 409 ASSET_NOT_AVAILABLE
```

### Reassignment

```mermaid
sequenceDiagram
    participant UI as SPA
    participant API as ReassignmentService
    participant DB as PostgreSQL
    UI->>API: POST /reassignments {assetId, conditionAtReturn, newEmployeeId, ...}
    API->>DB: BEGIN
    API->>DB: SELECT asset FOR UPDATE (must be assigned)
    API->>DB: SELECT open assignment for asset
    API->>DB: SELECT new employee (active, not same as current)
    API->>DB: UPDATE old assignment SET returned_at
    API->>DB: INSERT asset_returns (reassignment_group_id = G)
    API->>DB: INSERT asset_assignments (reassigned_from = old, group = G)
    API->>DB: UPDATE assets SET assigned_employee_id = new, condition
    API->>DB: INSERT asset_history x2, audit_logs
    API->>DB: COMMIT
    API-->>UI: 201 {returnId, newAssignmentId}
```

### Excel import with preview

```mermaid
sequenceDiagram
    participant UI as SPA
    participant API as ImportService
    participant DB as PostgreSQL
    UI->>API: POST /imports/assets/preview (xlsx)
    API->>API: parse, validate each row (zod + DB lookups)
    API->>DB: INSERT import_batches (rows, errors, summary, expires_at)
    API-->>UI: {batchId, summary, rowErrors[]}
    UI->>API: POST /imports/:batchId/commit {mode: all_or_nothing | valid_only}
    API->>DB: BEGIN, re-validate, allocate tags, INSERT assets, history, audit, COMMIT
    API-->>UI: {created, skipped}
```

## Components and Interfaces

### Backend components

| Component | Responsibility |
|---|---|
| `auth` | Login with lockout, logout, session load, password change, forgot/reset (SMTP, dev fallback logs link). |
| `users`, `roles` | User CRUD, role assignment, deactivate, admin password reset. Role-permission matrix read model. |
| `employees` | CRUD, search/filter, status changes with exit rules, assets view, bulk import. |
| `assets` | CRUD, search/filter/sort, bulk update, history timeline, bulk import, status endpoint. |
| `purchases`, `vendors` | Vendor CRUD, purchase with N assets in one transaction, vendor asset list, invoice upload. |
| `assignments`, `returns`, `reassignments` | Core lifecycle transactions plus PDF receipts. |
| `stock` | Counts by zone/category/location, reserve, release, move. |
| `documents` | Upload, list, permission-checked streaming download, archive. |
| `reports` | Registry of 16 report definitions, JSON preview, xlsx export, import templates. |
| `notifications`, `dashboard` | Computed notifications with per-user read/dismiss state. Dashboard aggregates. |
| `auditLogs` | Read-only list, detail diff, export. |
| `settings`, `approvals` | Typed settings; optional approval workflow for retire, lost and bulk update. |

### Shared interfaces (TypeScript)

```ts
// db/tx.ts
export type Tx = import('pg').PoolClient;
export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>; // retries 40001/40P01 up to 3 times

// audit/auditService.ts  (requires a tx client, so it cannot run outside a transaction)
export interface AuditEntry {
  actor: Actor; action: string; recordType: string; recordId: string;
  previous?: unknown; next?: unknown; remarks?: string;
}
export function recordAudit(tx: Tx, e: AuditEntry): Promise<void>;

// history/historyService.ts
export interface HistoryEntry {
  assetId: string; eventType: AssetEventType; actorId: string; employeeId?: string;
  fromStatus?: AssetStatus; toStatus?: AssetStatus; summary: string; refType?: string; refId?: string; details?: unknown;
}
export function recordHistory(tx: Tx, e: HistoryEntry): Promise<void>;

// storage/StorageDriver.ts
export interface StorageDriver {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<NodeJS.ReadableStream>;
  remove(key: string): Promise<void>;
}

// reports/registry.ts  (one definition per report)
export interface ReportDefinition<F = unknown> {
  key: string; title: string; permission: string;
  filterSchema: z.ZodType<F>;
  query(db: Db, f: F, opts: { limit?: number }): AsyncIterable<Record<string, unknown>>;
  columns: ColumnSpec[];                 // header, key, width, type: text|date|money|int
  summary?(rows: Record<string, unknown>[], f: F): SummaryRow[];
  extraSheets?(db: Db, f: F): Promise<SheetSpec[]>;
}
```

### Frontend components

| Area | Pieces |
|---|---|
| Shell | `AppShell`, `Sidebar` (12 fixed items, permission-filtered, drawer on mobile), `Topbar` with `GlobalSearch`, `NotificationBell`, `ThemeToggle`. |
| Data | `DataTable` (TanStack Table in server mode), `FilterBar`, `StatusBadge`, `EmptyState`, `TableSkeleton`, `ConfirmDialog`, `MoneyText`, `DateText`. |
| Forms | `EmployeePicker`, `AssetMultiPicker` (available only), `SignaturePad`, `FileDropzone`, `ImportPreviewTable`. |
| Auth | `AuthProvider`, `usePermission(key)`, `RequirePermission` route guard and element wrapper. |
| Data layer | `api/client.ts` (credentials, CSRF header, maps error codes to field errors), per-module TanStack Query hooks. |

### REST API surface (prefix `/api`, OpenAPI at `/api/docs`)

| Module | Endpoints |
|---|---|
| auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/change-password`, `POST /auth/forgot-password`, `POST /auth/reset-password` |
| employees | `GET/POST /employees`, `GET/PATCH /employees/:id`, `POST /employees/:id/status`, `GET /employees/:id/assets`, `GET /employees/:id/history` |
| assets | `GET/POST /assets`, `GET/PATCH /assets/:id`, `GET /assets/:id/history`, `POST /assets/:id/status`, `POST /assets/bulk-update` |
| purchases | `GET/POST /purchases`, `GET/PATCH /purchases/:id`, `GET /vendors/:id/assets` |
| lifecycle | `POST /assignments`, `GET /assignments`, `GET /assignments/:id/receipt.pdf`, `POST /returns`, `GET /returns/:id/receipt.pdf`, `POST /reassignments`, `POST /assignments/:id/exit-flag` |
| stock | `GET /stock/summary`, `POST /stock/reserve`, `POST /stock/release`, `POST /stock/move` |
| documents | `POST /assets/:id/documents`, `POST /purchases/:id/documents`, `GET /documents/:id/download`, `POST /documents/:id/archive` |
| imports | `GET /imports/:kind/template`, `POST /imports/:kind/preview`, `POST /imports/:batchId/commit` |
| reports | `GET /reports`, `GET /reports/:key/preview`, `GET /reports/:key/export` |
| other | `GET /dashboard`, `GET /notifications`, `POST /notifications/:id/read\|dismiss`, `GET /audit-logs`, `GET/PATCH /settings`, `/users`, `/roles`, `/categories`, `/departments`, `/locations`, `/vendors`, `/search`, `GET /health` |

All list endpoints take `page`, `pageSize`, `sort`, `order` and filter query params, and return `{ data, page, pageSize, total }`. Errors return `{ error: { code, message, details?, requestId } }`.

## Data Models

Full DDL is in `docs/design.md` section 3. The model, summarized:

```mermaid
erDiagram
    roles ||--o{ users : has
    roles ||--o{ role_permissions : grants
    permissions ||--o{ role_permissions : in
    users ||--o{ sessions : owns
    departments ||--o{ employees : contains
    asset_locations ||--o{ employees : "office of"
    asset_categories ||--o{ assets : classifies
    asset_categories ||--|| asset_id_counters : counts
    vendors ||--o{ purchases : supplies
    purchases ||--o{ purchase_items : lists
    assets ||--o| purchase_items : "bought as"
    employees ||--o{ asset_assignments : receives
    assets ||--o{ asset_assignments : "assigned in"
    asset_assignments ||--o| asset_returns : "closed by"
    assets ||--o{ asset_reservations : reserved
    assets ||--o{ asset_maintenance : repaired
    assets ||--o{ asset_documents : has
    purchases ||--o{ asset_documents : has
    stored_files ||--o{ asset_documents : stores
    assets ||--o{ asset_history : records
    users ||--o{ audit_logs : acts
```

### Core types

```ts
export const ASSET_STATUSES = ['available','assigned','reserved','under_repair','lost','retired'] as const;
export type AssetStatus = typeof ASSET_STATUSES[number];
export type Condition = 'new' | 'good' | 'fair' | 'damaged';
export type EmployeeStatus = 'active' | 'inactive' | 'resigned';

export interface Asset {
  id: string; assetTag: string;            // 'LAP-0001', immutable
  categoryId: string; name: string; brand?: string; model?: string;
  serialNumber?: string;                   // unique (case-insensitive) when present
  specifications?: string; description?: string;
  condition: Condition; status: AssetStatus; statusReason?: string;
  assignedEmployeeId?: string;
  officeLocationId?: string; storageLocationId?: string;
  warrantyStart?: string; warrantyExpiry?: string;   // YYYY-MM-DD
  version: number;
}

export interface AssignmentInput {
  employeeId: string; assetIds: string[]; assignmentDate: string;
  conditionAtAssignment: Condition; accessoriesIncluded?: string; remarks?: string;
  acknowledgement?: { type: 'typed'; name: string } | { type: 'drawn'; imageBase64: string };
}

export interface ReturnInput {
  assignmentId: string; returnedOn: string;
  conditionAtReturn: Condition | 'lost';
  accessoriesReturned?: string; missingAccessories?: string; damageDetails?: string; remarks?: string;
  damagedOutcome?: 'under_repair' | 'available' | 'retired';   // admin choice when damaged
}
```

### Validation rules (selected)

- Employee: unique `lower(employee_code)` and `lower(work_email)`. Resigned/inactive may set `exit_date`.
- Asset: `assigned` iff `assigned_employee_id` is set (CHECK). `lost` and `retired` need a `status_reason` (CHECK). `warranty_expiry >= warranty_start`. Serial unique among all assets, retired included.
- Assignment: one open row per asset (partial unique index). Acknowledgement is typed (name) or drawn (file) or none.
- Return: `damaged` requires `damage_details`. One return per assignment (unique `assignment_id`).
- Files: PDF, PNG, JPG only. MIME from magic bytes must agree with the extension. Max size from env (default 10 MB). Storage name is random.
- Money: `numeric(14,2)`, serialized as decimal strings. Currency is a 3-letter code from the supported list setting.

## Asset State Machine

Allowed transitions (seeded into `asset_status_transitions`, enforced by trigger and by `domain/assetStateMachine.ts`):

| From | To |
|---|---|
| available | assigned, reserved, under_repair, lost, retired |
| assigned | available, under_repair, lost, retired (only through the return flow) |
| reserved | available |
| under_repair | available, lost, retired |
| lost | available, retired |
| retired | none (terminal) |

`POST /assets/:id/status` rejects a currently assigned asset with `422 RETURN_REQUIRED_FIRST`. Lost and retired transitions require a reason. When `approval_workflow_enabled` is true, retire, mark-lost and bulk update create an `approval_requests` row, and a different user with `approvals.decide` executes it.

## Algorithmic Pseudocode

### Asset tag allocation

```ts
async function allocateAssetTags(tx: Tx, categoryId: string, n: number): Promise<string[]> {
  // UPDATE takes a row lock held until commit: concurrent creators in one category serialize,
  // different categories do not contend.
  const { rows: [r] } = await tx.query(
    `UPDATE asset_id_counters c SET last_value = c.last_value + $2
       FROM asset_categories k
      WHERE c.category_id = $1 AND k.id = c.category_id
  RETURNING c.last_value, k.code`, [categoryId, n]);
  if (!r) throw new AppError('CATEGORY_NOT_FOUND', 404);
  const first = r.last_value - n + 1;
  return Array.from({ length: n }, (_, i) => `${r.code}-${String(first + i).padStart(4, '0')}`);
}
```

**Preconditions:** `n >= 1`; category exists and is active; caller holds an open transaction.
**Postconditions:** returns `n` consecutive unused tags; counter only increases; a rollback also rolls the counter back, which is safe because the numbers were never persisted.
**Loop invariants:** none beyond the array build (each element equals `first + i`).

### Assign assets

```ts
async function assign(actor: Actor, input: AssignmentInput): Promise<AssignmentResult> {
  const ids = [...new Set(input.assetIds)];
  return withTx(async (tx) => {
    const emp = await getEmployee(tx, input.employeeId);
    if (!emp) throw new AppError('EMPLOYEE_NOT_FOUND', 404);
    if (emp.status !== 'active') throw new AppError('EMPLOYEE_NOT_ACTIVE', 422);

    // Lock in id order so two overlapping requests cannot deadlock.
    const { rows: assets } = await tx.query(
      `SELECT id, status, condition, asset_tag FROM assets WHERE id = ANY($1) ORDER BY id FOR UPDATE`, [ids]);
    if (assets.length !== ids.length) throw new AppError('ASSET_NOT_FOUND', 404);
    const bad = assets.filter(a => a.status !== 'available');
    if (bad.length) throw new AppError('ASSET_NOT_AVAILABLE', 409, { assets: bad.map(a => a.asset_tag) });

    const batchId = randomUUID();
    for (const a of assets) {
      try {
        await insertAssignment(tx, { ...input, assetId: a.id, batchId, assignedBy: actor.id });
      } catch (e) {
        if (isUniqueViolation(e, 'asg_one_active_per_asset')) throw new AppError('ASSET_NOT_AVAILABLE', 409);
        throw e;
      }
      assertTransition(a.status, 'assigned');
      await tx.query(`UPDATE assets SET status='assigned', assigned_employee_id=$2 WHERE id=$1`, [a.id, emp.id]);
      await recordHistory(tx, { assetId: a.id, eventType: 'assigned', actorId: actor.id, employeeId: emp.id,
                                fromStatus: 'available', toStatus: 'assigned', summary: `Assigned to ${emp.full_name}` });
      await recordAudit(tx, { actor, action: 'assignment.create', recordType: 'asset', recordId: a.id,
                              previous: { status: 'available' }, next: { status: 'assigned', employeeId: emp.id } });
    }
    return { batchId, count: assets.length };
  });
}
```

**Preconditions:** actor has `assignments.create`; `assetIds` non-empty; employee active.
**Postconditions:** every asset has exactly one open assignment, status `assigned`, `assigned_employee_id = employee`; history and audit rows exist; on any error nothing is persisted.
**Loop invariants:** after k iterations, the first k assets are assigned in this transaction and the remaining assets are still locked and `available`.

The deferred constraint trigger `asset_assignment_consistency` checks at commit that `assets.assigned_employee_id` matches the open assignment.

### Return asset

```ts
async function returnAsset(actor: Actor, input: ReturnInput): Promise<ReturnResult> {
  return withTx(async (tx) => {
    const asg = await lockOpenAssignment(tx, input.assignmentId);        // FOR UPDATE; 409 ALREADY_RETURNED if closed
    const asset = await lockAsset(tx, asg.asset_id);
    const target = resolveReturnStatus(input.conditionAtReturn, input.damagedOutcome);
    // new/good/fair -> available; damaged -> under_repair (default) | available | retired; lost -> lost
    if (input.conditionAtReturn === 'damaged' && !input.damageDetails) throw new AppError('DAMAGE_DETAILS_REQUIRED', 422);
    if ((target === 'lost' || target === 'retired') && !input.remarks) throw new AppError('REASON_REQUIRED', 422);

    await tx.query(`UPDATE asset_assignments SET returned_at = now() WHERE id = $1`, [asg.id]);
    const ret = await insertReturn(tx, { ...input, assetId: asset.id, employeeId: asg.employee_id,
                                         receivedBy: actor.id, resultingStatus: target });
    assertTransition('assigned', target);
    await tx.query(
      `UPDATE assets SET status=$2, assigned_employee_id=NULL, condition=$3, status_reason=$4 WHERE id=$1`,
      [asset.id, target, mapCondition(input.conditionAtReturn, asset.condition), reasonFor(target, input)]);
    if (target === 'under_repair') await openMaintenance(tx, { assetId: asset.id, returnId: ret.id, issue: input.damageDetails!, actor });
    await recordHistory(tx, { assetId: asset.id, eventType: 'returned', actorId: actor.id, employeeId: asg.employee_id,
                              fromStatus: 'assigned', toStatus: target, summary: 'Returned' });
    await recordAudit(tx, { actor, action: 'return.create', recordType: 'asset', recordId: asset.id });
    return ret;
  });
}
```

**Preconditions:** assignment is open; reasons supplied when result is `lost` or `retired`.
**Postconditions:** assignment closed (row kept); `asset_returns` row created; asset has no active employee; status follows the condition rule; a maintenance record exists when status is `under_repair`.

### Reassign

```ts
async function reassign(actor: Actor, input: ReassignInput) {
  return withTx(async (tx) => {
    const asset = await lockAsset(tx, input.assetId);
    if (asset.status !== 'assigned') throw new AppError('ASSET_NOT_ASSIGNED', 409);
    const old = await getOpenAssignmentForAsset(tx, asset.id);
    const next = await getEmployee(tx, input.newEmployeeId);
    if (next.status !== 'active') throw new AppError('EMPLOYEE_NOT_ACTIVE', 422);
    if (next.id === old.employee_id) throw new AppError('SAME_EMPLOYEE', 422);
    const group = randomUUID();
    await closeAssignment(tx, old.id);
    const ret = await insertReturn(tx, { ...input.returnPart, assignmentId: old.id, reassignmentGroupId: group,
                                         resultingStatus: 'assigned', receivedBy: actor.id });
    const asg = await insertAssignment(tx, { ...input.assignPart, assetId: asset.id, employeeId: next.id,
                                             reassignedFromAssignmentId: old.id, reassignmentGroupId: group, assignedBy: actor.id });
    await tx.query(`UPDATE assets SET assigned_employee_id=$2, condition=$3 WHERE id=$1`,
                   [asset.id, next.id, input.assignPart.conditionAtAssignment]);
    await recordHistory(tx, { assetId: asset.id, eventType: 'returned',   actorId: actor.id, employeeId: old.employee_id, summary: 'Returned for reassignment' });
    await recordHistory(tx, { assetId: asset.id, eventType: 'reassigned', actorId: actor.id, employeeId: next.id,         summary: 'Reassigned' });
    await recordAudit(tx, { actor, action: 'assignment.reassign', recordType: 'asset', recordId: asset.id });
    return { returnId: ret.id, assignmentId: asg.id };
  });
}
```

**Postconditions:** old assignment closed and kept; new assignment linked via `reassigned_from_assignment_id` and shared `reassignment_group_id`; asset status stays `assigned`; both events appear in the timeline.

### Employee status change (resignation rule)

```ts
async function setEmployeeStatus(actor: Actor, id: string, input: { status: EmployeeStatus; exitDate?: string;
    resolutions?: { assignmentId: string; action: 'returned' | 'return_pending' | 'lost' }[] }) {
  return withTx(async (tx) => {
    const emp = await lockEmployee(tx, id);
    if (input.status !== 'active') {
      const open = await listOpenAssignments(tx, id);
      const unresolved = open.filter(a => !a.exit_flag && !resolvedInRequest(a, input.resolutions));
      if (unresolved.length) throw new AppError('ASSETS_UNRESOLVED', 422, { assets: unresolved.map(a => a.asset_tag) });
      for (const r of input.resolutions ?? []) {
        if (r.action === 'lost') await markAssignmentLost(tx, actor, r.assignmentId);          // closes it, asset -> lost (reason required)
        if (r.action === 'return_pending') await flagReturnPending(tx, actor, r.assignmentId); // sets exit_flag, keeps assigned
        // 'returned' means the caller already ran POST /returns earlier in the same dialog
      }
    }
    await updateEmployeeStatus(tx, emp, input);
    await recordAudit(tx, { actor, action: 'employee.status', recordType: 'employee', recordId: id,
                            previous: { status: emp.status }, next: { status: input.status } });
  });
}
```

**Preconditions:** every open assignment is either returned, flagged `return_pending`, or marked `lost`.
**Postconditions:** employee status updated; flagged assets appear in the Employee Exit / Pending Asset Return report and notifications; new assignments to this employee are rejected.

### Reserve and release

```ts
async function reserve(actor: Actor, i: { assetId: string; intendedEmployeeId?: string; intendedName?: string; notes?: string }) {
  return withTx(async (tx) => {
    const a = await lockAsset(tx, i.assetId);
    if (a.status !== 'available') throw new AppError('ASSET_NOT_AVAILABLE', 409);
    await tx.query(`INSERT INTO asset_reservations (asset_id, reserved_by, intended_employee_id, intended_name, notes) VALUES ($1,$2,$3,$4,$5)`,
                   [a.id, actor.id, i.intendedEmployeeId ?? null, i.intendedName ?? null, i.notes ?? null]);
    await tx.query(`UPDATE assets SET status='reserved' WHERE id=$1`, [a.id]);
    await recordHistory(tx, { assetId: a.id, eventType: 'reserved', actorId: actor.id, fromStatus: 'available', toStatus: 'reserved', summary: 'Reserved' });
  });
}
// release: close open reservation (released_at, released_by), status reserved -> available, history 'released'
```

Reserved assets are excluded from the assignment picker and rejected by `assign` because their status is not `available`.

### Role-permission check

```ts
export function requirePermission(key: PermissionKey): RequestHandler {
  return (req, _res, next) =>
    req.auth?.permissions.has(key) ? next() : next(new AppError('FORBIDDEN', 403));
}
```

**Postconditions:** unauthenticated requests get 401 earlier in the chain; missing permission gets 403 and no service code runs. The frontend hides or disables controls using the same keys from `/auth/me`.

### Import validation and commit

```ts
async function previewAssetImport(file: Buffer, actor: Actor): Promise<ImportPreview> {
  const rows = await parseSheet(file, ASSET_IMPORT_COLUMNS);        // ExcelJS, max 5000 rows
  const errors: RowError[] = [];
  const seenSerials = new Map<string, number>();
  const knownSerials = await existingSerials(db, rows.map(r => r.serial));
  rows.forEach((r, idx) => {
    const parsed = assetRowSchema.safeParse(r);
    if (!parsed.success) parsed.error.issues.forEach(i => errors.push({ row: idx + 2, field: i.path.join('.'), message: i.message }));
    const s = r.serial?.trim().toLowerCase();
    if (s) {
      if (knownSerials.has(s)) errors.push({ row: idx + 2, field: 'serial', message: 'Serial already exists' });
      else if (seenSerials.has(s)) errors.push({ row: idx + 2, field: 'serial', message: `Duplicate of row ${seenSerials.get(s)}` });
      else seenSerials.set(s, idx + 2);
    }
  });
  return storeBatch(db, { kind: 'assets', rows, errors, uploadedBy: actor.id });   // expires after 1 hour
}
// commit(mode): re-run validation inside the transaction;
//   all_or_nothing -> abort if any error; valid_only -> insert rows without errors, report skipped rows.
```

**Loop invariants:** every serial seen so far in the file is in `seenSerials` with its first row number.
**Postconditions:** preview writes nothing to `assets`; commit allocates tags per category in one pass and records `imported` history plus an audit entry.

### Report generation

```ts
async function exportReport(def: ReportDefinition, filters: unknown, actor: Actor): Promise<Buffer> {
  const f = def.filterSchema.parse(filters);
  const wb = new ExcelJS.Workbook();
  const detail = wb.addWorksheet('Detail');
  writeTitleBlock(detail, { title: def.title, filters: f, generatedAt: new Date(), generatedBy: actor.email });
  writeHeader(detail, def.columns);               // styled, frozen, autofilter, widths, date and currency formats
  const rows: Record<string, unknown>[] = [];
  for await (const row of def.query(db, f, {})) { detail.addRow(toCells(def.columns, row)); rows.push(row); }
  if (def.summary) writeSummarySheet(wb.addWorksheet('Summary'), def.summary(rows, f));
  for (const s of (await def.extraSheets?.(db, f)) ?? []) writeSheet(wb, s);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
```

The 16 reports are separate `ReportDefinition` modules registered in `reports/registry.ts`. Preview calls the same `query` with `limit: N`.

### Notification computation

A scheduled job (default every 15 minutes, also run after relevant mutations) computes the seven notification types from SQL aggregates using thresholds from `application_settings`. Each notification has a `dedupe_key` such as `warranty_expiring:<assetId>` and is upserted. Conditions that no longer hold set `resolved_at`. Read and dismiss state is per user in `notification_states`.

### Dashboard aggregates

Every KPI and chart is one SQL aggregate (for example `SELECT status, count(*) FROM assets GROUP BY status`). "This month" and "today" use the `app_timezone` setting. Assignment trend groups `asset_assignments.assigned_at` by month for the last 12 months.

## Example Usage

```ts
// Frontend: assign two assets and handle the duplicate-assignment conflict
const assign = useMutation({
  mutationFn: (v: AssignmentInput) => api.post('/assignments', v),
  onSuccess: ({ batchId }) => { toast.success('Assets assigned'); window.open(`/api/assignments/receipt.pdf?batchId=${batchId}`); },
  onError: (e: ApiError) => e.code === 'ASSET_NOT_AVAILABLE'
    ? toast.error(`Already taken: ${e.details.assets.join(', ')}`) : toast.error(e.message),
});

// Backend route wiring
router.post('/assignments',
  requirePermission('assignments.create'),
  validate({ body: assignmentSchema }),
  async (req, res) => res.status(201).json(await assignmentService.assign(req.actor, req.body)));

// End-to-end check (acceptance item 17)
const emp = await api.post('/employees', employeeFixture());
const { assets } = await api.post('/purchases', purchaseFixture({ items: [{ categoryId: lap, name: 'ThinkPad', unitPrice: '85000.00' }] }));
await api.post('/assignments', { employeeId: emp.id, assetIds: [assets[0].id], ... });          // 201
await api.post('/assignments', { employeeId: emp2.id, assetIds: [assets[0].id], ... });         // 409 ASSET_NOT_AVAILABLE
const { id: asgId } = await api.get(`/assignments?assetId=${assets[0].id}&active=true`).then(r => r.data[0]);
await api.post('/returns', { assignmentId: asgId, conditionAtReturn: 'good', ... });            // asset available
await api.post('/assignments', { employeeId: emp2.id, assetIds: [assets[0].id], ... });         // 201
const xlsx = await api.get('/reports/assigned-assets/export');                                  // valid workbook
const logs = await api.get('/audit-logs?recordId=' + assets[0].id);                             // assignment, return, assignment
```

## Correctness Properties

For all states reachable through the API:

### Property 1: Unique tag

`asset_tag` values are unique, and a tag is never reissued, even after the asset is retired.

**Validates: Requirements 1.4, 1.5, 1.6, 1.7**

### Property 2: Single active assignment

For every asset, `count(assignments WHERE returned_at IS NULL) <= 1`. This holds under concurrent requests: with N parallel assign requests for one asset, exactly one returns 201 and the others return 409.

**Validates: Requirements 4.3, 4.4**

### Property 3: Status/employee consistency

`status = 'assigned'` iff `assigned_employee_id` is not null iff exactly one open assignment exists, and the employee matches.

**Validates: Requirements 4.5, 5.10**

### Property 4: Only available assets can be assigned

Assign on an asset in any other status (including `reserved`) fails with 409 and changes nothing.

**Validates: Requirements 4.3, 7.6**

### Property 5: Return closes, never deletes

After a return, the assignment row still exists with `returned_at` set, and exactly one `asset_returns` row references it.

**Validates: Requirements 5.1, 5.2, 5.3**

### Property 6: Reassignment preserves history

After reassign, row counts of assignments and returns each grow by one, and the old assignment's fields are unchanged except `returned_at`.

**Validates: Requirements 6.1, 6.5, 6.6, 6.7**

### Property 7: State machine closure

Every status change in `asset_history` is a pair in the allowed-transition table; `retired` has no outgoing transition.

**Validates: Requirements 11.1, 11.2, 11.3**

### Property 8: Reason required

`lost` and `retired` assets always have a non-empty `status_reason`.

**Validates: Requirements 11.4, 11.5**

### Property 9: Inactive employees

No assignment is created for an employee whose status is not `active`. An employee with open assignments cannot become inactive or resigned unless each is returned, flagged `return_pending`, or marked `lost`.

**Validates: Requirements 2.10, 2.11, 2.12, 4.10**

### Property 10: Append-only audit

`UPDATE`, `DELETE` and `TRUNCATE` on `audit_logs` and `asset_history` fail, including for the application DB role.

**Validates: Requirements 13.3, 11.7**

### Property 11: Atomic audit

For every successful mutation there is at least one audit row, and for every failed mutation none (same transaction).

**Validates: Requirements 13.1, 13.4, 13.5**

### Property 12: Serial uniqueness

No two assets share a serial number (case-insensitive) when present. Import preview flags duplicates inside the file and against the database.

**Validates: Requirements 1.9, 9.9**

### Property 13: Import preview is side-effect free

Previewing a file leaves `assets` and `asset_id_counters` unchanged.

**Validates: Requirements 9.8**

### Property 14: Dashboard fidelity

Each KPI equals the corresponding count from a direct SQL query on the same data.

**Validates: Requirements 14.8, 18.9**

### Property 15: File access

A document download succeeds only for an authenticated user whose role has the document permission. Stored files are never reachable by a static path.

**Validates: Requirements 17.6, 17.7**

### Property 16: RBAC

For every route and each of the four roles, access is granted iff the role's permission set contains the route's key.

**Validates: Requirements 12.6**

### Property 17: Report integrity

Each of the 16 exports opens as valid xlsx with the declared headers and a row count equal to the filtered query count.

**Validates: Requirements 9.3, 9.5, 18.4**


## Error Handling

`AppError(code, status, details?)` is the only thrown application error. The centralized handler maps it to `{ error: { code, message, details, requestId } }`, maps Postgres errors (23505 unique, 23503 FK, 23514 check, `P0001 ILLEGAL_STATUS_TRANSITION`) to 409 or 422 with stable codes, and returns a generic 500 without stack in production.

| Scenario | Condition | Response | Recovery |
|---|---|---|---|
| Duplicate assignment | Asset not `available` or unique-index violation | 409 `ASSET_NOT_AVAILABLE` with tags | UI refreshes the asset picker. |
| Stale edit | Client `version` differs | 409 `STALE_VERSION` | UI reloads the record and offers to reapply. |
| Illegal transition | Pair not in transition table | 409 `ILLEGAL_STATUS_TRANSITION` | None; user picks a valid action. |
| Assigned asset retire or lost | Direct status call on `assigned` | 422 `RETURN_REQUIRED_FIRST` | UI links to the return form. |
| Employee has assets at exit | Unresolved open assignments | 422 `ASSETS_UNRESOLVED` with tags | Exit dialog asks per asset: returned, return pending, lost. |
| Inactive employee | Assign to non-active | 422 `EMPLOYEE_NOT_ACTIVE` | Reactivate or choose another employee. |
| Upload rejected | Wrong magic bytes, extension, or size | 415 or 413 `INVALID_FILE` | User uploads a valid PDF, PNG or JPG. |
| Import row errors | Row validation failures | Preview lists row, field and message; commit blocked in all-or-nothing mode | User fixes the file or selects valid-rows-only. |
| Expired import batch | Commit after expiry | 410 `BATCH_EXPIRED` | Re-upload. |
| Auth failure | Bad credentials, locked, expired session | 401 with generic message, 429 on rate limit | Retry after lockout window; login again. |
| Deadlock or serialization | Postgres 40001 or 40P01 | `withTx` retries up to 3 times, then 503 | Client may retry. |
| Dependency failure | SMTP or storage unavailable | Password reset logs link in dev; upload returns 503 with no DB rows left behind | Retry; the DB insert for a file happens after the storage write succeeds, and an orphan file is removed on failure. |

## Testing Strategy

### Unit tests
- `assetStateMachine`: every pair in a 6x6 grid against the expected table. Parity with the DB table.
- `allocateAssetTags`, `resolveReturnStatus`, money formatting (Indian grouping), search escaping, sort-column whitelist.
- Frontend: Vitest + React Testing Library for the employee, asset, assignment, return forms (validation messages, disabled states by permission).

### Integration tests (Vitest + Supertest, real PostgreSQL)
Global setup starts `embedded-postgres` (persistent false, temp dir, free port), runs `db-setup` (roles, migrations, grants, seed). Tests use truncate-and-reseed helpers on non-audit tables and unique fixtures for audit tables. Required coverage (from requirements section 7): create employee; add asset; record purchase; upload invoice and unauthorized denial; assign; duplicate assignment including a concurrent test; return; reassign; reserve, release, move, reserved not assignable; update condition; every report opens as xlsx with asserted headers, rows, worksheets; bulk import (valid, invalid, duplicate serials); resignation with assets; RBAC for each role; audit creation and immutability; asset ID never reused; inactive employee cannot receive assets.

### Property-based testing
**Library:** `fast-check` with Vitest.
- Random sequences of assign, return, reassign, reserve, release, retire across a small asset pool. After every step the invariants 2, 3, 5, 7 hold.
- Random asset-creation batches in parallel: tags unique and consecutive per category.
- Import validator: any generated sheet with a duplicated serial yields at least one error on the later row.

### End-to-end
A Playwright smoke test runs login, create employee, create purchase with assets, assign, duplicate attempt rejected, return, and report download. Screenshots at 1280, 768 and 375 px widths.

## Performance Considerations

- All list endpoints paginate server-side (default 25, max 200). Sort columns are whitelisted and indexed.
- Indexes cover filters used by the UI: status, category, location, warranty expiry, assignment by employee and asset, history by asset.
- Dashboard runs about ten small aggregates in parallel. Results are cached in memory for a few seconds, never stored.
- Reports stream rows from a cursor and cap exports at a configurable maximum (default 100,000 rows). Imports cap at 5,000 rows.
- Expected scale is tens of thousands of assets, so no search extension is used. `ILIKE` on narrow columns with lowercase indexes is sufficient.

## Security Considerations

- Passwords hashed with argon2id. Login lockout after repeated failures and stricter rate limit on auth routes. Generic login errors.
- Session tokens are 256-bit random, stored hashed, with idle and absolute expiry and revocation on password change. Cookies are httpOnly, Secure in production, SameSite=Lax.
- CSRF: per-session token in a header plus Origin check on unsafe methods.
- All SQL is parameterized. Dynamic sorting uses a whitelist. zod validates every body, query and param. React escapes output. CSP set through helmet.
- Files: magic-byte MIME check, extension match, size cap, random storage keys, private storage, authenticated and permission-checked streaming download with `Content-Disposition` and `X-Content-Type-Options: nosniff`.
- DB: the API connects as `itam_app` with no DDL and only SELECT and INSERT on `audit_logs` and `asset_history`. Migrations use a separate owner role.
- Env validated at startup with zod. Secrets only in env. Logs redact cookies, passwords and tokens. Optional Sentry through DSN.
- Backups: scheduled `pg_dump` (bundled binary from `embedded-postgres` on the dev machine, system binary in Docker) with retention and a documented restore procedure in `docs/DEPLOYMENT.md`.

## Dependencies

| Area | Packages |
|---|---|
| Backend | express, pg, node-pg-migrate, zod, @asteasolutions/zod-to-openapi, swagger-ui-express, pino, pino-http, helmet, cors, express-rate-limit, multer, file-type, exceljs, pdfkit, @node-rs/argon2, nodemailer, @aws-sdk/client-s3 (optional driver), @sentry/node (optional), tsx, typescript |
| Frontend | react, react-dom, vite, tailwindcss, shadcn/ui and Radix, lucide-react, @tanstack/react-query, @tanstack/react-table, react-router-dom, react-hook-form, @hookform/resolvers, zod, recharts, sonner, date-fns, signature_pad |
| Test | vitest, supertest, embedded-postgres (pin a stable 17.x), fast-check, @testing-library/react, playwright |
| Runtime | PostgreSQL 17, Node 20+, optional Docker and docker-compose for deployment (postgres, backend, nginx frontend, backup service) |
