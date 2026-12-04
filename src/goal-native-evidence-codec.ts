import { createHash } from "node:crypto";
import { types } from "node:util";
import { GOAL_NATIVE_EVIDENCE_LIMITS } from "./goal-native-evidence-store.js";

/** Large finite SDK DATA only. Not authority JSON, an SDK-origin receipt,
 * approval, budget, authentication or a reason to trust actor-supplied scores. */
export interface GoalNativeEvidenceData {
  readonly text: string;
  readonly bytes: number;
  readonly sha256: string;
}
const MAX_NODES = 262_144;
const MAX_DEPTH = 64;
/** Count the exact JSON spelling BEFORE allocating that spelling. Lone UTF-16
 * surrogates explicitly refuse instead of silently replacing source content. */
function stringBytes(value: string, add: (bytes: number) => void): void {
  add(2);
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit === 34 || unit === 92 || [8, 9, 10, 12, 13].includes(unit)) add(2);
    else if (unit < 32) add(6);
    else if (unit < 128) add(1);
    else if (unit < 2048) add(2);
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("Goal native evidence invalid UTF-16");
      add(4);
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new Error("Goal native evidence invalid UTF-16");
    else add(3);
  }
}

/** Strict descriptor-only two-pass JSON. No getters, proxies, toJSON, holes,
 * undefined omission, function/symbol/bigint coercion or truncation. Finite
 * fractional numbers and -0 are DATA, not authority counters. Large strings
 * remain intact; the byte cap is proved before whole JSON text/buffers exist.
 * Node counts/depth bound traversal; this is not a universal JS heap hard cap.
 * Caller must separately prove original SDK result custody before cataloging. */
export function encodeGoalNativeEvidenceData(value: unknown, maximumBytes: number): Readonly<GoalNativeEvidenceData> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 ||
      maximumBytes > GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecordBytes)
    throw new Error("Goal native evidence DATA byte limit required");
  const run = (collect: boolean): { bytes: number; parts: string[] } => {
    let bytes = 0, nodes = 0;
    const parts: string[] = [], active = new Set<object>();
    const add = (count: number) => {
      if (count > maximumBytes - bytes) throw new Error("Goal native evidence DATA byte capacity exhausted");
      bytes += count;
    };
    const token = (text: string) => { add(text.length); if (collect) parts.push(text); };
    const string = (text: string) => {
      if (text.length > maximumBytes - bytes) throw new Error("Goal native evidence DATA byte capacity exhausted");
      stringBytes(text, add);
      if (collect) parts.push(JSON.stringify(text));
    };
    const visit = (item: unknown, depth: number): void => {
      if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error("Goal native evidence DATA complexity limit");
      if (item === null) { token("null"); return; }
      if (typeof item === "boolean") { token(item ? "true" : "false"); return; }
      if (typeof item === "string") { string(item); return; }
      if (typeof item === "number" && Number.isFinite(item)) {
        token(Object.is(item, -0) ? "-0" : JSON.stringify(item)); return;
      }
      if (!item || typeof item !== "object" || types.isProxy(item) || active.has(item))
        throw new Error("Goal native evidence non-DATA value");
      const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
      if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
        throw new Error("Goal native evidence non-DATA prototype");
      const keys = Reflect.ownKeys(item);
      if (keys.length > MAX_NODES || keys.some(key => typeof key !== "string"))
        throw new Error("Goal native evidence non-DATA keys/complexity");
      const descriptors = Object.getOwnPropertyDescriptors(item);
      for (const key of keys as string[]) {
        const descriptor = descriptors[key];
        if (!("value" in descriptor) || !descriptor.enumerable && !(array && key === "length"))
          throw new Error("Goal native evidence accessor/hidden DATA field");
      }
      active.add(item);
      if (array) {
        const length = descriptors.length.value;
        if (!Number.isSafeInteger(length) || length < 0 || length > MAX_NODES || keys.length !== length + 1 ||
            keys[length] !== "length" || keys.slice(0, length).some((key, index) => key !== String(index)))
          throw new Error("Goal native evidence sparse/extended DATA array");
        token("[");
        for (let index = 0; index < length; index++) {
          if (index) token(",");
          visit(descriptors[String(index)].value, depth + 1);
        }
        token("]");
      } else {
        token("{");
        for (let index = 0; index < keys.length; index++) {
          if (index) token(",");
          const key = keys[index] as string;
          string(key); token(":"); visit(descriptors[key].value, depth + 1);
        }
        token("}");
      }
      active.delete(item);
    };
    visit(value, 0);
    return { bytes, parts };
  };
  const checked = run(false), encoded = run(true), text = encoded.parts.join("");
  if (encoded.bytes !== checked.bytes || Buffer.byteLength(text, "utf8") !== checked.bytes)
    throw new Error("Goal native evidence DATA encoding changed");
  return Object.freeze({ text, bytes: checked.bytes,
    sha256: createHash("sha256").update(text, "utf8").digest("hex") });
}
