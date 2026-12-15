/**
 * What each event source can actually see, per target type. This is the honest contract shown to
 * administrators before they enable a target; the database rejects the `unsupported` cells too
 * (public.storage_category_supported in 20261202100000_storage_monitoring.sql).
 */
import type { Attribution, AuditIntegration, EventCategory, EventSource, Operation, TargetType } from "./types";

/**
 * observed    – the source reports the operation itself.
 * partial     – reported only in some conditions (OS, protocol, mount options, who made the change).
 * inferred    – derived by correlating other events or diffing state; never proof.
 * unsupported – the source cannot see it; the category is rejected.
 */
export type Support = "observed" | "partial" | "inferred" | "unsupported";
export type AttributionLevel = "verified" | "endpoint_user" | "none";

interface Cell {
  categories: Record<EventCategory, Support>;
  attribution: AttributionLevel;
}

const U: Support = "unsupported";

const ENDPOINT_LOCAL: Cell = {
  categories: { create: "observed", modify: "observed", delete: "observed", rename: "observed", read: U, permission: "partial", copy: "inferred", reconcile: U },
  attribution: "endpoint_user",
};
const ENDPOINT_SMB: Cell = {
  categories: { create: "partial", modify: "partial", delete: "partial", rename: "partial", read: U, permission: U, copy: "inferred", reconcile: U },
  attribution: "endpoint_user",
};
const ENDPOINT_NFS: Cell = ENDPOINT_SMB;
const AUDIT: Cell = {
  categories: { create: "observed", modify: "observed", delete: "observed", rename: "observed", read: "observed", permission: "observed", copy: "inferred", reconcile: U },
  attribution: "verified",
};
const RECONCILE: Cell = {
  categories: { create: "inferred", modify: "inferred", delete: "inferred", rename: "inferred", read: U, permission: "inferred", copy: U, reconcile: "observed" },
  attribution: "none",
};

const MATRIX: Record<TargetType, Partial<Record<EventSource, Cell>>> = {
  // Local paths are watched by the agent on that machine; a server audit integration does not apply.
  local: { endpoint_sensor: ENDPOINT_LOCAL, reconciliation: RECONCILE },
  smb: { endpoint_sensor: ENDPOINT_SMB, server_audit: AUDIT, reconciliation: RECONCILE },
  nfs: { endpoint_sensor: ENDPOINT_NFS, server_audit: AUDIT, reconciliation: RECONCILE },
};

export function sourcesFor(type: TargetType): EventSource[] {
  return Object.keys(MATRIX[type]) as EventSource[];
}

export function isSourceAllowed(type: TargetType, source: EventSource): boolean {
  return MATRIX[type][source] !== undefined;
}

export function categorySupport(type: TargetType, source: EventSource, category: EventCategory): Support {
  return MATRIX[type][source]?.categories[category] ?? "unsupported";
}

export function attributionLevel(type: TargetType, source: EventSource): AttributionLevel {
  return MATRIX[type][source]?.attribution ?? "none";
}

export function supportedCategories(type: TargetType, source: EventSource): EventCategory[] {
  const cell = MATRIX[type][source];
  if (!cell) return [];
  return (Object.entries(cell.categories) as [EventCategory, Support][]).filter(([, s]) => s !== "unsupported").map(([c]) => c);
}

/** Categories that will not be reliably observed: need an explicit acknowledgement before saving. */
export function limitedCategories(type: TargetType, source: EventSource, categories: readonly EventCategory[]): EventCategory[] {
  return categories.filter((c) => {
    const s = categorySupport(type, source, c);
    return s === "partial" || s === "inferred";
  });
}

export const AUDIT_INTEGRATIONS_BY_TYPE: Record<Exclude<TargetType, "local">, AuditIntegration[]> = {
  smb: ["windows_smb_audit", "samba_full_audit", "netapp_fpolicy", "other_nas"],
  nfs: ["linux_auditd_nfs", "netapp_fpolicy", "other_nas"],
};

export function isIntegrationAllowed(type: TargetType, integration: AuditIntegration): boolean {
  return type !== "local" && AUDIT_INTEGRATIONS_BY_TYPE[type].includes(integration);
}

