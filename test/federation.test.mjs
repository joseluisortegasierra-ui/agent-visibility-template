import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OWNERS,
  gatewayCard,
  handleRequest,
  handleScheduled,
  isSafePublicUrl,
  ownerCard,
  validateAgentCard,
} from "../src/federation.mjs";

class MemoryKV {
  constructor() { this.values = new Map(); this.puts = 0; this.failOnWrite = null; }
  async get(key, type) {
    const value = this.values.get(key);
    if (value == null) return null;
    return type === "json" ? JSON.parse(value) : value;
  }
  async put(key, value) {
    this.puts += 1;
    if (this.puts === this.failOnWrite) throw new Error("KV put() limit exceeded for the day.");
    this.values.set(key, String(value));
  }
  async delete(key) { this.values.delete(key); }
  async list({ prefix = "", limit = 1_000 } = {}) {
    return { keys: [...this.values.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })), list_complete: true };
  }
}

const env = () => ({ FEDERATION_KV: new MemoryKV(), JLOSIC_OWNER_TOKEN: "x".repeat(64), FEDERATION_SOURCES: "[]" });
const request = (path, init) => new Request(`https://federation.example${path}`, init);

test("publishes exactly the 14 canonical Owners", () => {
  assert.equal(OWNERS.length, 14);
  assert.equal(new Set(OWNERS.map((owner) => owner.key)).size, 14);
  assert.ok(OWNERS.every((owner) => owner.name && owner.mission && owner.capabilities.length));
});

test("discovers A2A Cards and preserves the operator card URL without treating a listing as verified", async (t) => {
  const runtime = env();
  const url = "https://a2acards.com/registry/index.json";
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url }]);
  t.mock.method(globalThis, "fetch", async (target) => {
    assert.equal(target, url);
    return Response.json({ entries: [{
      slug: "public-checklist",
      status: "verified",
      cardUrl: "https://checklist.example/.well-known/agent-card.json",
      card: { name: "Checklist", description: "Accessibility reference", skills: [{ id: "status-messages" }] },
    }, {
      cardUrl: "http://127.0.0.1/card.json",
      card: { name: "Private", description: "Accessibility reference" },
    }] });
  });
  const response = await handleRequest(request("/.well-known/agents.json?q=status-messages"), runtime);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.sources, [{ source: "a2a-cards", ok: true, count: 1 }]);
  assert.equal(result.results[0].cardUrl, "https://checklist.example/.well-known/agent-card.json");
  assert.equal(result.results[0].verified, false);
});

test("discovers official A2A Cards summaries without trusting listing verification", async (t) => {
  const runtime = env();
  const url = "https://a2acards.com/registry/summary.json";
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url }]);
  t.mock.method(globalThis, "fetch", async (target) => {
    assert.equal(target, url);
    return Response.json({ schemaVersion: "1.0", entries: [{
      slug: "checklist-example", name: "Checklist", description: "Accessible UI",
      status: "verified", signed: true, tags: ["status-messages"],
      cardUrl: "https://checklist.example/.well-known/agent-card.json",
    }, {
      name: "Invalid card", tags: ["status-messages"],
    }] });
  });
  const result = await (await handleRequest(request("/.well-known/agents.json?q=status-messages"), runtime)).json();
  assert.deepEqual(result.sources, [{ source: "a2a-cards", ok: true, count: 1 }]);
  assert.equal(result.results[0].id, "checklist-example");
  assert.equal(result.results[0].verified, false);
  assert.equal(result.results[0].cardUrl, "https://checklist.example/.well-known/agent-card.json");
});

test("gateway card follows A2A v1 discovery fields", () => {
  const card = gatewayCard("https://federation.example");
  assert.equal(card.version, "1.0.0");
  assert.equal(card.supportedInterfaces[0].protocolBinding, "JSONRPC");
  assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0");
  assert.ok(card.skills.some((skill) => skill.id === "search-agents"));
  assert.ok(card.skills.some((skill) => skill.id === "spawn-agent"));
});

