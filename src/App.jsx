import { useCallback, useEffect, useState } from 'react'
import { ProfileProvider, useProfile } from './context/ProfileContext'
import { JobsProvider } from './context/JobsHolder'
import { ToastProvider } from './context/ToastContext'
import CandidateGate from './components/candidate/CandidateGate'
import DemoBootstrapGate, { useDemoBootstrapContext } from './components/demo/DemoBootstrapGate'
import AppShell from './components/layout/AppShell'
import AppErrorBoundary from './components/ui/AppErrorBoundary'
import OnboardingWizard from './components/onboarding/OnboardingWizard'
import DashboardHome from './components/dashboard/DashboardHome'
import ProfileHome from './components/profile/ProfileHome'
import CandidateIntelligenceScreen from './components/intelligence/CandidateIntelligenceScreen'
import JobDiscoveryScreen from './components/jobs/JobDiscoveryScreen'
import ApplicationHome from './components/applications/ApplicationHome'
import CvsScreen from './components/cvs/CvsScreen'
import SettingsHome from './components/settings/SettingsHome'
import CareerStrategyScreen from './components/ai/CareerStrategyScreen'
import AICommandCenter from './components/ai/AICommandCenter'
import OutreachDashboard from './components/outreach/OutreachDashboard'
import QualityDashboard from './components/quality/QualityDashboard'
import SourcesScreen from './components/sources/SourcesScreen'
import JobTextGate from './components/jobs/JobTextGate'
import JobDetailsPage from './components/jobs/JobDetailsPage'
import CalibrationReview from './components/calibration/CalibrationReview'
import { isCalibrationHash } from './modules/calibration/calibrationClient'
import MustReview from './components/calibration/MustReview'
import { isMustsHash } from './modules/calibration/mustClient'
import { useJobRoute } from './hooks/useJobRoute'
import { useBackgroundRefresh } from './hooks/useBackgroundRefresh'
import { closeJobPage } from './modules/jobs/jobRoute'
import {
  VIEWS,
  isOnboardingComplete,
  OPEN_SETTINGS_EVENT,
  OPEN_ONBOARDING_EVENT,
  OPEN_ACTIVITY_EVENT,
  OPEN_COMPANIES_EVENT,
  OPEN_SOURCE_PERFORMANCE_EVENT,
  OPEN_JOBS_TAB_EVENT,
  OPEN_SOURCES_TAB_EVENT,
  OPEN_TRACKER_EVENT,
  OPEN_QUESTIONNAIRE_EVENT,
  loadDemoInitialView,
  openJobsTab,
  openSourcesTab,
  persistView,
  resolveView,
} from './modules/appNavigation'

