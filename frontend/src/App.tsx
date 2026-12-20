import { lazy, Suspense, useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { PoleId, TimeRangeOption, TelemetryPacket } from './types/telemetry';
import { useWebSocketTelemetry } from './hooks/useWebSocketTelemetry';
import { useHazardDetection } from './hooks/useHazardDetection';
import { useEmergencyAudio } from './hooks/useEmergencyAudio';
import { useEmergencyAlarm } from './hooks/useEmergencyAlarm';
import { useAlerts } from './hooks/useAlerts';
import { useDatabaseConnected, useSiteThresholds } from './hooks/useNirikshaStatus';
import { collectLiveHazards, countLiveHazards } from './hooks/liveHazards';
import { Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { BackToTopButton } from './components/layout/BackToTopButton';
import { SimulationBanner } from './components/layout/SimulationBanner';
import { VoltageEmergencyModal } from './components/modals/VoltageEmergencyModal';
import { PoleDownBanner } from './components/alerts/PoleDownBanner';
import { nodeLabel, useNodes } from './state/nodes';
import { fromWireList } from './utils/wire';
import { apiFetch } from './api/client';
import { NODE_PARAM, pathFor, viewForPath, type ActiveView } from './routes';
import { getSimulationState, scenarioInfo, subscribeSimulationState } from './simulation/simEngine';

// Each page is its own chunk, fetched the first time it is opened
const DashboardOverview = lazy(() => import('./components/dashboard/overview/DashboardOverview').then((mod) => ({ default: mod.DashboardOverview })));
const SettingsView = lazy(() => import('./components/views/SettingsView').then((mod) => ({ default: mod.SettingsView })));
const UsersView = lazy(() => import('./components/views/UsersView').then((mod) => ({ default: mod.UsersView })));
const FleetNodesView = lazy(() => import('./components/views/FleetNodesView').then((mod) => ({ default: mod.FleetNodesView })));
const AlertsHistoryView = lazy(() => import('./components/views/AlertsHistoryView').then((mod) => ({ default: mod.AlertsHistoryView })));
const CompareDashboardView = lazy(() => import('./components/views/CompareDashboardView').then((mod) => ({ default: mod.CompareDashboardView })));
const LiveMapView = lazy(() => import('./components/views/LiveMapView').then((mod) => ({ default: mod.LiveMapView })));
const ReportsView = lazy(() => import('./components/views/ReportsView').then((mod) => ({ default: mod.ReportsView })));
const HistoryView = lazy(() => import('./components/views/HistoryView').then((mod) => ({ default: mod.HistoryView })));
const SiteSetupView = lazy(() => import('./components/views/SiteSetupView').then((mod) => ({ default: mod.SiteSetupView })));
const AssistantPanel = lazy(() => import('./components/assistant/AssistantPanel').then((mod) => ({ default: mod.AssistantPanel })));

const PageLoading = () => (
  <div className="nk-page-loading" role="status">
    Loading page
  </div>
);

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeView = viewForPath(location.pathname);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [aiOpen, setAiOpen] = useState<boolean>(false);
  const [timeRange, setTimeRange] = useState<TimeRangeOption>('realtime');
  const [historicalData, setHistoricalData] = useState<TelemetryPacket[]>([]);
  const [audioMuted, setAudioMuted] = useState<boolean>(false);

  const nodes = useNodes();
  const uids = useMemo(() => nodes.map((n) => n.uid), [nodes]);

  // The selected node lives in the address, so a link or a refresh keeps it (default to first sensor node)
  const requestedPole = Number(searchParams.get(NODE_PARAM));
  const defaultPole = nodes.find((n) => n.sensors.length > 0)?.uid ?? uids[0] ?? 0;
  const activePoleTab: PoleId = Number.isInteger(requestedPole) && uids.includes(requestedPole) ? requestedPole : defaultPole;
  const setActivePoleTab = useCallback(
    (uid: PoleId) =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set(NODE_PARAM, String(uid));
          return next;
        },
        { replace: true }
      ),
    [setSearchParams]
  );
  const go = useCallback((view: ActiveView, nodeUid?: PoleId) => navigate(pathFor(view, nodeUid)), [navigate]);

  const databaseOk = useDatabaseConnected();
  const thresholds = useSiteThresholds();

  const {
    alerts: persistentAlerts,
    unresolvedAlerts,
    unresolvedCount,
    fetchAlerts: refreshAlerts,
    assignAlert,
    updateAlertStatus,
    resolveAlert,
    resolveSelectedAlerts,
    handleWsAlertEvent
  } = useAlerts();

  const {
    telemetryHistory,
    latestByNode,
    latestAny,
    latestForecastByPole,
    ports,
    selectedPort,
    serialConnected,
    mqttConnected,
    wsConnected,
    streamSource,
    scanPorts,
    handleConfigUpdate,
    handleResetData
  } = useWebSocketTelemetry(handleWsAlertEvent);

  const { poleStateMap, offlinePoles } = useHazardDetection(latestByNode, uids);

  const { emergencies, unacknowledged, acknowledge, reset: resetEmergencies } = useEmergencyAlarm(latestByNode, streamSource);

  // A latched emergency stays a live hazard even after its pole goes quiet
  const latchedVoltagePoles = useMemo(() => emergencies.filter((e) => e.kind === 'voltage').map((e) => e.poleId), [emergencies]);
  const latchedFirePoles = useMemo(() => emergencies.filter((e) => e.kind === 'fire').map((e) => e.poleId), [emergencies]);
  const hazards = useMemo(
    () => collectLiveHazards({ uids, latestByNode, poleStateMap, thresholds, latchedVoltagePoles, latchedFirePoles }),
    [uids, latestByNode, poleStateMap, thresholds, latchedVoltagePoles, latchedFirePoles]
  );
  const silentEmergencies = emergencies.filter((e) => e.acknowledged && e.signalLost);

  // Demo mode: a new scenario starts from a clean slate instead of carrying a
  // latched emergency from the previous one for the 30 second safety hold.
  useEffect(() => {
    if (import.meta.env.VITE_SIMULATION_MODE !== 'true') return;
    let previous = getSimulationState().scenario;
    return subscribeSimulationState((next) => {
      if (next.scenario !== previous) {
        previous = next.scenario;
        resetEmergencies();
        setActivePoleTab(scenarioInfo(next.scenario).poleId);
      }
    });
  }, [resetEmergencies, setActivePoleTab]);

  const { startAlarm, stopAlarm } = useEmergencyAudio(audioMuted);
  const sirenOn = unacknowledged.length > 0 && !audioMuted;

  useEffect(() => {
    if (sirenOn) startAlarm();
    else stopAlarm();
    return () => {
      stopAlarm();
    };
  }, [sirenOn, startAlarm, stopAlarm]);

  // Escape acknowledges the open emergency dialog
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (event.key === 'Escape') acknowledge();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [acknowledge]);

  // A time range loaded from one stream must not stay on screen under another
  const [rangeStream, setRangeStream] = useState(streamSource);
  if (rangeStream !== streamSource) {
    setRangeStream(streamSource);
    setTimeRange('realtime');
    setHistoricalData([]);
  }

  const handleTimeRangeChange = async (range: TimeRangeOption) => {
    setTimeRange(range);
    if (range === 'realtime') {
      setHistoricalData([]);
      return;
    }
    const hours = range === '24h' ? 24 : range === '6h' ? 6 : 1;
    try {
      const res = await apiFetch('/api/telemetry/series', { query: { since_timestamp: Date.now() / 1000 - hours * 3600 } });
      const json = await res.json();
      if (Array.isArray(json.data)) setHistoricalData(fromWireList(json.data));
    } catch (err) {
      console.warn('Failed to load time range data', err);
    }
  };

  const onFullReset = async () => {
    await handleResetData();
    setHistoricalData([]);
    resetEmergencies();
  };

  const openPole = (poleId: PoleId) => go('dashboard', poleId);

  if (activeView === null) return <Navigate to="/" replace />;

  const fullWindow = activeView === 'map' || activeView === 'setup';
  const silentBanner = (
    <>
      <PoleDownBanner latestByNode={latestByNode} onOpenPole={(poleId) => go('map', poleId)} />
      {silentEmergencies.length > 0 && (
        <div role="alert" className="nk-callout nk-callout--critical" style={{ marginBottom: fullWindow ? 0 : '16px' }}>
          {silentEmergencies.map((e) => `${nodeLabel(e.poleId)}: ${e.kind} hazard, then signal lost`).join('; ')}. Treat as still live.
        </div>
      )}
    </>
  );

  const page = (() => {
    switch (activeView) {
      case 'dashboard':
        return (
          <DashboardOverview
            key={streamSource ?? 'connecting'}
            latestByNode={latestByNode}
            poleStateMap={poleStateMap}
            forecastByPole={latestForecastByPole}
            telemetryHistory={telemetryHistory}
            alerts={persistentAlerts}
            unresolvedCount={unresolvedCount}
            hazards={hazards}
            thresholds={thresholds}
            databaseOk={databaseOk}
            selectedPoleId={activePoleTab}
            onSelectPole={setActivePoleTab}
            wsConnected={wsConnected}
            serialConnected={serialConnected}
            mqttConnected={mqttConnected}
            onViewAlerts={() => go('alerts')}
            onViewMap={() => go('map', activePoleTab)}
            onSetUpSite={() => go('setup')}
          />
        );
      case 'compare':
        return (
          <CompareDashboardView
            latestByNode={latestByNode}
            telemetryHistory={telemetryHistory}
            historicalData={historicalData}
            timeRange={timeRange}
            onTimeRangeChange={handleTimeRangeChange}
            poleStateMap={poleStateMap}
          />
        );
      case 'fleet':
        return <FleetNodesView poleStateMap={poleStateMap} latestByNode={latestByNode} onSelectPole={openPole} />;
      case 'history':
        return <HistoryView />;
      case 'reports':
        return <ReportsView databaseOk={databaseOk} />;
      case 'alerts':
        return (
          <AlertsHistoryView
            hazards={hazards}
            databaseOk={databaseOk}
            audioMuted={audioMuted}
            onToggleMute={() => setAudioMuted(!audioMuted)}
            onSelectPole={openPole}
            persistentAlerts={persistentAlerts}
            unresolvedAlerts={unresolvedAlerts}
            onAssignAlert={assignAlert}
            onUpdateAlertStatus={updateAlertStatus}
            onResolveAlert={resolveAlert}
            onResolveSelected={resolveSelectedAlerts}
          />
        );
      case 'account':
        return <UsersView />;
      case 'settings':
        return (
          <SettingsView
            selectedPort={selectedPort}
            ports={ports}
            onConfigUpdate={handleConfigUpdate}
            onScanPorts={scanPorts}
            onResetData={onFullReset}
            onOpenSiteSetup={() => go('setup')}
          />
        );
      default:
        return null;
    }
  })();

  return (
    <>
      {import.meta.env.VITE_SIMULATION_MODE === 'true' && <SimulationBanner />}
      <div className={aiOpen ? 'nk-app nk-app--assistant' : 'nk-app'}>
      {/* The full map and site setup take the whole window, without the sidebar or header */}
      {activeView === 'map' ? (
        <Suspense fallback={<PageLoading />}>
          <LiveMapView
            latestByNode={latestByNode}
            poleStateMap={poleStateMap}
            forecastByPole={latestForecastByPole}
            selectedPoleId={activePoleTab}
            onSelectPole={setActivePoleTab}
            onBack={() => go('dashboard', activePoleTab)}
            onViewDetails={openPole}
            onSetUpSite={() => go('setup')}
            notice={silentBanner}
          />
        </Suspense>
      ) : activeView === 'setup' ? (
        <Suspense fallback={<PageLoading />}>
          <SiteSetupView latestByNode={latestByNode} onBack={() => go('settings')} notice={silentBanner} />
        </Suspense>
      ) : (
        <>
          <Sidebar
            activeView={activeView}
            collapsed={sidebarCollapsed}
            setCollapsed={setSidebarCollapsed}
            offlinePoles={offlinePoles}
            unresolvedAlertsCount={unresolvedCount}
            wsConnected={wsConnected}
            databaseOk={databaseOk}
            telemetryFlowing={uids.some((id) => !poleStateMap[id].isOffline)}
            lastUpdated={latestAny?.timestamp ?? null}
            onRefresh={() => {
              refreshAlerts();
              scanPorts();
            }}
          />

          <main className="nk-main">
            <div className="nk-content">
              <Header
                activeView={activeView}
                databaseOk={databaseOk}
                openAlerts={unresolvedAlerts}
                liveHazardCount={countLiveHazards(hazards)}
                onNavigateAlerts={() => go('alerts')}
                onOpenAi={() => setAiOpen((open) => !open)}
                onNavigateSettings={() => go('settings')}
                onNavigateAccount={() => go('account')}
              />

              {silentBanner}

              <Suspense fallback={<PageLoading />}>{page}</Suspense>
            </div>
          </main>
        </>
      )}

      <VoltageEmergencyModal
        emergencies={unacknowledged}
        onAcknowledge={acknowledge}
        audioMuted={audioMuted}
        onToggleMute={() => setAudioMuted(!audioMuted)}
        packets={latestByNode}
        waterLimits={thresholds}
        onNavigateToLocation={(poleId) => {
          go('map', poleId);
          acknowledge();
        }}
      />

      {aiOpen && (
        <Suspense fallback={null}>
          <AssistantPanel onClose={() => setAiOpen(false)} page={activeView} nodeUid={uids.includes(activePoleTab) ? activePoleTab : null} />
        </Suspense>
      )}
      <BackToTopButton />
    </div>
    </>
  );
}
