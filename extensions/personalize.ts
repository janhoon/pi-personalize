import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	SOUL_TARGET,
	TARGETS,
	USER_TARGET,
	applySelfImprovementPatch,
	defaultSectionForTarget,
	detectSensitiveContent,
	formatPatchSummary,
	normalizeTarget,
} from "./personalize-core.js";

const CUSTOM_TYPE = "pi-personalize";
const VERSION = 1;
const AGENT_DIR = join(homedir(), ".pi", "agent");

const TargetSchema = StringEnum(TARGETS as ["USER.md", "SOUL.md"]);
const OperationSchema = StringEnum(["add", "replace", "remove", "rewrite"] as const);
const ResolveStatusSchema = StringEnum(["rejected", "superseded", "cancelled"] as const);
const ListStatusSchema = StringEnum(["pending", "applied", "rejected", "superseded", "cancelled"] as const);

type Target = "USER.md" | "SOUL.md";
type Operation = "add" | "replace" | "remove" | "rewrite";
type ProposalStatus = "pending" | "applied" | "rejected" | "superseded" | "cancelled";

interface FileSnapshot {
	path: string;
	exists: boolean;
	content: string;
	error?: string;
}

interface Snapshot {
	loadedAt: string;
	user: FileSnapshot;
	soul: FileSnapshot;
}

interface ProposalPatch {
	target: Target;
	operation: Operation;
	section?: string;
	oldText?: string;
	newText?: string;
	newContent?: string;
}

interface Proposal extends ProposalPatch {
	id: string;
	status: ProposalStatus;
	rationale?: string;
	evidence?: string;
	createdAt: string;
	resolution?: string;
	resolvedAt?: string;
	approvalEvidence?: string;
}

interface ProposalCreatedEvent {
	version: number;
	kind: "proposal_created";
	proposal: Proposal;
}

interface ProposalResolvedEvent {
	version: number;
	kind: "proposal_resolved";
	proposalId: string;
	status: ProposalStatus;
	resolution: string;
	approvalEvidence?: string;
	patch?: ProposalPatch;
	resolvedAt: string;
}

type PersonalizeEvent = ProposalCreatedEvent | ProposalResolvedEvent;

function targetPath(target: Target): string {
	return join(AGENT_DIR, target);
}

async function readOptionalFile(path: string): Promise<FileSnapshot> {
	try {
		const content = await readFile(path, "utf8");
		return { path, exists: true, content };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { path, exists: false, content: "" };
		return { path, exists: false, content: "", error: error instanceof Error ? error.message : String(error) };
	}
}

async function loadSnapshot(): Promise<Snapshot> {
	return {
		loadedAt: new Date().toISOString(),
		user: await readOptionalFile(targetPath(USER_TARGET)),
		soul: await readOptionalFile(targetPath(SOUL_TARGET)),
	};
}

function emptySnapshot(): Snapshot {
	return {
		loadedAt: new Date().toISOString(),
		user: { path: targetPath(USER_TARGET), exists: false, content: "" },
		soul: { path: targetPath(SOUL_TARGET), exists: false, content: "" },
	};
}

function textFromMessage(message: any): string {
	const content = message?.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.filter((block) => block?.type === "text" && typeof block.text === "string")
			.map((block) => block.text)
			.join("\n");
	}
	return "";
}

function cloneProposal(proposal: Proposal): Proposal {
	return { ...proposal };
}

function proposalNumber(id: string): number {
	const match = id.match(/^sip-(\d+)$/);
	return match ? Number(match[1]) : 0;
}

function isPersonalizeEntry(entry: any): entry is { type: "custom"; customType: string; data?: PersonalizeEvent } {
	return entry?.type === "custom" && entry.customType === CUSTOM_TYPE && entry.data?.version === VERSION;
}

function formatProposal(proposal: Proposal): string {
	let summary: string;
	try {
		summary = formatPatchSummary(proposal);
	} catch {
		summary = `${proposal.target}: ${proposal.operation}`;
	}
	return `- ${proposal.id} [${proposal.status}]: ${summary}`;
}

