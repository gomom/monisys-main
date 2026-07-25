import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, Navigate } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { useBranding } from "@/hooks/useBranding";
import Index from "./pages/Index";
import UsersPage from "./pages/UsersPage";
import DevicesPage from "./pages/DevicesPage";
import ActivityPage from "./pages/ActivityPage";
import ScreenshotsPage from "./pages/ScreenshotsPage";
import StorageActivityPage from "./pages/StorageActivityPage";
import StorageMonitoringPage from "./pages/StorageMonitoringPage";
import AlertsPage from "./pages/AlertsPage";
import ProductivityPage from "./pages/ProductivityPage";
import SettingsPage from "./pages/SettingsPage";
import ReportsPage from "./pages/ReportsPage";
import DocsPage from "./pages/DocsPage";
import LoginPage from "./pages/LoginPage";
import SignupPage from "./pages/SignupPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import SetupWizardPage from "./pages/SetupWizardPage";
import SessionsPage from "./pages/SessionsPage";
import UsbActivityPage from "./pages/UsbActivityPage";
import AppMonitoringPage from "./pages/AppMonitoringPage";
import AgentHealthPage from "./pages/AgentHealthPage";
import SoftwareInstallsPage from "./pages/SoftwareInstallsPage";
import NotFound from "./pages/NotFound";
import AttendancePage from "./pages/AttendancePage";

// Admin sub-pages
import AdminPanel from "./pages/admin/AdminPanel";
import AdminCompanies from "./pages/admin/AdminCompanies";
import AdminUsers from "./pages/admin/AdminUsers";
import AdminInvitations from "./pages/admin/AdminInvitations";
import AdminAlertRules from "./pages/admin/AdminAlertRules";
import AdminAppRules from "./pages/admin/AdminAppRules";
import AdminApiDocs from "./pages/admin/AdminApiDocs";
import AdminSystemOverview from "./pages/admin/AdminSystemOverview";
import AdminShiftManagement from "./pages/admin/AdminShiftManagement";
import AdminRoleAssignments from "./pages/admin/AdminRoleAssignments";
import AdminLicenses from "./pages/admin/AdminLicenses";
import AdminBranding from "./pages/admin/AdminBranding";
import PendingApprovalPage from "./pages/PendingApprovalPage";
import PricingPage from "./pages/PricingPage";
import LicenseExpiredPage from "./pages/LicenseExpiredPage";

const queryClient = new QueryClient();

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, profile, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace />;
  // Wait for profile to load before making routing decisions
  if (!profile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }
  if (profile.status === "pending") return <PendingApprovalPage status="pending" />;
  if (profile.status === "denied") return <PendingApprovalPage status="denied" />;
  if (profile.status === "suspended") return <PendingApprovalPage status="denied" />;
  if (!profile.company_id) return <Navigate to="/setup" replace />;
  return <>{children}</>;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { roles, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }
  if (!roles.includes("admin")) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) return null;
  if (session) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function BrandingLoader({ children }: { children: React.ReactNode }) {
  useBranding();
  return <>{children}</>;
}

const AppRoutes = () => (
  <Routes>
    <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
    <Route path="/signup" element={<PublicRoute><SignupPage /></PublicRoute>} />
    <Route path="/forgot-password" element={<PublicRoute><ForgotPasswordPage /></PublicRoute>} />
    <Route path="/reset-password" element={<ResetPasswordPage />} />
    <Route path="/setup" element={<SetupWizardPage />} />
    <Route path="/" element={<ProtectedRoute><Index /></ProtectedRoute>} />
    <Route path="/sessions" element={<ProtectedRoute><SessionsPage /></ProtectedRoute>} />
    <Route path="/users" element={<ProtectedRoute><UsersPage /></ProtectedRoute>} />
    <Route path="/devices" element={<ProtectedRoute><DevicesPage /></ProtectedRoute>} />
    <Route path="/activity" element={<ProtectedRoute><ActivityPage /></ProtectedRoute>} />
    <Route path="/storage-activity" element={<ProtectedRoute><StorageActivityPage /></ProtectedRoute>} />
    <Route path="/storage-monitoring" element={<ProtectedRoute><StorageMonitoringPage /></ProtectedRoute>} />
    <Route path="/usb-activity" element={<ProtectedRoute><UsbActivityPage /></ProtectedRoute>} />
    <Route path="/screenshots" element={<ProtectedRoute><ScreenshotsPage /></ProtectedRoute>} />
    <Route path="/app-monitoring" element={<ProtectedRoute><AppMonitoringPage /></ProtectedRoute>} />
    <Route path="/alerts" element={<ProtectedRoute><AlertsPage /></ProtectedRoute>} />
    <Route path="/productivity" element={<ProtectedRoute><ProductivityPage /></ProtectedRoute>} />
    <Route path="/reports" element={<ProtectedRoute><ReportsPage /></ProtectedRoute>} />
    <Route path="/attendance" element={<ProtectedRoute><AttendancePage /></ProtectedRoute>} />
    <Route path="/docs" element={<ProtectedRoute><DocsPage /></ProtectedRoute>} />
    <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
    <Route path="/agent-health" element={<ProtectedRoute><AgentHealthPage /></ProtectedRoute>} />
    <Route path="/software-installs" element={<ProtectedRoute><SoftwareInstallsPage /></ProtectedRoute>} />
    {/* Admin routes — require admin role */}
    <Route path="/admin" element={<ProtectedRoute><AdminRoute><AdminPanel /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/companies" element={<ProtectedRoute><AdminRoute><AdminCompanies /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/users" element={<ProtectedRoute><AdminRoute><AdminUsers /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/invitations" element={<ProtectedRoute><AdminRoute><AdminInvitations /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/alert-rules" element={<ProtectedRoute><AdminRoute><AdminAlertRules /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/app-rules" element={<ProtectedRoute><AdminRoute><AdminAppRules /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/api-docs" element={<ProtectedRoute><AdminRoute><AdminApiDocs /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/system" element={<ProtectedRoute><AdminRoute><AdminSystemOverview /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/shifts" element={<ProtectedRoute><AdminRoute><AdminShiftManagement /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/role-assignments" element={<ProtectedRoute><AdminRoute><AdminRoleAssignments /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/licenses" element={<ProtectedRoute><AdminRoute><AdminLicenses /></AdminRoute></ProtectedRoute>} />
    <Route path="/admin/branding" element={<ProtectedRoute><AdminRoute><AdminBranding /></AdminRoute></ProtectedRoute>} />
    <Route path="/pricing" element={<PricingPage />} />
    <Route path="/license-expired" element={<LicenseExpiredPage />} />
    <Route path="*" element={<NotFound />} />
  </Routes>
);

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <AuthProvider>
            <BrandingLoader>
              <AppRoutes />
            </BrandingLoader>
          </AuthProvider>
        </BrowserRouter>
      </TooltipProvider>
    </ThemeProvider>
  </QueryClientProvider>
);

export default App;
