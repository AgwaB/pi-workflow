import { types } from "node:util";

/** Bookkeeping only. No SDK origin, effect, request or cleanup authority. The
 * fixed SDK transport admits ONLY completions it created itself; arbitrary
 * credential/UI/driver promises must never be admitted to this collector. */
export interface GoalOwnedResultCollection<T> {
  readonly results: readonly T[];
  readonly missingResults: number;
  readonly cleanupUnresolved: boolean;
}
export function createGoalOwnedResultDrain<T>(maximumResults: number, stopOwned: () => Promise<void>) {
  if (!Number.isSafeInteger(maximumResults) || maximumResults < 1 || maximumResults > 10_000 || typeof stopOwned !== "function")
    throw new Error("Goal owned result drain requires finite original capacity");
  const admitted = new Set<Promise<T>>();
  let retired = false, collection: Promise<GoalOwnedResultCollection<T>> | undefined;
  return Object.freeze({
    admit(completion: Promise<T>): void {
      if (retired) throw new Error("Goal owned result drain retired; no late admission");
      if (types.isProxy(completion) || !types.isPromise(completion) || Object.getPrototypeOf(completion) !== Promise.prototype ||
          ["then", "catch", "constructor"].some(key => Object.hasOwn(completion, key)))
        throw new Error("Goal owned native completion required; no thenable dispatch");
      if (admitted.has(completion)) return;
      if (admitted.size >= maximumResults) throw new Error("Goal owned result capacity exhausted");
      admitted.add(completion);
      void completion.catch(() => undefined);
    },
    retire(): Promise<GoalOwnedResultCollection<T>> {
      if (collection) return collection;
      retired = true;
      let resolve!: (value: GoalOwnedResultCollection<T>) => void;
      collection = new Promise(value => { resolve = value; }); // Publish BEFORE stop/abort reentry.
      let stopped: Promise<void>;
      try { stopped = stopOwned(); } catch { stopped = Promise.reject(new Error("Goal owned cleanup failed")); }
      // Each admitted completion is an SDK-owned wrapper whose credential wait
      // is canceled by stopOwned, not the arbitrary underlying lookup promise.
      void Promise.all([Promise.allSettled([...admitted]), Promise.allSettled([stopped])]).then(([outcomes, cleanup]) => {
        const results: T[] = [];
        let missingResults = 0;
        for (const outcome of outcomes) {
          if (outcome.status === "fulfilled") results.push(outcome.value); else missingResults++;
        }
        resolve(Object.freeze({ results: Object.freeze(results), missingResults,
          cleanupUnresolved: cleanup[0].status === "rejected" }));
      });
      return collection;
    },
  });
}
