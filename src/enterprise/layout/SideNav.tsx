import type { ReactNode } from "react";
import { Shield } from "lucide-react";
import { NavLink } from "react-router-dom";
import type { NavSection } from "@/components/layout/navConfig";
import { cn } from "@/lib/utils";

export function SideNav({ company, logoUrl, sections, counts, collapsed = false, onNavigate, footer }: {
  company: string; logoUrl: string | null; sections: readonly NavSection[];
  /** Open items by URL, shown beside the entry. */
  counts: Readonly<Record<string, number>>;
  collapsed?: boolean; onNavigate?: () => void; footer?: ReactNode;
}) {
  return (
    <nav className={cn("ms-nav", collapsed && "is-collapsed")} aria-label="Main">
      <div className="ms-nav-brand">
        {logoUrl ? <img src={logoUrl} alt="" className="ms-logo" /> : <span className="ms-mark"><Shield aria-hidden /></span>}
        {collapsed ? null : <strong>{company}</strong>}
      </div>
      <div className="ms-nav-scroll">
        {sections.map((s) => (
          <div key={s.label} role="group" aria-label={s.label}>
            {collapsed ? <hr /> : <h2>{s.label}</h2>}
            {s.items.map((item) => {
              const count = counts[item.url] ?? 0;
              return (
                <NavLink key={item.url} to={item.url} end={item.url === "/"} onClick={onNavigate}
                  title={collapsed ? item.title : undefined} aria-label={collapsed ? item.title : undefined}>
                  <item.icon aria-hidden />
                  {collapsed ? null : <span>{item.title}</span>}
                  {!collapsed && count > 0 ? <em aria-label={`${count} open`}>{count}</em> : null}
                </NavLink>
              );
            })}
          </div>
        ))}
      </div>
      {footer && !collapsed ? <div className="ms-nav-foot">{footer}</div> : null}
    </nav>
  );
}
