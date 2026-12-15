import { ChevronRight } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { HISTORY_PAGE, settingsContext } from "@/lib/settingsRegistry";
import { cn } from "@/lib/utils";

/**
 * On settings pages: a breadcrumb back to the Settings home and, when the card has several pages,
 * links to the sibling pages (e.g. Users & access: Users | Invitations | Role assignments).
 */
export function SettingsNav() {
  const { pathname } = useLocation();
  const ctx = settingsContext(pathname);
  if (!ctx && pathname === HISTORY_PAGE.path) {
    return (
      <nav aria-label="Breadcrumb" className="mb-4">
        <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <li><Link to="/admin" className="hover:text-foreground hover:underline">Settings</Link></li>
          <li aria-hidden><ChevronRight className="h-3 w-3" /></li>
          <li aria-current="page" className="text-foreground">{HISTORY_PAGE.label}</li>
        </ol>
      </nav>
    );
  }
  if (!ctx) return null;
  const { card, page } = ctx;
  return (
    <div className="mb-4 space-y-3">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <li><Link to="/admin" className="hover:text-foreground hover:underline">Settings</Link></li>
          <li aria-hidden><ChevronRight className="h-3 w-3" /></li>
          <li>{card.pages.length > 1 ? <Link to={card.pages[0].path} className="hover:text-foreground hover:underline">{card.title}</Link> : <span aria-current="page" className="text-foreground">{card.title}</span>}</li>
          {card.pages.length > 1 ? (
            <>
              <li aria-hidden><ChevronRight className="h-3 w-3" /></li>
              <li aria-current="page" className="text-foreground">{page.label}</li>
            </>
          ) : null}
        </ol>
      </nav>
      {card.pages.length > 1 ? (
        <nav aria-label={`${card.title} pages`} className="flex flex-wrap gap-1 border-b">
          {card.pages.map((p) => {
            const current = p.path === page.path;
            return (
              <Link key={p.path} to={p.path} aria-current={current ? "page" : undefined}
                className={cn("-mb-px border-b-2 px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  current ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {p.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
