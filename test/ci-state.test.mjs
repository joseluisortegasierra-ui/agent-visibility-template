import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReport, classifySync, evaluateConvergence, runPipeline, verifyConvergence } from "../tools/ci-state.mjs";

const code = { status: "PASS", tests_passed: 17, tests_failed: 0, audit_checks_passed: 19 };
const live = { status: "PASS", result: { health: "ok" } };
const hashes = { owners: "a".repeat(64), children: "b".repeat(64) };
const state = {
  schema: "jlosic-federation-config-state/1.0",
  converged: true,
  configHashes: hashes,
  owners: { expected: 14, matched: 14, mismatches: [] },
  children: { expected: 0, matched: 0, mismatches: [] },
  errors: [],
};

test("successful sync, live read and matching published configuration are jointly green", async () => {
  const report = await runPipeline({
    validate: async () => code,
    sync: async () => classifySync(200, { changes: 0, gitOps: { errors: [] } }),
    live: async () => live,
    convergence: async () => evaluateConvergence(state, hashes),
    expectedHashes: hashes,
  });
  assert.equal(report.overall, "GREEN");
  assert.equal(report.required_job_conclusion, "success");
  assert.equal(report.tests_passed, 17);
});

test("a daily KV quota error blocks sync but does not suppress production reads or retry writes", async () => {
  let syncCalls = 0;
  let readCalls = 0;
  const report = await runPipeline({
    validate: async () => code,
    sync: async () => { syncCalls += 1; return classifySync(503, { error: "KV put() limit exceeded for the day." }); },
    live: async () => { readCalls += 1; return live; },
    convergence: async () => { readCalls += 1; return evaluateConvergence(state, hashes); },
    expectedHashes: hashes,
  });
  assert.equal(syncCalls, 1);
  assert.equal(readCalls, 2);
  assert.equal(report.overall, "BLOCKED_INFRASTRUCTURE");
  assert.equal(report.blocker, "KV_DAILY_WRITE_LIMIT");
  assert.equal(report.production_health, "PASS");
  assert.equal(report.configuration_convergence, "PASS");
});

test("HTTP 200 containing GitOps errors is a failed synchronization", () => {
  const sync = classifySync(200, { gitOps: { errors: [{ source: "owners", error: "owner-config-schema" }] } });
  assert.equal(sync.status, "FAIL");
  assert.equal(buildReport({ event: "push", code, sync, live, convergence: { status: "PASS" } }).overall, "SYNC_FAILED");
});

test("a partial write cannot be disguised by healthy production", () => {
  const sync = classifySync(503, { changes: 3, gitOps: { errors: [{ source: "owners", key: "judicial", error: "KV put() limit exceeded for the day." }] } });
  const convergence = evaluateConvergence({ ...state, converged: false, owners: { expected: 14, matched: 3, mismatches: [{ key: "judicial" }] } }, hashes);
  const report = buildReport({ event: "push", code, sync, live, convergence });
  assert.equal(report.overall, "BLOCKED_INFRASTRUCTURE");
  assert.equal(report.configuration_convergence, "FAIL");
});

test("a stale or incomplete published configuration is not green", () => {
  assert.equal(evaluateConvergence({ ...state, configHashes: { ...hashes, owners: "c".repeat(64) } }, hashes).status, "FAIL");
  assert.equal(evaluateConvergence({ ...state, converged: false, owners: { expected: 14, matched: 13, mismatches: [{ key: "inss" }] } }, hashes).status, "FAIL");
  assert.equal(evaluateConvergence(null, hashes).status, "UNKNOWN");
});

test("read-only convergence tolerates a stale KV edge without repeating the write", async () => {
  const answers = [{ ...state, converged: false }, state];
  const waits = [];
  const result = await verifyConvergence("https://example.test", async () => ({
    ok: true,
    status: 200,
    json: async () => answers.shift(),
  }), hashes, 3, async (ms) => waits.push(ms));
  assert.equal(result.status, "PASS");
  assert.equal(result.read_attempts, 2);
  assert.deepEqual(waits, [30_000]);
});

test("pull requests validate code without a production write or an integral green claim", async () => {
  let syncCalled = false;
  const report = await runPipeline({
    event: "pull_request",
    validate: async () => code,
    sync: async () => { syncCalled = true; return { status: "PASS" }; },
    live: async () => ({ status: "FAIL", error: "old production" }),
    convergence: async () => ({ status: "UNKNOWN" }),
    expectedHashes: hashes,
  });
  assert.equal(syncCalled, false);
  assert.equal(report.configuration_sync, "NOT_APPLICABLE");
  assert.equal(report.overall, "PR_VALIDATED");
  assert.equal(report.required_job_conclusion, "success");
});
