import { useMemo, useState } from "react";
import { Monitor, Settings2 } from "lucide-react";
import { DeviceDetailsDialog } from "@/components/devices/DeviceDetailsDialog";
import { useAuth } from "@/hooks/useAuth";
import { computeStatus, type ComputedStatus, useDeviceStatuses } from "@/hooks/useDeviceStatus";
import { useLicense } from "@/hooks/useLicense";
import { useDevices } from "@/hooks/useSupabaseData";
import type { Tables } from "@/integrations/supabase/types";
import { deviceLimitNotice } from "@/lib/license-config";
import { buildDepartmentTree } from "@/lib/org";
import { serverNow } from "@/lib/serverClock";
import { Button, SearchInput, Segmented, Select } from "../components/controls";
import { type Column, DataTable, type Density } from "../components/DataTable";
import { DetailPanel } from "../components/DetailPanel";
import { Banner, EmptyState, Facts, Panel, Skeleton, StatusTag } from "../components/display";
import { useDepartments } from "../data/dashboard";
import { ago, dateTime, errorMessage, isoMs, plural } from "../format";
import { EnterpriseLayout } from "../layout/EnterpriseLayout";
import { useOpenItem } from "../useOpenItem";
import { usePersistedChoice } from "../usePersistedChoice";

const ALL = "__all__";
const UNASSIGNED = "__none__";
const STATUS_ORDER: Record<ComputedStatus, number> = { active: 0, idle: 1, offline: 2 };

interface Row { device: Tables<"devices">; department: string; status: ComputedStatus; seen: number | null; app: string | null }

