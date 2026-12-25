import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, History, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useLicense } from "@/hooks/useLicense";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { usePeriodState } from "@/hooks/usePeriodState";
import { type Dashboard, latestActivityDay, lookbackRange, type PeriodRange } from "@/lib/analytics";
import { describeSilentAgents } from "@/lib/deviceStatus";
import { downloadText } from "@/lib/export-csv";
import { isPlanFeatureEnabled } from "@/lib/license-config";
import { buildDepartmentTree } from "@/lib/org";
import { Button, DateInput, IconButton, Segmented, Select } from "../components/controls";
import { Banner, EmptyState, Panel, Skeleton } from "../components/display";
import { ALL, exportDashboard, loadDashboard, type Scope, useDashboard, useDepartments, useEmployees } from "../data/dashboard";
import { errorMessage } from "../format";
import { EnterpriseLayout } from "../layout/EnterpriseLayout";
import {
  ActivityPanel, AiPanel, AttendancePanel, CategoriesPanel, ChangesPanel, Kpis, OpenAlertsPanel, RankingsPanel, TopEventsPanel, UsagePanel,
} from "./dashboardPanels";

const NBSP = "\u00a0";

export default function DashboardPage() {
  const period = usePeriodState("week");
  const { picker, range, kind } = period;
  const [scope, setScope] = useState<Scope>({ dept: ALL, employee: ALL });
  const departments = useDepartments();
  const employees = useEmployees();
  const dash = useDashboard(range, period.ready, scope);

  const deptName = useMemo(() => new Map((departments.data ?? []).map((d) => [d.id, d.name])), [departments.data]);
  const deptOptions = useMemo(() => [
    { value: ALL, label: "All departments" },
    ...buildDepartmentTree(departments.data ?? []).map((t) => ({ value: t.id, label: `${NBSP.repeat(t.depth * 3)}${t.name}` })),
  ], [departments.data]);
  const employeeOptions = useMemo(() => [
    { value: ALL, label: "All employees" },
    ...(employees.data ?? []).filter((x) => scope.dept === ALL || x.department_id === scope.dept)
      .map((x) => ({ value: x.id, label: `${x.full_name}${x.status === "archived" ? " (archived)" : ""}` })),
  ], [employees.data, scope.dept]);

  const exporting = useMutation({
    mutationFn: async () => {
      if (!dash.data || !range) throw new Error("There is nothing to export yet");
      const file = await exportDashboard(dash.data, range, deptName);
      downloadText(file.filename, file.csv);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const showDay = (day: string) => {
    if (kind === "custom") period.onKind("week");
    picker.onAnchor(day);
  };
  const filterError = departments.error ?? employees.error;
  const data = dash.data;

  return (
    <EnterpriseLayout title="Dashboard" actions={(
      <div className="ms-row">
        <IconButton icon={RefreshCw} label="Refresh" spinning={dash.isFetching} disabled={dash.isFetching || !range} onClick={() => void dash.refetch()} />
        <Button variant="outline" size="sm" icon={Download} loading={exporting.isPending} disabled={!data?.kpis.current} onClick={() => exporting.mutate()}>Export</Button>
      </div>
    )}>
      <div className="ms-toolbar">
        <Segmented label="Period" value={kind} onChange={period.onKind} options={[
          { value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "custom", label: "Custom" },
        ]} />
        {kind === "custom" ? (
          <div className="ms-row">
            <DateInput label="First day" value={picker.anchor} onValue={picker.onAnchor} />
            <span className="ms-muted">to</span>
            <DateInput label="Last day" value={picker.customEnd} onValue={picker.onCustomEnd} />
          </div>
        ) : (
          <div className="ms-row">
            <IconButton icon={ChevronLeft} label="Previous period" disabled={!range} onClick={() => picker.onShift(-1)} />
            <DateInput label="Date in period" value={picker.anchor} onValue={picker.onAnchor} />
            <IconButton icon={ChevronRight} label="Next period" disabled={!picker.canGoForward} onClick={() => picker.onShift(1)} />
          </div>
        )}
        {range ? <span className="ms-body-strong" aria-live="polite">{range.label}</span> : null}
        <span className="ms-grow" />
        <Select label="Department" options={deptOptions} value={scope.dept} onChange={(e) => setScope({ dept: e.target.value, employee: ALL })} />
        <Select label="Employee" options={employeeOptions} value={scope.employee} onChange={(e) => setScope({ ...scope, employee: e.target.value })} />
      </div>
      <p className="ms-note is-small">
        Times in {period.tz}{range ? `, compared with the previous ${range.days === 1 ? "day" : `${range.days} days`}` : ""}. Activity summaries refresh every 5 minutes.
        Ratings come from <Link className="ms-link" to="/admin/productivity-ratings">Productivity Ratings</Link>.
      </p>

      <SilentAgentsBanner dept={scope.dept} />
      {period.error ? <Banner tone="warning" title={period.error} /> : null}
      {period.prefsError ? <Banner tone="warning" title="Company settings could not be loaded">Times are shown in UTC. {errorMessage(period.prefsError)}</Banner> : null}
      {filterError ? <Banner tone="warning" title="Some filters could not be loaded">{errorMessage(filterError)}</Banner> : null}
      {dash.error ? (
        <Banner tone="destructive" title={data ? "The dashboard could not be refreshed" : "The dashboard could not be loaded"}
          action={<Button variant="outline" size="sm" loading={dash.isFetching} onClick={() => void dash.refetch()}>Try again</Button>}>{errorMessage(dash.error)}</Banner>
      ) : null}

      {data && range ? data.kpis.current
        ? <DashboardBody d={data} range={range} scope={scope} deptName={deptName} />
        // Keyed by what is shown: changing it drops a search still running for the old selection.
        : <NoActivity key={`${range.from}|${range.to}|${scope.dept}|${scope.employee}`} today={period.today} tz={period.tz} scope={scope} onShowDay={showDay} />
        : range && !dash.error ? <Panel><Skeleton rows={8} label="Loading the dashboard" /></Panel> : null}
    </EnterpriseLayout>
  );
}

/** Live and per department, like "Online now". */
function SilentAgentsBanner({ dept }: { dept: string }) {
  const { data, error } = useOnlineNow(dept);
  if (!data) return error ? <Banner tone="warning" title="Could not check whether all agents are reporting">{errorMessage(error)}</Banner> : null;
  if (data.silent.length === 0) return null;
  const { title, detail } = describeSilentAgents(data.silent, data.total);
  return <Banner tone="warning" title={title}>{detail} <Link className="ms-link" to="/devices">View devices</Link></Banner>;
}

function DashboardBody({ d, range, scope, deptName }: { d: Dashboard; range: PeriodRange; scope: Scope; deptName: ReadonlyMap<string, string> }) {
  const { data: license } = useLicense();
  const { current, previous } = d.kpis;
  if (!current) return null;
  const showAlerts = !!license?.isValid && isPlanFeatureEnabled(license.plan, "Alerts");
  const changes = <ChangesPanel d={d} deptName={deptName} />;
  return (
    <>
      <Kpis current={current} previous={previous} dept={scope.dept} />
      <div className="ms-grid2">
        <ActivityPanel d={d} range={range} />
        {showAlerts ? <OpenAlertsPanel /> : changes}
      </div>
      <div className="ms-grid2">
        <div className="ms-stack">
          <RankingsPanel d={d} deptName={deptName} />
          <div className="ms-grid2 is-even">
            <AttendancePanel range={range} scope={scope} />
            <AiPanel d={d} current={current} previous={previous} />
          </div>
        </div>
        <div className="ms-stack">
          {showAlerts ? changes : null}
          <TopEventsPanel range={range} dept={scope.dept} />
        </div>
      </div>
      <div className="ms-grid2 is-even">
        <CategoriesPanel d={d} total={current.active} />
        <UsagePanel d={d} />
      </div>
    </>
  );
}

function NoActivity({ today, tz, scope, onShowDay }: { today: string; tz: string; scope: Scope; onShowDay: (day: string) => void }) {
  const latest = useMutation({ mutationFn: async () => latestActivityDay((await loadDashboard(lookbackRange(today, tz), scope)).timeline) });
  // Callbacks passed to mutate() do not run once this component is gone.
  const show = () => latest.mutate(undefined, { onSuccess: (day) => { if (day) onShowDay(day); } });
  const filtered = scope.dept !== ALL || scope.employee !== ALL;
  return (
    <Panel>
      <EmptyState title="No activity recorded in this period" action={<Button size="sm" icon={History} loading={latest.isPending} onClick={show}>Show latest activity</Button>}>
        Check that agents are reporting (<Link className="ms-link" to="/devices">Devices</Link>) and that people are bound to employees
        (<Link className="ms-link" to="/admin/organization">Organization</Link>). Department managers only see employees in their departments.
      </EmptyState>
      <div aria-live="polite">
        {latest.isError ? <Banner tone="warning" title="Could not look for activity">{errorMessage(latest.error)}</Banner> : null}
        {latest.isSuccess && latest.data === null ? <Banner title={`No activity in the last 12 months${filtered ? " for this selection" : ""}`} /> : null}
      </div>
    </Panel>
  );
}
