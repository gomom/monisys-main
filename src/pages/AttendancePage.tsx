import { AppLayout } from "@/components/layout/AppLayout";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useDevices } from "@/hooks/useSupabaseData";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Clock, CalendarDays, Download, Users, Timer, Coffee,
  TrendingUp, AlertTriangle, CalendarIcon,
} from "lucide-react";
import { format, startOfDay, endOfDay, eachDayOfInterval, subDays, differenceInSeconds, parse, getDay } from "date-fns";
import { toast } from "sonner";
import { DateRange } from "react-day-picker";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

interface AttendanceRow {
  user: string;
  date: string;
  signIn: string | null;
  signOff: string | null;
  totalWorkHours: number;
  idleHours: number;
  activeHours: number;
  overtimeHours: number;
  sessions: number;
  lateMinutes: number | null; // null = no shift assigned, 0 = on time, >0 = late by N minutes
}

const STANDARD_HOURS = 8;

const AttendancePage = () => {
  const [filterDevice, setFilterDevice] = useState("all");
  const [filterUser, setFilterUser] = useState("all");
  const [dateRange, setDateRange] = useState<DateRange | undefined>({
    from: subDays(new Date(), 6),
    to: new Date(),
  });

  const { data: devices } = useDevices();

  const { data: shifts } = useQuery({
    queryKey: ["attendance-shifts"],
    queryFn: async () => {
      const { data, error } = await supabase.from("shifts").select("*");
      if (error) throw error;
      return data;
    },
  });

  const fromTs = dateRange?.from ? startOfDay(dateRange.from).toISOString() : startOfDay(subDays(new Date(), 6)).toISOString();
  const toTs = dateRange?.to ? endOfDay(dateRange.to).toISOString() : endOfDay(new Date()).toISOString();

  const { data: sessions, isLoading } = useQuery({
    queryKey: ["attendance-sessions", fromTs, toTs],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sessions")
        .select("*")
        .gte("login_time", fromTs)
        .lte("login_time", toTs)
        .order("login_time", { ascending: true })
        .limit(5000);
      if (error) throw error;
      return data;
    },
  });

  // Map username → department_id from devices
  const userDeptMap = useMemo(() => {
    const map = new Map<string, string>();
    (devices ?? []).forEach((d) => {
      if (d.username && d.department_id) map.set(d.username, d.department_id);
    });
    return map;
  }, [devices]);

  // Map department_id → shift (pick first shift per department)
  const deptShiftMap = useMemo(() => {
    const map = new Map<string, { start_time: string; working_days: string[] }>();
    (shifts ?? []).forEach((s) => {
      if (!map.has(s.department_id)) {
        map.set(s.department_id, { start_time: s.start_time, working_days: s.working_days });
      }
    });
    return map;
  }, [shifts]);

  const uniqueUsers = useMemo(() => {
    const set = new Set<string>();
    (sessions ?? []).forEach((s) => s.username && set.add(s.username));
    return Array.from(set).sort();
  }, [sessions]);

  const uniqueDevices = useMemo(() => {
    return (devices ?? []).map((d) => ({ id: d.device_id, label: `${d.device_id} (${d.username ?? "—"})` }));
  }, [devices]);

  const days = useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return [];
    return eachDayOfInterval({ start: dateRange.from, end: dateRange.to });
  }, [dateRange]);

  const attendanceData = useMemo<AttendanceRow[]>(() => {
    if (!sessions) return [];

    const filtered = sessions.filter((s) => {
      if (filterUser !== "all" && s.username !== filterUser) return false;
      if (filterDevice !== "all" && s.device_id !== filterDevice) return false;
      return true;
    });

    const rows: AttendanceRow[] = [];

    for (const day of days) {
      const dayStr = format(day, "yyyy-MM-dd");
      const dayStartT = startOfDay(day);
      const dayEndT = endOfDay(day);

      // Group by user
      const userMap = new Map<string, typeof filtered>();
      for (const s of filtered) {
        const loginDate = format(new Date(s.login_time), "yyyy-MM-dd");
        if (loginDate !== dayStr) continue;
        const user = s.username ?? s.email ?? "Unknown";
        if (!userMap.has(user)) userMap.set(user, []);
        userMap.get(user)!.push(s);
      }

      for (const [user, userSessions] of userMap) {
        const sorted = [...userSessions].sort(
          (a, b) => new Date(a.login_time).getTime() - new Date(b.login_time).getTime()
        );

        const firstLoginTime = new Date(sorted[0].login_time);
        const lastSession = sorted[sorted.length - 1];
        const lastEndTime = lastSession.logout_time
          ? new Date(lastSession.logout_time)
          : lastSession.last_activity
          ? new Date(lastSession.last_activity)
          : firstLoginTime;

        // Total span from first sign-in to last sign-off
        const totalSpanSeconds = Math.max(0, differenceInSeconds(lastEndTime, firstLoginTime));

        // Calculate breaks (offline gaps between sessions > 60s)
        let breakCount = 0;
        let breakTotalSeconds = 0;
        let offlineGapSeconds = 0;
        for (let i = 1; i < sorted.length; i++) {
          const prevEnd = sorted[i - 1].logout_time
            ? new Date(sorted[i - 1].logout_time!)
            : sorted[i - 1].last_activity
            ? new Date(sorted[i - 1].last_activity!)
            : new Date(sorted[i - 1].login_time);
          const currStart = new Date(sorted[i].login_time);
          const gap = differenceInSeconds(currStart, prevEnd);
          if (gap > 0) {
            offlineGapSeconds += gap;
            if (gap > 60) {
              breakCount++;
              breakTotalSeconds += gap;
            }
          }
        }

        // Total idle from all sessions
        let totalIdleSeconds = 0;
        for (const s of sorted) {
          totalIdleSeconds += s.idle_time_seconds ?? 0;
        }

        // Work hours = total span minus offline gaps
        const totalWorkSeconds = Math.max(0, totalSpanSeconds - offlineGapSeconds);
        const totalWorkHours = totalWorkSeconds / 3600;
        const idleHours = totalIdleSeconds / 3600;
        const activeHours = Math.max(0, totalWorkHours - idleHours);
        const overtimeHours = Math.max(0, totalWorkHours - STANDARD_HOURS);

        // Late arrival check
        const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        const dayOfWeek = dayNames[getDay(day)];
        const deptId = userDeptMap.get(user);
        const shift = deptId ? deptShiftMap.get(deptId) : undefined;
        let lateMinutes: number | null = null;
        if (shift && shift.working_days.includes(dayOfWeek)) {
          // Parse shift start_time (HH:mm:ss or HH:mm) and compare with first sign-in
          const [sh, sm] = shift.start_time.split(":").map(Number);
          const shiftStartDate = new Date(day);
          shiftStartDate.setHours(sh, sm, 0, 0);
          const diffSec = differenceInSeconds(firstLoginTime, shiftStartDate);
          lateMinutes = diffSec > 60 ? Math.round(diffSec / 60) : 0; // 1 min grace
        }

        rows.push({
          user,
          date: dayStr,
          signIn: sorted[0].login_time,
          signOff: lastEndTime.toISOString(),
          totalWorkHours: Math.round(totalWorkHours * 100) / 100,
          idleHours: Math.round(idleHours * 100) / 100,
          activeHours: Math.round(activeHours * 100) / 100,
          overtimeHours: Math.round(overtimeHours * 100) / 100,
          sessions: sorted.length,
          lateMinutes,
        });
      }
    }

    return rows.sort((a, b) => b.date.localeCompare(a.date) || a.user.localeCompare(b.user));
  }, [sessions, days, filterUser, filterDevice, userDeptMap, deptShiftMap]);

  const summary = useMemo(() => {
    const uniqueEmployees = new Set(attendanceData.map((r) => r.user)).size;
    const totalWork = attendanceData.reduce((s, r) => s + r.totalWorkHours, 0);
    const totalIdle = attendanceData.reduce((s, r) => s + r.idleHours, 0);
    const totalOvertime = attendanceData.reduce((s, r) => s + r.overtimeHours, 0);
    const avgWork = attendanceData.length > 0 ? totalWork / attendanceData.length : 0;
    const lateArrivals = attendanceData.filter((r) => r.lateMinutes !== null && r.lateMinutes > 0).length;
    return { uniqueEmployees, totalWork, totalIdle, totalOvertime, avgWork, lateArrivals };
  }, [attendanceData]);

  const handleExportPDF = async () => {
    toast.info("Generating attendance PDF…");
    try {
      const { default: jsPDF } = await import("jspdf");
      const { default: autoTable } = await import("jspdf-autotable");
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const margin = 14;
      let y = 14;

      doc.setFontSize(16);
      doc.setTextColor(30);
      doc.text("Attendance Report", margin, y);
      y += 7;
      doc.setFontSize(9);
      doc.setTextColor(120);
      const rangeLabel = dateRange?.from && dateRange?.to
        ? `${format(dateRange.from, "MMM d, yyyy")} — ${format(dateRange.to, "MMM d, yyyy")}`
        : "Custom Range";
      doc.text(`Period: ${rangeLabel} | User: ${filterUser === "all" ? "All" : filterUser} | Device: ${filterDevice === "all" ? "All" : filterDevice}`, margin, y);
      doc.text(`Generated: ${new Date().toLocaleString()}`, pageW - margin, y, { align: "right" });
      y += 4;
      doc.setDrawColor(200);
      doc.line(margin, y, pageW - margin, y);
      y += 8;

      // Summary
      doc.setFontSize(11);
      doc.setTextColor(30);
      doc.text("Summary", margin, y);
      y += 5;
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [["Metric", "Value"]],
        body: [
          ["Employees", String(summary.uniqueEmployees)],
          ["Total Work Hours", summary.totalWork.toFixed(1)],
          ["Total Idle Hours", summary.totalIdle.toFixed(1)],
          ["Total Overtime Hours", summary.totalOvertime.toFixed(1)],
          ["Late Arrivals", String(summary.lateArrivals)],
          ["Avg Work Hours/Day/Employee", summary.avgWork.toFixed(1)],
          ["Days Covered", String(days.length)],
          ["Records", String(attendanceData.length)],
        ],
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
      });
      y = (doc as any).lastAutoTable?.finalY + 10 || y + 40;

      // Detail table
      doc.setFontSize(11);
      doc.text("Daily Attendance Detail", margin, y);
      y += 5;
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [["Date", "Employee", "Sign In", "Status", "Sign Off", "Work (h)", "Active (h)", "Idle (h)", "Overtime (h)", "Sessions"]],
        body: attendanceData.map((r) => [
          format(new Date(r.date), "MMM d, yyyy"),
          r.user,
          r.signIn ? format(new Date(r.signIn), "HH:mm:ss") : "—",
          r.lateMinutes !== null ? (r.lateMinutes > 0 ? `Late (${r.lateMinutes}m)` : "On Time") : "—",
          r.signOff ? format(new Date(r.signOff), "HH:mm:ss") : "—",
          r.totalWorkHours.toFixed(1),
          r.activeHours.toFixed(1),
          r.idleHours.toFixed(1),
          r.overtimeHours > 0 ? r.overtimeHours.toFixed(1) : "—",
          String(r.sessions),
        ]),
        styles: { fontSize: 7, cellPadding: 1.5 },
        headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        alternateRowStyles: { fillColor: [245, 247, 250] },
      });

      doc.save(`attendance-report-${format(new Date(), "yyyy-MM-dd")}.pdf`);
      toast.success("PDF downloaded!");
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate PDF");
    }
  };

  const formatHours = (h: number) => {
    if (h === 0) return "—";
    const hrs = Math.floor(h);
    const mins = Math.round((h - hrs) * 60);
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  };

  return (
    <AppLayout title="Attendance Report">
      <div className="space-y-6 p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Clock className="h-6 w-6 text-primary" />
              Attendance Report
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Daily sign-in/sign-off times, work hours, idle time and overtime per employee
            </p>
          </div>
          <Button onClick={handleExportPDF} className="gap-2" disabled={attendanceData.length === 0}>
            <Download className="h-4 w-4" />
            Export PDF
          </Button>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 p-3">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
                <CalendarIcon className="h-3.5 w-3.5" />
                {dateRange?.from && dateRange?.to
                  ? `${format(dateRange.from, "MMM d")} — ${format(dateRange.to, "MMM d, yyyy")}`
                  : "Pick date range"}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="range"
                selected={dateRange}
                onSelect={setDateRange}
                numberOfMonths={2}
                className="pointer-events-auto p-3"
              />
            </PopoverContent>
          </Popover>

          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Quick:</span>
            {[
              { label: "Today", days: 0 },
              { label: "7d", days: 6 },
              { label: "14d", days: 13 },
              { label: "30d", days: 29 },
            ].map((p) => (
              <Button
                key={p.label}
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[10px]"
                onClick={() => setDateRange({ from: subDays(new Date(), p.days), to: new Date() })}
              >
                {p.label}
              </Button>
            ))}
          </div>

          <Select value={filterUser} onValueChange={setFilterUser}>
            <SelectTrigger className="h-8 w-[160px] text-xs">
              <Users className="mr-1 h-3 w-3" />
              <SelectValue placeholder="All Users" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Users</SelectItem>
              {uniqueUsers.map((u) => (
                <SelectItem key={u} value={u}>{u}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={filterDevice} onValueChange={setFilterDevice}>
            <SelectTrigger className="h-8 w-[180px] text-xs">
              <SelectValue placeholder="All Devices" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Devices</SelectItem>
              {uniqueDevices.map((d) => (
                <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Users className="h-4 w-4" />
              <span className="text-xs">Employees</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{summary.uniqueEmployees}</p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Timer className="h-4 w-4" />
              <span className="text-xs">Total Work</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{formatHours(summary.totalWork)}</p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-primary">
              <TrendingUp className="h-4 w-4" />
              <span className="text-xs">Avg/Day</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{formatHours(summary.avgWork)}</p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Coffee className="h-4 w-4" />
              <span className="text-xs">Total Idle</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{formatHours(summary.totalIdle)}</p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4" />
              <span className="text-xs">Overtime</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{formatHours(summary.totalOvertime)}</p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-orange-500">
              <Clock className="h-4 w-4" />
              <span className="text-xs">Late Arrivals</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-foreground">{summary.lateArrivals}</p>
          </div>
        </div>

        {/* Attendance Table */}
        <div className="rounded-lg border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold text-foreground">
              Daily Attendance ({attendanceData.length} records)
            </h2>
          </div>
          <div className="overflow-auto max-h-[500px]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">Date</TableHead>
                  <TableHead className="text-xs">Employee</TableHead>
                  <TableHead className="text-xs">Sign In</TableHead>
                  <TableHead className="text-xs">Sign Off</TableHead>
                  <TableHead className="text-xs text-right">Work</TableHead>
                  <TableHead className="text-xs text-right">Active</TableHead>
                  <TableHead className="text-xs text-right">Idle</TableHead>
                  <TableHead className="text-xs text-right">Overtime</TableHead>
                  <TableHead className="text-xs text-center">Sessions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                      Loading…
                    </TableCell>
                  </TableRow>
                ) : attendanceData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                      No attendance data for this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  <TooltipProvider>
                    {attendanceData.map((row, idx) => (
                      <TableRow key={`${row.user}-${row.date}-${idx}`}>
                        <TableCell className="text-xs font-medium">{format(new Date(row.date), "MMM d, yyyy")}</TableCell>
                        <TableCell className="text-xs">{row.user}</TableCell>
                        <TableCell className="text-xs font-mono">
                          {row.signIn ? (
                            <span className="inline-flex items-center gap-1.5">
                              {format(new Date(row.signIn), "HH:mm:ss")}
                              {row.lateMinutes !== null && row.lateMinutes > 0 && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Badge variant="outline" className="text-[9px] px-1 py-0 border-orange-400 text-orange-500 bg-orange-500/10 cursor-default">
                                      Late {row.lateMinutes}m
                                    </Badge>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>Signed in {row.lateMinutes} min after shift start</p>
                                  </TooltipContent>
                                </Tooltip>
                              )}
                              {row.lateMinutes === 0 && (
                                <Badge variant="outline" className="text-[9px] px-1 py-0 border-green-400 text-green-500 bg-green-500/10">
                                  On Time
                                </Badge>
                              )}
                            </span>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {row.signOff ? (
                            <>
                              {format(new Date(row.signOff), "HH:mm:ss")}
                              {row.signOff && row.signIn && format(new Date(row.signOff), "yyyy-MM-dd") !== row.date && (
                                <span className="ml-1 text-[9px] text-muted-foreground">+{Math.ceil((new Date(row.signOff).getTime() - new Date(row.date).getTime()) / 86400000 - 1)}d</span>
                              )}
                            </>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-right font-medium">{formatHours(row.totalWorkHours)}</TableCell>
                        <TableCell className="text-xs text-right text-primary">{formatHours(row.activeHours)}</TableCell>
                        <TableCell className="text-xs text-right text-muted-foreground">{formatHours(row.idleHours)}</TableCell>
                        <TableCell className="text-xs text-right">
                          {row.overtimeHours > 0 ? (
                            <Badge variant="destructive" className="text-[10px] px-1.5">
                              +{formatHours(row.overtimeHours)}
                            </Badge>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-center">{row.sessions}</TableCell>
                      </TableRow>
                    ))}
                  </TooltipProvider>
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      </div>
    </AppLayout>
  );
};

export default AttendancePage;
