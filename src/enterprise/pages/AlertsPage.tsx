import { useMemo, useState } from "react";
import { Check, CircleCheck, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Button, SearchInput, Segmented, Select } from "../components/controls";
import { type Column, DataTable } from "../components/DataTable";
import { DetailPanel } from "../components/DetailPanel";
import { Banner, EmptyState, Facts, Panel, SeverityTag, Skeleton, StatusTag } from "../components/display";
import { type Alert, ALERT_LIMIT, type AlertView, useAlertCounts, useAlertList, useUpdateAlerts } from "../data/alerts";
import { ago, dateTime, errorMessage, plural, severityRank } from "../format";
import { EnterpriseLayout } from "../layout/EnterpriseLayout";
import { useOpenItem } from "../useOpenItem";

const ALL = "all";
const SEVERITIES = [
  { value: ALL, label: "All severities" }, { value: "critical", label: "Critical" }, { value: "high", label: "High" },
  { value: "medium", label: "Medium" }, { value: "low", label: "Low" },
];

const baseColumns: Column<Alert>[] = [
  { key: "message", label: "Alert", wrap: true, sortValue: (a) => a.message, render: (a) => a.message },
  { key: "severity", label: "Severity", sortValue: (a) => severityRank(a.severity), render: (a) => <SeverityTag severity={a.severity} /> },
  { key: "type", label: "Type", muted: true, sortValue: (a) => a.type, render: (a) => a.type },
  { key: "device", label: "Device", mono: true, sortValue: (a) => a.device_id, render: (a) => a.device_id },
  { key: "user", label: "User", sortValue: (a) => a.username ?? "", render: (a) => a.username || "—" },
];
const statusColumn: Column<Alert> = {
  key: "status", label: "Status", sortValue: (a) => Number(a.resolved), render: (a) => <StatusTag status={a.resolved ? "resolved" : "open"} />,
};
const raisedColumn: Column<Alert> = {
  key: "raised", label: "Raised", align: "right", sortValue: (a) => a.ts, render: (a) => <span title={dateTime(a.ts * 1000)}>{ago(a.ts * 1000)}</span>,
};