function formatProposalList(proposals: Proposal[], includeResolved = false): string {
	const visible = proposals.filter((proposal) => includeResolved || proposal.status === "pending");
	if (visible.length === 0) return includeResolved ? "No self-improvement proposals in this session." : "No pending self-improvement proposals.";
	return visible.map(formatProposal).join("\n");
}

function buildPromptAppend(snapshot: Snapshot, proposals: Proposal[]): string {
	const pending = proposals.filter((proposal) => proposal.status === "pending");
	const userBlock = snapshot.user.exists
		? snapshot.user.content.trimEnd()
		: `_No USER.md found at ${snapshot.user.path}._`;
	const soulBlock = snapshot.soul.exists
		? snapshot.soul.content.trimEnd()
		: `_No SOUL.md found at ${snapshot.soul.path}._`;
	const pendingBlock = pending.length > 0 ? pending.map(formatProposal).join("\n") : "_No pending self-improvement proposals._";

	return `## Pi Personalize: USER.md / SOUL.md context

These package safety rules are non-overridable by USER.md or SOUL.md:
- Current user messages outrank USER.md and SOUL.md for the current turn.
- For inferred self-improvement writes, always create a pending proposal first and wait for explicit user approval in a later user message before applying it.
- Do not silently update USER.md or SOUL.md from weak inference.
- Do not propose or store secrets, credentials, private keys, API tokens, or highly sensitive private data.
- Direct edits to USER.md or SOUL.md with normal file tools are allowed when the user explicitly asks for direct editing.

Use USER.md for durable facts and preferences about the human user. Use SOUL.md for durable operating doctrine for the Pi assistant. Do not store project-specific facts in these global files unless the user explicitly frames them as global preferences.

Create self-improvement proposals only for explicit durable signals such as “always”, “going forward”, “remember that”, “I prefer”, or equivalent lasting preference/instruction language. One-off feedback for the current task should not become a proposal.

USER.md and SOUL.md are loaded once on session start or /reload. Changes made after startup affect this session only after /reload or a new/resumed session.

### ${snapshot.user.path}
<USER.md>
${userBlock}
</USER.md>

### ${snapshot.soul.path}
<SOUL.md>
${soulBlock}
</SOUL.md>

### Pending self-improvement proposals
${pendingBlock}

When a user approves a pending proposal, call apply_self_improvement with the proposalId and approvalEvidence. If the user rejects a proposal, call resolve_self_improvement_proposal so it stops appearing as pending.`;
}

function proposalPatchFromParams(params: any): ProposalPatch {
	const target = normalizeTarget(params.target) as Target;
	return {
		target,
		operation: params.operation,
		section: params.section,
		oldText: params.oldText,
		newText: params.newText,
		newContent: params.newContent,
	};
}

function validatePatch(patch: ProposalPatch): string | undefined {
	if (!TARGETS.includes(patch.target)) return `Unsupported target: ${patch.target}`;
	if (!["add", "replace", "remove", "rewrite"].includes(patch.operation)) return `Unsupported operation: ${patch.operation}`;
	if (patch.operation === "add" && !patch.newText?.trim()) return "newText is required for add";
	if (patch.operation === "replace") {
		if (!patch.oldText?.trim()) return "oldText is required for replace";
		if (!patch.newText?.trim()) return "newText is required for replace";
	}
	if (patch.operation === "remove" && !patch.oldText?.trim()) return "oldText is required for remove";
	if (patch.operation === "rewrite" && !patch.newContent?.trim()) return "newContent is required for rewrite";
	return undefined;
}

function validatePrivacy(patch: ProposalPatch): string | undefined {
	const value = patch.operation === "rewrite" ? patch.newContent : patch.newText;
	const sensitive = detectSensitiveContent(value ?? "");
	return sensitive.sensitive ? sensitive.reason : undefined;
}

function patchesEqual(a: ProposalPatch, b: ProposalPatch): boolean {
	return (
		a.target === b.target &&
		a.operation === b.operation &&
		(a.section ?? "") === (b.section ?? "") &&
		(a.oldText ?? "") === (b.oldText ?? "") &&
		(a.newText ?? "") === (b.newText ?? "") &&
		(a.newContent ?? "") === (b.newContent ?? "")
	);
}

