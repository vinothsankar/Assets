# Requirements Document

## Introduction

The IT Asset Management System (ITAM) lets IT administrators and management of an IT company record, track, assign, retrieve and report on all IT assets across their lifecycle. It answers: which assets the company owns, what stock is available, which employees hold which assets, what was returned, damaged, lost, under repair or retired, where and when assets were bought, vendor and invoice details, and the full assignment, return and movement history.

The system is a React + TypeScript single-page application, an Express REST API and a PostgreSQL database. All dashboard figures, reports and lists are computed from database records. This document derives requirements from `design.md` and the original ITAM request (modules A-J: dashboard, employees, assets, assignments, returns, reassignment, office stock, vendors/purchases, reports/Excel import-export, notifications). `docs/requirements.md` remains the authoritative source where details differ.

Assumptions: "Reserved" is an asset status in addition to Available, Assigned, Under Repair, Lost and Retired. The system serves one company. The default currency is INR. A newly purchased asset starts as Available.

## Glossary

- **ITAM**: The IT Asset Management System as a whole.
- **API**: The Express REST backend of ITAM.
- **Web_App**: The React single-page application of ITAM.
- **Database**: The PostgreSQL database of ITAM.
- **Asset**: A physical IT item tracked by ITAM, identified by a unique Asset_Tag.
- **Asset_Tag**: The auto-generated unique identifier of an Asset in the form `<category code>-<4-digit number>`, for example `LAP-0001`.
- **Category**: A managed asset type (for example Laptop) with a code prefix.
- **Asset_Status**: One of Available, Assigned, Reserved, Under_Repair, Lost, Retired.
- **Condition**: One of New, Good, Fair, Damaged.
- **Employee**: A person record that can receive Assets. Employee_Status is Active, Inactive or Resigned.
- **Assignment**: A record that links one Asset to one Employee from an assignment date until a return. An Assignment is open while `returned_at` is empty.
- **Return_Record**: A record of an Asset returned from an Employee.
- **Reassignment**: One transaction that returns an Asset from one Employee and assigns it to another Employee.
- **Exit_Flag**: A marker on an open Assignment that is either `return_pending` or `lost`, set when an Employee leaves with Assets outstanding.
- **Reservation**: A hold on an Available Asset for an intended Employee or name.
- **Vendor**: A supplier of Assets.
- **Purchase**: A record of one purchase from a Vendor that creates one or more Assets.
- **Document**: A stored PDF, PNG or JPG file linked to an Asset or Purchase.
- **Storage_Driver**: The component that stores and retrieves files (local disk or S3-compatible).
- **State_Machine**: The allowed-transition table for Asset_Status.
- **Asset_History**: The append-only timeline of events for an Asset.
- **Audit_Log**: The append-only record of business and administrative actions.
- **Role**: One of Super_Admin, IT_Admin, IT_Manager, Viewer.
- **Permission**: A named key (for example `assignments.create`) granted to Roles.
- **Session**: A server-side authenticated login identified by an httpOnly cookie.
- **Report**: A definition in the report registry that produces a JSON preview and an .xlsx export.
- **Import_Batch**: A stored, expiring result of validating an uploaded Excel file before commit.
- **Notification**: A computed alert with per-user read and dismiss state.
- **Setting**: A typed key-value in `application_settings`.
- **Approval_Workflow**: The optional flow, controlled by a Setting, in which sensitive actions need approval by a second user.
- **Tag_Allocator**: The component that issues Asset_Tags from a row-locked per-category counter.
- **Importer**: The component that parses, validates and commits Excel imports.
- **Exporter**: The component that builds .xlsx report files.
- **Receipt_Generator**: The component that builds PDF handover and return receipts.
- **Scheduler**: The background job runner that recomputes Notifications.
- **Dashboard**: The Web_App page of KPIs, charts, activity and quick actions.

## Requirements

### Requirement 1: Asset Categories and Asset Tags

**User Story:** As an IT admin, I want managed categories and unique asset IDs, so that every physical asset can be identified without code changes when new types appear.

#### Acceptance Criteria

1. THE ITAM SHALL store each Category with a name of 1 to 50 characters that is unique case-insensitively, a code prefix of 2 to 5 uppercase letters A-Z that is unique, and an active flag that defaults to true.
2. WHEN a user with the Permission to manage Categories adds, edits or deactivates a Category, THE API SHALL persist the change and apply it to every subsequent request without a deployment or restart.
3. THE Database SHALL be seeded with the Categories Laptop (LAP), Mouse (MOU), Keyboard (KEY), Monitor (MON), Headset (HDS) and Docking Station (DOC), each active with a counter of 0.
4. WHEN an Asset is created, THE Tag_Allocator SHALL issue an Asset_Tag `<code>-<number>` where number is the Category's row-locked counter incremented by 1 inside the creating transaction and zero-padded to 4 digits (the first being `<code>-0001`), and SHALL roll back the increment if the transaction fails.
5. WHEN n Assets of one Category are created in one transaction (1 <= n <= 500), THE Tag_Allocator SHALL issue n consecutive ascending numbers that have never been issued before.
6. WHEN 2 or more concurrent requests create Assets in the same Category, THE Tag_Allocator SHALL issue no Asset_Tag to more than one Asset and SHALL issue tags to every request that does not fail.
7. THE ITAM SHALL keep every issued Asset_Tag permanently assigned to its Asset, including after Retirement or Category deactivation, and SHALL never reissue it.
8. IF a creation request names a nonexistent Category, THEN THE API SHALL return 404 `CATEGORY_NOT_FOUND`, create no Asset and leave all counters unchanged.
9. IF a serial number equals another Asset's serial number after trimming and case-insensitive comparison, THEN THE API SHALL reject the request with a conflict error identifying the serial number, create or change no Asset and consume no Asset_Tag.
10. IF a Category add or edit has a name or code prefix that violates criterion 1, duplicates an existing one, or changes the code prefix of a Category for which any Asset_Tag has been issued, THEN THE API SHALL reject the request with a validation error identifying the field and leave the Category unchanged.
11. IF an Asset creation names an inactive Category, THEN THE API SHALL reject the request with an error indicating the Category is inactive, create no Asset and leave the counter unchanged.
12. IF issuing tags would push a counter past 9999, THEN THE Tag_Allocator SHALL reject the whole creation request with an error that the tag limit is reached, create no Asset and leave the counter unchanged.

