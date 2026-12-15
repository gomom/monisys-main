import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { installGlobalErrorHandlers, setClientLogSender } from "@/lib/client-log";
import "./index.css";

// Error reports go to System Status → Logs, only while signed in (the server refuses others and
// takes the company and user from the session).
setClientLogSender(async (row) => {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  const { error } = await supabase.rpc("log_client_event", {
    _severity: row.severity, _module: row.module, _message: row.message, _event: row.event, _stack: row.stack,
    _correlation_id: row.correlationId, _context: row.context as Json,
  });
  if (error) throw new Error(error.message);
});
installGlobalErrorHandlers();

// After a deploy, open tabs may request route chunks whose hashes no longer exist.
// Reload once to pick up the new build instead of rendering a blank page; the
// timestamp guard prevents a reload loop if the chunk is genuinely unavailable.
const RELOAD_KEY = "chunk-reload-at";
window.addEventListener("vite:preloadError", (event) => {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
  } catch {
    // sessionStorage unavailable (privacy mode); fall through and allow one reload.
  }
  if (Date.now() - last < 10_000) return; // let the error surface
  event.preventDefault();
  try {
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // ignore: reload still proceeds
  }
  window.location.reload();
});

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");
// Outer boundary: crashes in the providers themselves (the routed one sits inside the router).
createRoot(root).render(<ErrorBoundary><App /></ErrorBoundary>);