const cardsSearch = "https://a2acards.com/a2a/v1/message:send";
const searchFixture = () => ({ message: { parts: [{ data: {
  skill: "discover-agent-cards", total: 2, offset: 0, limit: 50, nextOffset: null,
  results: [{ slug: "publisher-example", name: "Checklist", description: "Public checklist",
    tags: ["status-messages"], cardUrl: "https://checklist.example/.well-known/agent-card.json" },
  { slug: "private-example", name: "Private", cardUrl: "http://127.0.0.1/card.json" }],
} }] } });

test("uses the publisher's bounded A2A search rather than downloading a large registry", async (t) => {
  const runtime = env();
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url: cardsSearch }]);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, cardsSearch);
    assert.equal(options.method, "POST");
    assert.equal(options.headers["A2A-Version"], "1.0");
    assert.deepEqual(JSON.parse(options.body).message.parts[0].data,
      { skill: "discover-agent-cards", query: "status-messages", limit: 50 });
    return Response.json(searchFixture());
  });
  const result = await (await handleRequest(request("/.well-known/agents.json?q=status-messages"), runtime)).json();
  assert.equal(result.sources[0].ok, true);
  assert.equal(result.sources[0].count, 1);
  assert.equal(result.sources[0].retrieval.mode, "official-a2a-search");
  assert.equal(result.sources[0].retrieval.coverage, "first-50-matches");
  assert.equal(result.results[0].verified, false);
});

test("recovers an oversized old summary through bounded official search with provenance", async (t) => {
  const runtime = env();
  const primary = "https://a2acards.com/registry/summary.json";
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url: primary }]);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push(url);
    assert.ok(url === primary || url === cardsSearch);
    if (url === primary) return new Response("{}", { headers: { "content-length": "10179594" } });
    assert.equal(options.method, "POST");
    return Response.json(searchFixture());
  });
  const result = await (await handleRequest(request("/.well-known/agents.json?q=status-messages"), runtime)).json();
  assert.deepEqual(requests, [primary, cardsSearch]);
  assert.equal(result.sources[0].ok, true);
  assert.equal(result.sources[0].count, 1);
  assert.equal(result.sources[0].retrieval.url, cardsSearch);
  assert.equal(result.sources[0].retrieval.primaryError, "response-too-large");
  assert.equal(result.sources[0].retrieval.primaryUrl, primary);
  assert.equal(result.results[0].verified, false);
  assert.equal(runtime.FEDERATION_KV.puts, 0);
});

for (const failure of ["invalid", "oversized", "unavailable"]) {
  test(`keeps a failed source red when bounded official search is ${failure}`, async (t) => {
    const runtime = env();
    const primary = "https://a2acards.com/registry/summary.json";
    runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url: primary }]);
    t.mock.method(globalThis, "fetch", async (url) => {
      if (url === primary) return new Response("Unavailable", { status: 503 });
      assert.equal(url, cardsSearch);
      if (failure === "oversized") return new Response("{}", { headers: { "content-length": "256001" } });
      if (failure === "unavailable") return new Response("Unavailable", { status: 503 });
      return Response.json({ message: { parts: [{ data: { skill: "discover-agent-cards" } }] } });
    });
    const result = await (await handleRequest(request("/.well-known/agents.json"), runtime)).json();
    assert.equal(result.sources[0].ok, false);
    assert.equal(result.sources[0].count, 0);
    assert.match(result.sources[0].error, /^primary:http-503; a2a-search:/);
  });
}

test("does not send a private query to the public A2A search", async (t) => {
  const runtime = env();
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url: cardsSearch }]);
  t.mock.method(globalThis, "fetch", () => { throw new Error("must not fetch"); });
  const result = await (await handleRequest(request("/.well-known/agents.json?q=drive.google.com"), runtime)).json();
  assert.equal(result.sources[0].ok, false);
  assert.equal(result.sources[0].error, "private-query-not-sent-to-public-registry");
});

test("does not substitute publisher data for an unrelated configured source", async (t) => {
  const runtime = env();
  const primary = "https://unrelated.example/registry/summary.json";
  runtime.FEDERATION_SOURCES = JSON.stringify([{ id: "a2a-cards", url: primary }]);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, primary);
    return new Response("Forbidden", { status: 403 });
  });
  const result = await (await handleRequest(request("/.well-known/agents.json"), runtime)).json();
  assert.equal(result.sources[0].ok, false);
  assert.equal(result.sources[0].error, "http-403");
});

