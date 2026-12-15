import { AppLayout } from "@/components/layout/AppLayout";
import { StatCard } from "@/components/dashboard/StatCard";
import { ActivityFeed } from "@/components/dashboard/ActivityFeed";
import { TopAppsChart } from "@/components/dashboard/TopAppsChart";
import { OnlineUsersWidget } from "@/components/dashboard/OnlineUsersWidget";
import { ProductivityChart } from "@/components/dashboard/ProductivityChart";
import { AlertsWidget } from "@/components/dashboard/AlertsWidget";
import { Users, Monitor, Activity, AlertTriangle } from "lucide-react";
import { useDashboardStats } from "@/hooks/useSupabaseData";

const Dashboard = () => {
  const { data: stats } = useDashboardStats();

  return (
    <AppLayout title="Overview (classic)" subtitle="Devices, alerts and the live activity feed">
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            title="Online Devices"
            value={stats?.onlineDevices ?? 0}
            change={`${stats?.totalDevices ?? 0} total`}
            changeType="neutral"
            icon={Users}
          />
          <StatCard
            title="Total Devices"
            value={stats?.totalDevices ?? 0}
            change={`${(stats?.totalDevices ?? 0) - (stats?.onlineDevices ?? 0)} offline`}
            changeType="neutral"
            icon={Monitor}
            iconColor="bg-success/10 text-success"
          />
          <StatCard
            title="Avg. Productivity"
            value="—"
            change="Connect agents to track"
            changeType="neutral"
            icon={Activity}
            iconColor="bg-chart-4/10 text-chart-4"
          />
          <StatCard
            title="Active Alerts"
            value={stats?.activeAlerts ?? 0}
            change={stats?.criticalAlerts ? `${stats.criticalAlerts} critical` : "No critical alerts"}
            changeType={stats?.criticalAlerts ? "negative" : "positive"}
            icon={AlertTriangle}
            iconColor="bg-warning/10 text-warning"
          />
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <ProductivityChart />
          <TopAppsChart />
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-1">
            <OnlineUsersWidget />
          </div>
          <div className="lg:col-span-1">
            <ActivityFeed />
          </div>
          <div className="lg:col-span-1">
            <AlertsWidget />
          </div>
        </div>
      </div>
    </AppLayout>
  );
};

export default Dashboard;
