/**
 * Dashboard queries. Same database functions and cache keys as the current dashboard
 * (src/pages/WorkforcePage.tsx, src/components/analytics/dashboardSections.tsx), which keeps them
 * private to its components.
 */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { type Dashboard, parseDashboard, type PeriodRange, share } from "@/lib/analytics";
import { toCsv } from "@/lib/export-csv";

export const ALL = "__all__";
export const MAX_ATTENDANCE_DAYS = 93;

export interface Scope { dept: string; employee: string }
const deptArg = (dept: string) => (dept === ALL ? null : dept);
const employeeArg = (employee: string) => (employee === ALL ? null : [employee]);

export async function loadDashboard(range: PeriodRange, { dept, employee }: Scope): Promise<Dashboard> {
  const { data, error } = await supabase.rpc("dashboard_summary", {
    _from: range.from, _to: range.to, _department_id: deptArg(dept), _employee_ids: employeeArg(employee),
  });
  if (error) throw error;
  return parseDashboard(data);
}

export function useDashboard(range: PeriodRange | null, ready: boolean, scope: Scope) {
  return useQuery({
    queryKey: ["workforce-dashboard", range?.from, range?.to, scope.dept, scope.employee],
    enabled: !!range && ready,
    staleTime: 60_000,
    queryFn: () => {
      if (!range) throw new Error("Choose a period");
      return loadDashboard(range, scope);
    },
  });
}

export function useDepartments() {
  return useQuery({
    queryKey: ["workforce-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data;
    },
  });
}

export function useEmployees() {
  return useQuery({
    queryKey: ["workforce-employees"],
    queryFn: async () => {
      // RLS returns only employees in the caller's scope.
      const { data, error } = await supabase.from("employees").select("id, full_name, department_id, status").order("full_name").limit(5000);
      if (error) throw error;
      return data;
    },
  });
}

const eventsSchema = z.object({
  total: z.coerce.number(),
  previous_total: z.coerce.number(),
  by_rule: z.array(z.object({
    rule_id: z.string(), name: z.string(), type: z.string(), severity: z.string(), count: z.coerce.number(), previous_count: z.coerce.number(),
  })),
});

export function useTopEvents(range: PeriodRange, dept: string) {
  return useQuery({
    queryKey: ["dashboard-events", range.from, range.to, dept],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("events_report", { _from: range.from, _to: range.to, _department_id: deptArg(dept), _rule_ids: null });
      if (error) throw error;
      const parsed = eventsSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected events data");
      return parsed.data;
    },
  });
}

const counts = z.object({ workdays: z.number(), late: z.number(), early: z.number(), absent: z.number(), with_schedule: z.number().optional() });
const attendanceSchema = z.object({ current: counts, previous: counts });

export function useAttendance(range: PeriodRange, { dept, employee }: Scope) {
  return useQuery({
    queryKey: ["workforce-attendance", range.start, range.end, dept, employee],
    enabled: range.days <= MAX_ATTENDANCE_DAYS,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("attendance_counts", {
        _from: range.start, _to: range.end, _department_id: deptArg(dept), _employee_ids: employeeArg(employee),
      });
      if (error) throw error;
      const parsed = attendanceSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected attendance data");
      return parsed.data;
    },
  });
}

/** The CSV of a dashboard, after the export is in the audit log: if it cannot be recorded, it does not happen. */
export async function exportDashboard(d: Dashboard, range: PeriodRange, deptName: ReadonlyMap<string, string>): Promise<{ filename: string; csv: string }> {
  const { error } = await supabase.rpc("log_audit_event", {
    _action: "activity.export", _target_type: "workforce_dashboard", _details: { rows: d.employees.length, from: range.from, to: range.to },
  });
  if (error) throw new Error(`Export not recorded in the audit log: ${error.message}`);
  const csv = toCsv(
    ["employee", "department", "bound", "active_seconds", "productive_seconds", "unproductive_seconds", "productive_share_pct",
      "previous_active_seconds", "previous_productive_seconds", "previous_unproductive_seconds"],
    d.employees.map((r) => [
      r.name, r.department_id ? deptName.get(r.department_id) ?? "" : "", r.unbound ? "no" : "yes",
      r.active, r.productive, r.unproductive, share(r.productive, r.active) ?? "",
      r.previous_active, r.previous_productive, r.previous_unproductive,
    ]),
  );
  return { filename: `workforce-${range.start}-to-${range.end}.csv`, csv };
}
