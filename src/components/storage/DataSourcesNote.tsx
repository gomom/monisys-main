import { useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

interface SourceRow {
  name: string;
  method: string;
  state: "Live" | "Not available yet";
  sees: string;
  limits: string;
}

/** Keep in sync with docs/operations/storage-monitoring.md ("What is live"). */
const SOURCES: readonly SourceRow[] = [
  {
    name: "Endpoint sensor",
    method: "File-system change notifications on the assigned device (agent 4.1.0 or later)",
    state: "Live",
    sees: "Create, modify, delete and rename of files and folders under the path, as observed by that device.",
    limits: "The user shown is the device's logged-on user (\"reported\"), not necessarily who changed a network share. NFS mounts miss changes made by other clients. Bursts can overflow the notification buffer; the sensor then reports NOTIFY_OVERFLOW and those events are lost.",
  },
  {
    name: "Server audit",
    method: "The storage server's own audit log (Windows 4663/5145, Samba full_audit, auditd, NetApp FPolicy)",
    state: "Not available yet",
    sees: "Every client's operations, including reads and permission changes, with the account the server authenticated (\"verified\").",
    limits: "No collector ships yet: targets using this source stay \"Awaiting sensor\". Requires auditing to be enabled on the server.",
  },
  {
    name: "Polling / reconciliation",
    method: "Periodic scans compared with the previous scan",
    state: "Not available yet",
    sees: "Differences between scans: files added, changed, removed or renamed.",
    limits: "Never knows who made a change, misses files that appear and disappear between scans. No scanner ships yet.",
  },
];

/**
 * Plain statement of where storage events come from, what is live and what each source cannot see,
 * so nobody reads an empty list as "nothing happened" or a reported user as a proven one.
 */
export function DataSourcesNote() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border bg-card">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Info className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="mr-auto">How monitoring works and what it cannot see</span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 px-3 pb-3 text-xs text-muted-foreground">
        <p>
          A path is watched by the sensor device chosen for it; to watch storage mounted on the Monisys server, that server has to run a sensor and be
          registered as a device. The endpoint agent ships for Windows and macOS. Nothing on this page mounts, unmounts or changes storage, and file
          contents are never collected: events carry paths and metadata only.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <caption className="sr-only">Event sources, their method, availability and limits</caption>
            <thead>
              <tr className="border-b text-foreground">
                <th scope="col" className="py-1.5 pr-3 font-medium">Source</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">Status</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">What it sees</th>
                <th scope="col" className="py-1.5 font-medium">Limits</th>
              </tr>
            </thead>
            <tbody>
              {SOURCES.map((s) => (
                <tr key={s.name} className="border-b align-top last:border-0">
                  <th scope="row" className="py-2 pr-3 font-normal">
                    <span className="block font-medium text-foreground">{s.name}</span>
                    <span>{s.method}</span>
                  </th>
                  <td className="py-2 pr-3">
                    <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium",
                      s.state === "Live" ? "border-success/30 bg-success/10 text-success" : "border-border bg-muted text-muted-foreground")}>
                      {s.state}
                    </span>
                  </td>
                  <td className="py-2 pr-3">{s.sees}</td>
                  <td className="py-2">{s.limits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Copies are never observed directly; when shown they are marked <em>inferred</em>. Policy matches are not evaluated for storage events yet.
          An empty activity list only means &ldquo;nothing changed&rdquo; when the target is healthy.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
