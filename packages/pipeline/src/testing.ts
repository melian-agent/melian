/**
 * Test helpers for code built on the pipeline harness: a scripted model provider and pi-ai's builders for its replies.
 * Kept out of the package's main entry so runtime callers never see them.
 *
 * @module
 */
import {
	type AssistantMessage,
	type FauxProviderHandle,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type Message,
	type Model,
	normalizeContext,
	type RegisterFauxProviderOptions,
} from "@earendil-works/pi-ai";
import { createModels, type MutableModels } from "@earendil-works/pi-ai/models";
import type { NamedCredential, Verification } from "@melian-agent/core";
import { MelianCredentialStore, PiCredentialStore } from "./credentials.ts";
import type { CredentialStore, ModelRef } from "./harness.ts";
import { maxDiffPaths, unreadWording } from "./lens-tools.ts";
import { modelsOf, type ReviewModels, wrapModels } from "./models.ts";
import type { ProbePolicy, ProbeSandbox } from "./probe.ts";
import { verifierMarker } from "./verification-instructions.ts";

export { type FauxProviderHandle, fauxAssistantMessage, fauxToolCall, normalizeContext } from "@earendil-works/pi-ai";
export { builtinProviders } from "@earendil-works/pi-ai/providers/all";
export { createSession } from "@earendil-works/pi-durable";
export { registerStorageConformance } from "@earendil-works/pi-durable/testing";

/**
 * How a fake lens reads the files it is given. By default the provider answers what Melian tells a lens of the files it
 * has not read: it reads each and finds nothing more, and neither counts those requests nor takes a scripted reply for
 * them. `"itself"` leaves that to the script, `"nothing"` reads none, and `"first"` reads every file before the script
 * starts, in a call the lens's tools budget counts.
 */
export type LensReading = "itself" | "nothing" | "first";

/** A scripted model provider for tests, registered in its own model collection. */
export type FakeModels = {
	readonly models: MutableModels;
	readonly provider: FauxProviderHandle;
	/** The same collection as `models`, as the handle `reviewChangeset` and `openReviewHarness` take. */
	readonly review: ReviewModels;
	/** The reference a conversation's agent uses to select `modelId`, or the first model. */
	ref(modelId?: string): ModelRef;
	/** How the lens that sent `messages` reads its files, as {@link LensReading} says; what it is told by default. */
	reading(messages: readonly Message[]): LensReading | undefined;
	/** Registers a provider of its own that holds a model `modelId` but no credentials, and returns that model's reference. */
	withoutCredentials(modelId: string): ModelRef;
};