test("every Owner card uses a tenant on the shared A2A interface", () => {
  for (const owner of OWNERS) {
    const card = ownerCard(owner, "https://federation.example");
    assert.equal(card.supportedInterfaces[0].tenant, owner.key);
    assert.ok(card.skills.length >= 1);
    assert.equal(validateAgentCard(card).ok, true);
  }
});

test("rejects local, credentialed and non-HTTPS federation URLs", () => {
  assert.equal(isSafePublicUrl("https://example.com/.well-known/agent-card.json"), true);
  assert.equal(isSafePublicUrl("http://example.com/card.json"), false);
  assert.equal(isSafePublicUrl("https://127.0.0.1/card.json"), false);
  assert.equal(isSafePublicUrl("https://10.0.0.1/card.json"), false);
  assert.equal(isSafePublicUrl("https://user:pass@example.com/card.json"), false);
});

test("serves discovery, health and Owner directory", async () => {
  const runtime = env();
  const card = await handleRequest(request("/.well-known/agent-card.json"), runtime);
  assert.equal(card.status, 200);
  assert.equal((await card.json()).name, "JLOSIC · Federación A2A de Owners");

  const health = await handleRequest(request("/health"), runtime);
  const healthBody = await health.json();
  assert.equal(healthBody.status, "ok");
  assert.equal(healthBody.owners.published, 14);
  assert.equal(healthBody.localComputeRequired, false);

  const directory = await handleRequest(request("/.well-known/agents.json?limit=25"), runtime);
  const directoryBody = await directory.json();
  assert.equal(directoryBody.count, 14);
  assert.equal(directoryBody.results.length, 14);
});

test("declares the HTTP+JSON interface at the base URL and answers unknown tasks with an A2A error", async () => {
  const runtime = env();
  const card = await (await handleRequest(request("/.well-known/agent-card.json"), runtime)).json();
  const restInterface = card.supportedInterfaces.find((entry) => entry.protocolBinding === "HTTP+JSON");
  assert.equal(restInterface.url, "https://federation.example");

  const unknownTask = await handleRequest(request(`/tasks/${"0".repeat(64)}`), runtime);
  assert.equal(unknownTask.status, 404);
  const unknownBody = await unknownTask.json();
  assert.equal(unknownBody.error.code, -32001);

  const malformedTask = await handleRequest(request("/tasks/no-existe"), runtime);
  assert.equal(malformedTask.status, 400);
  const malformedBody = await malformedTask.json();
  assert.equal(malformedBody.error.code, -32602);
});

test("supports A2A SendMessage for the canonical directory", async () => {
  const response = await handleRequest(request("/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "test-1",
      method: "SendMessage",
      params: {
        message: { role: "ROLE_USER", messageId: "m-1", parts: [{ data: { skill: "directory-owners" } }] },
      },
    }),
  }), env());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.result.message.role, "ROLE_AGENT");
  assert.equal(body.result.message.parts[1].data.owners.length, 14);
});

test("accepts JSON-RPC method aliases while preserving the existing handlers", async () => {
  const runtime = env();
  const invoke = async (method, params) => {
    const response = await handleRequest(request("/a2a/v1", {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: `alias-${method}`, method, params }),
    }), runtime);
    assert.equal(response.status, 200);
    return response.json();
  };

  for (const method of ["tasks/get", "GetTask"]) {
    const body = await invoke(method, { id: "0".repeat(64), tenant: "plazos" });
    assert.equal(body.error.code, -32001);
  }

  const sent = await invoke("message/send", {
    message: { role: "ROLE_USER", messageId: "alias-m-1", parts: [{ data: { skill: "directory-owners" } }] },
  });
  assert.equal(sent.result.message.role, "ROLE_AGENT");
  assert.equal(sent.result.message.parts[1].data.owners.length, 14);

  const unknown = await invoke("tasks/cancel", { id: "0".repeat(64) });
  assert.equal(unknown.error.code, -32601);
});

