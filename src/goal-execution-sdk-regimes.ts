import { sdkFields } from "./goal-execution-sdk-realm.js";

/** Pure synthetic fixture DATA, never credentials, actual auth-kind detection,
 * SDK/source qualification, an original observation handle or paid permission.
 * Only fixed fake-SSE callers may use these values. No auth backend, env, SDK
 * import/execution, network, original lifetime or request budget is consulted.
 *
 * Version-bound to inspected pi-ai1.5.2 adapter predicates. A later original
 * producer must independently pin that actual SDK/source/Node identity. This
 * selector cannot establish it, and does not enumerate every provider overlay.
 */
export type GoalSdkSyntheticRegimeId =
  | "api-key-like"
  | "anthropic-oauth-like"
  | "openai-sign-in-like"
  | "codex-unsigned-jwt";
export interface GoalSdkSyntheticRegime {
  readonly id: GoalSdkSyntheticRegimeId;
  readonly syntheticKey: string;
}
export interface GoalSdkSyntheticRegimes {
  readonly schema: "goal-sdk-synthetic-regimes-v1";
  readonly sourceAssumption: "pi-ai-1.5.2-adapter-predicates";
  readonly actualCredentialKind: "unresolved-not-observed";
  readonly regimes: readonly Readonly<GoalSdkSyntheticRegime>[];
}
const SYNTHETIC_KEY_LIKE = "sk-synthetic-sdk-observation-not-a-provider-credential";
const ANTHROPIC_OAUTH = "sk-ant-oat-synthetic-sdk-observation-not-a-provider-credential";
const OPENAI_SIGN_IN = "synthetic-sdk-observation-not-a-provider-credential";
const CODEX_JWT = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from('{"https://api.openai.com/auth":{"chatgpt_account_id":"offline-account"}}').toString("base64url")}.synthetic-not-a-credential`;
function row(id: GoalSdkSyntheticRegimeId, syntheticKey: string): Readonly<GoalSdkSyntheticRegime> {
  return Object.freeze({ id, syntheticKey });
}
/** Exact own primitive metadata subset ONLY: {api,provider,baseUrl}. No URL
 * normalization/credential probe: OpenAI's inspected predicate compares the
 * original provider/baseUrl strings exactly. Full model/URL validation remains
 * the original SDK metadata boundary's job, not authority from this DATA list.
 * Missing/extra/accessor/proxy/nonprimitive input refuses without coercion.
 */
export function goalSdkSyntheticRegimes(value: unknown): Readonly<GoalSdkSyntheticRegimes> {
  const data = sdkFields(value, ["api", "provider", "baseUrl"]);
  if (typeof data.api !== "string" || typeof data.provider !== "string" ||
      !data.provider.length || data.provider.length > 256 ||
      typeof data.baseUrl !== "string" || !data.baseUrl.length || data.baseUrl.length > 8192)
    throw new Error("Goal SDK synthetic regime metadata DATA required");
  let regimes: Readonly<GoalSdkSyntheticRegime>[];
  switch (data.api) {
    case "anthropic-messages":
      // PUBLIC anthropic-messages.js:964-965 uses includes("sk-ant-oat").
      // Some provider-specific paths may produce equal wires for both fixtures;
      // this is a list of synthetic inputs, NOT proof of distinct/valid auth.
      regimes = [row("api-key-like", SYNTHETIC_KEY_LIKE), row("anthropic-oauth-like", ANTHROPIC_OAUTH)];
      break;
    case "openai-responses":
      regimes = [row("api-key-like", SYNTHETIC_KEY_LIKE)];
      // PUBLIC openai-responses.js:26-30: do NOT normalize a slash/host alias
      // into this exact predicate or infer actual kind from metadata alone.
      if (data.provider === "openai" && data.baseUrl === "https://api.openai.com/v1")
        regimes.push(row("openai-sign-in-like", OPENAI_SIGN_IN));
      break;
    case "openai-codex-responses":
      regimes = [row("codex-unsigned-jwt", CODEX_JWT)];
      break;
    case "google-generative-ai":
      // The inspected adapter receives an explicit apiKey; no OAuth refresh or
      // alternate Google API/provider is invented or substituted here.
      regimes = [row("api-key-like", SYNTHETIC_KEY_LIKE)];
      break;
    default:
      throw new Error("Goal SDK synthetic regime API unsupported");
  }
  return Object.freeze({
    schema: "goal-sdk-synthetic-regimes-v1",
    sourceAssumption: "pi-ai-1.5.2-adapter-predicates",
    actualCredentialKind: "unresolved-not-observed",
    regimes: Object.freeze(regimes),
  });
}
