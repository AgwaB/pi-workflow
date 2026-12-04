import { createHash } from "node:crypto";

const MAX_RECORD_BYTES = 128 * 1024 * 1024;
// Worst-case JSON escaping is six bytes per input byte. This keeps the entire
// page DATA response below the existing SDK's 16KiB tool-content string limit.
export const GOAL_NATIVE_EVIDENCE_PAGE_BYTES = 2048;
export interface GoalNativeEvidencePage {
  readonly schema: "goal-native-evidence-page-v1";
  readonly sha256: string;
  readonly totalBytes: number;
  readonly offset: number;
  readonly bytes: number;
  readonly nextOffset: number;
  readonly eof: boolean;
  readonly text: string;
}

/** Exact UTF-8 DATA pagination ONLY. No cache, redaction, normalization, source
 * origin, receipt/capture/Goal/SDK/read/effect permission is minted here.
 * The fixed host must first read via its ORIGINAL catalog/opaque receipt; never
 * treat a hash or caller-provided text as authentic SDK/approval evidence.
 * This does not install a tool. Its reader must retain original authorization,
 * current filesystem checks, request/tool accounting and whole-record custody.
 *
 * Pages preserve every byte with explicit continuation/EOF. Mid-scalar offsets
 * refuse instead of skipping bytes. Whole-record validation/hash is deliberate;
 * this is bounded DATA processing, not constant-memory or OS isolation proof. */
export function pageGoalNativeEvidenceData(text: string, offset: number): Readonly<GoalNativeEvidencePage> {
  if (typeof text !== "string" || typeof offset !== "number" || !Number.isSafeInteger(offset) || Object.is(offset, -0) || offset < 0)
    throw new Error("Goal native evidence page requires primitive DATA and an exact byte offset");
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes > MAX_RECORD_BYTES || offset > totalBytes)
    throw new Error("Goal native evidence page exceeds exact record/offset bounds");
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text))
    throw new Error("Goal native evidence page requires lossless UTF-8 DATA");
  const data = Buffer.from(text, "utf8");
  if (offset < totalBytes && (data[offset] & 0xc0) === 0x80)
    throw new Error("Goal native evidence page offset splits a UTF-8 scalar");
  let end = Math.min(totalBytes, offset + GOAL_NATIVE_EVIDENCE_PAGE_BYTES);
  while (end < totalBytes && (data[end] & 0xc0) === 0x80) end--;
  if (end < offset || (end === offset && offset !== totalBytes))
    throw new Error("Goal native evidence page cannot make lossless progress");
  return Object.freeze({ schema: "goal-native-evidence-page-v1" as const,
    sha256: createHash("sha256").update(data).digest("hex"), totalBytes, offset,
    bytes: end - offset, nextOffset: end, eof: end === totalBytes,
    text: data.subarray(offset, end).toString("utf8") });
}