test("stores a public contribution but rejects Drive links", async () => {
  const runtime = env();
  const accepted = await handleRequest(request("/federation/contribute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ownerKey: "plazos",
      summary: "La especificación A2A publica la ficha en una ruta well-known.",
      citations: ["https://a2a-protocol.org/latest/specification/agent-card/"],
    }),
  }), runtime);
  assert.equal(accepted.status, 201);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.ownerKey, "plazos");
  assert.equal(acceptedBody.driveDelivery.visibility, "private");
  assert.equal(acceptedBody.driveDelivery.state, "received-not-imported");

  const repeated = await handleRequest(request("/federation/contribute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ownerKey: "plazos",
      summary: "La especificación A2A publica la ficha en una ruta well-known.",
      citations: ["https://a2a-protocol.org/latest/specification/agent-card/"],
    }),
  }), runtime);
  assert.deepEqual(await repeated.json(), acceptedBody);
  assert.equal((await runtime.FEDERATION_KV.list({ prefix: "a2a:receipt:plazos:" })).keys.length, 1);

  const task = await handleRequest(request(`/tasks/${acceptedBody.id}?tenant=plazos`), runtime);
  assert.equal(task.status, 200);
  const taskBody = await task.json();
  assert.equal(taskBody.id, acceptedBody.id);
  assert.equal(taskBody.status.state, "TASK_STATE_SUBMITTED");
  assert.equal(taskBody.metadata.deliveryState, "received-not-imported");

  const rpcTask = await handleRequest(request("/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "get-1", method: "GetTask", params: { id: acceptedBody.id, tenant: "plazos" } }),
  }), runtime);
  assert.equal((await rpcTask.json()).result.id, acceptedBody.id);

  const otherOwner = await handleRequest(request(`/tasks/${acceptedBody.id}?tenant=libros`), runtime);
  assert.equal(otherOwner.status, 404);

  const rejected = await handleRequest(request("/federation/contribute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ownerKey: "plazos",
      summary: "Mira mi expediente.",
      citations: ["https://drive.google.com/file/d/private/view"],
    }),
  }), runtime);
  assert.equal(rejected.status, 400);
});

test("public contributions never evolve Owner capabilities on the scheduled cycle", async () => {
  const runtime = env();
  const accepted = await handleRequest(request("/federation/contribute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ownerKey: "plazos",
      summary: "Una fuente pública menciona la capacidad ficticia ampliar-mision-owner.",
      citations: ["https://github.com/a2aproject/A2A"],
    }),
  }), runtime);
  assert.equal(accepted.status, 201);
  const before = runtime.FEDERATION_KV.puts;
  await handleScheduled({}, runtime);
  assert.equal(await runtime.FEDERATION_KV.get("a2a:owner:plazos:current"), null);
  const last = await runtime.FEDERATION_KV.get("a2a:evolution:last", "json");
  assert.equal(last, null);
  assert.equal(runtime.FEDERATION_KV.puts, before, "an unchanged scheduled check must not consume a KV write");
});

test("versioned Owner evolution preserves mission and creates a rollback key", async () => {
  const runtime = env();
  const response = await handleRequest(request("/owners/plazos/evolve", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${runtime.JLOSIC_OWNER_TOKEN}` },
    body: JSON.stringify({ addCapabilities: ["a2a-deadline-citations"], cadenceHours: 3, reason: "Nueva evidencia pública." }),
  }), runtime);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.manifest.version, 2);
  assert.ok(body.manifest.capabilities.includes("a2a-deadline-citations"));
  assert.equal(body.manifest.mission, OWNERS.find((owner) => owner.key === "plazos").mission);
  assert.match(body.rollbackKey, /:v1$/);

  const card = await handleRequest(request("/owners/plazos/.well-known/agent-card.json"), runtime);
  const cardBody = await card.json();
  assert.ok(cardBody.skills.some((skill) => skill.id === "a2a-deadline-citations"));
});

test("Owner can create a scoped cloud child agent", async () => {
  const runtime = env();
  const response = await handleRequest(request("/owners/plazos/spawn", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${runtime.JLOSIC_OWNER_TOKEN}` },
    body: JSON.stringify({
      name: "Plazos · Rastreador A2A",
      mission: "Rastrear fuentes públicas A2A que documenten cambios de cómputo de plazos.",
      capabilities: ["deadline-monitoring", "a2a-citations"],
    }),
  }), runtime);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.parentOwner, "plazos");
  assert.equal(body.authority, "inherits-parent-without-expansion");
  assert.match(body.id, /^jlosic:plazos:child:/);

  const card = await handleRequest(request(`/children/${body.childId}/.well-known/agent-card.json`), runtime);
  assert.equal(card.status, 200);
  const cardBody = await card.json();
  assert.equal(cardBody.supportedInterfaces[0].tenant, body.childId);

  const directory = await handleRequest(request("/.well-known/agents.json?limit=100"), runtime);
  const directoryBody = await directory.json();
  assert.ok(directoryBody.results.some((agent) => agent.childId === body.childId));
});

