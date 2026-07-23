import { ShieldOff, LogOut, RefreshCw, CreditCard, KeyRound, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { Badge } from "@/components/ui/badge";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { STATUS_COLORS, PLAN_LABELS, type LicensePlan, type LicenseStatus } from "@/lib/license-config";
import { Shield } from "lucide-react";
import { SUPABASE_URL } from "@/lib/runtime-config";

interface LicenseExpiredPageProps {
  license?: {
    plan: string;
    status: string;
    expires_at: string | null;
    trial_ends_at: string | null;
  } | null;
}

export default function LicenseExpiredPage({ license }: LicenseExpiredPageProps) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [serialKey, setSerialKey] = useState("");
  const [activating, setActivating] = useState(false);
  const [activated, setActivated] = useState(false);

  const handleActivate = async () => {
    if (!serialKey.trim()) {
      toast.error("Please enter your serial key");
      return;
    }
    setActivating(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(
        `${SUPABASE_URL}/functions/v1/activate-license`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session?.access_token}`,
          },
          body: JSON.stringify({ serial_key: serialKey }),
        }
      );
      const json = await res.json();
      if (!res.ok || json.error) {
        toast.error(json.error || "Activation failed");
      } else {
        setActivated(true);
        toast.success(json.message || "License activated!");
        setTimeout(() => window.location.reload(), 1500);
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setActivating(false);
    }
  };

  const statusLabel =
    license?.status === "suspended"
      ? "Account Suspended"
      : license?.status === "trial"
      ? "Trial Expired"
      : "License Expired";

  const statusMessage =
    license?.status === "suspended"
      ? "Your company account has been suspended. Please contact your administrator or support to reactivate."
      : "Your company's license has expired. Please contact your system administrator to renew.";

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6">
      <div className="max-w-md w-full text-center space-y-6">
        {/* Logo */}
        <div className="flex justify-center">
          <div className="h-16 w-16 rounded-2xl bg-card border border-border flex items-center justify-center">
            <Shield className="h-8 w-8 text-primary" />
          </div>
        </div>

        {/* Icon */}
        <div className="flex justify-center">
          <div className="h-20 w-20 rounded-full bg-destructive/10 flex items-center justify-center">
            <ShieldOff className="h-10 w-10 text-destructive" />
          </div>
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-foreground">{statusLabel}</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">{statusMessage}</p>
        </div>

        {/* License details */}
        {license && (
          <div className="bg-card border border-border rounded-xl p-4 text-left space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">
              License Details
            </p>
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Plan</span>
              <Badge variant="outline" className="text-xs">
                {PLAN_LABELS[license.plan as LicensePlan] ?? license.plan}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Status</span>
              <span
                className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                  STATUS_COLORS[license.status as LicenseStatus] ?? "bg-muted text-muted-foreground"
                }`}
              >
                {license.status.charAt(0).toUpperCase() + license.status.slice(1)}
              </span>
            </div>
            {license.expires_at && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Expired on</span>
                <span className="text-sm text-foreground">
                  {new Date(license.expires_at).toLocaleDateString()}
                </span>
              </div>
            )}
            {license.trial_ends_at && license.status === "trial" && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Trial ended</span>
                <span className="text-sm text-foreground">
                  {new Date(license.trial_ends_at).toLocaleDateString()}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Serial key activation */}
        {license?.status !== "suspended" && (
          <div className="bg-card border border-border rounded-xl p-4 text-left space-y-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">
                Activate with Serial Key
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Have a license key from your administrator? Paste it below to activate your plan.
            </p>
            {activated ? (
              <div className="flex items-center gap-2 py-2 text-success text-sm font-medium">
                <CheckCircle2 className="h-4 w-4" />
                License activated! Refreshing…
              </div>
            ) : (
              <div className="flex gap-2">
                <Input
                  placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
                  value={serialKey}
                  onChange={(e) => setSerialKey(e.target.value.toUpperCase())}
                  className="font-mono text-sm tracking-widest"
                  maxLength={23}
                  onKeyDown={(e) => e.key === "Enter" && handleActivate()}
                />
                <Button
                  onClick={handleActivate}
                  disabled={activating || !serialKey.trim()}
                  size="sm"
                  className="shrink-0"
                >
                  {activating ? "Activating…" : "Activate"}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button onClick={() => navigate("/pricing")} className="gap-2 w-full">
            <CreditCard className="h-4 w-4" />
            View Plans & Pricing
          </Button>
          <Button onClick={() => window.location.reload()} variant="outline" className="gap-2 w-full">
            <RefreshCw className="h-4 w-4" />
            Check Again
          </Button>
          <Button onClick={signOut} variant="ghost" className="gap-2 w-full text-muted-foreground">
            <LogOut className="h-4 w-4" />
            Sign Out
          </Button>
        </div>

        <p className="text-xs text-muted-foreground">
          Contact{" "}
          <a href="mailto:support@example.com" className="text-primary hover:underline">
            support@example.com
          </a>{" "}
          for licensing assistance.
        </p>
      </div>
    </div>
  );
}
