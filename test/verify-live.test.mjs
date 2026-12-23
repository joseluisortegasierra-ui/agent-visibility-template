import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyLive } from "../tools/verify-live.mjs";
import config from "../config/jlosic-owners.json" with { type: "json" };

const sources = ["a2a-cards", "agentbazaar", "a2a-traffic", "jlosic-colabora"]
  .map((source) => ({ source, ok: true, count: 1 }));
const results = config.owners.map(({ key }) => ({ id: `jlosic:${key}` }));
const healthy = {
  health: { status: "ok", owners: { published: 14, complete: true }, storage: "reachable", receiptSigning: { status: "active" } },
  card: { name: "JLOSIC", version: "1.0.0" },
  directory: { protocol: "jlosic-federation/1.0", count: results.length, results, sources },
};

function fixture(directoryReplies, overrides = {}) {
  const calls = [];
  const delays = [];
  const replies = [...directoryReplies];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    let value = path === "/health" ? (overrides.health || healthy.health)
      : path === "/.well-known/agent-card.json" ? healthy.card : replies.shift();
    if (value instanceof Error) throw value;
    return { ok: true, json: async () => value };
  };
  return { fetchImpl, calls, delays, sleep: async (ms) => { delays.push(ms); } };
}

test("recovers a transient directory timeout and reports the retry", async () => {
  const f = fixture([new Error("The operation was aborted due to timeout"), healthy.directory]);
  const result = await verifyLive({ origin: "https://example.test", ...f });
  assert.equal(result.directoryAttempts, 2);
  assert.equal(result.recoveredAfterRetry, true);
  assert.match(result.previousFailures[0], /timeout/);
  assert.deepEqual(f.delays, [2000]);
});

test("recovers a source-level timeout without calling it healthy on the first try", async () => {
  const timedOut = { ...healthy.directory, sources: sources.map((item) => item.source === "agentbazaar"
    ? { source: item.source, ok: false, error: "The operation was aborted due to timeout" } : item) };
  const f = fixture([timedOut, healthy.directory]);
  const result = await verifyLive({ origin: "https://example.test", ...f });
  assert.equal(result.directoryAttempts, 2);
  assert.match(result.previousFailures[0], /agentbazaar/);
  assert.equal(result.recoveredAfterRetry, true);
});

test("keeps a persistent missing source red after three attempts", async () => {
  const partial = { ...healthy.directory, sources: sources.filter((s) => s.source !== "a2a-cards") };
  const f = fixture([partial, partial, partial]);
  await assert.rejects(verifyLive({ origin: "https://example.test", ...f }), /a2a-cards/);
  assert.deepEqual(f.delays, [2000, 4000]);
  assert.equal(f.calls.filter((path) => path === "/.well-known/agents.json").length, 3);
});

test("does not hide a failure of JLOSIC's own health", async () => {
  const f = fixture([healthy.directory], { health: { ...healthy.health, status: "degraded" } });
  await assert.rejects(verifyLive({ origin: "https://example.test", ...f }), /Own federation unhealthy/);
  assert.deepEqual(f.calls, ["/health"]);
});

test("preserves official publisher fallback provenance in the production receipt", async () => {
  const retrieval = {
    url: "https://raw.githubusercontent.com/stliu/a2acards/main/registry/crawled/cards.json",
    mode: "official-publisher-crawl", coverage: "crawled-entries-only",
    primaryUrl: "https://a2acards.com/registry/summary.json", primaryError: "http-403",
    crawledAt: new Date().toISOString(),
  };
  const f = fixture([{ ...healthy.directory, sources: sources.map((row) => row.source === "a2a-cards"
    ? { ...row, retrieval } : row) }]);
  const result = await verifyLive({ origin: "https://example.test", ...f });
  assert.deepEqual(result.sources[0].retrieval, retrieval);
});

test("a declared count, duplicate Owner, or empty upstream cannot certify the directory", async () => {
  for (const change of [
    { results: [] }, { results: [results[1], ...results.slice(1)] },
    { sources: [...sources, sources[0]] }, { sources: [{ ...sources[0], count: 0 }, ...sources.slice(1)] },
    { protocol: "unknown" },
  ]) {
    const f = fixture([{ ...healthy.directory, ...change }]);
    await assert.rejects(verifyLive({ origin: "https://example.test", attempts: 1, ...f }), /Live directory failed/);
  }
});


test("a federation that stops signing receipts is not healthy", async () => {
  for (const receiptSigning of [undefined, { status: "missing" }, { status: "key-not-published" }]) {
    const f = fixture([healthy.directory], { health: { ...healthy.health, receiptSigning } });
    await assert.rejects(verifyLive({ origin: "https://example.test", ...f }), /not being signed/);
  }
});
