// COMPONENT ONLY trusted fixture. No SDK impersonation, no consent/activation,
// no credentials, native network or paid provider transport. Never task code.
import { parentPort, workerData } from "node:worker_threads";
import { createGoalSdkFetchBroker } from "../../../.tmp/unit/goal-execution-sdk-worker.js";

if (workerData.componentOnly !== true)
	throw new Error("component fixture only");
parentPort.once("message", ({ port }) => {
	void (async () => {
		const life = new AbortController();
		const broker = createGoalSdkFetchBroker({
			port,
			model: workerData.model,
			limits: workerData.limits,
			signal: life.signal,
			onFault() {
				parentPort.postMessage({ componentOnly: true, failed: true });
			},
		});
		Object.defineProperty(globalThis, "fetch", {
			value: broker.fetch,
			writable: false,
			configurable: false,
		});
		try {
			const response = await globalThis.fetch(
				"https://api.openai.com/v1/responses",
				{
					method: "POST",
					body: '{"componentOnly":true}',
					headers: { "content-type": "application/json" },
				},
			);
			const body = await response.text();
			parentPort.postMessage({
				componentOnly: true,
				body,
				emptyEnvironment: Object.keys(process.env).length === 0,
				sameFetch: globalThis.fetch === broker.fetch,
			});
		} catch {
			parentPort.postMessage({ componentOnly: true, failed: true });
		} finally {
			broker.stop();
			port.close();
			parentPort.close();
		}
	})();
});
