import type { ModelUsageTiming, TokenUsage } from '@unagent/contracts';

/** Copies only the usage fields, so provider-specific extras never reach the log. */
export const toUsage = (event: TokenUsage): TokenUsage => ({
  input: event.input,
  output: event.output,
  ...(event.cached === undefined ? {} : { cached: event.cached }),
  ...(event.reasoning === undefined ? {} : { reasoning: event.reasoning }),
});

/**
 * Measures one provider request's generation window for throughput stats.
 *
 * The window runs from the first output content delta (text or reasoning) to
 * completion, so time-to-first-token and prompt prefill are excluded. A
 * content-less request (e.g. a tool-only step) falls back to the full wall
 * time, keeping its output paired with a measured window.
 */
export class GenerationTiming {
  private readonly startedAt = Date.now();
  private firstOutputAt: number | null = null;

  /** Marks the first output content delta; later calls are ignored. */
  markOutput(): void {
    if (this.firstOutputAt === null) this.firstOutputAt = Date.now();
  }

  /** Builds the persisted timing record; elapsed ms are clamped at zero. */
  toTiming(now: number = Date.now()): ModelUsageTiming {
    return { generationMs: Math.max(0, now - (this.firstOutputAt ?? this.startedAt)) };
  }
}