function AppContent() {
  const { profile, startProfileEdit } = useProfile()
  const { demoMode, demoReady } = useDemoBootstrapContext()
  const [view, setViewState] = useState(() => loadDemoInitialView(profile, demoMode))

  const routedJobId = useJobRoute()
  useBackgroundRefresh()

  const setView = useCallback((asked) => {
    const next = resolveView(asked) // a retired view id (activity, companies, source-performance, my-cvs, resumes) lands on its new place
    setViewState(next)
    persistView(next)
  }, [])

  // Choosing a view from the navigation leaves the job page; the page's own Back returns to the previous view.
  const navigate = useCallback((next) => {
    if (routedJobId) closeJobPage()
    setView(next)
  }, [setView, routedJobId])

  useEffect(() => {
    const open = () => navigate(VIEWS.SETTINGS)
    window.addEventListener(OPEN_SETTINGS_EVENT, open)
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open)
  }, [navigate])

  useEffect(() => {
    const open = () => navigate(VIEWS.JOBS)
    window.addEventListener(OPEN_JOBS_TAB_EVENT, open)
    return () => window.removeEventListener(OPEN_JOBS_TAB_EVENT, open)
  }, [navigate])

  // The Sources tabs: asked for by `openSourcesTab`, or by the old Companies and Source performance events.
  useEffect(() => {
    const open = () => navigate(VIEWS.SOURCES)
    window.addEventListener(OPEN_SOURCES_TAB_EVENT, open)
    return () => window.removeEventListener(OPEN_SOURCES_TAB_EVENT, open)
  }, [navigate])

  // The retired events still land on the new places: Activity is a Jobs tab, Companies and Source performance are Sources tabs.
  useEffect(() => {
    const open = () => openJobsTab('activity')
    window.addEventListener(OPEN_ACTIVITY_EVENT, open)
    return () => window.removeEventListener(OPEN_ACTIVITY_EVENT, open)
  }, [])

  useEffect(() => {
    const open = () => openSourcesTab('companies')
    window.addEventListener(OPEN_COMPANIES_EVENT, open)
    return () => window.removeEventListener(OPEN_COMPANIES_EVENT, open)
  }, [])

  useEffect(() => {
    const open = () => openSourcesTab('performance')
    window.addEventListener(OPEN_SOURCE_PERFORMANCE_EVENT, open)
    return () => window.removeEventListener(OPEN_SOURCE_PERFORMANCE_EVENT, open)
  }, [])

  useEffect(() => {
    const open = () => navigate(VIEWS.APPLICATIONS)
    window.addEventListener(OPEN_TRACKER_EVENT, open)
    return () => window.removeEventListener(OPEN_TRACKER_EVENT, open)
  }, [navigate])

  useEffect(() => {
    const open = () => navigate(VIEWS.ONBOARDING)
    window.addEventListener(OPEN_ONBOARDING_EVENT, open)
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, open)
  }, [navigate])

  useEffect(() => {
    const open = () => {
      startProfileEdit(4)
      navigate(VIEWS.PROFILE_EDIT)
    }
    window.addEventListener(OPEN_QUESTIONNAIRE_EVENT, open)
    return () => window.removeEventListener(OPEN_QUESTIONNAIRE_EVENT, open)
  }, [navigate, startProfileEdit])

  const handleOnboardingComplete = useCallback(() => {
    setView(demoMode ? VIEWS.JOBS : VIEWS.DASHBOARD)
  }, [setView, demoMode])

  const skipOnboarding = demoMode && demoReady && isOnboardingComplete(profile)

  useEffect(() => {
    if (skipOnboarding) {
      setViewState(VIEWS.JOBS)
      persistView(VIEWS.JOBS)
    }
  }, [skipOnboarding])

  if (view === VIEWS.ONBOARDING && !skipOnboarding) {
    return (
      <OnboardingWizard
        mode="onboarding"
        onComplete={handleOnboardingComplete}
      />
    )
  }

  const activeView = view === VIEWS.ONBOARDING && skipOnboarding ? VIEWS.JOBS : view

  return (
    <AppShell activeView={activeView} onNavigate={navigate}>
      <AppErrorBoundary key={routedJobId || activeView}>
        {routedJobId && <JobDetailsPage key={routedJobId} jobId={routedJobId} />}
        {!routedJobId && activeView === VIEWS.DASHBOARD && <DashboardHome onNavigate={setView} />}
        {!routedJobId && activeView === VIEWS.PROFILE && <ProfileHome onNavigate={setView} />}
        {!routedJobId && activeView === VIEWS.PROFILE_EDIT && (
          <OnboardingWizard
            mode="edit"
            onComplete={() => setView(VIEWS.PROFILE)}
          />
        )}
        {!routedJobId && activeView === VIEWS.INTELLIGENCE && (
          <CandidateIntelligenceScreen onNavigate={setView} />
        )}
        {!routedJobId && activeView === VIEWS.JOBS && <JobDiscoveryScreen />}
        {!routedJobId && activeView === VIEWS.APPLICATIONS && <ApplicationHome />}
        {!routedJobId && activeView === VIEWS.CVS && <CvsScreen onNavigate={setView} />}
        {!routedJobId && activeView === VIEWS.CAREER_STRATEGY && <CareerStrategyScreen />}
        {!routedJobId && activeView === VIEWS.AI_COMMAND && <AICommandCenter />}
        {!routedJobId && activeView === VIEWS.OUTREACH && <OutreachDashboard />}
        {!routedJobId && activeView === VIEWS.SOURCES && <SourcesScreen />}
        {!routedJobId && activeView === VIEWS.QUALITY && <QualityDashboard />}
        {!routedJobId && activeView === VIEWS.SETTINGS && <SettingsHome />}
      </AppErrorBoundary>
    </AppShell>
  )
}

/** The temporary calibration review: a direct route (#/calibration), in no navigation, without the app shell. */
function useCalibrationRoute() {
  const [on, setOn] = useState(() => isCalibrationHash(window.location.hash))
  useEffect(() => {
    const sync = () => setOn(isCalibrationHash(window.location.hash))
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    return () => {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
    }
  }, [])
  return on
}

/** The temporary must-have review: #/calibration/musts, same rules as the review route. */
function useMustsRoute() {
  const [on, setOn] = useState(() => isMustsHash(window.location.hash))
  useEffect(() => {
    const sync = () => setOn(isMustsHash(window.location.hash))
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    return () => {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
    }
  }, [])
  return on
}

function AppRoutes() {
  const musts = useMustsRoute()
  const calibration = useCalibrationRoute()
  if (musts) {
    return <div className="min-h-screen bg-[var(--color-surface)]"><MustReview /></div>
  }
  if (calibration) {
    return <div className="min-h-screen bg-[var(--color-surface)]"><CalibrationReview /></div>
  }
  return (
    <ProfileProvider>
      <CandidateGate>
        <div className="min-h-screen bg-[var(--color-surface)]">
          <DemoBootstrapGate>
            <JobTextGate>
              <JobsProvider>
                <AppContent />
              </JobsProvider>
            </JobTextGate>
          </DemoBootstrapGate>
        </div>
      </CandidateGate>
    </ProfileProvider>
  )
}

export default function App() {
  return <ToastProvider><AppRoutes /></ToastProvider>
}
