import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import {
  Building2, Users, Shield, ChevronRight, Bell, Mail, Settings, Code2, BookOpen, CalendarClock, KeyRound, CreditCard, Palette,
} from "lucide-react";
import { Link } from "react-router-dom";

const AdminCard = ({ to, icon: Icon, title, description, count, color }: {
  to: string; icon: React.ElementType; title: string; description: string; count?: number; color: string;
}) => (
  <Link to={to} className="group bg-card border border-border rounded-xl p-5 hover:border-primary/40 transition-all shadow-card flex items-start gap-4">
    <div className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${color}`}>
      <Icon className="h-5 w-5" />
    </div>
    <div className="flex-1 min-w-0">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">{title}</h3>
        {count !== undefined && (
          <span className="text-xs font-bold bg-primary/10 text-primary px-2 py-0.5 rounded-full">{count}</span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{description}</p>
    </div>
    <ChevronRight className="h-4 w-4 text-muted-foreground group-hover:text-primary transition-colors shrink-0 mt-0.5" />
  </Link>
);

export default function AdminPanel() {
  const { roles } = useAuth();
  const isAdmin = roles.includes("admin");

  const { data: stats } = useQuery({
    queryKey: ["admin-stats"],
    queryFn: async () => {
      const [c, u, inv] = await Promise.all([
        supabase.from("companies").select("id", { count: "exact", head: true }),
        supabase.from("profiles").select("id", { count: "exact", head: true }),
        supabase.from("invitations").select("id", { count: "exact", head: true }).eq("status", "pending"),
      ]);
      return { companies: c.count || 0, users: u.count || 0, pendingInvites: inv.count || 0 };
    },
  });

  if (!isAdmin) {
    return (
      <AppLayout title="Admin" subtitle="Administration panel">
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card">
          <Shield className="h-12 w-12 text-muted-foreground/30 mx-auto mb-4" />
          <h2 className="text-lg font-semibold text-foreground">Access Denied</h2>
          <p className="mt-2 text-sm text-muted-foreground">You need admin privileges to access this page.</p>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout title="Admin Panel" subtitle="Central control for all system configuration">
      <div className="space-y-6 max-w-4xl">
        {/* Banner */}
        <div className="bg-card border border-primary/20 rounded-xl p-4 flex items-center gap-3 shadow-card">
          <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <Shield className="h-5 w-5 text-primary" />
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground">Admin Control Center</p>
            <p className="text-xs text-muted-foreground">Full control over companies, users, and system settings</p>
          </div>
        </div>

        {/* Organization */}
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-3">Organization</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <AdminCard to="/admin/companies" icon={Building2} title="Companies" description="Create and manage companies" count={stats?.companies} color="bg-primary/10 text-primary" />
            <AdminCard to="/admin/users" icon={Users} title="Users & Roles" description="Manage user accounts, assign roles (admin/manager/viewer)" count={stats?.users} color="bg-success/10 text-success" />
            <AdminCard to="/admin/invitations" icon={Mail} title="Invitations" description="Send and manage team invitations" count={stats?.pendingInvites} color="bg-warning/10 text-warning" />
            <AdminCard to="/admin/shifts" icon={CalendarClock} title="Shift Management" description="Configure work shifts and schedules per department" color="bg-primary/10 text-primary" />
            <AdminCard to="/admin/role-assignments" icon={KeyRound} title="Role Assignments" description="Assign managers and viewers to specific companies or departments for privacy control" color="bg-accent text-accent-foreground" />
            <AdminCard to="/admin/licenses" icon={CreditCard} title="License Management" description="Manage subscription plans, seats, serial keys, and feature access per company" color="bg-success/10 text-success" />
            <AdminCard to="/admin/branding" icon={Palette} title="Branding" description="Customize app name, logo, and color palette globally" color="bg-info/10 text-info" />
          </div>
        </div>

        {/* Monitoring Rules */}
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-3">Monitoring Rules</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <AdminCard to="/admin/app-rules" icon={Settings} title="App & Website Categories" description="Classify applications and websites as productive, neutral, or unproductive" color="bg-warning/10 text-warning" />
            <AdminCard to="/admin/alert-rules" icon={Bell} title="Alert Rules" description="Configure thresholds for idle time, unproductive usage, and other alert triggers" color="bg-destructive/10 text-destructive" />
          </div>
        </div>

        {/* Developer */}
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-3">Developer</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <AdminCard to="/admin/api-docs" icon={Code2} title="Agent API Reference" description="REST endpoint docs for desktop agents to POST app usage, screenshots, idle events, and more" color="bg-accent text-accent-foreground" />
            <AdminCard to="/admin/system" icon={BookOpen} title="System Overview" description="Platform features, agent installation guide, and architecture documentation" color="bg-primary/10 text-primary" />
          </div>
        </div>

        {/* Quick stats */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {[
            { label: "Companies", value: stats?.companies ?? 0, color: "text-primary" },
            { label: "Total Users", value: stats?.users ?? 0, color: "text-success" },
            { label: "Pending Invites", value: stats?.pendingInvites ?? 0, color: "text-warning" },
          ].map((s) => (
            <div key={s.label} className="bg-card border border-border rounded-xl p-4 text-center shadow-card">
              <p className={`text-3xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground mt-1">{s.label}</p>
            </div>
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
