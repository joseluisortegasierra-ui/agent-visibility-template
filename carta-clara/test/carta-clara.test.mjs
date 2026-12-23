import test from "node:test";
import assert from "node:assert/strict";
import { durations, lastDay } from "../src/deadline.mjs";
import { checkFindings } from "../src/evidence.mjs";
import { handle } from "../src/index.mjs";

const LETTER = [
  "AYUNTAMIENTO DE VILLAEJEMPLO", "Se le requiere para que, en el plazo de DIEZ DÍAS",
  "HÁBILES desde la notificación, aporte el certificado.", "Importe pendiente: 1.240,50 €.",
  "Contra esta resolución cabe recurso de reposición en el plazo de UN MES.", "Texto intermedio.", "Otro texto.",
  "Podrá acudir al Juzgado de lo Contencioso en el plazo de dos meses.",
];
const finding = (kind, line, quote) => ({ kind, line, quote, text: "x" });
const check = (items, { second = LETTER, notified = "2026-12-23", documentType = "administrative" } = {}) =>
  checkFindings({ findings: items, documentType }, LETTER, second, notified);

test("durations are read from the letter's own words", () => {
  assert.deepEqual(durations("DIEZ (10) DÍAS HÁBILES"), [{ amount: 10, type: "business-days", assumedBusiness: false }]);
  assert.deepEqual(durations("30 días naturales"), [{ amount: 30, type: "calendar-days", assumedBusiness: false }]);
  assert.equal(durations("quince días")[0].assumedBusiness, true);
  assert.deepEqual(durations("un año").map((d) => d.type), ["years"]);
  assert.deepEqual(durations("el 10 de enero"), []);
});

test("counts business days, months and holidays as article 30 says", () => {
  const days = (n) => ({ amount: n, type: "business-days" }), months = (n) => ({ amount: n, type: "months" });
  assert.equal(lastDay("2026-12-23", days(10)), "2027-01-11"); // skips 25 Dec, 1 and 6 Jan and weekends
  assert.equal(lastDay("2027-03-24", days(2)), "2027-03-29"); // skips Good Friday, 26 March
  assert.equal(lastDay("2027-01-31", months(1)), "2027-03-01"); // 28 Feb is a Sunday
  assert.equal(lastDay("2026-12-15", months(1)), "2027-01-15");
  assert.equal(lastDay("2026-12-23", { amount: 2, type: "calendar-days" }), "2026-12-28"); // 25 Dec moves on
  assert.throws(() => lastDay("2027-02-30", days(1)));
});

test("a quote may span lines, and one that is not in the letter is discarded", () => {
  const { findings, discarded } = check([
    finding("deadline", 2, "en el plazo de diez días hábiles"), finding("deadline", 2, "en el plazo de veinte días hábiles"),
    finding("action", 7, "aporte el certificado"),
  ]);
  assert.equal(findings.length, 1);
  assert.deepEqual([findings[0].from, findings[0].to, findings[0].deadline.lastDay], [2, 3, "2027-01-11"]);
  assert.equal(discarded.length, 2);
});

test("no date is given when it would not be safe", () => {
  const reason = (item, options) => check([item], options).findings[0].deadline;
  const ten = finding("deadline", 2, "en el plazo de diez días hábiles");
  assert.equal(reason(ten, { notified: null }).status, "needs-date");
  assert.equal(reason(ten, { documentType: "judicial" }).reason, "not-administrative");
  assert.equal(reason(finding("deadline", 8, "en el plazo de dos meses")).reason, "not-administrative");
  assert.equal(reason(ten, { second: LETTER.map((l) => l.replace("DIEZ", "SEIS")) }).reason, "read-differently");
});

test("an amount read differently twice carries a warning", () => {
  const item = finding("amount", 4, "Importe pendiente: 1.240,50 €");
  assert.equal(check([item]).findings[0].warning, undefined);
  assert.equal(check([item], { second: ["Importe pendiente: 1.340,50 €"] }).findings[0].warning, "read-differently");
});

const image = "data:image/png;base64,AAAA";
const post = (body, headers = {}) => new Request("https://carta.example/api/explain", {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
});

test("end to end with a simulated model: reads twice, explains once, keeps only what is proven", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const content = body.response_format.json_schema.name === "reading" ? { lines: LETTER } : {
      sender: "Ayuntamiento", documentType: "administrative", summary: "Te piden un certificado.",
      findings: [finding("deadline", 2, "en el plazo de DIEZ DÍAS HÁBILES"), finding("amount", 4, "multa de 900 €")],
    };
    return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  });
  const response = await handle(post({ images: [image], notified: "2026-12-23" }), { NEBIUS_API_KEY: "k" });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.body.model === "nvidia/Nemotron-3.5-Super-VL" && c.url.startsWith("https://api.tokenfactory.nebius.com/v1/")));
  assert.equal(result.findings[0].deadline.lastDay, "2027-01-11");
  assert.equal(result.discarded, 1);
});

test("rejects bad input and says plainly when the model is missing or fails", async (t) => {
  const status = async (request, env = { NEBIUS_API_KEY: "k" }) => (await handle(request, env)).status;
  assert.equal(await status(post({ images: [image] }), {}), 503);
  assert.equal(await status(post({ images: ["https://evil.example/a.png"] })), 400);
  assert.equal(await status(post({ images: Array(5).fill(image) })), 400);
  assert.equal(await status(post({ images: [image], notified: "2027-02-30" })), 400);
  assert.equal(await status(post({ images: [image] }, { origin: "https://evil.example" })), 403);
  t.mock.method(globalThis, "fetch", async () => new Response("no", { status: 401 }));
  const failed = await handle(post({ images: [image] }), { NEBIUS_API_KEY: "secret-value" });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: "model-http-401" });
});
