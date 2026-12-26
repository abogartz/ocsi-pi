import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";

type Fields = Record<string, unknown>;
type RoutedModel = Model<Api>;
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
    const provider = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    if (
      slash < 1 ||
      !id ||
      provider !== provider.trim() ||
      id !== id.trim() ||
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

const containers = [
  "reasoning",
  "thinking",
  "chat_template_kwargs",
  "chat_template_args",
];
const nestedControls = [...containers, "enable_thinking"];
const controls = [...nestedControls, "reasoning_effort"];
const templateKeys = new Set([
  "reasoning_effort",
  "enable_thinking",
  "thinking",
]);
const reasoningKeys = new Set([
  "effort",
  "reasoning_effort",
  "enabled",
  "type",
  "max_tokens",
  "budget_tokens",
]);

function compatible(value: unknown, level: ModelThinkingLevel) {
  return level === "off"
    ? value === false ||
        value === "disabled" ||
        value === "none" ||
        value === "off"
    : value === true || value === "enabled" || value === level;
}

// When Pi emits no control, a custom model may rely entirely on a sampling
// default to switch thinking off. Keep only controls consistent with the lock.
function restoreDefaults(
  body: Fields,
  defaults: Fields,
  model: RoutedModel,
  level: ModelThinkingLevel,
) {
  const native = controls.some((key) => body[key] !== undefined);
  const compat: Fields = object(model.compat) ? model.compat : {};
  for (const key of controls) {
    const value = defaults[key];
    if (!object(value)) {
      if (!native && compatible(value, level)) body[key] = value;
      continue;
    }
    const encoded = body[key];
    if (encoded !== undefined && !object(encoded)) continue;
    const template = key.startsWith("chat_template_");
    const protectedKeys = template ? templateKeys : reasoningKeys;
    const variables =
      key === "chat_template_kwargs"
        ? compat.chatTemplateKwargs
        : key === "chat_template_args"
          ? compat.chatTemplateArgs
          : undefined;
    const other = { ...value };
    for (const [name, setting] of Object.entries(other)) {
      const variable = object(variables) ? variables[name] : undefined;
      if (
        (object(variable) && "$var" in variable) ||
        (protectedKeys.has(name) && (native || !compatible(setting, level)))
      )
        delete other[name];
    }
    if (Object.keys(other).length && (encoded || template || !native))
      body[key] = { ...encoded, ...other };
  }
}

// Pi merges model defaults after native effort translation. Remove competing
// controls *before* translation so Pi still clamps the level, maps it and
// selects the dialect. Preserve the model's unrelated sampling settings.
export function prepareCapture(
  model: Model<Api>,
  entries: CaptureOptions,
  thinking: ModelThinkingLevel | undefined,
  temp?: number,
) {
  const apply = capturePayload(entries, { temp, thinking });
  if (
    !thinking ||
    !entries.has(`${model.provider}/${model.id}`) ||
    ![
      "openai-completions",
      "openai-responses",
      "azure-openai-responses",
    ].includes(model.api) ||
    (!model.samplingParams && !model.samplingParamsByThinkingLevel)
  )
    return { model, onPayload: apply };

  const copy = structuredClone(model);
  const level = clampThinkingLevel(copy, thinking);
  const defaults = {
    ...copy.samplingParams,
    ...copy.samplingParamsByThinkingLevel?.[level],
  };
  for (const params of [
    copy.samplingParams,
    copy.samplingParamsByThinkingLevel?.[level],
  ]) {
    if (!params) continue;
    for (const key of controls) delete params[key];
  }
  return {
    model: copy,
    onPayload(payload: unknown, routed: RoutedModel) {
      const result = apply(payload, routed);
      if (
        !result ||
        routed.provider !== model.provider ||
        routed.id !== model.id
      )
        return result;
      restoreDefaults(result, defaults, routed, level);
      return result;
    },
  };
}

function applyEffort(
  body: Fields,
  model: RoutedModel,
  fields: Fields,
  thinking: ModelThinkingLevel | undefined,
) {
  // Pi encodes effort differently on e.g. OpenRouter and DeepSeek.
  if (nestedControls.some((key) => Object.hasOwn(body, key))) return;
  if (
    model.compat &&
    "supportsReasoningEffort" in model.compat &&
    model.compat.supportsReasoningEffort === false
  )
    return;
  if (thinking === undefined) {
    if (Object.hasOwn(fields, "reasoning_effort"))
      body.reasoning_effort = fields.reasoning_effort;
    return;
  }
  // A virtual route can supply a different model after prepareCapture.
  // Repair only a flat effort introduced by that model's late defaults.
  if (body.reasoning_effort === undefined || !model.reasoning) return;
  const level = clampThinkingLevel(model, thinking);
  const fallback =
    model.samplingParamsByThinkingLevel?.[level]?.reasoning_effort ??
    model.samplingParams?.reasoning_effort;
  if (fallback === undefined || body.reasoning_effort !== fallback) return;
  const mapped = model.thinkingLevelMap?.[level];
  if (typeof mapped === "string") body.reasoning_effort = mapped;
  else if (level !== "off") body.reasoning_effort = level;
  else if (!compatible(fallback, level)) delete body.reasoning_effort;
}

/** Pi calls onPayload after model defaults and before provider serialization. */
export function capturePayload(
  entries: CaptureOptions,
  lock?: { temp?: number; thinking?: ModelThinkingLevel },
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
        thinking.thinkingLevel === undefined &&
        (lock?.thinking === undefined || thinking.thinkingBudget === undefined)
      ) {
        config.thinkingConfig = { ...thinking, thinkingBudget: fields[budget] };
      }
      return { ...payload, config };
    }

    const keys = flat.get(model.api);
    if (!keys) return;
    // Pi omits the output cap for ChatGPT sign-in. Temperature is not a
    // reliable marker because samplingParams can put it back after that.
    if (
      model.api === "openai-responses" &&
      model.provider === "openai" &&
      (model.baseUrl === "https://api.openai.com/v1" || !model.baseUrl) &&
      payload.max_output_tokens === undefined
    ) {
      const clean = { ...payload };
      delete clean.temperature;
      delete clean.top_p;
      return clean;
    }
    if (model.api === "anthropic-messages") {
      const compat: Fields = object(model.compat) ? model.compat : {};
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
