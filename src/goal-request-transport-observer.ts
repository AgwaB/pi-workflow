import { AsyncLocalStorage } from "node:async_hooks";
import diagnostics from "node:diagnostics_channel";

/** KF (a5 s018, parent decision): a request that provably never left the process cannot be double-billed or ambiguous.
 * Call-scoped outbound-transport observation for ONE provider stream call whose transport the harness cannot inject
 * (an owner extension provider such as @cortexkit/pi-anthropic-auth: its message sends use `deps.fetch ?? globalThis.fetch`
 * and its quota polls the core's global `fetch`, both Node's built-in fetch = undici).
 *
 * Observation is structural, never error text: every outbound attempt Node publishes on its diagnostics channels while
 * the call's async context is active is counted — an undici request (built-in fetch / undici dispatch), a node:http
 * client request, or a new net/tls client socket. Subscribers run synchronously in the publisher's async context, so
 * only work started inside the call (including promises it detaches) is counted; other in-process traffic is not.
 * Any attempt counts as a send (conservative: a connection attempt or quota poll may have left the process). */
export const GOAL_REQUEST_TRANSPORT_CHANNELS = Object.freeze([
  "undici:request:create", "http.client.request.start", "net.client.socket",
]);
interface Scope { sent: number; channels: Set<string> }
const storage = new AsyncLocalStorage<Scope>();
let subscribed = false;
function subscribe(): void {
  if (subscribed) return;
  subscribed = true;
  for (const name of GOAL_REQUEST_TRANSPORT_CHANNELS) {
    diagnostics.subscribe(name, () => {
      const scope = storage.getStore();
      if (scope) { scope.sent++; scope.channels.add(name); }
    });
  }
}
export interface GoalRequestTransportObservation {
  /** Outbound attempts observed so far for this call. */
  sentCount(): number;
  /** Channel names that fired (closed set, for evidence). */
  channels(): string[];
}
/** One scope used for both the call and its consumption (the form the request facade uses). */
export function openGoalRequestTransportScope(): GoalRequestTransportObservation & { run<T>(fn: () => T): T } {
  subscribe();
  const scope: Scope = { sent: 0, channels: new Set() };
  const observation = Object.freeze({
    sentCount: () => scope.sent, channels: () => [...scope.channels].sort(),
    run<T>(fn: () => T): T { return storage.run(scope, fn); },
  });
  return observation;
}
/** KF: wait before re-issuing a provably unsent request (1st..4th re-issue); after the last, the request is UNKNOWN. */
export const GOAL_REQUEST_UNSENT_RETRY_BACKOFF_MS: readonly number[] = Object.freeze([30_000, 120_000, 300_000, 600_000]);
/** Abortable wait: ends early (rejects) when `signal` aborts or `live()` throws (stop/retire), checked every 250 ms. */
export async function waitGoalRequestUnsentBackoff(ms: number, live: () => void, signal?: AbortSignal): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    live();
    if (signal?.aborted) throw new Error("Goal request unsent re-issue wait aborted");
    const left = end - Date.now();
    if (left <= 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.min(left, 250));
      function done() { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}