### Requirement 2: Employee Management

**User Story:** As an IT admin, I want to maintain employee records, so that assets can be assigned to and recovered from the right people.

#### Acceptance Criteria

1. THE API SHALL store for each Employee: employee code (required, 1-30 characters), full name (required, 1-150), work email (required, valid, maximum 254), department (required, maximum 100), designation (required, maximum 100), office location (required, maximum 100), joining date (required, valid date), contact number (optional, maximum 20), Employee_Status (Active, Inactive or Resigned, default Active), profile photo (optional PNG or JPG Document up to 2 MB), remarks (optional, maximum 1000) and exit date (optional valid date not earlier than the joining date).
2. IF an Employee create or edit omits a required field or violates criterion 1, THEN THE API SHALL return 422 identifying each invalid field and leave data unchanged.
3. IF an Employee create or edit uses an employee code or work email that matches another Employee case-insensitively, THEN THE API SHALL return 409 and leave data unchanged.
4. WHEN a user searches Employees by name or employee code, THE API SHALL return only Employees whose name or employee code contains the search text, compared case-insensitively.
5. WHEN a user filters Employees by department or location, THE API SHALL return only Employees that match every selected filter.
6. THE API SHALL paginate Employee lists on the server with a default page size of 25 and a maximum page size of 200.
7. WHEN a user opens the Employee detail page, THE Web_App SHALL show the Assets of open Assignments, every Assignment (open and closed) newest first, and the exit date, Employee_Status and Exit_Flag of each open Assignment.
8. WHEN a user deactivates an Employee, THE API SHALL change the Employee_Status to Inactive or Resigned and keep the Employee record.
9. IF a user requests deletion of an Employee, THEN THE API SHALL return 409 `EMPLOYEE_DELETE_NOT_ALLOWED` and leave data unchanged.
10. IF the Employee_Status is Inactive or Resigned, THEN THE API SHALL reject any new Assignment to that Employee with 422 `EMPLOYEE_NOT_ACTIVE`.
11. WHEN a user changes an Employee to Inactive or Resigned and every open Assignment of that Employee is returned, flagged `return_pending` or marked `lost` in the same request, THE API SHALL update the Employee_Status and process each return, flag and lost marking in one transaction.
12. IF at least one open Assignment has no return, no Exit_Flag and no `lost` marking in the request, THEN THE API SHALL return 422 `ASSETS_UNRESOLVED` listing the Asset_Tags and leave the Employee_Status and Assignments unchanged.
13. WHEN an Assignment is flagged `return_pending`, THE API SHALL keep the Asset_Status Assigned and the Assignment open, and include the Assignment in the Employee Exit / Pending Asset Return Report and in Notifications.
14. WHEN an Assignment is marked `lost` during an Employee status change with a reason of 1-500 characters, THE API SHALL set `returned_at`, set the Asset_Status Lost and store the reason as the status reason.
15. IF an Assignment is marked `lost` without a reason, THEN THE API SHALL return 422 identifying the missing reason and change nothing.
16. WHERE an Employee bulk import file is provided, THE Importer SHALL validate every row against criteria 1-3 and return a row-level preview before any Employee is saved.

### Requirement 3: Asset Management

**User Story:** As an IT admin, I want to record and search assets with full details, so that I can see everything the company owns.

#### Acceptance Criteria

1. THE API SHALL store for each Asset: Asset_Tag, Category, name (1-200 characters), brand (0-100), model (0-100), serial number (0-100), specifications (0-2000), description (0-2000), purchase details, office location (0-100), storage location (0-100), Condition, Asset_Status, status reason (0-500), warranty start, warranty expiry and remarks (0-2000).
2. WHEN an authorized user creates an Asset with a valid Category and name, THE API SHALL create it with Asset_Status Available and the supplied Condition, or New when none is supplied.
3. IF an Asset creation omits the Category or name or has values outside the limits of criterion 1, THEN THE API SHALL return a validation error identifying each field, create no Asset and consume no Asset_Tag.
4. WHEN a user edits an Asset with a `version` that differs from the current version, THE API SHALL return 409 `STALE_VERSION` and leave the Asset unchanged.
5. IF the warranty expiry is earlier than the warranty start, THEN THE API SHALL return a validation error on the warranty expiry and leave data unchanged, while equal dates are valid.
6. WHEN a user searches Assets by text of 1-100 characters, THE API SHALL return only Assets whose Asset_Tag, serial number, brand or model contains the text case-insensitively, and an empty list with total 0 when none match.
7. WHEN a user filters Assets by category, vendor, purchase date range, status or location, THE API SHALL return only Assets that match every selected filter, with the purchase date range inclusive.
8. THE API SHALL paginate Asset lists on the server with a default page size of 25 and a maximum page size of 200, and return the total count.
9. IF the requested page size is below 1 or above 200, THEN THE API SHALL return a validation error.
10. WHEN a user sorts an Asset list, THE API SHALL accept only whitelisted sort columns, and otherwise SHALL return a validation error and no data.
11. THE ITAM SHALL keep Asset records permanently and provide no hard-delete API for Assets.
12. WHEN a user requests the history timeline of an existing Asset, THE API SHALL return every purchase, assignment, return, reassignment, repair, status change, location move and document event ordered by timestamp, newest first.
13. IF the requested Asset does not exist, THEN THE API SHALL return 404 and change nothing.
14. WHERE a user uploads an invoice or warranty Document of up to 10 MB, THE API SHALL validate the MIME type by magic bytes and extension and accept only PDF, PNG and JPG.
15. IF a Document exceeds 10 MB or fails validation, THEN THE API SHALL return a validation error identifying the reason and neither store nor link the file.
16. WHEN an authorized user submits a bulk update for 1-200 Assets, THE API SHALL apply the update only to Assets for which the change is a legal State_Machine transition and return the Asset_Tag and reason of each rejected Asset.
17. IF a bulk update selects more than 200 Assets or none, THEN THE API SHALL return a validation error and change nothing.

