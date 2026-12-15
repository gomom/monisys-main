import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Mail, Trash2, CheckCircle2, Clock } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";

const roleBadge: Record<string, string> = {
  admin: "bg-destructive/10 text-destructive border-destructive/20",
  manager: "bg-warning/10 text-warning border-warning/20",
  viewer: "bg-primary/10 text-primary border-primary/20",
};

export default function AdminInvitations() {
  const { profile, user } = useAuth();
  const queryClient = useQueryClient();
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<string>("viewer");

  const { data: invitations, isLoading } = useQuery({
    queryKey: ["admin-invitations"],
    queryFn: async () => {
      const { data, error } = await supabase.from("invitations").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const sendInvite = useMutation({
    mutationFn: async () => {
      if (!profile?.company_id) throw new Error("No company assigned");
      const { error } = await supabase.from("invitations").insert({
        email: inviteEmail.trim().toLowerCase(),
        company_id: profile.company_id,
        role: inviteRole as "admin" | "manager" | "viewer" | "employee",
        invited_by: user?.id ?? "",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-invitations"] });
      queryClient.invalidateQueries({ queryKey: ["admin-stats"] });
      toast.success(`Invitation sent to ${inviteEmail}`);
      setInviteEmail("");
      setInviteRole("viewer");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const revokeInvite = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("invitations").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-invitations"] });
      queryClient.invalidateQueries({ queryKey: ["admin-stats"] });
      toast.success("Invitation revoked");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <AppLayout title="Invitations" subtitle="Send and manage team invitations">
      <div className="space-y-4">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Settings</Link>

        <div className="flex items-center gap-3 flex-wrap">
          <Input placeholder="Email address..." type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="max-w-sm h-8 text-xs" />
          <Select value={inviteRole} onValueChange={setInviteRole}>
            <SelectTrigger className="w-36 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="viewer">Viewer</SelectItem>
              <SelectItem value="employee">Employee</SelectItem>
              <SelectItem value="manager">Manager</SelectItem>
              <SelectItem value="admin">Admin</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" disabled={!inviteEmail.trim() || sendInvite.isPending} onClick={() => sendInvite.mutate()} className="gap-2 h-8 text-xs">
            {sendInvite.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
            Send Invite
          </Button>
        </div>

        {isLoading ? (
          <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : (invitations ?? []).length === 0 ? (
          <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card">
            <Mail className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">No invitations yet.</p>
          </div>
        ) : (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  {["Email", "Role", "Status", "Sent", "Actions"].map((h) => (
                    <th key={h} className="px-4 py-2.5 text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(invitations ?? []).map((inv) => (
                  <tr key={inv.id} className="border-b border-border/50 hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-3 text-xs text-foreground">{inv.email}</td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className={cn("text-xs border capitalize", roleBadge[inv.role] ?? roleBadge.viewer)}>{inv.role}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      {inv.status === "accepted" ? (
                        <Badge variant="outline" className="text-xs border bg-success/10 text-success border-success/20 gap-1"><CheckCircle2 className="h-3 w-3" /> Accepted</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs border bg-warning/10 text-warning border-warning/20 gap-1"><Clock className="h-3 w-3" /> Pending</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground font-mono">{new Date(inv.created_at).toLocaleDateString()}</td>
                    <td className="px-4 py-3">
                      {inv.status === "pending" && (
                        <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive h-7" onClick={() => revokeInvite.mutate(inv.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
