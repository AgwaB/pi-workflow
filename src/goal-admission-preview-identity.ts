// In-process metadata for the exact run of a Goal admission preview. Keep it
// out of the serialized/hashed preview and the host's public confirm arguments.
const runIds = new WeakMap<object, string>();

export function bindGoalAdmissionPreviewRunId(preview: object, runId: string): void {
	runIds.set(preview, runId);
}

export function goalAdmissionPreviewRunId(preview: object): string | undefined {
	return runIds.get(preview);
}