### Requirement 4: Asset Assignment

**User Story:** As an IT admin, I want to assign one or more assets to an employee in a single action, so that asset custody is recorded accurately and cannot be duplicated.

#### Acceptance Criteria

1. WHEN an authorized user submits 1-50 distinct Asset_Tags and one Active Employee, THE API SHALL create one Assignment per Asset in a single transaction, so that all are created or none.
2. THE Web_App SHALL offer only Assets with Asset_Status Available in the asset selector of the assignment form.
3. IF any named Asset is not Available, THEN THE API SHALL return 409 `ASSET_NOT_AVAILABLE` listing the unavailable Asset_Tags, create no Assignment and change no Asset.
4. WHEN two concurrent requests target the same Asset, THE Database SHALL accept exactly one of them, and THE API SHALL return 409 `ASSET_NOT_AVAILABLE` for the other and leave no partial Assignments.
5. WHEN an Assignment is created, THE API SHALL set the Asset_Status Assigned, link the Employee, leave `returned_at` empty, and record the assignment date (an optional supplied date that is not in the future, defaulting to today) and the creating administrator.
6. WHEN an Assignment is created, THE API SHALL record one Asset_History entry and one Audit_Log entry per Asset in the same transaction.
7. WHERE an acknowledgement is supplied, THE API SHALL accept a typed name of 1-100 characters or a drawn signature PNG of up to 500 KB and store it with the Assignment.
8. WHEN a handover receipt is requested for a completed Assignment, THE Receipt_Generator SHALL produce a downloadable PDF within 5 seconds showing the Employee, each Asset_Tag, the assignment date and the acknowledgement if supplied.
9. THE Web_App SHALL make assignment reachable from both the Employee detail page and the Asset detail page.
10. IF the Employee is Inactive or Resigned, THEN THE API SHALL return 422 `EMPLOYEE_NOT_ACTIVE` and change nothing.
11. IF the request has no Asset_Tags, more than 50, a repeated Asset_Tag, an assignment date in the future, or an acknowledgement that violates criterion 7, THEN THE API SHALL return 422 identifying each invalid field and change nothing.
12. IF an Asset_Tag or the Employee does not exist, THEN THE API SHALL return 404 `ASSET_NOT_FOUND` or `EMPLOYEE_NOT_FOUND` respectively and change nothing.

### Requirement 5: Asset Returns

**User Story:** As an IT admin, I want to record asset returns, so that assets become available again and their condition is tracked accurately.

#### Acceptance Criteria

1. WHEN an authorized user submits a return for an open Assignment, THE API SHALL set `returned_at` to the server time, keep the Assignment row, and accept a return Condition of New, Good, Fair or Damaged, or a lost indication.
2. WHEN a return is recorded, THE API SHALL create exactly one Return_Record linked to the Assignment, storing the return Condition, returning administrator, return date and optional remarks of up to 1000 characters, in the same transaction as the Assignment and Asset updates.
3. IF the Assignment is already closed, THEN THE API SHALL return 409 `ALREADY_RETURNED`, create no Return_Record and leave the Asset unchanged.
4. WHEN the return Condition is New, Good or Fair, THE API SHALL set the Asset_Status Available and the Asset Condition to the returned Condition.
5. WHEN the return Condition is Damaged with damage details of 1-2000 characters, THE API SHALL set the Asset Condition Damaged, set the Asset_Status Under_Repair unless the administrator selects another status permitted by the State_Machine, and create one asset_maintenance record with the details.
6. IF the return Condition is Damaged and the damage details are empty or whitespace, THEN THE API SHALL return 422 `DAMAGE_DETAILS_REQUIRED` and change nothing.
7. IF the return Condition is Damaged and the administrator selects a status that the State_Machine does not allow from Assigned, THEN THE API SHALL return 422 and change nothing.
8. WHEN the Asset is returned as lost with a reason of 1-500 characters, THE API SHALL set the Asset_Status Lost and store the reason.
9. IF the Asset is returned as lost with an empty or whitespace reason, THEN THE API SHALL return 422 and change nothing.
10. WHEN a return is recorded, THE API SHALL clear the Asset's assigned employee link and record an Asset_History entry and an Audit_Log entry in the same transaction.
11. IF any step of a return fails, THEN THE API SHALL roll back, return an error, leave the Assignment open and leave the Asset unchanged.
12. WHEN a return receipt is requested, THE Receipt_Generator SHALL produce a downloadable PDF with the Asset_Tag, Employee, return date and returned Condition.

### Requirement 6: Asset Reassignment

**User Story:** As an IT admin, I want to reassign an asset directly from one employee to another, so that I can transfer custody without losing any history.

#### Acceptance Criteria

