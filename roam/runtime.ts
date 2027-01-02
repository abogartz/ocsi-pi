import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Context } from "@earendil-works/pi-roam/v1";
import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	type Agent,
	type CommitObservation,
	CompactionTask,
	type ConversationId,
	type Cursor,
	defineExtension,
	type EntryId,
	type EntryRecord,
	type Extension,
	GenerationTask,
	type Harness,
	type HookApi,
	hook,
	type Message,
	type RunEnd,
	type RunEndApi,
	type ToolExecutionResult,
	ToolTask,
	type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	assertAdapterApiVersion,
	type CaptureGenerateOptions,
	type HostCapabilities,
	type LifecycleHandlers,
	type MemoryHost,
	type MemoryRuntime,
	type MemoryTool,
	type ObservedToolResult,
	type SessionUsage,
	setupMemory,
} from "opencode-self-improvement/host";
import { piCapabilities } from "../src/capabilities.ts";
import { createPiCapture, type PiCaptureBinding } from "../src/capture.ts";
import { completionFailure, providerRequest } from "../src/completion-error.ts";
import { memoryOptions } from "../src/config.ts";
import { appendPull, type PiContent, textContent } from "../src/delivery.ts";
import { decodeTranscript } from "../src/transcript.ts";
import { ocsiPiPlugin } from "./plugin.ts";

