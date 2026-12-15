import type { ComponentType, LazyExoticComponent } from "react";
import { isPlanFeatureEnabled, type FeatureKey } from "@/lib/license-config";

export interface PageView {
  /** Value of the `?view=` query parameter. */
  value: string;
  label: string;
  /** One sentence shown under the tabs: what this view answers. */
  description: string;
  /** Plan feature this view needs; omitted = always available on this page. */
  feature?: FeatureKey;
  /** Roles that may open this view; omitted = everyone who can open the page. UX only: the data is guarded server-side. */
  roles?: readonly string[];
  component: LazyExoticComponent<ComponentType>;
}

/** Views the company's plan and the account's roles allow, in declaration order. */
export function allowedViews(
  views: readonly PageView[],
  license: { isValid: boolean; plan: string | null } | null | undefined,
  roles: readonly string[] = [],
): PageView[] {
  return views.filter((v) =>
    (!v.feature || (!!license?.isValid && isPlanFeatureEnabled(license.plan, v.feature)))
    && (!v.roles || v.roles.some((r) => roles.includes(r))));
}

/** Picks the view named in the URL when allowed, otherwise the first allowed one. */
export function resolveView(requested: string | null, allowed: readonly PageView[]): PageView | null {
  return allowed.find((v) => v.value === requested) ?? allowed[0] ?? null;
}

