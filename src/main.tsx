import { render } from 'preact';
import { App } from './App';
import { formatStartupPerfReport, startupPerf } from './domain/startupPerf';
import { APP_BUILD_INFO } from './ui/buildInfo';
import './ui/styles.css';

const win = window as unknown as {
  __spotifooHeadMs?: number;
  __spotifooPerf?: () => { snapshot: ReturnType<typeof startupPerf.getSnapshot>; report: string };
};
startupPerf.setVersion(APP_BUILD_INFO.label);
startupPerf.recordHtmlHead(win.__spotifooHeadMs);
startupPerf.markJsBoot();
win.__spotifooPerf = () => {
  const snapshot = startupPerf.getSnapshot();
  return { snapshot, report: formatStartupPerfReport(snapshot) };
};

const mount = document.getElementById('app');
if (mount) {
  render(<App />, mount);
}
