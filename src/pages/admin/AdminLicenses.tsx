import { AppLayout } from "@/components/layout/AppLayout";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  License, LicensePlan, LicenseStatus,
  PLAN_LABELS, PLAN_COLORS, STATUS_COLORS, PLAN_SEAT_DEFAULTS, PLAN_FEATURES,
} from "@/lib/license-config";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Shield, Plus, Edit2, Building2, CheckCircle2, Clock,
  XCircle, AlertTriangle, Users, Calendar, Layers,
  BookOpen, ChevronDown, ChevronUp, Info, Lock, Zap, ExternalLink,
  Copy, RefreshCw, KeyRound,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";

function DocSection({ title, icon: Icon, children, defaultOpen = false }: {
  title: string; icon: React.ElementType; children: React.ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border border-border rounded-xl overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/20 transition-colors text-left"
      >
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <Icon className="h-3.5 w-3.5 text-primary" />
          </div>
          <span className="text-xs font-semibold text-foreground">{title}</span>
        </div>
        {open ? <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>
      {open && (
        <div className="px-4 pb-4 pt-1 border-t border-border space-y-3">
          {children}
        </div>
      )}
    </div>
  );
}

function DocRow({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex items-start gap-3 py-1.5 border-b border-border/50 last:border-0">
      <span className="text-xs font-medium text-foreground w-32 shrink-0">{label}</span>
      <div>
        <span className="text-xs text-muted-foreground">{value}</span>
        {note && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{note}</p>}
      </div>
    </div>
  );
}

const PLAN_DOC = [
  { plan: "Starter", seats: "Up to 5", price: "Entry tier", features: "Dashboard, Users, Activity Timeline, App & Web Monitoring, Alerts, Sessions, Devices, Admin Panel", color: "bg-muted text-muted-foreground" },
  { plan: "Pro", seats: "Up to 25", price: "Mid tier", features: "Everything in Starter + Screenshots, Reports, File Activity, USB Activity, Productivity Analytics, System Docs", color: "bg-primary/10 text-primary" },
  { plan: "Enterprise", seats: "Unlimited", price: "Top tier", features: "Everything in Pro + License Management", color: "bg-accent text-accent-foreground" },
];

interface LicenseRow extends License {
  company_name?: string;
  used_seats?: number;
}

const defaultForm = {
  company_id: "",
  plan: "starter" as LicensePlan,
  status: "trial" as LicenseStatus,
  max_seats: 5,
  expires_at: "",
  trial_ends_at: "",
  notes: "",
};

const StatusIcon = ({ status }: { status: LicenseStatus }) => {
  if (status === "active") return <CheckCircle2 className="h-4 w-4 text-success" />;
  if (status === "trial") return <Clock className="h-4 w-4 text-warning" />;
  if (status === "suspended") return <AlertTriangle className="h-4 w-4 text-destructive" />;
  return <XCircle className="h-4 w-4 text-destructive" />;
};

export default function AdminLicenses() {
  const navigate = useNavigate();
  const [licenses, setLicenses] = useState<LicenseRow[]>([]);
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(defaultForm);
  const [saving, setSaving] = useState(false);
  const [selectedLicense, setSelectedLicense] = useState<LicenseRow | null>(null);

  const fetchData = async () => {
    setLoading(true);
    const [licRes, compRes] = await Promise.all([
      supabase.from("licenses").select("*").order("created_at", { ascending: false }),
      supabase.from("companies").select("id, name").order("name"),
    ]);

    const comps = compRes.data || [];
    setCompanies(comps);

    const enriched: LicenseRow[] = await Promise.all(
      (licRes.data || []).map(async (l: any) => {
        const comp = comps.find((c) => c.id === l.company_id);
        const { count } = await supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .eq("company_id", l.company_id);
        return { ...l, company_name: comp?.name ?? "Unknown", used_seats: count ?? 0 } as LicenseRow;
      })
    );
    setLicenses(enriched);
    setLoading(false);
  };

  useEffect(() => { fetchData(); }, []);

  const openCreate = () => {
    setEditingId(null);
    setForm(defaultForm);
    setDialogOpen(true);
  };

  const openEdit = (lic: LicenseRow) => {
    setEditingId(lic.id);
    setForm({
      company_id: lic.company_id,
      plan: lic.plan as LicensePlan,
      status: lic.status as LicenseStatus,
      max_seats: lic.max_seats,
      expires_at: lic.expires_at ? lic.expires_at.slice(0, 10) : "",
      trial_ends_at: lic.trial_ends_at ? lic.trial_ends_at.slice(0, 10) : "",
      notes: lic.notes ?? "",
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.company_id) { toast.error("Please select a company"); return; }
    setSaving(true);
    try {
      const payload = {
        company_id: form.company_id,
        plan: form.plan,
        status: form.status,
        max_seats: form.max_seats,
        expires_at: form.expires_at || null,
        trial_ends_at: form.trial_ends_at || null,
        notes: form.notes || null,
      };

      let err;
      if (editingId) {
        const res = await supabase.from("licenses").update(payload).eq("id", editingId);
        err = res.error;
      } else {
        const res = await supabase.from("licenses").insert(payload);
        err = res.error;
      }

      if (err) throw err;
      toast.success(editingId ? "License updated" : "License created");
      setDialogOpen(false);
      fetchData();
    } catch (e: unknown) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePlanChange = (plan: LicensePlan) => {
    setForm((f) => ({ ...f, plan, max_seats: PLAN_SEAT_DEFAULTS[plan] }));
  };

  const handleRegenerateKey = async (licId: string) => {
    const newKey = Array.from({ length: 4 }, () =>
      Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 5)
    ).join("-");
    const { error } = await supabase.from("licenses").update({ serial_key: newKey }).eq("id", licId);
    if (error) { toast.error("Failed to regenerate key"); return; }
    toast.success("New serial key generated");
    fetchData();
  };

  const copyKey = (key: string) => {
    navigator.clipboard.writeText(key);
    toast.success("Serial key copied");
  };

  const licensedCompanyIds = new Set(licenses.map((l) => l.company_id));
  const unlicensedCompanies = companies.filter((c) => !licensedCompanyIds.has(c.id));

  return (
    <AppLayout title="License Management" subtitle="Manage subscription plans, seats, and feature access per company">
      <div className="space-y-6 max-w-5xl">
        {/* Stats bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: "Total Licenses", value: licenses.length, color: "text-primary" },
            { label: "Active", value: licenses.filter((l) => l.status === "active").length, color: "text-success" },
            { label: "Trial", value: licenses.filter((l) => l.status === "trial").length, color: "text-warning" },
            { label: "Expired / Suspended", value: licenses.filter((l) => ["expired","suspended"].includes(l.status)).length, color: "text-destructive" },
          ].map((s) => (
            <div key={s.label} className="bg-card border border-border rounded-xl p-4 text-center">
              <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{s.label}</p>
            </div>
          ))}
        </div>

        {/* Header + create button */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold text-foreground">
              {licenses.length} license{licenses.length !== 1 ? "s" : ""} found
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="gap-2" onClick={() => navigate("/pricing")}>
              <ExternalLink className="h-4 w-4" />
              View Pricing
            </Button>
            <Button onClick={openCreate} className="gap-2" size="sm">
              <Plus className="h-4 w-4" />
              New License
            </Button>
          </div>
        </div>

        {/* License list */}
        {loading ? (
          <div className="space-y-2">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-20 bg-card border border-border rounded-xl animate-pulse" />
            ))}
          </div>
        ) : licenses.length === 0 ? (
          <div className="bg-card border border-border rounded-xl p-12 text-center">
            <Shield className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
            <p className="text-sm font-medium text-foreground">No licenses yet</p>
            <p className="text-xs text-muted-foreground mt-1 mb-4">Create a license for each company to control access</p>
            <Button onClick={openCreate} size="sm" className="gap-2">
              <Plus className="h-4 w-4" /> Create First License
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            {licenses.map((lic) => (
              <div
                key={lic.id}
                className={cn(
                  "bg-card border rounded-xl p-4 cursor-pointer hover:border-primary/30 transition-all",
                  selectedLicense?.id === lic.id ? "border-primary/40" : "border-border"
                )}
                onClick={() => setSelectedLicense(selectedLicense?.id === lic.id ? null : lic)}
              >
                <div className="flex items-center gap-4">
                  <div className="h-9 w-9 rounded-lg bg-primary/5 flex items-center justify-center shrink-0">
                    <Building2 className="h-4 w-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-semibold text-foreground truncate">{lic.company_name}</p>
                      <Badge variant="outline" className={cn("text-[10px] px-1.5 py-0 font-semibold", PLAN_COLORS[lic.plan as LicensePlan])}>
                        {PLAN_LABELS[lic.plan as LicensePlan]}
                      </Badge>
                      {(() => {
                        const used = lic.used_seats ?? 0;
                        const pct = lic.max_seats > 0 ? used / lic.max_seats : 0;
                        if (pct >= 1) return (
                          <span className="flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-destructive/10 text-destructive">
                            <AlertTriangle className="h-2.5 w-2.5" /> Seat Limit Reached
                          </span>
                        );
                        if (pct >= 0.8) return (
                          <span className="flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-warning/10 text-warning">
                            <AlertTriangle className="h-2.5 w-2.5" /> Approaching Limit
                          </span>
                        );
                        return null;
                      })()}
                    </div>
                    <div className="flex items-center gap-3 mt-1 flex-wrap">
                      <span className={cn(
                        "flex items-center gap-1 text-xs",
                        (lic.used_seats ?? 0) >= lic.max_seats ? "text-destructive font-semibold" :
                        (lic.used_seats ?? 0) / lic.max_seats >= 0.8 ? "text-warning font-semibold" :
                        "text-muted-foreground"
                      )}>
                        <Users className="h-3 w-3" />
                        {lic.used_seats}/{lic.max_seats} seats
                        {lic.max_seats > 0 && (
                          <span className="text-[10px] opacity-70">({Math.round(((lic.used_seats ?? 0) / lic.max_seats) * 100)}%)</span>
                        )}
                      </span>
                      {lic.expires_at && (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Calendar className="h-3 w-3" />
                          Expires {new Date(lic.expires_at).toLocaleDateString()}
                        </span>
                      )}
                      {lic.trial_ends_at && lic.status === "trial" && (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          Trial until {new Date(lic.trial_ends_at).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className={cn("flex items-center gap-1.5 text-xs font-semibold px-2 py-1 rounded-full", STATUS_COLORS[lic.status as LicenseStatus])}>
                      <StatusIcon status={lic.status as LicenseStatus} />
                      {lic.status.charAt(0).toUpperCase() + lic.status.slice(1)}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0"
                      onClick={(e) => { e.stopPropagation(); openEdit(lic); }}
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Serial key row */}
                {selectedLicense?.id === lic.id && (
                  <div
                    className="mt-3 pt-3 border-t border-border flex items-center gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <KeyRound className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest shrink-0">Serial Key</span>
                    <code className="flex-1 text-xs font-mono tracking-widest bg-muted/50 px-2 py-1 rounded text-foreground truncate">
                      {lic.serial_key ?? "—"}
                    </code>
                    <Button
                      variant="ghost" size="icon" className="h-6 w-6 shrink-0" title="Copy key"
                      onClick={() => copyKey(lic.serial_key ?? "")}
                      disabled={!lic.serial_key}
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost" size="icon" className="h-6 w-6 shrink-0" title="Regenerate key"
                      onClick={() => handleRegenerateKey(lic.id)}
                    >
                      <RefreshCw className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Feature matrix for selected license */}
        {selectedLicense && (
          <div className="bg-card border border-primary/20 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-4">
              <Layers className="h-4 w-4 text-primary" />
              <p className="text-sm font-semibold text-foreground">
                Features for {selectedLicense.company_name} ({PLAN_LABELS[selectedLicense.plan as LicensePlan]} plan)
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {(Object.keys(PLAN_FEATURES) as LicensePlan[]).flatMap((p) => PLAN_FEATURES[p])
                .filter((v, i, a) => a.indexOf(v) === i)
                .map((feature) => {
                  const enabled = PLAN_FEATURES[selectedLicense.plan as LicensePlan]?.includes(feature);
                  return (
                    <div key={feature} className={cn(
                      "flex items-center gap-2 px-3 py-2 rounded-lg text-xs",
                      enabled ? "bg-success/5 text-success" : "bg-muted/50 text-muted-foreground line-through"
                    )}>
                      {enabled ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <XCircle className="h-3 w-3 shrink-0" />}
                      {feature}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* License Documentation */}
        <div className="bg-card border border-border rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 mb-1">
            <BookOpen className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold text-foreground">License Settings Guide</span>
            <span className="text-[10px] text-muted-foreground ml-1">— click a section to expand</span>
          </div>

          <DocSection title="Plan Tiers & Feature Access" icon={Layers} defaultOpen>
            <p className="text-xs text-muted-foreground mb-2">
              Each company is assigned one plan. Features visible in the sidebar are automatically gated per plan.
            </p>
            <div className="space-y-2">
              {PLAN_DOC.map((p) => (
                <div key={p.plan} className="border border-border rounded-lg p-3 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wide", p.color)}>{p.plan}</span>
                    <span className="text-xs text-muted-foreground">{p.seats} seats · {p.price}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">{p.features}</p>
                </div>
              ))}
            </div>
          </DocSection>

          <DocSection title="License Status Values" icon={Info}>
            <div className="divide-y divide-border/50">
              <DocRow label="active" value="Full access — subscription is live and not expired." />
              <DocRow label="trial" value="Time-limited access controlled by the Trial Ends date." note="Users see a countdown banner when ≤ 7 days remain." />
              <DocRow label="expired" value="Subscription ended. All company users are redirected to a blocked page on login." />
              <DocRow label="suspended" value="Manually blocked. Immediate login block — use for non-payment or policy violation." />
            </div>
          </DocSection>

          <DocSection title="Seat Counting & Limits" icon={Users}>
            <div className="divide-y divide-border/50">
              <DocRow label="What counts as a seat?" value="Each user profile linked to the company's company_id counts as one seat." />
              <DocRow label="Max Seats" value="Set this to the purchased seat count. The dashboard shows used/max." note="Seat enforcement warning is shown when usage exceeds 80%." />
              <DocRow label="Default seats" value="Starter: 5 · Pro: 25 · Enterprise: 9,999 (unlimited)" note="Auto-filled when you pick a plan, but you can override." />
            </div>
          </DocSection>

          <DocSection title="Expiry & Trial Date Fields" icon={Calendar}>
            <div className="divide-y divide-border/50">
              <DocRow label="Expires On" value="Used for active subscriptions. Leave blank for perpetual licenses." note="When this date passes and status is 'active', the license becomes invalid and login is blocked." />
              <DocRow label="Trial Ends" value="Only used when status is 'trial'. Set to the last day of the trial period." note="Leave blank if the trial has no end date." />
            </div>
            <div className="bg-warning/5 border border-warning/20 rounded-lg p-3 text-xs text-muted-foreground mt-1">
              <span className="font-semibold text-warning">Tip:</span> When converting a trial to a paid subscription, change Status to <code className="bg-muted px-1 rounded">active</code>, clear the Trial Ends date, and set a new Expires On date.
            </div>
          </DocSection>

          <DocSection title="How Enforcement Works" icon={Lock}>
            <div className="divide-y divide-border/50">
              <DocRow label="Login blocking" value="ProtectedRoute checks license validity on every page load. Invalid licenses redirect to /license-expired." />
              <DocRow label="Feature gating" value="Sidebar navigation items are hidden automatically if not included in the company's plan." />
              <DocRow label="Super admins" value="Bypass all license checks. You can always manage the system even if a company's license is expired." />
              <DocRow label="No license row" value="If a company has no license entry, their users will be blocked. Always create a license after creating a company." />
            </div>
          </DocSection>

          <DocSection title="Common Admin Tasks" icon={Zap}>
            <div className="space-y-2 text-xs text-muted-foreground">
              {[
                { task: "Activate a trial company", steps: "Edit license → set Status to 'active' → set Expires On → clear Trial Ends → Save" },
                { task: "Suspend a company immediately", steps: "Edit license → set Status to 'suspended' → Save. Users are blocked on next page load." },
                { task: "Upgrade plan (e.g. Starter → Pro)", steps: "Edit license → change Plan → adjust Max Seats if needed → Save. New features appear in sidebar immediately." },
                { task: "Extend an expiring license", steps: "Edit license → update Expires On to the new date → Save." },
                { task: "Reactivate an expired license", steps: "Edit license → set Status to 'active' → set a new Expires On → Save." },
              ].map((item) => (
                <div key={item.task} className="border border-border rounded-lg p-3">
                  <p className="font-semibold text-foreground mb-0.5">{item.task}</p>
                  <p className="text-[11px]">{item.steps}</p>
                </div>
              ))}
            </div>
          </DocSection>
        </div>
      </div>

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit License" : "Create License"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {!editingId && (
              <div className="space-y-1.5">
                <Label>Company</Label>
                <Select value={form.company_id} onValueChange={(v) => setForm((f) => ({ ...f, company_id: v }))}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a company" />
                  </SelectTrigger>
                  <SelectContent>
                    {(editingId ? companies : unlicensedCompanies).map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Plan</Label>
                <Select value={form.plan} onValueChange={(v) => handlePlanChange(v as LicensePlan)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="starter">Starter</SelectItem>
                    <SelectItem value="pro">Pro</SelectItem>
                    <SelectItem value="enterprise">Enterprise</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select value={form.status} onValueChange={(v) => setForm((f) => ({ ...f, status: v as LicenseStatus }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="trial">Trial</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Max Seats</Label>
              <Input
                type="number" min={1} value={form.max_seats}
                onChange={(e) => setForm((f) => ({ ...f, max_seats: parseInt(e.target.value) || 1 }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Expires On</Label>
                <Input type="date" value={form.expires_at} onChange={(e) => setForm((f) => ({ ...f, expires_at: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label>Trial Ends</Label>
                <Input type="date" value={form.trial_ends_at} onChange={(e) => setForm((f) => ({ ...f, trial_ends_at: e.target.value }))} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Input placeholder="Internal notes..." value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? "Saving..." : editingId ? "Update License" : "Create License"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}