const REQUIRED_API_VERSION = "0.1.0";
const THINKING_LEVELS = new Set([
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

type RuntimeApi = Pick<HookApi, "conversationId" | "agent" | "models" | "now">;
type EntryApi = Pick<HookApi, "entries" | "conversationId">;
type Identity = {
	readonly sessionID: string;
	readonly directory?: string;
	readonly conversationId: ConversationId;
};
type DurableTools = NonNullable<Extension["tools"]>[number][];

const roamCapabilities: Omit<HostCapabilities, "capture"> = piCapabilities;

export type RoamMemoryDependencies = {
	setup?: typeof setupMemory;
	capture?: ReturnType<typeof createPiCapture>;
};

export function contentText(content: unknown): string {
	return typeof content === "string" ? content : textContent(content);
}

export function count(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function roamPrompt(
	entry: EntryRecord,
	message: Message,
): string | undefined {
	if (message.role !== "user") return undefined;
	const author = inputAuthor(entry);
	if (author !== undefined && author.kind !== "person") return undefined;
	let content: unknown = message.content;
	if (author !== undefined && Array.isArray(message.content))
		content = saidParts(message.content, entry);
	else if (author === undefined && entry.kind !== "pi.user") return undefined;
	const text = contentText(content);
	return text.length > 0 ? text : undefined;
}

export function roamUserMessages(entries: readonly EntryRecord[]): string[] {
	const result: string[] = [];
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			const text = roamPrompt(entry, message);
			if (text !== undefined) result.push(text);
		}
	}
	return result;
}

export function activeEntries(entries: readonly EntryRecord[]): EntryRecord[] {
	let head: EntryRecord | undefined;
	for (const entry of entries) if (entry.head !== undefined) head = entry;
	if (head === undefined || head.head === undefined) return [...entries];
	const start = head.head;
	return [
		head,
		...entries.filter(
			(entry) =>
				entry.id !== head.id && entry.id >= start && entry.head === undefined,
		),
	];
}

export function roamCaptureMessages(
	entries: readonly EntryRecord[],
): unknown[] {
	const result: unknown[] = [];
	for (const entry of activeEntries(entries)) {
		const author = inputAuthor(entry);
		const agentInput = author !== undefined && author.kind !== "person";
		const synthetic = author === undefined && entry.kind !== "pi.user";
		for (const message of entry.model ?? []) {
			if (agentInput || synthetic) {
				result.push({ ...message, content: [], attribution: "agent" });
				continue;
			}
			if (
				message.role === "user" &&
				author !== undefined &&
				Array.isArray(message.content)
			)
				result.push({ ...message, content: saidParts(message.content, entry) });
			else result.push(message);
		}
	}
	return result;
}

function messageKey(message: Message): string {
	return JSON.stringify(message) ?? "";
}

export function withSystemAnchors(
	messages: readonly Message[],
	anchors: string,
	timestamp: number,
): Message[] {
	const index = messages.findIndex((message) => message.role === "system");
	if (index < 0)
		return [{ role: "system", content: anchors, timestamp }, ...messages];
	const result = [...messages];
	const system = result[index];
	if (system?.role !== "system") return result;
	const content =
		typeof system.content === "string"
			? `${system.content}${system.content.length > 0 ? "\n\n" : ""}${anchors}`
			: [...system.content, { type: "text" as const, text: anchors }];
	result[index] = { ...system, content };
	return result;
}

export function observedResults(
	messages: readonly Message[],
): ObservedToolResult[] {
	const results: ObservedToolResult[] = [];
	for (const message of messages) {
		if (message.role !== "toolResult") continue;
		const candidate = message as unknown as {
			toolCallId?: unknown;
			toolName?: unknown;
		};
		if (
			typeof candidate.toolCallId !== "string" ||
			typeof candidate.toolName !== "string"
		)
			continue;
		results.push({
			callID: candidate.toolCallId,
			tool: candidate.toolName,
			text: contentText(message.content),
		});
	}
	return results;
}

export type CaptureOptions = {
	temperature?: number;
	samplingParams?: { temperature?: number };
	reasoning?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
};

export function captureOptions(
	options: CaptureGenerateOptions | undefined,
): CaptureOptions {
	const result: CaptureOptions = {};
	if (options === undefined) return result;
	if (typeof options.temp === "number" && Number.isFinite(options.temp)) {
		result.temperature = options.temp;
		result.samplingParams = { temperature: options.temp };
	}
	if (
		typeof options.thinking === "string" &&
		THINKING_LEVELS.has(options.thinking)
	) {
		result.reasoning = options.thinking as CaptureOptions["reasoning"];
	}
	return result;
}

export class RoamMemory {
	readonly #worker: WorkerRuntime;
	readonly #onTools: (tools: DurableTools) => void;
	readonly #setup: typeof setupMemory;
	readonly #namespace: string;
	readonly #capture: ReturnType<typeof createPiCapture>;
	readonly #tools = new Map<string, MemoryTool>();
	readonly #identities = new Map<ConversationId, Identity>();
	readonly #agents = new Map<ConversationId, Agent>();
	readonly #entryCache = new Map<
		ConversationId,
		{ entries: EntryRecord[]; tail?: EntryId }
	>();
	readonly #userMessages = new Map<string, string[]>();
	readonly #promptKeys = new Set<string>();
	readonly #pending = new Set<Promise<unknown>>();
	readonly #pendingCompactions = new Set<ConversationId>();
	readonly #compactionQueue: ConversationId[] = [];
	#durableTools: DurableTools = [];
	#runtime: MemoryRuntime | undefined;
	#handlers: LifecycleHandlers | undefined;
	#starting: Promise<void> | undefined;
	#options: Record<string, unknown> = {};
	#closed = false;
	#observation: CommitObservation | undefined;
	#draining: Promise<void> | undefined;
	readonly #hooks: Extension["hooks"] = [
		hook(GenerationTask, {
			beforeRequest: (request, api, context) =>
				this.#beforeRequest(request.messages, api, context),
			onRunEnd: (end, api, context) => this.#onRunEnd(end, api, context),
		}),
		hook(ToolTask, {
			beforeTool: (call, api, context) =>
				this.#beforeTool(call.id, call.name, api, context),
			afterTool: (call, result, api, context) =>
				this.#afterTool(
					call.id,
					call.name,
					call.arguments,
					result,
					api,
					context,
				),
		}),
		hook(CompactionTask, {
			beforeCompact: (_compaction, api, context) =>
				this.#beforeCompact(api, context),
		}),
	];

	constructor(
		worker: WorkerRuntime,
		onTools: (tools: DurableTools) => void,
		dependencies: RoamMemoryDependencies = {},
	) {
		this.#worker = worker;
		this.#onTools = onTools;
		this.#namespace = `pi-roam:${worker.session}:`;
		this.#setup = dependencies.setup ?? setupMemory;
		this.#capture =
			dependencies.capture ?? createPiCapture("onRunEnd", "pi-roam");
	}

	get extension(): Extension {
		return defineExtension({
			name: ocsiPiPlugin.id("agent"),
			tools: this.#durableTools,
			hooks: this.#hooks,
		});
	}

	async start(): Promise<void> {
		if (this.#closed) throw new Error("Pi Roam memory is closed");
		if (this.#runtime !== undefined) return;
		if (this.#starting !== undefined) return this.#starting;
		this.#starting = this.#start();
		try {
			await this.#starting;
		} finally {
			this.#starting = undefined;
		}
	}

	async #start(): Promise<void> {
		assertAdapterApiVersion(REQUIRED_API_VERSION);
		const options = memoryOptions(
			{},
			{ name: "pi", configEnv: "PI_MEMORY_CONFIG" },
		);
		this.#options = options;
		this.#durableTools = [];
		this.#tools.clear();
		const host: MemoryHost = {
			harness: "pi-roam",
			apiVersion: REQUIRED_API_VERSION,
			capabilities: roamCapabilities,
			tools: {
				directories: {},
				userMessages: async (sessionID) => this.#userMessages.get(sessionID),
				registerTools: async (register) => {
					register({
						add: (tool) => {
							this.#tools.set(tool.name, tool);
							this.#durableTools.push(this.#makeTool(tool));
						},
					});
					this.#onTools(this.#durableTools);
				},
			},
			lifecycle: {
				register: async (shared) => {
					this.#handlers = shared;
					return {
						dispose: async (capturesDone) => {
							this.#closed = true;
							this.#capture.close();
							await Promise.allSettled([...this.#pending, capturesDone]);
						},
					};
				},
			},
			capture: this.#capture.host,
		};
		try {
			this.#runtime = await this.#setup(host, { options });
			if (this.#closed) await this.#runtime.dispose();
		} catch (error) {
			this.#closed = true;
			this.#capture.close();
			throw error;
		}
	}

	#track<T>(work: Promise<T>): Promise<T> {
		this.#pending.add(work);
		work.then(
			() => this.#pending.delete(work),
			(error) => {
				this.#pending.delete(work);
				try {
					this.#handlers?.error(error);
				} catch {}
			},
		);
		return work;
	}

	async #identityFor(
		api: RuntimeApi,
		context: Context,
	): Promise<{ identity: Identity; agent: Agent }> {
		await this.start();
		if (this.#handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		const agent = await api.agent(context);
		this.#agents.set(api.conversationId, agent);
		const directory =
			agent.cwd?.trim() && isAbsolute(agent.cwd) ? agent.cwd : undefined;
		const previous = this.#identities.get(api.conversationId);
		const identity: Identity =
			previous === undefined || previous.directory !== directory
				? {
						sessionID: `${this.#namespace}${api.conversationId}`,
						directory,
						conversationId: api.conversationId,
					}
				: previous;
		this.#identities.set(api.conversationId, identity);
		if (previous === undefined || previous.directory !== directory) {
			this.#handlers.identity({ sessionID: identity.sessionID, directory });
		}
		return { identity, agent };
	}

	async #runEndIdentity(
		api: RunEndApi,
	): Promise<{ identity: Identity; agent: Agent | undefined }> {
		await this.start();
		const handlers = this.#handlers;
		if (handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		const previous = this.#identities.get(api.conversationId);
		const agent = this.#agents.get(api.conversationId);
		const directory =
			agent?.cwd?.trim() && isAbsolute(agent.cwd)
				? agent.cwd
				: previous?.directory;
		const identity: Identity =
			previous === undefined || previous.directory !== directory
				? {
						sessionID: `${this.#namespace}${api.conversationId}`,
						directory,
						conversationId: api.conversationId,
					}
				: previous;
		this.#identities.set(api.conversationId, identity);
		if (previous === undefined || previous.directory !== directory) {
			handlers.identity({ sessionID: identity.sessionID, directory });
		}
		return { identity, agent };
	}

	#makeTool(tool: MemoryTool) {
		return defineTool({
			name: tool.name,
			description: tool.description,
			parameters: tool.input as never,
			direct: true,
			execute: async (args, api, context) => {
				if (this.#closed) throw new Error("Pi Roam memory is closed");
				const { identity } = await this.#identityFor(api, context);
				const result = await this.#track(
					tool.execute(args, {
						sessionID: identity.sessionID,
						callID: api.callId,
					}),
				);
				return {
					output: [{ type: "text" as const, text: result.content }],
					details: {},
				};
			},
		}) as DurableTools[number];
	}

	async #beforeRequest(
		messages: readonly Message[],
		api: RuntimeApi & EntryApi,
		context: Context,
	) {
		const { identity, agent } = await this.#identityFor(api, context);
		const handlers = this.#handlers;
		if (handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		let entries: EntryRecord[] | undefined;
		try {
			entries = await this.#conversationEntries(api, context);
			this.#userMessages.set(identity.sessionID, roamUserMessages(entries));
			if (this.#options.autoCapture !== false) {
				const binding = this.#binding(api, agent, entries);
				if (binding !== undefined)
					this.#capture.bind(identity.sessionID, binding);
			}
		} catch (error) {
			handlers.error(error);
		}
		if (entries !== undefined) {
			const offered = new Set(messages.map(messageKey));
			for (const entry of entries) {
				for (const [index, message] of (entry.model ?? []).entries()) {
					if (message.role !== "user" || !offered.has(messageKey(message)))
						continue;
					const text = roamPrompt(entry, message);
					if (text === undefined) continue;
					const key = `${identity.sessionID}\u0000${entry.id}\u0000${index}`;
					if (this.#promptKeys.has(key)) continue;
					this.#promptKeys.add(key);
					await this.#track(
						handlers.prompt({ sessionID: identity.sessionID, text }),
					);
				}
			}
		}
		const anchors: string[] = [];
		await this.#track(
			handlers.context({
				sessionID: identity.sessionID,
				model:
					agent.model === undefined
						? undefined
						: {
								providerID: agent.model.provider,
								id: agent.model.modelId,
							},
				observedResults: observedResults(messages),
				appendSystem: (text) => anchors.push(text),
			}),
		);
		if (anchors.length === 0) return undefined;
		return {
			messages: withSystemAnchors(messages, anchors.join("\n\n"), api.now()),
		};
	}

	async #beforeTool(
		callID: string,
		tool: string,
		api: RuntimeApi,
		context: Context,
	) {
		const { identity } = await this.#identityFor(api, context);
		const handlers = this.#handlers;
		if (handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		await this.#track(
			handlers.beforeTool({
				sessionID: identity.sessionID,
				callID,
				tool,
			}),
		);
		return undefined;
	}

	async #afterTool(
		callID: string,
		tool: string,
		args: unknown,
		result: ToolExecutionResult,
		api: RuntimeApi,
		context: Context,
	) {
		const { identity } = await this.#identityFor(api, context);
		const output = (result.output ?? []) as PiContent[];
		const text = contentText(output);
		const metadata =
			result.details !== null && typeof result.details === "object"
				? (result.details as Record<string, unknown>)
				: {};
		const exitCode =
			typeof metadata.exitCode === "number"
				? metadata.exitCode
				: typeof metadata.exit_code === "number"
					? metadata.exit_code
					: undefined;
		if (
			result.isError === true &&
			!(typeof exitCode === "number" && exitCode !== 0)
		)
			return undefined;
		let content: PiContent[] | undefined;
		const handlers = this.#handlers;
		if (handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		await this.#track(
			handlers.afterTool({
				sessionID: identity.sessionID,
				callID,
				tool,
				args,
				text,
				metadata,
				appendResult: (after) => {
					if (
						result.isError === true ||
						(typeof exitCode === "number" && exitCode !== 0)
					)
						return false;
					content = appendPull(output, text, after);
					return content !== undefined;
				},
			}),
		);
		return content === undefined ? undefined : { ...result, output: content };
	}

	async #entries(
		api: EntryApi,
		first: EntryId | undefined,
		last: EntryId | undefined,
		context: Context,
	): Promise<EntryRecord[]> {
		const entries: EntryRecord[] = [];
		let cursor: Cursor | undefined;
		do {
			const page = await api.entries(
				{
					...(first === undefined ? {} : { minEntryId: first }),
					...(last === undefined ? {} : { maxEntryId: last }),
					order: "ascending",
				},
				1000,
				cursor,
				context,
			);
			entries.push(...page.items);
			cursor = page.next;
		} while (cursor !== undefined);
		return entries;
	}

	async #conversationEntries(
		api: EntryApi,
		context: Context,
	): Promise<EntryRecord[]> {
		const cached = this.#entryCache.get(api.conversationId);
		const first =
			cached?.tail === undefined ? undefined : ((cached.tail + 1) as EntryId);
		const fresh = await this.#entries(api, first, undefined, context);
		const entries =
			cached === undefined ? fresh : [...cached.entries, ...fresh];
		const tail = entries.at(-1)?.id;
		this.#entryCache.set(api.conversationId, {
			entries,
			...(tail === undefined ? {} : { tail }),
		});
		return entries;
	}

	async #reportUsage(identity: Identity, entries: readonly EntryRecord[]) {
		const handlers = this.#handlers;
		if (handlers === undefined)
			throw new Error("Pi Roam memory is not initialized");
		for (const entry of entries) {
			for (const message of entry.model ?? []) {
				if (message.role !== "assistant") continue;
				const usage = message.usage;
				if (
					usage === undefined ||
					!count(usage.input) ||
					!count(usage.cacheRead) ||
					!count(usage.cacheWrite) ||
					!count(usage.output)
				)
					continue;
				const reasoning = count(usage.reasoning) ? usage.reasoning : undefined;
				if (reasoning !== undefined && reasoning > usage.output) continue;
				const receipt: SessionUsage = {
					sessionID: identity.sessionID,
					accountingID: `${this.#worker.session}:${identity.conversationId}`,
					messageID: String(entry.id),
					input: usage.input,
					read: usage.cacheRead,
					write: usage.cacheWrite,
					output:
						reasoning === undefined ? usage.output : usage.output - reasoning,
					reasoning,
					cumulative: false,
				};
				await this.#track(handlers.usage(receipt));
			}
		}
	}

	#binding(
		api: Pick<HookApi, "models">,
		agent: Agent,
		entries: readonly EntryRecord[],
	): PiCaptureBinding | undefined {
		if (agent.model === undefined) return undefined;
		const ref = agent.model;
		const model = api.models.getModel(ref.provider, ref.modelId);
		if (model === undefined) return undefined;
		return {
			messages: roamCaptureMessages(entries),
			model: { providerID: ref.provider, id: ref.modelId },
			generateText: async (prompt, signal, options) => {
				signal.throwIfAborted();
				const selected = api.models.getModel(ref.provider, ref.modelId);
				if (selected === undefined)
					throw new Error("Pi Roam capture model is unavailable");
				const answer = await providerRequest(() =>
					api.models.completeSimple(
						selected,
						{
							messages: [
								{ role: "user", content: prompt, timestamp: Date.now() },
							],
							tools: [],
						},
						{
							...captureOptions(options),
							signal,
							sessionId: `memory-capture:${randomUUID()}`,
						},
					),
				);
				signal.throwIfAborted();
				const toolCall = answer.content.some(
					(part) => part.type === "toolCall",
				);
				if (answer.stopReason !== "stop" || toolCall) {
					throw completionFailure(answer.stopReason, toolCall);
				}
				return answer.content
					.filter((part) => part.type === "text")
					.map((part) => part.text)
					.join("\n");
			},
		};
	}

	async #onRunEnd(end: RunEnd, api: RunEndApi, context: Context) {
		const { identity, agent } = await this.#runEndIdentity(api);
		let entries: EntryRecord[] | undefined;
		if (end.first !== undefined && end.last !== undefined)
			entries = await this.#entries(api, end.first, end.last, context);
		let binding: PiCaptureBinding | undefined;
		if (
			end.kind === "answered" &&
			end.first !== undefined &&
			end.last !== undefined &&
			!this.#closed &&
			this.#options.autoCapture !== false &&
			agent !== undefined
		) {
			const captureEntries = await this.#conversationEntries(api, context);
			binding = this.#binding(api, agent, captureEntries);
		}
		const report = async () => {
			if (entries !== undefined) await this.#reportUsage(identity, entries);
		};
		if (binding === undefined) {
			await report();
			return;
		}
		await this.#capture.withBinding(identity.sessionID, binding, async () => {
			await report();
			this.#track(this.#capture.publish(identity.sessionID, binding));
		});
	}

	async #beforeCompact(api: RuntimeApi & EntryApi, context: Context) {
		const { identity, agent } = await this.#identityFor(api, context);
		this.#pendingCompactions.add(api.conversationId);
		try {
			const handlers = this.#handlers;
			if (handlers === undefined)
				throw new Error("Pi Roam memory is not initialized");
			const captureEntries = await this.#conversationEntries(api, context);
			const binding = this.#binding(api, agent, captureEntries);
			const capture =
				binding !== undefined &&
				this.#options.autoCapture !== false &&
				this.#options.captureOnCompact !== false;
			const event = {
				sessionID: identity.sessionID,
				phase: "prepare" as const,
				capture,
				transcript:
					capture && binding !== undefined
						? decodeTranscript(roamCaptureMessages(captureEntries))
						: undefined,
				captureStarted: (work: Promise<void>) => {
					this.#capture.track(work);
					void this.#track(work);
				},
				appendSystem: () => {},
			};
			const compact = () => this.#track(handlers.compact(event));
			if (capture && binding !== undefined)
				await this.#capture.withBinding(identity.sessionID, binding, compact);
			else await compact();
		} catch (error) {
			this.#pendingCompactions.delete(api.conversationId);
			throw error;
		}
		return undefined;
	}

	attachHarness(harness: Harness): void {
		this.#observation?.detach();
		this.#observation = harness.observeCommits({
			advance: (publication) => {
				for (const change of publication.changes) {
					if (change.type !== "task") continue;
					const task = change.value;
					if (task.kind !== "pi.compaction" || task.state.status !== "terminal")
						continue;
					if (!this.#pendingCompactions.delete(task.conversationId)) continue;
					if (task.state.outcome.status !== "completed") continue;
					const result = task.state.outcome.result;
					if (
						result === null ||
						typeof result !== "object" ||
						(!("entryId" in result) && !("submissionId" in result))
					)
						continue;
					this.#compactionQueue.push(task.conversationId);
					this.#track(this.#drainCompactions());
				}
			},
			end: () => {},
		});
	}

	async #drainCompactions(): Promise<void> {
		if (this.#draining !== undefined) return this.#draining;
		this.#draining = (async () => {
			while (this.#compactionQueue.length > 0 && !this.#closed) {
				const conversationId = this.#compactionQueue.shift();
				if (conversationId === undefined) break;
				const identity = this.#identities.get(conversationId);
				if (identity === undefined || this.#handlers === undefined) continue;
				await this.#track(
					this.#handlers.compact({
						sessionID: identity.sessionID,
						phase: "complete",
						transcript: undefined,
					}),
				);
			}
		})().finally(() => {
			this.#draining = undefined;
		});
		return this.#draining;
	}

	async close(): Promise<void> {
		this.#closed = true;
		this.#observation?.detach();
		this.#observation = undefined;
		this.#capture.close();
		if (this.#starting !== undefined) await this.#starting.catch(() => {});
		await this.#capture.settle();
		await this.#runtime?.dispose();
	}
}