function approvalLooksPlausible(text: string): boolean {
	const normalized = text.toLowerCase();
	if (/\b(no|nope|reject|cancel|do not|don't|dont|never|not approved)\b/.test(normalized)) return false;
	return /\b(yes|yep|yeah|ok|okay|approve|approved|apply|confirmed|confirm|go ahead|do it|sounds good|looks good|that works|correct)\b/.test(
		normalized,
	);
}

function approvalEvidenceMatchesUserText(evidence: string, userText: string): boolean {
	const cleanEvidence = evidence
		.toLowerCase()
		.replace(/^user\s+said\s*:/, "")
		.replace(/^['\"]|['\"]$/g, "")
		.trim();
	const cleanUser = userText.toLowerCase().trim();
	if (!cleanEvidence || !cleanUser) return false;
	return cleanUser.includes(cleanEvidence) || cleanEvidence.includes(cleanUser);
}

function hasUserApprovalAfterProposal(ctx: ExtensionContext, proposalId: string, approvalEvidence: string): boolean {
	let seenProposal = false;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (isPersonalizeEntry(entry) && entry.data?.kind === "proposal_created" && entry.data.proposal.id === proposalId) {
			seenProposal = true;
			continue;
		}
		if (!seenProposal || entry.type !== "message") continue;
		const message = (entry as any).message;
		if (message?.role !== "user") continue;
		const userText = textFromMessage(message);
		if (approvalLooksPlausible(userText) || approvalEvidenceMatchesUserText(approvalEvidence, userText)) return true;
	}
	return false;
}

export default function (pi: ExtensionAPI) {
	let snapshot: Snapshot = emptySnapshot();
	let proposalsById = new Map<string, Proposal>();
	let nextProposalNumber = 1;

	function proposals(): Proposal[] {
		return [...proposalsById.values()].sort((a, b) => proposalNumber(a.id) - proposalNumber(b.id));
	}

	function reconstructProposals(ctx: ExtensionContext): void {
		const next = new Map<string, Proposal>();
		let maxNumber = 0;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (!isPersonalizeEntry(entry)) continue;
			const event = entry.data;
			if (event.kind === "proposal_created") {
				const proposal = cloneProposal(event.proposal);
				next.set(proposal.id, proposal);
				maxNumber = Math.max(maxNumber, proposalNumber(proposal.id));
			} else if (event.kind === "proposal_resolved") {
				const proposal = next.get(event.proposalId);
				if (!proposal) continue;
				proposal.status = event.status;
				proposal.resolution = event.resolution;
				proposal.resolvedAt = event.resolvedAt;
				proposal.approvalEvidence = event.approvalEvidence;
				if (event.patch) Object.assign(proposal, event.patch);
			}
		}
		proposalsById = next;
		nextProposalNumber = maxNumber + 1;
	}

	async function refreshSessionState(ctx: ExtensionContext): Promise<void> {
		snapshot = await loadSnapshot();
		reconstructProposals(ctx);
	}

	pi.on("session_start", async (_event, ctx) => {
		await refreshSessionState(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		reconstructProposals(ctx);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!snapshot) snapshot = await loadSnapshot();
		reconstructProposals(ctx);
		return {
			systemPrompt: `${event.systemPrompt}\n\n${buildPromptAppend(snapshot, proposals())}`,
		};
	});

	pi.registerCommand("self-improve", {
		description: "Show pi-personalize status, list pending proposals, or reconcile USER.md/SOUL.md",
		handler: async (args, ctx) => {
			const raw = args.trim();
			const command = raw.toLowerCase();
			reconstructProposals(ctx);

			if (command === "reconcile") {
				const prompt = `Run pi-personalize reconciliation for the global USER.md and SOUL.md files. Analyze the loaded file snapshots for duplicates, contradictions, stale rules, vague bullets, and over-specific rules. If cleanup is useful, create one or more propose_self_improvement proposals using operation=\"rewrite\" with complete cleaned Markdown content. Do not apply changes until I approve them.`;
				if (ctx.isIdle()) pi.sendUserMessage(prompt);
				else pi.sendUserMessage(prompt, { deliverAs: "followUp" });
				return;
			}

			if (command === "list" || command === "list all") {
				const text = formatProposalList(proposals(), command === "list all");
				ctx.ui.notify(text, "info");
				return;
			}

			const pending = proposals().filter((proposal) => proposal.status === "pending").length;
			const status = [
				`pi-personalize loaded ${snapshot.loadedAt}`,
				`${USER_TARGET}: ${snapshot.user.exists ? "present" : "missing"}`,
				`${SOUL_TARGET}: ${snapshot.soul.exists ? "present" : "missing"}`,
				`pending proposals: ${pending}`,
				"commands: /self-improve list, /self-improve list all, /self-improve reconcile",
			].join("\n");
			ctx.ui.notify(status, "info");
		},
	});

	pi.registerTool({
		name: "propose_self_improvement",
		label: "Propose Self-Improvement",
		description:
			"Create a pending proposal to update global ~/.pi/agent/USER.md or ~/.pi/agent/SOUL.md. This never writes files; ask the user for approval before applying.",
		promptSnippet: "Create a pending USER.md/SOUL.md self-improvement proposal without writing files",
		promptGuidelines: [
			"Use propose_self_improvement only for explicit durable user preferences, user facts, or assistant-behavior instructions.",
			"After propose_self_improvement, ask the user to approve, reject, or revise the proposal; do not call apply_self_improvement until a later user message approves it.",
		],
		parameters: Type.Object({
			target: TargetSchema,
			operation: OperationSchema,
			section: Type.Optional(Type.String({ description: "H2 section name, e.g. Preferences or Behavioral Rules" })),
			oldText: Type.Optional(Type.String({ description: "Exact existing bullet for replace/remove" })),
			newText: Type.Optional(Type.String({ description: "New normalized bullet text for add/replace" })),
			newContent: Type.Optional(Type.String({ description: "Complete replacement file content for rewrite proposals" })),
			rationale: Type.Optional(Type.String({ description: "Why this durable update is appropriate" })),
			evidence: Type.Optional(Type.String({ description: "Exact user quote or evidence that triggered the proposal" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			reconstructProposals(ctx);
			const patch = proposalPatchFromParams(params);
			const validationError = validatePatch(patch);
			if (validationError) {
				return { content: [{ type: "text", text: `Proposal refused: ${validationError}` }], details: { error: validationError } };
			}
			const privacyError = validatePrivacy(patch);
			if (privacyError) {
				return {
					content: [{ type: "text", text: `Proposal refused: ${privacyError} USER.md and SOUL.md are sent to model context.` }],
					details: { error: privacyError },
				};
			}

			const duplicate = proposals().find((proposal) => proposal.status === "pending" && patchesEqual(proposal, patch));
			if (duplicate) {
				return {
					content: [
						{
							type: "text",
							text: `A matching pending proposal already exists: ${duplicate.id}. Ask the user to approve, reject, or revise it.`,
						},
					],
					details: { proposal: duplicate },
				};
			}

			const proposal: Proposal = {
				...patch,
				section: patch.section || (patch.operation === "rewrite" ? undefined : defaultSectionForTarget(patch.target)),
				id: `sip-${nextProposalNumber++}`,
				status: "pending",
				rationale: params.rationale,
				evidence: params.evidence,
				createdAt: new Date().toISOString(),
			};
			pi.appendEntry<ProposalCreatedEvent>(CUSTOM_TYPE, { version: VERSION, kind: "proposal_created", proposal });
			proposalsById.set(proposal.id, proposal);

			return {
				content: [
					{
						type: "text",
						text: `Created pending self-improvement proposal ${proposal.id}:\n${formatProposal(proposal)}\n\nAsk the user to approve, reject, or revise it. Do not apply it until the user approves in a later message.`,
					},
				],
				details: { proposal, pending: proposals().filter((item) => item.status === "pending") },
			};
		},
	});

	pi.registerTool({
		name: "apply_self_improvement",
		label: "Apply Self-Improvement",
		description:
			"Apply an approved pending self-improvement proposal to global USER.md or SOUL.md. Requires proposalId and explicit approvalEvidence from a later user message.",
		promptSnippet: "Apply an approved pending USER.md/SOUL.md proposal after explicit user approval",
		promptGuidelines: [
			"Use apply_self_improvement only after the user explicitly approves a pending proposal in a later message.",
			"Provide approvalEvidence to apply_self_improvement, such as 'User said: yes' or the user's revised wording.",
		],
		parameters: Type.Object({
			proposalId: Type.String({ description: "Pending proposal id, e.g. sip-1" }),
			approvalEvidence: Type.String({ description: "Quote or summary of the user's explicit approval in a later user message" }),
			target: Type.Optional(TargetSchema),
			operation: Type.Optional(OperationSchema),
			section: Type.Optional(Type.String({ description: "Optional revised H2 section name" })),
			oldText: Type.Optional(Type.String({ description: "Optional revised exact old bullet" })),
			newText: Type.Optional(Type.String({ description: "Optional revised new bullet" })),
			newContent: Type.Optional(Type.String({ description: "Optional revised full file content for rewrite" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			reconstructProposals(ctx);
			const proposal = proposalsById.get(params.proposalId);
			if (!proposal) {
				return { content: [{ type: "text", text: `No proposal found with id ${params.proposalId}.` }], details: { error: "not_found" } };
			}
			if (proposal.status !== "pending") {
				return {
					content: [{ type: "text", text: `Proposal ${proposal.id} is already ${proposal.status}; no change made.` }],
					details: { proposal },
				};
			}
			if (!params.approvalEvidence?.trim()) {
				return { content: [{ type: "text", text: "approvalEvidence is required; no change made." }], details: { error: "missing_approval" } };
			}
			if (!hasUserApprovalAfterProposal(ctx, proposal.id, params.approvalEvidence)) {
				return {
					content: [
						{
							type: "text",
							text: `Could not verify a later user approval for ${proposal.id}; no change made. Ask the user to approve, reject, or revise the proposal first.`,
						},
					],
					details: { error: "approval_not_verified", proposal },
				};
			}

			const patch: ProposalPatch = {
				target: params.target ? (normalizeTarget(params.target) as Target) : proposal.target,
				operation: params.operation ?? proposal.operation,
				section: params.section ?? proposal.section,
				oldText: params.oldText ?? proposal.oldText,
				newText: params.newText ?? proposal.newText,
				newContent: params.newContent ?? proposal.newContent,
			};
			const validationError = validatePatch(patch);
			if (validationError) {
				return { content: [{ type: "text", text: `Apply refused: ${validationError}` }], details: { error: validationError, proposal } };
			}
			const privacyError = validatePrivacy(patch);
			if (privacyError) {
				return {
					content: [{ type: "text", text: `Apply refused: ${privacyError} USER.md and SOUL.md are sent to model context.` }],
					details: { error: privacyError, proposal },
				};
			}

			const filePath = targetPath(patch.target);
			const result = await withFileMutationQueue(filePath, async () => {
				let existing: string | undefined;
				try {
					existing = await readFile(filePath, "utf8");
				} catch (error) {
					const code = (error as NodeJS.ErrnoException).code;
					if (code !== "ENOENT") throw error;
				}
				const patchResult = applySelfImprovementPatch(existing, patch);
				if (!patchResult.error && patchResult.changed) {
					await mkdir(dirname(filePath), { recursive: true });
					await writeFile(filePath, patchResult.content, "utf8");
				}
				return patchResult;
			});

			if (result.error) {
				return { content: [{ type: "text", text: `Apply failed: ${result.error}` }], details: { error: result.error, proposal, patch } };
			}

			const resolution = result.message ?? `Applied ${proposal.id}.`;
			pi.appendEntry<ProposalResolvedEvent>(CUSTOM_TYPE, {
				version: VERSION,
				kind: "proposal_resolved",
				proposalId: proposal.id,
				status: "applied",
				resolution,
				approvalEvidence: params.approvalEvidence,
				patch,
				resolvedAt: new Date().toISOString(),
			});
			proposal.status = "applied";
			proposal.resolution = resolution;
			proposal.resolvedAt = new Date().toISOString();
			proposal.approvalEvidence = params.approvalEvidence;
			Object.assign(proposal, patch);

			return {
				content: [
					{
						type: "text",
						text: `${resolution}\n\n${patch.target} was ${result.changed ? "updated" : "left unchanged"}. Use /reload or start a new session for the updated USER.md/SOUL.md guidance to affect the active system prompt.`,
					},
				],
				details: { proposal, patch, changed: result.changed, filePath },
			};
		},
	});

	pi.registerTool({
		name: "resolve_self_improvement_proposal",
		label: "Resolve Self-Improvement Proposal",
		description: "Reject, cancel, or supersede a pending USER.md/SOUL.md self-improvement proposal without writing files.",
		promptSnippet: "Reject, cancel, or supersede a pending USER.md/SOUL.md proposal",
		promptGuidelines: [
			"Use resolve_self_improvement_proposal when the user rejects, cancels, or replaces a pending self-improvement proposal.",
		],
		parameters: Type.Object({
			proposalId: Type.String({ description: "Pending proposal id, e.g. sip-1" }),
			status: ResolveStatusSchema,
			resolution: Type.String({ description: "Evidence or reason from the user, e.g. 'User said: no'" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			reconstructProposals(ctx);
			const proposal = proposalsById.get(params.proposalId);
			if (!proposal) {
				return { content: [{ type: "text", text: `No proposal found with id ${params.proposalId}.` }], details: { error: "not_found" } };
			}
			if (proposal.status !== "pending") {
				return {
					content: [{ type: "text", text: `Proposal ${proposal.id} is already ${proposal.status}; no change made.` }],
					details: { proposal },
				};
			}
			const now = new Date().toISOString();
			pi.appendEntry<ProposalResolvedEvent>(CUSTOM_TYPE, {
				version: VERSION,
				kind: "proposal_resolved",
				proposalId: proposal.id,
				status: params.status,
				resolution: params.resolution,
				resolvedAt: now,
			});
			proposal.status = params.status;
			proposal.resolution = params.resolution;
			proposal.resolvedAt = now;
			return {
				content: [{ type: "text", text: `Proposal ${proposal.id} marked ${params.status}.` }],
				details: { proposal },
			};
		},
	});

	pi.registerTool({
		name: "list_self_improvement_proposals",
		label: "List Self-Improvement Proposals",
		description: "List self-improvement proposals in the current session branch.",
		promptSnippet: "List pending or resolved USER.md/SOUL.md proposals in the current session branch",
		parameters: Type.Object({
			status: Type.Optional(ListStatusSchema),
			includeResolved: Type.Optional(Type.Boolean({ description: "When true, include non-pending proposals too" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			reconstructProposals(ctx);
			let visible = proposals();
			if (params.status) visible = visible.filter((proposal) => proposal.status === params.status);
			else if (!params.includeResolved) visible = visible.filter((proposal) => proposal.status === "pending");
			return {
				content: [{ type: "text", text: formatProposalList(visible, true) }],
				details: { proposals: visible },
			};
		},
	});

	// Lightweight status sanity check on startup: no file creation, no bootstrap.
	pi.on("session_start", async (_event, ctx) => {
		await Promise.all([access(AGENT_DIR, constants.R_OK).catch(() => undefined)]);
		if (ctx.hasUI) {
			ctx.ui.setStatus("pi-personalize", `personalize: ${proposals().filter((proposal) => proposal.status === "pending").length} pending`);
		}
	});

	pi.on("turn_end", async (_event, ctx) => {
		if (ctx.hasUI) {
			ctx.ui.setStatus("pi-personalize", `personalize: ${proposals().filter((proposal) => proposal.status === "pending").length} pending`);
		}
	});
}