/** Creates a scripted provider in its own collection, or alongside an existing review collection for a planted finder. */
export function createFakeModels(
	options: RegisterFauxProviderOptions & {
		readonly auth?: "oauth" | "none";
		readonly credentials?: readonly NamedCredential[];
		readonly credentialStore?: CredentialStore;
		readonly authPath?: string;
	} = {},
	review?: ReviewModels,
): FakeModels {
	const provider = fauxProvider(options);
	const store =
		options.credentials === undefined
			? undefined
			: new MelianCredentialStore(
					options.credentials,
					(id) => {
						const auth = models.getProvider(id)?.auth;
						return { apiKey: auth?.apiKey !== undefined, oauth: auth?.oauth !== undefined };
					},
					new PiCredentialStore(options.authPath),
					{},
				);
	const credentials = options.credentialStore ?? store;
	const models: MutableModels =
		review === undefined ? createModels({ ...(credentials === undefined ? {} : { credentials }) }) : modelsOf(review);
	let auth = provider.provider.auth;
	if (options.auth === "none") {
		auth = {};
	} else if (options.auth === "oauth") {
		auth = {
			oauth: {
				name: "Fake OAuth",
				async login(): Promise<never> {
					throw new Error("Fake OAuth never logs in");
				},
				async refresh(): Promise<never> {
					throw new Error("Fake OAuth never refreshes");
				},
				async toAuth(credential) {
					return { apiKey: credential.access };
				},
			},
		};
	} else if (options.credentials !== undefined) {
		auth = {
			apiKey: {
				name: "Fake API key",
				async resolve({ credential }) {
					return credential?.key === undefined ? undefined : { auth: { apiKey: credential.key } };
				},
			},
		};
	}
	const inner = provider.provider;
	// The provider that answers a request: this one, or one that only reads the files a lens lists or was told of.
	const answering = (context: Parameters<typeof inner.stream>[1]) => {
		const { messages } = normalizeContext(context);
		const reading = fake.reading(messages);
		const reminder = reading === "itself" ? undefined : reminderOf(messages);
		const read =
			reading === "nothing"
				? undefined
				: reminder !== undefined
					? nextRead(listedIn(reminder.said), messages.slice(reminder.at))
					: reading === "first"
						? nextRead(listedFiles(messages), messages)
						: undefined;
		if (reminder === undefined && read === undefined) return inner;
		const quiet = fauxProvider(options);
		quiet.setResponses([read ?? fauxAssistantMessage("Nothing more.")]);
		return quiet.provider;
	};
	const registered: typeof inner = {
		...inner,
		auth,
		stream: (model, context, given) => answering(context).stream(model, context, given),
		streamSimple: (model, context, given) => answering(context).streamSimple(model, context, given),
	};
	models.setProvider(registered);
	const fake: FakeModels = {
		reading: () => undefined,
		models,
		provider: { ...provider, provider: registered },
		review: review ?? wrapModels(models, store),
		withoutCredentials(modelId) {
			const locked = fauxProvider({ provider: "locked", models: [{ id: modelId }] });
			models.setProvider({
				...locked.provider,
				auth: { apiKey: { name: "Locked", resolve: async () => undefined } },
			});
			return { provider: "locked", modelId };
		},

		ref(modelId) {
			const model: Model<string> | undefined =
				modelId === undefined ? provider.getModel() : provider.getModel(modelId);
			if (model === undefined) throw new Error(`Fake model ${modelId} is not registered`);
			return { provider: model.provider, modelId: model.id };
		},
	};
	return fake;
}

/**
 * One scripted reply: a message, or a function of the messages the model was sent, the model's ID and the thinking level
 * the request asked for, which may return a promise, such as one that never settles to hold a request open.
 */
export type ScriptedReply =
	| AssistantMessage
	| ((
			messages: readonly Message[],
			modelId: string,
			thinking?: string,
	  ) => AssistantMessage | Promise<AssistantMessage>);

/**
 * The replies for every conversation whose system prompt contains `match`, in order, and how a lens there reads its files.
 */
export type ConversationScript = {
	readonly match: string;
	readonly replies: readonly ScriptedReply[];
	readonly reading?: LensReading;
};

const reminderOf = (messages: readonly Message[]) => {
	const at = messages.findLastIndex(({ role }) => role === "user");
	const last = messages[at];
	return last !== undefined && text(last).startsWith(unreadWording.unread) ? { at, said: text(last) } : undefined;
};

const listedIn = (said: string) =>
	/<untrusted-\w+ label="listing">\n([\s\S]*?)\n<\/untrusted/.exec(said)![1]!.split("\n");
// The next call that reads `paths` to the end, given the results so far, as `read_diff` tells a lens to go on; nothing
// once each was read, or once a call was refused.
const nextRead = (paths: readonly string[], since: readonly Message[]): AssistantMessage | undefined => {
	let left = [...paths];
	let startLine: number | undefined;
	for (const result of since.filter(({ role }) => role === "toolResult").map(text)) {
		if (left.length === 0) return undefined;
		if (result.startsWith("[not run")) return undefined;
		const named = left.splice(0, startLine === undefined ? maxDiffPaths : 1);
		const next = /call read_diff again with startLine (\d+)\]/.exec(result)?.[1];
		const unreached = [...result.matchAll(/^(.*): not reached$/gm)].map(([, path]) => path!);
		startLine = next === undefined ? undefined : Number(next);
		left = [...(startLine === undefined ? [] : [named[0]!]), ...unreached, ...left];
	}
	if (left.length === 0) return undefined;
	const read: { paths: string[] } | { paths: string[]; startLine: number } =
		startLine === undefined ? { paths: left.slice(0, maxDiffPaths) } : { paths: left.slice(0, 1), startLine };
	return fauxAssistantMessage(fauxToolCall("read_diff", read), { stopReason: "toolUse" });
};

