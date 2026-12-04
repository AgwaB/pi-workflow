import { createHash } from "node:crypto";
import {
	arr,
	digest,
	frozen,
	goalHash,
	goalJson,
	obj,
	one,
	parse,
	positive,
	unique,
	type Check,
} from "./goal-json.js";
import { parseGoalNativeScoreDataText } from "./goal-execution-native-score.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";

/** Explicit output routing DATA only. No receipt, original Goal membership,
 * workspace write permission, runtime publication, approval or science claim. */
export type GoalNativePublicationRecordId =
	| "campaign"
	| "index"
	| "summary"
	| "description";
export interface GoalNativeOutputPublication {
	readonly schema: "goal-native-output-publication-v1";
	readonly unknown: "fence-without-replay";
	readonly outputs: readonly Readonly<{
		path: string;
		record: GoalNativePublicationRecordId;
		format: "json" | "jsonl";
	}>[];
}
export interface GoalNativePreparedPublicationOutput {
	readonly path: string;
	readonly recordId: GoalNativePublicationRecordId;
	readonly recordSha256: string;
	readonly content: string;
	readonly bytes: number;
	readonly sha256: string;
}
export interface GoalNativePreparedPublication {
	readonly schema: "goal-native-prepared-publication-v1";
	readonly outputs: readonly GoalNativePreparedPublicationOutput[];
	readonly hash: string;
}
interface PublicationInput {
	readonly declaration: GoalNativeOutputPublication;
	readonly outputPaths: readonly string[];
	readonly records: readonly Readonly<{
		id: GoalNativePublicationRecordId;
		sha256: string;
		bytes: number;
		text: string;
	}>[];
	readonly maximumFileBytes: number;
}

// Existing workspace file ceiling, not a default or a grant to use that ceiling.
const MAXIMUM_FILE_BYTES = 8192;
const recordId = one("campaign", "index", "summary", "description");
const text: Check = (value) => {
	if (typeof value !== "string")
		throw new Error("Goal publication primitive record text required");
};
const publicationCheck = obj({
	schema: one("goal-native-output-publication-v1"),
	unknown: one("fence-without-replay"),
	outputs: arr(
		obj({
			path: goalWorkspacePathCheck,
			record: recordId,
			format: one("json", "jsonl"),
		}),
		1,
	),
});
function paths(values: readonly string[]): void {
	unique([...values]);
	const folded = values.map((value) => value.toLowerCase());
	unique(folded);
	if (
		folded.some((path) =>
			folded.some((other) => path !== other && path.startsWith(`${other}/`)),
		)
	)
		throw new Error("Goal publication file/ancestor path collision");
}

/** Strict integer Goal JSON owns caller DATA before any field inspection.
 * Text duplicates, proxies, accessors, coercion and undeclared keys refuse.
 * Distinct explicit paths may use the same source record; records remain unique.
 * No filename inference, fallback mapping, sorting or caller mutation. */
export function parseGoalNativeOutputPublication(
	value: unknown,
): GoalNativeOutputPublication {
	const data = parse<GoalNativeOutputPublication>(value, publicationCheck);
	paths(data.outputs.map((output) => output.path));
	return data;
}

const preparationCheck = obj({
	declaration: (value) => {
		// Nested contracts are objects, never a second encoded JSON spelling.
		if (!value || typeof value !== "object" || Array.isArray(value))
			throw new Error("Goal publication declaration object required");
		parseGoalNativeOutputPublication(value);
	},
	outputPaths: arr(goalWorkspacePathCheck, 1),
	records: arr(
		obj({ id: recordId, sha256: digest, bytes: positive, text }),
		1,
		4,
	),
	maximumFileBytes: (value) => {
		positive(value);
		if ((value as number) > MAXIMUM_FILE_BYTES)
			throw new Error("Goal publication workspace byte ceiling exceeded");
	},
});
const sha256 = (value: string): string =>
	createHash("sha256").update(value, "utf8").digest("hex");

/** Pure whole-candidate preflight DATA, NOT publication or permission. Owns all
 * inputs descriptor-first using the unchanged strict integer Goal codec. Finite
 * record JSON is separately validated; output DATA retains its original text
 * without scientific selection. No FS, callbacks, receipts, SDK, partial return,
 * repair or replay. */
export function prepareGoalNativePublicationOutputs(
	value: unknown,
): GoalNativePreparedPublication {
	const data = parse<PublicationInput>(value, preparationCheck);
	paths(data.outputPaths);
	const mappings = data.declaration.outputs;
	if (
		mappings.length !== data.outputPaths.length ||
		mappings.some((mapping, index) => mapping.path !== data.outputPaths[index])
	)
		throw new Error("Goal publication exact whole ordered output paths required");

	const mapped = new Set(mappings.map((mapping) => mapping.record));
	unique(data.records.map((record) => record.id));
	if (
		data.records.length !== mapped.size ||
		data.records.some((record) => !mapped.has(record.id))
	)
		throw new Error("Goal publication exact mapped record set required");
	const records = new Map(data.records.map((record) => [record.id, record]));
	for (const record of data.records) {
		const bytes = Buffer.byteLength(record.text, "utf8");
		if (
			bytes > data.maximumFileBytes ||
			record.bytes !== bytes ||
			record.sha256 !== sha256(record.text)
		)
			throw new Error("Goal publication exact bounded record commitment required");
		// Keep the finite parser's validation ceiling independent of a smaller
		// explicit file bound: its decoded DATA check may re-encode number spelling.
		// Only the exact ORIGINAL text and its actual bytes can become output DATA.
		parseGoalNativeScoreDataText(record.text, MAXIMUM_FILE_BYTES);
	}

	const outputs = mappings.map(
		(mapping): GoalNativePreparedPublicationOutput => {
			const record = records.get(mapping.record);
			if (!record) throw new Error("Goal publication missing mapped record");
			const content = record.text + (mapping.format === "jsonl" ? "\n" : "");
			const bytes = Buffer.byteLength(content, "utf8");
			if (bytes > data.maximumFileBytes)
				throw new Error("Goal publication whole output byte bound exceeded");
			return {
				path: mapping.path,
				recordId: record.id,
				recordSha256: record.sha256,
				content,
				bytes,
				sha256: sha256(content),
			};
		},
	);
	const prepared = {
		schema: "goal-native-prepared-publication-v1" as const,
		outputs,
	};
	// Strict bounded canonical Goal DATA over strings/integers/hashes only. The
	// hash commits schema + ordered outputs (not itself), and confers no authority.
	const result = { ...prepared, hash: goalHash(prepared) };
	goalJson(result); // The complete returned envelope, including hash, is bounded too.
	return frozen(result);
}
