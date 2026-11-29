import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import type { EngineRoomSection, EngineRoomTarget } from "./components/EngineRoomPanel.tsx";
import type { ResolveHandler } from "./components/NeedsYouCard.tsx";
import { HeaderBar, type MainTab } from "./components/HeaderBar.tsx";
import { DeleteRepoModal } from "./components/repo/DeleteRepoModal.tsx";
import { ProjectCapsuleBar } from "./components/repo/ProjectCapsuleBar.tsx";
import { useKernelEvents } from "./hooks/useKernelEvents.ts";
import type {
  AutonomyPreset,
  EngineHealthRecord,
  HealthResponse,
  InboxItem,
  PublicSetupStatus,
  RepoConfig,
  RepoMetricsSummary,
  RequirementRouteKind,
  Ticket,
} from "./types.ts";
import {
  ALL_PROJECTS_ID,
  computeRepoLiveStats,
  persistRepoSelection,
  readInitialRepoSelection,
} from "./utils/multiProject.ts";

const HomeView = lazy(() => import("./views/HomeView.tsx").then((m) => ({ default: m.HomeView })));
const HistoryView = lazy(() => import("./views/HistoryView.tsx").then((m) => ({ default: m.HistoryView })));
const SettingsView = lazy(() => import("./views/SettingsView.tsx").then((m) => ({ default: m.SettingsView })));
const DeepDiveDrawer = lazy(() =>
  import("./components/DeepDiveDrawer.tsx").then((m) => ({ default: m.DeepDiveDrawer })),
);
const SetupWizardModal = lazy(() =>
  import("./components/SetupWizardModal.tsx").then((m) => ({ default: m.SetupWizardModal })),
);
const AddRepoModal = lazy(() =>
  import("./components/Modals.tsx").then((m) => ({ default: m.AddRepoModal })),
);
const CommandPaletteModal = lazy(() =>
  import("./components/CommandPaletteModal.tsx").then((m) => ({ default: m.CommandPaletteModal })),
);

type RepoPatch = Parameters<typeof api.patchRepo>[1];

/** SSE must stay offline this long after mount before the header raises an alert. */
const SSE_GRACE_MS = 2000;
const ACTIVE_RECONCILE_INTERVAL_MS = 12_000;

