import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, SelectList, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { wrapGoalConsentText } from "./goal-consent-summary.js";

type Theme = { bold(text: string): string; fg(color: any, text: string): string };
type Tui = { terminal?: { rows?: number }; requestRender(): void };
type Keys = { matches(data: string, action: any): boolean };

/** One question, with the complete readable consent scrolling above its choices. */
export async function showGoalConsentDialog(ctx: ExtensionContext, title: string, summary: string,
	choices: readonly string[], signal: AbortSignal): Promise<string | undefined> {
	signal.throwIfAborted();
	if (typeof ctx.ui.custom !== "function") {
		// Select hosts receive the complete text, never a clipped substitute.
		const choice = await ctx.ui.select(`${title}\n${summary}`, [...choices], { signal });
		signal.throwIfAborted();
		return choice;
	}
	let removeAbort = () => {};
	try {
		const choice = await ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
			const abort = () => done(undefined);
			signal.addEventListener("abort", abort, { once: true });
			removeAbort = () => signal.removeEventListener("abort", abort);
			const component = new GoalConsentDialog(tui, theme, keys, title, summary, choices, done);
			if (signal.aborted) abort();
			return component;
		});
		signal.throwIfAborted();
		return choice;
	} finally { removeAbort(); }
}

export class GoalConsentDialog {
	private offset = 0;
	private lines: string[] = [];
	private width = 0;
	private page = 1;
	private readonly choices: SelectList;
	readonly capturesViewportInput = true;

	constructor(private readonly tui: Tui, private readonly theme: Theme, private readonly keys: Keys,
		private readonly title: string, private readonly summary: string, choices: readonly string[],
		private readonly done: (choice: string | undefined) => void) {
		const fg = (text: string) => theme.fg("accent", text);
		this.choices = new SelectList(choices.map((value) => ({ value, label: value })), choices.length,
			{ selectedPrefix: fg, selectedText: fg, description: (text) => theme.fg("muted", text),
				scrollInfo: fg, noMatch: fg });
		this.choices.onSelect = (item) => done(item.value);
		this.choices.onCancel = () => done(undefined);
	}

	render(width: number): string[] {
		width = Math.max(1, width);
		if (width !== this.width) {
			this.width = width;
			this.lines = wrapGoalConsentText(this.summary, Math.max(2, width));
		}
		const options = this.choices.render(width);
		this.page = Math.max(1, (this.tui.terminal?.rows ?? process.stdout.rows ?? 40) - options.length - 10);
		this.offset = Math.max(0, Math.min(this.offset, this.lines.length - this.page));
		const end = Math.min(this.lines.length, this.offset + this.page);
		const position = this.lines.length > this.page ? `Read: ${this.offset + 1}–${end} of ${this.lines.length} lines · PgUp/PgDn scroll` : "";
		return [this.theme.bold(stripTerminalSequences(this.title)), "",
			...this.lines.slice(this.offset, end),
			...(position ? [this.theme.fg("muted", position)] : []), "", ...options, "",
			this.theme.fg("muted", "↑↓ choose · Enter confirm · Esc cancel · Home/End read top/bottom")]
			.map((line) => truncateToWidth(line, width));
	}

	handleInput(data: string): void {
		if (matchesKey(data, "pageUp")) this.offset -= this.page;
		else if (matchesKey(data, "pageDown")) this.offset += this.page;
		else if (matchesKey(data, "home")) this.offset = 0;
		else if (matchesKey(data, "end")) this.offset = this.lines.length;
		else if (this.keys.matches(data, "tui.select.cancel") || matchesKey(data, "ctrl+c")) { this.done(undefined); return; }
		else this.choices.handleInput(data);
		this.tui.requestRender();
	}

	invalidate(): void { this.width = 0; this.choices.invalidate(); }
}
