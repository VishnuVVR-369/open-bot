import type { Feature } from "../../core/feature";
import type { Startable } from "../../core/runtime";

/**
 * ChatGPT events' background work: routing each notification to ChatGPT or your devices, sending
 * and retrying deliveries, and ending subscriptions that lapse.
 */
export function chatgptEventsFeature(events: Startable): Feature {
  return {
    name: "chatgpt events",
    async start(runtime) {
      await runtime.start("ChatGPT events", events);
    },
    signals: {},
  };
}