1. WHEN an authorized user submits a Reassignment for an Assigned Asset to an Active Employee different from the current one, THE API SHALL in one transaction set `returned_at` on the current Assignment, create a new open Assignment for the new Employee with the Asset_Status remaining Assigned, and record the administrator.
2. IF the new Employee is Inactive or Resigned, THEN THE API SHALL return 422 `EMPLOYEE_NOT_ACTIVE`, leave the current Assignment open and leave the Asset unchanged.
3. IF the new Employee equals the current Employee, THEN THE API SHALL return 422 `SAME_EMPLOYEE`, leave the current Assignment open and leave the Asset unchanged.
4. IF the Employee or Asset does not exist, THEN THE API SHALL return 404 and change nothing.
5. WHEN a Reassignment completes, THE API SHALL give the closed Assignment and the new Assignment the same non-empty reassignment group reference.
6. WHEN a Reassignment completes, THE API SHALL keep every field of the closed Assignment unchanged except `returned_at`.
7. WHEN a Reassignment completes, THE API SHALL record in the same transaction one return event and one assignment event in the Asset_History, with the return ordered before the assignment, and one Audit_Log entry.
8. IF the Asset_Status is not Assigned, THEN THE API SHALL return 409 `ASSET_NOT_ASSIGNED` and change nothing.
9. WHEN two concurrent Reassignments target the same Asset, THE Database SHALL accept exactly one of them, and THE API SHALL return 409 `ASSET_NOT_ASSIGNED` for the other.
10. IF any step of a Reassignment fails, THEN THE API SHALL roll back so that the current Assignment stays open, no new Assignment exists and no Asset_History or Audit_Log entry is added, and return an error.

### Requirement 7: Office Stock

**User Story:** As an IT admin, I want to track office stock by category and location and manage reservations, so that I know what is available and can hold assets for incoming employees.

#### Acceptance Criteria

1. WHEN office stock counts are requested, THE API SHALL return, per Category and office location, the number of Assets in each Asset_Status, computed at request time, with Retired Assets excluded from the available-stock figure.
2. WHEN office stock counts are filtered by Category, office location or storage location, THE API SHALL return only counts that match every filter.
3. WHEN an authorized user reserves an Available Asset for an intended Employee or for a name of 1-100 characters, THE API SHALL in one transaction create a Reservation, set the Asset_Status Reserved, and record Asset_History and Audit_Log entries.
4. IF the Asset to reserve is not Available, THEN THE API SHALL return 409 `ASSET_NOT_AVAILABLE`, create no Reservation and leave the Asset unchanged.
5. IF a reservation names neither an intended Employee nor a name, THEN THE API SHALL return 422 and leave the Asset unchanged.
6. IF an assignment names a Reserved Asset, THEN THE API SHALL return 409 `ASSET_NOT_AVAILABLE` and leave the Asset and Reservation unchanged.
7. WHEN an authorized user releases an open Reservation, THE API SHALL in one transaction close the Reservation, set the Asset_Status Available, and record Asset_History and Audit_Log entries.
8. IF the Reservation to release is already closed, THEN THE API SHALL return 409 and leave the Asset unchanged.
9. WHEN an authorized user moves an Asset to a different office location, THE API SHALL in one transaction update the location and record the previous and new location in the Asset_History and the Audit_Log.
10. IF a move names the Asset's current location, THEN THE API SHALL return 422 and add no Asset_History or Audit_Log entry.
11. IF a user without the required Permission submits a reserve, release or move request, THEN THE API SHALL return 403 and change nothing.
12. THE ITAM SHALL permit an Asset to stay in office stock with no time limit and without ever being assigned.

### Requirement 8: Vendors and Purchases

**User Story:** As an IT admin, I want to record vendors and purchases, so that I know where and when assets were bought and can review spend per vendor.

#### Acceptance Criteria

1. THE API SHALL store for each Vendor: name (required, 1-200 characters), contact person (maximum 200), email (maximum 254), phone (maximum 30), address (maximum 1000), optional GST number (15 alphanumeric characters), website (maximum 2048) and remarks (maximum 2000).
2. IF a Vendor create or edit has an empty name, an over-length field, an invalid email or a GST number that is not 15 alphanumeric characters, THEN THE API SHALL return 422 identifying each invalid field and leave the Vendor unchanged.
3. IF a Vendor name equals another Vendor's name case-insensitively, THEN THE API SHALL return 409 and leave data unchanged.
4. WHEN an authorized user records a Purchase with a Vendor, a purchase date, a unit cost and a quantity of 1-500, THE API SHALL create the Purchase and all resulting Assets, each with an allocated Asset_Tag and Asset_Status Available, in a single transaction.
5. IF the Vendor or Category does not exist, the quantity is outside 1-500, the purchase date is in the future, or the unit cost is outside 0.00-999,999,999.99, THEN THE API SHALL return 422 and create no Purchase or Asset.
6. IF any Asset fails creation because of tag allocation or a duplicate serial number, THEN THE API SHALL roll back the whole transaction.
7. WHERE an invoice file is uploaded with a Purchase, THE API SHALL accept only PDF, PNG or JPG up to 10 MB and store it through the Storage_Driver as a Document linked to the Purchase.
8. IF the invoice is invalid, larger than 10 MB or cannot be stored, THEN THE API SHALL reject the request with the reason and create no Purchase or Asset.
9. WHEN a Vendor's assets are requested, THE API SHALL return every Asset from a Purchase linked to that Vendor, paginated with a default page size of 25 and a maximum of 200.
10. WHEN spend per Vendor is requested, THE API SHALL return per Vendor the number of Purchases and the sum of unit cost times quantity, optionally limited to a purchase date range.
11. IF deletion of a Vendor with linked Purchases is requested, THEN THE API SHALL return 409 and keep the Vendor.
12. THE API SHALL format monetary amounts in the currency configured in Settings (default INR) with 2 decimals and, when the currency is INR, Indian digit grouping (for example 12,34,567.00).

