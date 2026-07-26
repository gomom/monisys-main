import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { useState } from "react";
import { Plus, Building2, X, Loader2, ChevronDown, ChevronUp, Layers, Trash2, Copy, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CompanyLogoUpload } from "@/components/admin/CompanyLogoUpload";
import { CompanyPdfExport } from "@/components/admin/CompanyPdfExport";

export default function AdminCompanies() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: "" });
  const [saving, setSaving] = useState(false);
  const [expandedCompany, setExpandedCompany] = useState<string | null>(null);
  const [newDeptName, setNewDeptName] = useState("");
  const [addingDept, setAddingDept] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyCompanyId = (id: string) => {
    navigator.clipboard.writeText(id);
    setCopiedId(id);
    toast.success("Company ID copied");
    setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500);
  };

  const { data: companies, isLoading } = useQuery({
    queryKey: ["admin-companies"],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const { data: departments } = useQuery({
    queryKey: ["admin-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const save = async () => {
    if (!form.name.trim()) return;
    setSaving(true);
    const { data, error } = await supabase.from("companies").insert({ name: form.name.trim() }).select().single();
    setSaving(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Company created", {
        description: `Company ID: ${data.id}`,
      });
      setShowForm(false);
      setForm({ name: "" });
      setExpandedCompany(data.id);
      queryClient.invalidateQueries({ queryKey: ["admin-companies"] });
      queryClient.invalidateQueries({ queryKey: ["admin-stats"] });
    }
  };

  const addDepartment = async (companyId: string) => {
    if (!newDeptName.trim()) return;
    setAddingDept(true);
    const { error } = await supabase.from("departments").insert({ company_id: companyId, name: newDeptName.trim() });
    setAddingDept(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Department created");
      setNewDeptName("");
      queryClient.invalidateQueries({ queryKey: ["admin-departments"] });
    }
  };

  const deleteDepartment = async (deptId: string) => {
    const { error } = await supabase.from("departments").delete().eq("id", deptId);
    if (error) toast.error(error.message);
    else {
      toast.success("Department deleted");
      queryClient.invalidateQueries({ queryKey: ["admin-departments"] });
    }
  };

  const getCompanyDepts = (companyId: string) =>
    (departments ?? []).filter((d) => d.company_id === companyId);

  return (
    <AppLayout title="Admin — Companies" subtitle="Create and manage companies & departments">
      <div className="max-w-3xl space-y-4">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Admin Panel</Link>

        <div className="flex justify-between items-center">
          <p className="text-xs text-muted-foreground">{companies?.length ?? 0} companies registered</p>
          <Button size="sm" className="h-8 text-xs gap-1.5" onClick={() => setShowForm(true)}>
            <Plus className="h-3.5 w-3.5" /> New Company
          </Button>
        </div>

        {showForm && (
          <div className="bg-card border border-primary/30 rounded-xl p-5 shadow-card animate-fade-up">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-foreground">New Company</h3>
              <button onClick={() => setShowForm(false)}><X className="h-4 w-4 text-muted-foreground hover:text-foreground" /></button>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-foreground">Company Name *</Label>
              <Input placeholder="Acme Corp" value={form.name} onChange={e => setForm({ name: e.target.value })} className="h-9 text-sm bg-muted border-0" />
            </div>
            <div className="flex gap-2 mt-4">
              <Button size="sm" className="h-8 text-xs" onClick={save} disabled={saving || !form.name.trim()}>
                {saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> Saving...</> : "Create Company"}
              </Button>
              <Button size="sm" variant="outline" className="h-8 text-xs border-border" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </div>
        )}

        <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
          {isLoading ? (
            <p className="text-center py-8 text-sm text-muted-foreground">Loading...</p>
          ) : (companies ?? []).length === 0 ? (
            <div className="flex flex-col items-center py-16 text-muted-foreground">
              <Building2 className="h-10 w-10 opacity-20 mb-3" />
              <p className="text-sm">No companies yet</p>
              <Button size="sm" className="mt-4 h-8 text-xs" onClick={() => setShowForm(true)}><Plus className="h-3.5 w-3.5 mr-1" /> Create first company</Button>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {(companies ?? []).map(c => {
                const isExpanded = expandedCompany === c.id;
                const depts = getCompanyDepts(c.id);
                return (
                  <div key={c.id}>
                    <button
                      onClick={() => setExpandedCompany(isExpanded ? null : c.id)}
                      className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/20 transition-colors text-left"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-xs font-bold text-primary overflow-hidden">
                          {c.logo_url ? (
                            <img src={c.logo_url} alt="" className="h-full w-full object-contain" />
                          ) : (
                            c.name.slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div>
                          <span className="text-sm font-medium text-foreground">{c.name}</span>
                          <span className="text-xs text-muted-foreground ml-2">
                            {depts.length} dept{depts.length !== 1 ? "s" : ""}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-muted-foreground">{new Date(c.created_at).toLocaleDateString()}</span>
                        {isExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="px-4 pb-4 pt-1 bg-muted/10 space-y-4">
                        {/* Company ID */}
                        <div className="space-y-1.5">
                          <span className="text-xs font-semibold text-foreground">Company ID</span>
                          <div className="flex items-center gap-2">
                            <code className="flex-1 text-xs font-mono bg-card border border-border rounded-lg px-3 py-2 text-foreground overflow-x-auto">
                              {c.id}
                            </code>
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-8 w-8 shrink-0"
                              onClick={() => copyCompanyId(c.id)}
                              title="Copy Company ID"
                            >
                              {copiedId === c.id ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                            </Button>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Use this as the <code className="bg-accent px-1 py-0.5 rounded">company_id</code> value in an agent's config.json.
                          </p>
                        </div>

                        {/* Logo section */}
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-foreground">Company Logo</span>
                          </div>
                          <CompanyLogoUpload companyId={c.id} currentLogoUrl={c.logo_url ?? null} />
                        </div>

                        {/* PDF Export */}
                        <div className="flex items-center gap-2">
                          <CompanyPdfExport company={c} />
                        </div>

                        {/* Departments */}
                        <div className="space-y-3">
                          <div className="flex items-center gap-2">
                            <Layers className="h-3.5 w-3.5 text-primary" />
                            <span className="text-xs font-semibold text-foreground">Departments</span>
                          </div>

                          {depts.length === 0 ? (
                            <p className="text-xs text-muted-foreground pl-5">No departments yet</p>
                          ) : (
                            <div className="space-y-1 pl-5">
                              {depts.map((d) => (
                                <div key={d.id} className="flex items-center justify-between bg-card border border-border rounded-lg px-3 py-2">
                                  <span className="text-sm text-foreground">{d.name}</span>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                    onClick={() => deleteDepartment(d.id)}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex gap-2 pl-5">
                            <Input
                              placeholder="New department name"
                              value={newDeptName}
                              onChange={(e) => setNewDeptName(e.target.value)}
                              className="h-8 text-sm flex-1"
                              onKeyDown={(e) => e.key === "Enter" && addDepartment(c.id)}
                            />
                            <Button
                              size="sm"
                              className="h-8 text-xs gap-1"
                              onClick={() => addDepartment(c.id)}
                              disabled={addingDept || !newDeptName.trim()}
                            >
                              <Plus className="h-3 w-3" /> Add
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </AppLayout>
  );
}
