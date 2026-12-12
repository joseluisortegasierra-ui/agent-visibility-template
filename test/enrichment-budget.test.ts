import { afterEach, describe, expect, it, vi } from "vitest";
import { ENRICHMENT_BUDGET_MS, enrichAll, enrichResource } from "../src/enrichment";
import { renderIndexJson, renderLlmsFullTxt, renderLlmsTxt } from "../src/enrichment/surfaces";
import type { RawResource } from "../src/lib/types";

const raws: RawResource[] = ["one", "two", "three"].map((slug) => ({
  slug, url: `https://example.com/${slug}`, title: slug, body: "Original source text. Kept for readers.",
}));
const site = {name: "Example", description: "Source material", origin: "https://example.com"};
afterEach(() => vi.useRealTimers());

describe("bounded AI enrichment", () => {
  it("aborts stalled work once and starts no more resources after the shared deadline", async () => {
    vi.useFakeTimers();
    const run = vi.fn((_model, _input, _options) => new Promise(() => {}));
    const pending = enrichAll({run} as unknown as Ai, "test-model", raws);
    await vi.advanceTimersByTimeAsync(ENRICHMENT_BUDGET_MS);
    const resources = await pending;
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][2].signal.aborted).toBe(true);
    expect(run.mock.calls[0][2].rejectIfBusy).toBe(true);
    expect(resources).toHaveLength(3);
    expect(resources.every((r) => r.model === "test-model (fallback)" && r.fallbackReason === "deadline-exceeded")).toBe(true);
    expect(resources.map((r) => r.content)).toEqual(raws.map((r) => r.body));
    await vi.advanceTimersByTimeAsync(ENRICHMENT_BUDGET_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const index = renderIndexJson({site, resources});
    expect(index.enrichment.fallbackPages).toBe(3);
    expect(index.pages.every((p) => p.enrichment.mode === "source_fallback")).toBe(true);
    expect(renderLlmsTxt({site, resources})).toContain("AI enrichment is currently degraded");
    expect(renderLlmsFullTxt({site, resources})).toContain("original source text");
  });

  it("passes abort to a binding that cancels its request", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const run = vi.fn((_model, _input, options) => new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => {cancelled = true; reject(options.signal.reason);}, {once:true});
    }));
    const pending = enrichResource({run} as unknown as Ai, "test-model", raws[0]);
    await vi.advanceTimersByTimeAsync(ENRICHMENT_BUDGET_MS);
    expect((await pending).fallbackReason).toBe("deadline-exceeded");
    expect(cancelled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains completed model output and clears its deadline timer", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => ({response: {title: "Model title", summary: "Model summary.", content: "Grounded output"}}));
    const resource = await enrichResource({run} as unknown as Ai, "test-model", raws[0]);
    expect(resource.model).toBe("test-model");
    expect(resource.content).toBe("Grounded output");
    expect(resource.fallbackReason).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects output resolved by an abort callback after the deadline", async () => {
    vi.useFakeTimers();
    const run = vi.fn((_model, _input, options) => new Promise((resolve) => {
      options.signal.addEventListener("abort", () => resolve({response: {content: "Late partial output"}}), {once:true});
    }));
    const pending = enrichResource({run} as unknown as Ai, "test-model", raws[0]);
    await vi.advanceTimersByTimeAsync(ENRICHMENT_BUDGET_MS);
    const resource = await pending;
    expect(resource.fallbackReason).toBe("deadline-exceeded");
    expect(resource.content).toBe(raws[0].body);
  });

  it("labels unusable model responses as source fallback", async () => {
    for (const response of [{}, "not JSON"]) {
      const resource = await enrichResource({run: async () => ({response})} as unknown as Ai, "test-model", raws[0]);
      expect(resource.model).toBe("test-model (fallback)");
      expect(resource.fallbackReason).toBe("invalid-response");
      expect(resource.content).toBe(raws[0].body);
    }
  });

  it("keeps a completed page while a later request consumes the same budget", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValueOnce({response: {summary: "Completed.", content: "Completed."}}).mockImplementation(() => new Promise(() => {}));
    const pending = enrichAll({run} as unknown as Ai, "test-model", raws);
    await vi.advanceTimersByTimeAsync(ENRICHMENT_BUDGET_MS);
    const resources = await pending;
    expect(run).toHaveBeenCalledTimes(2);
    expect(resources[0].model).toBe("test-model");
    expect(resources.slice(1).every((r) => r.fallbackReason === "deadline-exceeded")).toBe(true);
  });
});