### Requirement 9: Reports and Excel Import/Export

**User Story:** As IT management, I want standard reports exportable to Excel and a safe way to bulk-import data, so that I can analyze the asset base and onboard data without manual entry.

#### Acceptance Criteria

1. THE ITAM SHALL provide the following 16 Reports: Complete Asset Inventory, Available Stock, Assigned Assets, Employee-wise Asset, Asset Assignment History, Asset Return History, Asset Reassignment History, Category-wise Asset, Vendor-wise Purchase, Purchase History, Warranty Expiry, Damaged and Repair Assets, Lost and Retired Assets, Department-wise Asset, Monthly Asset Purchase, and Employee Exit / Pending Asset Return.
2. WHEN a Report preview is requested, THE Exporter SHALL return the first N rows as JSON using the same query as the export, where N is a page size of 1-100 (default 50), together with the total matching row count.
3. WHEN a Report is exported, THE Exporter SHALL produce an .xlsx file with a bold, filled, frozen header row, an auto-filter, column widths fitting the longest value up to 60 characters, dates as `DD-MMM-YYYY`, currency formatted per Settings, and a title block above the header with the report name, the applied filters ("None" if none) and the generation date and time.
4. WHERE a Report defines a summary, THE Exporter SHALL write the summary on a separate worksheet.
5. WHEN filters are applied, THE Exporter SHALL include only rows that match every filter in both the preview and the export.
6. IF zero rows match, THEN THE Exporter SHALL return an empty preview with total 0 and an .xlsx file containing the title block and header but no detail rows.
7. WHEN an import template for assets or employees is requested, THE API SHALL return an Excel file with data-validation dropdowns for every fixed-value column, one sample row and an instructions sheet.
8. WHEN a file is uploaded for preview, THE Importer SHALL validate every row, return row-level errors with the row number, column and reason, create an Import_Batch, and write no Asset or Employee.
9. IF a serial number duplicates another row in the file or an existing Asset, THEN THE Importer SHALL report a row-level error on the later row, compared case-insensitively.
10. WHEN a commit is requested in all-or-nothing mode and any row has an error, THE API SHALL reject the commit, save nothing and leave the Import_Batch available until it expires.
11. WHEN a commit is requested in valid-rows-only mode, THE API SHALL save only the error-free rows in one transaction and report the number saved and the row number and reason of each skipped row.
12. IF a commit is requested after the Import_Batch expiry, which is 1 hour after its creation, THEN THE API SHALL return 410 `BATCH_EXPIRED`.
13. IF an upload is not an .xlsx file, is larger than 5 MB, or has more than 5000 data rows, THEN THE Importer SHALL reject it indicating which limit was exceeded and create no Import_Batch.
14. WHEN a commit is requested for an already-committed Import_Batch, THE API SHALL reject it indicating that it was already committed and save nothing more.

### Requirement 10: Notifications

**User Story:** As an IT admin, I want proactive alerts about asset conditions needing attention, so that I do not have to discover problems manually.

#### Acceptance Criteria

1. THE Scheduler SHALL compute one Notification per affected Asset, Employee or Category for: Warranty expiring (warranty expiry today or later and within N days); Warranty expired (warranty expiry earlier than today and Asset not Retired); Pending return (open Assignment with Exit_Flag `return_pending`); Resigned employee with assets (Resigned Employee with at least one open Assignment); Under repair (Asset_Status Under_Repair); Low stock (Category whose Available count is below the low-stock threshold); and Missing information (non-Retired Asset with an empty serial number, purchase date, warranty expiry or Vendor).
2. WHERE a warranty-expiring threshold is configured, THE Scheduler SHALL use it as N (whole days 1-365), and otherwise SHALL use 30.
3. WHERE a low-stock threshold is configured, THE Scheduler SHALL use it (whole number 0-1000), and otherwise SHALL use 2.
4. WHEN the condition behind a Notification no longer holds, THE Scheduler SHALL mark the Notification resolved, remove it from the default list for all users and keep its record.
5. WHEN a user marks a Notification read or dismissed, THE API SHALL store that state for that user only.
6. THE Scheduler SHALL recompute Notifications every 15 minutes, and within 60 seconds after a committed change to an Asset, Assignment, Employee, Category or Setting SHALL recompute the affected types.
7. WHEN recomputing and an unresolved Notification already exists for the same type and subject, THE Scheduler SHALL keep it, create no second one and keep each user's read and dismissed state.
8. IF a recomputation fails, THEN THE Scheduler SHALL keep existing Notifications unchanged, record the failure in the structured application log and retry at the next run.
9. IF a user marks read or dismisses a nonexistent or resolved Notification, THEN THE API SHALL reject the request with a not-found error and leave all states unchanged.

### Requirement 11: Lifecycle State Machine

**User Story:** As a system architect, I want asset status changes constrained to a defined state machine, so that assets cannot enter an inconsistent state.

#### Acceptance Criteria

