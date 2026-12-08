import { useEffect } from 'react';
import { useStore } from './store';
import { TopBar } from './components/TopBar';
import { ConnectScreen } from './components/ConnectScreen';
import { LeftSidebar } from './components/LeftSidebar';
import { RightSidebar } from './components/RightSidebar';
import { SceneView } from './components/SceneView';
import { BottomPanel } from './components/BottomPanel';
import { Dashboard } from './components/Dashboard';
import { Dialogs } from './components/Dialogs';
import { useShortcuts } from './shortcuts';
import { Icon, Spinner } from './components/ui';

export function App() {
  const init = useStore((s) => s.init);
  const analysisId = useStore((s) => s.analysisId);
  const load = useStore((s) => s.load);
  const view = useStore((s) => s.view);
  const configError = useStore((s) => s.configError);
  useShortcuts();

  useEffect(() => {
    void init();
    const onError = (e: ErrorEvent) => useStore.getState().log('error', `Client error: ${e.message}`);
    const onRejection = (e: PromiseRejectionEvent) => useStore.getState().log('error', `Unhandled: ${String((e.reason as Error)?.message ?? e.reason)}`);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, [init]);

  return (
    <div className="app">
      <TopBar />
      {configError ? (
        <div className="center-msg">
          <div className="box">
            <Icon name="alert" size={28} />
            <div>{configError}</div>
            <button className="btn" onClick={() => void init()}>
              Retry
            </button>
          </div>
        </div>
      ) : !analysisId ? (
        <ConnectScreen />
      ) : (
        <div className="workspace">
          <LeftSidebar />
          <main className="center">
            <div className="stage">
              <SceneView />
              {load.status === 'loading' && (
                <div className="center-msg" style={{ background: 'rgba(15,16,18,0.6)', zIndex: 20 }}>
                  <div className="box">
                    <Spinner />
                    <div>{load.message}</div>
                  </div>
                </div>
              )}
              {load.status === 'error' && (
                <div className="center-msg" style={{ zIndex: 20 }}>
                  <div className="box">
                    <Icon name="alert" size={28} />
                    <div>Could not open this analysis: {load.message}</div>
                    <button className="btn" onClick={() => useStore.getState().closeAnalysis()}>
                      Back to repositories
                    </button>
                  </div>
                </div>
              )}
              {view === 'dashboard' && load.status === 'ready' && <Dashboard />}
            </div>
            <BottomPanel />
          </main>
          <RightSidebar />
        </div>
      )}
      <Dialogs />
    </div>
  );
}
