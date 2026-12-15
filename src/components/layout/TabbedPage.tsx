import { Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useLicense } from "@/hooks/useLicense";
import { allowedViews, resolveView, type PageView } from "@/lib/pageViews";

export type { PageView };

/**
 * One navigation destination with several views (tabs), each kept in the URL (`?view=`) so links,
 * redirects from retired routes and the back button land on the right view. Views mount only while
 * selected, so a live view's realtime subscription stops when you switch away.
 * Plan gating here is UX; data access is enforced by RLS.
 */
export function TabbedPage({ title, subtitle, views }: { title: string; subtitle: string; views: readonly PageView[] }) {
  const [params, setParams] = useSearchParams();
  const { data: license } = useLicense();
  const { roles } = useAuth();
  const allowed = allowedViews(views, license, roles);
  const active = resolveView(params.get("view"), allowed);

  const select = (value: string) => {
    const next = new URLSearchParams(params);
    next.set("view", value);
    setParams(next, { replace: true });
  };

  return (
    <AppLayout title={title} subtitle={subtitle}>
      {active ? (
        <Tabs value={active.value} onValueChange={select} className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {allowed.length > 1 ? (
              <TabsList aria-label={`${title} views`}>
                {allowed.map((v) => <TabsTrigger key={v.value} value={v.value}>{v.label}</TabsTrigger>)}
              </TabsList>
            ) : null}
            <p className="text-xs text-muted-foreground">{active.description}</p>
          </div>
          {allowed.map((v) => (
            <TabsContent key={v.value} value={v.value} className="mt-0">
              <Suspense fallback={<Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" />}>
                <v.component />
              </Suspense>
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        <p className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">None of this page's views are available with your plan and role.</p>
      )}
    </AppLayout>
  );
}
