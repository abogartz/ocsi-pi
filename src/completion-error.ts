/** What the host reports about a failed provider response. */
interface ProviderFailure {
  status?: number;
  message?: string;
}

/**
 * The engine sorts provider refusals by error message. Name one with a fixed
 * phrase, never with the provider's own text. Credential and quota phrases stop
 * capture for the session, so use them only for a refusal that lasts. Anything
 * else stays generic and capture tries again. That includes a missing key,
 * which reaches no provider, and a 403, which can mean one blocked prompt or
 * too many requests at once.
 */
function refusal({ status, message = "" }: ProviderFailure): string {
  switch (status) {
    case 401:
      return /expired/i.test(message) ? "" : ": authentication failed";
    case 402:
      // OpenRouter reserves credits for requests that are still running.
      return /in[- ]flight/i.test(message) ? "" : ": quota exhausted";
    case 429:
      // Providers also say "quota" about limits that reset within a minute.
      // DashScope even sends OpenAI's code, with a link to its token limit.
      return /insufficient_quota|free usage limit|usage limit reached/i.test(
        message,
      ) && !/token-limit/i.test(message)
        ? ": quota exhausted"
        : ": rate limited";
    default:
      return "";
  }
}

/** Provider text is untrusted and may echo credentials without recognizable prefixes. */
export function completionFailure(
  reason?: unknown,
  toolCall = false,
  failure: ProviderFailure = {},
): Error {
  let code = "invalid_response";
  switch (reason) {
    case undefined:
      code = "request_failed";
      break;
    case "error":
      code = `provider_error${refusal(failure)}`;
      break;
    case "aborted":
      code = "aborted";
      break;
    case "length":
      code = "output_limit";
      break;
    case "toolUse":
      code = "tool_call";
      break;
  }
  if (toolCall) code = "tool_call";
  return new Error(`Capture completion failed (${code})`);
}

/** Never attach the original exception as a cause or interpolate its fields. */
export async function providerRequest<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw completionFailure();
  }
}
