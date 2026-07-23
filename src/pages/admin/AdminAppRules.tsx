import { AppLayout } from "@/components/layout/AppLayout";
import { useState } from "react";
import { Plus, X, Loader2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";

type AppRule = { id: string; app_name: string; category: string };

const CATEGORIES = ["danger", "productive", "neutral", "unproductive"] as const;

const catColors: Record<string, string> = {
  danger: "bg-destructive/20 text-destructive border-destructive/40",
  productive: "bg-success/10 text-success border-success/20",
  neutral: "bg-muted text-muted-foreground border-border",
  unproductive: "bg-destructive/10 text-destructive border-destructive/20",
};

const catDescriptions: Record<string, string> = {
  danger: "Activity from these apps/websites will automatically generate alerts",
  productive: "Apps classified as productive for scoring",
  neutral: "Default category for newly detected apps",
  unproductive: "Apps classified as unproductive for scoring",
};

function useAppRules() {
  return useQuery({
    queryKey: ["app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_rules")
        .select("*")
        .order("app_name");
      if (error) throw error;
      return (data ?? []) as AppRule[];
    },
  });
}

export default function AdminAppRules() {
  const { data: rules, isLoading } = useAppRules();
  const { profile } = useAuth();
  const qc = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState<string>("productive");

  const add = async () => {
    if (!newName.trim() || !profile?.company_id) return;
    const { error } = await supabase.from("app_rules").upsert(
      { company_id: profile.company_id, app_name: newName.trim().toLowerCase(), category: newCategory },
      { onConflict: "company_id,app_name" }
    );
    if (error) { toast.error("Failed to add rule"); return; }
    toast.success("Rule added");
    setNewName("");
    setShowAdd(false);
    qc.invalidateQueries({ queryKey: ["app-rules"] });
  };

  const remove = async (id: string) => {
    const { error } = await supabase.from("app_rules").delete().eq("id", id);
    if (error) { toast.error("Failed to remove"); return; }
    toast.success("Rule removed");
    qc.invalidateQueries({ queryKey: ["app-rules"] });
  };

  const updateCategory = async (id: string, category: string) => {
    const { error } = await supabase.from("app_rules").update({ category }).eq("id", id);
    if (error) { toast.error("Failed to update"); return; }
    qc.invalidateQueries({ queryKey: ["app-rules"] });
  };

  const allRules = Array.isArray(rules) ? rules : [];

  return (
    <AppLayout title="Admin — App & Website Rules" subtitle="Classify applications and websites by productivity category">
      <div className="max-w-3xl space-y-4">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Admin Panel</Link>

        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground">
            {allRules.length} rules configured
            <span className="ml-2 text-primary/70">• New detected apps are auto-added as neutral</span>
          </p>
          <Button size="sm" variant="outline" className="h-8 text-xs border-border gap-1.5" onClick={() => setShowAdd(true)}>
            <Plus className="h-3.5 w-3.5" /> Add Rule
          </Button>
        </div>

        {showAdd && (
          <div className="bg-card border border-primary/30 rounded-xl p-4 shadow-card animate-fade-up">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-foreground">Add App Rule</h3>
              <button onClick={() => setShowAdd(false)}><X className="h-4 w-4 text-muted-foreground" /></button>
            </div>
            <div className="flex gap-3">
              <Input placeholder="App or website (e.g. notion, reddit.com)" value={newName} onChange={e => setNewName(e.target.value)} className="h-9 text-sm bg-muted border-0 flex-1" />
              <select value={newCategory} onChange={e => setNewCategory(e.target.value)} className="h-9 px-3 text-sm rounded-lg bg-muted border-0 text-foreground">
                <option value="danger">🚨 Danger</option>
                <option value="productive">Productive</option>
                <option value="neutral">Neutral</option>
                <option value="unproductive">Unproductive</option>
              </select>
              <Button size="sm" className="h-9 text-xs" onClick={add} disabled={!newName.trim()}>Add</Button>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          CATEGORIES.map(cat => {
            const catRules = allRules.filter(r => r.category === cat);
            const isDanger = cat === "danger";
            return (
              <div key={cat} className={`bg-card border rounded-xl overflow-hidden shadow-card ${isDanger ? "border-destructive/40" : "border-border"}`}>
                <div className={`px-4 py-3 border-b flex items-center gap-3 ${isDanger ? "border-destructive/30 bg-destructive/5" : "border-border"}`}>
                  {isDanger && <ShieldAlert className="h-4 w-4 text-destructive" />}
                  <span className={`text-[11px] px-2.5 py-1 rounded-full font-semibold capitalize border ${catColors[cat]}`}>{cat}</span>
                  <span className="text-xs text-muted-foreground">{catRules.length} apps</span>
                  <span className="text-[10px] text-muted-foreground/70 ml-auto hidden sm:block">{catDescriptions[cat]}</span>
                </div>
                <div className="p-3 flex flex-wrap gap-2">
                  {catRules.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2">No apps in this category</p>
                  ) : (
                    catRules.map(rule => (
                      <div key={rule.id} className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 group ${isDanger ? "bg-destructive/10" : "bg-muted"}`}>
                        <span className="text-xs font-medium text-foreground">{rule.app_name}</span>
                        <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          {CATEGORIES.filter(c => c !== cat).map(c => (
                            <button key={c} onClick={() => updateCategory(rule.id, c)} title={`Move to ${c}`}
                              className={`text-[9px] px-1 py-0.5 rounded font-medium ${catColors[c]}`}>
                              {c === "danger" ? "🚨" : c.slice(0, 1).toUpperCase()}
                            </button>
                          ))}
                          <button onClick={() => remove(rule.id)} className="text-destructive hover:text-destructive ml-1">
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </AppLayout>
  );
}
