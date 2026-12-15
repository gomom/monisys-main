import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Loader2, Search, CheckCircle2, XCircle, Ban, Trash2, KeyRound, UserCheck, UserX, Shield, UserPlus, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import type { TablesUpdate } from "@/integrations/supabase/types";
import { ReasonField } from "@/components/admin/ChangeReason";
import { reasonProblem, withReason } from "@/lib/changeReason";

const roleBadge: Record<string, string> = {
  admin: "bg-destructive/10 text-destructive border-destructive/20",
  manager: "bg-warning/10 text-warning border-warning/20",
  viewer: "bg-primary/10 text-primary border-primary/20",
};

const statusBadge: Record<string, { class: string; label: string }> = {
  approved: { class: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20", label: "Approved" },
  pending: { class: "bg-warning/10 text-warning border-warning/20", label: "Pending" },
  denied: { class: "bg-destructive/10 text-destructive border-destructive/20", label: "Denied" },
  suspended: { class: "bg-muted-foreground/10 text-muted-foreground border-muted-foreground/20", label: "Suspended" },
};

export default function AdminUsers() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [confirmAction, setConfirmAction] = useState<{ type: string; userId: string; email: string } | null>(null);
  // Reason for high-risk changes (role changes, suspend, delete); saved in the audit log.
  const [reason, setReason] = useState("");
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [newUser, setNewUser] = useState({ email: "", password: "", username: "", role: "viewer", companyId: "", departmentId: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [creating, setCreating] = useState(false);

  const { data: users, isLoading } = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const { data: allRoles } = useQuery({
    queryKey: ["admin-roles"],
    queryFn: async () => {
      const { data, error } = await supabase.from("user_roles").select("*");
      if (error) throw error;
      return data;
    },
  });

  const getUserRoles = (userId: string) =>
    (allRoles ?? []).filter((r) => r.user_id === userId).map((r) => r.role);

  const { data: companies } = useQuery({
    queryKey: ["admin-companies-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, name");
      if (error) throw error;
      return data;
    },
  });

  const { data: departments } = useQuery({
    queryKey: ["admin-departments-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, company_id");
      if (error) throw error;
      return data;
    },
  });

  const [roleDialog, setRoleDialog] = useState<{ userId: string; email: string; role: string; companyId: string; departmentId: string } | null>(null);

  const updateRole = useMutation({
    mutationFn: async ({ userId, role, companyId, departmentId, reason: why }: { userId: string; role: string; companyId: string; departmentId: string; reason: string }) => {
      // Replace existing roles for this user (both steps carry the reason; a failed delete stops here).
      const { error: delError } = await withReason(supabase.from("user_roles").delete().eq("user_id", userId), why);
      if (delError) throw delError;
      // Insert new role with company/department scope
      const { error } = await withReason(supabase.from("user_roles").insert({
        user_id: userId,
        role: role as "admin" | "manager" | "viewer" | "employee",
        company_id: companyId || null,
        department_id: departmentId || null,
      }), why);
      if (error) throw error;
      // Update profile: set company_id, department, and approve if pending
      const deptName = departmentId ? (departments ?? []).find(d => d.id === departmentId)?.name ?? null : null;
      const profileUpdate: TablesUpdate<"profiles"> = { status: "approved" };
      if (companyId) profileUpdate.company_id = companyId;
      profileUpdate.department = deptName;
      const { error: profileError } = await supabase.from("profiles").update(profileUpdate).eq("user_id", userId);
      if (profileError) throw profileError;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-roles"] });
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      setRoleDialog(null);
      setReason("");
      toast.success("User updated successfully");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ userId, status, reason: why }: { userId: string; status: string; reason?: string }) => {
      const q = supabase.from("profiles").update({ status }).eq("user_id", userId);
      const { error } = await (why ? withReason(q, why) : q);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      setConfirmAction(null);
      toast.success("User status updated");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteUser = useMutation({
    mutationFn: async ({ userId, reason: why }: { userId: string; reason: string }) => {
      // Delete roles, then profile (auth.users record stays but profile is removed)
      const { error: rolesError } = await withReason(supabase.from("user_roles").delete().eq("user_id", userId), why);
      if (rolesError) throw rolesError;
      const { error } = await withReason(supabase.from("profiles").delete().eq("user_id", userId), why);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      queryClient.invalidateQueries({ queryKey: ["admin-roles"] });
      setConfirmAction(null);
      toast.success("User deleted");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const resetPassword = useMutation({
    mutationFn: async (email: string) => {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Password reset email sent");
      setConfirmAction(null);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleCreateUser = async () => {
    if (!newUser.email || !newUser.password || !newUser.companyId) {
      toast.error("Email, password, and company are required");
      return;
    }
    if (newUser.password.length < 8) {
      toast.error("Password must be at least 8 characters");
      return;
    }
    setCreating(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast.error("You must be logged in");
        setCreating(false);
        return;
      }
      const resp = await supabase.functions.invoke("admin-create-user", {
        body: {
          email: newUser.email,
          password: newUser.password,
          username: newUser.username || newUser.email.split("@")[0],
          role: newUser.role,
          company_id: newUser.companyId,
          department_id: newUser.departmentId || null,
        },
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      if (resp.error) {
        // Non-2xx: surface the function's own error message instead of the generic one.
        let message = resp.error.message;
        const ctx: unknown = (resp.error as { context?: unknown }).context;
        if (ctx instanceof Response) {
          const body: unknown = await ctx.json().catch(() => null);
          if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
            message = (body as { error: string }).error;
          }
        }
        throw new Error(message);
      }
      const result = resp.data;
      if (result?.error) throw new Error(result.error);
      toast.success(`User ${newUser.email} created successfully`);
      setAddUserOpen(false);
      setNewUser({ email: "", password: "", username: "", role: "viewer", companyId: "", departmentId: "" });
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      queryClient.invalidateQueries({ queryKey: ["admin-roles"] });
    } catch (err: unknown) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to create user");
    } finally {
      setCreating(false);
    }
  };

  const filtered = (users ?? []).filter(u => {
    const matchSearch = (u.username || "").toLowerCase().includes(search.toLowerCase()) ||
      (u.email || "").toLowerCase().includes(search.toLowerCase());
    const matchStatus = statusFilter === "all" || u.status === statusFilter;
    return matchSearch && matchStatus;
  });

  const pendingCount = (users ?? []).filter(u => u.status === "pending").length;

  const handleConfirmAction = () => {
    if (!confirmAction) return;
    const { type, userId, email } = confirmAction;
    switch (type) {
      case "approve": updateStatus.mutate({ userId, status: "approved" }); break;
      case "deny": updateStatus.mutate({ userId, status: "denied" }); break;
      case "suspend": updateStatus.mutate({ userId, status: "suspended", reason: reason.trim() }); break;
      case "unsuspend": updateStatus.mutate({ userId, status: "approved" }); break;
      case "delete": deleteUser.mutate({ userId, reason: reason.trim() }); break;
      case "reset-password": resetPassword.mutate(email); break;
    }
    setReason("");
  };
  const needsReason = confirmAction?.type === "suspend" || confirmAction?.type === "delete";

  const actionLabels: Record<string, { title: string; desc: string; btn: string; destructive: boolean }> = {
    approve: { title: "Approve User?", desc: "This user will be able to access the monitoring dashboard.", btn: "Approve", destructive: false },
    deny: { title: "Deny User?", desc: "This user will be blocked from accessing the platform. They cannot sign up again until their account is deleted.", btn: "Deny", destructive: true },
    suspend: { title: "Suspend User?", desc: "This user will be temporarily blocked from accessing the platform.", btn: "Suspend", destructive: true },
    unsuspend: { title: "Reactivate User?", desc: "This user will regain access to the monitoring dashboard.", btn: "Reactivate", destructive: false },
    delete: { title: "Delete User?", desc: "This will permanently remove the user's profile and roles. They will be able to sign up again. This action cannot be undone.", btn: "Delete", destructive: true },
    "reset-password": { title: "Send Password Reset?", desc: "A password reset email will be sent to this user.", btn: "Send Reset", destructive: false },
  };

  const actionInfo = confirmAction ? actionLabels[confirmAction.type] : null;

  return (
    <AppLayout title="Users & Roles" subtitle="Manage user accounts, approvals, and assign roles">
      <div className="space-y-4">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Settings</Link>

        {pendingCount > 0 && (
          <div className="bg-warning/10 border border-warning/20 rounded-xl px-4 py-3 flex items-center gap-3">
            <UserCheck className="h-4 w-4 text-warning shrink-0" />
            <p className="text-xs text-foreground">
              <span className="font-semibold">{pendingCount} user{pendingCount !== 1 ? "s" : ""}</span> awaiting approval
            </p>
            <Button size="sm" variant="outline" className="ml-auto h-7 text-xs" onClick={() => setStatusFilter("pending")}>
              View Pending
            </Button>
          </div>
        )}

        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input placeholder="Search users..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9 h-8 text-xs bg-muted border-0" />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-36 h-8 text-xs">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="denied">Denied</SelectItem>
              <SelectItem value="suspended">Suspended</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{filtered.length} users</p>
          <Button size="sm" className="h-8 text-xs gap-1.5 ml-auto" onClick={() => setAddUserOpen(true)}>
            <UserPlus className="h-3.5 w-3.5" /> Add User
          </Button>
        </div>

        {isLoading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {["User", "Status", "Department", "Role", "Joined", "Actions"].map((h) => (
                      <th key={h} className="px-4 py-2.5 text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((u) => {
                    const userRoles = getUserRoles(u.user_id);
                    const currentRole = userRoles[0] ?? "viewer";
                    const userStatus = u.status ?? "approved";
                    const statusInfo = statusBadge[userStatus] ?? statusBadge.approved;
                    const isPending = userStatus === "pending";
                    const isDenied = userStatus === "denied";
                    const isSuspended = userStatus === "suspended";

                    return (
                      <tr key={u.id} className={cn("border-b border-border/50 hover:bg-muted/20 transition-colors", isPending && "bg-warning/5")}>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="h-8 w-8 rounded-full bg-secondary flex items-center justify-center text-xs font-bold text-foreground shrink-0">
                              {(u.username ?? "?").slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <p className="text-xs font-medium text-foreground">{u.username ?? "—"}</p>
                              <p className="text-[10px] text-muted-foreground">{u.email ?? "—"}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="outline" className={cn("text-[10px] border capitalize", statusInfo.class)}>
                            {statusInfo.label}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">{u.department ?? "—"}</td>
                        <td className="px-4 py-3">
                          <Badge variant="outline" className={cn("text-xs border capitalize", roleBadge[currentRole] ?? roleBadge.viewer)}>
                            {currentRole}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground font-mono">
                          {new Date(u.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isPending && (
                              <>
                                <Button size="sm" variant="outline" className="h-7 text-xs gap-1 text-emerald-500 border-emerald-500/30 hover:bg-emerald-500/10"
                                  onClick={() => setRoleDialog({
                                    userId: u.user_id,
                                    email: u.email ?? "",
                                    role: "viewer",
                                    companyId: "",
                                    departmentId: "",
                                  })}>
                                  <CheckCircle2 className="h-3 w-3" /> Approve & Assign
                                </Button>
                                <Button size="sm" variant="outline" className="h-7 text-xs gap-1 text-destructive border-destructive/30 hover:bg-destructive/10"
                                  onClick={() => setConfirmAction({ type: "deny", userId: u.user_id, email: u.email ?? "" })}>
                                  <XCircle className="h-3 w-3" /> Deny
                                </Button>
                              </>
                            )}
                            {!isPending && !isDenied && (
                              <>
                                <Button size="sm" variant="outline" className="h-7 text-[11px] gap-1"
                                  onClick={() => {
                                    const userRoleRow = (allRoles ?? []).find(r => r.user_id === u.user_id);
                                    setRoleDialog({
                                      userId: u.user_id,
                                      email: u.email ?? "",
                                      role: currentRole,
                                      companyId: userRoleRow?.company_id ?? u.company_id ?? "",
                                      departmentId: userRoleRow?.department_id ?? "",
                                    });
                                  }}>
                                  <Shield className="h-3 w-3" /> Edit
                                </Button>
                                <button title="Reset Password" className="p-1.5 text-muted-foreground hover:text-foreground rounded-md hover:bg-muted transition-colors"
                                  onClick={() => setConfirmAction({ type: "reset-password", userId: u.user_id, email: u.email ?? "" })}>
                                  <KeyRound className="h-3.5 w-3.5" />
                                </button>
                                {isSuspended ? (
                                  <button title="Reactivate" className="p-1.5 text-emerald-500 hover:bg-emerald-500/10 rounded-md transition-colors"
                                    onClick={() => setConfirmAction({ type: "unsuspend", userId: u.user_id, email: u.email ?? "" })}>
                                    <UserCheck className="h-3.5 w-3.5" />
                                  </button>
                                ) : (
                                  <button title="Suspend" className="p-1.5 text-muted-foreground hover:text-warning rounded-md hover:bg-warning/10 transition-colors"
                                    onClick={() => setConfirmAction({ type: "suspend", userId: u.user_id, email: u.email ?? "" })}>
                                    <Ban className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </>
                            )}
                            <button title="Delete User" className="p-1.5 text-muted-foreground hover:text-destructive rounded-md hover:bg-destructive/10 transition-colors"
                              onClick={() => setConfirmAction({ type: "delete", userId: u.user_id, email: u.email ?? "" })}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Role Assignment Dialog */}
      <AlertDialog open={!!roleDialog} onOpenChange={() => { setRoleDialog(null); setReason(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2"><Shield className="h-4 w-4 text-primary" /> Edit User Assignment</AlertDialogTitle>
            <AlertDialogDescription>
              Change role, company, and department for <span className="font-medium text-foreground">{roleDialog?.email}</span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {roleDialog && (
            <div className="space-y-3 py-2">
              <div>
                <label className="text-xs font-medium text-foreground mb-1 block">Role</label>
                <Select value={roleDialog.role} onValueChange={v => setRoleDialog(p => p ? { ...p, role: v } : null)}>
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
                <label className="text-xs font-medium text-foreground mb-1 block">Company *</label>
                <Select value={roleDialog.companyId} onValueChange={v => setRoleDialog(p => p ? { ...p, companyId: v, departmentId: "" } : null)}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select company" /></SelectTrigger>
                  <SelectContent>
                    {(companies ?? []).map(c => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {roleDialog.companyId && roleDialog.role !== "admin" && (
                <div>
                  <label className="text-xs font-medium text-foreground mb-1 block">Department <span className="text-muted-foreground">(optional — for managers/viewers)</span></label>
                  <Select value={roleDialog.departmentId || "all"} onValueChange={v => setRoleDialog(p => p ? { ...p, departmentId: v === "all" ? "" : v } : null)}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All departments" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All departments</SelectItem>
                      {(departments ?? []).filter(d => d.company_id === roleDialog.companyId).map(d => (
                        <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}
          <ReasonField value={reason} onChange={setReason} />
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setReason("")}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!roleDialog?.companyId || !!reasonProblem(reason)}
              onClick={() => roleDialog && updateRole.mutate({
                userId: roleDialog.userId,
                role: roleDialog.role,
                companyId: roleDialog.companyId,
                departmentId: roleDialog.departmentId,
                reason: reason.trim(),
              })}
            >
              Save Role
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmation Dialog */}
      <AlertDialog open={!!confirmAction} onOpenChange={() => { setConfirmAction(null); setReason(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{actionInfo?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction?.email && <span className="font-medium text-foreground">{confirmAction.email}</span>}
              <br />{actionInfo?.desc}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {needsReason ? <ReasonField value={reason} onChange={setReason} /> : null}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setReason("")}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={needsReason && !!reasonProblem(reason)}
              onClick={handleConfirmAction}
              className={actionInfo?.destructive ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : ""}
            >
              {actionInfo?.btn}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Add User Dialog */}
      <Dialog open={addUserOpen} onOpenChange={setAddUserOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" /> Add New User
            </DialogTitle>
            <DialogDescription>
              Create a user account with a pre-assigned role. They can log in immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs">Email *</Label>
              <Input
                type="email"
                placeholder="user@company.com"
                value={newUser.email}
                onChange={e => setNewUser(p => ({ ...p, email: e.target.value }))}
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs">Username</Label>
              <Input
                placeholder="Display name (optional)"
                value={newUser.username}
                onChange={e => setNewUser(p => ({ ...p, username: e.target.value }))}
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs">Password *</Label>
              <div className="relative mt-1">
                <Input
                  type={showPassword ? "text" : "password"}
                  placeholder="Min. 6 characters"
                  value={newUser.password}
                  onChange={e => setNewUser(p => ({ ...p, password: e.target.value }))}
                  className="h-8 text-xs pr-8"
                />
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPassword(p => !p)}
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
            <div>
              <Label className="text-xs">Role *</Label>
              <Select value={newUser.role} onValueChange={v => setNewUser(p => ({ ...p, role: v }))}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="manager">Manager</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                  <SelectItem value="employee">Employee (own activity only)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Company *</Label>
              <Select value={newUser.companyId} onValueChange={v => setNewUser(p => ({ ...p, companyId: v, departmentId: "" }))}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select company" /></SelectTrigger>
                <SelectContent>
                  {(companies ?? []).map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {newUser.companyId && newUser.role !== "admin" && (
              <div>
                <Label className="text-xs">Department <span className="text-muted-foreground">(optional)</span></Label>
                <Select value={newUser.departmentId || "all"} onValueChange={v => setNewUser(p => ({ ...p, departmentId: v === "all" ? "" : v }))}>
                  <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="All departments" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All departments</SelectItem>
                    {(departments ?? []).filter(d => d.company_id === newUser.companyId).map(d => (
                      <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddUserOpen(false)} disabled={creating}>Cancel</Button>
            <Button onClick={handleCreateUser} disabled={creating || !newUser.email || !newUser.password || !newUser.companyId}>
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <UserPlus className="h-3.5 w-3.5 mr-1" />}
              Create User
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}
