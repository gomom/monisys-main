# What is new

## 1.2.0 (2026-12-12)

**System Status → Logs.** One place for errors, warnings and important events from the whole system, for troubleshooting live and after the fact.

- **Logs tab:** filter by severity, time, source, module, company, device and text; live updates; details with the full error and its correlation ID; export (CSV or NDJSON, recorded in the audit log); delete (platform administrators).
- **Agents tab:** the health each agent reports (memory, CPU, queue, failed sends, clock jumps) and why an agent needs attention. Administrators can turn on debug logging for one device for 15 minutes to 24 hours; it switches itself off.
- **Overview:** errors in the last 24 hours, the most frequent ones, and agents that need attention.
- **What writes logs:** agents (version 4.6.2 and later), every server function, failed scheduled jobs, report rollups and alert rules, errors in the web console, and (platform administrators only) the containers themselves and slow database statements.
- **Privacy:** passwords, keys, tokens, e-mail addresses and user folders are removed before anything is stored. Query strings and SQL values are never shipped.
- **Retention:** Screenshots & retention → System logs. Defaults: debug 3 days, info 14, warnings 30, errors 90.

**Also changed**

- **USB blocking now reaches agents.** Agents fetch the USB blocklist from the server; before 1.2.0 that request always failed, so the rules in USB Activity were never applied. **Check your USB rules before updating** with agents 4.6.2 or later.
- New `logship` service: reads the containers' logs (read-only) and sends warnings and errors to System Status. If Docker keeps its data outside `/var/lib/docker`, set `DOCKER_ROOT_DIR` in `.env`.
- Container logs are now rotated (at most 5 × 10 MB per container) instead of growing without limit.
- The database now logs statements slower than one second.
- **New backup and restore commands** in `README.md`: screenshots restored with the old ones did not open. Make a new backup with the new command.

**Updating from 1.1.x:** follow *Update from an older version* in `README.md`. `install.sh` applies the new migrations and adds the new `INFRA_LOG_SECRET` to `.env` by itself. There is no downgrade: keep the backup.