export function App() {
  const initialSelection = useMemo(() => readInitialRepoSelection(), []);
  const [sseGraceElapsed, setSseGraceElapsed] = useState(false);
  const [activeTab, setActiveTab] = useState<MainTab>("home");
  const [repos, setRepos] = useState<RepoConfig[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState(initialSelection.selectedRepoId);
  const [targetRepoId, setTargetRepoId] = useState(initialSelection.targetRepoId);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [allTickets, setAllTickets] = useState<Ticket[]>([]);
  const [allInboxItems, setAllInboxItems] = useState<InboxItem[]>([]);
  const [metrics, setMetrics] = useState<RepoMetricsSummary | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [inspectedTicketId, setInspectedTicketId] = useState<string | null>(null);
  const [addRepoOpen, setAddRepoOpen] = useState(false);
  const [deletingRepo, setDeletingRepo] = useState<RepoConfig | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [setupStatus, setSetupStatus] = useState<PublicSetupStatus | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [engineRoomTarget, setEngineRoomTarget] = useState<EngineRoomTarget | null>(null);
  const [engineHealth, setEngineHealth] = useState<EngineHealthRecord[]>([]);
  const setupAutoCheckedRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const selectedRepoRef = useRef(selectedRepoId);
  selectedRepoRef.current = selectedRepoId;
  const targetRepoRef = useRef(targetRepoId);
  targetRepoRef.current = targetRepoId;

  const selectRepo = useCallback((id: string) => {
    setSelectedRepoId(id);
    const nextTarget = id && id !== ALL_PROJECTS_ID ? id : targetRepoRef.current;
    if (id && id !== ALL_PROJECTS_ID) {
      setTargetRepoId(id);
    }
    persistRepoSelection(id, nextTarget);
  }, []);

  const selectComposerRepo = useCallback((id: string) => {
    if (selectedRepoRef.current === ALL_PROJECTS_ID) {
      setTargetRepoId(id);
      persistRepoSelection(ALL_PROJECTS_ID, id);
    } else {
      selectRepo(id);
    }
  }, [selectRepo]);

  const refreshAll = useCallback(async (repoFilter?: string) => {
    const seq = ++refreshSeqRef.current;
    const [h, r, s, tAll, iAll] = await Promise.all([
      api.getHealth(),
      api.listRepos(),
      api.getSetupStatus(),
      api.listTickets(),
      api.listInbox(),
    ]);
    if (seq !== refreshSeqRef.current) return;

    setHealth(h);
    setRepos(r.repos);
    setSetupStatus(s);
    setAllTickets(tAll.tickets);
    setAllInboxItems(iAll.items);

    api
      .listEngineHealth()
      .then(({ engines }) => {
        if (seq === refreshSeqRef.current) setEngineHealth(engines);
      })
      .catch(() => undefined);

    if (!setupAutoCheckedRef.current) {
      setupAutoCheckedRef.current = true;
      if (!s.initialized) setSetupOpen(true);
    }

    const requested = repoFilter ?? selectedRepoRef.current;
    let resolvedSelected = "";
    if (requested === ALL_PROJECTS_ID && r.repos.length > 1) {
      resolvedSelected = ALL_PROJECTS_ID;
    } else if (requested && r.repos.some((x) => x.id === requested)) {
      resolvedSelected = requested;
    } else {
      resolvedSelected = r.repos[0]?.id ?? "";
    }

    const currentTarget = targetRepoRef.current;
    const resolvedTarget =
      resolvedSelected && resolvedSelected !== ALL_PROJECTS_ID
        ? resolvedSelected
        : currentTarget && r.repos.some((x) => x.id === currentTarget)
          ? currentTarget
          : (r.repos[0]?.id ?? "");

    if (resolvedSelected !== selectedRepoRef.current) {
      setSelectedRepoId(resolvedSelected);
    }
    if (resolvedTarget !== targetRepoRef.current) {
      setTargetRepoId(resolvedTarget);
    }
    persistRepoSelection(resolvedSelected, resolvedTarget);

    const metricsRepoId =
      resolvedSelected && resolvedSelected !== ALL_PROJECTS_ID ? resolvedSelected : undefined;
    const m = await api.getMetrics(metricsRepoId);
    if (seq !== refreshSeqRef.current) return;

    const byId = new Map(tAll.tickets.map((tkt) => [tkt.id, tkt]));
    setTickets(
      metricsRepoId
        ? tAll.tickets.filter(
            (tkt) =>
              tkt.repoId === metricsRepoId ||
              (tkt.parentTicketId && byId.get(tkt.parentTicketId)?.repoId === metricsRepoId),
          )
        : tAll.tickets,
    );
    setMetrics(m.metrics);
  }, []);

  const refresh = useCallback(
    () => void refreshAll(selectedRepoRef.current || undefined),
    [refreshAll],
  );

  useEffect(() => {
    void refreshAll(selectedRepoId || undefined);
  }, [selectedRepoId, refreshAll]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSseGraceElapsed(true), SSE_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const { sseConnected, liveEvents, eventRevision } = useKernelEvents(refresh);

  const liveStats = useMemo(
    () => computeRepoLiveStats(repos, allTickets, allInboxItems),
    [repos, allTickets, allInboxItems],
  );

  const shouldPollReconcile =
    liveStats.totals.workingCount > 0 ||
    (health?.selfReload !== undefined && health.selfReload.phase !== "idle") ||
    !sseConnected;

  useEffect(() => {
    if (!shouldPollReconcile) return;
    const timer = window.setInterval(() => {
      refresh();
    }, ACTIVE_RECONCILE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [shouldPollReconcile, refresh]);

  const ticketsById = useMemo(() => new Map(allTickets.map((tkt) => [tkt.id, tkt])), [allTickets]);
  const inboxItems = useMemo(
    () =>
      selectedRepoId && selectedRepoId !== ALL_PROJECTS_ID
        ? allInboxItems.filter((i) => i.repoId === selectedRepoId)
        : allInboxItems,
    [allInboxItems, selectedRepoId],
  );
  const pendingInboxCount = liveStats.totals.pendingInboxCount;
  const activeRepo =
    repos.find((r) => r.id === (selectedRepoId === ALL_PROJECTS_ID ? targetRepoId : selectedRepoId)) ??
    repos[0];
  const availableEngines = health?.availableEngines ?? ["mock"];

  const openEngineRoom = useCallback((section: EngineRoomSection) => {
    setEngineRoomTarget({ section, nonce: Date.now() });
    setActiveTab("settings");
  }, []);

  const patchRepo = async (repoId: string, patch: RepoPatch) => {
    await api.patchRepo(repoId, patch);
    await refreshAll(selectedRepoRef.current || repoId);
  };

  const handleChangeAutonomyPreset = (repoId: string, autonomyPreset: AutonomyPreset) => {
    setRepos((prev) => prev.map((r) => (r.id === repoId ? { ...r, autonomyPreset } : r)));
    void api
      .patchRepo(repoId, { autonomyPreset })
      .catch(() => undefined)
      .then(() => refreshAll(selectedRepoRef.current || repoId));
  };

  const handleResolveInbox: ResolveHandler = async (id, decision, note, deliveryAction, options) => {
    await api.resolveInbox(id, decision, note, deliveryAction, options);
    await refreshAll(selectedRepoRef.current || undefined);
  };

  const handleComposerSubmitted = async (route: RequirementRouteKind | "milestone") => {
    await refreshAll(selectedRepoRef.current || undefined);
    if (route === "goal_campaign") openEngineRoom("automation");
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <HeaderBar
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        pendingInboxCount={pendingInboxCount}
        historyCount={tickets.length}
        repos={repos}
        selectedRepoId={selectedRepoId === ALL_PROJECTS_ID ? activeRepo?.id ?? "" : selectedRepoId}
        onSelectRepo={selectRepo}
        sseOffline={sseGraceElapsed && !sseConnected}
        engineHealth={engineHealth}
        availableEngines={availableEngines}
        selfReload={health?.selfReload}
        onOpenAddRepo={() => setAddRepoOpen(true)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenEngineHealth={() => openEngineRoom("doctor")}
      />

      <ProjectCapsuleBar
        repos={repos}
        selectedRepoId={
          activeTab === "settings" && selectedRepoId === ALL_PROJECTS_ID
            ? (activeRepo?.id ?? "")
            : selectedRepoId
        }
        allowAllProjects={activeTab !== "settings"}
        statsByRepo={liveStats.byRepo}
        totalStats={liveStats.totals}
        onSelectRepo={selectRepo}
        onOpenAddRepo={() => setAddRepoOpen(true)}
      />

      <main className="flex-1">
        <Suspense fallback={null}>
          {activeTab === "home" ? (
            <HomeView
              repo={activeRepo}
              repos={repos}
              selectedRepoId={selectedRepoId}
              onSelectRepo={selectComposerRepo}
              onChangeAutonomyPreset={handleChangeAutonomyPreset}
              tickets={tickets}
              ticketsById={ticketsById}
              inboxItems={inboxItems}
              liveEvents={liveEvents}
              sseConnected={sseConnected}
              modelProfiles={setupStatus?.config.modelProfiles ?? []}
              onResolve={handleResolveInbox}
              onRefresh={refresh}
              onInspectTicket={setInspectedTicketId}
              onOpenAddRepo={() => setAddRepoOpen(true)}
              onComposerSubmitted={handleComposerSubmitted}
            />
          ) : activeTab === "history" ? (
            <HistoryView
              tickets={tickets}
              allTickets={allTickets}
              repos={repos}
              selectedRepoId={selectedRepoId}
              metrics={metrics}
              availableEngines={availableEngines}
              onInspectTicket={setInspectedTicketId}
              onRefresh={refresh}
            />
          ) : (
            <SettingsView
              repo={activeRepo}
              repos={repos}
              availableEngines={availableEngines}
              setupStatus={setupStatus}
              metrics={metrics}
              target={engineRoomTarget}
              onChangeAutonomyPreset={handleChangeAutonomyPreset}
              onPatchRepo={patchRepo}
              onOpenAddRepo={() => setAddRepoOpen(true)}
              onRequestDeleteRepo={(r) => setDeletingRepo(r)}
              onSetupSaved={(next) => {
                setSetupStatus(next);
                refresh();
              }}
              onInspectTicket={setInspectedTicketId}
              onRefresh={refresh}
            />
          )}
        </Suspense>
      </main>

      <Suspense fallback={null}>
        <DeepDiveDrawer
          ticketId={inspectedTicketId}
          allTickets={allTickets}
          repos={repos}
          repo={activeRepo}
          modelProfiles={setupStatus?.config.modelProfiles ?? []}
          liveEvents={liveEvents}
          eventRevision={eventRevision}
          sseConnected={sseConnected}
          onClose={() => setInspectedTicketId(null)}
          onSelectTicket={setInspectedTicketId}
          onRefresh={refresh}
          onResolve={handleResolveInbox}
        />

        <AddRepoModal
          open={addRepoOpen}
          onClose={() => setAddRepoOpen(false)}
          onImported={async (repo) => {
            selectRepo(repo.id);
            await refreshAll(repo.id);
          }}
          onSubmit={async (data) => {
            const res = await api.createRepo(data);
            selectRepo(res.repo.id);
            await refreshAll(res.repo.id);
          }}
        />

        <DeleteRepoModal
          open={Boolean(deletingRepo)}
          repo={deletingRepo ?? undefined}
          selfRepoRoot={health?.selfReload?.selfRepoRoot}
          onClose={() => setDeletingRepo(null)}
          onConfirm={async ({ deleteDiskFiles, confirmRepoName }) => {
            if (!deletingRepo) return;
            await api.deleteRepo(deletingRepo.id, { deleteDiskFiles, confirmRepoName });
            const remaining = repos.filter((r) => r.id !== deletingRepo.id);
            const fallbackId = remaining[0]?.id ?? "";
            selectRepo(fallbackId);
            await refreshAll(fallbackId || undefined);
          }}
        />

        <SetupWizardModal
          open={setupOpen}
          setupStatus={setupStatus}
          onClose={() => setSetupOpen(false)}
          onSaved={async (next) => {
            setSetupStatus(next);
            await refreshAll(selectedRepoRef.current || undefined);
          }}
        />

        <CommandPaletteModal
          open={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
          repos={repos}
          selectedRepoId={activeRepo?.id ?? ""}
          tickets={tickets}
          inboxItems={inboxItems}
          onSelectRepo={selectRepo}
          onSwitchTab={setActiveTab}
          onInspectTicket={setInspectedTicketId}
          onOpenEngineRoom={openEngineRoom}
          onRefresh={refresh}
        />
      </Suspense>
    </div>
  );
}
