import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import {
	type CompactionHooks,
	CompactionTask,
	type GenerationHooks,
	GenerationTask,
	type ToolHooks,
	type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type {
	CompactionEvent,
	ContextEvent,
	LifecycleHandlers,
	LifecycleRegistration,
	MemoryHost,
	MemoryTool,
	PromptEvent,
	SessionIdentity,
	SessionUsage,
	ToolEvent,
	ToolResultEvent,
} from "opencode-self-improvement/host";
import { createPiCapture } from "../../src/capture.ts";
import { decodeTranscript } from "../../src/transcript.ts";
import { RoamMemory, type RoamMemoryDependencies } from "../runtime.ts";

type Capture = NonNullable<RoamMemoryDependencies["capture"]>;
type Setup = NonNullable<RoamMemoryDependencies["setup"]>;

type Events = {
	beforeTools: ToolEvent[];
	afterTools: ToolResultEvent[];
	contexts: ContextEvent[];
	prompts: PromptEvent[];
	compacts: CompactionEvent[];
	identities: SessionIdentity[];
	usage: SessionUsage[];
	errors: unknown[];
};

function events(): Events {
	return {
		beforeTools: [],
		afterTools: [],
		contexts: [],
		prompts: [],
		compacts: [],
		identities: [],
		usage: [],
		errors: [],
	};
}

function handlers(record: Events): LifecycleHandlers {
	return {
		beforeTool: async (event) => {
			record.beforeTools.push(event);
		},
		afterTool: async (event) => {
			record.afterTools.push(event);
			event.appendResult("done done");
		},
		context: async (event) => {
			record.contexts.push(event);
			event.appendSystem?.("memory anchor");
		},
		prompt: async (event) => {
			record.prompts.push(event);
		},
		compact: async (event) => {
			record.compacts.push(event);
			if (event.captureStarted !== undefined)
				event.captureStarted(Promise.resolve());
		},
		identity: (event) => {
			record.identities.push(event);
		},
		usage: async (event) => {
			record.usage.push(event);
		},
		error: (error) => {
			record.errors.push(error);
		},
	};
}

function fakeCapture() {
	const base = createPiCapture("onRunEnd", "pi-roam");
	const published: { sessionID: string; binding: unknown }[] = [];
	const bindings: { sessionID: string; binding: unknown }[] = [];
	const retained: { sessionID: string; binding: unknown }[] = [];
	const tracked: Promise<void>[] = [];
	let closes = 0;
	let settles = 0;
	const capture: Capture = {
		host: base.host,
		close: () => {
			closes += 1;
			base.close();
		},
		track: (work) => {
			tracked.push(work);
		},
		bind: (sessionID, binding) => {
			retained.push({ sessionID, binding });
			base.bind(sessionID, binding);
		},
		withBinding: (sessionID, binding, run) => {
			bindings.push({ sessionID, binding });
			return run(decodeTranscript(binding.messages));
		},
		settle: async () => {
			settles += 1;
		},
		publish: async (sessionID, binding) => {
			published.push({ sessionID, binding });
		},
	};
	return {
		capture,
		published,
		bindings,
		retained,
		tracked,
		get closes() {
			return closes;
		},
		get settles() {
			return settles;
		},
	};
}

function fakeSetup(record: Events, tool: MemoryTool) {
	let registration: LifecycleRegistration | undefined;
	let disposeCount = 0;
	const setup: Setup = async (host: MemoryHost) => {
		await host.tools.registerTools((editor) => editor.add(tool));
		registration = await host.lifecycle.register(handlers(record));
		return {
			capabilities: {
				...host.capabilities,
				capture: {
					turnEnd: true,
					transcript: true,
					generation: true,
					defaultModel: true,
				},
			},
			dispose: async () => {
				disposeCount += 1;
				await registration?.dispose();
			},
		};
	};
	return {
		setup,
		get disposeCount() {
			return disposeCount;
		},
	};
}

const testTool: MemoryTool = {
	name: "memory_test",
	description: "Test memory tool",
	input: { type: "object", properties: {} },
	execute: async () => ({ content: "remembered" }),
};

type MemoryFixture = {
	memory: RoamMemory;
	record: Events;
	capture: ReturnType<typeof fakeCapture>;
	api: (entries?: readonly { id: number }[], model?: boolean) => never;
	close: () => Promise<void>;
	disposeCount: () => number;
};

async function fixture(
	run: (value: MemoryFixture) => Promise<void>,
	options: Record<string, unknown> = { autoCapture: false },
): Promise<void> {
	const directory = await mkdtemp(join(tmpdir(), "ocsi-roam-adapter-"));
	const config = join(directory, "pi.json");
	await writeFile(config, JSON.stringify(options));
	const previousStore = process.env.OPENCODE_MEMORY_DIR;
	const previousConfig = process.env.PI_MEMORY_CONFIG;
	process.env.OPENCODE_MEMORY_DIR = join(directory, "store");
	process.env.PI_MEMORY_CONFIG = config;
	const record = events();
	const capture = fakeCapture();
	const shared = fakeSetup(record, testTool);
	const memory = new RoamMemory(
		{ dir: directory, session: "test-session" } as WorkerRuntime,
		() => {},
		{ setup: shared.setup, capture: capture.capture },
	);
	let closed = false;
	const close = async () => {
		if (closed) return;
		closed = true;
		await memory.close();
	};
	try {
		await memory.start();
		await run({
			memory,
			record,
			capture,
			api: (entries = [], model = false) =>
				({
					conversationId: "conversation-1",
					callId: "call-1",
					agent: async () => ({
						cwd: directory,
						...(model
							? { model: { provider: "provider", modelId: "model" } }
							: {}),
					}),
					models: {
						getModel: () => (model ? { id: "model" } : undefined),
						completeSimple: async () => {
							throw new Error("unexpected capture generation");
						},
					},
					now: () => 1,
					entries: async (query: {
						minEntryId?: number;
						maxEntryId?: number;
					}) => ({
						items: entries.filter(
							(entry) =>
								(query.minEntryId === undefined ||
									entry.id >= query.minEntryId) &&
								(query.maxEntryId === undefined ||
									entry.id <= query.maxEntryId),
						),
						next: undefined,
					}),
				}) as never,
			close,
			disposeCount: () => shared.disposeCount,
		});
	} finally {
		await close();
		if (previousStore === undefined) delete process.env.OPENCODE_MEMORY_DIR;
		else process.env.OPENCODE_MEMORY_DIR = previousStore;
		if (previousConfig === undefined) delete process.env.PI_MEMORY_CONFIG;
		else process.env.PI_MEMORY_CONFIG = previousConfig;
		await rm(directory, { recursive: true, force: true });
	}
}

function hook<T>(memory: RoamMemory, task: string): T {
	const registration = memory.extension.hooks?.find(
		(item) => item.task === task,
	);
	assert.ok(registration, `missing hook ${task}`);
	return registration.handlers as T;
}

function entries() {
	const sender = (kind: string) => ({
		type: "text" as const,
		text: `<sender kind="${kind}"/>`,
	});
	return [
		{
			id: 1,
			conversationId: "conversation-1",
			kind: "pi.harness.input",
			data: { author: { kind: "person", person: "p1", name: "Alex" } },
			model: [
				{
					role: "user" as const,
					content: [
						sender("person"),
						{ type: "text" as const, text: "person prompt" },
					],
					timestamp: 1,
				},
			],
		},
		{
			id: 2,
			conversationId: "conversation-1",
			kind: "pi.harness.input",
			data: { author: { kind: "agent", session: "s2", name: "Other" } },
			model: [
				{
					role: "user" as const,
					content: [
						sender("agent"),
						{ type: "text" as const, text: "agent prompt" },
					],
					timestamp: 2,
				},
			],
		},
	];
}

async function settle(): Promise<void> {
	for (let index = 0; index < 20; index += 1)
		await new Promise((resolve) => setTimeout(resolve, 0));
}

test("registers and executes memory tools with Roam call identity", async () => {
	await fixture(async ({ memory, api }) => {
		const tool = memory.extension.tools?.[0];
		assert.equal(tool?.name, "memory_test");
		const result = await tool?.execute({}, api([], false), BACKGROUND_CONTEXT);
		assert.deepEqual(result?.output, [{ type: "text", text: "remembered" }]);
	});
});

test("injects context and records only person-authored prompts", async () => {
	await fixture(async ({ memory, record, api }) => {
		const transcript = entries();
		const generation = hook<GenerationHooks>(
			memory,
			GenerationTask.definition.name,
		);
		const result = await generation.beforeRequest(
			{ messages: transcript.flatMap((entry) => entry.model ?? []) },
			api(transcript),
			BACKGROUND_CONTEXT,
		);
		assert.deepEqual(
			record.prompts.map((event) => event.text),
			["person prompt"],
		);
		assert.equal(result?.messages[0]?.role, "system");
		assert.equal(result?.messages[0]?.content, "memory anchor");
		assert.equal(record.contexts.length, 1);
	});
});

test("translates tool hooks and appends successful result context", async () => {
	await fixture(async ({ memory, record, api }) => {
		const tools = hook<ToolHooks>(memory, "pi.tool");
		const call = { id: "call-1", name: "bash", arguments: {} } as never;
		await tools.beforeTool(call, api(), BACKGROUND_CONTEXT);
		const result = await tools.afterTool(
			call,
			{ output: [{ type: "text", text: "done" }], details: { exitCode: 0 } },
			api(),
			BACKGROUND_CONTEXT,
		);
		assert.equal(record.beforeTools.length, 1);
		assert.equal(record.afterTools.length, 1);
		assert.deepEqual(result?.output, [{ type: "text", text: "done done" }]);
	});
});

test("reports usage and publishes a normalized capture binding", async () => {
	await fixture(
		async ({ memory, record, capture, api }) => {
			const transcript = entries();
			transcript.push({
				id: 3,
				conversationId: "conversation-1",
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [],
						usage: {
							input: 10,
							output: 8,
							cacheRead: 2,
							cacheWrite: 1,
							reasoning: 3,
						},
					},
				],
			} as never);
			const generation = hook<GenerationHooks>(
				memory,
				GenerationTask.definition.name,
			);
			await generation.beforeRequest(
				{ messages: transcript.flatMap((entry) => entry.model ?? []) },
				api(transcript, true),
				BACKGROUND_CONTEXT,
			);
			await generation.onRunEnd(
				{
					kind: "answered",
					reason: "answer",
					first: 1,
					answer: 3,
					last: 3,
				} as never,
				api(transcript, true),
				BACKGROUND_CONTEXT,
			);
			assert.equal(record.usage.length, 1);
			assert.equal(record.usage[0]?.output, 5);
			assert.equal(capture.published.length, 1);
			const binding = capture.published[0]?.binding as { messages: unknown[] };
			assert.deepEqual(
				decodeTranscript(binding.messages).map((message) => message.text),
				["person prompt", "", ""],
			);
		},
		{ autoCapture: true },
	);
});

