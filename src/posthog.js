import posthog from 'posthog-js';

const key = import.meta.env.VITE_POSTHOG_KEY;
const host = import.meta.env.VITE_POSTHOG_HOST;

export const isPostHogEnabled = Boolean(key && host);

// Share links carry names and coordinates in the URL hash. Strip any hash
// from every URL-like value before an event leaves the browser.
const stripHash = v => (typeof v === 'string' && v.includes('#') && /^https?:\/\//.test(v) ? v.split('#')[0] : v);
const scrub = obj => {
  if (!obj) return;
  for (const k of Object.keys(obj)) obj[k] = stripHash(obj[k]);
};

if (isPostHogEnabled) {
  posthog.init(key, {
    api_host: host,
    defaults: '2026-08-30',
    // No cookies or local storage: each visit is anonymous and nothing persists.
    persistence: 'memory',
    // Only the named events below; no click or text capture, no recordings.
    autocapture: false,
    disable_session_recording: true,
    capture_exceptions: true,
    before_send: event => {
      if (!event) return event;
      scrub(event.properties);
      scrub(event.$set);
      scrub(event.$set_once);
      return event;
    },
    logs: {
      serviceName: 'halfway-web',
      environment: import.meta.env.MODE,
    },
  });
} else if (import.meta.env.DEV) {
  if (!key) console.warn('VITE_POSTHOG_KEY is not set; analytics are off.');
  if (!host) console.warn('VITE_POSTHOG_HOST is not set; analytics are off.');
}

// `leaving` sends at once: taps that open Google Maps or the share sheet can
// background the page before the normal batch is flushed.
export const track = (event, props, { leaving = false } = {}) => {
  if (isPostHogEnabled) posthog.capture(event, props, leaving ? { send_instantly: true } : undefined);
};

export default posthog;
