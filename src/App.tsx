import { lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, Navigate, useLocation } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { useBranding } from "@/hooks/useBranding";
import { useLicense } from "@/hooks/useLicense";
import { FeatureRoute } from "@/components/license/FeatureRoute";
import { isPlanFeatureEnabled, type FeatureKey } from "@/lib/license-config";
import { roleRedirect } from "@/lib/roles";
import { applyUiVersionFromUrl, useUiVersion } from "@/enterprise/uiVersion";
import { RouteErrorBoundary } from "@/components/ErrorBoundary";
import NotFound from "./pages/NotFound";

import PendingApprovalPage from "./pages/PendingApprovalPage";

// Route pages are code-split; each loads on first navigation.
const Index = lazy(() => import("./pages/Index"));
const UsersPage = lazy(() => import("./pages/UsersPage"));
const DevicesPage = lazy(() => import("./pages/DevicesPage"));
const ActivityPage = lazy(() => import("./pages/ActivityPage"));
const ScreenshotsPage = lazy(() => import("./pages/ScreenshotsPage"));
const StorageActivityPage = lazy(() => import("./pages/StorageActivityPage"));
const StorageMonitoringPage = lazy(() => import("./pages/StorageMonitoringPage"));
const AlertsPage = lazy(() => import("./pages/AlertsPage"));
const ReportsPage = lazy(() => import("./pages/ReportsPage"));
const DocsPage = lazy(() => import("./pages/DocsPage"));
const LoginPage = lazy(() => import("./pages/LoginPage"));
const SignupPage = lazy(() => import("./pages/SignupPage"));
const ForgotPasswordPage = lazy(() => import("./pages/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("./pages/ResetPasswordPage"));
const SetupWizardPage = lazy(() => import("./pages/SetupWizardPage"));
const SessionsPage = lazy(() => import("./pages/SessionsPage"));
const UsbActivityPage = lazy(() => import("./pages/UsbActivityPage"));
const AdminPanel = lazy(() => import("./pages/admin/AdminPanel"));
const AdminCompanies = lazy(() => import("./pages/admin/AdminCompanies"));
const AdminUsers = lazy(() => import("./pages/admin/AdminUsers"));
const AdminInvitations = lazy(() => import("./pages/admin/AdminInvitations"));
const AdminAppRules = lazy(() => import("./pages/admin/AdminAppRules"));
const AdminApiDocs = lazy(() => import("./pages/admin/AdminApiDocs"));
const AdminSystemOverview = lazy(() => import("./pages/admin/AdminSystemOverview"));
const AdminShiftManagement = lazy(() => import("./pages/admin/AdminShiftManagement"));
const AdminRoleAssignments = lazy(() => import("./pages/admin/AdminRoleAssignments"));
const AdminLicenses = lazy(() => import("./pages/admin/AdminLicenses"));
const AdminBranding = lazy(() => import("./pages/admin/AdminBranding"));
const TimelinePage = lazy(() => import("./pages/TimelinePage"));
const AdminActivityRules = lazy(() => import("./pages/admin/AdminActivityRules"));
const AdminOrganization = lazy(() => import("./pages/admin/AdminOrganization"));
const WorkforcePage = lazy(() => import("./pages/WorkforcePage"));
const AttendancePage = lazy(() => import("./pages/AttendancePage"));
const EventsPage = lazy(() => import("./pages/EventsPage"));
const ProductivityAnalysisPage = lazy(() => import("./pages/ProductivityAnalysisPage"));
const AppsWebsitesPage = lazy(() => import("./pages/AppsWebsitesPage"));
const ActivityHistoryPage = lazy(() => import("./pages/ActivityHistoryPage"));
const AdminEventRules = lazy(() => import("./pages/admin/AdminEventRules"));
const AdminWorkSchedules = lazy(() => import("./pages/admin/AdminWorkSchedules"));
const AdminReportDistribution = lazy(() => import("./pages/admin/AdminReportDistribution"));
const AdminSystemStatus = lazy(() => import("./pages/admin/AdminSystemStatus"));
const MyActivityPage = lazy(() => import("./pages/MyActivityPage"));
const AdminMailServer = lazy(() => import("./pages/admin/AdminMailServer"));
const AdminSecurity = lazy(() => import("./pages/admin/AdminSecurity"));
const AdminServerAddress = lazy(() => import("./pages/admin/AdminServerAddress"));
const AdminSettingsHistory = lazy(() => import("./pages/admin/AdminSettingsHistory"));
const LiveMonitoringPage = lazy(() => import("./pages/LiveMonitoringPage"));
const AdminProductivityRatings = lazy(() => import("./pages/admin/AdminProductivityRatings"));
const AdminEvidenceGovernance = lazy(() => import("./pages/admin/AdminEvidenceGovernance"));
const AdminAuditLog = lazy(() => import("./pages/admin/AdminAuditLog"));
const AdminPolicies = lazy(() => import("./pages/admin/AdminPolicies"));
const PricingPage = lazy(() => import("./pages/PricingPage"));
const LicenseExpiredPage = lazy(() => import("./pages/LicenseExpiredPage"));

// The enterprise version (src/enterprise), off unless this browser opted in with ?ui=enterprise.
const EnterpriseDashboardPage = lazy(() => import("./enterprise/pages/DashboardPage"));
const EnterpriseDevicesPage = lazy(() => import("./enterprise/pages/DevicesPage"));
const EnterpriseAlertsPage = lazy(() => import("./enterprise/pages/AlertsPage"));

// Before the router starts, so the choice survives a redirect to the sign-in page.
applyUiVersionFromUrl();

const queryClient = new QueryClient();

function FullPageSpinner() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, profile, roles, loading, accountError, reloadAccount, signOut } = useAuth();
  const license = useLicense();
  const location = useLocation();
  if (loading) {
    return <FullPageSpinner />;
  }
  if (!session) return <Navigate to="/login" replace />;
  // Wait for profile to load before making routing decisions
  if (!profile) {
    if (accountError) {
      return (
        <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
          <p className="text-sm text-destructive">Could not load your account: {accountError}</p>
          <div className="flex gap-4">
            <button className="text-sm text-primary underline" onClick={reloadAccount}>Retry</button>
            <button className="text-sm text-muted-foreground underline" onClick={() => void signOut()}>Sign out</button>
          </div>
        </div>
      );
    }
    return <FullPageSpinner />;
  }
  if (profile.status === "pending") return <PendingApprovalPage status="pending" />;
  if (profile.status === "denied") return <PendingApprovalPage status="denied" />;
  if (profile.status === "suspended") return <PendingApprovalPage status="denied" />;
  if (!profile.company_id) return <Navigate to="/setup" replace />;
  // License gate (fail closed). Platform operators bypass it so they can always reach
  // /admin/licenses; RLS still hides monitoring data unless their own company is licensed.
  if (license.isLoading) return <FullPageSpinner />;
  if (license.error || !license.data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
        <p className="text-sm text-destructive">Could not verify your license: {license.error?.message ?? "unknown error"}</p>
        <button className="text-sm text-primary underline" onClick={() => license.refetch()}>Retry</button>
      </div>
    );
  }
  if (!license.data.isValid && !license.data.isPlatformAdmin) return <LicenseExpiredPage license={license.data} />;
  // Employee-only (or role-less) accounts have the self-monitoring portal; auditors the governance
  // pages. UI convenience only: RLS and the API refuse their access to anything else.
  const redirect = license.data.isPlatformAdmin ? null : roleRedirect(roles, location.pathname);
  if (redirect) return <Navigate to={redirect} replace />;
  return <>{children}</>;
}

