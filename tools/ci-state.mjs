import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { verifyLive } from "./verify-live.mjs";

const DEFAULT_ORIGIN = "https://jlosic-a2a-federation.joseluisortegasierra.workers.dev";
const QUOTA_PATTERN = /KV put\(\) limit exceeded for the day|KV_DAILY_WRITE_LIMIT/iu;

function digestConfig(path) {
  return createHash("sha256")
    .update(JSON.stringify(JSON.parse(readFileSync(path, "utf8"))))
    .digest("hex");
}

function command(args) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 120_000 });
  return { ok: result.status === 0, output: result.stdout || "", error: result.stderr || result.error?.message || "" };
}

export function validateCode() {
  const syntax = command(["--check", "src/federation.mjs"]);
  const tests = command(["--test", "--test-reporter=tap", "test/federation.test.mjs", "test/verify-live.test.mjs", "test/ci-state.test.mjs"]);
  const audit = command(["tools/audit-a2a.mjs"]);
  const count = (name) => Number(tests.output.match(new RegExp(`^# ${name} (\\d+)$`, "m"))?.[1] || 0);
  let auditBody = null;
  try { auditBody = JSON.parse(audit.output); } catch { /* Recorded below as a validation failure. */ }
  return {
    status: syntax.ok && tests.ok && audit.ok && auditBody?.status === "green" ? "PASS" : "FAIL",
    tests_passed: count("pass"),
    tests_failed: count("fail"),
    audit_checks_passed: auditBody?.green ?? 0,
    audit_checks_failed: auditBody?.red ?? null,
    failures: [
      ...(!syntax.ok ? [`syntax: ${syntax.error || syntax.output}`] : []),
      ...(!tests.ok ? [`tests: ${(tests.error || tests.output).slice(-1_500)}`] : []),
      ...(!audit.ok || !auditBody ? [`audit: ${(audit.error || audit.output).slice(-1_500)}`] : []),
    ],
  };
}

export function classifySync(httpStatus, body) {
  const errors = Array.isArray(body?.gitOps?.errors) ? body.gitOps.errors : [];
  const details = JSON.stringify({ errors, error: body?.error || null });
  const quota = QUOTA_PATTERN.test(details);
  return {
    status: quota ? "BLOCKED" : httpStatus >= 200 && httpStatus < 300 && errors.length === 0 ? "PASS" : "FAIL",
    blocker: quota ? "KV_DAILY_WRITE_LIMIT" : null,
    http_status: httpStatus,
    changes: body?.changes ?? null,
    errors,
    error: body?.error || null,
  };
}

export async function syncConfiguration(origin = DEFAULT_ORIGIN, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`${origin}/federation/sync`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await response.text();
    let body;
    try { body = JSON.parse(raw); } catch { body = { error: raw.slice(0, 500) || "non-json-sync-response" }; }
    return classifySync(response.status, body);
  } catch (error) {
    return { status: "UNKNOWN", blocker: null, http_status: null, error: error.message };
  }
}

export async function verifyProduction(origin = DEFAULT_ORIGIN, live = verifyLive) {
  try {
    return { status: "PASS", result: await live({ origin }) };
  } catch (error) {
    return { status: "FAIL", error: error.message };
  }
}

export function evaluateConvergence(body, expectedHashes) {
  if (!body || body.schema !== "jlosic-federation-config-state/1.0") {
    return { status: "UNKNOWN", error: "config-state-contract-unavailable" };
  }
  const sameHashes = body.configHashes?.owners === expectedHashes.owners
    && body.configHashes?.children === expectedHashes.children;
  return {
    status: body.errors?.length ? "UNKNOWN" : body.converged === true && sameHashes ? "PASS" : "FAIL",
    expected_hashes: expectedHashes,
    source_hashes: body.configHashes || {},
    owners: body.owners,
    children: body.children,
    errors: body.errors || [],
  };
}

export async function verifyConvergence(
  origin = DEFAULT_ORIGIN,
  fetchImpl = fetch,
  expectedHashes,
  attempts = 1,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  try {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const response = await fetchImpl(`${origin}/federation/config-state`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) return { status: "UNKNOWN", http_status: response.status, error: "config-state-unavailable", read_attempts: attempt };
      const result = evaluateConvergence(await response.json(), expectedHashes);
      if (result.status === "PASS" || attempt === attempts) {
        return { ...result, http_status: response.status, read_attempts: attempt };
      }
      // KV can expose an older value for over a minute at another edge.
      await sleep(attempt === 1 ? 30_000 : 45_000);
    }
  } catch (error) {
    return { status: "UNKNOWN", http_status: null, error: error.message };
  }
}

