import { Component, type ErrorInfo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { clientLog, errorParts } from "@/lib/client-log";

interface Props {
  children: ReactNode;
  /** When it changes (the route), a crashed view gets another try. */
  resetKey?: string;
  /** Called once a crash has been caught and reported. */
  onCaught?: () => void;
}
interface State {
  error: Error | null;
  reference: string | null;
}

/**
 * Catches render crashes, reports them to System Status → Logs (event web.crash, with the
 * component stack) and shows a way out instead of a blank page. The reference shown to the user is
 * the entry's correlation ID, so an admin can find it with Logs → Correlation ID.
 * Deliberately uses no providers (theme, router, auth): it must render when they are what failed.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, reference: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const p = errorParts(error);
    const componentStack = (info.componentStack ?? "").trim().split("\n").slice(0, 25).join("\n");
    const reference = clientLog.report({
      severity: 40,
      event: "web.crash",
      message: `Page crashed: ${p.name}: ${p.message}`,
      stack: [p.stack, componentStack && `Component stack:\n${componentStack}`].filter(Boolean).join("\n\n") || null,
    });
    this.setState({ reference });
    this.props.onCaught?.();
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, reference: null });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md space-y-3 rounded-xl border bg-card p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold">This page ran into a problem</h1>
          <p className="text-sm text-muted-foreground">
            The error was reported to your administrators. Reloading usually helps; your data is not affected.
          </p>
          {this.state.reference ? (
            <p className="text-xs text-muted-foreground">
              Reference for your administrator: <span className="select-all break-all font-mono" data-testid="error-reference">{this.state.reference}</span>
            </p>
          ) : null}
          <div className="flex justify-center gap-2">
            <button type="button" className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground" onClick={() => window.location.reload()}>
              Reload
            </button>
            <a className="rounded-md border px-3 py-1.5 text-sm" href="/">Go to the start page</a>
          </div>
        </div>
      </div>
    );
  }
}

/**
 * Crash check for end-to-end tests and support: when this tab's sessionStorage holds
 * "monisys:crash-test" (a short token of letters, digits or dashes), the next page render throws
 * once; the flag is removed first, so a reload recovers. It affects only the tab that set it and
 * reports under that user's own account. The token goes into the message, so separate test runs
 * are not merged as repeats.
 */
// Held until the boundary has caught the crash: React retries a failed render once, and the
// retry must fail too.
let crashToken: string | null = null;

function CrashProbe(): null {
  try {
    const v = sessionStorage.getItem("monisys:crash-test");
    if (v !== null) {
      sessionStorage.removeItem("monisys:crash-test");
      crashToken = /^[a-z0-9-]{1,32}$/i.test(v) ? v : "1";
    }
  } catch {
    // sessionStorage unavailable: no crash test
  }
  if (crashToken !== null) throw new Error(crashToken === "1" ? "Crash test requested in this tab" : `Crash test requested in this tab (${crashToken})`);
  return null;
}

/** The boundary for routed pages: resets when the route changes. Must sit inside the router. */
export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary resetKey={pathname} onCaught={() => { crashToken = null; }}>
      <CrashProbe />
      {children}
    </ErrorBoundary>
  );
}