1. THE State_Machine SHALL define exactly these transitions: Available to Assigned, Reserved, Under_Repair, Lost or Retired; Assigned to Available, Under_Repair, Lost or Retired only through the return flow; Reserved to Available; Under_Repair to Available, Lost or Retired; Lost to Available or Retired; and Retired to none.
2. IF a requested change is not a pair in the State_Machine, THEN THE API SHALL return 409 `ILLEGAL_STATUS_TRANSITION`, leave the status unchanged and add no Asset_History entry.
3. IF a direct change to Lost or Retired is requested for an Assigned Asset, THEN THE API SHALL return 422 `RETURN_REQUIRED_FIRST`, leave the status and Assignment unchanged and add no Asset_History entry.
4. IF a change to Lost or Retired has a missing or whitespace status reason, THEN THE API SHALL return a validation error on the status reason and leave the Asset unchanged.
5. WHEN a change to Lost or Retired has a status reason of 1-500 characters after trimming, THE API SHALL apply the change and store the reason in the same transaction.
6. WHEN an Asset_Status changes, THE API SHALL record the previous and new status, the acting user and the timestamp in the Asset_History and the Audit_Log in the same transaction.
7. THE ITAM SHALL never hard-delete an Asset, Assignment, Return_Record or Reassignment row and SHALL expose no operation that removes them.
8. THE API SHALL include Retired Assets in every Report that does not explicitly filter by Asset_Status, and SHALL return Retired Assets in Asset lists when the status filter includes Retired.
9. WHERE the Approval_Workflow Setting is enabled, WHEN an IT_Manager submits a retire, lost or bulk-update action, THE API SHALL hold it as pending without changing any Asset_Status until a second user with the approval Permission approves it, and SHALL reject approval by the submitter.

### Requirement 12: Roles and Permissions

**User Story:** As a Super Admin, I want role-based access control with four distinct roles, so that users can only perform actions appropriate to their responsibility.

#### Acceptance Criteria

1. THE ITAM SHALL define exactly four Roles (Super_Admin, IT_Admin, IT_Manager and Viewer), each with a fixed Permission set stored in role_permissions, and SHALL provide no function to create, delete or modify a Role or its Permission set, while Super_Admin manages which Role each user holds.
2. WHERE the Role is Super_Admin, THE API SHALL grant every Permission.
3. WHERE the Role is IT_Admin, THE API SHALL grant Permissions for employees, assets, assignment, return, reassignment, stock, vendors, purchases and Reports, and SHALL deny user management, Settings, Audit_Log viewing and approval of Approval_Workflow actions.
4. WHERE the Role is IT_Manager, THE API SHALL grant read-only Permissions for the Dashboard, inventory, assignments, Reports and Audit_Log history, SHALL deny every create, update and delete Permission, and WHILE the Approval_Workflow Setting is enabled SHALL grant approval of retire, lost and bulk-update actions.
5. WHERE the Role is Viewer, THE API SHALL grant read-only access to the Dashboard, inventory summaries (counts by Category and Asset_Status) and the Reports whose Permission the Viewer holds, and SHALL deny everything else including the Audit_Log.
6. WHEN a request reaches a route that requires a Permission, THE API SHALL grant access if and only if the requester's Role holds that Permission.
7. THE Web_App SHALL hide or disable controls for actions whose Permission the current Role lacks.
8. WHEN a Super_Admin creates, edits, deactivates or resets the password of a user account, THE API SHALL apply the change and record an Audit_Log entry with the acting user, target user, action and timestamp, and never a password value.
9. WHEN the first-Super_Admin seed or CLI procedure is run with an email and password and no Super_Admin exists, THE ITAM SHALL create one active Super_Admin with the password stored hashed.
10. IF a request requires a Permission that the requester's Role lacks, THEN THE API SHALL reject it with an insufficient-Permission authorization error (403), leave records unchanged and log the denial in the structured application log.
11. IF a request would deactivate, delete or change the Role of the only remaining active Super_Admin, THEN THE API SHALL reject it with an error stating that at least one active Super_Admin is required.
12. WHEN a user's Role changes, THE API SHALL evaluate that user's next request, including one on an existing Session, against the new Role's Permission set.

### Requirement 13: Audit Logging

**User Story:** As a compliance-minded administrator, I want every significant action recorded in an immutable audit trail, so that past actions can always be reconstructed.

#### Acceptance Criteria

1. WHEN a business mutation succeeds, THE API SHALL write exactly one Audit_Log entry per mutated record in the same transaction, each with the acting user, action type, record type, record id, previous value, new value and UTC timestamp, and with an empty previous value for a create.
2. THE Audit_Log SHALL cover asset create and update, assignment, return, reassignment, status changes, employee changes, purchase updates, document uploads, user, role and Settings changes, stock moves and reservations.
3. IF any party, including the application's database role, attempts UPDATE, DELETE or TRUNCATE on audit_logs or asset_history, THEN THE Database SHALL reject the operation and leave the rows unchanged.
4. IF a mutation fails or rolls back, THEN THE API SHALL write no Audit_Log entry and persist no partial mutation.
5. IF the Audit_Log entry cannot be written, THEN THE API SHALL roll back the mutation and return an error.
6. WHEN a user with the view Permission filters the Audit_Log by user, action type, record type or date range, THE API SHALL return only matching entries sorted by timestamp descending, with a default page size of 25 and a maximum of 100.
7. IF the date range end is earlier than the start, THEN THE API SHALL return a validation error and no entries.
8. WHEN a user with the view Permission opens an entry, THE Web_App SHALL show a diff of the previous and new values marking each field as added, removed or changed.
9. WHEN a user with the export Permission exports the Audit_Log, THE API SHALL produce an .xlsx file with all entries matching the filters, up to 50,000 rows.
10. IF an Audit_Log export matches more than 50,000 entries, THEN THE API SHALL reject it with an error asking the user to narrow the filters and produce no file.
11. IF a user lacks the Permission to view or export the Audit_Log, THEN THE API SHALL reject the request with a permission error and return no Audit_Log data.

### Requirement 14: Dashboard

**User Story:** As IT management, I want a dashboard summarizing the asset base, so that I can see the overall status at a glance.

