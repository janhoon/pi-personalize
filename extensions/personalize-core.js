/**
 * Pure helpers for pi-personalize.
 * Kept in JavaScript so node:test can exercise the patching logic without a TS loader.
 */

export const USER_TARGET = "USER.md";
export const SOUL_TARGET = "SOUL.md";
export const TARGETS = [USER_TARGET, SOUL_TARGET];

export const TARGET_META = Object.freeze({
	[USER_TARGET]: {
		title: "USER.md",
		defaultSection: "Preferences",
		description: "durable facts and preferences about the human user",
	},
	[SOUL_TARGET]: {
		title: "SOUL.md",
		defaultSection: "Behavioral Rules",
		description: "durable operating doctrine for the Pi assistant",
	},
});

export function normalizeTarget(target) {
	if (target === USER_TARGET || target === "USER") return USER_TARGET;
	if (target === SOUL_TARGET || target === "SOUL") return SOUL_TARGET;
	throw new Error(`Unknown self-improvement target: ${target}`);
}

export function defaultSectionForTarget(target) {
	return TARGET_META[normalizeTarget(target)].defaultSection;
}

export function ensureFinalNewline(content) {
	return content.endsWith("\n") ? content : `${content}\n`;
}

export function normalizeBullet(text) {
	const stripped = String(text ?? "")
		.trim()
		.replace(/^[-*+]\s+/, "")
		.trim();
	if (!stripped) {
		throw new Error("Bullet text is required");
	}
	return `- ${stripped}`;
}

