/** Save a model draft only in the validated project directory and only over its own exact bytes. */
import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";

export interface GoalDraftFile {
	readonly bytes: string;
	readonly directory: string;
}

// The child pins its working directory before reading or writing any file. Relative
// operations then cannot follow a replacement of .pi/workflows with a symlink.
// Node has no portable openat/renameat API; a separate cwd avoids process-wide chdir.
const SAVE = String.raw`
const fs = require('node:fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; if (input.length > 4 * 1024 * 1024) process.exit(1); });
process.stdin.on('end', () => {
  let temp;
  try {
    const { name, bytes, previous, directory, parents } = JSON.parse(input);
    const identity = info => String(info.dev) + ':' + String(info.ino);
    if (identity(fs.lstatSync('.')) !== directory) throw new Error('The draft folder changed; nothing was saved.');
    for (const [path, expected] of parents) {
      const info = fs.lstatSync(path);
      if (!info.isDirectory() || info.isSymbolicLink() || identity(info) !== expected)
        throw new Error('The draft folder changed; nothing was saved.');
    }
    let entry;
    try { entry = fs.lstatSync(name); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (entry && (!entry.isFile() || entry.isSymbolicLink())) throw new Error('The draft is not a regular file.');
    if (previous === null && entry) throw new Error('The draft already exists; choose another name.');
    if (previous !== null && (!entry || fs.readFileSync(name, 'utf8') !== previous))
      throw new Error('The draft changed since Pi saved it; choose another name.');
    temp = '.draft-' + require('node:crypto').randomBytes(16).toString('hex') + '.tmp';
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    // Recheck external edits immediately before publication, using the pinned cwd.
    if (previous !== null) {
      const now = fs.lstatSync(name);
      if (!now.isFile() || now.isSymbolicLink() || fs.readFileSync(name, 'utf8') !== previous)
        throw new Error('The draft changed while saving; choose another name.');
      fs.renameSync(temp, name); temp = undefined;
    } else fs.linkSync(temp, name);
    process.stdout.write(JSON.stringify({ directory }));
  } catch (error) {
    process.stderr.write(error.message); process.exitCode = 1;
  } finally { if (temp) try { fs.unlinkSync(temp); } catch {} }
});
`;

/** A narrow filesystem-race test seam; never populated from a draft or persisted. */
let beforeSaveForTests: (() => Promise<void>) | undefined;
export function setGoalDraftSaveHookForTests(hook?: () => Promise<void>): void { beforeSaveForTests = hook; }

export async function saveGoalDraftFile(
	root: string,
	file: string,
	definition: unknown,
	previous: GoalDraftFile | undefined,
	signal: AbortSignal,
): Promise<GoalDraftFile> {
	signal.throwIfAborted();
	const path = relative(resolve(root), resolve(file));
	if (isAbsolute(path) || !/^\.pi\/workflows\/[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u.test(path))
		throw new Error("The draft must be saved inside this project's .pi/workflows folder.");
	root = await realpath(root);
	file = resolve(root, path);
	const parents: Array<[string, string]> = [];
	for (const path of [root, resolve(root, ".pi"), dirname(file)]) {
		const info = await lstat(path);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("The draft folder cannot be a symbolic link.");
		parents.push([path, `${info.dev}:${info.ino}`]);
	}
	const directory = parents.at(-1)![1];
	if (previous && previous.directory !== directory) throw new Error("The draft folder changed; choose another name.");
	const bytes = `${JSON.stringify(definition, null, 2)}\n`;
	const input = JSON.stringify({ name: path.split("/").at(-1), bytes, previous: previous?.bytes ?? null, directory, parents });
	if (Buffer.byteLength(input) > 4 * 1024 * 1024) throw new Error("The Goal draft is too large to save.");
	await beforeSaveForTests?.();
	signal.throwIfAborted();
	await new Promise<void>((accept, reject) => {
		const child = spawn(process.execPath, ["-e", SAVE], { cwd: dirname(file), stdio: ["pipe", "pipe", "pipe"], signal });
		let errorText = "";
		child.stdout.resume();
		child.stderr.on("data", (chunk) => { errorText = (errorText + String(chunk)).slice(-4096); });
		let failure: Error | undefined;
		child.on("error", (error) => { failure = error; });
		child.stdin.on("error", () => undefined); // early child refusal (e.g. a replaced cwd)
		child.on("close", (code) => code === 0 && !failure && !signal.aborted ? accept()
			: reject(failure ?? (signal.aborted ? signal.reason : new Error(errorText || "The draft could not be saved."))));
		child.stdin.end(input);
	});
	// Record only bytes this invocation authored, never a later read of the file.
	return { bytes, directory };
}
