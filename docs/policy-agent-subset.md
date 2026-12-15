# Policy bundle: agent contract (`monisys.policy.v1`)

Server side:
- `supabase/functions/policy-bundle` (endpoint)
- `supabase/functions/_shared/policy.ts` (evaluation, reference implementation)
- migration `20261130100400_policy_engine.sql`

**Status:** the server is implemented. **No agent consumes bundles yet** (roadmap Phase 4).

## Fetch
```
GET /functions/v1/policy-bundle?device_id=<id>
x-api-key: <agent key>
If-None-Match: "<version>"        (optional)
```

| Response | Meaning | Agent action |
|---|---|---|
| `200` + body | new bundle | verify, then apply |
| `304` | unchanged | keep current bundle |
| `503` `{status:"unavailable"}` | signing not configured on the server | keep last-known-good, report `policy_status: "unavailable"` |
| `401` / `402` | key revoked / license inactive | keep last-known-good, surface the error |
| network error | — | keep last-known-good, retry with backoff |

Body: `{ version, payload, signature, key_id, algorithm: "Ed25519", expires_at }`.

Public key, for pinning at build time: `GET /functions/v1/policy-bundle?public_key=1`, which returns `{key_id, public_key}` (base64, raw 32 bytes).

## Verification (all must pass, otherwise status `invalid`; keep last-known-good)
1. `algorithm == "Ed25519"`, and `key_id` equals the **pinned** key id.
2. The Ed25519 signature (base64) verifies over the UTF-8 bytes of `payload`, **exactly as received**. Do not re-serialise.
3. `payload` parses as JSON with `schema == "monisys.policy.v1"` and `device_id` equal to this device.
4. `payload.version >= last applied version`. A lower version is a replay: reject it.
5. `payload.expires_at` is in the future. Otherwise the status is `stale`: keep enforcing the last-known-good bundle, and keep fetching.

Persist the verified `payload` + `signature` and re-verify them on load. Never trust an unsigned cache.

## Reporting
Each ingest batch may carry:
- `policy_version` (integer)
- `policy_status`, one of:
  - `enforced`: a valid bundle is applied
  - `stale`: past `expires_at`
  - `invalid`: the last fetch failed verification
  - `unavailable`: there was never a bundle, or the server answered 503

The server stores both values on the device row.

## Evaluation (agent-compatible subset)
- Consider policies where `effective_from ≤ now < effective_to` (null = open), and where the scope matches:
  - `company`
  - `device` (`scope_ids` contains `device_id`)
  - `user` (`scope_ids` contains the session username)
  - `department` (already filtered by the server)
- **All** present condition keys must match (AND). Each list matches if **any** value matches (OR).

| Key | Match |
|---|---|
| `apps` | case-insensitive; app name equals the value or contains it |
| `domains` | host equals the value or ends with `.` + value |
| `file_types` | lower-case extension (no dot). The server prefers a detected type once content inspection exists |
| `event_types` | exact |
| `removable_media` | `true`/`false` against "the target is a removable volume" |
| `destinations` | any of the event's destinations: `removable_media`, `web`, `print`, … |
| `data_classes` | any of the classes produced by the local classifier |

- **Decision:** the matching policy with the lowest `priority` (ties broken by `id`) wins.

## Actions and what an agent may claim

| Action | Agent behaviour | Report as |
|---|---|---|
| `monitor` | record the event | `monitored` |
| `notify` | record + raise alert | `alerted` |
| `warn` | record + show a visible user notice | `warned` |
| `block` | **only** removable media: deny mount/write using the OS mechanism (Windows Removable Storage policy, Linux USBGuard, macOS unmount) | `blocked` **only if the OS confirmed it**, else `block_failed` |
| `quarantine` | **only** files written to removable media: move the file to an admin-only folder after the write | `quarantined` (after-the-fact, not prevention) |

`require_approval` is rejected by the server until an agent can hold a transfer pending a decision.

## Bundle also carries
- `screenshot_policy`: the effective policy (interval, schedule, time zone, blur, retention), or null when there is none. The server enforces it again at ingest.
- `privacy_rules`: apply before queueing, using the same match semantics (`exact`, `contains`, `prefix`, `domain_suffix`). The server re-applies them.