function sectionNameFromHeading(line) {
	const match = line.match(/^##\s+(.+?)\s*$/);
	return match?.[1]?.trim();
}

export function findH2Section(lines, section) {
	const wanted = String(section ?? "").trim().toLowerCase();
	if (!wanted) return null;

	for (let index = 0; index < lines.length; index++) {
		const current = sectionNameFromHeading(lines[index]);
		if (!current || current.toLowerCase() !== wanted) continue;

		let end = lines.length;
		for (let next = index + 1; next < lines.length; next++) {
			if (sectionNameFromHeading(lines[next])) {
				end = next;
				break;
			}
		}
		return { start: index, end };
	}

	return null;
}

function createInitialDocument(target, section, bulletOrContent) {
	return `# ${normalizeTarget(target)}\n\n## ${section}\n${bulletOrContent}\n`;
}

function appendSection(content, section, bullet) {
	if (!content.trim()) {
		return `## ${section}\n${bullet}\n`;
	}
	let next = ensureFinalNewline(content);
	if (!next.endsWith("\n\n")) next += "\n";
	return `${next}## ${section}\n${bullet}\n`;
}

function lineMatchesBullet(line, bulletOrText) {
	const trimmed = String(bulletOrText ?? "").trim();
	let normalized;
	try {
		normalized = normalizeBullet(trimmed);
	} catch {
		normalized = trimmed;
	}
	return line.trim() === trimmed || line.trim() === normalized;
}

export function applySelfImprovementPatch(existingContent, patch) {
	const target = normalizeTarget(patch.target);
	const operation = patch.operation;

	if (operation === "rewrite") {
		const nextContent = ensureFinalNewline(String(patch.newContent ?? "").trimEnd());
		if (!nextContent.trim()) {
			return { changed: false, content: existingContent ?? "", error: "newContent is required for rewrite" };
		}
		if ((existingContent ?? "") === nextContent) {
			return { changed: false, content: nextContent, message: `${target} already matches proposed rewrite.` };
		}
		return { changed: true, content: nextContent, message: `Rewrote ${target}.` };
	}

	const section = String(patch.section || defaultSectionForTarget(target)).trim();
	if (!section) {
		return { changed: false, content: existingContent ?? "", error: "section is required" };
	}

	if (operation === "add") {
		let bullet;
		try {
			bullet = normalizeBullet(patch.newText);
		} catch (error) {
			return { changed: false, content: existingContent ?? "", error: error.message };
		}

		if (!existingContent || !existingContent.trim()) {
			return {
				changed: true,
				content: createInitialDocument(target, section, bullet),
				message: `Created ${target} and added bullet to ${section}.`,
			};
		}

		const lines = existingContent.split("\n");
		if (lines.some((line) => line.trim() === bullet)) {
			return {
				changed: false,
				content: ensureFinalNewline(existingContent),
				message: `Exact bullet already exists in ${target}; no change made.`,
			};
		}

		const found = findH2Section(lines, section);
		if (!found) {
			return {
				changed: true,
				content: appendSection(existingContent, section, bullet),
				message: `Added missing ${section} section and bullet to ${target}.`,
			};
		}

		let insertAt = found.end;
		while (insertAt > found.start + 1 && lines[insertAt - 1]?.trim() === "") {
			insertAt--;
		}
		lines.splice(insertAt, 0, bullet);
		return {
			changed: true,
			content: ensureFinalNewline(lines.join("\n").replace(/\n+$/, "\n")),
			message: `Added bullet to ${target} / ${section}.`,
		};
	}

	if (operation === "replace") {
		if (!existingContent || !existingContent.trim()) {
			return { changed: false, content: existingContent ?? "", error: `${target} does not exist or is empty` };
		}
		let newBullet;
		try {
			newBullet = normalizeBullet(patch.newText);
		} catch (error) {
			return { changed: false, content: existingContent, error: error.message };
		}
		const oldText = String(patch.oldText ?? "").trim();
		if (!oldText) {
			return { changed: false, content: existingContent, error: "oldText is required for replace" };
		}

		const lines = existingContent.split("\n");
		const index = lines.findIndex((line) => lineMatchesBullet(line, oldText));
		if (index === -1) {
			return { changed: false, content: existingContent, error: `Could not find exact old bullet in ${target}.` };
		}
		if (lines[index].trim() === newBullet) {
			return { changed: false, content: ensureFinalNewline(existingContent), message: `${target} already contains replacement bullet.` };
		}
		const indent = lines[index].match(/^\s*/)?.[0] ?? "";
		lines[index] = `${indent}${newBullet}`;
		return {
			changed: true,
			content: ensureFinalNewline(lines.join("\n").replace(/\n+$/, "\n")),
			message: `Replaced bullet in ${target}.`,
		};
	}

	if (operation === "remove") {
		if (!existingContent || !existingContent.trim()) {
			return { changed: false, content: existingContent ?? "", error: `${target} does not exist or is empty` };
		}
		const oldText = String(patch.oldText ?? "").trim();
		if (!oldText) {
			return { changed: false, content: existingContent, error: "oldText is required for remove" };
		}
		const lines = existingContent.split("\n");
		const index = lines.findIndex((line) => lineMatchesBullet(line, oldText));
		if (index === -1) {
			return { changed: false, content: existingContent, error: `Could not find exact old bullet in ${target}.` };
		}
		lines.splice(index, 1);
		return {
			changed: true,
			content: ensureFinalNewline(lines.join("\n").replace(/\n+$/, "\n")),
			message: `Removed bullet from ${target}.`,
		};
	}

	return { changed: false, content: existingContent ?? "", error: `Unsupported operation: ${operation}` };
}

const SECRET_PATTERNS = [
	{ name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/i },
	{ name: "GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/ },
	{ name: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
	{ name: "OpenAI-style API key", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
	{ name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
	{ name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
	{ name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
	{
		name: "credential assignment",
		pattern: /\b(?:api[_ -]?key|access[_ -]?token|auth[_ -]?token|password|passwd|secret)\b\s*[:=]\s*[^\s`'\"]{6,}/i,
	},
];

export function detectSensitiveContent(value) {
	const text = String(value ?? "");
	for (const { name, pattern } of SECRET_PATTERNS) {
		if (pattern.test(text)) {
			return { sensitive: true, reason: `Looks like it contains a ${name}.` };
		}
	}
	return { sensitive: false };
}

export function formatPatchSummary(patch) {
	const target = normalizeTarget(patch.target);
	const operation = patch.operation;
	if (operation === "rewrite") return `${target}: rewrite whole file`;
	const section = patch.section || defaultSectionForTarget(target);
	if (operation === "add") return `${target} / ${section}: add ${normalizeBullet(patch.newText)}`;
	if (operation === "replace") return `${target} / ${section}: replace “${patch.oldText}” with ${normalizeBullet(patch.newText)}`;
	if (operation === "remove") return `${target} / ${section}: remove “${patch.oldText}”`;
	return `${target}: ${operation}`;
}
