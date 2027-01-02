import { openSseStream, SseError, SseParser } from "../../src/lib/event-stream";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("SseParser", () => {
  it("parses one complete frame", () => {
    const parser = new SseParser();
    expect(parser.push("event: tick\ndata: {\"tick\":1}\n\n")).toEqual([
      { event: "tick", data: "{\"tick\":1}", id: null },
    ]);
  });

  it("holds partial frames until the blank line arrives", () => {
    const parser = new SseParser();
    expect(parser.push("event: tick\ndata: 1\n")).toEqual([]);
    expect(parser.push("\n")).toEqual([{ event: "tick", data: "1", id: null }]);
  });

  it("joins multi-line data and keeps the id", () => {
    const parser = new SseParser();
    expect(parser.push("id: evt-7\nevent: message\ndata: line one\ndata: line two\n\n")).toEqual([
      { event: "message", data: "line one\nline two", id: "evt-7" },
    ]);
  });

  it("handles CRLF split across chunks", () => {
    const parser = new SseParser();
    expect(parser.push("event: tick\r")).toEqual([]);
    expect(parser.push("\ndata: 1\r\n\r\n")).toEqual([{ event: "tick", data: "1", id: null }]);
  });

  it("ignores comment heartbeats", () => {
    const parser = new SseParser();
    expect(parser.push(": keep-alive\n\nevent: tick\ndata: 2\n\n")).toEqual([
      { event: "tick", data: "2", id: null },
    ]);
  });
});

describe("openSseStream", () => {
  it("dispatches every frame from a streamed body", async () => {
    const events: string[] = [];
    const fetchImpl = jest.fn(async () => new Response(streamFrom(["event: tick\ndata: 1\n\n", "event: tick\ndata: 2\n\n"]), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })) as unknown as typeof fetch;

    await openSseStream({
      url: "https://clients.example.invalid/api/botsitter/events",
      signal: new AbortController().signal,
      fetchImpl,
      onEvent: (event) => events.push(event.data),
    });

    expect(events).toEqual(["1", "2"]);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://clients.example.invalid/api/botsitter/events",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("throws SseError with the HTTP status", async () => {
    const fetchImpl = jest.fn(async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    await expect(
      openSseStream({
        url: "https://clients.example.invalid/api/botsitter/events",
        signal: new AbortController().signal,
        fetchImpl,
        onEvent: () => undefined,
      })
    ).rejects.toBeInstanceOf(SseError);
  });
});
