import { Link } from "react-router-dom";
import { Lock } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import type { FeatureKey } from "@/lib/license-config";

/** Shown in place of a page whose feature is not in the company's plan. */
export default function FeatureLocked({ feature, planLabel }: { feature: FeatureKey; planLabel: string }) {
  return (
    <AppLayout title={feature} subtitle="Not included in your plan">
      <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card max-w-xl">
        <Lock className="h-12 w-12 text-muted-foreground/30 mx-auto mb-4" />
        <h2 className="text-lg font-semibold">{feature} is not available on the {planLabel} plan</h2>
        <p className="mt-2 text-sm text-muted-foreground">Ask your administrator to upgrade the license.</p>
        <Button asChild className="mt-6">
          <Link to="/pricing">View plans</Link>
        </Button>
      </div>
    </AppLayout>
  );
}
