// SiteTrack Pro — project DetailView (Phase 6 + VNext Spatial Integration).
//
// Replaces the legacy 5,000-line detail view with a role-gated tab shell.
// The visible tabs are computed from the user's capabilities (resolved
// in the project's org+project context) intersected with the project's
// type. Overview + Team are real; the rest render an honest placeholder
// until their Phase 6 sub-pass.
//
// Spatial integration (VNEXT-005): queries scoped by currentLocationId
// when a location is selected in the spatial hierarchy navigator.
//
// URL: /projects/:id/:tab?  (defaults to overview)
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";

import { useAuth, resolveCapabilities, resolveOrgSegments } from "@/auth";
import { Card, Icon, Spinner, Badge, StatusBadge } from "@/components/ui/atoms";
import { Select } from "@/components/ui/forms";
import { Tabs, tabButtonId, tabPanelId } from "@/components/ui/Tabs";
import { useT } from "@/i18n/I18nProvider";
import { useProject } from "./useProject";
import { usePlanCaps } from "@/auth";
import { useModules, ModuleGate } from "@/modules";
import { useLocationContext } from "@/hooks/useLocationContext";
import { visibleTabs, tabModuleId, DEFAULT_TAB, REAL_TABS, TAB_CATALOG, PARTNER_VIEWER_ALLOWED_TABS, PARTNER_CONTRIBUTOR_ALLOWED_TABS } from "./tabs-config";
import { PartnerScopeProvider } from "./PartnerScopeContext";
import { OverviewTab } from "./tabs/OverviewTab";
import { RequestProjectAccess } from "./RequestProjectAccess";

