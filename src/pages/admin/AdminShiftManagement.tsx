import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Shield, Plus, Trash2, Pencil, Clock, Building2, Loader2, CalendarDays, ArrowLeft,
} from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";

const ALL_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

interface Department {
  id: string;
  company_id: string;
  name: string;
  created_at: string;
}

interface Shift {
  id: string;
  company_id: string;
  department_id: string;
  shift_name: string;
  start_time: string;
  end_time: string;
  working_days: string[];
  created_at: string;
  updated_at: string;
}

function useDepartments() {
  return useQuery({
    queryKey: ["departments"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("departments")
        .select("*")
        .order("name");
      if (error) throw error;
      return data as Department[];
    },
  });
}

function useShifts() {
  return useQuery({
    queryKey: ["shifts"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shifts")
        .select("*")
        .order("shift_name");
      if (error) throw error;
      return data as Shift[];
    },
  });
}

function formatTime12(time24: string): string {
  const [h, m] = time24.split(":");
  const hour = parseInt(h);
  const ampm = hour >= 12 ? "PM" : "AM";
  const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${h12}:${m} ${ampm}`;
}

export default function AdminShiftManagement() {
  const { roles, profile } = useAuth();
  const isAdmin = roles.includes("admin");
  const qc = useQueryClient();
  const companyId = profile?.company_id;

  const { data: departments, isLoading: deptLoading } = useDepartments();
  const { data: shifts, isLoading: shiftLoading } = useShifts();

  // Department state
  const [deptDialogOpen, setDeptDialogOpen] = useState(false);
  const [editDept, setEditDept] = useState<Department | null>(null);
  const [deptName, setDeptName] = useState("");
  const [deleteDeptId, setDeleteDeptId] = useState<string | null>(null);

  // Shift state
  const [shiftDialogOpen, setShiftDialogOpen] = useState(false);
  const [editShift, setEditShift] = useState<Shift | null>(null);
  const [shiftName, setShiftName] = useState("");
  const [shiftDeptId, setShiftDeptId] = useState("");
  const [shiftStart, setShiftStart] = useState("09:00");
  const [shiftEnd, setShiftEnd] = useState("17:00");
  const [shiftDays, setShiftDays] = useState<string[]>(["Mon", "Tue", "Wed", "Thu", "Fri"]);
  const [deleteShiftId, setDeleteShiftId] = useState<string | null>(null);

  // Filter
  const [filterDept, setFilterDept] = useState("all");

  // Department CRUD
  const saveDept = useMutation({
    mutationFn: async () => {
      if (!companyId) throw new Error("No company");
      if (editDept) {
        const { error } = await supabase.from("departments").update({ name: deptName.trim() }).eq("id", editDept.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("departments").insert({ company_id: companyId, name: deptName.trim() });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(editDept ? "Department updated" : "Department created");
      qc.invalidateQueries({ queryKey: ["departments"] });
      setDeptDialogOpen(false);
      setEditDept(null);
      setDeptName("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const { confirm, dialog } = useConfirmChange();
  const deleteDept = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const { error } = await withReason(supabase.from("departments").delete().eq("id", id), reason);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Department deleted");
      qc.invalidateQueries({ queryKey: ["departments"] });
      qc.invalidateQueries({ queryKey: ["shifts"] });
      setDeleteDeptId(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Shift CRUD
  const saveShift = useMutation({
    mutationFn: async () => {
      if (!companyId) throw new Error("No company");
      const payload = {
        company_id: companyId,
        department_id: shiftDeptId,
        shift_name: shiftName.trim(),
        start_time: shiftStart,
        end_time: shiftEnd,
        working_days: shiftDays,
      };
      if (editShift) {
        const { error } = await supabase.from("shifts").update(payload).eq("id", editShift.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("shifts").insert(payload);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(editShift ? "Shift updated" : "Shift created");
      qc.invalidateQueries({ queryKey: ["shifts"] });
      closeShiftDialog();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteShift = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("shifts").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Shift deleted");
      qc.invalidateQueries({ queryKey: ["shifts"] });
      setDeleteShiftId(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openEditDept = (dept: Department) => {
    setEditDept(dept);
    setDeptName(dept.name);
    setDeptDialogOpen(true);
  };

  const openNewDept = () => {
    setEditDept(null);
    setDeptName("");
    setDeptDialogOpen(true);
  };

  const openEditShift = (shift: Shift) => {
    setEditShift(shift);
    setShiftName(shift.shift_name);
    setShiftDeptId(shift.department_id);
    setShiftStart(shift.start_time.slice(0, 5));
    setShiftEnd(shift.end_time.slice(0, 5));
    setShiftDays(shift.working_days);
    setShiftDialogOpen(true);
  };

  const openNewShift = () => {
    setEditShift(null);
    setShiftName("");
    setShiftDeptId(departments?.[0]?.id ?? "");
    setShiftStart("09:00");
    setShiftEnd("17:00");
    setShiftDays(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    setShiftDialogOpen(true);
  };

  const closeShiftDialog = () => {
    setShiftDialogOpen(false);
    setEditShift(null);
  };

  const toggleDay = (day: string) => {
    setShiftDays((prev) => prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]);
  };

  const filteredShifts = useMemo(() => {
    if (!shifts) return [];
    if (filterDept === "all") return shifts;
    return shifts.filter((s) => s.department_id === filterDept);
  }, [shifts, filterDept]);

  const deptMap = useMemo(() => {
    const map: Record<string, string> = {};
    (departments ?? []).forEach((d) => { map[d.id] = d.name; });
    return map;
  }, [departments]);

  if (!isAdmin) {
    return (
      <AppLayout title="Shift Management" subtitle="Manage department shifts">
        {dialog}
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-card">
          <Shield className="h-12 w-12 text-muted-foreground/30 mx-auto mb-4" />
          <h2 className="text-lg font-semibold text-foreground">Access Denied</h2>
          <p className="mt-2 text-sm text-muted-foreground">Admin privileges required.</p>
        </div>
      </AppLayout>
    );
  }

  const isLoading = deptLoading || shiftLoading;

  return (
    <AppLayout title="Shift Management" subtitle="Manage department work schedules">
      <div className="space-y-6 max-w-5xl">
        {/* Back nav */}
        <Link to="/admin" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Admin
        </Link>
        <div role="note" className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">
          Time &amp; Attendance uses <Link to="/admin/schedules" className="font-medium underline">Work Schedules</Link>, which add breaks,
          tolerances, holidays and per-employee schedules. Shifts that existed on 1 December 2026 were copied there; changes made on this
          page are not used for attendance.
        </div>

        {/* ── Departments Section ── */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">Departments</h2>
              <Badge variant="secondary" className="text-[10px]">{departments?.length ?? 0}</Badge>
            </div>
            <Button size="sm" onClick={openNewDept}>
              <Plus className="h-4 w-4 mr-1" /> Add Department
            </Button>
          </div>

          {isLoading ? (
            <div className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (departments ?? []).length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-8 text-center">
              <Building2 className="h-8 w-8 text-muted-foreground/30 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No departments yet. Create one to start adding shifts.</p>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(departments ?? []).map((dept) => {
                const shiftCount = (shifts ?? []).filter((s) => s.department_id === dept.id).length;
                return (
                  <div key={dept.id} className="group bg-card border border-border rounded-lg px-3 py-2 flex items-center gap-2.5 hover:border-primary/30 transition-colors">
                    <span className="text-sm font-medium text-foreground">{dept.name}</span>
                    <Badge variant="outline" className="text-[10px]">{shiftCount} shift{shiftCount !== 1 ? "s" : ""}</Badge>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button onClick={() => openEditDept(dept)} className="text-muted-foreground hover:text-foreground">
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button onClick={() => setDeleteDeptId(dept.id)} className="text-muted-foreground hover:text-destructive">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ── Shifts Section ── */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">Shifts</h2>
              <Badge variant="secondary" className="text-[10px]">{filteredShifts.length}</Badge>
            </div>
            <div className="flex items-center gap-2">
              <Select value={filterDept} onValueChange={setFilterDept}>
                <SelectTrigger className="w-[180px] h-8 text-xs">
                  <SelectValue placeholder="Filter by department" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Departments</SelectItem>
                  {(departments ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" onClick={openNewShift} disabled={!departments?.length}>
                <Plus className="h-4 w-4 mr-1" /> Add Shift
              </Button>
            </div>
          </div>

          {filteredShifts.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-8 text-center">
              <CalendarDays className="h-8 w-8 text-muted-foreground/30 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">
                {(departments ?? []).length === 0
                  ? "Create a department first to add shifts."
                  : "No shifts configured yet."}
              </p>
            </div>
          ) : (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Shift Name</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Start</TableHead>
                    <TableHead>End</TableHead>
                    <TableHead>Working Days</TableHead>
                    <TableHead className="w-20">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredShifts.map((shift) => (
                    <TableRow key={shift.id}>
                      <TableCell className="font-medium text-foreground">{shift.shift_name}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">{deptMap[shift.department_id] ?? "—"}</Badge>
                      </TableCell>
                      <TableCell className="text-xs font-mono">{formatTime12(shift.start_time)}</TableCell>
                      <TableCell className="text-xs font-mono">{formatTime12(shift.end_time)}</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          {ALL_DAYS.map((day) => (
                            <span
                              key={day}
                              className={cn(
                                "text-[9px] font-semibold w-6 h-5 rounded flex items-center justify-center",
                                shift.working_days.includes(day)
                                  ? "bg-primary/15 text-primary"
                                  : "bg-muted text-muted-foreground/40"
                              )}
                            >
                              {day.slice(0, 2)}
                            </span>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <button onClick={() => openEditShift(shift)} className="p-1 text-muted-foreground hover:text-foreground">
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button onClick={() => setDeleteShiftId(shift.id)} className="p-1 text-muted-foreground hover:text-destructive">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>

      {/* ── Department Dialog ── */}
      <Dialog open={deptDialogOpen} onOpenChange={setDeptDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editDept ? "Edit Department" : "New Department"}</DialogTitle>
            <DialogDescription>
              {editDept ? "Update the department name." : "Add a new department to your organization."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Department Name</Label>
              <Input value={deptName} onChange={(e) => setDeptName(e.target.value)} placeholder="e.g. Engineering" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeptDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => saveDept.mutate()} disabled={!deptName.trim() || saveDept.isPending}>
              {saveDept.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              {editDept ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Shift Dialog ── */}
      <Dialog open={shiftDialogOpen} onOpenChange={(v) => { if (!v) closeShiftDialog(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editShift ? "Edit Shift" : "New Shift"}</DialogTitle>
            <DialogDescription>
              {editShift ? "Update shift schedule." : "Define a new shift for a department."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Shift Name</Label>
              <Input value={shiftName} onChange={(e) => setShiftName(e.target.value)} placeholder="e.g. Morning Shift" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Department</Label>
              <Select value={shiftDeptId} onValueChange={setShiftDeptId}>
                <SelectTrigger><SelectValue placeholder="Select department" /></SelectTrigger>
                <SelectContent>
                  {(departments ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Start Time</Label>
                <Input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">End Time</Label>
                <Input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Working Days</Label>
              <div className="flex gap-1.5">
                {ALL_DAYS.map((day) => (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    className={cn(
                      "w-9 h-8 rounded-md text-xs font-medium transition-all border",
                      shiftDays.includes(day)
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-muted text-muted-foreground border-transparent hover:bg-accent"
                    )}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeShiftDialog}>Cancel</Button>
            <Button
              onClick={() => saveShift.mutate()}
              disabled={!shiftName.trim() || !shiftDeptId || shiftDays.length === 0 || saveShift.isPending}
            >
              {saveShift.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              {editShift ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Delete Department Confirm ── */}
      <AlertDialog open={!!deleteDeptId} onOpenChange={() => setDeleteDeptId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Department?</AlertDialogTitle>
            <AlertDialogDescription>
              This will also delete all shifts in this department. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!deleteDeptId) return;
                const reason = await confirm({
                  title: "Delete this department?", actionLabel: "Delete department", destructive: true,
                  consequences: ["Its employees lose their department and its sub-departments move to the top level.", "Roles scoped to it are removed."],
                });
                if (reason !== null) deleteDept.mutate({ id: deleteDeptId, reason });
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Delete Shift Confirm ── */}
      <AlertDialog open={!!deleteShiftId} onOpenChange={() => setDeleteShiftId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Shift?</AlertDialogTitle>
            <AlertDialogDescription>
              This shift will be permanently removed. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteShiftId && deleteShift.mutate(deleteShiftId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
}
