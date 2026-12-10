/**
 * One helper for chat latency spans.
 *
 * Writes startMs / endMs / durationMs for each named step, keyed by request id.
 * Also starts and ends OpenTelemetry spans when a tracer is registered
 * (Vercel / Next inject @opentelemetry/api on the global singleton).
 */

export type SpanLogFields = Record<string, number>;

type OtelSpan = {
  end: () => void;
  setAttribute?: (key: string, value: string) => void;
};

type OtelTracer = {
  startSpan: (
    name: string,
    options?: { attributes?: Record<string, string> }
  ) => OtelSpan;
};

type OtelTraceApi = {
  getTracer: (name: string) => OtelTracer;
};

const OTEL_GLOBAL_SYMBOL = Symbol.for("opentelemetry.js.api.1");
const TRACER_NAME = "mega-rag-chatbot";

export function getOtelTraceApi(): OtelTraceApi | null {
  const holder = globalThis as unknown as Record<symbol, { trace?: OtelTraceApi } | undefined>;
  const api = holder[OTEL_GLOBAL_SYMBOL];
  if (!api || typeof api.trace?.getTracer !== "function") {
    return null;
  }
  return api.trace;
}

function startOtelSpan(name: string, requestId: string): OtelSpan | null {
  try {
    const trace = getOtelTraceApi();
    if (!trace) {
      return null;
    }
    const span = trace.getTracer(TRACER_NAME).startSpan(name, {
      attributes: { requestId },
    });
    span.setAttribute?.("requestId", requestId);
    return span;
  } catch {
    return null;
  }
}

export type RequestSpanRecorderOptions = {
  now?: () => number;
  originMs?: number;
};

export class RequestSpanRecorder {
  readonly requestId: string;
  private readonly now: () => number;
  private readonly originMs: number;
  private readonly spans = new Map<string, { startMs: number; endMs?: number }>();
  private readonly stack: string[] = [];
  private readonly otelSpans = new Map<string, OtelSpan>();

  constructor(requestId: string, options?: RequestSpanRecorderOptions) {
    this.requestId = requestId;
    this.now = options?.now ?? Date.now;
    this.originMs = options?.originMs ?? this.now();
  }

  start(name: string): void {
    const startMs = this.now() - this.originMs;
    this.spans.set(name, { startMs });
    this.stack.push(name);
    const otelSpan = startOtelSpan(name, this.requestId);
    if (otelSpan) {
      this.otelSpans.set(name, otelSpan);
    }
  }

  end(name: string): void {
    const span = this.spans.get(name);
    if (!span || span.endMs !== undefined) {
      return;
    }
    span.endMs = this.now() - this.originMs;
    const stackIndex = this.stack.lastIndexOf(name);
    if (stackIndex >= 0) {
      this.stack.splice(stackIndex, 1);
    }
    const otelSpan = this.otelSpans.get(name);
    if (otelSpan) {
      otelSpan.end();
      this.otelSpans.delete(name);
    }
  }

  async measure<T>(name: string, fn: () => Promise<T>): Promise<T> {
    this.start(name);
    try {
      return await fn();
    } finally {
      this.end(name);
    }
  }

  isOpen(name: string): boolean {
    const span = this.spans.get(name);
    return Boolean(span && span.endMs === undefined);
  }

  openSpanNames(): string[] {
    return [...this.stack];
  }

  getDurationMs(name: string): number {
    const span = this.spans.get(name);
    if (!span || span.endMs === undefined) {
      return 0;
    }
    return span.endMs - span.startMs;
  }

  toLogFields(): SpanLogFields {
    const fields: SpanLogFields = {};
    for (const [name, span] of this.spans) {
      fields[`${name}StartMs`] = span.startMs;
      if (span.endMs !== undefined) {
        fields[`${name}EndMs`] = span.endMs;
        fields[`${name}Ms`] = span.endMs - span.startMs;
      }
    }
    return fields;
  }
}

export function getSpanRecorderFromTiming(
  timingMetrics?: Record<string, unknown> | null
): RequestSpanRecorder | undefined {
  const rec = timingMetrics?.spanRecorder;
  if (rec instanceof RequestSpanRecorder) {
    return rec;
  }
  return undefined;
}

export function markSpanStart(timingMetrics: Record<string, unknown> | undefined, name: string): void {
  getSpanRecorderFromTiming(timingMetrics)?.start(name);
}

export function markSpanEnd(timingMetrics: Record<string, unknown> | undefined, name: string): void {
  getSpanRecorderFromTiming(timingMetrics)?.end(name);
}
