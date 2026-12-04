import { types } from "node:util";

const refused = (): never => { throw new Error("Goal private prepared launch custody changed"); };
/** Finite DATA mechanics only. This module has no request map, issuer or grant authority. */
export function launchDataFields(value: object, fields: readonly string[]): unknown[] {
  const descriptors = launchDataDescriptors(value);
  return fields.flatMap(key => { const d = descriptors[key]; return [!!d, d?.value, d?.enumerable, d?.configurable, d?.writable]; });
}
function launchDataDescriptors(value: object): PropertyDescriptorMap {
  if (!value || types.isProxy(value)) return refused();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return refused();
  if (Object.getOwnPropertySymbols(value).length) return refused();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const descriptor of Object.values(descriptors)) if (!("value" in descriptor)) return refused();
  return descriptors;
}
/** Holds original references and all own DATA descriptors, not a serialized digest.
 * No getter invocation, proxy trap, cloning, freezing or normalization of inputs. */
export function captureLaunchData(value: unknown): () => void {
  const seen = new Map<object, { prototype: object | null; descriptors: PropertyDescriptorMap }>();
  const visit = (item: unknown): void => {
    if (typeof item === "function" || typeof item === "symbol") return refused();
    if (item === null || typeof item !== "object" || seen.has(item)) return;
    const descriptors = launchDataDescriptors(item);
    seen.set(item, { prototype: Object.getPrototypeOf(item), descriptors });
    for (const descriptor of Object.values(descriptors)) visit(descriptor.value);
  };
  visit(value);
  return () => {
    for (const [original, snapshot] of seen) {
      const actual = launchDataDescriptors(original), keys = Object.keys(snapshot.descriptors);
      if (Object.getPrototypeOf(original) !== snapshot.prototype || Object.keys(actual).length !== keys.length) return refused();
      for (const key of keys) {
        const before = snapshot.descriptors[key], after = actual[key];
        if (!after || !Object.is(before.value, after.value) || before.enumerable !== after.enumerable ||
            before.configurable !== after.configurable || before.writable !== after.writable) return refused();
      }
    }
  };
}
export function assertLaunchDataKeys(value: object, allowed: readonly string[]): void {
  const descriptors = launchDataDescriptors(value);
  if (Object.keys(descriptors).some(key => !allowed.includes(key))) return refused();
}
/** Non-authority, one-way finite reference move; the caller must prove its own issuer. */
export function createLaunchReferenceCustody<T extends object>(initial: T, observe: () => void) {
  let current = initial, active = true, dispatched = false, transferred = false;
  const sourceCheck = captureLaunchData(initial);
  let check = sourceCheck;
  const currentCheck = (value: T) => {
    if (!active || value !== current) return refused();
    observe(); sourceCheck(); check(); observe();
  };
  const assert = (value: T) => { if (dispatched) return refused(); currentCheck(value); };
  return {
    assert,
    current: currentCheck,
    move(from: T, to: T) {
      assert(from); if (to === from || transferred) return refused();
      const before = launchDataDescriptors(from), after = launchDataDescriptors(to);
      const keys = Object.keys(before).filter(key => key !== "authority");
      if (Object.hasOwn(before, "authority") || !Object.hasOwn(after, "authority") ||
          Object.keys(after).length !== keys.length + 1) return refused();
      for (const key of keys) {
        const a = before[key], b = after[key];
        if (!b || !Object.is(a.value, b.value) || a.enumerable !== b.enumerable ||
            a.configurable !== b.configurable || a.writable !== b.writable) return refused();
      }
      const next = captureLaunchData(to); transferred = true;
      current = to; check = next;
    },
    dispatch(value: T) { assert(value); dispatched = true; },
    retire() { active = false; },
  };
}

/** Fail-only classification, never issuer membership. Do not evaluate legacy getters/proxies. */
export function referencesLaunchDataPaths(value: object, paths: ReadonlySet<string>): boolean {
  if (!paths.size || !value || types.isProxy(value)) return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, "extensions");
  const extensions = descriptor && "value" in descriptor ? descriptor.value : undefined;
  if (!Array.isArray(extensions) || types.isProxy(extensions)) return false;
  return Object.values(Object.getOwnPropertyDescriptors(extensions)).some(d =>
    "value" in d && typeof d.value === "string" && paths.has(d.value));
}
