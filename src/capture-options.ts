import type { CaptureGenerateOptions } from "opencode-self-improvement/host";

type Fields = Record<string, unknown>;
type RoutedModel = {
  provider: string;
  id: string;
  api: string;
  compat?: unknown;
  thinkingLevelMap?: unknown;
  samplingParams?: Fields;
  samplingParamsByThinkingLevel?: Record<string, Fields | undefined>;
};
export type CaptureOptions = ReadonlyMap<string, Fields>;

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse once. Pi may still route a virtual model to a different provider per call. */
export function parseCaptureOptions(raw: unknown): CaptureOptions {
  const entries = new Map<string, Fields>();
  if (raw === undefined) return entries;
  let invalid = !object(raw);
  for (const [ref, fields] of Object.entries(object(raw) ? raw : {})) {
    const slash = ref.indexOf("/");
    if (
      slash < 1 ||
      !ref.slice(0, slash).trim() ||
      !ref.slice(slash + 1).trim() ||
      !object(fields)
    ) {
      invalid = true;
      continue;
    }
    if (Object.keys(fields).length) entries.set(ref, fields);
  }
  if (invalid) {
    console.warn(
      "[ocsi-pi] captureOptions: expected provider/id keys with sampling objects. Ignored malformed entries.",
    );
  }
  return entries;
}

// Only copy sampling fields. SDK payloads also carry messages, tools and transport options.
const common = ["temperature", "top_p"];
const flat = new Map([
  [
    "openai-completions",
    [
      ...common,
      "top_k",
      "min_p",
      "frequency_penalty",
      "presence_penalty",
      "thinking_token_budget",
    ],
  ],
  ["openai-responses", common],
  ["azure-openai-responses", common],
  ["anthropic-messages", [...common, "top_k"]],
]);
const google = [
  "temperature",
  "topP",
  "topK",
  "frequencyPenalty",
  "presencePenalty",
];

function applyEffort(
  body: Fields,
  model: RoutedModel,
  fields: Fields,
  thinking: CaptureGenerateOptions["thinking"],
) {
  // Pi encodes effort differently on e.g. OpenRouter and DeepSeek.
  if (
    [
      "reasoning",
      "thinking",
      "enable_thinking",
      "chat_template_kwargs",
      "chat_template_args",
    ].some((key) => Object.hasOwn(body, key))
  )
    return;
  if (object(model.compat) && model.compat.supportsReasoningEffort === false)
    return;
  if (thinking === undefined) {
    if (Object.hasOwn(fields, "reasoning_effort"))
      body.reasoning_effort = fields.reasoning_effort;
    return;
  }

  // Pi merges custom sampling defaults *after* translating the lock. Repair
  // only a conflicting default, leaving normal provider translation intact.
  const level = model.samplingParamsByThinkingLevel?.[thinking];
  if (
    level?.reasoning_effort === undefined &&
    model.samplingParams?.reasoning_effort === undefined
  )
    return;
  const mapped = object(model.thinkingLevelMap)
    ? model.thinkingLevelMap[thinking]
    : undefined;
  if (typeof mapped === "string") body.reasoning_effort = mapped;
  else if (thinking === "off" || mapped === null) delete body.reasoning_effort;
  else body.reasoning_effort = thinking;
}

/** Pi calls onPayload after model defaults and before provider serialization. */
export function capturePayload(
  entries: CaptureOptions,
  lock?: CaptureGenerateOptions,
) {
  return (payload: unknown, model: RoutedModel) => {
    const fields = entries.get(`${model.provider}/${model.id}`);
    if (!fields || !object(payload)) return;

    if (model.api === "google-generative-ai" || model.api === "google-vertex") {
      // The Google SDK serializes config as generationConfig on the wire.
      if (!object(payload.config)) return;
      const config = { ...payload.config };
      for (const key of google) {
        const path = `generationConfig.${key}`;
        if (Object.hasOwn(fields, path)) config[key] = fields[path];
      }
      if (Number.isFinite(lock?.temp)) config.temperature = lock?.temp;
      const budget = "generationConfig.thinkingConfig.thinkingBudget";
      const thinking = object(config.thinkingConfig)
        ? config.thinkingConfig
        : {};
      if (
        Object.hasOwn(fields, budget) &&
        thinking.thinkingLevel === undefined
      ) {
        config.thinkingConfig = { ...thinking, thinkingBudget: fields[budget] };
      }
      return { ...payload, config };
    }

    const keys = flat.get(model.api);
    if (!keys) return;
    // With ChatGPT sign-in Pi deliberately omits both fields. The payload
    // hook cannot inspect credentials, so leave that request shape alone.
    if (
      model.api === "openai-responses" &&
      model.provider === "openai" &&
      payload.max_output_tokens === undefined &&
      payload.temperature === undefined
    )
      return;
    if (model.api === "anthropic-messages") {
      const compat = object(model.compat) ? model.compat : {};
      if (
        compat.supportsTemperature === false ||
        compat.supportsMidConvoEffort === true ||
        (object(payload.thinking) && payload.thinking.type !== "disabled")
      )
        return;
    }
    const result = { ...payload };
    for (const key of keys) {
      if (!Object.hasOwn(fields, key)) continue;
      result[key] =
        key === "temperature" && Number.isFinite(lock?.temp)
          ? lock?.temp
          : fields[key];
    }
    if (model.api === "openai-completions")
      applyEffort(result, model, fields, lock?.thinking);
    return result;
  };
}
