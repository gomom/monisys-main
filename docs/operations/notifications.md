# Event rules and notifications (K4)

## What runs
| Job | Where | Schedule |
|---|---|---|
| `public.evaluate_event_rules()` | `pg_cron` job `event-rules` | every 5 minutes |
| `public.purge_activity_events(5000)` | `pg_cron` job `activity-events-retention` | hourly (minute 17); keeps the Alerts retention |
| `notify-run` Edge Function | systemd user timer `monisys-notify` → `deploy/scripts/notify-run.sh` | every minute |

The evaluator records events (deduplicated per rule, employee and period) and queues one delivery per event and channel.
`notify-run` claims due deliveries, sends them, and records the outcome:
- **Batches:** one email per channel and recipient list, up to 50 events, or one signed webhook POST.
- **Retries:** after 1, 2, 4, 8 and 16 minutes; the 6th failure is final.
- **Rate limit:** at most 20 emails per channel per hour; the rest wait.

The same run also sends scheduled reports (K6); see `reports-and-status.md`.

## Email (SMTP)
Configured only in `deploy/.env`, never in the database:

| Variable | Meaning |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` | Mail server (also used by the auth service) |
| `SMTP_SECURITY` | `starttls` (587, default), `tls` (465), or `none` (no login allowed) |
| `SMTP_USER`, `SMTP_PASS` | Optional login; only ever sent over TLS |
| `SMTP_ADMIN_EMAIL` | Sender address |

After changing them, recreate the functions container:
```bash
docker compose -p monisys up -d --no-deps functions
```
Admin → Event Rules & Notifications → Notification channels shows whether email is configured. Its **Test** button sends a test message.

## Webhooks
JSON POST with `X-Monisys-Signature: t=<unix seconds>,v1=<hex>`. Verify that `v1` equals HMAC-SHA256(secret, `"<t>.<raw body>"`) and reject old `t` values.
- **Secret:** shown once, when the channel is created or rotated.
- **Targets:** HTTPS to public hosts only. To use LAN receivers (for example n8n on 192.168.x.x), set `WEBHOOK_ALLOW_PRIVATE=true`; that also allows plain http.
- **Requests:** no redirects are followed; timeout 10 s.

Payload:
```json
{ "type": "events", "sent_at": "...", "company": {"id": "...", "name": "...", "timezone": "..."},
  "channel": {"id": "...", "name": "..."},
  "events": [{ "id": "...", "occurred_at": "...", "employee": "...", "rule": "...", "type": "late_start",
               "severity": "warning", "details": {"minutes": 20}, "summary": "Late start (20 min after the scheduled start)" }] }
```
`type` is `"test"` (with no events) for test messages.

## Installing the timer (Docker deployment)
```bash
cat > ~/.config/systemd/user/monisys-notify.service <<'EOF'
[Unit]
Description=MoniSys notification delivery
After=network-online.target
[Service]
Type=oneshot
ExecStart=%h/Documents/monisys-main/deploy/scripts/notify-run.sh
NoNewPrivileges=yes
TimeoutStartSec=90
EOF
cat > ~/.config/systemd/user/monisys-notify.timer <<'EOF'
[Unit]
Description=Run MoniSys notification delivery every minute
[Timer]
OnCalendar=*-*-* *:*:00
AccuracySec=5s
Persistent=false
[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload && systemctl --user enable --now monisys-notify.timer
```

## Checking health
```sql
select name, type, last_run_at, last_error from public.event_rules where enabled order by last_run_at;
select status, count(*) from public.notification_deliveries where created_at > now() - interval '1 day' group by 1;
select channel_id, last_error, attempts from public.notification_deliveries where status = 'failed' order by id desc limit 20;
```
```bash
journalctl --user -u monisys-notify --since today
```
The script prints one line only when something was claimed or the run failed.

## Known limits
- **Unbound activity:** rules only evaluate employees bound to agents; unbound activity raises no events.
- **No backfill:** a new or changed rule applies from that moment; the evaluator never looks back more than 7 days.
- **SMTP scope:** one SMTP account per deployment, not per company.
- **DNS check:** the webhook DNS check and the connection resolve the name separately, so a DNS-rebinding attacker could slip between them. Use HTTPS receivers you control.
