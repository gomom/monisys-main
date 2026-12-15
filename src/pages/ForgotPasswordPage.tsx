import { useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Shield, Loader2, ArrowLeft, Mail, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

const ForgotPasswordPage = () => {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setLoading(false);
    if (error) {
      toast.error(error.message);
    } else {
      setSent(true);
    }
  };

  return (
    <div className="min-h-screen bg-background flex">
      {/* Left Panel - Branding */}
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
              Forgot your password?<br />
              <span className="text-primary">No worries</span>
            </h2>
            <p className="mt-3 text-muted-foreground text-sm leading-relaxed max-w-md">
              Enter the email address associated with your account and we'll send you a link to reset your password securely.
            </p>
          </div>

          <div className="bg-muted/50 border border-border rounded-xl p-4 space-y-2">
            <p className="text-xs font-semibold text-foreground">🔐 Secure Reset Process</p>
            <ul className="text-[11px] text-muted-foreground space-y-1.5">
              <li>• A unique reset link is sent to your email</li>
              <li>• Links expire after 1 hour for security</li>
              <li>• Your old password remains active until changed</li>
            </ul>
          </div>
        </div>

        <p className="text-[11px] text-muted-foreground relative z-10">© 2026 Monitoring System. All rights reserved.</p>
      </div>

      {/* Right Panel - Form */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          {/* Mobile logo */}
          <div className="flex items-center gap-2 lg:hidden">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary">
              <Shield className="h-4 w-4 text-primary-foreground" />
            </div>
            <span className="font-bold text-foreground tracking-wider">MONITORING</span>
          </div>

          {!sent ? (
            <>
              <div>
                <h1 className="text-2xl font-bold text-foreground">Reset Password</h1>
                <p className="text-sm text-muted-foreground mt-1">Enter your email to receive a reset link</p>
              </div>

              <form onSubmit={handleReset} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="email" className="text-xs font-medium text-foreground">Email address</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="h-10 bg-card border-border text-sm"
                    required
                    autoComplete="email"
                  />
                </div>

                <Button type="submit" className="w-full h-10" disabled={loading}>
                  {loading ? (
                    <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Sending...</>
                  ) : (
                    <><Mail className="h-4 w-4 mr-2" /> Send Reset Link</>
                  )}
                </Button>
              </form>
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <CheckCircle2 className="h-8 w-8 text-primary" />
                </div>
              </div>
              <div className="text-center">
                <h1 className="text-2xl font-bold text-foreground">Check Your Email</h1>
                <p className="text-sm text-muted-foreground mt-2">
                  We've sent a password reset link to
                </p>
                <p className="text-sm font-semibold text-foreground mt-1">{email}</p>
              </div>
              <div className="bg-card border border-border rounded-xl p-4 text-center">
                <p className="text-xs text-muted-foreground">
                  Didn't receive it? Check your spam folder or{" "}
                  <button onClick={() => setSent(false)} className="text-primary hover:underline font-medium">
                    try again
                  </button>
                </p>
              </div>
            </div>
          )}

          <div className="text-center">
            <Link to="/login" className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline font-medium">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
            </Link>
          </div>

          <div className="bg-card border border-border rounded-xl p-3 text-center">
            <p className="text-[11px] text-muted-foreground">
              🔐 Protected by enterprise-grade security & RLS policies
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ForgotPasswordPage;