// The files a lens's prompt lists, each line its status, its path after any old one, its modes and its counts.
const listedFiles = (messages: readonly Message[]) =>
	listedIn(text(messages.find(({ role }) => role === "user")!)).map(
		(line) => /^\S+ (?:.* -> )?(.*?)(?: mode [^+]*)? \+\d+ -\d+$/.exec(line)![1]!,
	);

function text(message: Message): string {
	if (message.role === "system") {
		const content =
			typeof message.content === "string" ? message.content : message.content.map((each) => each.text).join("");
		return [content, ...Object.values(message.sections ?? {})].join("\n");
	}
	if (typeof message.content === "string") return message.content;
	return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/** The system prompt of a request: every system message's text and sections. */
export function systemPromptOf(messages: readonly Message[]): string {
	return messages
		.filter((message) => message.role === "system")
		.map(text)
		.join("\n");
}

/** The text a request carried, any role, for asserting on what a model was shown. */
export function textOf(message: Message): string {
	return text(message);
}

/**
 * Answers each request from the first script whose `match` appears in its system prompt, so parallel conversations,
 * such as lenses, each follow their own script whatever order the harness calls the model in. Returns every request
 * each script answered, by `match`. A request no script matches, or one past a script's end, gets an error reply,
 * which fails that conversation's run.
 */
export function scriptConversations(
	fake: FakeModels,
	scripts: readonly ConversationScript[],
	verdicts: VerifierScript = {},
): Record<string, Message[][]> {
	const requests: Record<string, Message[][]> = Object.fromEntries(scripts.map((script) => [script.match, []]));
	fake.reading = (messages) => scripts.find((each) => systemPromptOf(messages).includes(each.match))?.reading;
	const respond = (
		context: { readonly messages: readonly Message[] },
		options: { readonly reasoning?: string } | undefined,
		_state: unknown,
		model: Model<string>,
	): AssistantMessage | Promise<AssistantMessage> => {
		const prompt = systemPromptOf(context.messages);
		const script = scripts.find((each) => prompt.includes(each.match));
		if (script === undefined && prompt.includes(verifierMarker)) {
			requests[verifierMarker] ??= [];
			requests[verifierMarker]!.push(structuredClone([...context.messages]));
			return scriptVerifier(context.messages, verdicts);
		}
		if (script === undefined) return fauxAssistantMessage("", { stopReason: "error", errorMessage: "no script" });
		const seen = requests[script.match]!;
		seen.push(structuredClone([...context.messages]));
		const reply = script.replies[seen.length - 1];
		if (reply === undefined) {
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: `script "${script.match}" ran out` });
		}
		return typeof reply === "function" ? reply(context.messages, model.id, options?.reasoning) : reply;
	};
	const total = scripts.reduce((sum, script) => sum + script.replies.length, 0);
	fake.provider.setResponses(Array.from({ length: total + scripts.length + 256 }, () => respond));
	return requests;
}

/**
 * One scripted lens turn: tool calls the model makes, or its final answer. The shape of a golden's `script.json`. A
 * call's `expectToolResult` is a substring its result must contain, so a tool that breaks fails the run that scripts it.
 */
export type LensScriptStep =
	| {
			readonly calls: readonly {
				readonly name: string;
				readonly arguments: Readonly<Record<string, unknown>>;
				readonly expectToolResult?: string;
			}[];
	  }
	| { readonly text: string };