export default function DevicesPage() {
  const { roles } = useAuth();
  const devices = useDevices();
  const departments = useDepartments();
  const { statuses, error: statusError } = useDeviceStatuses();
  const { data: license } = useLicense();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ComputedStatus | "all">("all");
  const [dept, setDept] = useState(ALL);
  const [density, setDensity] = usePersistedChoice<Density>("monisys-enterprise-density", ["default", "compact"]);
  const [openId, setOpenId] = useOpenItem("device");
  const [managing, setManaging] = useState(false);
  const canManage = roles.includes("admin") || roles.includes("manager");

  const rows = useMemo<Row[]>(() => {
    const names = new Map((departments.data ?? []).map((d) => [d.id, d.name]));
    return (devices.data ?? []).map((device) => {
      const live = statuses[device.device_id];
      const seen = isoMs(live?.last_seen ?? device.last_seen);
      return {
        device, seen, app: live?.last_app ?? null, status: live?.status ?? computeStatus(null, seen, serverNow()),
        department: device.department_id ? names.get(device.department_id) ?? "Unknown department" : "Unassigned",
      };
    });
  }, [devices.data, departments.data, statuses]);

  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(({ device: d }) =>
      (dept === ALL || (dept === UNASSIGNED ? !d.department_id : d.department_id === dept))
      && (!q || [d.device_id, d.username, d.ip_address, d.os].some((v) => v?.toLowerCase().includes(q))));
  }, [rows, search, dept]);
  const visible = status === "all" ? matching : matching.filter((r) => r.status === status);
  const count = (s: ComputedStatus) => matching.filter((r) => r.status === s).length;

  const columns = useMemo<Column<Row>[]>(() => [
    { key: "device", label: "Device", mono: true, sortValue: (r) => r.device.device_id, render: (r) => r.device.device_id },
    { key: "status", label: "Status", sortValue: (r) => STATUS_ORDER[r.status], render: (r) => <StatusTag status={r.status} /> },
    { key: "seen", label: "Last seen", sortValue: (r) => r.seen ?? 0, render: (r) => <span title={r.seen ? dateTime(r.seen) : undefined}>{ago(r.seen, serverNow())}</span> },
    { key: "user", label: "User", sortValue: (r) => r.device.username ?? "", render: (r) => r.device.username || "—" },
    { key: "department", label: "Department", muted: true, sortValue: (r) => r.department, render: (r) => r.department },
    { key: "os", label: "OS", muted: true, sortValue: (r) => r.device.os ?? "", render: (r) => r.device.os || "—" },
    { key: "ip", label: "IP address", mono: true, muted: true, render: (r) => r.device.ip_address || "—" },
    { key: "agent", label: "Agent", mono: true, sortValue: (r) => r.device.agent_version ?? "", render: (r) => r.device.agent_version || "—" },
  ], []);

  const open = openId ? rows.find((r) => r.device.id === openId) : undefined;
  const limitNotice = license ? deviceLimitNotice(license.usedDevices, license.maxDevices) : null;
  const clearFilters = () => { setSearch(""); setStatus("all"); setDept(ALL); };

  return (
    <EnterpriseLayout title="Devices">
      <div className="ms-toolbar">
        <Segmented label="Status" value={status} onChange={setStatus} options={[
          { value: "all", label: "All", count: matching.length }, { value: "active", label: "Active", count: count("active") },
          { value: "idle", label: "Idle", count: count("idle") }, { value: "offline", label: "Offline", count: count("offline") },
        ]} />
        <SearchInput label="Search device, user, IP or OS" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select label="Department" value={dept} onChange={(e) => setDept(e.target.value)} options={[
          { value: ALL, label: "All departments" }, { value: UNASSIGNED, label: "Unassigned" },
          ...buildDepartmentTree(departments.data ?? []).map((t) => ({ value: t.id, label: `${"\u00a0".repeat(t.depth * 3)}${t.name}` })),
        ]} />
        <span className="ms-grow" />
        <Segmented label="Row height" value={density} onChange={setDensity} options={[{ value: "default", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
      </div>

      {limitNotice ? <Banner tone="warning" title="Device limit">{limitNotice}</Banner> : null}
      {departments.error ? <Banner tone="warning" title="Departments could not be loaded">{errorMessage(departments.error)}</Banner> : null}
      {statusError ? <Banner tone="warning" title="Live activity could not be loaded">Online and offline come from the last check-in; active devices may show as idle. {errorMessage(statusError)}</Banner> : null}
      {devices.error ? (
        <Banner tone="destructive" title={devices.data ? "The list could not be refreshed" : "Devices could not be loaded"}
          action={<Button variant="outline" size="sm" loading={devices.isFetching} onClick={() => void devices.refetch()}>Try again</Button>}>{errorMessage(devices.error)}</Banner>
      ) : null}
      {openId && devices.data && !open ? (
        <Banner title="That device is not in your list" action={<Button variant="outline" size="sm" onClick={() => setOpenId(null)}>Dismiss</Button>}>It may have been removed, or belong to a department you cannot see.</Banner>
      ) : null}

      {devices.data ? (
        <Panel flush>
          {visible.length ? (
            <DataTable caption="Devices" columns={columns} rows={visible} rowId={(r) => r.device.id} rowLabel={(r) => r.device.device_id} density={density}
              activeId={open?.device.id} onOpen={(r) => setOpenId(r.device.id)} initialSort={{ key: "device", dir: "asc" }} />
          ) : rows.length ? (
            <EmptyState icon={Monitor} title="No devices match these filters" action={<Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>}>Try another status, department or search.</EmptyState>
          ) : <EmptyState icon={Monitor} title="No devices yet">Devices appear here after the agent is installed and checks in.</EmptyState>}
          <div className="ms-tablefoot">{visible.length.toLocaleString()} of {plural(rows.length, "device")}.{license?.maxDevices != null ? ` Your subscription allows ${license.maxDevices.toLocaleString()}.` : ""}</div>
        </Panel>
      ) : devices.error ? null : <Panel><Skeleton rows={8} label="Loading devices" /></Panel>}

      {open ? (
        <DetailPanel key={open.device.id} title={open.device.device_id} subtitle={`${open.device.username || "No user"}, ${open.department}`} onClose={() => setOpenId(null)}
          tags={<StatusTag status={open.status} />}
          actions={<Button variant="outline" icon={canManage ? Settings2 : Monitor} onClick={() => setManaging(true)}>{canManage ? "Timeline and settings" : "Timeline"}</Button>}>
          <Facts items={[
            { label: "Last seen", value: open.seen ? `${ago(open.seen, serverNow())} (${dateTime(open.seen)})` : "Never" },
            { label: "Last app", value: open.app || "—" },
            { label: "Operating system", value: open.device.os || "—" },
            { label: "IP address", value: open.device.ip_address || "—", mono: true },
            { label: "Agent version", value: open.device.agent_version || "—", mono: true },
            { label: "Registered", value: dateTime(isoMs(open.device.created_at) ?? NaN) },
          ]} />
        </DetailPanel>
      ) : null}
      {/* The existing dialog: 24-hour timeline, editing and removal, with the same permission checks. */}
      <DeviceDetailsDialog device={open?.device ?? null} open={managing && !!open} onOpenChange={setManaging} />
    </EnterpriseLayout>
  );
}
