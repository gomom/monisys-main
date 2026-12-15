# High-risk changes need a reason (Settings Phase 2)

Some settings changes can delete data, change who sees what, or store more personal data. For those, the console shows what will happen and asks for a **reason**. The reason is stored with the change in the tamper-evident audit log (Admin → Settings → Security → Audit log, column "purpose"). The **database** enforces it, so the API cannot skip it either.

## Which changes
| Change | Where | What the confirmation says |
|---|---|---|
| Shorten a retention period (also: removing an override when the default is shorter) | Data collection & storage → Evidence & retention | How many records or screenshots (and their size) are older than the new period and will be deleted at the next nightly run |
| Grant, change or remove a role | Users & access → Users, Role assignments | Who, which role, the scope, and what the role gives or takes away |
| Turn off, edit or delete a privacy rule | Productivity labeling → Categories & privacy | That matching activity is stored unredacted from now on |
| Delete an employee | Organization | That their activity becomes unassigned, and their identities, schedules and time off are removed (archive keeps history) |
| Delete a department | Organization (also Companies and legacy Shifts) | How many employees lose it, how many sub-departments move up, and that roles scoped to it are removed |
| Suspend or delete an approved user | Users & access → Users | — (reason field in the existing dialog) |
| Retire a DLP policy | Security → DLP policies | That agents stop enforcing it |
| Approve (publish) a DLP policy | Security → DLP policies | What agents will do. The reason is asked for and recorded, but not required by the database: approval is already a two-person step. |

Everything else saves normally. It is still audited, without a reason.

## Rules
- **Length:** 5–500 characters. Line breaks and other control characters are flattened to spaces.
- **Content:** write it for whoever reads the audit log later. Do not put passwords or personal details in it.
- **Exempt:** changes not made as a console user (jobs, the service role, database functions with their own checks, sign-up).
- **Seeing reasons:** each Settings card shows its last three changes: what, who, when, and the reason (hover for the full text).

## How it works (for developers)
- **Sending:** the console sends the reason with the change as the `x-change-reason` request header, base64-encoded UTF-8 (`withReason()` in `src/lib/changeReason.ts`).
- **Reading:** PostgREST exposes the header to the database. `public.change_reason()` decodes it; SQL callers may instead `set local monisys.change_reason = '…'`.
- **Enforcing:** the `guard_change_reason` triggers refuse a high-risk change without a reason (error hint `change_reason_required`).
- **Storing:** `audit_row_change` stores the reason as `purpose`.
- **Preview:** `public.retention_change_preview(data_type, days)` returns what a shorter period deletes (admins only).
- **Tests:** `deploy/native/spike/94-smoke-safe-changes.sh`, `src/test/changeReason.test.ts`, `e2e/safe-changes.spec.ts`.
