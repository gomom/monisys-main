import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Check, Copy, Edit2, KeyRound, Loader2, Monitor, Plus, ShieldCheck, Users } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/useAuth";
import { LICENSE_QUERY_KEY, useLicense } from "@/hooks/useLicense";
import {
  LICENSE_KEY_PATTERN, LICENSE_PLANS, LICENSE_STATUSES, PLAN_COLORS, PLAN_FEATURES, PLAN_LABELS,
  MAX_DEVICES, PLAN_SEAT_DEFAULTS, STATUS_COLORS, deviceLimitNotice, isLicensePlan, isLicenseStatus, normalizeLicenseKey, parseDeviceLimit,
  type LicensePlan, type LicenseStatus,
} from "@/lib/license-config";
import { generateLicenseKey } from "@/lib/license-keys";
import { sha256Hex } from "@/lib/agent-keys";
import { copyText } from "@/lib/clipboard";

type OverviewRow = Database["public"]["Functions"]["platform_license_overview"]["Returns"][number];
type LicenseKeyRow = Pick<
  Database["public"]["Tables"]["license_keys"]["Row"],
  "id" | "key_prefix" | "plan" | "max_seats" | "max_devices" | "duration_days" | "redeem_by" | "notes" | "created_at" |
  "redeemed_at" | "redeemed_company_id" | "revoked_at"
>;

const MAX_SEATS = 100_000;
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "—");
/** "YYYY-MM-DD" from a date input -> end of that day UTC, or null when empty. */
const endOfDayIso = (d: string) => (d ? new Date(`${d}T23:59:59Z`).toISOString() : null);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const DEVICE_LIMIT_ERROR = `Devices must be a whole number between 1 and ${MAX_DEVICES}, or empty for the plan's limit`;
const PLANS_QUERY_KEY = ["subscription-plans"] as const;

/** Device limit per plan, from the server. */
function usePlanLimits() {
  return useQuery({
    queryKey: PLANS_QUERY_KEY,
    queryFn: async (): Promise<Partial<Record<LicensePlan, number>>> => {
      const { data, error } = await supabase.from("subscription_plans").select("plan, max_devices");
      if (error) throw new Error(error.message);
      return Object.fromEntries((data ?? []).filter((p) => isLicensePlan(p.plan)).map((p) => [p.plan, p.max_devices]));
    },
  });
}

function PlanBadge({ plan }: { plan: string | null }) {
  if (!plan) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Badge variant="outline" className={isLicensePlan(plan) ? PLAN_COLORS[plan] : ""}>
      {isLicensePlan(plan) ? PLAN_LABELS[plan] : plan}
    </Badge>
  );
}

function StatusBadge({ status, valid }: { status: string | null; valid: boolean }) {
  if (!status) return <Badge variant="outline" className={STATUS_COLORS.expired}>No license</Badge>;
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  const cls = !valid ? STATUS_COLORS.expired : isLicenseStatus(status) ? STATUS_COLORS[status] : "";
  return <Badge variant="outline" className={cls}>{valid ? label : `${label} (inactive)`}</Badge>;
}

// ─────────────────────────────── Company admin view ───────────────────────────────