#### Acceptance Criteria

1. WHEN a user opens the Dashboard, THE Dashboard SHALL display eight KPI cards, each a non-negative integer: Total Assets (all Assets including Retired), Total Assets Assigned (Asset_Status Assigned), Available Assets in Office (Available), Assets Under Repair (Under_Repair), Damaged Assets (Condition Damaged), Retired Assets (Retired), Total Employees (Active Employees), and Assets Purchased This Month (Assets created by Purchases dated in the current calendar month in the application timezone).
2. WHEN a user opens the Dashboard, THE Dashboard SHALL display six charts: Assets by Category, Assigned vs Available counts, Assets by department, Assets purchased per month for the last 12 calendar months, Assignments created per month for the last 12 calendar months, and Asset counts by Condition (New, Good, Fair, Damaged).
3. WHEN a user opens the Dashboard, THE Dashboard SHALL display four recent-activity lists of the 10 most recent entries, newest first: added Assets, assigned Assets, returned Assets and updated Employee records.
4. THE Dashboard SHALL display the quick actions Add New Asset, Add Employee, Assign Asset, Return Asset and Export Reports.
5. IF the Role lacks the Permission for a quick action, THEN THE Web_App SHALL hide or disable that quick action.
6. WHEN a quick action is selected, THE Web_App SHALL navigate to its page or form.
7. THE Dashboard SHALL display a Notifications panel of the user's unread, non-dismissed Notifications, newest first, with the unread count.
8. THE API SHALL compute every Dashboard statistic from current Database records at request time and respond within 2 seconds for up to 10,000 Assets.
9. IF the Dashboard request fails or exceeds 10 seconds, THEN THE Web_App SHALL show an error with a retry control and SHALL NOT show stale or partial figures as current.
10. WHERE a KPI, chart or list has no records, THE Dashboard SHALL show 0 or an empty state instead of an error.

### Requirement 15: User Interface and Experience

**User Story:** As any ITAM user, I want a consistent, responsive and accessible interface, so that I can complete common tasks quickly on any device.

#### Acceptance Criteria

1. THE Web_App SHALL provide sidebar navigation with exactly these 12 items in order: Dashboard, Employees, Assets, Asset Assignments, Asset Returns, Office Stock, Vendors, Purchases, Reports, Audit Logs, User Management and Settings.
2. WHEN a user enters at least 2 characters in the global search, THE Web_App SHALL, within 500 ms of the last keystroke, display up to 10 results per type across Assets, Employees and Vendors, grouped by type.
3. IF the global search has no matches, THEN THE Web_App SHALL display a no-results message.
4. IF the global search request fails, THEN THE Web_App SHALL display an error message and keep the entered text.
5. WHEN a data table loads, THE Web_App SHALL paginate, sort and filter on the server, with a default of 25 rows and selectable page sizes of 10, 25, 50 and 100.
6. WHILE waiting for API data, THE Web_App SHALL display loading skeletons.
7. WHEN a destructive or state-changing action is triggered, THE Web_App SHALL show a confirmation dialog and send the request only after confirmation.
8. WHEN an action completes or fails, THE Web_App SHALL show a toast visible for at least 5 seconds or until dismissed.
9. IF a form field fails validation, THEN THE Web_App SHALL show a message adjacent to the field, preserve the entered values and block submission.
10. THE Web_App SHALL show Asset_Status, Condition and Employee_Status as status badges with a distinct label and style per value.
11. WHERE a table or list has no rows, THE Web_App SHALL render an empty state with a message.
12. WHILE the viewport width is 767 px or less, THE Web_App SHALL render the sidebar as a collapsible drawer that is closed by default and opened by a menu button.
13. WHERE the user enables dark mode, THE Web_App SHALL use the dark theme and retain it across reloads in that browser.
14. THE Web_App SHALL render without horizontal page scrolling and without overlapping or clipped content at viewport widths of 1280, 768 and 375 px.
15. THE Web_App SHALL provide login, forgot-password and reset-password pages reachable without a Session.

### Requirement 16: Authentication and Session Security

**User Story:** As a security-conscious operator, I want strong authentication and session handling, so that only legitimate users can access ITAM data.

#### Acceptance Criteria

1. THE API SHALL store passwords only as argon2id hashes and SHALL never store, return or log plaintext passwords.
2. WHEN a login uses an unknown email, a wrong password or an inactive account, THE API SHALL reject it with the same authentication-failed error content and response-time class, and create no Session.
3. IF 5 consecutive failed logins occur for an account within 15 minutes, THEN THE API SHALL reject all further attempts on that account, including those with correct credentials, for 15 minutes from the 5th failure with an account-temporarily-locked error.
4. WHEN a login succeeds, THE API SHALL create a Session identified by a random 256-bit token, store only its hash, and set the token in a cookie with httpOnly and SameSite=Lax, plus Secure in production.
5. WHILE a Session has had no authenticated request for more than 30 minutes (the configured idle timeout), THE API SHALL treat it as expired and reject requests on it with an unauthenticated error.
6. WHILE a Session is older than 12 hours (the configured absolute lifetime), THE API SHALL treat it as expired regardless of activity.
7. WHEN a user changes their password, THE API SHALL revoke all of that user's other active Sessions and reject requests on the revoked Sessions.
8. IF a new password is shorter than 12 or longer than 128 characters, THEN THE API SHALL return a validation error and leave the existing password and Sessions unchanged.
9. WHEN a password reset is requested, THE API SHALL respond with the same generic confirmation whether or not the email exists, and if it exists SHALL send a single-use reset token by email that expires 60 minutes after issue.
10. WHERE SMTP is not configured in development, THE API SHALL write the reset link to the server log.
11. IF a reset uses an expired, used or unrecognized token, THEN THE API SHALL reject it with an invalid-or-expired error and leave the password unchanged.
12. WHEN a reset completes, THE API SHALL mark the token used and revoke all of that user's active Sessions.
13. IF an unsafe request (POST, PUT, PATCH or DELETE) lacks a CSRF token matching the Session or carries an Origin that is not in the allowlist, THEN THE API SHALL reject it with a forbidden error and apply no change.