const TeamTab = lazy(() => import("./tabs/TeamTab").then(m => ({ default: m.TeamTab })));
const PartnersTab = lazy(() => import("./tabs/PartnersTab").then(m => ({ default: m.PartnersTab })));
const MilestonesTab = lazy(() => import("./tabs/MilestonesTab").then(m => ({ default: m.MilestonesTab })));
const TasksTab = lazy(() => import("./tabs/TasksTab").then(m => ({ default: m.TasksTab })));
const UpdatesTab = lazy(() => import("./tabs/UpdatesTab").then(m => ({ default: m.UpdatesTab })));
const IssuesTab = lazy(() => import("./tabs/IssuesTab").then(m => ({ default: m.IssuesTab })));
const MaterialsTab = lazy(() => import("./tabs/MaterialsTab").then(m => ({ default: m.MaterialsTab })));
const SafetyTab = lazy(() => import("./tabs/SafetyTab").then(m => ({ default: m.SafetyTab })));
const InspectionsTab = lazy(() => import("./tabs/InspectionsTab").then(m => ({ default: m.InspectionsTab })));
const PunchTab = lazy(() => import("./tabs/PunchTab").then(m => ({ default: m.PunchTab })));
const AttendanceTab = lazy(() => import("./tabs/AttendanceTab").then(m => ({ default: m.AttendanceTab })));
const POsTab = lazy(() => import("./tabs/POsTab").then(m => ({ default: m.POsTab })));
const InvoicesTab = lazy(() => import("./tabs/InvoicesTab").then(m => ({ default: m.InvoicesTab })));
const BudgetTab = lazy(() => import("./tabs/BudgetTab").then(m => ({ default: m.BudgetTab })));
const RaBillsTab = lazy(() => import("./tabs/RaBillsTab").then(m => ({ default: m.RaBillsTab })));
const LedgerTab = lazy(() => import("./tabs/LedgerTab").then(m => ({ default: m.LedgerTab })));
const DrawingsTab = lazy(() => import("./tabs/DrawingsTab").then(m => ({ default: m.DrawingsTab })));
const DrawingReviewTab = lazy(() => import("./tabs/DrawingReviewTab").then(m => ({ default: m.DrawingReviewTab })));
const RfiTab = lazy(() => import("./tabs/RfiTab").then(m => ({ default: m.RfiTab })));
const ChangeOrdersTab = lazy(() => import("./tabs/ChangeOrdersTab").then(m => ({ default: m.ChangeOrdersTab })));
const EstimateTab = lazy(() => import("./tabs/EstimateTab").then(m => ({ default: m.EstimateTab })));
const MapTab = lazy(() => import("./tabs/MapTab").then(m => ({ default: m.MapTab })));
const BoqTab = lazy(() => import("./tabs/BoqTab").then(m => ({ default: m.BoqTab })));
const LabourTab = lazy(() => import("./tabs/LabourTab").then(m => ({ default: m.LabourTab })));
const ComplianceTab = lazy(() => import("./tabs/ComplianceTab").then(m => ({ default: m.ComplianceTab })));
const FieldOpsTab = lazy(() => import("./tabs/FieldOpsTab").then(m => ({ default: m.FieldOpsTab })));
const GanttTab = lazy(() => import("./tabs/GanttTab").then(m => ({ default: m.GanttTab })));
const ApprovalsTab = lazy(() => import("./tabs/ApprovalsTab").then(m => ({ default: m.ApprovalsTab })));
const MessagesTab = lazy(() => import("./tabs/MessagesTab").then(m => ({ default: m.MessagesTab })));
const PhasesTab = lazy(() => import("./tabs/PhasesTab").then(m => ({ default: m.PhasesTab })));
const TimeTab = lazy(() => import("./tabs/TimeTab").then(m => ({ default: m.TimeTab })));
const DeliverablesTab = lazy(() => import("./tabs/DeliverablesTab").then(m => ({ default: m.DeliverablesTab })));
const ReviewRoundsTab = lazy(() => import("./tabs/ReviewRoundsTab").then(m => ({ default: m.ReviewRoundsTab })));
const UtilizationTab = lazy(() => import("./tabs/UtilizationTab").then(m => ({ default: m.UtilizationTab })));
const BillingTab = lazy(() => import("./tabs/BillingTab").then(m => ({ default: m.BillingTab })));
const FfeTab = lazy(() => import("./tabs/FfeTab").then(m => ({ default: m.FfeTab })));
const StatutoryTab = lazy(() => import("./tabs/StatutoryTab").then(m => ({ default: m.StatutoryTab })));
const MoodBoardsTab = lazy(() => import("./tabs/MoodBoardsTab").then(m => ({ default: m.MoodBoardsTab })));
const RoomsTab = lazy(() => import("./tabs/RoomsTab").then(m => ({ default: m.RoomsTab })));
const AuditTab = lazy(() => import("./tabs/AuditTab").then(m => ({ default: m.AuditTab })));
const ReportsTab = lazy(() => import("./tabs/ReportsTab").then(m => ({ default: m.ReportsTab })));

