/**
 * Effective health of a monitored target as shown in the console. Combines the configuration
 * (paused), what the sensor last reported, and how fresh that report is: a sensor that stopped
 * reporting is "stale" no matter what it said last.
 */
import type { StatusError, StorageTarget } from "./types";

export type HealthState = "paused" | "pending" | "stale" | "error" | "degraded" | "healthy";

/** Heartbeats are expected every minute from endpoint sensors and collectors. */
export const HEARTBEAT_STALE_MS = 5 * 60_000;

export function staleThresholdMs(t: Pick<StorageTarget, "eventSource" | "reconcileIntervalMinutes">): number {
  if (t.eventSource === "reconciliation") {
    const interval = Math.max(5, t.reconcileIntervalMinutes ?? 60);
    // Two missed scans plus slack before we call it stale.
    return (2 * interval + 5) * 60_000;
  }
  return HEARTBEAT_STALE_MS;
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : null;
}

export interface EffectiveHealth {
  state: HealthState;
  label: string;
  /** One sentence for screen readers and tooltips. */
  description: string;
  /** Freshest proof of life: heartbeat, or last scan for reconciliation. */
  lastSeenAt: string | null;
}

export function effectiveHealth(t: StorageTarget, now: number = Date.now()): EffectiveHealth {
  const s = t.status;
  const lastSeenIso = t.eventSource === "reconciliation" ? (s?.lastReconcileAt ?? s?.lastHeartbeatAt ?? null) : (s?.lastHeartbeatAt ?? null);
  const lastSeen = ms(lastSeenIso);

  if (!t.enabled) {
    return { state: "paused", label: "Paused", description: "Monitoring is paused. No events are collected for this target.", lastSeenAt: lastSeenIso };
  }
  if (!s || lastSeen === null) {
    return { state: "pending", label: "Awaiting sensor", description: "No heartbeat has been received from the assigned sensor yet. Nothing is being monitored until it reports.", lastSeenAt: null };
  }
  if (now - lastSeen > staleThresholdMs(t)) {
    return { state: "stale", label: "Stale", description: "The sensor has stopped reporting. Changes made since its last report are not being recorded.", lastSeenAt: lastSeenIso };
  }
  if (s.health === "error") {
    return { state: "error", label: "Error", description: "The sensor reports an error and is not collecting events.", lastSeenAt: lastSeenIso };
  }
  if (s.health === "degraded" || s.errors.length > 0) {
    return { state: "degraded", label: "Degraded", description: "The sensor is running but reported problems; some events may be missing.", lastSeenAt: lastSeenIso };
  }
  if (s.health === "unknown") {
    return { state: "pending", label: "Awaiting sensor", description: "The sensor is reachable but has not confirmed the watch is active.", lastSeenAt: lastSeenIso };
  }
  return { state: "healthy", label: "Healthy", description: "The sensor is reporting and the watch is active.", lastSeenAt: lastSeenIso };
}

export function isUnhealthy(state: HealthState): boolean {
  return state === "stale" || state === "error" || state === "degraded" || state === "pending";
}

/**
 * Distinguishes "nothing changed" from "nothing was observed". Only a healthy, fresh sensor lets us
 * say the absence of events means no changes occurred (within what that source can see).
 */
export function activityStatement(t: StorageTarget, now: number = Date.now()): string {
  const h = effectiveHealth(t, now);
  if (t.recentEventCount > 0) return `${t.recentEventCount} event${t.recentEventCount === 1 ? "" : "s"} in the last 24 h.`;
  switch (h.state) {
    case "healthy":
      return "Monitoring is healthy and no changes were reported in the last 24 h (within what this source can observe).";
    case "paused":
      return "No events: monitoring is paused.";
    default:
      return "No events observed — but the sensor is not healthy, so this does not mean nothing changed.";
  }
}

interface Remediation { title: string; steps: string[] }

const REMEDIATIONS: Record<string, Remediation> = {
  ACCESS_DENIED: { title: "Access denied", steps: ["Grant the sensor's service account read and list permission on the path (and 'Manage auditing' for server audit).", "Re-run Test connection."] },
  PATH_NOT_FOUND: { title: "Path not found", steps: ["Check the path exists on the sensor host and is spelled exactly as configured.", "For network targets, confirm the share is mounted at the configured mount path at boot."] },
  MOUNT_UNAVAILABLE: { title: "Mount unavailable", steps: ["Remount the share on the sensor host (check /etc/fstab, autofs or the mapped drive).", "Verify the server is reachable from the sensor (SMB: TCP 445, NFS: TCP 2049)."] },
  SERVER_UNREACHABLE: { title: "Server unreachable", steps: ["Check DNS resolution and routing from the sensor/collector to the server.", "Check firewalls between them (SMB 445, NFS 2049, audit API port)."] },
  CREDENTIAL_UNRESOLVED: { title: "Credential reference not found", steps: ["Create the secret in the collector host's secret store under the configured reference name.", "Or edit the target and correct the credential reference."] },
  CREDENTIAL_REJECTED: { title: "Credential rejected", steps: ["Rotate the secret in the secret store; the console never holds the value.", "Check the account is not locked or expired."] },
  AUDIT_POLICY_DISABLED: { title: "Server auditing is not enabled", steps: ["Enable object-access auditing (Windows: 'Audit File System' + SACLs; Samba: vfs_full_audit; NetApp: FPolicy/audit on the SVM; Linux: auditd rules).", "Run Test connection again; until then no server-side events are produced."] },
  NOTIFY_OVERFLOW: { title: "Change notifications overflowed", steps: ["Events were lost during a burst. Narrow the path, add exclude patterns, or disable recursion for noisy sub-trees.", "Add a reconciliation target for the same path to detect missed changes."] },
  WATCH_LIMIT: { title: "Watch limit reached", steps: ["On Linux raise fs.inotify.max_user_watches on the sensor host.", "Or narrow the monitored tree with exclude patterns."] },
  NOTIFY_UNSUPPORTED: { title: "Change notifications not supported on this mount", steps: ["The client does not receive change notifications for this mount (common with NFS).", "Switch the source to a server audit integration, or to polling / reconciliation."] },
  CLOCK_SKEW: { title: "Clock skew", steps: ["Synchronise the sensor host and the storage server with NTP; event times may be misordered until fixed."] },
  SOURCE_UNSUPPORTED: { title: "Sensor cannot provide this source", steps: ["The assigned device runs the endpoint agent, which only provides endpoint_sensor events.", "Assign a server-audit or reconciliation collector, or switch the target's source to endpoint sensor."] },
  WATCH_FAILED: { title: "Watch could not be started", steps: ["Check the agent log on the sensor host for the underlying error.", "Confirm the path is a local directory or a mounted share, then run Test connection."] },
  SCAN_TIMEOUT: { title: "Scan did not finish", steps: ["The tree is too large for the scan interval. Increase the interval or split the target into smaller paths."] },
};

export function remediationFor(err: Pick<StatusError, "code" | "message">): Remediation {
  return REMEDIATIONS[err.code] ?? { title: err.code || "Sensor error", steps: ["Check the sensor's local log for this error code.", "Run Test connection after any change."] };
}
