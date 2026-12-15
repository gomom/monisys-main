# Settings change history and undo (Settings Phase 4)

**Admin → Settings → Change history** (`/admin/settings-history`) lists every settings change, newest first:
- what changed and, for undoable settings, the values (e.g. "Retention days: 400 → 200");
- who changed it, when, and the reason (if one was given).

**Filters:** card, person and date range; 50 entries per page, then "Load more". It is reached from the Settings home footer, from "All changes" on each card's recent changes (filtered to that card), and from search ("undo", "history").

## What can be undone
| Undoable | Not undoable here (and why) |
|---|---|
| Retention periods, screenshot policies | Users, roles, employees, departments, agent identities (personal data) |
| Work schedules, holidays and calendar days | Notification channels, report schedules, agent keys (secrets or email recipients) |
| Categories, rating overrides, category rules, privacy rules | DLP policies (they have their own two-person approval) |
| Event rules | Licenses, branding, companies (platform) |

**Undo by kind of change:**
- **Changed:** sets the changed fields back.
- **Added:** removes the item again.
- **Removed:** adds it back, with the same id and settings.

**Rules:**
- **Reason:** every undo needs a reason of 5–500 characters. It is stored with the undo in the audit log, and the undo entry says which change it reverts ("undo of #123").
- **Conflicts:** an undo is refused when the setting was changed again since, was removed, or (for a removal) exists again. Undo the newer change first, newest first. A second click on the same undo is refused the same way.
- **Undoing an undo** is allowed: it is an ordinary change.
- **Older changes:** changes made before this feature (and any too large to record, which valid settings never are) show why they cannot be undone.
- **Phase 2 guards** still apply. Undoing to a shorter retention period, for example, is a high-risk change, and the undo's reason satisfies it.

## How it works (for developers)
- **Recording:** for the undoable tables (`public.setting_undo_key()`), the `audit_row_change` trigger stores in `audit_events.details`:
  - `key`;
  - `before` / `after` of the changed columns, bookkeeping columns skipped (`setting_undo_skip()`);
  - `after` for an insert;
  - the whole `row` for a delete.

  Other tables still record column names only. If the values would push `details` over its size limit, it stores `values_omitted: true` and the change still saves.
- **Undo:** `public.revert_setting_change(audit_id, reason)`, SECURITY INVOKER, so RLS and the guards apply.
  - Requires an approved admin of the entry's company.
  - Locks the row and compares it with the recorded `after` values.
  - Applies the change with `monisys.change_reason` and `monisys.revert_of` set for the transaction, then clears them.
  - **Error hints:** `change_reason_required`, `revert_conflict`, `revert_unsupported`; "Change not found" (another company's or unknown entry), "Not allowed".
- **Console:** `src/lib/settingsHistory.ts` (wording, `canUndo`, consequences) and `src/pages/admin/AdminSettingsHistory.tsx`. `UNDOABLE_TABLES` mirrors `setting_undo_key()`; keep them in step.
- **Privacy:** values are configuration only (rule patterns, periods, schedules). Admins and auditors can read them in the audit log; company members can already read most of them in the tables.
- **Tests:** `deploy/native/spike/96-smoke-settings-history.sh`, `src/test/settingsHistory.test.ts`, `e2e/settings-history.spec.ts`.
