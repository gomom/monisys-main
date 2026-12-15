import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, KeyRound, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  AUDIT_INTEGRATIONS_BY_TYPE, LABELS, attributionLevel, categorySupport, coverageNotes, limitedCategories, sourcesFor,
} from "@/lib/storage-monitoring/capabilities";
import { displayLocation, normalizeExtension, parseNfs, parseUnc, splitList, validateTarget, type FieldErrors } from "@/lib/storage-monitoring/validation";
import {
  ENVIRONMENTS, EVENT_CATEGORIES, type AuditIntegration, type Environment, type EventCategory, type EventSource,
  type StorageTarget, type TargetInput, type TargetType,
} from "@/lib/storage-monitoring/types";
import { useStorageMutations, useStoragePolicies, useStorageSensors } from "@/hooks/useStorageMonitoring";
import { SupportBadge } from "./badges";
import { ConnectionTestPanel } from "./ConnectionTestPanel";
import { CoveragePanel } from "./CoveragePanel";

interface FormState {
  name: string; description: string; targetType: TargetType;
  path: string; server: string; shareOrExport: string; subPath: string;
  eventSource: EventSource; sensorDeviceId: string; auditIntegration: AuditIntegration | ""; reconcileIntervalMinutes: string;
  credentialRef: string; recursive: boolean; includePatterns: string; excludePatterns: string; fileExtensions: string;
  maxInspectMb: string; eventCategories: EventCategory[]; policyId: string; retentionDays: string; forwardToSiem: boolean;
  tags: string; owner: string; businessUnit: string; environment: Environment | ""; enabled: boolean;
}

const NONE = "__none__";

const EMPTY: FormState = {
  name: "", description: "", targetType: "smb", path: "", server: "", shareOrExport: "", subPath: "",
  eventSource: "server_audit", sensorDeviceId: "", auditIntegration: "", reconcileIntervalMinutes: "60", credentialRef: "",
  recursive: true, includePatterns: "", excludePatterns: "~$*\n*.tmp", fileExtensions: "", maxInspectMb: "",
  eventCategories: ["create", "modify", "delete", "rename"], policyId: "", retentionDays: "180", forwardToSiem: false,
  tags: "", owner: "", businessUnit: "", environment: "production", enabled: true,
};

function fromTarget(t: StorageTarget): FormState {
  return {
    name: t.name, description: t.description ?? "", targetType: t.targetType, path: t.path ?? "", server: t.server ?? "",
    shareOrExport: t.shareOrExport ?? "", subPath: t.subPath ?? "", eventSource: t.eventSource, sensorDeviceId: t.sensorDeviceId ?? "",
    auditIntegration: t.auditIntegration ?? "", reconcileIntervalMinutes: String(t.reconcileIntervalMinutes ?? 60), credentialRef: t.credentialRef ?? "",
    recursive: t.recursive, includePatterns: t.includePatterns.join("\n"), excludePatterns: t.excludePatterns.join("\n"),
    fileExtensions: t.fileExtensions.join(", "), maxInspectMb: t.maxInspectBytes ? String(Math.round((t.maxInspectBytes / 1048576) * 100) / 100) : "",
    eventCategories: t.eventCategories, policyId: t.policyId ?? "", retentionDays: t.retentionDays ? String(t.retentionDays) : "",
    forwardToSiem: t.forwardToSiem, tags: t.tags.join(", "), owner: t.owner ?? "", businessUnit: t.businessUnit ?? "",
    environment: t.environment ?? "", enabled: t.enabled,
  };
}

