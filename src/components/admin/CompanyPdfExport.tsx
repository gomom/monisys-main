import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { FileDown, Loader2 } from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { isDeviceOnline } from "@/lib/deviceStatus";

/** jspdf-autotable sets `lastAutoTable` on the doc; it is not in jsPDF's typings. */
function tableEndY(doc: jsPDF, fallback: number): number {
  const finalY = (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  return typeof finalY === "number" ? finalY : fallback;
}

interface CompanyPdfExportProps {
  company: { id: string; name: string; logo_url?: string | null; created_at: string };
}

const SECTIONS = [
  { key: "devices", label: "Devices" },
  { key: "sessions", label: "Sessions" },
  { key: "events", label: "Events" },
  { key: "alerts", label: "Alerts" },
  { key: "usb", label: "USB Activity" },
  { key: "screenshots", label: "Screenshots" },
  { key: "users", label: "Users & Profiles" },
] as const;

type SectionKey = (typeof SECTIONS)[number]["key"];

async function loadImageAsBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function CompanyPdfExport({ company }: CompanyPdfExportProps) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<SectionKey>>(new Set(SECTIONS.map((s) => s.key)));
  const [generating, setGenerating] = useState(false);

  const toggle = (key: SectionKey) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  const generate = async () => {
    if (selected.size === 0) {
      toast.error("Select at least one section");
      return;
    }
    setGenerating(true);

    try {
      // Fetch branding
      const { data: branding } = await supabase.from("branding").select("*").limit(1).maybeSingle();

      // Fetch data in parallel
      const [devicesRes, sessionsRes, eventsRes, alertsRes, usbRes, screenshotsRes, profilesRes] =
        await Promise.all([
          selected.has("devices")
            ? supabase.from("devices").select("*").eq("company_id", company.id).order("last_seen", { ascending: false })
            : Promise.resolve({ data: [], error: null }),
          selected.has("sessions")
            ? supabase.from("sessions").select("*").eq("company_id", company.id).order("login_time", { ascending: false }).limit(200)
            : Promise.resolve({ data: [], error: null }),
          selected.has("events")
            ? supabase.from("events").select("*").eq("company_id", company.id).order("ts", { ascending: false }).limit(500)
            : Promise.resolve({ data: [], error: null }),
          selected.has("alerts")
            ? supabase.from("alerts").select("*").eq("company_id", company.id).order("ts", { ascending: false })
            : Promise.resolve({ data: [], error: null }),
          selected.has("usb")
            ? supabase.from("usb_events").select("*").eq("company_id", company.id).order("ts", { ascending: false }).limit(200)
            : Promise.resolve({ data: [], error: null }),
          selected.has("screenshots")
            ? supabase.from("screenshots").select("*").eq("company_id", company.id).order("ts", { ascending: false }).limit(50)
            : Promise.resolve({ data: [], error: null }),
          selected.has("users")
            ? supabase.from("profiles").select("*").eq("company_id", company.id).order("username")
            : Promise.resolve({ data: [], error: null }),
        ]);

      // A failed query must fail the export, not produce a report with silently missing data.
      const failed = [devicesRes, sessionsRes, eventsRes, alertsRes, usbRes, screenshotsRes, profilesRes]
        .map((r) => ("error" in r ? r.error : null)).find((e) => e);
      if (failed) throw new Error(failed.message);
      const devices = devicesRes.data ?? [];
      const sessions = sessionsRes.data ?? [];
      const events = eventsRes.data ?? [];
      const alerts = alertsRes.data ?? [];
      const usbEvents = usbRes.data ?? [];
      const screenshots = screenshotsRes.data ?? [];
      const profiles = profilesRes.data ?? [];

      // Load logos
      const [appLogo, companyLogo] = await Promise.all([
        branding?.logo_url ? loadImageAsBase64(branding.logo_url) : null,
        company.logo_url ? loadImageAsBase64(company.logo_url) : null,
      ]);

      // Build PDF
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const margin = 14;
      let y = 12;

      // --- Header with dual branding ---
      const drawHeader = () => {
        let logoX = margin;
        if (appLogo) {
          try { doc.addImage(appLogo, "PNG", logoX, y, 12, 12); } catch (err) { console.warn("PDF: app logo not embedded", err); }
          logoX += 14;
        }
        doc.setFontSize(9);
        doc.setTextColor(120);
        doc.text(branding?.company_name || "Monitoring System", logoX, y + 5);
        doc.setFontSize(7);
        doc.text("Generated: " + new Date().toLocaleString(), logoX, y + 9);

        // Company logo + name on right
        let rightX = pageW - margin;
        if (companyLogo) {
          try { doc.addImage(companyLogo, "PNG", rightX - 12, y, 12, 12); } catch (err) { console.warn("PDF: company logo not embedded", err); }
          rightX -= 14;
        }
        doc.setFontSize(11);
        doc.setTextColor(30);
        doc.text(company.name, rightX, y + 5, { align: "right" });
        doc.setFontSize(7);
        doc.setTextColor(120);
        doc.text("Company Report", rightX, y + 9, { align: "right" });

        y += 16;
        doc.setDrawColor(200);
        doc.line(margin, y, pageW - margin, y);
        y += 6;
      };

      drawHeader();

      // Summary box
      doc.setFontSize(14);
      doc.setTextColor(30);
      doc.text(`${company.name} — Report`, margin, y);
      y += 8;

      const summaryItems = [
        `Devices: ${devices.length} (${devices.filter((d) => isDeviceOnline(d)).length} online)`,
        `Active Sessions: ${sessions.filter((s) => s.status === "active").length}`,
        `Events: ${events.length}`,
        `Alerts: ${alerts.length} (${alerts.filter((a) => !a.resolved).length} unresolved)`,
        `USB Events: ${usbEvents.length}`,
        `Users: ${profiles.length}`,
      ];

      doc.setFontSize(8);
      doc.setTextColor(80);
      summaryItems.forEach((item) => {
        doc.text("• " + item, margin + 2, y);
        y += 4.5;
      });
      y += 4;

      // Helper: add section title
      const sectionTitle = (title: string) => {
        if (y > 260) { doc.addPage(); y = 14; }
        doc.setFontSize(11);
        doc.setTextColor(30);
        doc.text(title, margin, y);
        y += 2;
        doc.setDrawColor(220);
        doc.line(margin, y, pageW - margin, y);
        y += 5;
      };

      // Devices
      if (selected.has("devices") && devices.length > 0) {
        sectionTitle("Devices");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Device ID", "Username", "OS", "Status", "IP", "Last Seen"]],
          body: devices.map((d) => [
            d.device_id,
            d.username || "—",
            d.os || "—",
            d.status,
            d.ip_address || "—",
            d.last_seen ? new Date(d.last_seen).toLocaleString() : "—",
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Sessions
      if (selected.has("sessions") && sessions.length > 0) {
        sectionTitle("Sessions");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Username", "Device", "Login Time", "Logout Time", "Status", "IP"]],
          body: sessions.map((s) => [
            s.username || "—",
            s.device_id,
            new Date(s.login_time).toLocaleString(),
            s.logout_time ? new Date(s.logout_time).toLocaleString() : "Active",
            s.status,
            s.ip_address || "—",
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Events
      if (selected.has("events") && events.length > 0) {
        sectionTitle("Events");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Type", "Device", "Username", "Timestamp"]],
          body: events.slice(0, 200).map((e) => [
            e.type,
            e.device_id,
            e.username || "—",
            new Date(e.ts * 1000).toLocaleString(),
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Alerts
      if (selected.has("alerts") && alerts.length > 0) {
        sectionTitle("Alerts");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Type", "Severity", "Message", "Device", "Resolved", "Time"]],
          body: alerts.map((a) => [
            a.type,
            a.severity,
            a.message.length > 60 ? a.message.slice(0, 57) + "..." : a.message,
            a.device_id,
            a.resolved ? "Yes" : "No",
            new Date(a.ts * 1000).toLocaleString(),
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // USB
      if (selected.has("usb") && usbEvents.length > 0) {
        sectionTitle("USB Activity");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Device Name", "Type", "Action", "Status", "User", "Time"]],
          body: usbEvents.map((u) => [
            u.usb_device_name || "—",
            u.usb_device_type || "—",
            u.action,
            u.status,
            u.username || "—",
            new Date(u.ts * 1000).toLocaleString(),
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Screenshots summary
      if (selected.has("screenshots") && screenshots.length > 0) {
        sectionTitle("Screenshots");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Device", "Username", "Timestamp", "URL"]],
          body: screenshots.map((s) => [
            s.device_id,
            s.username || "—",
            new Date(s.ts * 1000).toLocaleString(),
            s.image_url.length > 50 ? s.image_url.slice(0, 47) + "..." : s.image_url,
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Users
      if (selected.has("users") && profiles.length > 0) {
        sectionTitle("Users & Profiles");
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Username", "Email", "Department", "Status", "Joined"]],
          body: profiles.map((p) => [
            p.username || "—",
            p.email || "—",
            p.department || "—",
            p.status,
            new Date(p.created_at).toLocaleDateString(),
          ]),
          styles: { fontSize: 7, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = tableEndY(doc, y) + 8;
      }

      // Footer on all pages
      const totalPages = doc.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setFontSize(7);
        doc.setTextColor(150);
        doc.text(
          `${branding?.company_name || "Monitoring System"} — ${company.name} Report — Page ${i}/${totalPages}`,
          pageW / 2,
          doc.internal.pageSize.getHeight() - 6,
          { align: "center" }
        );
      }

      doc.save(`${company.name.replace(/\s+/g, "_")}_Report_${new Date().toISOString().slice(0, 10)}.pdf`);
      toast.success("PDF generated");
      setOpen(false);
    } catch (err: unknown) {
      console.error("PDF generation failed:", err);
      toast.error(`Failed to generate PDF${err instanceof Error && err.message ? `: ${err.message}` : ""}`);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-7 text-[11px] gap-1">
          <FileDown className="h-3 w-3" /> Export PDF
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">Export Report — {company.name}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">Choose sections to include:</p>
        <div className="space-y-2 mt-2">
          {SECTIONS.map((s) => (
            <label key={s.key} className="flex items-center gap-2 cursor-pointer">
              <Checkbox
                checked={selected.has(s.key)}
                onCheckedChange={() => toggle(s.key)}
              />
              <span className="text-sm text-foreground">{s.label}</span>
            </label>
          ))}
        </div>
        <div className="flex gap-2 mt-4">
          <Button
            size="sm"
            className="h-8 text-xs gap-1 flex-1"
            onClick={generate}
            disabled={generating || selected.size === 0}
          >
            {generating ? <><Loader2 className="h-3 w-3 animate-spin" /> Generating...</> : <><FileDown className="h-3 w-3" /> Generate PDF</>}
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
