import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Loader2, Plus, Trash2, Building2, Users, Shield, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";
import { ROLE_OPTIONS } from "@/lib/roles";

const roleBadge: Record<string, string> = {
  admin: "bg-destructive/10 text-destructive border-destructive/20",
  manager: "bg-warning/10 text-warning border-warning/20",
  viewer: "bg-primary/10 text-primary border-primary/20",
};

export default function AdminRoleAssignments() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newAssignment, setNewAssignment] = useState({ userId: "", role: "viewer", companyId: "", departmentId: "" });

  const { data: roles, isLoading } = useQuery({
    queryKey: ["role-assignments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("user_roles").select("*").order("role");
      if (error) throw error;
      return data;
    },
  });

  const { data: profiles } = useQuery({
    queryKey: ["all-profiles"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, username, email, company_id, department");
      if (error) throw error;
      return data;
    },
  });

  const { data: companies } = useQuery({
    queryKey: ["all-companies"],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, name");
      if (error) throw error;
      return data;
    },
  });

  const { data: departments } = useQuery({
    queryKey: ["all-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, company_id");
      if (error) throw error;
      return data;
    },
  });

  const getProfile = (userId: string) => profiles?.find(p => p.user_id === userId);
  const getCompanyName = (id: string | null) => companies?.find(c => c.id === id)?.name ?? "—";
  const getDepartmentName = (id: string | null) => departments?.find(d => d.id === id)?.name ?? "—";
  const filteredDepts = (companyId: string) => departments?.filter(d => d.company_id === companyId) ?? [];

  const { confirm, dialog } = useConfirmChange();
  const roleText = (role: string) => ROLE_OPTIONS.find((r) => r.value === role)?.description ?? role;
  const addRole = useMutation({
    mutationFn: async (assignment: typeof newAssignment) => {
      const who = getProfile(assignment.userId)?.email ?? "this user";
      const scope = assignment.departmentId ? getDepartmentName(assignment.departmentId) : getCompanyName(assignment.companyId || null);
      const reason = await confirm({
        title: `Give ${who} the ${assignment.role} role?`, actionLabel: "Give role",
        consequences: [`Scope: ${scope}.`, `They get: ${roleText(assignment.role)}.`],
      });
      if (reason === null) throw new Error("Cancelled");
      const { error } = await withReason(supabase.from("user_roles").insert({
        user_id: assignment.userId,
        role: assignment.role as "admin" | "manager" | "viewer" | "employee",
        company_id: assignment.companyId || null,
        department_id: assignment.departmentId || null,
      }), reason);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["role-assignments"] });
      setShowAdd(false);
      setNewAssignment({ userId: "", role: "viewer", companyId: "", departmentId: "" });
      toast.success("Role assignment added");
    },
    onError: (err: Error) => { if (err.message !== "Cancelled") toast.error(err.message); },
  });

  const removeRole = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const { error } = await withReason(supabase.from("user_roles").delete().eq("id", id), reason);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["role-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["admin-roles"] });
      setDeleteTarget(null);
      toast.success("Role assignment removed");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const filtered = (roles ?? []).filter(r => {
    const profile = getProfile(r.user_id);
    const matchSearch = (profile?.username || "").toLowerCase().includes(search.toLowerCase()) ||
      (profile?.email || "").toLowerCase().includes(search.toLowerCase());
    return matchSearch;
  });

  return (
    <AppLayout title="Role Assignments" subtitle="Manage scoped role assignments per company or department">
      {dialog}
      <div className="space-y-4 max-w-5xl">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Settings</Link>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input placeholder="Search users..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9 h-8 text-xs bg-muted border-0" />
          </div>
          <Button size="sm" className="h-8 text-xs gap-1.5" onClick={() => setShowAdd(true)}>
            <Plus className="h-3.5 w-3.5" /> Add Assignment
          </Button>
          <p className="text-xs text-muted-foreground">{filtered.length} assignments</p>
        </div>

        {isLoading ? (
          <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {["User", "Role", "Company Scope", "Department Scope", "Actions"].map(h => (
                      <th key={h} className="px-4 py-2.5 text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(r => {
                    const profile = getProfile(r.user_id);
                    return (
                      <tr key={r.id} className="border-b border-border/50 hover:bg-muted/20 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="h-7 w-7 rounded-full bg-secondary flex items-center justify-center text-[10px] font-bold text-foreground shrink-0">
                              {(profile?.username ?? "?").slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <p className="text-xs font-medium text-foreground">{profile?.username ?? "—"}</p>
                              <p className="text-[10px] text-muted-foreground">{profile?.email ?? "—"}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="outline" className={cn("text-[10px] border capitalize", roleBadge[r.role] ?? roleBadge.viewer)}>
                            {r.role}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          {r.company_id ? (
                            <div className="flex items-center gap-1.5 text-xs text-foreground">
                              <Building2 className="h-3 w-3 text-muted-foreground" />
                              {getCompanyName(r.company_id)}
                            </div>
                          ) : (
                            <span className="text-[10px] text-muted-foreground italic">Global</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {r.department_id ? (
                            <div className="flex items-center gap-1.5 text-xs text-foreground">
                              <Users className="h-3 w-3 text-muted-foreground" />
                              {getDepartmentName(r.department_id)}
                            </div>
                          ) : (
                            <span className="text-[10px] text-muted-foreground italic">All departments</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <button title="Remove" className="p-1.5 text-muted-foreground hover:text-destructive rounded-md hover:bg-destructive/10 transition-colors"
                            onClick={() => setDeleteTarget({ id: r.id, label: `${profile?.username ?? "User"} (${r.role})` })}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {filtered.length === 0 && (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-xs text-muted-foreground">No role assignments found</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Add Assignment Dialog */}
      <AlertDialog open={showAdd} onOpenChange={setShowAdd}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2"><Shield className="h-4 w-4 text-primary" /> Add Role Assignment</AlertDialogTitle>
            <AlertDialogDescription>Assign a role scoped to a specific company or department.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <label className="text-xs font-medium text-foreground mb-1 block">User</label>
              <Select value={newAssignment.userId} onValueChange={v => setNewAssignment(p => ({ ...p, userId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select user" /></SelectTrigger>
                <SelectContent>
                  {(profiles ?? []).map(p => (
                    <SelectItem key={p.user_id} value={p.user_id}>{p.username ?? p.email ?? p.user_id}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-foreground mb-1 block">Role</label>
              <Select value={newAssignment.role} onValueChange={v => setNewAssignment(p => ({ ...p, role: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="manager">Manager</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                  <SelectItem value="employee">Employee (own activity only)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-foreground mb-1 block">Company Scope <span className="text-muted-foreground">(optional)</span></label>
              <Select value={newAssignment.companyId} onValueChange={v => setNewAssignment(p => ({ ...p, companyId: v, departmentId: "" }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All companies (global)" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">All companies (global)</SelectItem>
                  {(companies ?? []).map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {newAssignment.companyId && newAssignment.companyId !== "global" && (
              <div>
                <label className="text-xs font-medium text-foreground mb-1 block">Department Scope <span className="text-muted-foreground">(optional)</span></label>
                <Select value={newAssignment.departmentId} onValueChange={v => setNewAssignment(p => ({ ...p, departmentId: v }))}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All departments" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All departments</SelectItem>
                    {filteredDepts(newAssignment.companyId).map(d => (
                      <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!newAssignment.userId}
              onClick={() => addRole.mutate({
                ...newAssignment,
                companyId: newAssignment.companyId === "global" ? "" : newAssignment.companyId,
                departmentId: newAssignment.departmentId === "all" ? "" : newAssignment.departmentId,
              })}
            >
              Add Assignment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Role Assignment?</AlertDialogTitle>
            <AlertDialogDescription>
              Remove the assignment for <span className="font-medium text-foreground">{deleteTarget?.label}</span>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={async () => {
              if (!deleteTarget) return;
              const reason = await confirm({
                title: "Remove this role?", actionLabel: "Remove role", destructive: true,
                consequences: ["They lose the access this role gave them, at their next page load.", "If it was their only role, they can no longer see monitoring data."],
              });
              if (reason !== null) removeRole.mutate({ id: deleteTarget.id, reason });
            }}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
}
