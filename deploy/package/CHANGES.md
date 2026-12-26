# What is new

## 1.3.0 (2026-12-26)

**Session times are correct.**

- **A session ends at the last activity.** Time a PC was switched off no longer counts, also when a session is ended by hand. The update corrects sessions that were closed before.
- **Short gaps no longer split a session.** A device that is away for up to 5 minutes continues its session when the same person returns; after a longer gap a new one starts. Sessions split before the update stay as they are.

**New look for Dashboard, Devices and Alerts (optional).** Add `?ui=enterprise` to the console address to turn it on, `?ui=current` to go back. Sortable tables, details beside the list, bulk resolve with Undo, Ctrl K search and dark mode. The current pages stay the default.

**Also changed**

- **New backup and restore commands** in `README.md`: screenshots restored with the old ones did not open. Make a new backup with the new command.
- **One rule for "online":** a check-in within the last 3 minutes, by the server's clock. Devices silent for over 24 hours are named on Dashboard, Live Monitoring and Time & Attendance.
- **Alerts** report success only when something changed, and "Clear all" asks first.
- The Remote Actions tab is gone: its buttons never sent a command.
- Settings shows Change history, Companies, License, Agent API reference and System overview as cards under Administration.
- The device edit form keeps what you typed when the list refreshes.

**Updating from 1.2.0:** follow *Update from an older version* in `README.md`. `install.sh` applies the new migration. There is no downgrade: keep the backup.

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

**Updating from 1.1.x:** follow *Update from an older version* in `README.md`. `install.sh` applies the new migrations and adds the new `INFRA_LOG_SECRET` to `.env` by itself. There is no downgrade: keep the backup.