### Requirement 17: Technical, Security and Data Integrity Requirements

**User Story:** As a platform engineer, I want the backend to enforce input validation, transactional consistency and secure file handling, so that the system is production-ready.

#### Acceptance Criteria

1. WHEN the API receives a request, THE API SHALL validate every body field, query parameter and path parameter against a schema (type, required or optional, maximum length or range) before business logic runs.
2. THE API SHALL execute all SQL with parameterized queries and SHALL build each dynamic ORDER BY only from a fixed column whitelist, using the default sort when the requested column is not whitelisted, except where Requirement 3.10 requires a validation error for Asset lists.
3. THE API SHALL include a Content Security Policy header, `X-Content-Type-Options: nosniff` and a clickjacking-protection header on 100% of responses, including error responses.
4. THE API SHALL limit each client IP to 300 requests per minute overall and 10 requests per minute on authentication routes.
5. IF a rate limit is exceeded, THEN THE API SHALL reject the request with 429 including the retry-after seconds and process no further requests from that client in that window.
6. WHEN a Document download is requested and the requester's Role holds the Permission, THE API SHALL stream the Document from the Storage_Driver, and THE API SHALL never serve Documents from a public static path.
7. IF a Document download is requested by a Role lacking the Permission or by an unauthenticated client, THEN THE API SHALL return 403 or 401 respectively and send no content.
8. WHEN the API starts, THE API SHALL validate its environment configuration, and IF a required variable is missing or invalid, THEN THE API SHALL exit non-zero within 10 seconds without accepting any request and name each failing variable without its value.
9. IF an unhandled error occurs, THEN THE API SHALL return 500 with a generic message and a request id, include no stack trace, file path or SQL text in production, and log the full details.
10. THE API SHALL write structured log records with a request id and SHALL redact cookie, password and token values.
11. WHEN a database operation fails with a serialization or deadlock error, THE API SHALL retry the whole transaction up to 3 times, waiting 50-500 ms between attempts, and if the 3rd retry also fails SHALL roll back, leave no partial data and return 503.
12. THE ITAM SHALL run an automated database backup at least every 24 hours, retain backups for at least 30 days, and provide a documented restore procedure that has been executed successfully against a backup at least once before release.
13. IF a request fails schema validation, THEN THE API SHALL return 400 listing each invalid field and reason and change no data.
14. WHEN a Document is uploaded, THE API SHALL accept it only if the content type determined from its content is PDF, PNG or JPG and its size is at most 10 MB, and otherwise SHALL reject it identifying the failed check and store no file.

### Requirement 18: Testing and Delivery Acceptance

**User Story:** As a project stakeholder, I want automated tests and verifiable acceptance criteria against a real database, so that I can trust the system before release.

#### Acceptance Criteria

1. THE ITAM test suite SHALL run against a real PostgreSQL Database with no mocked or in-memory substitute and SHALL include at least one automated test for each of: employee creation, Asset creation, Purchase recording, Document upload with denial of unauthorized download, Assignment, Return_Record creation, Reassignment, office stock Reservation, release and move, asset Condition update, Report generation, Importer commit, employee resignation with open Assignments, RBAC, Audit_Log creation and immutability, and Asset_Tag non-reuse.
2. WHEN the duplicate-assignment scenario runs, THE ITAM test suite SHALL submit 2 or more concurrent Assignment requests for the same Available Asset and verify that exactly 1 succeeds, the others are rejected, and the Database holds exactly 1 open Assignment for that Asset.
3. WHEN the Reservation scenario runs, THE ITAM test suite SHALL verify that an Assignment request for a Reserved Asset is rejected and the status stays Reserved.
4. WHEN the Report scenario runs, THE ITAM test suite SHALL verify that each exported file opens as a valid .xlsx and that its row count equals the JSON preview row count for the same filters.
5. WHEN the Importer scenario runs, THE ITAM test suite SHALL import a file with at least 1 valid row, 1 invalid row and 1 duplicate-serial row and verify that only valid rows commit and each rejected row is reported with its row number and reason.
6. WHEN the RBAC scenario runs, THE ITAM test suite SHALL verify, for each of the 4 Roles, that every protected route is allowed when the Role holds the Permission and rejected when it does not.
7. WHEN the Audit_Log and Asset_Tag scenarios run, THE ITAM test suite SHALL verify that an update or delete of an Audit_Log entry fails, the entry stays unchanged, and a Retired Asset's Asset_Tag is never issued to another Asset.
8. WHEN an end-to-end run executes create Employee, create Purchase with Assets, Assign, duplicate Assign, Return, Reassign, export a Report and check Audit_Log, in that order, THE ITAM SHALL produce the expected result at each step: each successful step changes the Asset_Status as the State_Machine defines, the duplicate Assign is rejected, the Report export succeeds, and each successful business step has a matching Audit_Log entry.
9. THE ITAM SHALL compute every Dashboard statistic and Report row from Database records with no mock or hardcoded data in any workflow covered by criteria 1-8.
10. IF the Web_App build or type-check reports 1 or more errors, THEN THE ITAM release process SHALL block the release until both complete with 0 errors.
11. WHEN the full test suite finishes, THE ITAM test suite SHALL report the passed and failed counts, and the release SHALL proceed only if the failed count is 0.
