import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Building2, Loader2, Plus, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { isLicensePlan, PLAN_LABELS } from "@/lib/license-config";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const EMPTY_ADMIN = { email: "", username: "", password: "" };

/** Creates a company's administrator through admin-create-user; throws with the server's own message. */
async function createAdmin(companyId: string, f: typeof EMPTY_ADMIN): Promise<void> {
  const { error } = await supabase.functions.invoke("admin-create-user", {
    body: { email: f.email.trim(), password: f.password, username: f.username.trim() || f.email.trim().split("@")[0], role: "admin", company_id: companyId },
  });
  if (!error) return;
  const ctx: unknown = (error as { context?: unknown }).context;
  const body: unknown = ctx instanceof Response ? await ctx.json().catch(() => null) : null;
  const message = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  throw new Error(typeof message === "string" ? message : error.message);
}

/** Platform operator: every company on this server. Their monitoring data stays private to each company. */
export function PlatformCompanies({ ownCompanyId }: { ownCompanyId: string | null }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [adminFor, setAdminFor] = useState<{ id: string; name: string } | null>(null);
  const [admin, setAdmin] = useState(EMPTY_ADMIN);

  const overview = useQuery({
    queryKey: ["platform-license-overview"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("platform_license_overview");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["platform-license-overview"] });

  const create = useMutation({
    mutationFn: async (raw: string) => {
      const clean = raw.trim();
      const { data, error } = await supabase.rpc("platform_create_company", { _name: clean });
      if (error) throw new Error(error.message);
      return { id: data, name: clean };
    },
    onSuccess: async (company) => {
      setName("");
      toast.success(`${company.name} created. Now add its first administrator.`);
      setAdmin(EMPTY_ADMIN);
      setAdminFor(company);
      await refresh();
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const addAdmin = useMutation({
    mutationFn: async ({ companyId, f }: { companyId: string; f: typeof EMPTY_ADMIN }) => createAdmin(companyId, f),
    onSuccess: async () => {
      toast.success("Administrator created. They can sign in now.");
      setAdminFor(null);
      setAdmin(EMPTY_ADMIN);
      await refresh();
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const nameOk = name.trim().length >= 1 && name.trim().length <= 120;
  const adminOk = /^[^@\s]+@[^@\s]+$/.test(admin.email.trim()) && admin.password.length >= 8;
  const rows = overview.data ?? [];

  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => { e.preventDefault(); if (nameOk && !create.isPending) create.mutate(name); }}
      >
        <Input aria-label="New company name" placeholder="New company name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className="h-9 text-sm" />
        <Button type="submit" size="sm" className="h-9 gap-1.5" disabled={!nameOk || create.isPending}>
          {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create company
        </Button>
      </form>

      <div className="bg-card border border-border rounded-xl overflow-x-auto shadow-card">
        {overview.isLoading ? (
          <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : overview.error ? (
          <p className="p-5 text-sm text-destructive">Failed to load companies: {overview.error.message}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-muted/30 text-xs text-muted-foreground">
              <tr>
                {["Company", "Subscription", "Devices", "Users"].map((h) => <th key={h} className="text-left px-4 py-2 font-medium">{h}</th>)}
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.company_id} className="border-t border-border">
                  <td className="px-4 py-2.5 font-medium">
                    <span className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-primary" /> {r.company_name}
                      {r.company_id === ownCompanyId && <Badge variant="outline">Yours</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    <Link to="/admin/licenses" className="underline-offset-2 hover:underline">
                      {r.plan && isLicensePlan(r.plan) ? PLAN_LABELS[r.plan] : "None"}{r.status ? `, ${r.status}` : ""}
                    </Link>
                    {!r.is_valid && <span className="text-destructive"> (inactive)</span>}
                  </td>
                  <td className="px-4 py-2.5">{r.used_devices} / {r.max_devices ?? "—"}</td>
                  <td className="px-4 py-2.5">{r.used_seats} / {r.max_seats ?? "—"}</td>
                  <td className="px-4 py-2.5 text-right">
                    {r.company_id !== ownCompanyId && (
                      <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => { setAdmin(EMPTY_ADMIN); setAdminFor({ id: r.company_id, name: r.company_name }); }}>
                        <UserPlus className="h-3.5 w-3.5" /> Add administrator
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Each company has its own users, devices, data and subscription. You manage subscriptions here, but only a company's own users see its data.
      </p>

      <Dialog open={!!adminFor} onOpenChange={(o) => !o && !addAdmin.isPending && setAdminFor(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add administrator</DialogTitle>
            <DialogDescription>For {adminFor?.name}. They can sign in right away and add their own users and devices.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="co-admin-email" className="text-xs">Email</Label>
              <Input id="co-admin-email" type="email" autoComplete="off" maxLength={254} value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="co-admin-name" className="text-xs">Name (optional)</Label>
              <Input id="co-admin-name" autoComplete="off" maxLength={64} value={admin.username} onChange={(e) => setAdmin({ ...admin, username: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="co-admin-password" className="text-xs">Password (at least 8 characters)</Label>
              <Input id="co-admin-password" type="password" autoComplete="new-password" maxLength={72} value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={addAdmin.isPending} onClick={() => setAdminFor(null)}>Not now</Button>
            <Button disabled={!adminOk || addAdmin.isPending || !adminFor} onClick={() => adminFor && addAdmin.mutate({ companyId: adminFor.id, f: admin })}>
              {addAdmin.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create administrator"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
