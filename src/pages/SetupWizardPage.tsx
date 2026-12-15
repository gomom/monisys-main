import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Building2, ArrowRight, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";

export default function SetupWizardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [companyName, setCompanyName] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !companyName.trim()) return;

    setLoading(true);
    const { error } = await supabase.rpc("setup_company", {
      _user_id: user.id,
      _company_name: companyName.trim(),
    });

    if (error) {
      toast.error(error.message);
      setLoading(false);
      return;
    }

    setDone(true);
    toast.success("Company created! You're now an admin.");
    setTimeout(() => {
      window.location.href = "/";
    }, 1500);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            {done ? (
              <CheckCircle2 className="h-7 w-7 text-primary" />
            ) : (
              <Building2 className="h-7 w-7 text-primary" />
            )}
          </div>
          <CardTitle className="text-2xl">
            {done ? "You're all set!" : "Welcome! Let's get started"}
          </CardTitle>
          <CardDescription>
            {done
              ? "Redirecting you to the dashboard…"
              : "Create your organization to start monitoring devices and activity."}
          </CardDescription>
        </CardHeader>
        {!done && (
          <CardContent>
            <form onSubmit={handleSetup} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="company">Organization Name</Label>
                <Input
                  id="company"
                  placeholder="e.g. Acme Studios"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <Button type="submit" className="w-full" disabled={loading || !companyName.trim()}>
                {loading ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="mr-2 h-4 w-4" />
                )}
                Create &amp; Continue
              </Button>
            </form>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
