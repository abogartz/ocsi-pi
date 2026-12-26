import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CaptureGenerateOptions } from "opencode-self-improvement/host";
import type { PiCaptureBinding } from "./capture.ts";
import { prepareCapture, type CaptureOptions } from "./capture-options.ts";
import { completionFailure, providerRequest } from "./completion-error.ts";

/** Pi's per-call thinking levels; core's "off" and unknown values map to none. */
type PiReasoning = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const PI_THINKING_LEVELS = new Set<string>([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/**
 * Core capture options -> Pi streamSimple options. Absent options yield an
 * empty object, so the knob-absent call is byte-identical to before.
 * "thinking: off" sends no reasoning: Pi expresses disabled thinking as
 * absence (the literal "off" is not in Pi's per-call ThinkingLevel and would
 * fall into an effort path). Temperature rides twice on purpose: pi-ai
 * merges a model's samplingParams over named request fields, so only the
 * per-call samplingParams key reliably beats the model default.
 */
function captureStreamOptions(options: CaptureGenerateOptions | undefined): {
  temperature?: number;
  reasoning?: PiReasoning;
  samplingParams?: { temperature?: number };
} {
  if (!options) return {};
  const result: {
    temperature?: number;
    reasoning?: PiReasoning;
    samplingParams?: { temperature?: number };
  } = {};
  const temp = options.temp;
  if (typeof temp === "number" && Number.isFinite(temp)) {
    result.temperature = temp;
    result.samplingParams = { temperature: temp };
  }
  const thinking = options.thinking;
  if (typeof thinking === "string" && PI_THINKING_LEVELS.has(thinking))
    result.reasoning = thinking as PiReasoning;
  return result;
}

/** Freeze model, history and provider routing before yielding to another session. */
export function bindCompletion(
  ctx: Pick<ExtensionContext, "model" | "modelRegistry">,
  messages: readonly unknown[],
  configuredModel?: unknown,
  captureOptions?: CaptureOptions,
): PiCaptureBinding | undefined {
  const registry = ctx.modelRegistry;
  let selected = ctx.model;
  if (typeof configuredModel === "string") {
    const slash = configuredModel.indexOf("/");
    if (slash <= 0 || slash === configuredModel.length - 1) return;
    try {
      selected = registry.find(
        configuredModel.slice(0, slash),
        configuredModel.slice(slash + 1),
      );
    } catch {
      throw completionFailure();
    }
    if (!selected) throw new Error("Pi capture model is unavailable");
  }
  if (!selected) return;
  const model = structuredClone(selected);
  return {
    messages: structuredClone(messages),
    model: { providerID: model.provider, id: model.id },
    async generateText(prompt, signal, options) {
      signal.throwIfAborted();
      const sampling = captureStreamOptions(options);
      const thinking = options?.thinking === "off" ? "off" : sampling.reasoning;
      const request =
        configuredModel === undefined && captureOptions?.size
          ? prepareCapture(
              model,
              captureOptions,
              thinking,
              sampling.temperature,
            )
          : undefined;
      // The host registry retains custom providers and resolves auth at request time.
      const answer = await providerRequest(() =>
        registry
          .streamSimple(
            request?.model ?? model,
            {
              messages: [
                { role: "user", content: prompt, timestamp: Date.now() },
              ],
              tools: [],
            },
            {
              ...sampling,
              ...(request ? { onPayload: request.onPayload } : {}),
              signal,
              sessionId: `memory-capture:${randomUUID()}`,
            },
          )
          .result(),
      );
      signal.throwIfAborted();
      if (
        answer.stopReason !== "stop" ||
        answer.content.some((part) => part.type === "toolCall")
      )
        throw completionFailure(
          answer.stopReason,
          answer.content.some((part) => part.type === "toolCall"),
        );
      return answer.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
    },
  };
}
