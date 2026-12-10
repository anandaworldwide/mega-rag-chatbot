/** @jest-environment node */

import { getOtelTraceApi, RequestSpanRecorder } from "@/utils/server/requestSpanRecorder";

describe("RequestSpanRecorder", () => {
  const OTEL_SYMBOL = Symbol.for("opentelemetry.js.api.1");

  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[OTEL_SYMBOL];
  });

  test("records start and end offsets from the request origin", () => {
    let now = 1_000;
    const recorder = new RequestSpanRecorder("req-abc", {
      now: () => now,
      originMs: 1_000,
    });
    recorder.start("auth");
    now = 1_040;
    recorder.end("auth");
    expect(recorder.requestId).toBe("req-abc");
    expect(recorder.toLogFields()).toEqual({
      authStartMs: 0,
      authEndMs: 40,
      authMs: 40,
    });
  });

  test("supports nested spans without closing the parent early", () => {
    let now = 0;
    const recorder = new RequestSpanRecorder("req-nest", { now: () => now, originMs: 0 });
    recorder.start("chain");
    now = 10;
    recorder.start("retrieval");
    expect(recorder.openSpanNames()).toEqual(["chain", "retrieval"]);
    now = 30;
    recorder.end("retrieval");
    expect(recorder.isOpen("chain")).toBe(true);
    expect(recorder.isOpen("retrieval")).toBe(false);
    now = 50;
    recorder.end("chain");
    const fields = recorder.toLogFields();
    expect(fields.retrievalMs).toBe(20);
    expect(fields.chainMs).toBe(50);
    expect(fields.retrievalStartMs).toBeGreaterThanOrEqual(fields.chainStartMs);
    expect(fields.retrievalEndMs).toBeLessThanOrEqual(fields.chainEndMs);
  });

  test("measure writes start/end and keys fields by request id", async () => {
    let now = 100;
    const recorder = new RequestSpanRecorder("req-measure", { now: () => now, originMs: 100 });
    const value = await recorder.measure("pinecone", async () => {
      now = 175;
      return "ok";
    });
    expect(value).toBe("ok");
    expect(recorder.requestId).toBe("req-measure");
    expect(recorder.getDurationMs("pinecone")).toBe(75);
    expect(recorder.toLogFields().pineconeStartMs).toBe(0);
    expect(recorder.toLogFields().pineconeEndMs).toBe(75);
  });

  test("starts and ends OpenTelemetry spans with the request id when a tracer exists", () => {
    const ended: string[] = [];
    const attributes: Array<Record<string, string>> = [];
    (globalThis as Record<symbol, unknown>)[OTEL_SYMBOL] = {
      trace: {
        getTracer: () => ({
          startSpan: (name: string, options?: { attributes?: Record<string, string> }) => {
            attributes.push({ name, ...(options?.attributes || {}) });
            return {
              end: () => ended.push(name),
              setAttribute: (key: string, value: string) => {
                attributes[attributes.length - 1][key] = value;
              },
            };
          },
        }),
      },
    };
    expect(getOtelTraceApi()).not.toBeNull();
    const recorder = new RequestSpanRecorder("req-otel", { now: () => 0, originMs: 0 });
    recorder.start("auth");
    recorder.end("auth");
    expect(attributes[0].requestId).toBe("req-otel");
    expect(ended).toEqual(["auth"]);
  });
});