/** /admin/licenses: company admins (own license, redeem keys) and platform operators. */
function LicensesRoute({ children }: { children: React.ReactNode }) {
  const { roles } = useAuth();
  const { data: license } = useLicense();
  if (!roles.includes("admin") && !license?.isPlatformAdmin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function HomeRoute() {
  const { data: license } = useLicense();
  return license?.isValid && isPlanFeatureEnabled(license.plan, "Productivity Analytics")
    ? <Versioned current={<WorkforcePage />} enterprise={<EnterpriseDashboardPage />} />
    : <Index />;
}

/** The current page, or its enterprise version when switched on. Goes inside the access guards, never around them. */
function Versioned({ current, enterprise }: { current: React.ReactNode; enterprise: React.ReactNode }) {
  return <>{useUiVersion() === "enterprise" ? enterprise : current}</>;
}

function LegacySettingsRedirect() {
  const { roles } = useAuth();
  return <Navigate to={roles.includes("admin") ? "/admin" : "/admin/evidence"} replace />;
}

function Gated({ feature, children }: { feature: FeatureKey | readonly FeatureKey[]; children: React.ReactNode }) {
  return <ProtectedRoute><FeatureRoute feature={feature}>{children}</FeatureRoute></ProtectedRoute>;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { roles, loading } = useAuth();
  if (loading) {
    return <FullPageSpinner />;
  }
  if (!roles.includes("admin")) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** UI guard for pages open to several roles; the database and functions enforce the same rules. */
function RoleRoute({ allow, children }: { allow: readonly string[]; children: React.ReactNode }) {
  const { roles, loading } = useAuth();
  if (loading) {
    return <FullPageSpinner />;
  }
  if (!roles.some((r) => allow.includes(r))) return <Navigate to="/" replace />;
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
  <Suspense fallback={<FullPageSpinner />}>
    <Routes>
      <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
      <Route path="/signup" element={<PublicRoute><SignupPage /></PublicRoute>} />
      <Route path="/forgot-password" element={<PublicRoute><ForgotPasswordPage /></PublicRoute>} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/setup" element={<SetupWizardPage />} />
      {/* Home: the analytics dashboard; plans without Productivity Analytics keep the classic overview. */}
      <Route path="/" element={<ProtectedRoute><HomeRoute /></ProtectedRoute>} />
      <Route path="/overview" element={<ProtectedRoute><Index /></ProtectedRoute>} />
      <Route path="/sessions" element={<Gated feature="Sessions"><SessionsPage /></Gated>} />
      <Route path="/users" element={<Gated feature="Users"><UsersPage /></Gated>} />
      <Route path="/devices" element={<Gated feature="Devices"><Versioned current={<DevicesPage />} enterprise={<EnterpriseDevicesPage />} /></Gated>} />
      <Route path="/activity" element={<Gated feature="Activity Timeline"><ActivityPage /></Gated>} />
      <Route path="/storage-activity" element={<Gated feature="File Activity"><StorageActivityPage /></Gated>} />
      {/* Configuration is admin-only in the UI and in RLS; monitoring roles read health and events. */}
      <Route path="/storage-monitoring" element={<Gated feature="File Activity"><RoleRoute allow={["admin", "manager", "viewer", "analyst"]}><StorageMonitoringPage /></RoleRoute></Gated>} />
      <Route path="/usb-activity" element={<Gated feature="USB Activity"><UsbActivityPage /></Gated>} />
      <Route path="/screenshots" element={<Gated feature="Screenshots"><ScreenshotsPage /></Gated>} />
      {/* Retired routes, kept as redirects into the consolidated pages. */}
      <Route path="/app-monitoring" element={<Navigate to="/apps-websites?view=live" replace />} />
      <Route path="/alerts" element={<Gated feature="Alerts"><Versioned current={<AlertsPage />} enterprise={<EnterpriseAlertsPage />} /></Gated>} />
      <Route path="/productivity" element={<Navigate to="/productivity-analysis?view=breakdown" replace />} />
      <Route path="/workforce" element={<Gated feature="Productivity Analytics"><WorkforcePage /></Gated>} />
      <Route path="/live" element={<Gated feature="Productivity Analytics"><LiveMonitoringPage /></Gated>} />
      <Route path="/attendance" element={<Gated feature="Productivity Analytics"><AttendancePage /></Gated>} />
      <Route path="/events" element={<Gated feature="Productivity Analytics"><EventsPage /></Gated>} />
      <Route path="/productivity-analysis" element={<Gated feature="Productivity Analytics"><ProductivityAnalysisPage /></Gated>} />
      <Route path="/apps-websites" element={<Gated feature={["Productivity Analytics", "App & Web Monitoring"]}><AppsWebsitesPage /></Gated>} />
      <Route path="/activity-history" element={<Gated feature="Productivity Analytics"><ActivityHistoryPage /></Gated>} />
      <Route path="/reports" element={<Gated feature="Reports"><ReportsPage /></Gated>} />
      <Route path="/docs" element={<Gated feature="System Overview & Docs"><DocsPage /></Gated>} />
      {/* The old /settings page never saved anything: admins go to the Settings home, managers to the real screenshot settings. */}
      <Route path="/settings" element={<ProtectedRoute><LegacySettingsRedirect /></ProtectedRoute>} />
      <Route path="/me" element={<ProtectedRoute><MyActivityPage /></ProtectedRoute>} />
      {/* Admin routes — require admin role */}
      <Route path="/admin" element={<ProtectedRoute><AdminRoute><AdminPanel /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/companies" element={<ProtectedRoute><AdminRoute><AdminCompanies /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/users" element={<ProtectedRoute><AdminRoute><AdminUsers /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/invitations" element={<ProtectedRoute><AdminRoute><AdminInvitations /></AdminRoute></ProtectedRoute>} />
      {/* The old Alert Rules page never saved anything; Event Rules (K4) replaces it. */}
      <Route path="/admin/alert-rules" element={<Navigate to="/admin/event-rules" replace />} />
      <Route path="/admin/app-rules" element={<ProtectedRoute><AdminRoute><AdminAppRules /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/api-docs" element={<ProtectedRoute><AdminRoute><AdminApiDocs /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/system" element={<ProtectedRoute><AdminRoute><FeatureRoute feature="System Overview & Docs"><AdminSystemOverview /></FeatureRoute></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/shifts" element={<ProtectedRoute><AdminRoute><AdminShiftManagement /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/role-assignments" element={<ProtectedRoute><AdminRoute><AdminRoleAssignments /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/licenses" element={<ProtectedRoute><LicensesRoute><AdminLicenses /></LicensesRoute></ProtectedRoute>} />
      <Route path="/admin/branding" element={<ProtectedRoute><AdminRoute><AdminBranding /></AdminRoute></ProtectedRoute>} />
      <Route path="/timeline" element={<Gated feature="Activity Timeline"><TimelinePage /></Gated>} />
      <Route path="/admin/activity-rules" element={<ProtectedRoute><AdminRoute><AdminActivityRules /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/organization" element={<ProtectedRoute><AdminRoute><AdminOrganization /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/schedules" element={<ProtectedRoute><AdminRoute><AdminWorkSchedules /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/event-rules" element={<ProtectedRoute><AdminRoute><AdminEventRules /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/reports" element={<ProtectedRoute><AdminRoute><AdminReportDistribution /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/mail-server" element={<ProtectedRoute><AdminRoute><AdminMailServer /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/security" element={<ProtectedRoute><AdminRoute><AdminSecurity /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/server-address" element={<ProtectedRoute><AdminRoute><AdminServerAddress /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/settings-history" element={<ProtectedRoute><AdminRoute><AdminSettingsHistory /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/system-status" element={<ProtectedRoute><RoleRoute allow={["admin", "auditor"]}><AdminSystemStatus /></RoleRoute></ProtectedRoute>} />
      <Route path="/admin/productivity-ratings" element={<ProtectedRoute><AdminRoute><AdminProductivityRatings /></AdminRoute></ProtectedRoute>} />
      <Route path="/admin/evidence" element={<ProtectedRoute><RoleRoute allow={["admin", "manager"]}><AdminEvidenceGovernance /></RoleRoute></ProtectedRoute>} />
      <Route path="/admin/audit" element={<ProtectedRoute><RoleRoute allow={["admin", "auditor"]}><AdminAuditLog /></RoleRoute></ProtectedRoute>} />
      <Route path="/admin/policies" element={<ProtectedRoute><RoleRoute allow={["admin", "manager", "analyst", "auditor"]}><AdminPolicies /></RoleRoute></ProtectedRoute>} />
      <Route path="/pricing" element={<PricingPage />} />
      <Route path="/license-expired" element={<LicenseExpiredPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  </Suspense>
);

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <RouteErrorBoundary>
            <AuthProvider>
              <BrandingLoader>
                <AppRoutes />
              </BrandingLoader>
            </AuthProvider>
          </RouteErrorBoundary>
        </BrowserRouter>
      </TooltipProvider>
    </ThemeProvider>
  </QueryClientProvider>
);

export default App;
