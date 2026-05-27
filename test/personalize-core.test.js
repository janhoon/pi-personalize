import assert from "node:assert/strict";
import test from "node:test";
import {
	SOUL_TARGET,
	USER_TARGET,
	applySelfImprovementPatch,
	detectSensitiveContent,
	findH2Section,
	normalizeBullet,
} from "../extensions/personalize-core.js";

test("normalizeBullet converts plain text to a markdown bullet", () => {
	assert.equal(normalizeBullet("Prefers Vue over React."), "- Prefers Vue over React.");
	assert.equal(normalizeBullet("- Prefers Vue over React."), "- Prefers Vue over React.");
});

test("create missing USER.md on first approved add", () => {
	const result = applySelfImprovementPatch(undefined, {
		target: USER_TARGET,
		operation: "add",
		section: "Preferences",
		newText: "Prefers Vue over React.",
	});
	assert.equal(result.changed, true);
	assert.equal(result.content, "# USER.md\n\n## Preferences\n- Prefers Vue over React.\n");
});

test("add missing section to existing file", () => {
	const result = applySelfImprovementPatch("# USER.md\n\n## Environment\n- Uses Linux.\n", {
		target: USER_TARGET,
		operation: "add",
		section: "Preferences",
		newText: "Prefers pnpm.",
	});
	assert.equal(result.changed, true);
	assert.equal(result.content, "# USER.md\n\n## Environment\n- Uses Linux.\n\n## Preferences\n- Prefers pnpm.\n");
});

test("add bullet to existing section without reformatting other sections", () => {
	const before = "# SOUL.md\n\nIntro note.\n\n## Behavioral Rules\n- Ask one question at a time.\n\n## Workflow Rules\n- Confirm broad changes.\n";
	const result = applySelfImprovementPatch(before, {
		target: SOUL_TARGET,
		operation: "add",
		section: "Behavioral Rules",
		newText: "Be concise by default.",
	});
	assert.equal(result.changed, true);
	assert.equal(
		result.content,
		"# SOUL.md\n\nIntro note.\n\n## Behavioral Rules\n- Ask one question at a time.\n- Be concise by default.\n\n## Workflow Rules\n- Confirm broad changes.\n",
	);
});

test("replace exact bullet", () => {
	const result = applySelfImprovementPatch("# SOUL.md\n\n## Behavioral Rules\n- Be brief.\n", {
		target: SOUL_TARGET,
		operation: "replace",
		oldText: "- Be brief.",
		newText: "Be concise by default.",
	});
	assert.equal(result.changed, true);
	assert.equal(result.content, "# SOUL.md\n\n## Behavioral Rules\n- Be concise by default.\n");
});

test("remove exact bullet", () => {
	const result = applySelfImprovementPatch("# USER.md\n\n## Preferences\n- Prefers Vue.\n- Prefers pnpm.\n", {
		target: USER_TARGET,
		operation: "remove",
		oldText: "Prefers Vue.",
	});
	assert.equal(result.changed, true);
	assert.equal(result.content, "# USER.md\n\n## Preferences\n- Prefers pnpm.\n");
});

test("exact duplicate add is a no-op", () => {
	const before = "# USER.md\n\n## Preferences\n- Prefers Vue over React.\n";
	const result = applySelfImprovementPatch(before, {
		target: USER_TARGET,
		operation: "add",
		section: "Preferences",
		newText: "Prefers Vue over React.",
	});
	assert.equal(result.changed, false);
	assert.equal(result.content, before);
});

test("rewrite replaces whole content", () => {
	const result = applySelfImprovementPatch("# USER.md\n\n## Preferences\n- Old.\n", {
		target: USER_TARGET,
		operation: "rewrite",
		newContent: "# USER.md\n\n## Preferences\n- New.",
	});
	assert.equal(result.changed, true);
	assert.equal(result.content, "# USER.md\n\n## Preferences\n- New.\n");
});

test("findH2Section returns section bounds", () => {
	const lines = ["# USER.md", "", "## Preferences", "- A", "", "## Environment", "- B"];
	assert.deepEqual(findH2Section(lines, "preferences"), { start: 2, end: 5 });
});

test("detectSensitiveContent catches obvious secrets", () => {
	assert.equal(detectSensitiveContent("api_key: sk-abcdefghijklmnopqrstuvwxyz").sensitive, true);
	assert.equal(detectSensitiveContent("Prefers concise answers.").sensitive, false);
});
