import { AppLayout } from "@/components/layout/AppLayout";
import { useState } from "react";
import { Copy, Check, Terminal, Zap, Lock, ChevronDown, ChevronUp } from "lucide-react";
import { Link } from "react-router-dom";
import { AgentKeysCard } from "@/components/admin/AgentKeysCard";
import { useFeature } from "@/hooks/useLicense";
import { API_URL } from "@/lib/apiUrl";
import { copyText } from "@/lib/clipboard";
import { toast } from "sonner";

const SUPABASE_URL = API_URL;
const ENDPOINT_URL = `${SUPABASE_URL}/functions/v1/agent-ingest`;

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => { copyText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => toast.error("Copy failed")); }}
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
  -H "x-api-key: msk_<your-agent-key>" \\
  -H "Content-Type: application/json" \\
  -d '{
  "device_id": "LAPTOP-042",
  "username": "jdoe",
  "os": "Windows 11",
  "agent_version": "1.4.0",
  "events": [
    { "type": "app_usage", "ts": 1767225600, "data": { "app_name": "VS Code", "duration": 2700 } },
    { "type": "idle", "ts": 1767226500, "data": { "duration": 900 } },
    { "type": "usb", "ts": 1767226600, "data": { "action": "connected", "usb_device_name": "SanDisk Ultra" } },
    { "type": "heartbeat", "ts": 1767226700, "data": {} }
  ]
}'`;

const SUCCESS_RESPONSE = `{
  "success": true,
  "events_count": 4,
  "screenshots_count": 0,
  "alerts_count": 1,
  "rejected_events": [],
  "skipped_by_plan": {},
  "errors": []
}`;

export default function AdminApiDocs() {
  // Agent keys are needed on every plan (no agents => no data); only the reference docs are Pro+.
  const { enabled: docsEnabled } = useFeature("Agent API Docs");
  if (!docsEnabled) {
    return (
      <AppLayout title="Agent Keys" subtitle="Keys your desktop agents use to send data">
        <div className="space-y-5 max-w-3xl">
          <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Settings</Link>
          <AgentKeysCard />
          <p className="text-xs text-muted-foreground">The full Agent API reference is available on the Pro and Enterprise plans.</p>
        </div>
      </AppLayout>
    );
  }
  return (
    <AppLayout title="Agent API Reference" subtitle="REST endpoint for desktop agents to submit activity logs">
      <div className="space-y-5 max-w-3xl">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Settings</Link>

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
            Every request must include a company agent key in the <code className="bg-muted px-1 py-0.5 rounded text-[11px]">x-api-key</code> header.
            The key determines the company; a <code className="bg-muted px-1 py-0.5 rounded text-[11px]">company_id</code> in the body must match it or the request is rejected (403).
            A <code className="bg-muted px-1 py-0.5 rounded text-[11px]">device_id</code> stays bound to the first company that registers it.
          </p>
          <CodeBlock code='x-api-key: msk_<your-agent-key>' />
          <p className="text-xs text-muted-foreground leading-relaxed">
            Limits: 500 events and 20 inline screenshots (5 MB each, JPEG/PNG) per request, 25 MB body. <code className="bg-muted px-1 py-0.5 rounded text-[11px]">ts</code> is Unix seconds.
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Without an active license the endpoint returns <code className="bg-muted px-1 py-0.5 rounded text-[11px]">402</code> and stores nothing.
            Screenshot, USB and file events are only stored on Pro and Enterprise; others are counted in <code className="bg-muted px-1 py-0.5 rounded text-[11px]">skipped_by_plan</code>.
          </p>
        </Section>

        <AgentKeysCard />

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
