/**
 * Small Server-Sent Events reader carried over from the gateway harness.
 *
 * The gateway keeps SSE responses unbuffered; this module parses frames as
 * they arrive with `expo/fetch` on native and the global fetch on web, so the
 * placeholder screen and future surfaces share one implementation.
 */
import { resolveStreamingFetch } from "./streaming-fetch";

/** One complete SSE frame: its event type, concatenated data and optional id. */
export interface SseEvent {
  event: string;
  data: string;
  id: string | null;
}

/**
 * Incremental SSE frame parser.
 *
 * Accepts arbitrary chunk boundaries and both CRLF and LF line endings; a
 * frame is dispatched only once its terminating blank line has arrived.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseEvent[] {
    // Hold a trailing CR until the next chunk: it may be the first half of a
    // CRLF pair split across chunks. Normalising it now would turn "...\r" +
    // "\n..." into a false blank line and split the frame there.
    let text = this.buffer + chunk;
    let held = "";
    if (text.endsWith("\r")) {
      held = "\r";
      text = text.slice(0, -1);
    }
    text = text.replace(/\r\n?/g, "\n");
    const events: SseEvent[] = [];
    let boundary = text.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = text.slice(0, boundary);
      text = text.slice(boundary + 2);
      const event = parseFrame(frame);
      if (event) events.push(event);
      boundary = text.indexOf("\n\n");
    }
    this.buffer = text + held;
    return events;
  }
}

function parseFrame(frame: string): SseEvent | null {
  let type = "message";
  let id: string | null = null;
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue; // heartbeat/comment
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") type = value;
    else if (field === "data") data.push(value);
    else if (field === "id" && !value.includes("\0")) id = value;
    // `retry:` and unknown fields are ignored.
  }
  if (data.length === 0 && type === "message") return null;
  return { event: type, data: data.join("\n"), id };
}

/** Transport or protocol failure for one stream connection. */
export class SseError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "SseError";
    this.status = status;
  }
}

export interface OpenSseStreamOptions {
  url: string;
  signal: AbortSignal;
  onEvent: (event: SseEvent) => void;
  /** Overridable for tests; defaults to the platform streaming fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Open one SSE connection and consume frames until the body ends or aborts.
 * Resolves when the stream ends cleanly; throws SseError on transport failure.
 */
export async function openSseStream(options: OpenSseStreamOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? resolveStreamingFetch();
  const response = await fetchImpl(options.url, {
    method: "GET",
    headers: { accept: "text/event-stream" },
    signal: options.signal,
  });

  if (!response.ok || !response.body) {
    throw new SseError(`Event stream failed with HTTP ${response.status}`, response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        options.onEvent(event);
      }
    }
    for (const event of parser.push(decoder.decode())) {
      options.onEvent(event);
    }
    completed = true;
  } finally {
    if (!completed) {
      try {
        await reader.cancel();
      } catch {
        // The body may already be closed or errored; nothing left to cancel.
      }
    }
    reader.releaseLock();
  }
}
