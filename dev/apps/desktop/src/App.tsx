import { useEffect, useMemo, useSyncExternalStore } from "react";
import FirstRunGate from "./components/FirstRunGate";
import AppShell from "./components/AppShell";
import JobList from "./components/JobList";
import UrlBatch from "./components/UrlBatch";
import { isJobActive, jobsStore } from "./lib/jobs-store";

function App() {
  useEffect(() => {
    void jobsStore.init();
  }, []);

  const jobs = useSyncExternalStore(jobsStore.subscribe, jobsStore.getSnapshot);
  const activeCount = useMemo(() => jobs.filter(isJobActive).length, [jobs]);

  return (
    <FirstRunGate>
      <AppShell activeCount={activeCount}>
        <UrlBatch />
        <JobList />
      </AppShell>
    </FirstRunGate>
  );
}

export default App;
