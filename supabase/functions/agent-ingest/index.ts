import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-api-key",
};

interface IngestEvent {
  type: string;
  ts: number;
  data: Record<string, unknown>;
}

interface IngestPayload {
  device_id: string;
  username: string;
  company_id?: string;
  os?: string;
  agent_version?: string;
  ip_address?: string;
  events: IngestEvent[];
  screenshots?: { image_url: string; ts: number }[];
  share_status?: { id: string; status: "watching" | "error"; error?: string }[];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Validate API key
    const apiKey = req.headers.get("x-api-key");
    const expectedKey = Deno.env.get("AGENT_API_KEY") || "Ahmed@1985";


    if (!expectedKey || apiKey !== expectedKey) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // ─── GET: Version check endpoint ───
    const url = new URL(req.url);
    if (req.method === "GET" && url.searchParams.get("action") === "check_update") {
      const currentVersion = url.searchParams.get("version") || "0.0.0";
      const latestVersion = "4.5.0";
      const updateAvailable = currentVersion < latestVersion;
      return new Response(JSON.stringify({
        latest_version: latestVersion,
        current_version: currentVersion,
        update_available: updateAvailable,
        download_url: updateAvailable ? `${Deno.env.get("SUPABASE_URL")}/functions/v1/agent-ingest?action=download_agent&os=${url.searchParams.get("os") || "windows"}` : null,
        changelog: updateAvailable ? "v4.5.0: Accurate session login/logout timestamps, lock/unlock detection, improved idle tracking" : null,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── GET: Blocklist endpoint ───
    if (req.method === "GET" && url.searchParams.get("action") === "get_blocklist") {
      const companyId = url.searchParams.get("company_id");
      const deviceId = url.searchParams.get("device_id");
      if (!companyId) {
        return new Response(JSON.stringify({ error: "Missing company_id" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: blocklist, error } = await supabase
        .from("usb_blocked_devices")
        .select("vendor_id, product_id, serial_number, usb_device_name, reason, status, target_device_ids")
        .eq("company_id", companyId)
        .eq("status", "blocked");
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // Filter rules: include company-wide (empty targets) and device-specific rules matching this device
      const filteredRules = (blocklist || []).filter((rule: any) => {
        const targets = rule.target_device_ids || [];
        return targets.length === 0 || (deviceId && targets.includes(deviceId));
      });
      return new Response(JSON.stringify({ blocklist: filteredRules }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── GET: Monitored shares endpoint (Storage Monitoring) ───
    if (req.method === "GET" && url.searchParams.get("action") === "get_watch_paths") {
      const companyId = url.searchParams.get("company_id");
      const deviceId = url.searchParams.get("device_id");
      if (!companyId) {
        return new Response(JSON.stringify({ error: "Missing company_id" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: shares, error } = await supabase
        .from("monitored_shares")
        .select("id, name, path, scan_interval_seconds, target_device_ids")
        .eq("company_id", companyId)
        .eq("enabled", true);
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // Same scoping convention as get_blocklist: empty target_device_ids means
      // company-wide, otherwise only devices explicitly listed.
      const filteredShares = (shares || []).filter((share: any) => {
        const targets = share.target_device_ids || [];
        return targets.length === 0 || (deviceId && targets.includes(deviceId));
      });
      return new Response(JSON.stringify({
        shares: filteredShares.map((s: any) => ({ id: s.id, name: s.name, path: s.path, scan_interval_seconds: s.scan_interval_seconds })),
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const payload: IngestPayload = await req.json();
    const { device_id, username, os, agent_version, ip_address, events, screenshots, share_status } = payload;
    let { company_id } = payload;

    if (!device_id || !username || !events) {
      return new Response(JSON.stringify({ error: "Missing required fields: device_id, username, events" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Session tracking: use explicit agent session events + heartbeat-based fallback
    // Passive event types that should NOT create new sessions
    const passiveTypes = new Set(["idle", "screensaver", "heartbeat", "lock", "sleep"]);
    const allPassive = events.every((e) => passiveTypes.has(e.type));

    // Independent reads: existing open session and the existing device row (if any) —
    // neither depends on the other, and the device row tells us whether this device_id
    // was already registered (manually pre-added or from a prior check-in) so we don't
    // need to guess a company for it below. Run them concurrently.
    const [{ data: existingSession }, { data: existingDevice }] = await Promise.all([
      supabase
        .from("sessions")
        .select("id, login_time, status, idle_time_seconds")
        .eq("device_id", device_id)
        .in("status", ["active", "idle"])
        .is("logout_time", null)
        .order("login_time", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from("devices").select("company_id, registration_source").eq("device_id", device_id).maybeSingle(),
    ]);

    // Resolve company_id: prefer what the agent's config explicitly sent, then fall back
    // to whatever company this device_id is already registered under (so a payload that
    // omits company_id can never silently move an existing/pre-registered device to a
    // different company) — only pick an arbitrary company as a last resort for a device
    // that has genuinely never been seen before.
    if (!company_id) {
      if (existingDevice?.company_id) {
        company_id = existingDevice.company_id;
      } else {
        const { data: fallbackCompany } = await supabase.from("companies").select("id").limit(1).single();
        if (fallbackCompany?.id) company_id = fallbackCompany.id;
      }
    }

    const deviceRow = {
      device_id,
      username,
      company_id: company_id || null,
      os: os || null,
      agent_version: agent_version || null,
      ip_address: ip_address || null,
      status: "online",
      last_seen: new Date().toISOString(),
    };
    // Update an existing (manually pre-registered or previously-seen) device without
    // touching its registration_source/registered_by; only a brand-new row is stamped 'auto'.
    const deviceWrite = existingDevice
      ? supabase.from("devices").update(deviceRow).eq("device_id", device_id)
      : supabase.from("devices").insert({ ...deviceRow, registration_source: "auto" });

    // Independent writes/reads that only depend on company_id — run concurrently.
    type SettingsRow = {
      blacklisted_apps: string[] | null;
      alert_rules: { usb?: boolean; idle?: boolean; blacklist?: boolean; bulk_file?: boolean } | null;
      screenshot_capture_enabled: boolean | null;
      idle_alert_threshold_minutes: number | null;
    };
    const [, settingsResult, dangerRulesResult] = await Promise.all([
      deviceWrite,
      company_id
        ? supabase.from("settings").select("blacklisted_apps, alert_rules, screenshot_capture_enabled, idle_alert_threshold_minutes").eq("company_id", company_id).maybeSingle()
        : Promise.resolve({ data: null as SettingsRow | null }),
      company_id
        ? supabase.from("app_rules").select("app_name").eq("company_id", company_id).eq("category", "danger")
        : Promise.resolve({ data: null as { app_name: string }[] | null }),
    ]);

    // Load blacklisted apps if company_id provided
    let blacklistedApps: string[] = settingsResult.data?.blacklisted_apps || [];
    // Load danger-categorized apps/websites from app_rules
    let dangerApps: string[] = (dangerRulesResult.data || []).map((r: { app_name: string }) => r.app_name.toLowerCase());

    // Alert-rule toggles: a missing settings row or a missing key both mean "on"
    // (matches the DEFAULT applied to new rows) — only an explicit `false` turns
    // an alert type off, so this can't be a company that hasn't visited the
    // Settings page yet silently going alert-blind.
    const alertRules = settingsResult.data?.alert_rules || {};
    const usbAlertsEnabled = alertRules.usb !== false;
    const idleAlertsEnabled = alertRules.idle !== false;
    const blacklistAlertsEnabled = alertRules.blacklist !== false;
    const bulkFileAlertsEnabled = alertRules.bulk_file !== false;
    const idleAlertThresholdSeconds = (settingsResult.data?.idle_alert_threshold_minutes ?? 30) * 60;
    const screenshotCaptureEnabled = settingsResult.data?.screenshot_capture_enabled !== false;

    // ── Handle explicit session events from agent (login/logout/lock/unlock) ──
    const sessionEvents = events.filter((e) => e.type === "session");
    const lockEvents = events.filter((e) => e.type === "lock" || e.type === "unlock");

    // Compute idle seconds from idle events in this batch
    let batchIdleSeconds = 0;
    for (const evt of events) {
      if (evt.type === "idle") {
        // idle_end has "duration" = total idle period; idle_start has "idle_seconds" = current idle
        const dur = Number(evt.data?.duration ?? evt.data?.idle_seconds ?? 0);
        if (evt.data?.action === "idle_end" && dur > 0) {
          batchIdleSeconds += dur;
        } else if (evt.data?.action === "idle_start" && dur > 0) {
          // For idle_start, record the idle seconds so far (will be finalized on idle_end)
          // Don't double-count — only add if there's no matching idle_end in this batch
          const hasMatchingEnd = events.some(
            (e) => e.type === "idle" && e.data?.action === "idle_end" && e.ts > evt.ts
          );
          if (!hasMatchingEnd) {
            batchIdleSeconds += dur;
          }
        }
      }
    }

    // Process explicit login/logout from agent's SessionTracker
    let explicitLoginHandled = false;
    let explicitLogoutHandled = false;

    for (const sessionEvt of sessionEvents) {
      const action = String(sessionEvt.data?.action || "").toLowerCase();
      const eventTime = new Date(sessionEvt.ts * 1000).toISOString();

      if (action === "login") {
        explicitLoginHandled = true;
        if (!existingSession) {
          // Close any stale sessions for this device
          await supabase
            .from("sessions")
            .update({ status: "logged_out", logout_time: eventTime })
            .eq("device_id", device_id)
            .in("status", ["active", "idle"]);

          // Look up user email
          let userEmail: string | null = null;
          if (company_id) {
            const { data: profile } = await supabase
              .from("profiles")
              .select("email")
              .eq("company_id", company_id)
              .ilike("username", username)
              .limit(1)
              .maybeSingle();
            userEmail = profile?.email ?? null;
          }

          // Create new session with the actual OS login timestamp
          await supabase.from("sessions").insert({
            device_id,
            username,
            email: userEmail,
            device_name: device_id,
            company_id: company_id || null,
            ip_address: ip_address || null,
            status: "active",
            login_time: eventTime,
            idle_time_seconds: 0,
          });
        } else {
          // Reactivate existing session
          await supabase.from("sessions").update({
            status: "active",
            last_activity: new Date().toISOString(),
            ip_address: ip_address || null,
          }).eq("id", existingSession.id);
        }
      } else if (action === "logout") {
        explicitLogoutHandled = true;
        if (existingSession) {
          await supabase.from("sessions").update({
            status: "logged_out",
            logout_time: eventTime,
            last_activity: eventTime,
            idle_time_seconds: (existingSession.idle_time_seconds ?? 0) + batchIdleSeconds,
          }).eq("id", existingSession.id);
        }
      }
    }

    // Handle lock/unlock events — lock transitions session to idle, unlock reactivates
    for (const lockEvt of lockEvents) {
      const eventTime = new Date(lockEvt.ts * 1000).toISOString();
      if (lockEvt.type === "lock" && existingSession && !explicitLogoutHandled) {
        await supabase.from("sessions").update({
          status: "idle",
          last_activity: eventTime,
        }).eq("id", existingSession.id);
      } else if (lockEvt.type === "unlock" && existingSession) {
        await supabase.from("sessions").update({
          status: "active",
          last_activity: eventTime,
        }).eq("id", existingSession.id);
      }
    }

    // ── Fallback: heartbeat-based session management (if no explicit session events) ──
    if (!explicitLoginHandled && !explicitLogoutHandled && lockEvents.length === 0) {
      const sessionStatus = allPassive ? "idle" : "active";

      if (existingSession) {
        // Update existing session
        const updateData: Record<string, unknown> = {
          last_activity: new Date().toISOString(),
          status: sessionStatus,
          ip_address: ip_address || null,
        };
        if (batchIdleSeconds > 0) {
          updateData.idle_time_seconds = (existingSession.idle_time_seconds ?? 0) + batchIdleSeconds;
        }
        await supabase.from("sessions").update(updateData).eq("id", existingSession.id);
      } else {
        // No open session — try to find a recently closed one to reactivate
        const { data: recentSession } = await supabase
          .from("sessions")
          .select("id, login_time, status, logout_time")
          .eq("device_id", device_id)
          .order("login_time", { ascending: false })
          .limit(1)
          .maybeSingle();

        const now = Date.now();
        const recentLoginTime = recentSession ? new Date(recentSession.login_time).getTime() : 0;
        const sessionAge = now - recentLoginTime;

        // If only passive events, don't create a new session — just reactivate if recent
        if (allPassive) {
          if (recentSession && sessionAge < 300000) {
            await supabase.from("sessions").update({
              status: "idle",
              last_activity: new Date().toISOString(),
              logout_time: null,
              ip_address: ip_address || null,
            }).eq("id", recentSession.id);
          }
        } else if (recentSession && sessionAge < 60000) {
          await supabase.from("sessions").update({
            status: sessionStatus,
            last_activity: new Date().toISOString(),
            logout_time: null,
            ip_address: ip_address || null,
          }).eq("id", recentSession.id);
        } else {
          // Close any old active/idle sessions for this device
          await supabase
            .from("sessions")
            .update({ status: "logged_out", logout_time: new Date().toISOString() })
            .eq("device_id", device_id)
            .in("status", ["active", "idle"]);

          // Look up user email from profiles
          let userEmail: string | null = null;
          if (company_id) {
            const { data: profile } = await supabase
              .from("profiles")
              .select("email")
              .eq("company_id", company_id)
              .ilike("username", username)
              .limit(1)
              .maybeSingle();
            userEmail = profile?.email ?? null;
          }

          await supabase.from("sessions").insert({
            device_id,
            username,
            email: userEmail,
            device_name: device_id,
            company_id: company_id || null,
            ip_address: ip_address || null,
            status: sessionStatus,
            idle_time_seconds: batchIdleSeconds,
          });
        }
      }
    }

    // Process screenshot events: upload base64 images to storage.
    // Each screenshot is independent of the others — upload them concurrently
    // instead of one-at-a-time, since this was the single slowest part of the request.
    const screenshotInserts: Array<{
      device_id: string;
      username: string;
      company_id: string | null;
      image_url: string;
      ts: number;
    }> = [];

    const cleanedEvents: IngestEvent[] = new Array(events.length);

    await Promise.all(
      events.map(async (event, index) => {
        const screenshotB64 = event.data?.image_base64 || event.data?.image;
        if (event.type === "screenshot" && screenshotB64 && screenshotCaptureEnabled) {
          const b64 = screenshotB64 as string;
          try {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const fileName = `${device_id}/${event.ts}-${crypto.randomUUID().slice(0, 8)}.jpg`;
            const { error: uploadError } = await supabase.storage
              .from("screenshots")
              .upload(fileName, bytes, {
                contentType: "image/jpeg",
                upsert: false,
              });
            if (uploadError) {
              console.error("Screenshot upload error:", uploadError);
            } else {
              // Store the bucket-relative path, not storage.getPublicUrl()'s
              // absolute URL: this function runs inside the Supabase CLI's
              // Docker network, where SUPABASE_URL resolves to the internal
              // Kong service address (http://kong:8000) — not reachable from
              // any browser. The frontend resolves this path against its own
              // browser-reachable Supabase URL (resolveScreenshotUrl in
              // src/lib/runtime-config.ts).
              screenshotInserts.push({
                device_id,
                username,
                company_id: company_id || null,
                image_url: fileName,
                ts: event.ts,
              });
            }
          } catch (e) {
            console.error("Screenshot decode error:", e);
          }
          // Add event without the heavy base64 payload
          cleanedEvents[index] = {
            type: event.type,
            ts: event.ts,
            data: { message: "Screenshot captured" },
          };
        } else if (event.type === "screenshot" && screenshotB64) {
          // Screenshot capture is disabled in this company's Settings — drop the
          // image entirely rather than uploading it or storing a placeholder row.
          cleanedEvents[index] = {
            type: event.type,
            ts: event.ts,
            data: { message: "Screenshot capture disabled for this company" },
          };
        } else {
          cleanedEvents[index] = event;
        }
      })
    );

    // Extract USB events and insert into usb_events table
    const usbInserts: Array<Record<string, unknown>> = [];
    for (const event of cleanedEvents) {
      if (event.type === "usb") {
        usbInserts.push({
          device_id,
          username,
          company_id: company_id || null,
          usb_device_name: event.data?.usb_device_name || event.data?.device || event.data?.name || "Unknown USB Device",
          usb_device_type: event.data?.device_type || event.data?.usb_device_type || "unknown",
          vendor_id: event.data?.vendor_id || event.data?.vid || null,
          product_id: event.data?.product_id || event.data?.pid || null,
          serial_number: event.data?.serial_number || event.data?.serial || null,
          action: event.data?.action || "connected",
          status: event.data?.action === "disconnected" || event.data?.action === "removed" ? "disconnected" : "active",
          ts: event.ts,
          duration_seconds: Number(event.data?.duration) || 0,
        });
      }
    }

    // Normalize event types before inserting
    const typeNormMap: Record<string, string> = {
      app: "app_usage",
      web: "web_activity",
      search: "search_query",
    };

    // Event types that are only used for device/session status — never store in events table
    const statusOnlyTypes = new Set(["heartbeat", "idle", "screensaver", "lock", "unlock", "sleep", "session"]);
    // Screenshot capture disabled for this company — the image was already dropped
    // above; don't store the now-imageless placeholder row in events either.
    if (!screenshotCaptureEnabled) statusOnlyTypes.add("screenshot");

    // Batch insert events (with base64 stripped from screenshots, status-only events excluded)
    const storableEvents = cleanedEvents.filter((e) => !statusOnlyTypes.has(e.type));
    const eventRows = storableEvents.map((e) => ({
      device_id,
      username,
      company_id: company_id || null,
      type: typeNormMap[e.type] || e.type,
      ts: e.ts,
      data: e.data || {},
    }));

    // Detect alerts from events
    const alertsToInsert: Array<{
      device_id: string;
      username: string;
      company_id: string | null;
      type: string;
      severity: string;
      message: string;
      ts: number;
    }> = [];

    // Helper: extract app/website name from an event for danger matching
    const extractAppOrSite = (event: IngestEvent): string => {
      const d = event.data || {};
      // Try various fields agents may send
      const raw = String(
        d.app_name || d.app || d.name || d.title || d.url || d.domain || d.site || ""
      ).toLowerCase();
      return raw;
    };

    // Collect newly detected danger apps/sites for auto-adding to app_rules
    const newDangerAutoAdds = new Set<string>();

    for (const event of events) {
      // Idle alert: fires once per idle_end whose duration crossed the configured
      // threshold — reuses the idle_start/idle_end events already in every batch,
      // no agent-side change needed.
      if (
        idleAlertsEnabled &&
        event.type === "idle" &&
        event.data?.action === "idle_end" &&
        Number(event.data?.duration ?? 0) >= idleAlertThresholdSeconds
      ) {
        const durationMinutes = Math.round(Number(event.data.duration) / 60);
        alertsToInsert.push({
          device_id,
          username,
          company_id: company_id || null,
          type: "idle",
          severity: "low",
          message: `User was idle for ${durationMinutes} minute${durationMinutes === 1 ? "" : "s"}`,
          ts: event.ts,
        });
      }

      // USB alert
      if (usbAlertsEnabled && event.type === "usb" && event.data?.action === "connected") {
        alertsToInsert.push({
          device_id,
          username,
          company_id: company_id || null,
          type: "usb",
          severity: "high",
          message: `USB device connected: ${event.data?.usb_device_name || event.data?.name || event.data?.device || "Unknown"}`,
          ts: event.ts,
        });
      }

      // Blacklisted app alert
      if (blacklistAlertsEnabled && (event.type === "app_usage" || event.type === "app") && blacklistedApps.length > 0) {
        const appName = String(event.data?.app_name || event.data?.app || event.data?.name || "");
        if (blacklistedApps.some((b) => appName.toLowerCase().includes(b.toLowerCase()))) {
          alertsToInsert.push({
            device_id,
            username,
            company_id: company_id || null,
            type: "blacklist",
            severity: "medium",
            message: `Blacklisted app detected: ${appName}`,
            ts: event.ts,
          });
          // Auto-add blacklisted app to danger category
          if (company_id) {
            newDangerAutoAdds.add(appName.toLowerCase().trim());
          }
        }
      }

      // Danger app/website alert: check app_usage, web_activity, web, app events
      if (
        dangerApps.length > 0 &&
        ["app_usage", "app", "web_activity", "web", "web_browse", "file"].includes(event.type)
      ) {
        const target = extractAppOrSite(event);
        if (target && dangerApps.some((d) => target.includes(d) || d.includes(target))) {
          const matchedRule = dangerApps.find((d) => target.includes(d) || d.includes(target));
          alertsToInsert.push({
            device_id,
            username,
            company_id: company_id || null,
            type: "danger_app",
            severity: "high",
            message: `Danger app/website detected: ${matchedRule || target}`,
            ts: event.ts,
          });
        }
      }

      // Bulk file deletion alert: only alert if 5+ deletes in this batch
      const deleteCount = events.filter(
        (ev) => ev.type === "file" && ev.data?.action === "deleted"
      ).length;
      if (
        bulkFileAlertsEnabled &&
        event.type === "file" &&
        event.data?.action === "deleted" &&
        deleteCount >= 5
      ) {
        // Only insert one alert for the whole batch, not per file
        if (!alertsToInsert.some((a) => a.type === "bulk_delete")) {
          alertsToInsert.push({
            device_id,
            username,
            company_id: company_id || null,
            type: "bulk_delete",
            severity: "high",
            message: `Bulk file deletion: ${deleteCount} files deleted in a single batch`,
            ts: event.ts,
          });
        }
      }

      // USB file transfer alert
      if (event.type === "file" && (event.data?.action === "usb_copy_to" || event.data?.action === "usb_copy_from")) {
        const direction = event.data.action === "usb_copy_to" ? "to" : "from";
        const usbName = event.data?.usb_device_name || "USB Drive";
        alertsToInsert.push({
          device_id,
          username,
          company_id: company_id || null,
          type: "usb_file_transfer",
          severity: "high",
          message: `File copied ${direction} USB (${usbName}): ${event.data?.path || "Unknown"}`,
          ts: event.ts,
        });
      }

      // Auto-detect websites from web events that trigger any alert and add to danger
      if (
        company_id &&
        ["web_activity", "web", "web_browse"].includes(event.type)
      ) {
        const url = String(event.data?.url || event.data?.domain || event.data?.site || "").toLowerCase().trim();
        if (url) {
          // Extract domain from URL
          let domain = url;
          try {
            if (url.startsWith("http")) {
              domain = new URL(url).hostname;
            }
          } catch { /* use raw value */ }
          // Check if this web event triggered a blacklist alert — auto-add domain to danger
          if (blacklistedApps.some((b) => url.includes(b.toLowerCase()) || domain.includes(b.toLowerCase()))) {
            newDangerAutoAdds.add(domain);
          }
        }
      }
    }

    const dangerAutoAddUpserts = company_id
      ? Array.from(newDangerAutoAdds)
          .filter((name) => name.length > 0 && !dangerApps.includes(name))
          .map((name) => ({
            company_id,
            app_name: name,
            category: "danger",
          }))
      : [];

    // All remaining writes are independent tables with no cross-dependencies —
    // fire them concurrently instead of one after another.
    const writes: Promise<unknown>[] = [];

    if (usbInserts.length > 0) {
      writes.push(
        supabase.from("usb_events").insert(usbInserts).then(({ error }) => {
          if (error) console.error("USB events insert error:", error);
        })
      );
    }

    if (storableEvents.length > 0) {
      writes.push(
        supabase.from("events").insert(eventRows).then(({ error }) => {
          if (error) console.error("Events insert error:", error);
        })
      );
    }

    if (screenshotInserts.length > 0) {
      writes.push(
        supabase.from("screenshots").insert(screenshotInserts).then(({ error }) => {
          if (error) console.error("Screenshots insert error:", error);
        })
      );
    }

    // Insert screenshots from payload (legacy image_url format)
    if (screenshots && screenshots.length > 0) {
      const screenshotRows = screenshots.map((s) => ({
        device_id,
        username,
        company_id: company_id || null,
        image_url: s.image_url,
        ts: s.ts,
      }));
      writes.push(
        supabase.from("screenshots").insert(screenshotRows).then(({ error }) => {
          if (error) console.error("Screenshots insert error:", error);
        })
      );
    }

    if (alertsToInsert.length > 0) {
      writes.push(
        supabase.from("alerts").insert(alertsToInsert).then(({ error }) => {
          if (error) console.error("Alerts insert error:", error);
        })
      );
    }

    // Auto-add newly detected danger apps/websites to app_rules as danger category
    if (dangerAutoAddUpserts.length > 0) {
      writes.push(
        supabase
          .from("app_rules")
          .upsert(dangerAutoAddUpserts, { onConflict: "company_id,app_name" })
          .then(({ error }) => {
            if (error) console.error("Auto-add danger rules error:", error);
          })
      );
    }

    // Storage Monitoring: record whether this device actually managed to watch
    // each share it was assigned — otherwise a bad path (too large/unreachable)
    // fails silently, visible only in that device's own agent.log. Scoped to
    // company_id so a device can never touch another company's share rows.
    if (share_status && share_status.length > 0 && company_id) {
      for (const s of share_status) {
        writes.push(
          supabase
            .from("monitored_shares")
            .update({
              last_watch_status: s.status,
              last_watch_error: s.status === "error" ? (s.error || "Unknown error") : null,
              last_reported_by: device_id,
              last_reported_at: new Date().toISOString(),
            })
            .eq("id", s.id)
            .eq("company_id", company_id)
            .then(({ error }) => {
              if (error) console.error("Share status update error:", error);
            })
        );
      }
    }

    await Promise.all(writes);

    return new Response(
      JSON.stringify({
        success: true,
        events_received: cleanedEvents.length,
        events_stored: storableEvents.length,
        events_filtered: cleanedEvents.length - storableEvents.length,
        screenshots_count: screenshotInserts.length,
        alerts_count: alertsToInsert.length,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Ingest error:", error);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
