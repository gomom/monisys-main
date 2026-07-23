import { AppLayout } from "@/components/layout/AppLayout";
import { useProfiles } from "@/hooks/useSupabaseData";
import { Input } from "@/components/ui/input";
import { Search, Users as UsersIcon, Loader2 } from "lucide-react";
import { useState } from "react";

const UsersPage = () => {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const { data: profiles, isLoading } = useProfiles();

  const allProfiles = profiles ?? [];

  const filtered = allProfiles.filter((p) => {
    const matchSearch =
      (p.username ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (p.email ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (p.department ?? "").toLowerCase().includes(search.toLowerCase());
    return matchSearch;
  });

  return (
    <AppLayout title="Users" subtitle="Monitor all users across companies">
      <div className="space-y-4">
        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: "Total Users", value: allProfiles.length, color: "text-foreground" },
            { label: "With Email", value: allProfiles.filter((p) => p.email).length, color: "text-primary" },
            { label: "Has Department", value: allProfiles.filter((p) => p.department).length, color: "text-success" },
            { label: "No Department", value: allProfiles.filter((p) => !p.department).length, color: "text-muted-foreground" },
          ].map((s) => (
            <div key={s.label} className="bg-card border border-border rounded-xl p-3 shadow-card">
              <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </div>
          ))}
        </div>

        {/* Filter bar + Table */}
        <div className="bg-card border border-border rounded-xl shadow-card overflow-hidden">
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 p-4 border-b border-border">
            <div className="relative flex-1 w-full">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search users..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-8 text-xs bg-muted border-0"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            {isLoading ? (
              <div className="p-8 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground mx-auto" />
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center py-16 text-muted-foreground">
                <UsersIcon className="h-10 w-10 opacity-20 mb-3" />
                <p className="text-sm">
                  {allProfiles.length === 0
                    ? "No users yet — invite users from the Admin Panel"
                    : "No users match your search"}
                </p>
              </div>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {["User", "Email", "Department", "Joined"].map((h) => (
                      <th
                        key={h}
                        className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-4 py-2.5 whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((p) => (
                    <tr
                      key={p.id}
                      className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div className="h-8 w-8 rounded-full bg-secondary flex items-center justify-center text-xs font-bold text-foreground shrink-0">
                            {(p.username || "?")
                              .split(" ")
                              .map((n: string) => n[0])
                              .join("")
                              .slice(0, 2)
                              .toUpperCase()}
                          </div>
                          <p className="text-xs font-medium text-foreground">
                            {p.username || "Unnamed"}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs text-muted-foreground">
                          {p.email || "—"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs text-muted-foreground">
                          {p.department || "—"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs text-muted-foreground font-mono">
                          {new Date(p.created_at).toLocaleDateString()}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </AppLayout>
  );
};

export default UsersPage;