const intOrNull = (s: string): number | null => {
  const v = s.trim();
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

function toInput(f: FormState): TargetInput {
  const remote = f.targetType !== "local";
  const mb = intOrNull(f.maxInspectMb);
  return {
    name: f.name.trim(), description: f.description.trim() || null, targetType: f.targetType,
    path: f.path.trim() || null, server: remote ? f.server.trim() || null : null, shareOrExport: remote ? f.shareOrExport.trim() || null : null,
    subPath: remote ? f.subPath.trim().replace(/^[\\/]+/, "") || null : null,
    eventSource: f.eventSource, sensorDeviceId: f.sensorDeviceId || null,
    auditIntegration: f.eventSource === "server_audit" && f.auditIntegration ? f.auditIntegration : null,
    reconcileIntervalMinutes: f.eventSource === "reconciliation" ? intOrNull(f.reconcileIntervalMinutes) : null,
    recursive: f.recursive, includePatterns: splitList(f.includePatterns), excludePatterns: splitList(f.excludePatterns),
    fileExtensions: Array.from(new Set(splitList(f.fileExtensions).map(normalizeExtension).filter(Boolean))),
    maxInspectBytes: mb === null ? null : Number.isNaN(mb) ? NaN : Math.round(mb * 1048576),
    eventCategories: f.eventCategories, policyId: f.policyId || null, retentionDays: intOrNull(f.retentionDays),
    forwardToSiem: f.forwardToSiem, credentialRef: remote ? f.credentialRef.trim() || null : null,
    tags: splitList(f.tags), owner: f.owner.trim() || null, businessUnit: f.businessUnit.trim() || null,
    environment: f.environment || null, enabled: f.enabled,
  };
}

const STEPS = ["Target", "Event source", "Collection", "Policy & ownership", "Review & test"] as const;

function stepFields(step: number, type: TargetType): (keyof FieldErrors)[] {
  switch (step) {
    case 0: return ["name", "description", "targetType", "server", "shareOrExport", "subPath", "location", ...(type === "local" ? ["path" as const] : [])];
    case 1: return ["eventSource", "sensorDeviceId", "auditIntegration", "reconcileIntervalMinutes", "credentialRef", ...(type !== "local" ? ["path" as const] : [])];
    case 2: return ["eventCategories", "includePatterns", "excludePatterns", "fileExtensions", "maxInspectBytes"];
    case 3: return ["policyId", "retentionDays", "tags", "owner", "businessUnit", "environment"];
    default: return [];
  }
}

function FieldError({ id, msg }: { id: string; msg?: string }) {
  if (!msg) return null;
  return <p id={id} className="text-xs text-destructive" role="alert">{msg}</p>;
}

function Field({ id, label, hint, error, children, required }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode; required?: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-medium">{label}{required && <span className="text-destructive" aria-hidden> *</span>}</Label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className="text-[11px] text-muted-foreground">{hint}</p>}
      <FieldError id={`${id}-error`} msg={error} />
    </div>
  );
}