/** Scripted judgements by finding ID, with evidence required when a supplied outcome refutes a claim. */
export type VerifierScript = Readonly<
	Record<
		string,
		| Verification["verdict"]
		| {
				verdict: Verification["verdict"];
				reason?: string;
				correction?: string;
				evidence?: readonly {
					file: string;
					line: number;
					endLine?: number;
					role: "cause" | "context";
					revision?: "head" | "base";
				}[];
				/**
				 * Passed to `report_verdict` as its `lower`, whatever it holds, so a script can try the fence; `"none"` keeps the
				 * lens's severity.
				 */
				lower?: Readonly<Record<string, unknown>> | "none";
				/**
				 * Sameness answers by dismissed finding ID, for each the prompt lists; `different` for any it leaves out.
				 * Every key is passed as given, listed or not, so a script can try the refusal.
				 */
				matches?: Readonly<Record<string, string>>;
		  }
	>
>;

export type LensScript = Readonly<Record<string, readonly LensScriptStep[] | VerifierScript>>;

// The text of each tool result answering the last assistant turn in `messages`, by tool call ID.
function lastResults(messages: readonly Message[]): Map<string, string> {
	const results = new Map<string, string>();
	for (const message of messages) {
		if (message.role === "assistant") results.clear();
		if (message.role === "toolResult") results.set(message.toolCallId, text(message));
	}
	return results;
}

// The latest probe ID a tool result in `messages` named, which a scripted prober's `{{probe}}` stands for.
function lastProbe(messages: readonly Message[]): string | undefined {
	let probe: string | undefined;
	for (const message of messages)
		if (message.role === "toolResult") probe = /probe (p[0-9]+)/.exec(text(message))?.[1] ?? probe;
	return probe;
}

// Replaces each string `{{probe}}` in a call's arguments with the probe ID, which no script can know ahead of a run.
function withProbe(value: unknown, probe: string | undefined): unknown {
	if (value === "{{probe}}") return probe ?? value;
	if (Array.isArray(value)) return value.map((each) => withProbe(each, probe));
	if (value !== null && typeof value === "object")
		return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, withProbe(each, probe)]));
	return value;
}

// Each reply first checks the previous step's calls against their expected results, which it finds in the request.
function lensReplies(lens: string, steps: readonly LensScriptStep[], mismatches: string[]): ScriptedReply[] {
	const ids: string[][] = [];
	return steps.map((step, index) => (messages: readonly Message[]) => {
		const previous = index === 0 ? undefined : steps[index - 1];
		if (previous !== undefined && "calls" in previous) {
			const results = lastResults(messages);
			previous.calls.forEach((call, position) => {
				const result = results.get(ids[index - 1]![position]!) ?? "";
				if (call.expectToolResult !== undefined && !result.includes(call.expectToolResult)) {
					mismatches.push(
						`${lens} step ${index}: ${call.name} returned ${JSON.stringify(result)}, expected it to contain ${JSON.stringify(call.expectToolResult)}`,
					);
				}
			});
		}
		if ("text" in step) return fauxAssistantMessage(step.text);
		const probe = lastProbe(messages);
		const calls = step.calls.map((call) =>
			fauxToolCall(call.name, withProbe(call.arguments, probe) as Parameters<typeof fauxToolCall>[1]),
		);
		ids[index] = calls.map((call) => call.id);
		return fauxAssistantMessage(calls, { stopReason: "toolUse" });
	});
}

/**
 * Scripts each lens in `script` by name, matching its conversation by the lens's instructions, as
 * {@link scriptConversations} does. Throws for a name no lens in `lenses` has. The longest instructions match first,
 * so a lens extending another is not answered from the other's script. A name `<lens>/prober` scripts the prober of
 * that lens's level that probes, whose instructions hold no lens body; its lens's own name scripts the planner. A call
 * argument `{{probe}}` is the last probe ID a tool result named. Each scripted call whose result lacks its
 * `expectToolResult` is described in `mismatches`, when given.
 */