export const LABELS = {
  targetType: { local: "Local path", smb: "SMB/CIFS share", nfs: "NFS export" } as Record<TargetType, string>,
  source: {
    endpoint_sensor: "Endpoint sensor",
    server_audit: "Server audit integration",
    reconciliation: "Polling / reconciliation",
  } as Record<EventSource, string>,
  integration: {
    windows_smb_audit: "Windows file server (Security log, object access auditing)",
    samba_full_audit: "Samba vfs_full_audit",
    linux_auditd_nfs: "Linux NFS server (auditd watch rules)",
    netapp_fpolicy: "NetApp ONTAP FPolicy / native audit",
    other_nas: "Other NAS (syslog / CEF audit feed)",
  } as Record<AuditIntegration, string>,
  category: {
    create: "Create",
    modify: "Modify / write",
    delete: "Delete",
    rename: "Rename / move",
    read: "Access / read",
    permission: "Permission / ownership change",
    copy: "Copy (inferred)",
    reconcile: "Scan / reconciliation findings",
  } as Record<EventCategory, string>,
  operation: {
    create: "Create", modify: "Modify", delete: "Delete", rename: "Rename", move: "Move", read: "Read",
    permission: "Permission change", ownership: "Ownership change", copy: "Copy", reconcile: "Scan finding",
  } as Record<Operation, string>,
  support: {
    observed: "Observed",
    partial: "Partial",
    inferred: "Inferred",
    unsupported: "Not available",
  } as Record<Support, string>,
  attribution: {
    verified: "Attributes events to the account recorded by the storage server.",
    endpoint_user: "Reports the user logged on to the sensor's machine. Changes made by other clients of the share are not attributed (or not seen).",
    none: "Cannot attribute events to a user: it only sees resulting state changes.",
  } as Record<AttributionLevel, string>,
};

/** Plain-language coverage notes for the chosen configuration. */
export function coverageNotes(type: TargetType, source: EventSource, integration: AuditIntegration | null, recursive: boolean): string[] {
  const notes: string[] = [];
  if (source === "endpoint_sensor") {
    if (type === "local") {
      notes.push("The agent receives change notifications from the local operating system. Read access is not reported by file-change notifications.");
      notes.push("Under heavy load the OS notification buffer can overflow; the sensor then reports an error and events in that window are lost. Pair with reconciliation if completeness matters.");
    } else {
      notes.push(`The sensor watches a mounted ${type === "smb" ? "SMB" : "NFS"} path. It sees changes the operating system reports to that client, which depends on the OS, protocol version, mount options and server.`);
      if (type === "nfs") {
        notes.push("NFS has no change-notification mechanism: changes made by other NFS clients or on the server itself are usually not reported to this client.");
      } else {
        notes.push("SMB change notifications for changes by other clients depend on the server; they carry no user identity and can be coalesced or dropped.");
      }
      notes.push("Use the storage server's native audit integration to attribute actions to users reliably.");
    }
    if (recursive && type !== "local") notes.push("Recursive watches on network mounts can be expensive and may be silently limited by the client.");
  }
  if (source === "server_audit") {
    notes.push("Events come from the storage server's own audit log, so actions by every client are covered and attributed to the account the server authenticated.");
    if (integration === "windows_smb_audit") notes.push("Requires 'Audit File System' / 'Audit Detailed File Share' and SACLs on the monitored folders; without SACLs nothing is logged.");
    if (integration === "samba_full_audit") notes.push("Requires vfs_full_audit on the share with the operations you collect enabled in full_audit:success / failure.");
    if (integration === "linux_auditd_nfs") notes.push("auditd sees the kernel NFS server's file operations. With AUTH_SYS (sec=sys), UIDs are asserted by the client and are not cryptographically verified; use Kerberos (sec=krb5*) for trustworthy identities.");
    if (integration === "netapp_fpolicy") notes.push("FPolicy or ONTAP native auditing must be enabled on the SVM for the protocols and operations you collect.");
    if (integration === "other_nas") notes.push("Coverage depends on what the NAS writes to its audit feed; confirm read and permission events are included before relying on them.");
  }
  if (source === "reconciliation") {
    notes.push("Periodic scans compare directory state. Files created and deleted between scans are never seen, and no user can be attributed.");
    notes.push("Renames are inferred by matching file IDs/inodes between scans; moves across shares appear as a delete and a create.");
  }
  notes.push("Copies are never observed directly: they are inferred from a read or create correlated with matching size or hash, and are labelled 'inferred'.");
  notes.push("A move within one filesystem appears as a rename; across filesystems or shares it appears as a create followed by a delete.");
  return notes;
}

/** What each per-event attribution value means, for tooltips and the event drawer. */
export const ATTRIBUTION_HELP: Record<Attribution, string> = {
  verified: "The storage server's audit record names this account.",
  reported: "The user logged on to the sensor's machine. For network shares this may not be who made the change.",
  unknown: "The source cannot identify who performed this action.",
};
