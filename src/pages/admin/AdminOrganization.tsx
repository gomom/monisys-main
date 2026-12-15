import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Loader2, Plus, Save, Trash2, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import {
  buildDepartmentTree, nameFromUsername, normalizeIdentity, parentOptions, productiveShare,
  validateEmployeeInput, WEEK_DAYS,
} from "@/lib/org";
import { formatDuration, formatInZone, isValidTimeZone, timeZoneOptions } from "@/lib/time-zone";
import { isStaff } from "@/lib/roles";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";

type Dept = Database["public"]["Tables"]["departments"]["Row"];
type Employee = Database["public"]["Tables"]["employees"]["Row"];
type Identity = Database["public"]["Tables"]["employee_identities"]["Row"];
type Totals = Database["public"]["Functions"]["employee_activity_totals"]["Returns"][number];
type Unbound = Database["public"]["Functions"]["list_unbound_identities"]["Returns"][number];

const NONE = "__none__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Failed to load");

export default function AdminOrganization() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();

  const deptQ = useQuery({
    queryKey: ["org-departments", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("*").eq("company_id", companyId as string).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const empQ = useQuery({
    queryKey: ["org-employees", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("*").eq("company_id", companyId as string).order("full_name").limit(5000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const idQ = useQuery({
    queryKey: ["org-identities", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("employee_identities").select("*").eq("company_id", companyId as string).limit(10000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const refresh = () => {
    for (const k of ["org-departments", "org-employees", "org-identities", "org-unbound", "org-totals", "org-accounts"]) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  };

  return (
    <AppLayout title="Organization" subtitle="Departments, monitored employees and the agent identities bound to them">
      {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
        <Tabs defaultValue="employees" className="space-y-4">
          <TabsList>
            <TabsTrigger value="employees">Employees</TabsTrigger>
            <TabsTrigger value="unbound">Unassigned activity</TabsTrigger>
            <TabsTrigger value="departments">Departments</TabsTrigger>
            <TabsTrigger value="company">Time zone & week</TabsTrigger>
          </TabsList>
          <TabsContent value="employees">
            <EmployeesSection companyId={companyId} departments={deptQ.data ?? []} employees={empQ.data ?? []}
              identities={idQ.data ?? []} loading={empQ.isLoading || idQ.isLoading} error={empQ.error ?? idQ.error} onChange={refresh} />
          </TabsContent>
          <TabsContent value="unbound">
            <UnboundSection departments={deptQ.data ?? []} employees={empQ.data ?? []} companyId={companyId} onChange={refresh} />
          </TabsContent>
          <TabsContent value="departments">
            <DepartmentsSection companyId={companyId} departments={deptQ.data ?? []} employees={empQ.data ?? []}
              loading={deptQ.isLoading} error={deptQ.error} onChange={refresh} />
          </TabsContent>
          <TabsContent value="company">
            <CompanySection companyId={companyId} />
          </TabsContent>
        </Tabs>
      )}
    </AppLayout>
  );
}

// ---------------------------------------------------------------------------------------------
function EmployeesSection({ companyId, departments, employees, identities, loading, error, onChange }: {
  companyId: string; departments: Dept[]; employees: Employee[]; identities: Identity[];
  loading: boolean; error: unknown; onChange: () => void;
}) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [dept, setDept] = useState(NONE);
  const [filter, setFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [saving, setSaving] = useState(false);
  const tree = useMemo(() => buildDepartmentTree(departments), [departments]);
  const deptPath = useMemo(() => new Map(tree.map((d) => [d.id, d.path])), [tree]);
  const idsByEmployee = useMemo(() => {
    const m = new Map<string, Identity[]>();
    for (const i of identities) m.set(i.employee_id, [...(m.get(i.employee_id) ?? []), i]);
    return m;
  }, [identities]);

  // Console accounts that can be linked for self-monitoring (My activity), with their roles.
  const accountsQ = useQuery({
    queryKey: ["org-accounts", companyId],
    queryFn: async () => {
      const [p, r] = await Promise.all([
        supabase.from("profiles").select("user_id, email, status").eq("company_id", companyId).eq("status", "approved").order("email"),
        supabase.from("user_roles").select("user_id, role").eq("company_id", companyId),
      ]);
      if (p.error) throw p.error;
      if (r.error) throw r.error;
      const roles = new Map<string, string[]>();
      for (const x of r.data ?? []) roles.set(x.user_id, [...(roles.get(x.user_id) ?? []), x.role]);
      return (p.data ?? []).map((a) => ({ userId: a.user_id, email: a.email ?? a.user_id, roles: roles.get(a.user_id) ?? [] }));
    },
  });
  const linkedTo = useMemo(() => new Map(employees.filter((e) => e.user_id).map((e) => [e.user_id as string, e.full_name])), [employees]);
  const linkAccount = async (emp: Employee, userId: string) => {
    const next = userId === NONE ? null : userId;
    if (next && linkedTo.has(next)) return toast.error(`That account is already linked to ${linkedTo.get(next)}`);
    const acct = accountsQ.data?.find((a) => a.userId === next);
    if (acct && isStaff(acct.roles)
        && !window.confirm(`${acct.email} also has a staff role (${acct.roles.join(", ")}) and keeps seeing team data. Link anyway?`)) return;
    await update(emp.id, { user_id: next });
  };

  // Last 7 days of activity, from the hourly rollups.
  const totalsQ = useQuery({
    queryKey: ["org-totals", companyId],
    queryFn: async () => {
      const to = new Date();
      const from = new Date(to.getTime() - 7 * 86400_000);
      const { data, error: e } = await supabase.rpc("employee_activity_totals", { _from: from.toISOString(), _to: to.toISOString() });
      if (e) throw e;
      return new Map((data ?? []).filter((t) => t.employee_id).map((t) => [t.employee_id as string, t]));
    },
  });

  const add = async () => {
    const problem = validateEmployeeInput({ fullName, email, title });
    if (problem) return toast.error(problem);
    setSaving(true);
    const { error: e } = await supabase.from("employees").insert({
      company_id: companyId, full_name: fullName.trim(), email: email.trim() || null, title: title.trim() || null,
      department_id: dept === NONE ? null : dept,
    });
    setSaving(false);
    if (e) return toast.error(e.message);
    setFullName(""); setEmail(""); setTitle("");
    toast.success("Employee added");
    onChange();
  };
  const update = async (id: string, patch: Database["public"]["Tables"]["employees"]["Update"]) => {
    const { error: e } = await supabase.from("employees").update(patch).eq("id", id);
    if (e) toast.error(e.message); else onChange();
  };
  const { confirm, dialog } = useConfirmChange();
  const remove = async (emp: Employee) => {
    const reason = await confirm({
      title: `Delete ${emp.full_name}?`, actionLabel: "Delete employee", destructive: true,
      consequences: [
        "Their activity stays, but shows as unassigned in every report.",
        "Their agent identities, schedule assignments, time off and offline time are removed.",
        "Archive instead to keep their history attributed.",
      ],
    });
    if (reason === null) return;
    const { error: e } = await withReason(supabase.from("employees").delete().eq("id", emp.id), reason);
    if (e) toast.error(e.message); else { toast.success("Employee deleted"); onChange(); }
  };

  const needle = filter.trim().toLowerCase();
  const rows = employees.filter((e) => (showArchived || e.status === "active")
    && (!needle || e.full_name.toLowerCase().includes(needle) || (e.email ?? "").includes(needle)
      || (idsByEmployee.get(e.id) ?? []).some((i) => i.value.includes(needle))));

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      {dialog}
      <h2 className="font-semibold">Monitored employees</h2>
      <p className="text-xs text-muted-foreground">
        An employee is a person whose activity is reported by agents. Bind each one to the Windows usernames or devices the agent reports
        (usernames take precedence). Binding applies to past activity too. Linking a console account (for example one invited with the
        Employee role) lets that person see their own activity under My activity, and nothing else.
      </p>
      <div className="grid gap-2 md:grid-cols-5">
        <Input placeholder="Full name" value={fullName} maxLength={128} onChange={(e) => setFullName(e.target.value)} />
        <Input placeholder="Email (optional)" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} />
        <Input placeholder="Title (optional)" value={title} maxLength={128} onChange={(e) => setTitle(e.target.value)} />
        <DeptSelect tree={tree} value={dept} onChange={setDept} />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add employee</Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" placeholder="Search name, email or identity" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="flex items-center gap-2 text-sm"><Checkbox aria-label="Show archived" checked={showArchived} onCheckedChange={(v) => setShowArchived(v === true)} /> Show archived</label>
        {totalsQ.error ? <span className="text-xs text-destructive">Activity totals unavailable: {errMsg(totalsQ.error)}</span> : null}
      </div>
      {error ? <p className="text-sm text-destructive">{errMsg(error)}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Name</TableHead><TableHead>Department</TableHead><TableHead>Identities</TableHead>
          <TableHead className="text-right">Active, 7 days</TableHead><TableHead className="text-right">Productive</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={6}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && rows.length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">No employees yet. Add one above, or create them from "Unassigned activity".</TableCell></TableRow>}
          {rows.map((e) => {
            const t: Totals | undefined = totalsQ.data?.get(e.id);
            const share = productiveShare(t);
            return (
              <TableRow key={e.id} className={e.status === "archived" ? "opacity-60" : undefined}>
                <TableCell className="min-w-[240px]">
                  <div className="font-medium">{e.full_name} {e.status === "archived" && <Badge variant="outline">archived</Badge>}</div>
                  <div className="text-xs text-muted-foreground">{[e.title, e.email].filter(Boolean).join(" · ") || "—"}</div>
                  <Select value={e.user_id ?? NONE} onValueChange={(v) => void linkAccount(e, v)}>
                    <SelectTrigger className="mt-1 h-7 w-full max-w-[260px] text-xs" aria-label={`Console account for ${e.full_name}`}><SelectValue /></SelectTrigger>
                    <SelectContent className="max-h-72">
                      <SelectItem value={NONE}>No console account</SelectItem>
                      {e.user_id && !accountsQ.data?.some((a) => a.userId === e.user_id) ? <SelectItem value={e.user_id}>Linked account (not approved)</SelectItem> : null}
                      {(accountsQ.data ?? []).filter((a) => a.userId === e.user_id || !linkedTo.has(a.userId)).map((a) => (
                        <SelectItem key={a.userId} value={a.userId}>{a.email}{a.roles.length ? ` (${a.roles.join(", ")})` : ""}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell className="min-w-[180px]">
                  <DeptSelect tree={tree} value={e.department_id ?? NONE}
                    onChange={(v) => void update(e.id, { department_id: v === NONE ? null : v })} />
                  {e.department_id && !deptPath.has(e.department_id) ? <span className="text-xs text-muted-foreground">unknown department</span> : null}
                </TableCell>
                <TableCell><IdentityEditor companyId={companyId} employeeId={e.id} identities={idsByEmployee.get(e.id) ?? []} onChange={onChange} /></TableCell>
                <TableCell className="text-right tabular-nums">{totalsQ.isLoading ? "…" : formatDuration(t?.active_seconds ?? 0)}</TableCell>
                <TableCell className="text-right tabular-nums">{share === null ? "—" : `${share}%`}</TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <Button size="icon" variant="ghost" aria-label={e.status === "active" ? "Archive employee" : "Restore employee"}
                    onClick={() => void update(e.id, { status: e.status === "active" ? "archived" : "active" })}>
                    {e.status === "active" ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Delete employee" onClick={() => void remove(e)}><Trash2 className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function IdentityEditor({ companyId, employeeId, identities, onChange }: {
  companyId: string; employeeId: string; identities: Identity[]; onChange: () => void;
}) {
  const [kind, setKind] = useState<"username" | "device">("username");
  const [value, setValue] = useState("");
  const add = async () => {
    const v = normalizeIdentity(value);
    if (!v) return toast.error("Identity must be 1-256 characters");
    const { error } = await supabase.from("employee_identities").insert({ company_id: companyId, employee_id: employeeId, kind, value: v });
    if (error) return toast.error(error.code === "23505" ? `"${v}" is already bound to an employee` : error.message);
    setValue("");
    onChange();
  };
  const remove = async (id: string) => {
    const { error } = await supabase.from("employee_identities").delete().eq("id", id);
    if (error) toast.error(error.message); else onChange();
  };
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {identities.map((i) => (
          <Badge key={i.id} variant="secondary" className="gap-1 font-mono text-[11px]">
            {i.kind === "device" ? "device: " : ""}{i.value}
            <button type="button" aria-label={`Unbind ${i.value}`} onClick={() => void remove(i.id)}><X className="h-3 w-3" /></button>
          </Badge>
        ))}
        {identities.length === 0 && <span className="text-xs text-muted-foreground">not bound</span>}
      </div>
      <div className="flex gap-1">
        <Select value={kind} onValueChange={(v) => setKind(v as "username" | "device")}>
          <SelectTrigger className="h-7 w-[96px] text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="username">Username</SelectItem><SelectItem value="device">Device</SelectItem></SelectContent>
        </Select>
        <Input className="h-7 text-xs" placeholder={kind === "username" ? "e.g. corp\\alice" : "device id"} value={value} maxLength={256}
          onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <Button size="sm" variant="outline" className="h-7" onClick={() => void add()} aria-label="Bind identity"><Plus className="h-3 w-3" /></Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function UnboundSection({ companyId, departments, employees, onChange }: {
  companyId: string; departments: Dept[]; employees: Employee[]; onChange: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dept, setDept] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const tree = useMemo(() => buildDepartmentTree(departments), [departments]);
  const q = useQuery({
    queryKey: ["org-unbound", companyId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("list_unbound_identities", { _days: 30 });
      if (error) throw error;
      return data ?? [];
    },
  });
  const usernames = (q.data ?? []).filter((u) => u.kind === "username");
  const toggle = (v: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(v); else n.delete(v); return n; });

  const createSelected = async () => {
    if (selected.size === 0) return toast.error("Select at least one username");
    if (selected.size > 500) return toast.error("At most 500 at a time");
    setBusy(true);
    const { data, error } = await supabase.rpc("create_employees_from_identities", {
      _usernames: [...selected], _department_id: dept === NONE ? null : dept,
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`${data ?? 0} employee(s) created`);
    setSelected(new Set());
    onChange();
  };
  const bindTo = async (u: Unbound, employeeId: string) => {
    const { error } = await supabase.from("employee_identities").insert({ company_id: companyId, employee_id: employeeId, kind: u.kind, value: u.value });
    if (error) return toast.error(error.message);
    toast.success(`${u.value} bound`);
    onChange();
  };
  const active = employees.filter((e) => e.status === "active");

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Unassigned activity (last 30 days)</h2>
      <p className="text-xs text-muted-foreground">
        Usernames and devices that reported activity but are not bound to an employee. Department managers do not see unassigned activity.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">Create employees for the selected usernames in</span>
        <div className="w-56"><DeptSelect tree={tree} value={dept} onChange={setDept} /></div>
        <Button onClick={() => void createSelected()} disabled={busy || selected.size === 0}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Create {selected.size || ""}
        </Button>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead className="w-8">
            <Checkbox aria-label="Select all usernames" checked={usernames.length > 0 && usernames.every((u) => selected.has(u.value))}
              onCheckedChange={(v) => setSelected(v === true ? new Set(usernames.map((u) => u.value)) : new Set())} />
          </TableHead>
          <TableHead>Identity</TableHead><TableHead>Devices</TableHead><TableHead className="text-right">Active</TableHead>
          <TableHead>Last seen</TableHead><TableHead>Bind to existing employee</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {q.isLoading && <TableRow><TableCell colSpan={6}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!q.isLoading && (q.data ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">All recent activity is assigned.</TableCell></TableRow>}
          {(q.data ?? []).map((u) => (
            <TableRow key={`${u.kind}:${u.value}`}>
              <TableCell>{u.kind === "username" ? <Checkbox aria-label={`Select ${u.value}`} checked={selected.has(u.value)} onCheckedChange={(v) => toggle(u.value, v === true)} /> : null}</TableCell>
              <TableCell className="font-mono text-xs">{u.kind === "device" ? "device: " : ""}{u.value}
                {u.kind === "username" ? <div className="font-sans text-xs text-muted-foreground">new employee: {nameFromUsername(u.value)}</div> : null}</TableCell>
              <TableCell className="font-mono text-xs">{u.device_ids.join(", ")}</TableCell>
              <TableCell className="text-right tabular-nums">{formatDuration(u.active_seconds)}</TableCell>
              <TableCell className="text-xs">{formatInZone(u.last_seen, Intl.DateTimeFormat().resolvedOptions().timeZone)}</TableCell>
              <TableCell className="min-w-[180px]">
                <Select value="" onValueChange={(v) => void bindTo(u, v)}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Choose employee" /></SelectTrigger>
                  <SelectContent>{active.map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function DepartmentsSection({ companyId, departments, employees, loading, error, onChange }: {
  companyId: string; departments: Dept[]; employees: Employee[]; loading: boolean; error: unknown; onChange: () => void;
}) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState(NONE);
  const [saving, setSaving] = useState(false);
  const tree = useMemo(() => buildDepartmentTree(departments), [departments]);
  const headcount = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of employees) if (e.department_id && e.status === "active") m.set(e.department_id, (m.get(e.department_id) ?? 0) + 1);
    return m;
  }, [employees]);

  const add = async () => {
    const n = name.trim();
    if (n.length < 1 || n.length > 128) return toast.error("Name must be 1-128 characters");
    setSaving(true);
    const { error: e } = await supabase.from("departments").insert({ company_id: companyId, name: n, parent_id: parent === NONE ? null : parent });
    setSaving(false);
    if (e) return toast.error(e.message);
    setName("");
    onChange();
  };
  const setParentOf = async (id: string, v: string) => {
    const { error: e } = await supabase.from("departments").update({ parent_id: v === NONE ? null : v }).eq("id", id);
    if (e) toast.error(e.message); else onChange();
  };
  const { confirm, dialog } = useConfirmChange();
  const remove = async (d: Dept) => {
    const people = employees.filter((e) => e.department_id === d.id && e.status === "active").length;
    const subs = departments.filter((x) => x.parent_id === d.id).length;
    const reason = await confirm({
      title: `Delete "${d.name}"?`, actionLabel: "Delete department", destructive: true,
      consequences: [
        `${people} active ${people === 1 ? "employee loses" : "employees lose"} their department.`,
        `${subs} sub-${subs === 1 ? "department moves" : "departments move"} to the top level.`,
        "Roles scoped to this department are removed, so those managers or viewers lose that access.",
      ],
    });
    if (reason === null) return;
    const { error: e } = await withReason(supabase.from("departments").delete().eq("id", d.id), reason);
    if (e) toast.error(e.message); else onChange();
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      {dialog}
      <h2 className="font-semibold">Department tree</h2>
      <p className="text-xs text-muted-foreground">
        Up to 8 levels. A manager or viewer assigned to a department (Role Assignments) sees that department and everything below it.
      </p>
      <div className="grid gap-2 md:grid-cols-3">
        <Input placeholder="Department name" value={name} maxLength={128} onChange={(e) => setName(e.target.value)} />
        <DeptSelect tree={tree} value={parent} onChange={setParent} noneLabel="Top level" />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add department</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{errMsg(error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Department</TableHead><TableHead>Parent</TableHead><TableHead className="text-right">Employees</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={4}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && tree.length === 0 && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">No departments yet.</TableCell></TableRow>}
          {tree.map((d) => (
            <TableRow key={d.id}>
              <TableCell><span style={{ paddingLeft: `${d.depth * 1.25}rem` }}>{d.depth > 0 ? "└ " : ""}{d.name}</span></TableCell>
              <TableCell className="min-w-[200px]">
                <DeptSelect tree={parentOptions(departments, d.id)} value={d.parent_id ?? NONE} onChange={(v) => void setParentOf(d.id, v)} noneLabel="Top level" />
              </TableCell>
              <TableCell className="text-right tabular-nums">{headcount.get(d.id) ?? 0}</TableCell>
              <TableCell className="text-right"><Button size="icon" variant="ghost" aria-label={`Delete ${d.name}`} onClick={() => void remove(d)}><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function CompanySection({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const zones = useMemo(() => timeZoneOptions(), []);
  const q = useQuery({
    queryKey: ["org-company", companyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, timezone, week_start").eq("id", companyId).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const statusQ = useQuery({
    queryKey: ["org-rollup-status"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("activity_rollup_status");
      if (error) throw error;
      return data?.[0] ?? null;
    },
  });
  const [tz, setTz] = useState<string | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const curTz = tz ?? q.data?.timezone ?? "UTC";
  const curWeek = week ?? String(q.data?.week_start ?? 1);

  const save = async () => {
    if (!isValidTimeZone(curTz)) return toast.error("Unknown time zone");
    const ws = Number(curWeek);
    if (!Number.isInteger(ws) || ws < 0 || ws > 6) return toast.error("Choose the first day of the week");
    setSaving(true);
    const { error } = await supabase.from("companies").update({ timezone: curTz, week_start: ws }).eq("id", companyId);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Saved");
    setTz(null); setWeek(null);
    void qc.invalidateQueries({ queryKey: ["org-company", companyId] });
  };
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4">
      <div>
        <h2 className="font-semibold">Reporting time zone and week</h2>
        <p className="text-xs text-muted-foreground">Used for days and weeks in reports. Activity is stored in UTC hours; zones with half-hour offsets are approximated to the hour.</p>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <div className="grid max-w-2xl gap-3 md:grid-cols-3">
        <Select value={curTz} onValueChange={setTz}>
          <SelectTrigger aria-label="Company time zone"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72">{zones.map((z) => <SelectItem key={z} value={z}>{z}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={curWeek} onValueChange={setWeek}>
          <SelectTrigger aria-label="First day of the week"><SelectValue /></SelectTrigger>
          <SelectContent>{WEEK_DAYS.map((d, i) => <SelectItem key={d} value={String(i)}>Week starts {d}</SelectItem>)}</SelectContent>
        </Select>
        <Button onClick={() => void save()} disabled={saving || q.isLoading}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save</Button>
      </div>
      <div className="text-xs text-muted-foreground">
        Activity summaries are refreshed every 5 minutes.{" "}
        {statusQ.error ? <span className="text-destructive">Status unavailable: {errMsg(statusQ.error)}</span>
          : <>Last refresh: {formatInZone(statusQ.data?.last_run_at, browserTz)} ({browserTz}); data up to {formatInZone(statusQ.data?.watermark, browserTz)}.</>}
      </div>
    </section>
  );
}

function DeptSelect({ tree, value, onChange, noneLabel = "No department" }: {
  tree: { id: string; name: string; depth: number }[]; value: string; onChange: (v: string) => void; noneLabel?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent className="max-h-72">
        <SelectItem value={NONE}>{noneLabel}</SelectItem>
        {tree.map((d) => <SelectItem key={d.id} value={d.id}>{"  ".repeat(d.depth)}{d.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
