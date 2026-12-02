import posthog, { isPostHogEnabled } from './posthog.js';

export const posthogLogger = {
  info(message, attributes) {
    if (isPostHogEnabled) posthog.logger.info(message, attributes);
  },
};
