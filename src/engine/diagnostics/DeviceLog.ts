/**
 * Dev-only event log posted to the dev server (`vite.config.ts` writes it to
 * `work/device-log.jsonl`), so a phone with no inspector can be measured. The
 * per-tab load count survives an iOS tab kill, which reloads the page.
 */

const ENDPOINT = '/__device-log';
const LOADS_KEY = 'device-log-loads';
const started = performance.now();

const loads = Number(sessionStorage.getItem(LOADS_KEY) ?? '0') + 1;
sessionStorage.setItem(LOADS_KEY, String(loads));

export function logDevice(event: string, detail: Record<string, unknown> = {}): void {
  const body = JSON.stringify({
    event,
    load: loads,
    t: Math.round(performance.now() - started),
    ...detail,
  });
  navigator.sendBeacon?.(ENDPOINT, body) || void fetch(ENDPOINT, { method: 'POST', body, keepalive: true });
}

export function bindDeviceLog(): void {
  logDevice('boot', {
    ua: navigator.userAgent,
    dpr: devicePixelRatio,
    viewport: [innerWidth, innerHeight],
    hash: location.hash,
  });

  addEventListener('error', (event) => logDevice('error', { message: event.message, at: `${event.filename}:${event.lineno}` }));
  addEventListener('unhandledrejection', (event) => logDevice('rejection', { message: String(event.reason) }));
  addEventListener('pagehide', () => logDevice('pagehide'));
  document.addEventListener('visibilitychange', () => logDevice('visibility', { hidden: document.hidden }));
  addEventListener('webglcontextlost', () => logDevice('contextlost'), true);

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      logDevice('measure', { name: entry.name, start: Math.round(entry.startTime), ms: Math.round(entry.duration) });
    }
  }).observe({ type: 'measure', buffered: true });
}