export function buildReport({ event, code, sync, live, convergence, runId = null, job = null, sha = null }) {
  let overall;
  if (code.status !== "PASS") overall = "CODE_FAILED";
  else if (event === "pull_request") overall = "PR_VALIDATED";
  else if (sync.status === "BLOCKED") overall = "BLOCKED_INFRASTRUCTURE";
  else if (sync.status !== "PASS") overall = "SYNC_FAILED";
  else if (live.status !== "PASS") overall = "PRODUCTION_UNVERIFIED";
  else if (convergence.status === "FAIL") overall = "CONFIGURATION_DRIFT";
  else if (convergence.status !== "PASS") overall = "CONFIGURATION_UNVERIFIED";
  else overall = "GREEN";
  const success = overall === "GREEN" || overall === "PR_VALIDATED";
  return {
    schema: "jlosic-ci-state/2.0",
    checked_at: new Date().toISOString(),
    run_id: runId,
    job,
    sha,
    event,
    code_validation: code.status,
    tests_passed: code.tests_passed ?? 0,
    tests_failed: code.tests_failed ?? 0,
    audit_checks_passed: code.audit_checks_passed ?? 0,
    configuration_sync: sync.status,
    blocker: sync.blocker || null,
    http_status: sync.http_status ?? null,
    configuration_convergence: convergence.status,
    production_verification: live.status === "NOT_EXECUTED" ? "NOT_EXECUTED" : "EXECUTED",
    production_health: live.status,
    overall,
    required_job_conclusion: success ? "success" : "failure",
    stages: { code, sync, live, convergence },
  };
}

export async function runPipeline({
  event = "workflow_dispatch",
  validate = validateCode,
  sync = syncConfiguration,
  live = verifyProduction,
  convergence = verifyConvergence,
  origin = DEFAULT_ORIGIN,
  expectedHashes = null,
  runId = null,
  job = null,
  sha = null,
} = {}) {
  let code;
  try { code = await validate(); }
  catch (error) { code = { status: "FAIL", failures: [`validation: ${error.message}`] }; }
  const syncResult = event === "pull_request"
    ? { status: "NOT_APPLICABLE", blocker: null, http_status: null }
    : code.status === "PASS"
      ? await sync(origin).catch((error) => ({ status: "UNKNOWN", blocker: null, http_status: null, error: error.message }))
      : { status: "NOT_EXECUTED", blocker: null, http_status: null };
  // Reads remain useful after a failed or partially applied sync.
  const liveResult = await live(origin).catch((error) => ({ status: "UNKNOWN", error: error.message }));
  const hashes = expectedHashes || {
    owners: digestConfig("config/jlosic-owners.json"),
    children: digestConfig("config/jlosic-children.json"),
  };
  const convergenceReads = syncResult.status === "PASS" && syncResult.changes > 0 ? 3 : 1;
  const convergenceResult = await convergence(origin, fetch, hashes, convergenceReads)
    .catch((error) => ({ status: "UNKNOWN", error: error.message }));
  return buildReport({ event, code, sync: syncResult, live: liveResult, convergence: convergenceResult, runId, job, sha });
}

function summary(report) {
  return [
    "## JLOSIC · CI State Contract V2",
    "",
    `**${report.overall}** · commit \`${report.sha || "local"}\``,
    "",
    "| Control | Estado |",
    "| --- | --- |",
    `| Código (${report.tests_passed} pruebas, ${report.audit_checks_passed} comprobaciones) | ${report.code_validation} |`,
    `| Sincronización | ${report.configuration_sync} |`,
    `| Salud de producción | ${report.production_health} |`,
    `| Configuración publicada | ${report.configuration_convergence} |`,
    "",
    ...(report.blocker ? [`Bloqueo: \`${report.blocker}\`. No se repiten escrituras hasta el siguiente ciclo.`] : []),
    ...(report.event === "pull_request" ? ["En pull requests no se sincroniza producción."] : []),
    "El JSON adjunto distingue código validado, escritura, lectura de producción y concordancia.",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runPipeline({
    event: process.env.GITHUB_EVENT_NAME || "workflow_dispatch",
    origin: process.env.JLOSIC_A2A_ORIGIN || DEFAULT_ORIGIN,
    runId: process.env.GITHUB_RUN_ID || null,
    job: process.env.GITHUB_JOB || null,
    sha: process.env.GITHUB_SHA || null,
  });
  mkdirSync("artifacts", { recursive: true });
  writeFileSync("artifacts/ci-state.json", JSON.stringify(report, null, 2) + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(report));
  console.log(summary(report));
  if (report.required_job_conclusion !== "success") process.exitCode = 1;
}
