import { lazy, type ReactNode } from "react";
import { useLicense } from "@/hooks/useLicense";
import { isPlanFeatureEnabled, PLAN_LABELS, isLicensePlan, type FeatureKey } from "@/lib/license-config";

// Lazy so the app shell (AppLayout, sidebar) stays out of the entry chunk.
const FeatureLocked = lazy(() => import("./FeatureLocked"));

/**
 * Hides a page whose feature is not in the company's plan. This is UX only: the data
 * behind it is enforced server-side (RLS license check, plan filtering in agent-ingest).
 */
export function FeatureRoute({ feature, children }: { feature: FeatureKey | readonly FeatureKey[]; children: ReactNode }) {
  // A list means "any of": consolidated pages whose tabs belong to different plan features.
  const features: readonly FeatureKey[] = typeof feature === "string" ? [feature] : feature;
  const { data: license, isLoading } = useLicense();
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }
  if (license?.isValid && features.some((f) => isPlanFeatureEnabled(license.plan, f))) return <>{children}</>;
  const planLabel = license?.plan && isLicensePlan(license.plan) ? PLAN_LABELS[license.plan] : "current";
  return <FeatureLocked feature={features[0]} planLabel={planLabel} />;
}
