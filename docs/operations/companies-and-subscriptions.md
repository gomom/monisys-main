# Companies and device subscriptions

One installation hosts several companies. Each has its own users, devices, data, branding and subscription, and its subscription sets how many devices it may register.

## Who does what
| Person | Can |
|---|---|
| Platform operator (`platform_admins`; the bootstrap administrator) | Create companies and their first administrators (Admin → Companies); set plans and device limits (Admin → Licenses). Does **not** see other companies' data. |
| Company administrator | Everything inside their own company. |
| Administrator of the default company | Also: people who signed up without an invitation. |

## Device limits
| Topic | Rule |
|---|---|
| Limit | The company's own limit if set (`licenses.max_devices`), else its plan's (`subscription_plans`: Starter 10, Pro 50, Enterprise 9999; operator-editable). |
| What counts | Every registered device, online or not. Removing one in the console frees its place at once. |
| Enforced by | The database trigger `enforce_device_limit` on `devices`, so every path is covered. It locks the company's license row, so simultaneous registrations cannot exceed the limit. |
| At the limit | New devices: `agent-ingest` answers **402** `{"error": …, "code": "device_limit"}`. Registered devices keep working. The Devices page shows a notice. |
| Downgrade or lower limit | Nothing is removed; new devices are refused until the count is below the limit. |
| Expired, suspended or cancelled | All agents get **402** `license_inactive`; nothing is stored. Registrations are kept and resume on renewal. |

## Isolation
- Every company table has `company_id` and a row-level-security policy; the browser and the API both go through it.
- The edge functions use the service role, so they check the company themselves: an agent key decides its company, and a key cannot send for another.
- `(company_id, device_id)` is unique: the same device id in two companies is two devices.
- Screenshots and logos live in a folder per company.

## Migration of a single-company installation
`20261206140000_multi_company.sql` (applied by bootstrap) marks the oldest company as the default and gives it every row without a company (or the company of the row's device). It must go live **together with** the new `functions` image: the old `agent-ingest` cannot store data after it.

## Known limits
- A removed device registers again while its agent runs and a place is free: uninstall the agent first.
- A person belongs to one company.
- Old events given a company by the migration appear in the analytics only after `rollup_activity_backfill`.

## Tests
From `deploy/native/spike`, against the test stack (`deploy/test-stack/up.sh`):
```bash
SPIKE_STACK=docker TEST_STACK_DIR=<dir> bash 97-smoke-device-subscriptions.sh
SPIKE_STACK=docker TEST_STACK_DIR=<dir> bash 98-smoke-multi-company.sh
SPIKE_STACK=docker TEST_STACK_DIR=<dir> bash 99-smoke-suspended-users.sh
```
