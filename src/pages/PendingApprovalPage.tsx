import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { Shield, Clock, XCircle, LogOut, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState } from "react";

interface PendingApprovalPageProps {
  status: "pending" | "denied";
}

const PendingApprovalPage = ({ status }: PendingApprovalPageProps) => {
  const { signOut, user } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = () => {
    setRefreshing(true);
    window.location.reload();
  };

  const isDenied = status === "denied";

  return (
    <div className="min-h-screen bg-background flex">
      {/* Left Panel */}
      <div className="hidden lg:flex lg:w-1/2 flex-col justify-between p-12 bg-card border-r border-border relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-transparent" />
        <div className="absolute bottom-0 right-0 w-96 h-96 bg-primary/5 rounded-full blur-3xl" />

        <div className="flex items-center gap-3 relative z-10">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary">
            <Shield className="h-5 w-5 text-primary-foreground" />
          </div>
          <div>
            <p className="text-base font-bold text-foreground tracking-wider">MONITORING</p>
            <p className="text-[10px] text-muted-foreground uppercase tracking-widest">System</p>
          </div>
        </div>

        <div className="relative z-10 space-y-6">
          <div>
            <h2 className="text-3xl font-bold text-foreground leading-tight">
              {isDenied ? (
                <>Access has been<br /><span className="text-destructive">denied</span></>
              ) : (
                <>Your account is<br /><span className="text-primary">under review</span></>
              )}
            </h2>
            <p className="mt-3 text-muted-foreground text-sm leading-relaxed max-w-md">
              {isDenied
                ? "Your account access request has been denied by an administrator. Please contact your organization's admin for more information."
                : "All new accounts require administrator approval before accessing the monitoring dashboard. This ensures security and proper access control."}
            </p>
          </div>

          {!isDenied && (
            <div className="bg-muted/50 border border-border rounded-xl p-4 space-y-2">
              <p className="text-xs font-semibold text-foreground">What happens next?</p>
              <ul className="text-[11px] text-muted-foreground space-y-1.5">
                <li>• An administrator will review your request</li>
                <li>• You'll be able to access the dashboard once approved</li>
                <li>• This usually takes a few hours</li>
              </ul>
            </div>
          )}
        </div>

        <p className="text-[11px] text-muted-foreground relative z-10">© 2026 Monitoring System. All rights reserved.</p>
      </div>

      {/* Right Panel */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          {/* Mobile logo */}
          <div className="flex items-center gap-2 lg:hidden">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary">
              <Shield className="h-4 w-4 text-primary-foreground" />
            </div>
            <span className="font-bold text-foreground tracking-wider">MONITORING</span>
          </div>

          <div className="flex justify-center">
            <div className={`flex h-20 w-20 items-center justify-center rounded-full ${isDenied ? "bg-destructive/10" : "bg-primary/10"}`}>
              {isDenied ? (
                <XCircle className="h-10 w-10 text-destructive" />
              ) : (
                <Clock className="h-10 w-10 text-primary animate-pulse" />
              )}
            </div>
          </div>

          <div className="text-center">
            <h1 className="text-2xl font-bold text-foreground">
              {isDenied ? "Access Denied" : "Pending Approval"}
            </h1>
            <p className="text-sm text-muted-foreground mt-2">
              {isDenied
                ? "Your account has been denied access to this platform."
                : "Your account is awaiting administrator approval."}
            </p>
          </div>

          <div className="bg-card border border-border rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">Account</span>
              <span className="text-xs font-medium text-foreground">{user?.email}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">Status</span>
              <span className={`text-xs font-semibold ${isDenied ? "text-destructive" : "text-warning"}`}>
                {isDenied ? "Denied" : "Pending Review"}
              </span>
            </div>
          </div>

          {isDenied ? (
            <div className="bg-destructive/5 border border-destructive/20 rounded-xl p-4 text-center">
              <p className="text-xs text-muted-foreground">
                Contact your administrator to request access or resolve this issue.
              </p>
            </div>
          ) : (
            <Button variant="outline" className="w-full h-10" onClick={handleRefresh} disabled={refreshing}>
              <RefreshCw className={`h-4 w-4 mr-2 ${refreshing ? "animate-spin" : ""}`} />
              Check Status
            </Button>
          )}

          <Button variant="ghost" className="w-full h-10 text-muted-foreground hover:text-foreground" onClick={signOut}>
            <LogOut className="h-4 w-4 mr-2" /> Sign out
          </Button>
        </div>
      </div>
    </div>
  );
};

export default PendingApprovalPage;