function CompanyLicenseCard() {
  const { roles } = useAuth();
  const { data: license, isLoading, error } = useLicense();
  const queryClient = useQueryClient();
  const [key, setKey] = useState("");

  const activate = useMutation({
    mutationFn: async (raw: string) => {
      const normalized = normalizeLicenseKey(raw);
      if (!LICENSE_KEY_PATTERN.test(normalized)) throw new Error("License keys look like XXXXX-XXXXX-XXXXX-XXXXX");
      const { error: rpcErr } = await supabase.rpc("activate_license", { _key: normalized });
      if (rpcErr) throw new Error(rpcErr.message);
    },
    onSuccess: async () => {
      setKey("");
      toast.success("License activated");
      await queryClient.invalidateQueries({ queryKey: LICENSE_QUERY_KEY });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (!roles.includes("admin")) return null; // platform operator without a company admin role
  if (isLoading) return <div className="h-32 animate-pulse rounded-xl bg-muted/40" />;
  if (error || !license) {
    return <p className="text-sm text-destructive">Could not load your license: {error?.message ?? "unknown error"}</p>;
  }

  const plan = license.plan && isLicensePlan(license.plan) ? license.plan : null;
  const devicePct = license.maxDevices ? Math.min(100, Math.round((license.usedDevices / license.maxDevices) * 100)) : 0;
  const deviceNotice = deviceLimitNotice(license.usedDevices, license.maxDevices);
  const seatPct = license.maxSeats ? Math.min(100, Math.round((license.usedSeats / license.maxSeats) * 100)) : 0;

  return (
    <div className="bg-card border border-border rounded-xl p-5 shadow-card space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldCheck className="h-5 w-5 text-primary" />
        <h2 className="text-sm font-semibold">Your license</h2>
        <PlanBadge plan={license.plan} />
        <StatusBadge status={license.status} valid={license.isValid} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-sm">
        <div>
          <p className="text-xs text-muted-foreground">Devices</p>
          <p className="font-medium">{license.usedDevices} / {license.maxDevices ?? "—"}</p>
          <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden">
            <div className={`h-full ${devicePct >= 100 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${devicePct}%` }} />
          </div>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Seats</p>
          <p className="font-medium">{license.usedSeats} / {license.maxSeats ?? "—"}</p>
          <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden">
            <div className={`h-full ${seatPct >= 100 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${seatPct}%` }} />
          </div>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">{license.status === "trial" ? "Trial ends" : "Expires"}</p>
          <p className="font-medium">
            {license.status === "trial" ? fmtDate(license.trialEndsAt) : license.expiresAt ? fmtDate(license.expiresAt) : "Never"}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Features</p>
          <p className="font-medium">{plan ? PLAN_FEATURES[plan].length : 0} included</p>
        </div>
      </div>

      {deviceNotice && (
        <p className="text-xs text-destructive flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {deviceNotice}
        </p>
      )}

      {plan && (
        <div className="flex flex-wrap gap-1.5">
          {PLAN_FEATURES[plan].map((f) => (
            <span key={f} className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{f}</span>
          ))}
        </div>
      )}

      {license.status !== "suspended" && (
        <div className="border-t border-border pt-4 space-y-2">
          <Label htmlFor="license-key" className="text-xs">Activate or renew with a license key</Label>
          <div className="flex gap-2">
            <Input
              id="license-key"
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              value={key}
              maxLength={29}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && !activate.isPending && key.trim() && activate.mutate(key)}
              className="font-mono tracking-widest"
            />
            <Button onClick={() => activate.mutate(key)} disabled={activate.isPending || !key.trim()}>
              {activate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Activate"}
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            A key for the same plan extends the current expiry; a different plan starts from today. Keys are single-use.
          </p>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────── Platform operator view ───────────────────────────────

interface LicenseForm {
  plan: LicensePlan;
  status: LicenseStatus;
  max_seats: string;
  max_devices: string;
  expires_at: string;
  trial_ends_at: string;
  notes: string;
}

function toForm(row: OverviewRow): LicenseForm {
  return {
    plan: isLicensePlan(row.plan) ? row.plan : "starter",
    status: isLicenseStatus(row.status) ? row.status : "trial",
    max_seats: String(row.max_seats ?? PLAN_SEAT_DEFAULTS.starter),
    max_devices: row.device_limit_override === null ? "" : String(row.device_limit_override),
    expires_at: row.expires_at?.slice(0, 10) ?? "",
    trial_ends_at: row.trial_ends_at?.slice(0, 10) ?? "",
    notes: row.notes ?? "",
  };
}

function parseSeats(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SEATS ? n : null;
}

function PlatformLicenses() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<OverviewRow | null>(null);
  const [form, setForm] = useState<LicenseForm | null>(null);
  const planLimits = usePlanLimits();

  const overview = useQuery({
    queryKey: ["platform-license-overview"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("platform_license_overview");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const save = useMutation({
    mutationFn: async ({ row, f }: { row: OverviewRow; f: LicenseForm }) => {
      const seats = parseSeats(f.max_seats);
      if (seats === null) throw new Error(`Seats must be a whole number between 1 and ${MAX_SEATS}`);
      const devices = parseDeviceLimit(f.max_devices);
      if (devices === undefined) throw new Error(DEVICE_LIMIT_ERROR);
      if (f.notes.length > 1000) throw new Error("Notes are limited to 1000 characters");
      const payload = {
        plan: f.plan,
        status: f.status,
        max_seats: seats,
        max_devices: devices,
        expires_at: endOfDayIso(f.expires_at),
        trial_ends_at: endOfDayIso(f.trial_ends_at),
        notes: f.notes.trim() || null,
        updated_at: new Date().toISOString(),
      };
      if (row.license_id) {
        const { data, error } = await supabase.from("licenses").update(payload).eq("id", row.license_id).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) throw new Error("License not updated (no permission or row missing)");
      } else {
        const { error } = await supabase.from("licenses").insert({ ...payload, company_id: row.company_id });
        if (error) throw new Error(error.message);
      }
    },
    onSuccess: async () => {
      toast.success("License saved");
      setEditing(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["platform-license-overview"] }),
        queryClient.invalidateQueries({ queryKey: LICENSE_QUERY_KEY }),
      ]);
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const open = (row: OverviewRow) => {
    setEditing(row);
    setForm(toForm(row));
  };

  const rows = overview.data ?? [];
  const companyNames = new Map(rows.map((r) => [r.company_id, r.company_name]));

  return (
    <div className="space-y-6">
      <div className="bg-card border border-border rounded-xl shadow-card overflow-hidden">
        <div className="px-5 py-4 border-b border-border flex items-center gap-2">
          <Users className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold">All companies</h2>
          <span className="text-xs text-muted-foreground">(platform operator)</span>
        </div>
        {overview.isLoading ? (
          <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : overview.error ? (
          <p className="p-5 text-sm text-destructive">Failed to load licenses: {overview.error.message}</p>
        ) : rows.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">No companies yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-xs text-muted-foreground">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Company</th>
                  <th className="text-left px-4 py-2 font-medium">Plan</th>
                  <th className="text-left px-4 py-2 font-medium">Status</th>
                  <th className="text-left px-4 py-2 font-medium">Devices</th>
                  <th className="text-left px-4 py-2 font-medium">Seats</th>
                  <th className="text-left px-4 py-2 font-medium">Expires / trial ends</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.company_id} className="border-t border-border">
                    <td className="px-4 py-2.5 font-medium">{r.company_name}</td>
                    <td className="px-4 py-2.5"><PlanBadge plan={r.plan} /></td>
                    <td className="px-4 py-2.5"><StatusBadge status={r.status} valid={r.is_valid} /></td>
                    <td className="px-4 py-2.5">
                      <span className={r.max_devices !== null && r.used_devices > r.max_devices ? "text-destructive font-medium" : ""}>
                        {r.used_devices} / {r.max_devices ?? "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={r.max_seats !== null && r.used_seats > r.max_seats ? "text-destructive font-medium" : ""}>
                        {r.used_seats} / {r.max_seats ?? "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {r.status === "trial" ? fmtDate(r.trial_ends_at) : r.expires_at ? fmtDate(r.expires_at) : r.status ? "Never" : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button size="sm" variant="ghost" onClick={() => open(r)} className="gap-1.5">
                        {r.license_id ? <><Edit2 className="h-3.5 w-3.5" /> Edit</> : <><Plus className="h-3.5 w-3.5" /> Create</>}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <PlanLimitsPanel />

      <LicenseKeysPanel companyNames={companyNames} />

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing?.license_id ? "Edit license" : "Create license"}</DialogTitle>
            <DialogDescription>{editing?.company_name}</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Plan</Label>
                  <Select value={form.plan} onValueChange={(v) => isLicensePlan(v) && setForm({ ...form, plan: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{LICENSE_PLANS.map((p) => <SelectItem key={p} value={p}>{PLAN_LABELS[p]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Status</Label>
                  <Select value={form.status} onValueChange={(v) => isLicenseStatus(v) && setForm({ ...form, status: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{LICENSE_STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="license-max-devices" className="text-xs">Max devices</Label>
                <Input
                  id="license-max-devices" type="number" min={1} max={MAX_DEVICES} value={form.max_devices}
                  placeholder={planLimits.data?.[form.plan] ? `${planLimits.data[form.plan]} (${PLAN_LABELS[form.plan]} plan)` : "Plan's limit"}
                  onChange={(e) => setForm({ ...form, max_devices: e.target.value })}
                />
                {editing && (parseDeviceLimit(form.max_devices) ?? planLimits.data?.[form.plan] ?? Infinity) < editing.used_devices && (
                  <p className="text-[11px] text-warning flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> Below current usage ({editing.used_devices}). Registered devices keep working; new ones are refused.
                  </p>
                )}
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Max seats</Label>
                <Input type="number" min={1} max={MAX_SEATS} value={form.max_seats} onChange={(e) => setForm({ ...form, max_seats: e.target.value })} />
                {editing && editing.max_seats !== null && (parseSeats(form.max_seats) ?? 0) < editing.used_seats && (
                  <p className="text-[11px] text-warning flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> Below current usage ({editing.used_seats}). Existing users keep access; new approvals are blocked.
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Expires (active)</Label>
                  <Input type="date" value={form.expires_at} onChange={(e) => setForm({ ...form, expires_at: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Trial ends</Label>
                  <Input type="date" value={form.trial_ends_at} onChange={(e) => setForm({ ...form, trial_ends_at: e.target.value })} />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">Empty date = no end. Dates end at 23:59:59 UTC.</p>
              <div className="space-y-1">
                <Label className="text-xs">Notes</Label>
                <Input value={form.notes} maxLength={1000} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              disabled={save.isPending || !editing || !form}
              onClick={() => editing && form && save.mutate({ row: editing, f: form })}
            >
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Operator: how many devices each plan allows. Applies to every company without its own limit. */
function PlanLimitsPanel() {
  const queryClient = useQueryClient();
  const limits = usePlanLimits();
  const [draft, setDraft] = useState<Partial<Record<LicensePlan, string>>>({});

  const save = useMutation({
    mutationFn: async ({ plan, raw }: { plan: LicensePlan; raw: string }) => {
      const n = parseDeviceLimit(raw);
      if (n === undefined || n === null) throw new Error(`Devices must be a whole number between 1 and ${MAX_DEVICES}`);
      const { data, error } = await supabase.from("subscription_plans")
        .update({ max_devices: n, updated_at: new Date().toISOString() }).eq("plan", plan).select("plan");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("Plan not updated (no permission or row missing)");
      return plan;
    },
    onSuccess: async (plan) => {
      toast.success(`${PLAN_LABELS[plan]} plan saved`);
      setDraft((d) => ({ ...d, [plan]: undefined }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["platform-license-overview"] }),
        queryClient.invalidateQueries({ queryKey: LICENSE_QUERY_KEY }),
      ]);
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  return (
    <div className="bg-card border border-border rounded-xl shadow-card p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Monitor className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold">Devices per plan</h2>
      </div>
      {limits.error ? (
        <p className="text-sm text-destructive">Failed to load plans: {limits.error.message}</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {LICENSE_PLANS.map((p) => {
            const current = limits.data?.[p];
            const value = draft[p] ?? (current === undefined ? "" : String(current));
            const changed = draft[p] !== undefined && draft[p] !== String(current);
            return (
              <div key={p} className="space-y-1">
                <Label htmlFor={`plan-devices-${p}`} className="text-xs">{PLAN_LABELS[p]}</Label>
                <div className="flex gap-2">
                  <Input
                    id={`plan-devices-${p}`} type="number" min={1} max={MAX_DEVICES} value={value} disabled={limits.isLoading}
                    onChange={(e) => setDraft((d) => ({ ...d, [p]: e.target.value }))}
                  />
                  <Button size="sm" className="h-10" disabled={!changed || save.isPending} onClick={() => save.mutate({ plan: p, raw: value })}>Save</Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">
        Used by every company that has no limit of its own. Lowering a limit never removes devices; it blocks new ones.
      </p>
    </div>
  );
}

interface KeyForm {
  plan: LicensePlan;
  max_seats: string;
  max_devices: string;
  duration_days: string;
  redeem_by: string;
  notes: string;
}

const DEFAULT_KEY_FORM: KeyForm = { plan: "pro", max_seats: String(PLAN_SEAT_DEFAULTS.pro), max_devices: "", duration_days: "365", redeem_by: "", notes: "" };

function LicenseKeysPanel({ companyNames }: { companyNames: Map<string, string> }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [issueOpen, setIssueOpen] = useState(false);
  const [form, setForm] = useState<KeyForm>(DEFAULT_KEY_FORM);
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<LicenseKeyRow | null>(null);

  const keys = useQuery({
    queryKey: ["license-keys"],
    queryFn: async (): Promise<LicenseKeyRow[]> => {
      const { data, error } = await supabase
        .from("license_keys")
        .select("id, key_prefix, plan, max_seats, max_devices, duration_days, redeem_by, notes, created_at, redeemed_at, redeemed_company_id, revoked_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const issue = useMutation({
    mutationFn: async (f: KeyForm): Promise<string> => {
      if (!user) throw new Error("Not signed in");
      const seats = parseSeats(f.max_seats);
      if (seats === null) throw new Error(`Seats must be a whole number between 1 and ${MAX_SEATS}`);
      const devices = parseDeviceLimit(f.max_devices);
      if (devices === undefined) throw new Error(DEVICE_LIMIT_ERROR);
      const days = Number(f.duration_days);
      if (!Number.isInteger(days) || days < 1 || days > 3660) throw new Error("Duration must be 1-3660 days");
      if (f.notes.length > 500) throw new Error("Notes are limited to 500 characters");
      const redeemBy = endOfDayIso(f.redeem_by);
      if (redeemBy && Date.parse(redeemBy) <= Date.now()) throw new Error("Redeem-by date must be in the future");

      const key = generateLicenseKey();
      const { error } = await supabase.from("license_keys").insert({
        key_hash: await sha256Hex(key),
        key_prefix: key.slice(0, 5),
        plan: f.plan,
        max_seats: seats,
        max_devices: devices,
        duration_days: days,
        redeem_by: redeemBy,
        notes: f.notes.trim() || null,
        created_by: user.id,
      });
      if (error) throw new Error(error.message);
      return key;
    },
    onSuccess: async (key) => {
      setIssuedKey(key);
      setCopied(false);
      setForm(DEFAULT_KEY_FORM);
      await queryClient.invalidateQueries({ queryKey: ["license-keys"] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const revoke = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from("license_keys")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", id)
        .is("redeemed_at", null)
        .is("revoked_at", null)
        .select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("Key was already redeemed or revoked");
    },
    onSuccess: async () => {
      toast.success("Key revoked");
      setRevoking(null);
      await queryClient.invalidateQueries({ queryKey: ["license-keys"] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const keyState = (k: LicenseKeyRow): { label: string; cls: string } => {
    if (k.revoked_at) return { label: "Revoked", cls: STATUS_COLORS.suspended };
    if (k.redeemed_at) return { label: `Redeemed ${fmtDate(k.redeemed_at)}`, cls: STATUS_COLORS.active };
    if (k.redeem_by && Date.parse(k.redeem_by) < Date.now()) return { label: "Lapsed", cls: STATUS_COLORS.expired };
    return { label: "Unused", cls: STATUS_COLORS.trial };
  };

  const closeIssue = () => {
    setIssueOpen(false);
    setIssuedKey(null);
  };

  return (
    <div className="bg-card border border-border rounded-xl shadow-card overflow-hidden">
      <div className="px-5 py-4 border-b border-border flex items-center gap-2">
        <KeyRound className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold">License keys</h2>
        <Button size="sm" className="ml-auto gap-1.5" onClick={() => setIssueOpen(true)}>
          <Plus className="h-3.5 w-3.5" /> Issue key
        </Button>
      </div>
      {keys.isLoading ? (
        <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : keys.error ? (
        <p className="p-5 text-sm text-destructive">Failed to load keys: {keys.error.message}</p>
      ) : (keys.data ?? []).length === 0 ? (
        <p className="p-5 text-sm text-muted-foreground">No keys issued yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/30 text-xs text-muted-foreground">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Key</th>
                <th className="text-left px-4 py-2 font-medium">Plan</th>
                <th className="text-left px-4 py-2 font-medium">Devices</th>
                <th className="text-left px-4 py-2 font-medium">Seats</th>
                <th className="text-left px-4 py-2 font-medium">Days</th>
                <th className="text-left px-4 py-2 font-medium">State</th>
                <th className="text-left px-4 py-2 font-medium">Company / notes</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {(keys.data ?? []).map((k) => {
                const st = keyState(k);
                const canRevoke = !k.revoked_at && !k.redeemed_at;
                return (
                  <tr key={k.id} className="border-t border-border">
                    <td className="px-4 py-2.5 font-mono text-xs">{k.key_prefix}-…</td>
                    <td className="px-4 py-2.5"><PlanBadge plan={k.plan} /></td>
                    <td className="px-4 py-2.5">{k.max_devices ?? "Plan"}</td>
                    <td className="px-4 py-2.5">{k.max_seats}</td>
                    <td className="px-4 py-2.5">{k.duration_days}</td>
                    <td className="px-4 py-2.5"><Badge variant="outline" className={st.cls}>{st.label}</Badge></td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground max-w-[220px] truncate">
                      {k.redeemed_company_id ? companyNames.get(k.redeemed_company_id) ?? k.redeemed_company_id : k.notes ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canRevoke && (
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRevoking(k)}>Revoke</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={issueOpen} onOpenChange={(o) => !o && closeIssue()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{issuedKey ? "Key issued" : "Issue license key"}</DialogTitle>
            <DialogDescription>
              {issuedKey ? "Copy it now. Only a hash is stored; it cannot be shown again." : "Single-use key a company admin redeems on the License page."}
            </DialogDescription>
          </DialogHeader>
          {issuedKey ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-3">
              <code className="flex-1 font-mono text-sm tracking-widest break-all">{issuedKey}</code>
              <Button
                size="icon"
                variant="ghost"
                onClick={async () => {
                  try {
                    await copyText(issuedKey);
                    setCopied(true);
                  } catch (e) {
                    toast.error(`Copy failed: ${errMsg(e)}`);
                  }
                }}
              >
                {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Plan</Label>
                  <Select
                    value={form.plan}
                    onValueChange={(v) => isLicensePlan(v) && setForm({ ...form, plan: v, max_seats: String(PLAN_SEAT_DEFAULTS[v]) })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{LICENSE_PLANS.map((p) => <SelectItem key={p} value={p}>{PLAN_LABELS[p]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Seats</Label>
                  <Input type="number" min={1} max={MAX_SEATS} value={form.max_seats} onChange={(e) => setForm({ ...form, max_seats: e.target.value })} />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="key-max-devices" className="text-xs">Devices</Label>
                  <Input id="key-max-devices" type="number" min={1} max={MAX_DEVICES} value={form.max_devices} placeholder="Plan's limit" onChange={(e) => setForm({ ...form, max_devices: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Duration (days)</Label>
                  <Input type="number" min={1} max={3660} value={form.duration_days} onChange={(e) => setForm({ ...form, duration_days: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Redeem by (optional)</Label>
                  <Input type="date" value={form.redeem_by} onChange={(e) => setForm({ ...form, redeem_by: e.target.value })} />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Notes (customer, order no.)</Label>
                <Input value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            {issuedKey ? (
              <Button onClick={closeIssue}>Done</Button>
            ) : (
              <>
                <Button variant="outline" onClick={closeIssue}>Cancel</Button>
                <Button disabled={issue.isPending} onClick={() => issue.mutate(form)}>
                  {issue.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Issue key"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke key {revoking?.key_prefix}-…?</AlertDialogTitle>
            <AlertDialogDescription>It can no longer be redeemed. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={revoke.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (revoking) revoke.mutate(revoking.id);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─────────────────────────────── Page ───────────────────────────────

export default function AdminLicenses() {
  const { data: license } = useLicense();
  return (
    <AppLayout title="License" subtitle="Plan, devices, seats and license keys">
      <div className="space-y-6 max-w-5xl">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors">← Back to Settings</Link>
        <CompanyLicenseCard />
        {license?.isPlatformAdmin && <PlatformLicenses />}
      </div>
    </AppLayout>
  );
}
