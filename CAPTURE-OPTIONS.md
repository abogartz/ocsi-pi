# Per-model capture sampling

Use `captureOptions` in `pi.json` to change sampling only for memory
extraction at turn end and after compaction. Each key must match the
resolved `provider/id` exactly, including any slashes in the model ID.

```json
{
  "captureOptions": {
    "google/gemini-2.5-flash": {
      "generationConfig.thinkingConfig.thinkingBudget": 0
    },
    "router/vendor/model": { "temperature": 0.4, "top_p": 0.8 }
  },
  "generateOverrides": { "options": { "temperature": 0 } }
}
```

Pi builds the request with its model defaults. The matching entry overrides
those defaults, and the global `generateOverrides` lock takes precedence
where fields overlap. In the router example the result is temperature 0
and top_p 0.8. An explicit `captureModel` bypasses both settings.

| Pi API | Supported capture fields |
| --- | --- |
| OpenAI Chat Completions | `temperature`, `top_p`, `top_k`, `min_p`, `frequency_penalty`, `presence_penalty`, `reasoning_effort`, `thinking_token_budget` |
| OpenAI and Azure Responses | `temperature`, `top_p` |
| Anthropic Messages | `temperature`, `top_p`, `top_k` |
| Google Generative AI and Vertex | `generationConfig.temperature`, `generationConfig.topP`, `generationConfig.topK`, `generationConfig.frequencyPenalty`, `generationConfig.presencePenalty`, `generationConfig.thinkingConfig.thinkingBudget` |

Use values your provider accepts. Pi can translate a thinking lock into
a Gemini token budget. That budget takes precedence, including zero for
`off`. Without a thinking lock you can set the budget per model unless
Pi already sends a thinking level. The Chat Completions token budget is
independent of effort. Pi skips flat `reasoning_effort` when the request uses
provider-specific thinking controls, and leaves Anthropic sampling alone
when thinking is active or the model restricts temperature. For matching
entries on the direct OpenAI Responses endpoint, requests without an output token limit omit
temperature and `top_p` to preserve ChatGPT sign-in restrictions. This
conservative check also covers custom models that suppress that limit.

For matching Chat Completions and Responses models, Pi translates the
locked effort after the adapter removes conflicting sampling defaults
from a request-local copy. A virtual router can replace the model inside
the registry after this step. The payload hook still matches the routed
model and corrects flat Chat Completions effort defaults, but nested
reasoning defaults on a replacement model can override the lock.
Malformed entries produce one startup warning. Other fields and APIs are
ignored. Custom providers must invoke Pi's `onPayload` hook for these
settings to take effect.
