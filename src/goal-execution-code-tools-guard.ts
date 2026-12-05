// Pre-dispatch context guards for inline code-tools plans. Kept out of the codec module on purpose: the offline
// context-format fingerprint is the codec module's own bytes, so historical detached evidence keeps verifying.
import { codeToolsInputEstimate } from './goal-execution-code-tools-codec.js';
import { SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_V2, SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS,
  type ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';

type Limits = ScienceCodeToolsPlan['limits'];

/** Provider-reported size of the previous request of the same role (input + cacheRead + cacheWrite + output tokens), and the
 * byte estimate of that request's SDK wire. */
export interface CodeToolsKnownContext { readonly tokens: number; readonly bytesEstimate: number }

export const codeToolsUsageDelta = (l: Limits) =>
  l.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA || l.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA_V2;

/** Frame figure checked against maxContextTokens before a dispatch (SDK wire). Default plans: the whole wire counted 1 byte =
 * 1 token plus framingReserveBytes. usage-delta plans, once a role has one known reply: the previous provider-reported tokens
 * plus the bytes added since (1 byte = 1 token) plus a fixed token reserve, never above the default figure. For v2 plans
 * this is only a pre-check; the lane hook bounds every provider body itself (codeToolsBodyGuardTokens). */
export function codeToolsGuardTokens(l: Limits, bytesEstimate: number, known?: CodeToolsKnownContext): number {
  const bytes = bytesEstimate + l.framingReserveBytes;
  if (!codeToolsUsageDelta(l) || !known) return bytes;
  return Math.min(bytes, known.tokens + Math.max(0, bytesEstimate - known.bytesEstimate) + SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS);
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Drops a cache_control breakpoint from one holder object (a system block, a tool definition or a message content block).
 * Breakpoints are request metadata, not content tokens, and move to the newest block every turn. */
const unmark = (v: unknown) => plain(v) && Object.hasOwn(v, 'cache_control')
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'cache_control')) : v;
/** Strips breakpoints only at the provider-defined holder paths; everything else (tool inputs, schemas, key order) is kept
 * exactly, so data that merely contains a "cache_control" key is compared and charged like any other content. */
function normalizeBody(v: unknown): Record<string, unknown> | undefined {
  if (!plain(v)) return undefined;
  const out: Record<string, unknown> = { ...v };
  if (Array.isArray(v.system)) out.system = v.system.map(unmark);
  if (Array.isArray(v.tools)) out.tools = v.tools.map(unmark);
  if (Array.isArray(v.messages)) out.messages = v.messages.map(m => plain(m) && Array.isArray(m.content) ? { ...m, content: m.content.map(unmark) } : m);
  return out;
}
const canonical = (v: unknown) => JSON.stringify(normalizeBody(v) ?? null);

/** The provider body whose usage became known, normalized, with its provider-reported input + cacheRead + cacheWrite + output. */
export interface CodeToolsBodyBaseline { readonly tokens: number; readonly body: Readonly<Record<string, unknown>> }

/** Every provider body of one stream call, normalized. A baseline exists only when all of them are identical, because the
 * reported usage belongs to one of them and the hook cannot tell which. */
export function codeToolsBodyBaseline(bodies: readonly unknown[], tokens: number): CodeToolsBodyBaseline | undefined {
  if (!bodies.length || !Number.isSafeInteger(tokens) || tokens < 0) return undefined;
  const first = canonical(bodies[0]);
  if (!bodies.every(b => canonical(b) === first)) return undefined;
  const body = normalizeBody(bodies[0]);
  return body && Array.isArray(body.messages) ? { tokens, body } : undefined;
}

/** Input-token figure for ONE provider body, checked by the lane hook before send. Default and v1 plans: the whole body counted
 * 1 byte = 1 token plus framingReserveBytes. usage-delta-v2 with a baseline from the previous known call of the same role:
 * baseline tokens + every top-level field whose normalized value changed (charged in full) + every message from the first one
 * that differs from the baseline onward (added or replaced, charged in full) + a fixed token reserve, never above the whole-body
 * figure. Removed content is not credited. */
export function codeToolsBodyGuardTokens(l: Limits, payload: unknown, baseline?: CodeToolsBodyBaseline): number {
  const full = codeToolsInputEstimate(payload) + l.framingReserveBytes;
  if (l.contextEstimate !== SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 || !baseline) return full;
  const now = normalizeBody(payload);
  if (!now || !Array.isArray(now.messages) || !Array.isArray(baseline.body.messages)) return full;
  const before = baseline.body, prior = before.messages as unknown[], messages = now.messages;
  let charged = 0;
  for (const key of Object.keys(now)) {
    if (key === 'messages') continue;
    if (!Object.hasOwn(before, key) || JSON.stringify(now[key]) !== JSON.stringify(before[key])) charged += key.length + 4 + codeToolsInputEstimate(now[key]);
  }
  let same = 0;
  while (same < prior.length && same < messages.length && JSON.stringify(messages[same]) === JSON.stringify(prior[same])) same++;
  for (let i = same; i < messages.length; i++) charged += codeToolsInputEstimate(messages[i]);
  return Math.min(full, baseline.tokens + charged + SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS);
}