test("onRunEnd records failed-run usage without publishing capture", async () => {
	await fixture(
		async ({ memory, record, capture, api }) => {
			const transcript = entries();
			transcript.push({
				id: 3,
				conversationId: "conversation-1",
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [],
						usage: { input: 4, output: 3, cacheRead: 1, cacheWrite: 0 },
					},
				],
			} as never);
			const generation = hook<GenerationHooks>(
				memory,
				GenerationTask.definition.name,
			);
			await generation.onRunEnd(
				{
					kind: "unanswered",
					reason: "error",
					first: 1,
					last: 3,
				} as never,
				api(transcript),
				BACKGROUND_CONTEXT,
			);
			assert.equal(record.usage.length, 1);
			assert.equal(capture.published.length, 0);
		},
		{ autoCapture: true },
	);
});

test("completes memory bookkeeping only after successful native compaction", async () => {
	await fixture(
		async ({ memory, record, capture, api }) => {
			const transcript = entries();
			const compaction = hook<CompactionHooks>(
				memory,
				CompactionTask.definition.name,
			);
			let observer:
				| { advance: (publication: never, context: Context) => void }
				| undefined;
			memory.attachHarness({
				observeCommits: (value: never) => {
					observer = value as typeof observer;
					return { detach: () => {} };
				},
			} as never);
			const publish = (status: "completed" | "failed") => {
				observer?.advance(
					{
						changes: [
							{
								type: "task",
								value: {
									kind: "pi.compaction",
									conversationId: "conversation-1",
									state: {
										status: "terminal",
										outcome:
											status === "completed"
												? { status: "completed", result: { entryId: 4 } }
												: { status: "failed", error: { message: "failed" } },
									},
								},
							},
						],
					} as never,
					BACKGROUND_CONTEXT,
				);
			};
			await compaction.beforeCompact(
				{ entries: transcript, messages: [], firstKept: 3 } as never,
				api(transcript, true),
				BACKGROUND_CONTEXT,
			);
			publish("failed");
			await settle();
			assert.equal(
				record.compacts.filter((event) => event.phase === "complete").length,
				0,
			);
			await compaction.beforeCompact(
				{ entries: transcript, messages: [], firstKept: 3 } as never,
				api(transcript, true),
				BACKGROUND_CONTEXT,
			);
			publish("completed");
			await settle();
			assert.equal(
				record.compacts.filter((event) => event.phase === "complete").length,
				1,
			);
			assert.equal(capture.bindings.length, 2);
			assert.equal(capture.tracked.length, 2);
		},
		{ autoCapture: true },
	);
});

test("close disposes the shared runtime and settles capture", async () => {
	await fixture(async ({ memory, capture, disposeCount }) => {
		await memory.close();
		assert.equal(disposeCount(), 1);
		assert.ok(capture.closes > 0);
		assert.ok(capture.settles > 0);
	});
});
