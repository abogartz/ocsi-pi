import { AsyncLocalStorage } from "node:async_hooks";
import type {
  CaptureGenerateOptions,
  CaptureSkipReason,
  CaptureTranscript,
  MemoryCaptureHost,
  SessionModelRef,
} from "opencode-self-improvement/host";
import { reportCaptureSkipped } from "opencode-self-improvement/host";
import { decodeTranscript } from "./transcript.ts";

/** The caller binds the host's model and credentials synchronously at turn end. */
export interface PiCaptureBinding {
  messages: readonly unknown[];
  model: SessionModelRef;
  generateText(
    prompt: string,
    signal: AbortSignal,
    options?: CaptureGenerateOptions,
  ): Promise<string>;
}
interface Snapshot {
  sessionID: string;
  transcript: CaptureTranscript;
  model: SessionModelRef;
  generateText: PiCaptureBinding["generateText"];
  done: ReturnType<typeof Promise.withResolvers<void>>;
}

export function createPiCapture(
  turnEndEvent = "agent_settled",
  harness = "pi",
) {
  const scoped = new AsyncLocalStorage<Omit<Snapshot, "done">>();
  const queue: Snapshot[] = [];
  const retained = new Map<string, Omit<Snapshot, "done">>();
  const compactions = new Set<Promise<void>>();
  let active: Snapshot | undefined;
  let wake = Promise.withResolvers<void>();
  let closed = false;
  let subscribed = false;
  const current = (sessionID?: string) => {
    const local = scoped.getStore();
    if (local !== undefined) return local;
    if (
      harness !== "pi-roam" ||
      sessionID === undefined ||
      active?.sessionID === sessionID
    )
      return active;
    return retained.get(sessionID);
  };
  const dropped = (sessionID: string, reason: CaptureSkipReason) =>
    reportCaptureSkipped(harness, sessionID, reason);
  const close = () => {
    closed = true;
    retained.clear();
    for (const item of queue.splice(0)) {
      dropped(item.sessionID, "host_shutdown");
      item.done.resolve();
    }
    wake.resolve();
  };
  const host: MemoryCaptureHost = {
    subscribedEvents: [turnEndEvent],
    capabilityLabels: {
      turnEndEvents: turnEndEvent,
      readTranscript: "snapshot",
      generateText: "bound completion",
    },
    async *turnEndEvents(signal) {
      subscribed = true;
      signal.addEventListener("abort", close, { once: true });
      try {
        while (!closed && !signal.aborted) {
          if (!queue.length) {
            await wake.promise;
            wake = Promise.withResolvers<void>();
            continue;
          }
          const next = queue.shift();
          if (next === undefined) continue;
          active = next;
          try {
            yield { sessionID: active.sessionID };
          } finally {
            active.done.resolve();
            active = undefined;
          }
        }
      } finally {
        signal.removeEventListener("abort", close);
        close();
      }
    },
    readTranscript: async (sid) => {
      const snapshot = current(sid);
      return snapshot?.sessionID === sid ? snapshot.transcript : undefined;
    },
    defaultModel: (sid) => {
      const snapshot = current(sid);
      return snapshot && snapshot.sessionID === sid
        ? { ...snapshot.model }
        : null;
    },
    async generateText({ sessionID, model, prompt, signal, options }) {
      signal.throwIfAborted();
      const snapshot = current(sessionID);
      if (!snapshot || snapshot.sessionID !== sessionID)
        throw new Error(`${harness} capture snapshot is unavailable`);
      if (
        model.providerID !== snapshot.model.providerID ||
        model.id !== snapshot.model.id
      )
        throw new Error(
          `${harness} capture model does not match the bound session model`,
        );
      return snapshot.generateText(prompt, signal, options);
    },
  };
  return {
    host,
    close,
    track(work: Promise<void>): void {
      compactions.add(work);
      work.then(
        () => compactions.delete(work),
        () => compactions.delete(work),
      );
    },
    bind(sessionID: string, binding: PiCaptureBinding): void {
      if (closed) return;
      retained.set(sessionID, {
        sessionID,
        transcript: decodeTranscript(binding.messages),
        model: { ...binding.model },
        generateText: binding.generateText,
      });
    },
    withBinding<T>(
      sessionID: string,
      binding: PiCaptureBinding,
      run: (transcript: CaptureTranscript) => T,
    ): T {
      const transcript = decodeTranscript(binding.messages);
      return scoped.run(
        {
          sessionID,
          transcript,
          model: { ...binding.model },
          generateText: binding.generateText,
        },
        () => run(transcript),
      );
    },
    async settle(): Promise<void> {
      await Promise.allSettled([
        ...[...(active ? [active] : []), ...queue].map(
          (item) => item.done.promise,
        ),
        ...compactions,
      ]);
    },
    publish(sessionID: string, binding: PiCaptureBinding): Promise<void> {
      // Invalid capture configuration may never subscribe. Host callbacks must
      // still finish, including events arriving during partial initialization.
      if (closed) return Promise.resolve();
      if (!subscribed) {
        dropped(sessionID, "capture_unavailable");
        return Promise.resolve();
      }
      // Coalesce repeated notifications while retaining the first snapshot.
      const existing =
        active?.sessionID === sessionID
          ? active
          : queue.find((item) => item.sessionID === sessionID);
      if (existing) return existing.done.promise;
      // Backpressure is bounded even for a host dispatching callbacks concurrently.
      if (queue.length >= 64) {
        dropped(sessionID, "queue_full");
        return Promise.resolve();
      }
      const item: Snapshot = {
        sessionID,
        transcript: decodeTranscript(binding.messages),
        model: { ...binding.model },
        generateText: binding.generateText,
        done: Promise.withResolvers<void>(),
      };
      queue.push(item);
      wake.resolve();
      return item.done.promise;
    },
  };
}