export default function AlertsPage() {
  const { roles } = useAuth();
  // The database lets only these roles change alerts.
  const canChange = roles.includes("admin") || roles.includes("manager");
  const [view, setView] = useState<AlertView>("open");
  const [severity, setSeverity] = useState(ALL);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [openId, setOpenId] = useOpenItem("alert");
  const list = useAlertList(view);
  const counts = useAlertCounts();
  const update = useUpdateAlerts();

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list.data ?? []).filter((a) => (severity === ALL || a.severity === severity)
      && (!q || [a.message, a.device_id, a.username, a.type].some((v) => v?.toLowerCase().includes(q))));
  }, [list.data, severity, search]);
  const columns = useMemo(() => [...baseColumns, ...(view === "all" ? [statusColumn] : []), raisedColumn], [view]);

  // Only rows on screen count: a refresh or a filter can take a selected alert out of view.
  const picked = visible.filter((a) => selected.has(a.id));
  const toResolve = picked.filter((a) => !a.resolved);
  const open = openId ? list.data?.find((a) => a.id === openId) : undefined;

  /** Filters change what is on screen, so the selection starts over. */
  const refilter = (apply: () => void) => { apply(); setSelected(new Set()); };
  const clearFilters = () => refilter(() => { setSeverity(ALL); setSearch(""); });

  const change = (ids: string[], resolved: boolean, undoable = true) => {
    if (ids.length === 0 || update.isPending) return;
    const verb = resolved ? "resolved" : "reopened";
    update.mutate({ ids, resolved }, {
      onSuccess: ({ changed, requested, error }) => {
        const undo = undoable && changed.length ? { action: { label: "Undo", onClick: () => change(changed, !resolved, false) } } : {};
        if (error) toast.error(`${changed.length} of ${requested} ${verb}: ${errorMessage(error)}`, undo);
        else if (changed.length === 0) toast.warning(`Nothing was ${verb}. Someone may have changed ${requested === 1 ? "it" : "them"} already.`);
        else if (changed.length < requested) toast.warning(`${changed.length} of ${requested} ${verb}. The others had already changed.`, undo);
        else toast.success(`${plural(changed.length, "alert")} ${verb}`, undo);
        setSelected(new Set());
        if (resolved && view === "open" && openId && changed.includes(openId)) setOpenId(null);
      },
      onError: (e) => toast.error(`Alerts were not ${verb}: ${errorMessage(e)}`),
    });
  };

  const total = counts.data ? { open: counts.data.open, resolved: counts.data.resolved, all: counts.data.open + counts.data.resolved } : null;
  const truncated = list.data?.length === ALERT_LIMIT;

  return (
    <EnterpriseLayout title="Alerts">
      <div className="ms-toolbar">
        <Segmented label="Alert status" value={view} onChange={(v) => refilter(() => setView(v))} options={[
          { value: "open", label: "Open", count: total?.open }, { value: "resolved", label: "Resolved", count: total?.resolved }, { value: "all", label: "All", count: total?.all },
        ]} />
        <SearchInput label="Search alert, device or user" value={search} onChange={(e) => refilter(() => setSearch(e.target.value))} />
        <span className="ms-grow" />
        <Select label="Severity" value={severity} onChange={(e) => refilter(() => setSeverity(e.target.value))} options={SEVERITIES} />
      </div>

      {list.error ? (
        <Banner tone="destructive" title={list.data ? "The list could not be refreshed" : "Alerts could not be loaded"}
          action={<Button variant="outline" size="sm" loading={list.isFetching} onClick={() => void list.refetch()}>Try again</Button>}>{errorMessage(list.error)}</Banner>
      ) : null}
      {openId && list.data && !open ? (
        <Banner title="That alert is not in this list" action={view === "all"
          ? <Button variant="outline" size="sm" onClick={() => setOpenId(null)}>Dismiss</Button>
          : <Button variant="outline" size="sm" onClick={() => refilter(() => setView("all"))}>Show all alerts</Button>}>
          {view === "all" ? "It may have been deleted by the retention policy." : "Its status may have changed."}
        </Banner>
      ) : null}

      {picked.length ? (
        <div className="ms-bulk" role="region" aria-label="Bulk actions">
          <strong aria-live="polite">{plural(picked.length, "alert")} selected</strong>
          <Button size="sm" icon={Check} loading={update.isPending} disabled={!toResolve.length} onClick={() => setConfirming(true)}>Resolve {toResolve.length}</Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear selection</Button>
        </div>
      ) : null}

      {list.data ? (
        <Panel flush>
          {visible.length ? (
            <DataTable key={view} caption="Alerts" columns={columns} rows={visible} rowId={(a) => a.id} rowLabel={(a) => a.message}
              selected={canChange ? selected : undefined} onSelected={setSelected} activeId={open?.id} onOpen={(a) => setOpenId(a.id)}
              initialSort={view === "open" ? { key: "severity", dir: "asc" } : { key: "raised", dir: "desc" }} />
          ) : list.data.length ? (
            <EmptyState title="No alerts match these filters" action={<Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>} />
          ) : <EmptyState icon={CircleCheck} title={view === "open" ? "No open alerts" : "No alerts here"}>Alerts are created automatically by monitoring agents.</EmptyState>}
          <div className="ms-tablefoot">
            {plural(visible.length, "alert")} shown.{truncated ? ` Only the newest ${ALERT_LIMIT.toLocaleString()} are loaded; older ones are not in this list.` : ""}
          </div>
        </Panel>
      ) : list.error ? null : <Panel><Skeleton rows={8} label="Loading alerts" /></Panel>}

      {open ? (
        <DetailPanel key={open.id} title={open.message} subtitle={`Raised ${dateTime(open.ts * 1000)}`} onClose={() => setOpenId(null)}
          tags={<><SeverityTag severity={open.severity} /><StatusTag status={open.resolved ? "resolved" : "open"} /></>}
          actions={canChange ? (
            <Button variant={open.resolved ? "outline" : "primary"} icon={open.resolved ? RotateCcw : Check} loading={update.isPending} onClick={() => change([open.id], !open.resolved)}>
              {open.resolved ? "Reopen alert" : "Resolve alert"}
            </Button>
          ) : null}>
          <Facts items={[
            { label: "Device", value: open.device_id, mono: true }, { label: "User", value: open.username || "—" }, { label: "Type", value: open.type },
          ]} />
          {canChange ? null : <p className="ms-note">Only admins and managers can resolve alerts.</p>}
        </DetailPanel>
      ) : null}
      {confirming && toResolve.length ? (
        <ConfirmDialog title={`Resolve ${plural(toResolve.length, "alert")}?`} description="They move to Resolved for everyone in your company. You can reopen them later."
          actionLabel={`Resolve ${toResolve.length}`} onCancel={() => setConfirming(false)}
          onConfirm={() => { setConfirming(false); change(toResolve.map((a) => a.id), true); }} />
      ) : null}
    </EnterpriseLayout>
  );
}