export function scriptLenses(
	fake: FakeModels,
	lenses: readonly { readonly name: string; readonly instructions: string }[],
	script: LensScript,
	mismatches: string[] = [],
): Record<string, Message[][]> {
	const scripts = Object.entries(script)
		.filter(([name]) => name !== "verifier")
		.map(([name, steps]) => {
			const prober = /^(.+)\/prober$/.exec(name)?.[1];
			if (prober !== undefined && lenses.some((each) => each.name === prober))
				return {
					match: `You are the prober for the ${prober} lens`,
					replies: lensReplies(name, steps as readonly LensScriptStep[], mismatches),
				};
			const lens = lenses.find((each) => each.name === name);
			if (lens === undefined) throw new Error(`the script names ${name}, which is not a lens here`);
			return {
				match: lens.instructions,
				replies: lensReplies(name, steps as readonly LensScriptStep[], mismatches),
			};
		})
		.sort((a, b) => b.match.length - a.match.length);
	return scriptConversations(fake, scripts, script.verifier as VerifierScript | undefined);
}

/** Answers verifier requests from their messages alone, safely across parallel conversations. */
export function scriptVerifier(messages: readonly Message[], verdicts: VerifierScript = {}): AssistantMessage {
	if (
		messages.some(
			(message) =>
				message.role === "assistant" &&
				message.content.some((block) => block.type === "toolCall" && block.name === "report_verdict"),
		)
	)
		return fauxAssistantMessage("Every claim judged.");
	const prompt = systemPromptOf(messages);
	const dismissed = [...prompt.matchAll(/Dismissed d[1-9][0-9]* finding ([0-9a-f]{16})/g)].map((match) => match[1]!);
	const calls = [...prompt.matchAll(/Claim (c[1-9][0-9]*) finding ([0-9a-f]+)/g)].map((match) => {
		const scripted = verdicts[match[2]!] ?? "confirmed";
		const outcome = typeof scripted === "string" ? { verdict: scripted } : scripted;
		const scriptedMatches = "matches" in outcome ? outcome.matches : undefined;
		const matches = {
			...Object.fromEntries(dismissed.map((id) => [id, "different"])),
			...scriptedMatches,
		};
		const reason = outcome.reason ?? "The scripted verifier traced the claim.";
		return fauxToolCall("report_verdict", {
			claim: match[1]!,
			answers: { code: "yes", guard: outcome.verdict === "refuted" ? "yes" : "no", base: "no" },
			verdict: outcome.verdict,
			reason,
			...("correction" in outcome && outcome.correction !== undefined ? { correction: outcome.correction } : {}),
			...("evidence" in outcome && outcome.evidence !== undefined ? { evidence: [...outcome.evidence] } : {}),
			...("lower" in outcome && outcome.lower !== undefined
				? { lower: outcome.lower === "none" ? "none" : { ...outcome.lower } }
				: {}),
			...(Object.keys(matches).length === 0 ? {} : { matches }),
		} as Parameters<typeof fauxToolCall>[1]);
	});
	return fauxAssistantMessage(calls, { stopReason: "toolUse" });
}

/**
 * A probe sandbox that runs each probe unconfined, through bash, and records what it was asked: for tests whose probes
 * the test wrote, on a machine whose own sandbox a test must not depend on. `wrap` may rewrite a command, as a test that
 * makes a rerun behave otherwise does. Never a host's sandbox.
 */
export function unconfinedSandbox(
	rewrite: (command: string) => string = (command) => command,
): ProbeSandbox & { readonly asked: { command: string; policy: ProbePolicy }[] } {
	const asked: { command: string; policy: ProbePolicy }[] = [];
	return {
		asked,
		platform: process.platform === "darwin" ? "darwin" : "linux",
		kind: "unconfined",
		unavailable: () => undefined,
		open: async () => {},
		wrap: async (command, policy) => {
			asked.push({ command, policy });
			return ["/bin/bash", "-c", rewrite(command)];
		},
		cleanup: () => {},
		close: async () => {},
	};
}
