import {
  goalSdkSyntheticRegimes,
  type GoalSdkSyntheticRegimeId,
} from "./goal-execution-sdk-regimes.js";

/** Pure bounded DATA classification, NOT credential-kind/source-origin evidence,
 * private issuer membership, SDK qualification or paid permission. Production
 * may call this ONLY after the original paid bound lookup and final checks.
 * The metadata helper supplies strict own primitive fields and predeclared IDs;
 * its synthetic keys are NEVER inspected or substituted for the supplied key.
 * No trim, coercion, URL normalization, callback, SDK or credential read.
 */
export function classifyGoalSdkCredentialRegime(
  metadata: unknown,
  key: unknown,
): GoalSdkSyntheticRegimeId {
  const { regimes } = goalSdkSyntheticRegimes(metadata);
  // EXACT admitted host key domain: nonempty bounded primitive string, excluding
  // ASCII controls/space/DEL. Other characters are not normalized or inferred.
  if (
    typeof key !== "string" ||
    key.length < 1 ||
    key.length > 8192 ||
    /[\x00-\x20\x7f]/.test(key)
  )
    throw new Error("Goal SDK credential regime primitive key DATA required");
  const alternative = regimes[1];
  // pi-ai 1.5.2 Anthropic uses includes, NOT startsWith.
  if (alternative?.id === "anthropic-oauth-like" && key.includes("sk-ant-oat"))
    return alternative.id;
  // Only exact direct OpenAI metadata admits this alternative. The helper keeps
  // aliases/trailing slashes distinct; the SDK predicate is NOT startsWith sk-.
  if (alternative?.id === "openai-sign-in-like" && !key.startsWith("sk-"))
    return alternative.id;
  // Codex/Google (and nondirect OpenAI metadata) have one fixed admitted regime.
  return regimes[0].id;
}
