import { useState, useEffect } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { useBranding, BrandingSettings } from "@/hooks/useBranding";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Shield, Palette, Type, Image, Save, RotateCcw, Upload, Eye } from "lucide-react";

function hslToHex(hslStr: string): string {
  const parts = hslStr.trim().split(/\s+/);
  if (parts.length < 3) return "#3b82f6";
  const h = parseFloat(parts[0]);
  const s = parseFloat(parts[1]) / 100;
  const l = parseFloat(parts[2]) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function hexToHsl(hex: string): string {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return "217 91% 60%";
  const r = parseInt(result[1], 16) / 255;
  const g = parseInt(result[2], 16) / 255;
  const b = parseInt(result[3], 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

interface ColorFieldProps {
  label: string;
  value: string;
  onChange: (val: string) => void;
}

function ColorField({ label, value, onChange }: ColorFieldProps) {
  const hex = hslToHex(value);
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex items-center gap-2">
        <div className="relative">
          <input
            type="color"
            value={hex}
            onChange={(e) => onChange(hexToHsl(e.target.value))}
            className="w-10 h-10 rounded-lg border border-border cursor-pointer bg-transparent p-0.5"
          />
        </div>
        <div className="flex-1">
          <Input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="font-mono text-xs"
            placeholder="H S% L%"
          />
        </div>
      </div>
    </div>
  );
}

export default function AdminBranding() {
  const { roles, profile } = useAuth();
  const isAdmin = roles.includes("admin");
  const { branding, isLoading, data: loadedBranding, error: brandingError } = useBranding();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<BrandingSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Seed the form only from the loaded row; `branding` falls back to defaults (id "")
  // while loading, and saving that would update zero rows.
  useEffect(() => {
    if (loadedBranding) setForm((f) => f ?? { ...loadedBranding });
  }, [loadedBranding]);

  if (!isAdmin) {
    return (
      <AppLayout title="Branding" subtitle="Customize app appearance">
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card">
          <Shield className="h-12 w-12 text-muted-foreground/30 mx-auto mb-4" />
          <h2 className="text-lg font-semibold">Access Denied</h2>
          <p className="mt-2 text-sm text-muted-foreground">Admin privileges required.</p>
        </div>
      </AppLayout>
    );
  }

  if (brandingError) {
    return (
      <AppLayout title="Branding" subtitle="Customize app appearance">
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card">
          <p className="text-sm text-destructive">Failed to load branding: {brandingError.message}</p>
        </div>
      </AppLayout>
    );
  }

  if (isLoading || !form) {
    return (
      <AppLayout title="Branding" subtitle="Customize app appearance">
        <div className="flex items-center justify-center py-20">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      </AppLayout>
    );
  }

  const update = (key: keyof BrandingSettings, value: string) => {
    setForm((f) => f ? { ...f, [key]: value } : f);
  };

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    const { id, ...rest } = form;
    const { data: saved, error } = await supabase
      .from("branding")
      .update({ ...rest, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("id");
    setSaving(false);
    if (error) {
      toast.error(`Failed to save branding settings: ${error.message}`);
    } else if (!saved || saved.length === 0) {
      toast.error("Branding was not saved (no permission or row missing)");
    } else {
      toast.success("Branding updated! Changes are live.");
      queryClient.invalidateQueries({ queryKey: ["branding"] });
    }
  };

  const handleReset = () => {
    if (loadedBranding) setForm({ ...loadedBranding });
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error("Logo must be under 2MB");
      return;
    }

    if (!file.type.startsWith("image/")) {
      toast.error("Logo must be an image file");
      return;
    }
    setUploading(true);
    const ext = (file.name.split(".").pop() ?? "").toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
    if (!profile?.company_id) {
      toast.error("Your account has no company");
      setUploading(false);
      return;
    }
    const path = `${profile.company_id}/branding-${Date.now()}.${ext}`;
    // Logos live in the public company-logos bucket; the screenshots bucket is private.
    const { error } = await supabase.storage
      .from("company-logos")
      .upload(path, file, { upsert: true, contentType: file.type });
    if (error) {
      toast.error(`Failed to upload logo: ${error.message}`);
      setUploading(false);
      return;
    }
    const { data: urlData } = supabase.storage.from("company-logos").getPublicUrl(path);
    update("logo_url", urlData.publicUrl);
    setUploading(false);
    toast.success("Logo uploaded!");
  };

  return (
    <AppLayout title="Branding" subtitle="How the console looks for your company">
      <div className="max-w-4xl space-y-6">
        {/* Identity */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Type className="h-4 w-4 text-primary" /> Identity
            </CardTitle>
            <CardDescription>Company name and logo shown across the app</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Company / App Name</Label>
              <Input
                value={form.company_name}
                onChange={(e) => update("company_name", e.target.value)}
                placeholder="e.g. Acme Corp Monitoring"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Logo</Label>
              <div className="flex items-center gap-4">
                {form.logo_url ? (
                  <img src={form.logo_url} alt="Logo" className="h-12 w-12 rounded-lg object-contain bg-muted border border-border p-1" />
                ) : (
                  <div className="h-12 w-12 rounded-lg bg-primary/10 flex items-center justify-center border border-border">
                    <Image className="h-5 w-5 text-muted-foreground" />
                  </div>
                )}
                <div>
                  <label className="cursor-pointer">
                    <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
                    <Button variant="outline" size="sm" asChild disabled={uploading}>
                      <span>
                        <Upload className="h-3.5 w-3.5 mr-1.5" />
                        {uploading ? "Uploading..." : "Upload Logo"}
                      </span>
                    </Button>
                  </label>
                  {form.logo_url && (
                    <Button variant="ghost" size="sm" className="ml-2 text-destructive" onClick={() => update("logo_url", "")}>
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Core Colors */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Palette className="h-4 w-4 text-primary" /> Core Colors
            </CardTitle>
            <CardDescription>Primary brand and status colors (HSL format)</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <ColorField label="Primary" value={form.primary_color} onChange={(v) => update("primary_color", v)} />
              <ColorField label="Secondary" value={form.secondary_color} onChange={(v) => update("secondary_color", v)} />
              <ColorField label="Accent" value={form.accent_color} onChange={(v) => update("accent_color", v)} />
              <ColorField label="Destructive / Error" value={form.destructive_color} onChange={(v) => update("destructive_color", v)} />
              <ColorField label="Success" value={form.success_color} onChange={(v) => update("success_color", v)} />
              <ColorField label="Warning" value={form.warning_color} onChange={(v) => update("warning_color", v)} />
            </div>
          </CardContent>
        </Card>

        {/* Surface Colors */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Palette className="h-4 w-4 text-primary" /> Surface & Background Colors
            </CardTitle>
            <CardDescription>Background, card, sidebar, and text colors for light and dark modes</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Light Mode</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <ColorField label="Background" value={form.background_light} onChange={(v) => update("background_light", v)} />
                <ColorField label="Card" value={form.card_light} onChange={(v) => update("card_light", v)} />
                <ColorField label="Foreground / Text" value={form.foreground_light} onChange={(v) => update("foreground_light", v)} />
                <ColorField label="Sidebar Background" value={form.sidebar_background_light} onChange={(v) => update("sidebar_background_light", v)} />
              </div>

              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mt-6">Dark Mode</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <ColorField label="Background" value={form.background_dark} onChange={(v) => update("background_dark", v)} />
                <ColorField label="Card" value={form.card_dark} onChange={(v) => update("card_dark", v)} />
                <ColorField label="Foreground / Text" value={form.foreground_dark} onChange={(v) => update("foreground_dark", v)} />
                <ColorField label="Sidebar Background" value={form.sidebar_background_dark} onChange={(v) => update("sidebar_background_dark", v)} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Live Preview */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Eye className="h-4 w-4 text-primary" /> Live Preview
            </CardTitle>
            <CardDescription>See how your branding looks before saving</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Color swatches */}
            <div className="flex flex-wrap gap-3">
              {[
                { label: "Primary", color: form.primary_color },
                { label: "Secondary", color: form.secondary_color },
                { label: "Accent", color: form.accent_color },
                { label: "Success", color: form.success_color },
                { label: "Warning", color: form.warning_color },
                { label: "Destructive", color: form.destructive_color },
              ].map((c) => (
                <div key={c.label} className="text-center">
                  <div className="h-10 w-10 rounded-lg border border-border shadow-sm" style={{ backgroundColor: `hsl(${c.color})` }} />
                  <span className="text-[10px] text-muted-foreground mt-1 block">{c.label}</span>
                </div>
              ))}
            </div>

            {/* Mini app mockup */}
            <div className="rounded-xl border border-border overflow-hidden shadow-card">
              {/* Simulated sidebar + content */}
              <div className="flex h-[320px]">
                {/* Sidebar preview */}
                <div className="w-[180px] shrink-0 flex flex-col" style={{ backgroundColor: `hsl(${form.sidebar_background_dark})` }}>
                  {/* Logo area */}
                  <div className="p-3 flex items-center gap-2 border-b" style={{ borderColor: "rgba(255,255,255,0.08)" }}>
                    {form.logo_url ? (
                      <img src={form.logo_url} alt="" className="h-7 w-7 rounded-md object-contain" />
                    ) : (
                      <div className="h-7 w-7 rounded-md flex items-center justify-center" style={{ backgroundColor: `hsl(${form.primary_color})` }}>
                        <Shield className="h-3.5 w-3.5 text-white" />
                      </div>
                    )}
                    <div>
                      <p className="text-[11px] font-semibold text-white truncate" style={{ maxWidth: 100 }}>{form.company_name || "App"}</p>
                      <p className="text-[8px] uppercase tracking-widest" style={{ color: "rgba(255,255,255,0.4)" }}>System</p>
                    </div>
                  </div>
                  {/* Nav items */}
                  <div className="flex-1 p-2 space-y-0.5">
                    {["Dashboard", "Devices", "Activity", "Alerts", "Reports"].map((item, i) => (
                      <div
                        key={item}
                        className="px-2.5 py-1.5 rounded-md text-[11px] flex items-center gap-2 transition-colors"
                        style={{
                          backgroundColor: i === 0 ? "rgba(255,255,255,0.08)" : "transparent",
                          color: i === 0 ? "white" : "rgba(255,255,255,0.5)",
                        }}
                      >
                        <div className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: i === 0 ? `hsl(${form.primary_color})` : "rgba(255,255,255,0.2)" }} />
                        {item}
                      </div>
                    ))}
                  </div>
                  {/* Footer */}
                  <div className="p-2">
                    <div className="rounded-md p-2" style={{ backgroundColor: "rgba(255,255,255,0.05)" }}>
                      <div className="flex items-center gap-1.5">
                        <div className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: `hsl(${form.success_color})`, boxShadow: `0 0 6px hsl(${form.success_color} / 0.5)` }} />
                        <span className="text-[10px] text-white/60">3 devices online</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Main content preview */}
                <div className="flex-1 p-4 space-y-3" style={{ backgroundColor: `hsl(${form.background_light})` }}>
                  {/* Header */}
                  <div>
                    <h3 className="text-sm font-bold" style={{ color: `hsl(${form.foreground_light})` }}>Dashboard</h3>
                    <p className="text-[10px]" style={{ color: "hsl(215 16% 47%)" }}>Overview of your monitoring system</p>
                  </div>

                  {/* Stat cards row */}
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { label: "Online", value: "5", color: form.success_color },
                      { label: "Alerts", value: "12", color: form.warning_color },
                      { label: "Events", value: "384", color: form.primary_color },
                    ].map((s) => (
                      <div key={s.label} className="rounded-lg p-2.5 border" style={{ backgroundColor: `hsl(${form.card_light})`, borderColor: "hsl(214 32% 91%)" }}>
                        <div className="flex items-center gap-1.5 mb-1">
                          <div className="h-2 w-2 rounded" style={{ backgroundColor: `hsl(${s.color} / 0.2)` }} />
                          <span className="text-[9px]" style={{ color: "hsl(215 16% 47%)" }}>{s.label}</span>
                        </div>
                        <p className="text-base font-bold" style={{ color: `hsl(${form.foreground_light})` }}>{s.value}</p>
                      </div>
                    ))}
                  </div>

                  {/* Mock chart area */}
                  <div className="rounded-lg p-3 border" style={{ backgroundColor: `hsl(${form.card_light})`, borderColor: "hsl(214 32% 91%)" }}>
                    <p className="text-[10px] font-semibold mb-2" style={{ color: `hsl(${form.foreground_light})` }}>Activity Trend</p>
                    <div className="flex items-end gap-1 h-16">
                      {[40, 65, 35, 80, 55, 70, 90, 50, 75, 60, 85, 45].map((h, i) => (
                        <div
                          key={i}
                          className="flex-1 rounded-sm transition-all"
                          style={{
                            height: `${h}%`,
                            backgroundColor: i === 6 ? `hsl(${form.primary_color})` : `hsl(${form.primary_color} / 0.25)`,
                          }}
                        />
                      ))}
                    </div>
                  </div>

                  {/* Buttons preview */}
                  <div className="flex gap-2">
                    <div className="px-3 py-1.5 rounded-md text-[10px] font-medium text-white" style={{ backgroundColor: `hsl(${form.primary_color})` }}>
                      Primary Button
                    </div>
                    <div className="px-3 py-1.5 rounded-md text-[10px] font-medium border" style={{ borderColor: "hsl(214 32% 91%)", color: `hsl(${form.foreground_light})` }}>
                      Secondary
                    </div>
                    <div className="px-3 py-1.5 rounded-md text-[10px] font-medium text-white" style={{ backgroundColor: `hsl(${form.destructive_color})` }}>
                      Destructive
                    </div>
                  </div>

                  {/* Badge previews */}
                  <div className="flex gap-2">
                    {[
                      { label: "Online", color: form.success_color },
                      { label: "Warning", color: form.warning_color },
                      { label: "Critical", color: form.destructive_color },
                    ].map((b) => (
                      <span key={b.label} className="px-2 py-0.5 rounded-full text-[9px] font-medium text-white" style={{ backgroundColor: `hsl(${b.color})` }}>
                        {b.label}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Dark mode preview */}
            <div className="rounded-xl border border-border overflow-hidden shadow-card">
              <div className="px-3 py-1.5 text-[10px] font-semibold text-muted-foreground uppercase tracking-widest border-b border-border bg-accent/30">
                Dark Mode Preview
              </div>
              <div className="flex h-[200px]">
                {/* Dark sidebar */}
                <div className="w-[160px] shrink-0 p-3 space-y-1" style={{ backgroundColor: `hsl(${form.sidebar_background_dark})` }}>
                  {["Dashboard", "Devices", "Alerts"].map((item, i) => (
                    <div key={item} className="px-2 py-1.5 rounded-md text-[10px]" style={{
                      backgroundColor: i === 0 ? "rgba(255,255,255,0.08)" : "transparent",
                      color: i === 0 ? "white" : "rgba(255,255,255,0.4)",
                    }}>{item}</div>
                  ))}
                </div>
                {/* Dark content */}
                <div className="flex-1 p-4 space-y-3" style={{ backgroundColor: `hsl(${form.background_dark})` }}>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { label: "Devices", value: "8", color: form.primary_color },
                      { label: "Alerts", value: "3", color: form.warning_color },
                      { label: "Users", value: "12", color: form.success_color },
                    ].map((s) => (
                      <div key={s.label} className="rounded-lg p-2 border" style={{ backgroundColor: `hsl(${form.card_dark})`, borderColor: "hsl(217 33% 17%)" }}>
                        <span className="text-[9px] block" style={{ color: `hsl(${form.foreground_dark} / 0.5)` }}>{s.label}</span>
                        <p className="text-sm font-bold" style={{ color: `hsl(${form.foreground_dark})` }}>{s.value}</p>
                      </div>
                    ))}
                  </div>
                  <div className="rounded-lg p-2 border" style={{ backgroundColor: `hsl(${form.card_dark})`, borderColor: "hsl(217 33% 17%)" }}>
                    <div className="flex items-end gap-1 h-12">
                      {[50, 70, 40, 85, 60, 75, 55, 90].map((h, i) => (
                        <div key={i} className="flex-1 rounded-sm" style={{ height: `${h}%`, backgroundColor: i === 7 ? `hsl(${form.primary_color})` : `hsl(${form.primary_color} / 0.3)` }} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex gap-3 justify-end pb-8">
          <Button variant="outline" onClick={handleReset}>
            <RotateCcw className="h-4 w-4 mr-1.5" /> Reset
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            <Save className="h-4 w-4 mr-1.5" /> {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>
    </AppLayout>
  );
}