export function DetailView(): JSX.Element {
  const { id, tab } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const t = useT();
  const { session } = useAuth();
  const { can: planCan } = usePlanCaps();
  const { isEnabled: moduleEnabled } = useModules();
  const { state, reload } = useProject(id);
  // ---- VNEXT-005: Location context (P1.4 — real hierarchy load) ----
  const {
    currentLocationId,
    setLocationId,
    resetLocation,
    spaceEnabled,
    options,
    currentPath,
    currentLabel,
    loading: locationLoading,
  } = useLocationContext(state.kind === "ready" ? state.project.id : undefined);
  // ----------------------------------------

  // Resolve the user's capabilities for THIS project's context.
  const caps = useMemo(() => {
    if (!session || state.kind !== "ready") return new Set<never>();
    return resolveCapabilities(session, {
      orgId: state.project.orgId,
      projectId: state.project.id,
    }).capabilities;
  }, [session, state]);

  // Cross-org partner scope (C1): does the current user's any org hold an
  // active partner link for this project? If yes, they are a partner viewer
  // (viewer/contributor/manager). Partner viewers see only the design-
  // collaboration surface (overview/team/drawings/drawing-review) so finance
  // or site-ops tabs never leak. The fetch is best-effort and RLS-scoped —
  // `listProjectPartners` returns only rows the caller may see.
  const [partnerScope, setPartnerScope] = useState<string | null>(null);
  useEffect(() => {
    if (state.kind !== "ready" || !session) { setPartnerScope(null); return; }
    let cancelled = false;
    void (async () => {
      try {
        const { getTypedClient } = await import("@/lib/supabase/db");
        const client = await getTypedClient();
        if (!client || cancelled) return;
        const { listProjectPartners } = await import("@/app/queries/partnerQueries");
        const partners = await listProjectPartners(client, state.project.id);
        if (cancelled) return;
        const myOrgIds = new Set(session.orgs.map(o => o.orgId));
        const mine = partners.find(p => p.orgId != null && myOrgIds.has(p.orgId) && p.status === "active");
        setPartnerScope(mine ? String(mine.scope) : null);
      } catch {
        if (!cancelled) setPartnerScope(null);
      }
    })();
    return () => { cancelled = true; };
  }, [state, session]);

  // ---- VNEXT-005: Visible tabs filtered by currentLocationId ----
  const tabs = useMemo(() => {
    if (state.kind !== "ready") return [];
    const membership = session?.orgs.find(o => o.orgId === session.activeOrgId);
    const activeSegments = resolveOrgSegments(membership?.segments ?? null, membership?.segment ?? null);
    const segs: ReadonlyArray<string> | null = Array.isArray(activeSegments) ? (activeSegments as unknown as ReadonlyArray<string>) : (activeSegments ? [activeSegments as unknown as string] : null);
    // Partner firms — show only the allow-list so finance/admin never leak.
    // For partners we IGNORE capability gating (requires/requiresAny) so a
    // viewer with zero caps still sees drawings; other gates (projectTypes,
    // plan, segments, module, location) still apply.
    if (partnerScope) {
      const allow = partnerScope === "viewer" ? PARTNER_VIEWER_ALLOWED_TABS : PARTNER_CONTRIBUTOR_ALLOWED_TABS;
      return TAB_CATALOG.filter(tab => {
        if (!allow.has(tab.id)) return false;
        if (tab.projectTypes && !tab.projectTypes.includes(state.project.type as never)) return false;
        if (tab.planFeature && planCan && !planCan(tab.planFeature)) return false;
        if (tab.segments && (!segs || segs.length === 0 || !tab.segments.some(s => (segs as ReadonlyArray<string>).includes(s as string)))) return false;
        if (tab.moduleId && moduleEnabled && !moduleEnabled(tab.moduleId)) return false;
        if (currentLocationId && tab.locationId && !tab.locationId.includes(currentLocationId)) return false;
        return true;
      });
    }
    return visibleTabs(caps, state.project.type, planCan, activeSegments, TAB_CATALOG, moduleEnabled, currentLocationId);
  }, [caps, state, planCan, session, moduleEnabled, currentLocationId, partnerScope]);
  // -----------------------------------------------

  // The Tabs component's items (i18n label + icon ReactNode).
  const tabItems = useMemo(() => tabs.map(tb => ({
    id: tb.id,
    label: t(`projTab.${tb.id}`),
    icon: <Icon name={tb.icon} size={15} />,
  })), [tabs, t]);

  if (state.kind === "loading") {
    return <div className="grid place-items-center py-20 text-accent"><Spinner size={26} /></div>;
  }
  if (state.kind === "error") {
  return (
      <Card className="max-w-lg mx-auto p-8 text-center">
        <Icon name="alert" size={24} className="mx-auto text-error mb-2" />
        <div className="text-sm text-fg-primary">{state.message}</div>
        <Link to="/projects" className="inline-block mt-4 text-sm font-semibold text-accent hover:text-accent-2">← {t("nav.projects")}</Link>
      </Card>
    );
  }

  const { project, members } = state;
  const isMember = session ? session.projectMemberships.some(pm => pm.projectId === project.id) : false;
  const isOrgAdmin = session ? session.orgs.some(o => o.orgId === project.orgId && o.isAdmin) : false;
  const isPartner = !!partnerScope;
  const canAccess = isMember || isOrgAdmin || isPartner;

  if (!canAccess) {
    return <RequestProjectAccess projectId={project.id} projectName={project.name} />;
  }

  // Resolve the active tab: requested → if visible use it in tab bar,
  // but always render the requested tab content so AccessDenied triggers.
  const requestedId = (tab ?? DEFAULT_TAB) as string;
  const isVisibleTab = tabs.some(tb => tb.id === requestedId);
  const activeId = isVisibleTab ? requestedId : DEFAULT_TAB;
  const activeModule = tabModuleId(activeId);
  const partnerAllowForBlock = partnerScope === "viewer" ? PARTNER_VIEWER_ALLOWED_TABS : PARTNER_CONTRIBUTOR_ALLOWED_TABS;
  const isPartnerBlocked = isPartner && !partnerAllowForBlock.has(requestedId);

  const tabContent = isPartnerBlocked ? (
    <Card className="max-w-lg mx-auto p-8 text-center">
      <Icon name="lock" size={24} className="mx-auto text-fg-tertiary mb-2" />
      <div className="text-sm font-semibold text-fg-primary">{t("partner.blockedTitle")}</div>
      <div className="text-xs text-fg-secondary mt-1">{t("partner.blockedBody")}</div>
    </Card>
  ) : (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading tab...</div>}>
      <div>
        {/* Render requested tab content (even if not visible in tab bar) so AccessDenied triggers */}
      {requestedId === "overview" && <OverviewTab project={project} members={members} />}
        {requestedId === "team" && <TeamTab projectId={project.id} orgId={project.orgId} members={members} onReload={reload} />}
        {requestedId === "partners" && <PartnersTab projectId={project.id} />}
      {requestedId === "milestones" && <MilestonesTab projectId={project.id} />}
      {requestedId === "tasks" && <TasksTab projectId={project.id} />}
      {requestedId === "updates" && <UpdatesTab projectId={project.id} />}
      {requestedId === "issues" && <IssuesTab projectId={project.id} />}
      {requestedId === "materials" && <MaterialsTab projectId={project.id} />}
      {requestedId === "safety" && <SafetyTab projectId={project.id} />}
      {requestedId === "inspections" && <InspectionsTab projectId={project.id} />}
      {requestedId === "punchlist" && <PunchTab projectId={project.id} />}
      {requestedId === "attendance" && <AttendanceTab projectId={project.id} />}
      {requestedId === "po" && <POsTab projectId={project.id} />}
      {requestedId === "invoices" && <InvoicesTab projectId={project.id} />}
      {requestedId === "budget" && <BudgetTab projectId={project.id} />}
      {requestedId === "rabills" && <RaBillsTab projectId={project.id} />}
      {requestedId === "ledger" && <LedgerTab projectId={project.id} />}
      {requestedId === "drawings" && <DrawingsTab projectId={project.id} />}
      {requestedId === "drawing-review" && <DrawingReviewTab projectId={project.id} />}
      {requestedId === "rfi" && <RfiTab projectId={project.id} />}
      {requestedId === "changeorders" && <ChangeOrdersTab projectId={project.id} />}
      {requestedId === "estimate" && <EstimateTab projectId={project.id} />}
      {requestedId === "map" && <MapTab project={project} />}
      {requestedId === "boq" && <BoqTab projectId={project.id} />}
      {requestedId === "labour" && <LabourTab projectId={project.id} />}
      {requestedId === "compliance" && <ComplianceTab projectId={project.id} orgId={project.orgId} />}
      {requestedId === "fieldops" && <FieldOpsTab projectId={project.id} />}
      {requestedId === "gantt" && <GanttTab projectId={project.id} />}
      {requestedId === "approvals" && <ApprovalsTab projectId={project.id} />}
      {requestedId === "messages" && <MessagesTab projectId={project.id} />}
      {requestedId === "phases" && <PhasesTab projectId={project.id} />}
      {requestedId === "time" && <TimeTab projectId={project.id} />}
      {requestedId === "deliverables" && <DeliverablesTab projectId={project.id} />}
      {requestedId === "reviews" && <ReviewRoundsTab projectId={project.id} />}
      {requestedId === "utilization" && <UtilizationTab projectId={project.id} />}
      {requestedId === "billing" && <BillingTab projectId={project.id} />}
      {requestedId === "ffe" && <FfeTab projectId={project.id} />}
      {requestedId === "statutory" && <StatutoryTab projectId={project.id} />}
      {requestedId === "moodboards" && <MoodBoardsTab projectId={project.id} />}
      {requestedId === "rooms" && <RoomsTab projectId={project.id} />}
      {requestedId === "inspection" && <AuditTab projectId={project.id} />}
      {requestedId === "reports" && <ReportsTab projectId={project.id} />}
      {/* Fallback for unknown tabs */}
      {requestedId !== "overview" && !REAL_TABS.has(requestedId) && (
        <div className="p-8 text-center">
          <div className="text-4xl mb-2">🚧</div>
          <h3 className="font-display text-lg font-bold text-fg-primary">Tab not implemented</h3>
          <p className="text-fg-secondary text-sm mt-1">The "{requestedId}" tab is not yet built.</p>
        </div>
      )}
      </div>
    </Suspense>
  );

  const baseId = `proj-tabs-${project.id}`;

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6">
      {/* Breadcrumb + title */}
      <div className="mb-4">
        <Link to="/projects" className="text-xs text-fg-secondary hover:text-accent inline-flex items-center gap-1">
          <Icon name="arrow" size={12} /> {t("nav.projects")}
        </Link>
        <div className="mt-1 flex items-center gap-2 flex-wrap">
          <h1 className="font-display text-xl md:text-2xl font-bold text-fg-primary">{project.name}</h1>
          <Badge tone="info">{project.type}</Badge>
          {project.status != null && <StatusBadge status={project.status} />}
        </div>
      </div>

      {/* Spatial location selector (P1.4 — real hierarchy options + breadcrumb) */}
      {spaceEnabled && (
        <div className="mt-3 flex flex-col md:flex-row gap-2 items-center">
          <Select
            fit
            className="w-auto min-w-[220px]"
            value={currentLocationId}
            onChange={(e) => setLocationId(e.target.value)}
            options={[
              { value: "", label: locationLoading ? "Loading locations…" : "-- Select Location --" },
              ...options.map(o => ({ value: o.id, label: o.label })),
            ]}
          />
          {currentLabel && (
            <span className="text-xs text-fg-tertiary max-w-[320px] truncate" title={currentPath.map(p => p.name).join(" / ")}>
              {currentPath.map(p => p.name).join(" / ")}
            </span>
          )}
          {currentLocationId && (
            <button
              onClick={resetLocation}
              className="ml-2 text-[10px] font-semibold uppercase tracking-wider text-error hover:underline">
              Reset
            </button>
          )}
        </div>
      )}

      {/* Tab bar (WAI-ARIA tabs — buttons get id/aria-controls, roving tabindex) */}
      <div className="mb-5">
        <Tabs
          id={baseId}
          tabs={tabItems}
          activeTab={activeId}
          onChange={(tid) => navigate(`/projects/${project.id}/${tid}`)}
        />
      </div>

      {/* Tab content (module-gated at render time as defense-in-depth) */}
      <PartnerScopeProvider value={partnerScope}>
        <div
          id={tabPanelId(baseId, activeId)}
          role="tabpanel"
          aria-labelledby={tabButtonId(baseId, activeId)}
          tabIndex={0}
          className="outline-none"
        >
          {activeModule ? <ModuleGate module={activeModule}>{tabContent}</ModuleGate> : tabContent}
        </div>
      </PartnerScopeProvider>
    </div>
  );
}