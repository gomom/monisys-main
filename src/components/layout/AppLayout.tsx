import { useState } from "react";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "./AppSidebar";
import { SettingsNav } from "./SettingsNav";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bell, Search, LogOut, AlertTriangle, Info, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useAuth } from "@/hooks/useAuth";
import { useAlerts } from "@/hooks/useSupabaseData";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { describeAlertUpdate, updateAlerts } from "@/lib/updateAlerts";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface AppLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
}

export function AppLayout({ children, title, subtitle }: AppLayoutProps) {
  const { user, profile, signOut } = useAuth();
  const { data: alerts, error: alertsError } = useAlerts(false);
  // The ids at the time of asking: alerts that arrive while the question is open stay open.
  const [clearing, setClearing] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const alertCount = alerts?.length ?? 0;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const initials = (profile?.username ?? user?.email ?? "?").slice(0, 2).toUpperCase();

  const clearAllAlerts = async () => {
    if (!clearing?.length || saving) return;
    setSaving(true);
    try {
      const { kind, text } = describeAlertUpdate(await updateAlerts(clearing, true), true);
      toast[kind](text);
    } catch (e) {
      toast.error(`Alerts were not resolved: ${e instanceof Error ? e.message : "Something went wrong"}`);
    } finally {
      setSaving(false);
      setClearing(null);
      void queryClient.invalidateQueries({ queryKey: ["alerts"] });
      void queryClient.invalidateQueries({ queryKey: ["alerts-page"] });
    }
  };

  const severityIcon = (s: string) => {
    if (s === "critical") return <ShieldAlert className="h-3.5 w-3.5 text-destructive shrink-0" />;
    if (s === "high") return <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />;
    return <Info className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
  };

  return (
    <SidebarProvider>
      <div className="min-h-screen flex w-full">
        <AppSidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-14 flex items-center border-b border-border/50 bg-card/50 backdrop-blur-sm px-4 gap-4 sticky top-0 z-10">
            <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
            <div className="flex-1">
              <h1 className="text-sm font-semibold text-foreground">{title}</h1>
              {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
            </div>
            <div className="flex items-center gap-1">
              <ThemeToggle />
              <button className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors">
                <Search className="h-4 w-4" />
              </button>
              <Popover>
                <PopoverTrigger asChild>
                  <button className="relative flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors">
                    <Bell className="h-4 w-4" />
                    {alertCount > 0 && (
                      <Badge className="absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px] bg-destructive text-destructive-foreground border-0">
                        {alertCount}
                      </Badge>
                    )}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-0">
                  <div className="flex items-center justify-between p-3 border-b border-border">
                    <h4 className="text-sm font-semibold text-foreground">Notifications</h4>
                    {alertCount > 0 && (
                      <Badge variant="secondary" className="text-[10px]">{alertCount} active</Badge>
                    )}
                  </div>
                  <ScrollArea className="max-h-72">
                    {alertCount === 0 ? (
                      <div className="p-6 text-center text-sm text-muted-foreground">{alerts ? "No active alerts" : alertsError ? "Alerts could not be loaded" : "Loading…"}</div>
                    ) : (
                      <div className="divide-y divide-border">
                        {(alerts ?? []).slice(0, 10).map((alert) => (
                          <button
                            key={alert.id}
                            className="w-full flex items-start gap-2.5 p-3 text-left hover:bg-accent/50 transition-colors"
                            onClick={() => navigate("/alerts")}
                          >
                            {severityIcon(alert.severity)}
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-foreground line-clamp-2">{alert.message}</p>
                              <p className="text-[10px] text-muted-foreground mt-0.5">
                                {alert.username ?? alert.device_id} · {new Date(alert.ts * 1000).toLocaleTimeString()}
                              </p>
                            </div>
                            <Badge variant="outline" className={cn("text-[9px] shrink-0",
                              alert.severity === "critical" ? "border-destructive/30 text-destructive" :
                              alert.severity === "high" ? "border-amber-500/30 text-amber-600 dark:text-amber-400" :
                              "border-border text-muted-foreground"
                            )}>{alert.severity}</Badge>
                          </button>
                        ))}
                      </div>
                    )}
                  </ScrollArea>
                  {alertCount > 0 && (
                    <div className="p-2 border-t border-border flex gap-2">
                      <button
                        onClick={() => navigate("/alerts")}
                        className="flex-1 text-xs text-center text-primary hover:underline py-1"
                      >
                        View all alerts
                      </button>
                      <button
                        onClick={() => setClearing((alerts ?? []).map((a) => a.id))}
                        className="flex-1 text-xs text-center text-muted-foreground hover:text-destructive hover:underline py-1"
                      >
                        Clear all
                      </button>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="ml-2 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-semibold">
                    {initials}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="text-xs text-muted-foreground" disabled>
                    {user?.email}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={signOut} className="gap-2 text-destructive">
                    <LogOut className="h-3.5 w-3.5" /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          <main className="flex-1 p-6 overflow-auto"><SettingsNav />{children}</main>
        </div>
      </div>
      <AlertDialog open={clearing !== null} onOpenChange={(open) => { if (!open && !saving) setClearing(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Resolve {clearing?.length === 1 ? "1 alert" : `all ${clearing?.length ?? 0} open alerts`}?</AlertDialogTitle>
            <AlertDialogDescription>They move to Resolved for everyone in your company, including alerts not shown in this list.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={saving} onClick={(e) => { e.preventDefault(); void clearAllAlerts(); }}>Resolve</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarProvider>
  );
}
