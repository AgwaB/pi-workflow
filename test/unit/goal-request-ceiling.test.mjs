import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Covers only the live exports: budget-note text/insertion and countable models.
// The enforced ceiling is the parent Goal request ledger (see goal-request-budget tests).
const build = resolve(process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit");
const {
	goalRequestBudgetNote, withGoalRequestBudgetNote, GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH, isGoalCeilingCountableModel,
} = await import(pathToFileURL(join(build, "goal-request-ceiling.js")));

const task = { systemPrompt: "sys", messages: [{ role: "user", content: [{ type: "text", text: "task" }], timestamp: 1 }] };

test("budget note is a separate appended harness message; task bytes untouched; template is uniform", () => {
	const original = structuredClone(task);
	for (const used of [0, 1, 79, 80]) {
		const note = goalRequestBudgetNote({ ceiling: 80, used });
		assert.match(note, new RegExp(`used ${used} of 80.*${80 - used} remaining`));
		const context = withGoalRequestBudgetNote(task, note);
		assert.notEqual(context, task);
		assert.equal(context.systemPrompt, task.systemPrompt);
		assert.deepEqual(context.messages.slice(0, -1), task.messages);
		assert.equal(context.messages.at(-1).role, "user");
		assert.equal(context.messages.at(-1).content[0].text, note);
	}
	assert.deepEqual(task, original, "caller context not mutated");
	assert.equal(goalRequestBudgetNote({ ceiling: 80, used: 3 }).replace(/\d+/g, "#"),
		goalRequestBudgetNote({ ceiling: 80, used: 41 }).replace(/\d+/g, "#"));
	assert.match(GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH, /^[a-f0-9]{64}$/);
	assert.throws(() => goalRequestBudgetNote({ ceiling: -1, used: 0 }), /Invalid Goal request budget note values/);
	assert.throws(() => goalRequestBudgetNote({ ceiling: 1, used: 0.5 }), /Invalid Goal request budget note values/);
});

test("only provider/model ids of countable providers are ceiling-countable", () => {
	assert.equal(isGoalCeilingCountableModel("openai/gpt-4o"), true);
	assert.equal(isGoalCeilingCountableModel("anthropic/claude"), true);
	assert.equal(isGoalCeilingCountableModel("unknown/x"), false);
	assert.equal(isGoalCeilingCountableModel("openai"), false);
	assert.equal(isGoalCeilingCountableModel(undefined), false);
});