export function TargetFormDialog({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: StorageTarget | null }) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [step, setStep] = useState(0);
  const [touched, setTouched] = useState<Set<number>>(new Set());
  const [ackLimits, setAckLimits] = useState(false);
  const [ackUntested, setAckUntested] = useState(false);
  const [locationInput, setLocationInput] = useState("");
  const [test, setTest] = useState<{ id: string; snapshot: string } | null>(null);
  const [testPassed, setTestPassed] = useState<string | null>(null);
  const policies = useStoragePolicies(open);
  const sensors = useStorageSensors(open);
  const { create, update, requestTest } = useStorageMutations();
  const editing = !!target;
  const bodyRef = useRef<HTMLDivElement>(null);
  // Each step starts at the top.
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [step]);

  useEffect(() => {
    if (!open) return;
    const f = target ? fromTarget(target) : EMPTY;
    setForm(f);
    setStep(0);
    setTouched(new Set());
    setAckLimits(!!target);
    setAckUntested(false);
    setTest(null);
    setTestPassed(null);
    setLocationInput(target ? displayLocation(target) : "");
  }, [open, target]);

  const input = useMemo(() => toInput(form), [form]);
  const errors = useMemo(() => validateTarget(input), [input]);
  const snapshot = useMemo(() => JSON.stringify(input), [input]);
  const limited = limitedCategories(form.targetType, form.eventSource, form.eventCategories);
  const notes = coverageNotes(form.targetType, form.eventSource, form.auditIntegration || null, form.recursive);
  const attribution = attributionLevel(form.targetType, form.eventSource);
  const testCurrent = test?.snapshot === snapshot;
  const passedCurrent = testPassed === snapshot;
  const busy = create.isPending || update.isPending;

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const err = (k: keyof FieldErrors, s: number) => (touched.has(s) ? errors[k] : undefined);
  const stepHasErrors = (s: number) => stepFields(s, form.targetType).some((k) => errors[k]);

  // Keep source-dependent settings consistent when type or source changes.
  const changeType = (type: TargetType) => setForm((f) => {
    const allowed = sourcesFor(type);
    const source = allowed.includes(f.eventSource) ? f.eventSource : allowed[0];
    return normalize({ ...f, targetType: type, eventSource: source });
  });
  const changeSource = (source: EventSource) => setForm((f) => normalize({ ...f, eventSource: source }));
  function normalize(f: FormState): FormState {
    const cats = f.eventCategories.filter((c) => categorySupport(f.targetType, f.eventSource, c) !== "unsupported");
    const integ = f.eventSource === "server_audit" && f.targetType !== "local" && f.auditIntegration && AUDIT_INTEGRATIONS_BY_TYPE[f.targetType].includes(f.auditIntegration) ? f.auditIntegration : "";
    return { ...f, eventCategories: cats.length ? cats : ["create", "modify", "delete"].filter((c) => categorySupport(f.targetType, f.eventSource, c as EventCategory) !== "unsupported") as EventCategory[], auditIntegration: integ, credentialRef: f.targetType === "local" ? "" : f.credentialRef };
  }

  const applyLocation = (raw: string) => {
    setLocationInput(raw);
    if (form.targetType === "smb") {
      const u = parseUnc(raw);
      if (u) setForm((f) => ({ ...f, server: u.server, shareOrExport: u.share, subPath: u.subPath ?? "" }));
    } else if (form.targetType === "nfs") {
      const n = parseNfs(raw);
      if (n) setForm((f) => ({ ...f, server: n.server, shareOrExport: n.export, subPath: "" }));
    }
  };

  const next = () => {
    setTouched((t) => new Set(t).add(step));
    if (stepHasErrors(step)) return;
    if (step === 2 && limited.length > 0 && !ackLimits) return;
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const runTest = async () => {
    setTouched(new Set([0, 1, 2, 3]));
    if (Object.keys(errors).length) { toast.error("Fix the highlighted fields before testing."); return; }
    try {
      const id = await requestTest.mutateAsync({ input, targetId: target?.id ?? null });
      setTest({ id, snapshot });
      toast.info("Connection test requested. Waiting for the sensor to answer…");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not request a test");
    }
  };

  const save = async () => {
    const all = new Set([0, 1, 2, 3]);
    setTouched(all);
    const firstBad = [0, 1, 2, 3].find(stepHasErrors);
    if (firstBad !== undefined) { setStep(firstBad); toast.error("Some fields need attention."); return; }
    if (limited.length && !ackLimits) { setStep(2); return; }
    if (!passedCurrent && !ackUntested) { toast.error("Run a passing connection test, or confirm saving without one."); return; }
    try {
      if (target) await update.mutateAsync({ id: target.id, version: target.version, input });
      else await create.mutateAsync(input);
      toast.success(target ? `Saved changes to "${input.name}"` : `Added "${input.name}". It shows "Awaiting sensor" until the sensor reports.`);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    }
  };

  const sensorOptions = sensors.data ?? [];
  const remote = form.targetType !== "local";
  const needsMount = remote && form.eventSource !== "server_audit";

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      {/* Fixed height keeps the footer in place between steps; outside clicks never discard the wizard (Esc / Cancel / X do). */}
      <DialogContent className="flex h-[min(92vh,820px)] max-w-3xl flex-col gap-0 p-0" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader className="border-b p-5 pb-4">
          <DialogTitle>{editing ? `Edit "${target?.name}"` : "Add monitored path"}</DialogTitle>
          <DialogDescription>
            Choose what to monitor and where the events come from. Coverage depends on the event source; limitations are shown before you save.
          </DialogDescription>
          <ol className="mt-3 flex flex-wrap gap-1.5" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s}>
                <button type="button" onClick={() => (i < step || touched.has(i - 1) || editing ? setStep(i) : undefined)}
                  aria-current={i === step ? "step" : undefined}
                  className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium",
                    i === step ? "border-primary bg-primary text-primary-foreground" : i < step ? "border-primary/40 text-foreground" : "border-border text-muted-foreground",
                    touched.has(i) && stepHasErrors(i) && "border-destructive text-destructive")}>
                  {i < step && !stepHasErrors(i) ? <Check className="h-3 w-3" aria-hidden /> : <span aria-hidden>{i + 1}</span>}
                  {s}
                </button>
              </li>
            ))}
          </ol>
        </DialogHeader>

        <div ref={bodyRef} className="flex-1 space-y-5 overflow-y-auto p-5">
          {step === 0 && (
            <>
              <Field id="st-name" label="Display name" error={err("name", 0)} required>
                <Input id="st-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={120} aria-invalid={!!err("name", 0)} aria-describedby="st-name-error" />
              </Field>
              <Field id="st-desc" label="Description" hint="Optional. What is stored here and why it is monitored." error={err("description", 0)}>
                <Textarea id="st-desc" rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={1000} />
              </Field>
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium">Target type <span className="text-destructive" aria-hidden>*</span></legend>
                <RadioGroup value={form.targetType} onValueChange={(v) => changeType(v as TargetType)} className="grid gap-2 sm:grid-cols-3">
                  {(["local", "smb", "nfs"] as TargetType[]).map((t) => (
                    <Label key={t} htmlFor={`tt-${t}`} className={cn("flex cursor-pointer items-start gap-2 rounded-lg border p-3", form.targetType === t && "border-primary bg-primary/5")}>
                      <RadioGroupItem id={`tt-${t}`} value={t} className="mt-0.5" />
                      <span>
                        <span className="block text-sm font-medium">{LABELS.targetType[t]}</span>
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          {t === "local" ? "A folder on one machine with the agent installed." : t === "smb" ? "Windows file server, Samba or NAS share." : "Export from a Linux/Unix server or NAS."}
                        </span>
                      </span>
                    </Label>
                  ))}
                </RadioGroup>
              </fieldset>
              {form.targetType === "local" ? (
                <Field id="st-path" label="Path" hint="Absolute path on the sensor machine, e.g. D:\Exports or /srv/data." error={err("path", 0)} required>
                  <Input id="st-path" value={form.path} onChange={(e) => set("path", e.target.value)} className="font-mono text-xs" maxLength={1024} aria-invalid={!!err("path", 0)} />
                </Field>
              ) : (
                <div className="space-y-3 rounded-lg border p-3">
                  <Field id="st-loc" label={form.targetType === "smb" ? "UNC path (paste to fill)" : "Export (paste server:/export to fill)"}
                    hint={form.targetType === "smb" ? "e.g. \\\\fs01.corp.example\\Finance\\Reports" : "e.g. nas02.corp.example:/exports/eng"}>
                    <Input id="st-loc" value={locationInput} onChange={(e) => applyLocation(e.target.value)} className="font-mono text-xs" maxLength={1200} />
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field id="st-server" label="Server" error={err("server", 0)} required>
                      <Input id="st-server" value={form.server} onChange={(e) => set("server", e.target.value)} className="font-mono text-xs" maxLength={253} aria-invalid={!!err("server", 0)} />
                    </Field>
                    <Field id="st-share" label={form.targetType === "smb" ? "Share" : "Export path"} error={err("shareOrExport", 0)} required>
                      <Input id="st-share" value={form.shareOrExport} onChange={(e) => set("shareOrExport", e.target.value)} className="font-mono text-xs" maxLength={1024} aria-invalid={!!err("shareOrExport", 0)} />
                    </Field>
                    <Field id="st-sub" label="Sub-folder" hint="Optional" error={err("subPath", 0)}>
                      <Input id="st-sub" value={form.subPath} onChange={(e) => set("subPath", e.target.value)} className="font-mono text-xs" maxLength={1024} />
                    </Field>
                  </div>
                  <p className="text-[11px] text-muted-foreground">Monitors: <span className="font-mono">{displayLocation(input)}</span></p>
                </div>
              )}
              <FieldError id="st-location-error" msg={err("location", 0)} />
            </>
          )}

          {step === 1 && (
            <>
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium">Event source <span className="text-destructive" aria-hidden>*</span></legend>
                <RadioGroup value={form.eventSource} onValueChange={(v) => changeSource(v as EventSource)} className="space-y-2">
                  {sourcesFor(form.targetType).map((s) => (
                    <Label key={s} htmlFor={`src-${s}`} className={cn("flex cursor-pointer items-start gap-2 rounded-lg border p-3", form.eventSource === s && "border-primary bg-primary/5")}>
                      <RadioGroupItem id={`src-${s}`} value={s} className="mt-0.5" />
                      <span className="space-y-0.5">
                        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          {LABELS.source[s]}
                          {s === "server_audit" && <span className="rounded bg-emerald-500/10 px-1.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">Recommended for shares</span>}
                        </span>
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          {s === "endpoint_sensor" && (remote ? "The Monisys agent watches the share where it is mounted on its host." : "The Monisys agent on the machine watches the folder.")}
                          {s === "server_audit" && "A collector reads the storage server's native audit log."}
                          {s === "reconciliation" && "A sensor scans the tree on a schedule and reports differences."}
                        </span>
                        <span className="block text-[11px] font-normal">{LABELS.attribution[attributionLevel(form.targetType, s)]}</span>
                      </span>
                    </Label>
                  ))}
                </RadioGroup>
              </fieldset>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="st-sensor" label={form.eventSource === "server_audit" ? "Collector" : "Sensor"} required
                  hint={sensors.isLoading ? "Loading devices…" : sensors.error ? undefined : "Devices enrolled with a Monisys agent."}
                  error={err("sensorDeviceId", 1) ?? (sensors.error ? `Could not load devices: ${(sensors.error as Error).message}` : undefined)}>
                  <Select value={form.sensorDeviceId || undefined} onValueChange={(v) => set("sensorDeviceId", v)}>
                    <SelectTrigger id="st-sensor" aria-invalid={!!err("sensorDeviceId", 1)}><SelectValue placeholder="Choose a device" /></SelectTrigger>
                    <SelectContent>
                      {sensorOptions.length === 0 && <div className="p-2 text-xs text-muted-foreground">No enrolled devices.</div>}
                      {sensorOptions.map((s) => <SelectItem key={s.deviceId} value={s.deviceId}>{s.label}{s.online ? "" : " (offline)"}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                {form.eventSource === "server_audit" && remote && (
                  <Field id="st-integ" label="Audit integration" error={err("auditIntegration", 1)} required>
                    <Select value={form.auditIntegration || undefined} onValueChange={(v) => set("auditIntegration", v as AuditIntegration)}>
                      <SelectTrigger id="st-integ" aria-invalid={!!err("auditIntegration", 1)}><SelectValue placeholder="Choose the server's audit facility" /></SelectTrigger>
                      <SelectContent>
                        {AUDIT_INTEGRATIONS_BY_TYPE[form.targetType as "smb" | "nfs"].map((i) => <SelectItem key={i} value={i}>{LABELS.integration[i]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
                {form.eventSource === "reconciliation" && (
                  <Field id="st-int" label="Scan interval (minutes)" hint="5–1440. Changes that come and go between scans are not seen." error={err("reconcileIntervalMinutes", 1)} required>
                    <Input id="st-int" type="number" inputMode="numeric" min={5} max={1440} value={form.reconcileIntervalMinutes} onChange={(e) => set("reconcileIntervalMinutes", e.target.value)} />
                  </Field>
                )}
                {needsMount && (
                  <Field id="st-mount" label="Mount path on the sensor" hint="Where the share is mounted on that device, e.g. /mnt/finance or Z:\" error={err("path", 1)} required>
                    <Input id="st-mount" value={form.path} onChange={(e) => set("path", e.target.value)} className="font-mono text-xs" maxLength={1024} aria-invalid={!!err("path", 1)} />
                  </Field>
                )}
              </div>

              {remote && (
                <div className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-center gap-2 text-xs font-medium"><KeyRound className="h-3.5 w-3.5" aria-hidden />Credential</div>
                  <p className="text-[11px] text-muted-foreground">
                    Monisys never stores passwords, tokens or keys. Create the credential in the collector host's secret store and enter its reference name here.
                    {form.eventSource === "endpoint_sensor" && " Not needed when the share is already mounted by the sensor host."}
                  </p>
                  {editing && target?.credentialRef && form.credentialRef === target.credentialRef && (
                    <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">Credential reference configured.</p>
                  )}
                  <Field id="st-cred" label="Secret reference" hint="e.g. vault:storage/fs01-audit-reader. Do not paste a password." error={err("credentialRef", 1)}>
                    <Input id="st-cred" value={form.credentialRef} onChange={(e) => set("credentialRef", e.target.value)} className="font-mono text-xs" maxLength={200}
                      autoComplete="off" spellCheck={false} aria-invalid={!!err("credentialRef", 1)} />
                  </Field>
                </div>
              )}

              <CoveragePanel notes={notes} />
            </>
          )}

          {step === 2 && (
            <>
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium">Event categories <span className="text-destructive" aria-hidden>*</span></legend>
                <p className="text-[11px] text-muted-foreground">Categories this source cannot see are disabled.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {EVENT_CATEGORIES.map((c) => {
                    const sup = categorySupport(form.targetType, form.eventSource, c);
                    const disabled = sup === "unsupported";
                    const checked = form.eventCategories.includes(c);
                    return (
                      <label key={c} htmlFor={`cat-${c}`} className={cn("flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm", disabled ? "opacity-60" : "cursor-pointer")}>
                        <span className="flex items-center gap-2">
                          <Checkbox id={`cat-${c}`} checked={checked} disabled={disabled}
                            onCheckedChange={(v) => set("eventCategories", v ? [...form.eventCategories, c] : form.eventCategories.filter((x) => x !== c))} />
                          {LABELS.category[c]}
                        </span>
                        <SupportBadge support={sup} />
                      </label>
                    );
                  })}
                </div>
                <FieldError id="st-cats-error" msg={err("eventCategories", 2)} />
              </fieldset>

              {limited.length > 0 && (
                <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3" role="note">
                  <p className="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />Not reliably observable from this source</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-[11px]">
                    {limited.map((c) => (
                      <li key={c}>
                        <strong>{LABELS.category[c]}</strong>: {categorySupport(form.targetType, form.eventSource, c) === "inferred" ? "derived by correlation or comparison, not observed; labelled 'inferred'." : "reported only in some conditions; events may be missing."}
                      </li>
                    ))}
                  </ul>
                  <label htmlFor="ack-limits" className="flex items-center gap-2 text-xs">
                    <Checkbox id="ack-limits" checked={ackLimits} onCheckedChange={(v) => setAckLimits(v === true)} />
                    I understand these limitations
                  </label>
                  {touched.has(2) && !ackLimits && <p className="text-xs text-destructive" role="alert">Acknowledge the limitations to continue.</p>}
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <Label htmlFor="st-rec" className="text-sm">Include sub-folders</Label>
                  <p className="text-[11px] text-muted-foreground">Monitor nested directories recursively.</p>
                </div>
                <Switch id="st-rec" checked={form.recursive} onCheckedChange={(v) => set("recursive", v)} />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="st-inc" label="Include patterns" hint="One glob per line; empty = everything." error={err("includePatterns", 2)}>
                  <Textarea id="st-inc" rows={3} value={form.includePatterns} onChange={(e) => set("includePatterns", e.target.value)} className="font-mono text-xs" />
                </Field>
                <Field id="st-exc" label="Exclude patterns" hint="One glob per line, e.g. ~$* or */cache/*" error={err("excludePatterns", 2)}>
                  <Textarea id="st-exc" rows={3} value={form.excludePatterns} onChange={(e) => set("excludePatterns", e.target.value)} className="font-mono text-xs" />
                </Field>
                <Field id="st-ext" label="File types to inspect" hint="Extensions, comma separated (pdf, xlsx). Empty = all." error={err("fileExtensions", 2)}>
                  <Input id="st-ext" value={form.fileExtensions} onChange={(e) => set("fileExtensions", e.target.value)} className="text-xs" />
                </Field>
                <Field id="st-max" label="Maximum file size for inspection (MB)" hint="Optional. Applies only to a separately authorised content inspection workflow." error={err("maxInspectBytes", 2)}>
                  <Input id="st-max" type="number" inputMode="decimal" min={0} value={form.maxInspectMb} onChange={(e) => set("maxInspectMb", e.target.value)} />
                </Field>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="st-pol" label="Assigned DLP policy" hint={policies.error ? undefined : "Events from this target are evaluated against it."}
                  error={err("policyId", 3) ?? (policies.error ? `Could not load policies: ${(policies.error as Error).message}` : undefined)}>
                  <Select value={form.policyId || NONE} onValueChange={(v) => set("policyId", v === NONE ? "" : v)}>
                    <SelectTrigger id="st-pol"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No policy (record only)</SelectItem>
                      {(policies.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{p.name}{p.status !== "active" ? ` (${p.status.replace("_", " ")})` : ""}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field id="st-ret" label="Event retention (days)" hint="1–3650. Empty uses the default (180)." error={err("retentionDays", 3)}>
                  <Input id="st-ret" type="number" inputMode="numeric" min={1} max={3650} value={form.retentionDays} onChange={(e) => set("retentionDays", e.target.value)} />
                </Field>
                <Field id="st-owner" label="Owner" error={err("owner", 3)}>
                  <Input id="st-owner" value={form.owner} onChange={(e) => set("owner", e.target.value)} maxLength={120} />
                </Field>
                <Field id="st-bu" label="Business unit" error={err("businessUnit", 3)}>
                  <Input id="st-bu" value={form.businessUnit} onChange={(e) => set("businessUnit", e.target.value)} maxLength={120} />
                </Field>
                <Field id="st-env" label="Environment" error={err("environment", 3)}>
                  <Select value={form.environment || NONE} onValueChange={(v) => set("environment", v === NONE ? "" : (v as Environment))}>
                    <SelectTrigger id="st-env"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Not set</SelectItem>
                      {ENVIRONMENTS.map((e) => <SelectItem key={e} value={e} className="capitalize">{e}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field id="st-tags" label="Tags" hint="Comma separated, up to 20." error={err("tags", 3)}>
                  <Input id="st-tags" value={form.tags} onChange={(e) => set("tags", e.target.value)} />
                </Field>
              </div>
              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <Label htmlFor="st-siem" className="text-sm">Forward events to SIEM</Label>
                  <p className="text-[11px] text-muted-foreground">The collector forwards events only if a SIEM output is configured on it.</p>
                </div>
                <Switch id="st-siem" checked={form.forwardToSiem} onCheckedChange={(v) => set("forwardToSiem", v)} />
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <dl className="grid gap-x-6 gap-y-2 rounded-lg border p-4 text-xs sm:grid-cols-2">
                <Summary k="Name" v={input.name || "—"} />
                <Summary k="Location" v={<span className="font-mono">{displayLocation(input) || "—"}</span>} />
                <Summary k="Source" v={`${LABELS.source[input.eventSource]}${input.auditIntegration ? ` — ${LABELS.integration[input.auditIntegration]}` : ""}`} />
                <Summary k={input.eventSource === "server_audit" ? "Collector" : "Sensor"} v={input.sensorDeviceId ?? "—"} />
                <Summary k="Recursive" v={input.recursive ? "Yes" : "Top level only"} />
                <Summary k="Categories" v={input.eventCategories.map((c) => LABELS.category[c]).join(", ")} />
                <Summary k="Policy" v={(policies.data ?? []).find((p) => p.id === input.policyId)?.name ?? "None"} />
                <Summary k="Retention" v={`${input.retentionDays ?? 180} days`} />
                <Summary k="Credential" v={input.credentialRef ? "Reference configured" : "None"} />
                <Summary k="Attribution" v={LABELS.attribution[attribution]} />
              </dl>
              <CoveragePanel notes={notes} compact />
              <div className="space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">Test connection</p>
                    <p className="text-[11px] text-muted-foreground">The {input.eventSource === "server_audit" ? "collector" : "sensor"} checks reachability, permissions{input.eventSource === "server_audit" ? " and that auditing is enabled" : ""}.</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={runTest} disabled={requestTest.isPending || busy}>
                    {requestTest.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}Test connection
                  </Button>
                </div>
                {test && <ConnectionTestPanel key={test.id} testId={test.id} stale={!testCurrent} onResult={(ok) => setTestPassed(ok ? test.snapshot : null)} />}
              </div>
              {!passedCurrent && (
                <label htmlFor="ack-untested" className="flex items-start gap-2 text-xs">
                  <Checkbox id="ack-untested" checked={ackUntested} onCheckedChange={(v) => setAckUntested(v === true)} className="mt-0.5" />
                  Save without a passing test. The target will show "Awaiting sensor" until its {input.eventSource === "server_audit" ? "collector" : "sensor"} confirms the configuration.
                </label>
              )}
              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <Label htmlFor="st-enabled" className="text-sm">Enable monitoring on save</Label>
                  <p className="text-[11px] text-muted-foreground">Turn off to save the configuration paused.</p>
                </div>
                <Switch id="st-enabled" checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
              </div>
            </>
          )}
        </div>

        <DialogFooter className="flex-row items-center justify-between gap-2 border-t p-4 sm:justify-between">
          <Button type="button" variant="ghost" onClick={() => (step === 0 ? onOpenChange(false) : setStep(step - 1))} disabled={busy}>
            {step === 0 ? "Cancel" : <><ChevronLeft className="mr-1 h-4 w-4" aria-hidden />Back</>}
          </Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" onClick={next}>Next<ChevronRight className="ml-1 h-4 w-4" aria-hidden /></Button>
          ) : (
            <Button type="button" onClick={save} disabled={busy || (!passedCurrent && !ackUntested)}>
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Save className="mr-1.5 h-4 w-4" aria-hidden />}
              {editing ? "Save changes" : "Add monitored path"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Summary({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="break-words font-medium">{v}</dd>
    </div>
  );
}
