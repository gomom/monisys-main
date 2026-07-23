import { AppLayout } from "@/components/layout/AppLayout";
import { useState } from "react";
import {
  Monitor, Camera, BarChart3, Clock, Bell, Globe, Activity,
  Users, Building2, Shield, ChevronDown, ChevronUp, Wifi, FileText, Eye,
} from "lucide-react";
import { Link } from "react-router-dom";

function AccordionSection({ title, icon: Icon, iconColor, children, defaultOpen = false }: {
  title: string; icon: React.ElementType; iconColor: string; children: React.ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center justify-between px-5 py-4 hover:bg-muted/20 transition-colors">
        <div className="flex items-center gap-3">
          <div className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${iconColor}`}><Icon className="h-4 w-4" /></div>
          <span className="text-sm font-semibold text-foreground">{title}</span>
        </div>
        {open ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
      </button>
      {open && <div className="px-5 pb-5 border-t border-border pt-4 space-y-4">{children}</div>}
    </div>
  );
}

function FeatureCard({ icon: Icon, title, description, badge, iconColor }: {
  icon: React.ElementType; title: string; description: string; badge?: string; iconColor: string;
}) {
  return (
    <div className="bg-card border border-border rounded-xl p-4 shadow-card flex gap-3">
      <div className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${iconColor}`}><Icon className="h-4 w-4" /></div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {badge && <span className="text-[9px] font-bold uppercase tracking-wider bg-success/15 text-success px-1.5 py-0.5 rounded">{badge}</span>}
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">{description}</p>
      </div>
    </div>
  );
}

const FEATURES = [
  { icon: Monitor, title: "App Usage Tracking", description: "Track every application the user opens and how long they use it.", badge: "Core", iconColor: "bg-primary/10 text-primary" },
  { icon: Globe, title: "Website Monitoring", description: "Monitor web browsing by domain, visit count, and time spent.", badge: "Core", iconColor: "bg-accent/50 text-accent-foreground" },
  { icon: Camera, title: "Periodic Screenshots", description: "Capture desktop screenshots at configurable intervals.", iconColor: "bg-warning/10 text-warning" },
  { icon: Activity, title: "Idle & Activity Detection", description: "Detect when a user goes idle and for how long.", badge: "Core", iconColor: "bg-success/10 text-success" },
  { icon: Clock, title: "Activity Timeline", description: "Chronological log of all events per user.", iconColor: "bg-primary/10 text-primary" },
  { icon: BarChart3, title: "Productivity Analytics", description: "Aggregate usage into productivity scores per user or department.", badge: "Analytics", iconColor: "bg-success/10 text-success" },
  { icon: Bell, title: "Smart Alerts", description: "Configurable alert rules for idle time, unproductive usage, and overtime.", iconColor: "bg-destructive/10 text-destructive" },
  { icon: Eye, title: "Live User Status", description: "See who is Online, Idle, or Offline in real-time.", iconColor: "bg-warning/10 text-warning" },
  { icon: Building2, title: "Multi-Company Support", description: "Full multi-tenant support with company isolation.", badge: "Enterprise", iconColor: "bg-primary/10 text-primary" },
  { icon: Shield, title: "Role-Based Access Control", description: "Admin, Manager, Viewer roles with enforced data access boundaries.", badge: "Security", iconColor: "bg-destructive/10 text-destructive" },
  { icon: FileText, title: "Reports Export", description: "Generate reports for productivity, alerts, and activity.", iconColor: "bg-muted text-muted-foreground" },
  { icon: Users, title: "User Sessions", description: "Track login/logout times, session duration, and idle periods.", iconColor: "bg-primary/10 text-primary" },
];

export default function AdminSystemOverview() {
  return (
    <AppLayout title="System Overview" subtitle="Platform features, architecture, and documentation">
      <div className="space-y-6 max-w-4xl">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Admin Panel</Link>

        {/* Hero banner */}
        <div className="bg-card border border-primary/25 rounded-xl p-5 shadow-card">
          <div className="flex items-start gap-4">
            <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
              <Wifi className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h2 className="text-base font-bold text-foreground">Employee Monitoring Platform</h2>
              <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                A cloud-based, multi-tenant monitoring platform that tracks application usage, website browsing, file activity,
                idle time, screenshots, and productivity metrics — all in real time.
              </p>
              <div className="flex flex-wrap gap-2 mt-3">
                {["Real-time", "Multi-tenant", "Role-based", "REST API", "Screenshot capture"].map(tag => (
                  <span key={tag} className="text-[10px] font-semibold bg-primary/10 text-primary px-2 py-0.5 rounded-full">{tag}</span>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Feature Matrix */}
        <AccordionSection title="Platform Features" icon={Monitor} iconColor="bg-primary/10 text-primary" defaultOpen>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {FEATURES.map(f => <FeatureCard key={f.title} {...f} />)}
          </div>
        </AccordionSection>

        {/* Architecture */}
        <AccordionSection title="Architecture" icon={Shield} iconColor="bg-destructive/10 text-destructive">
          <div className="space-y-3 text-xs text-muted-foreground leading-relaxed">
            <p><strong className="text-foreground">Desktop Agents</strong> run on each monitored computer and POST activity data to the backend REST API every 5 minutes.</p>
            <p><strong className="text-foreground">Backend Functions</strong> validate incoming events, enforce company boundaries via RLS, and insert data into the database.</p>
            <p><strong className="text-foreground">Dashboard</strong> queries the database in real-time and displays analytics, alerts, sessions, and screenshots.</p>
            <p><strong className="text-foreground">Security</strong> — All data is scoped to companies via Row-Level Security. Roles (admin/manager/viewer) control what each user can see and do.</p>
          </div>
        </AccordionSection>
      </div>
    </AppLayout>
  );
}
