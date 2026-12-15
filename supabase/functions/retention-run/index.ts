// Retention job. Triggered by a system timer (see docs/operations/retention.md) with the
// `x-cron-secret` header. Safe to re-run at any time: every step is idempotent.
//   1. Screenshots: delete storage objects first, then the rows whose objects are gone.
//      A failed object delete leaves its row in place, so the next run retries it.
//   2. Row-only data (events, usb_events, alerts, sessions, audit_events): batched purge.
//   3. storage_events via purge_storage_events() (per-target retention_days, default 180).
// Each run is recorded in retention_runs and summarised in one audit row.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, HttpError, json, optionalEnv, requireEnv, timingSafeEqual } from "../_shared/http.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

const SCREENSHOT_BATCH = 200;
const MAX_SCREENSHOT_BATCHES = 25;      // <= 5,000 objects per run
const ROW_BATCH = 5000;
const MAX_ROW_BATCHES = 20;             // <= 100,000 rows per type per run
const ROW_TYPES = ["events", "usb_events", "alerts", "sessions", "audit_events", "activity_rollups"] as const;
// The Docker edge-runtime stops a function after 60 s; unfinished work continues on the next run.
const TIME_BUDGET_MS = 50 * 1000;

Deno.serve(withRequestLog("edge.retention", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const secret = optionalEnv("CRON_SECRET");
  const given = req.headers.get("x-cron-secret") ?? "";
  // Fail closed: no configured secret means the job cannot be triggered at all.
  if (!secret || secret.length < 32 || !timingSafeEqual(given, secret)) return json({ error: "Unauthorized" }, 401);

  const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const started = Date.now();
  const counts: Record<string, number> = { screenshot_objects: 0, screenshot_rows: 0, screenshot_failures: 0 };
  const errors: string[] = [];
  const outOfTime = () => Date.now() - started > TIME_BUDGET_MS;

  const { data: run, error: runErr } = await db.from("retention_runs").insert({}).select("id").single();
  if (runErr || !run) {
    console.error("retention-run: cannot record run:", runErr?.message ?? "no row");
    log.error(`Retention run could not start: ${runErr?.message ?? "no row"}`, { event: "retention.start_failed" });
    return json({ error: "Could not start retention run" }, 500);
  }

  try {
    // ---- 1. Screenshots (storage first, then rows)
    for (let i = 0; i < MAX_SCREENSHOT_BATCHES && !outOfTime(); i++) {
      const { data: due, error } = await db.rpc("expired_screenshots", { _limit: SCREENSHOT_BATCH });
      if (error) throw new Error(`expired_screenshots: ${error.message}`);
      const rows = (Array.isArray(due) ? due : []) as { id: string; company_id: string | null; image_url: string }[];
      if (rows.length === 0) break;

      // Only objects inside the owning company's prefix are ours to delete; external
      // (legacy https) images have no object, so their rows can go directly.
      const objectRows = rows.filter((r) => r.company_id && r.image_url.startsWith(`${r.company_id}/`));
      const rowOnly = rows.filter((r) => !objectRows.includes(r));
      const deletable = new Set(rowOnly.map((r) => r.id));

      if (objectRows.length > 0) {
        const { data: removed, error: rmErr } = await db.storage.from("screenshots").remove(objectRows.map((r) => r.image_url));
        if (rmErr) {
          counts.screenshot_failures += objectRows.length;
          errors.push(`storage remove failed for ${objectRows.length} objects`);
        } else {
          // remove() reports the objects it deleted; objects already missing are not listed but
          // are gone too, so a row is deletable unless storage still lists the object.
          const removedNames = new Set((removed ?? []).map((o: { name?: string }) => o.name ?? ""));
          counts.screenshot_objects += removedNames.size;
          const stillThere = await stillPresent(db, objectRows.map((r) => r.image_url).filter((n) => !removedNames.has(n)));
          for (const r of objectRows) {
            if (stillThere.has(r.image_url)) counts.screenshot_failures++;
            else deletable.add(r.id);
          }
        }
      }

      if (deletable.size > 0) {
        const { data: n, error: delErr } = await db.rpc("delete_screenshot_rows", { _ids: [...deletable] });
        if (delErr) throw new Error(`delete_screenshot_rows: ${delErr.message}`);
        counts.screenshot_rows += typeof n === "number" ? n : 0;
      }
      // Nothing could be deleted in this batch: stop rather than loop on the same rows.
      if (deletable.size === 0) break;
    }

    // ---- 2. Row-only data
    for (const type of ROW_TYPES) {
      counts[type] = 0;
      for (let i = 0; i < MAX_ROW_BATCHES && !outOfTime(); i++) {
        const { data: n, error } = await db.rpc("purge_expired_rows", { _data_type: type, _batch: ROW_BATCH });
        if (error) {
          errors.push(`${type}: ${error.message}`.slice(0, 300));
          break;
        }
        const deleted = typeof n === "number" ? n : 0;
        counts[type] += deleted;
        if (deleted < ROW_BATCH) break;
      }
    }
    // ---- 3. Storage monitoring events (per-target retention_days, default 180)
    counts.storage_events = 0;
    for (let i = 0; i < MAX_ROW_BATCHES && !outOfTime(); i++) {
      const { data: n, error } = await db.rpc("purge_storage_events", { _default_days: 180, _batch: ROW_BATCH });
      if (error) {
        errors.push(`storage_events: ${error.message}`.slice(0, 300));
        break;
      }
      const deleted = typeof n === "number" ? n : Number(n ?? 0);
      if (!Number.isFinite(deleted)) {
        errors.push("storage_events: unexpected purge result");
        break;
      }
      counts.storage_events += deleted;
      if (deleted < ROW_BATCH) break;
    }

    if (outOfTime()) errors.push("time budget reached; remaining work continues next run");
  } catch (err) {
    errors.push((err instanceof Error ? err.message : String(err)).slice(0, 300));
  }

  const deletedTotal = counts.screenshot_rows + (counts.storage_events ?? 0) + ROW_TYPES.reduce((s, t) => s + (counts[t] ?? 0), 0);
  const status = errors.length === 0 ? "success" : deletedTotal > 0 ? "partial" : "failed";
  const { error: finErr } = await db.from("retention_runs")
    .update({ finished_at: new Date().toISOString(), status, counts, errors: errors.slice(0, 50) })
    .eq("id", run.id);
  if (finErr) console.error("retention-run: cannot finish run record:", finErr.message);

  const { error: auditErr } = await db.rpc("log_audit_event_service", {
    _company_id: null, _actor_id: null, _actor_kind: "system", _action: "retention.run",
    _target_type: "retention_run", _target_id: String(run.id), _outcome: status === "failed" ? "error" : "success",
    _purpose: null, _details: { status, counts },
  });
  if (auditErr) console.error("retention-run: audit write failed:", auditErr.message);

  if (errors.length > 0) console.error(`retention-run ${run.id} ${status}:`, errors.join("; "));
  if (errors.length > 0) {
    log.error(`Retention run ${status}: ${errors.slice(0, 3).join("; ")}`, {
      event: "retention.errors", context: { run_id: run.id, status, errors: errors.slice(0, 20), counts },
    });
  }
  log.info(`Retention run ${status}: ${deletedTotal} records deleted`, { event: "retention.finished", context: { run_id: run.id, status, counts } });
  return json({ run_id: run.id, status, counts, errors }, status === "failed" ? 500 : 200);
}, { getClient: serviceLogClient, slowMs: 600_000 }));

/** Which of these object paths still exist (checked per folder, bounded). */
async function stillPresent(
  db: SupabaseClient,
  paths: string[],
): Promise<Set<string>> {
  const present = new Set<string>();
  const byFolder = new Map<string, string[]>();
  for (const p of paths) {
    const i = p.lastIndexOf("/");
    const folder = p.slice(0, i);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), p.slice(i + 1)]);
  }
  for (const [folder, names] of byFolder) {
    for (const name of names) {
      const { data, error } = await db.storage.from("screenshots").list(folder, { limit: 1, search: name });
      if (error) throw new HttpError(502, `storage list failed: ${error.message}`);
      if ((data ?? []).some((o: { name: string }) => o.name === name)) present.add(`${folder}/${name}`);
    }
  }
  return present;
}
