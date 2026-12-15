# Subscriptions by number of devices (log)

How it works: `docs/operations/companies-and-subscriptions.md`.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| Plan limits | Starter 10, Pro 50, Enterprise 9999. The brief gave none; the operator can change them in the console. | One edit in Admin → Licenses. |
| What counts | Every registered device, not only online ones: a company cannot rotate more computers than it pays for. | Idle devices must be removed by hand. |
| Where enforced | A database trigger, so the API, the functions and SQL are all covered. `agent-ingest` turns its error into 402. | — |
| Existing companies above their plan's limit | Kept working: the migration gives them their own limit equal to their present count. | The operator lowers it by hand. |
| Downgrade | Removes nothing; blocks new devices. | — |
| Error code | `23514` with a HINT, never `40001` (PostgREST retries that without end). | — |

## Verified (test stack)
- `97-smoke-device-subscriptions.sh`: **55/55**. Under the limit, exact boundary, beyond it, a freed slot, expired and downgraded subscriptions, simultaneous registrations, and who may change limits.
- Deliberate faults were caught: an off-by-one limit, and the trigger without its lock (which needed an added two-transaction race test).
- Vitest additions in `src/test/license.test.ts`.
