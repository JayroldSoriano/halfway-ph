import posthog from 'posthog-js';

const key = import.meta.env.VITE_POSTHOG_KEY;
const host = import.meta.env.VITE_POSTHOG_HOST;

export const isPostHogEnabled = Boolean(key && host);

if (isPostHogEnabled) {
  posthog.init(key, {
    api_host: host,
    defaults: '2026-08-30',
    capture_exceptions: true,
    logs: {
      serviceName: 'halfway-web',
      environment: import.meta.env.MODE,
    },
  });
} else if (import.meta.env.DEV) {
  if (!key) {
    console.error(new Error('VITE_POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_POSTHOG_KEY is configured'));
  }
  if (!host) {
    console.error(new Error('VITE_POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_POSTHOG_HOST is configured'));
  }
}

export default posthog;
