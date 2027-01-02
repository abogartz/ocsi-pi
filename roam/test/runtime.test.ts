import assert from "node:assert/strict";
import test from "node:test";
import { createPiCapture } from "../../src/capture.ts";
import { decodeTranscript } from "../../src/transcript.ts";
import {
	captureOptions,
	contentText,
	observedResults,
	roamCaptureMessages,
	roamPrompt,
	roamUserMessages,
	withSystemAnchors,
} from "../runtime.ts";

test("Pi Roam capture options preserve temperature and disable reasoning", () => {
	assert.deepEqual(captureOptions({ temp: 0, thinking: "off" }), {
		temperature: 0,
		samplingParams: { temperature: 0 },
	});
	assert.deepEqual(captureOptions({ temp: 0.4, thinking: "high" }), {
		temperature: 0.4,
		samplingParams: { temperature: 0.4 },
		reasoning: "high",
	});
	assert.deepEqual(captureOptions({ thinking: "unknown" }), {});
	assert.deepEqual(captureOptions(undefined), {});
});

test("tool observations keep call identity and text, including string content", () => {
	const messages = [
		{
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "bash",
			content: "completed",
		},
		{
			role: "toolResult",
			toolCallId: "call-2",
			toolName: "read",
			content: [{ type: "text", text: "file contents" }],
		},
	] as never;
	assert.deepEqual(observedResults(messages), [
		{ callID: "call-1", tool: "bash", text: "completed" },
		{ callID: "call-2", tool: "read", text: "file contents" },
	]);
	assert.equal(contentText("plain text"), "plain text");
});

test("the capture host names the Pi Roam run-end event", () => {
	const capture = createPiCapture("onRunEnd", "pi-roam");
	assert.deepEqual(capture.host.subscribedEvents, ["onRunEnd"]);
	assert.equal(capture.host.capabilityLabels?.turnEndEvents, "onRunEnd");
	capture.close();
});

function roamEntries() {
	const sender = (kind: string) => ({
		type: "text" as const,
		text: `<sender kind="${kind}"/>`,
	});
	const person = {
		id: 1,
		conversationId: "conversation-1",
		kind: "pi.harness.input",
		data: {
			author: { kind: "person", person: "person-1", name: "Alex" },
			chat: { messages: 1 },
			mentions: [{ blocks: 1 }],
		},
		model: [
			{
				role: "user" as const,
				content: [
					sender("person"),
					{ type: "text" as const, text: "chat digest" },
					{ type: "text" as const, text: "what the person asked" },
					{ type: "text" as const, text: "expanded mention" },
				],
				timestamp: 1,
			},
		],
	};
	const agent = {
		id: 2,
		conversationId: "conversation-1",
		kind: "pi.harness.input",
		data: {
			author: { kind: "agent", session: "session-2", name: "Other" },
		},
		model: [
			{
				role: "user" as const,
				content: [
					sender("agent"),
					{ type: "text" as const, text: "agent words" },
				],
				timestamp: 2,
			},
		],
	};
	const synthetic = {
		id: 3,
		conversationId: "conversation-1",
		kind: "pi.compaction",
		model: [
			{
				role: "user" as const,
				content: "synthetic summary",
				timestamp: 3,
			},
		],
	};
	const plain = {
		id: 4,
		conversationId: "conversation-1",
		kind: "pi.user",
		model: [{ role: "user" as const, content: "plain user", timestamp: 4 }],
	};
	return [person, agent, synthetic, plain];
}

test("Pi Roam prompts use entry authorship and remove input wrappers", () => {
	const [person, agent, synthetic, plain] = roamEntries();
	assert.equal(
		roamPrompt(person as never, person.model[0] as never),
		"what the person asked",
	);
	assert.equal(roamPrompt(agent as never, agent.model[0] as never), undefined);
	assert.equal(
		roamPrompt(synthetic as never, synthetic.model[0] as never),
		undefined,
	);
	assert.equal(
		roamPrompt(plain as never, plain.model[0] as never),
		"plain user",
	);
	assert.deepEqual(roamUserMessages(roamEntries() as never), [
		"what the person asked",
		"plain user",
	]);
});

test("capture uses the active head and blanks synthetic summaries", () => {
	const entries = [
		{
			id: 1,
			conversationId: "conversation-1",
			kind: "pi.user",
			model: [{ role: "user", content: "old", timestamp: 1 }],
		},
		{
			id: 2,
			conversationId: "conversation-1",
			kind: "pi.compaction",
			head: 2,
			model: [
				{ role: "user", content: "summary user", timestamp: 2 },
				{ role: "assistant", content: [], timestamp: 2 },
			],
		},
		{
			id: 3,
			conversationId: "conversation-1",
			kind: "pi.user",
			model: [{ role: "user", content: "kept", timestamp: 3 }],
		},
	] as never[];
	const transcript = decodeTranscript(roamCaptureMessages(entries));
	assert.deepEqual(
		transcript.map((message) => message.text),
		["", "", "kept"],
	);
});

test("system anchors append without replacing prompt sections or tools", () => {
	const messages = [
		{
			role: "system" as const,
			content: "base prompt",
			sections: { base: "base section" },
			timestamp: 0,
		},
		{ role: "user" as const, content: "question", timestamp: 1 },
	];
	const result = withSystemAnchors(messages as never, "memory", 2);
	assert.equal(result[0]?.role, "system");
	assert.equal(result[0]?.content, "base prompt\n\nmemory");
	assert.deepEqual(result[0]?.sections, { base: "base section" });
	assert.equal(result[1], messages[1]);
	const withoutSystem = withSystemAnchors([messages[1]] as never, "memory", 2);
	assert.equal(withoutSystem[0]?.role, "system");
	assert.equal(withoutSystem[0]?.content, "memory");
});

test("retained bindings serve cadence capture lookups", async () => {
	const capture = createPiCapture("onRunEnd", "pi-roam");
	const binding = {
		messages: [{ role: "user", content: "hello", timestamp: 1 }],
		model: { providerID: "provider", id: "model" },
		generateText: async () => "captured",
	};
	capture.bind("session-1", binding);
	assert.deepEqual(
		(await capture.host.readTranscript?.("session-1"))?.map((message) => ({
			role: message.role,
			text: message.text,
		})),
		[{ role: "user", text: "hello" }],
	);
	assert.deepEqual(await capture.host.defaultModel?.("session-1"), {
		providerID: "provider",
		id: "model",
	});
	assert.equal(
		await capture.host.generateText?.({
			sessionID: "session-1",
			model: { providerID: "provider", id: "model" },
			prompt: "capture this",
			signal: new AbortController().signal,
		}),
		"captured",
	);
	capture.close();
});

test("Pi Roam capture keeps slots but excludes agent and synthetic input", () => {
	const transcript = decodeTranscript(
		roamCaptureMessages(roamEntries() as never),
	);
	assert.deepEqual(
		transcript.map((message) => ({ role: message.role, text: message.text })),
		[
			{ role: "user", text: "what the person asked" },
			{ role: undefined, text: "" },
			{ role: undefined, text: "" },
			{ role: "user", text: "plain user" },
		],
	);
});