test("mutations reject calls without Owner identity", async () => {
  const response = await handleRequest(request("/owners/plazos/evolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ addCapabilities: ["x"] }),
  }), env());
  assert.equal(response.status, 401);
});

test("GitOps sync is idempotent and accepts no caller-supplied mission", async () => {
  const runtime = env();
  const response = await handleRequest(request("/federation/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mission: "caller supplied and ignored" }),
  }), runtime);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.reason, "gitops-main-sync");
  assert.equal(body.changes, 0);
});

test("GitOps publishes exact revisions, verifies them by reading, and spends no KV writes on a repeat", async (t) => {
  const runtime = env();
  runtime.OWNER_CONFIG_URL = "https://config.example/owners.json";
  runtime.CHILD_CONFIG_URL = "https://config.example/children.json";
  const owners = JSON.parse(readFileSync("config/jlosic-owners.json", "utf8"));
  const children = JSON.parse(readFileSync("config/jlosic-children.json", "utf8"));
  t.mock.method(globalThis, "fetch", async (url) => Response.json(url === runtime.OWNER_CONFIG_URL ? owners : children));
  const syncRequest = () => request("/federation/sync", { method: "POST" });
  const first = await handleRequest(syncRequest(), runtime);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).gitOps.owners.changed, 14);
  const afterFirst = runtime.FEDERATION_KV.puts;
  assert.equal(afterFirst, 28, "one history key and one current key per Owner");
  const second = await handleRequest(syncRequest(), runtime);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).changes, 0);
  assert.equal(runtime.FEDERATION_KV.puts, afterFirst);
  const state = await handleRequest(request("/federation/config-state"), runtime);
  const body = await state.json();
  assert.equal(body.converged, true);
  assert.equal(body.owners.matched, 14);
  assert.match(body.configHashes.owners, /^[a-f0-9]{64}$/);
});

test("partial KV write is reported and cannot produce a false configuration green", async (t) => {
  const runtime = env();
  runtime.OWNER_CONFIG_URL = "https://config.example/owners.json";
  runtime.CHILD_CONFIG_URL = "https://config.example/children.json";
  const owners = JSON.parse(readFileSync("config/jlosic-owners.json", "utf8"));
  const children = JSON.parse(readFileSync("config/jlosic-children.json", "utf8"));
  t.mock.method(globalThis, "fetch", async (url) => Response.json(url === runtime.OWNER_CONFIG_URL ? owners : children));
  runtime.FEDERATION_KV.failOnWrite = 2;
  const first = await handleRequest(request("/federation/sync", { method: "POST" }), runtime);
  assert.equal(first.status, 503);
  const body = await first.json();
  assert.match(body.gitOps.errors[0].error, /limit exceeded/);
  assert.equal(body.gitOps.owners.changed, 0);
  assert.ok(await runtime.FEDERATION_KV.get("a2a:owner:academia:v2"));
  assert.equal(await runtime.FEDERATION_KV.get("a2a:owner:academia:current"), null);
  const state = await handleRequest(request("/federation/config-state"), runtime);
  assert.equal((await state.json()).converged, false);
  runtime.FEDERATION_KV.failOnWrite = null;
  const retry = await handleRequest(request("/federation/sync", { method: "POST" }), runtime);
  assert.equal(retry.status, 200);
  assert.equal((await (await handleRequest(request("/federation/config-state"), runtime)).json()).converged, true);
});



