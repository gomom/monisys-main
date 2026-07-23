import { AppLayout } from "@/components/layout/AppLayout";
import { useState } from "react";
import { Copy, Check, Terminal, Zap, Lock, ChevronDown, ChevronUp } from "lucide-react";
import { Link } from "react-router-dom";
import { SUPABASE_URL } from "@/lib/runtime-config";

const ENDPOINT_URL = `${SUPABASE_URL}/functions/v1/agent-ingest`;

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
      className="p-1.5 rounded-md hover:bg-muted/50 text-muted-foreground hover:text-foreground transition-colors shrink-0"
      title="Copy"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative group">
      <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity z-10">
        <CopyButton text={code} />
      </div>
      <pre className="bg-muted/40 border border-border rounded-lg p-4 text-xs font-mono text-foreground overflow-x-auto leading-relaxed whitespace-pre-wrap break-words">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Section({ title, icon: Icon, children, defaultOpen = true }: {
  title: string; icon: React.ElementType; children: React.ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center justify-between px-5 py-4 hover:bg-muted/20 transition-colors">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center"><Icon className="h-4 w-4 text-primary" /></div>
          <span className="text-sm font-semibold text-foreground">{title}</span>
        </div>
        {open ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
      </button>
      {open && <div className="px-5 pb-5 space-y-4 border-t border-border pt-4">{children}</div>}
    </div>
  );
}

const FULL_EXAMPLE = `curl -X POST \\
  "${ENDPOINT_URL}" \\
  -H "Authorization: Bearer <USER_JWT_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{
  "events": [
    { "type": "app_usage", "app_name": "VS Code", "duration_minutes": 45 },
    { "type": "idle", "duration_minutes": 15 },
    { "type": "screenshot", "storage_path": "screenshots/user/snap.png" },
    { "type": "activity", "event_type": "login", "detail": "Agent started" }
  ]
}'`;

const SUCCESS_RESPONSE = `{
  "success": true,
  "ingested": 4,
  "breakdown": { "app_usage": 1, "idle_events": 1, "screenshots": 1, "activity_events": 1, "errors": [] }
}`;

export default function AdminApiDocs() {
  return (
    <AppLayout title="Agent API Reference" subtitle="REST endpoint for desktop agents to submit activity logs">
      <div className="space-y-5 max-w-3xl">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Admin Panel</Link>

        {/* Endpoint Banner */}
        <div className="bg-card border border-primary/30 rounded-xl p-4 shadow-card">
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wide bg-success/15 text-success px-2 py-0.5 rounded">POST</span>
                <span className="text-[10px] font-bold uppercase tracking-wide bg-muted text-muted-foreground px-2 py-0.5 rounded">v1</span>
              </div>
              <p className="text-xs font-mono text-foreground break-all">{ENDPOINT_URL}</p>
              <p className="text-xs text-muted-foreground mt-1">Accepts batched activity events from desktop agents. Maximum 500 events per request.</p>
            </div>
            <CopyButton text={ENDPOINT_URL} />
          </div>
        </div>

        <Section title="Authentication" icon={Lock}>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Every request must include a valid user JWT in the <code className="bg-muted px-1 py-0.5 rounded text-[11px]">Authorization</code> header.
          </p>
          <CodeBlock code='Authorization: Bearer <USER_JWT_TOKEN>' />
        </Section>

        <Section title="Full Request Example" icon={Terminal}>
          <CodeBlock code={FULL_EXAMPLE} />
        </Section>

        <Section title="Success Response" icon={Zap}>
          <CodeBlock code={SUCCESS_RESPONSE} />
        </Section>
      </div>
    </AppLayout>
  );
}
