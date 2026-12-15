/**
 * Input validation for monitored targets. Same rules as the database checks; the database is the
 * authority, this exists to give field-level feedback before a round trip.
 */
import { categorySupport, isIntegrationAllowed, isSourceAllowed } from "./capabilities";
import {
  AUDIT_INTEGRATIONS, ENVIRONMENTS, EVENT_CATEGORIES, EVENT_SOURCES, TARGET_TYPES,
  type TargetInput,
} from "./types";

export type FieldErrors = Partial<Record<keyof TargetInput | "location", string>>;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOST = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^\[?[0-9A-Fa-f:]{2,39}\]?$/;
const SHARE_CHARS = /^[^\\/:*?"<>|]{1,80}$/;
const isShareName = (s: string) => SHARE_CHARS.test(s) && !CONTROL.test(s);
const CREDENTIAL_REF = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;
const EXT = /^[a-z0-9]{1,16}$/;
export const MAX_INSPECT_BYTES = 2 * 1024 * 1024 * 1024;

export function isValidHost(h: string): boolean {
  return HOST.test(h) || IPV4.test(h) || (h.includes(":") && IPV6.test(h));
}

function hasTraversal(p: string): boolean {
  return p.split(/[\\/]+/).some((seg) => seg === "..");
}

/** POSIX absolute (/data) or Windows drive path (C:\data). */
export function isAbsoluteLocalPath(p: string): boolean {
  return /^\/(?!\/)/.test(p) || /^[A-Za-z]:[\\/]/.test(p);
}

function checkPath(p: string | null, label: string): string | undefined {
  if (!p) return `${label} is required`;
  if (p.length > 1024) return `${label} must be at most 1024 characters`;
  if (CONTROL.test(p)) return `${label} contains control characters`;
  if (!isAbsoluteLocalPath(p)) return `${label} must be absolute (e.g. /srv/data or D:\\Data)`;
  if (hasTraversal(p)) return `${label} must not contain '..'`;
  return undefined;
}

function checkSubPath(p: string | null): string | undefined {
  if (!p) return undefined;
  if (p.length > 1024) return "Sub-path must be at most 1024 characters";
  if (CONTROL.test(p)) return "Sub-path contains control characters";
  if (hasTraversal(p)) return "Sub-path must not contain '..'";
  return undefined;
}

/** Parse "\\server\share\sub\dir" (or //server/share) into its parts; null if not a UNC path. */
export function parseUnc(input: string): { server: string; share: string; subPath: string | null } | null {
  const m = /^(?:\\\\|\/\/)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+(.*))?$/.exec(input.trim());
  if (!m) return null;
  const sub = (m[3] ?? "").replace(/[\\/]+$/, "");
  return { server: m[1], share: m[2], subPath: sub ? sub.replace(/\//g, "\\") : null };
}

/** Parse "server:/export/path" into its parts; null if not that form. */
export function parseNfs(input: string): { server: string; export: string } | null {
  const m = /^([^:/\s]+|\[[0-9A-Fa-f:]+\]):(\/.*)$/.exec(input.trim());
  if (!m) return null;
  return { server: m[1].replace(/^\[|\]$/g, ""), export: m[2].replace(/\/+$/, "") || "/" };
}

export function normalizeExtension(e: string): string {
  return e.trim().replace(/^\*?\./, "").toLowerCase();
}

export function splitList(s: string): string[] {
  return s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
}

function checkPatterns(list: string[], label: string): string | undefined {
  if (list.length > 100) return `At most 100 ${label} patterns`;
  for (const p of list) {
    if (p.length > 256) return `${label} pattern too long: ${p.slice(0, 20)}…`;
    if (CONTROL.test(p)) return `${label} pattern contains control characters`;
  }
  return undefined;
}

function checkText(v: string | null, max: number, label: string): string | undefined {
  if (v && v.length > max) return `${label} must be at most ${max} characters`;
  if (v && CONTROL.test(v.replace(/[\n\r\t]/g, ""))) return `${label} contains control characters`;
  return undefined;
}

/** Validate a complete target. Returns field errors; empty object means valid. */
export function validateTarget(t: TargetInput): FieldErrors {
  const e: FieldErrors = {};
  const name = t.name.trim();
  if (!name || name.length > 120) e.name = "Display name must be 1–120 characters";
  e.description = checkText(t.description, 1000, "Description");

  if (!TARGET_TYPES.includes(t.targetType)) e.targetType = "Choose a target type";
  if (!EVENT_SOURCES.includes(t.eventSource)) e.eventSource = "Choose an event source";
  else if (!isSourceAllowed(t.targetType, t.eventSource)) e.eventSource = "This source is not available for the selected target type";

  if (t.targetType === "local") {
    e.path = checkPath(t.path, "Path");
    if (t.server || t.shareOrExport) e.location = "Local targets have no server or share";
  } else {
    if (!t.server || !isValidHost(t.server)) e.server = "Enter a valid host name or IP address";
    if (t.targetType === "smb") {
      if (!t.shareOrExport || !isShareName(t.shareOrExport)) e.shareOrExport = "Enter a share name (no slashes or reserved characters)";
    } else if (!t.shareOrExport || !t.shareOrExport.startsWith("/") || hasTraversal(t.shareOrExport) || t.shareOrExport.length > 1024 || CONTROL.test(t.shareOrExport)) {
      e.shareOrExport = "Enter an absolute export path (e.g. /exports/finance)";
    }
    e.subPath = checkSubPath(t.subPath);
    // The endpoint sensor and a reconciliation scanner need the path where the share is mounted on their host.
    if (t.eventSource === "endpoint_sensor" || t.eventSource === "reconciliation") {
      e.path = checkPath(t.path, "Mount path on the sensor host");
    } else if (t.path) {
      e.path = checkPath(t.path, "Mount path");
    }
  }

  if (!t.sensorDeviceId) e.sensorDeviceId = t.eventSource === "server_audit" ? "Choose the collector that reads the audit log" : "Choose the sensor that monitors this path";
  else if (t.sensorDeviceId.length > 256 || CONTROL.test(t.sensorDeviceId)) e.sensorDeviceId = "Invalid sensor id";

  if (t.eventSource === "server_audit") {
    if (!t.auditIntegration || !AUDIT_INTEGRATIONS.includes(t.auditIntegration) || !isIntegrationAllowed(t.targetType, t.auditIntegration)) {
      e.auditIntegration = "Choose an audit integration that matches the protocol";
    }
  } else if (t.auditIntegration) {
    e.auditIntegration = "An audit integration only applies to the server audit source";
  }

  if (t.eventSource === "reconciliation") {
    const i = t.reconcileIntervalMinutes;
    if (i === null || !Number.isInteger(i) || i < 5 || i > 1440) e.reconcileIntervalMinutes = "Scan interval must be 5–1440 minutes";
  } else if (t.reconcileIntervalMinutes !== null) {
    e.reconcileIntervalMinutes = "A scan interval only applies to polling / reconciliation";
  }

  e.includePatterns = checkPatterns(t.includePatterns, "Include");
  e.excludePatterns = checkPatterns(t.excludePatterns, "Exclude");
  if (t.fileExtensions.length > 100) e.fileExtensions = "At most 100 extensions";
  else {
    const bad = t.fileExtensions.find((x) => !EXT.test(x));
    if (bad !== undefined) e.fileExtensions = `Invalid extension "${bad}" (letters and digits only, e.g. pdf)`;
  }
  if (t.maxInspectBytes !== null && (!Number.isInteger(t.maxInspectBytes) || t.maxInspectBytes < 1 || t.maxInspectBytes > MAX_INSPECT_BYTES)) {
    e.maxInspectBytes = "Limit must be between 1 byte and 2 GiB";
  }

  if (t.eventCategories.length === 0) e.eventCategories = "Select at least one event category";
  else {
    const unknown = t.eventCategories.find((c) => !EVENT_CATEGORIES.includes(c));
    const unsupported = t.eventCategories.filter((c) => categorySupport(t.targetType, t.eventSource, c) === "unsupported");
    if (unknown) e.eventCategories = `Unknown category ${unknown}`;
    else if (unsupported.length) e.eventCategories = `Not available from this source: ${unsupported.join(", ")}`;
  }

  if (t.retentionDays !== null && (!Number.isInteger(t.retentionDays) || t.retentionDays < 1 || t.retentionDays > 3650)) {
    e.retentionDays = "Retention must be 1–3650 days";
  }
  if (t.credentialRef !== null) {
    if (!CREDENTIAL_REF.test(t.credentialRef)) e.credentialRef = "Use the secret's reference name (letters, digits, _ . : / -), not the secret itself";
    else if (t.targetType === "local") e.credentialRef = "Local targets do not use a credential";
  }
  if (t.tags.length > 20) e.tags = "At most 20 tags";
  else {
    const bad = t.tags.find((x) => !TAG.test(x));
    if (bad !== undefined) e.tags = `Invalid tag "${bad}"`;
  }
  e.owner = checkText(t.owner, 120, "Owner");
  e.businessUnit = checkText(t.businessUnit, 120, "Business unit");
  if (t.environment !== null && !ENVIRONMENTS.includes(t.environment)) e.environment = "Invalid environment";

  for (const k of Object.keys(e) as (keyof FieldErrors)[]) if (e[k] === undefined) delete e[k];
  return e;
}

/** Human-readable location: \\server\share\sub, server:/export/sub, or the local path. */
export function displayLocation(t: Pick<TargetInput, "targetType" | "path" | "server" | "shareOrExport" | "subPath">): string {
  if (t.targetType === "smb") {
    const sub = t.subPath ? `\\${t.subPath.replace(/^[\\/]+/, "").replace(/\//g, "\\")}` : "";
    return `\\\\${t.server ?? "?"}\\${t.shareOrExport ?? "?"}${sub}`;
  }
  if (t.targetType === "nfs") {
    const sub = t.subPath ? `/${t.subPath.replace(/^[\\/]+/, "")}` : "";
    return `${t.server ?? "?"}:${t.shareOrExport ?? "?"}${sub}`;
  }
  return t.path ?? "";
}
