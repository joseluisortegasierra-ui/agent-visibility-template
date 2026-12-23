import { parseDate } from "./deadline.mjs";
import { checkFindings } from "./evidence.mjs";
import { DEFAULT_MODEL, ModelError, explainLetter, readLetter } from "./nebius.mjs";

const MAX_BODY = 12_000_000;
const MAX_PAGES = 4;
const json = (value, status = 200) => Response.json(value, {
  status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

async function readBody(request) {
  if (Number(request.headers.get("content-length")) > MAX_BODY) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

export async function handle(request, env) {
  const { pathname, origin } = new URL(request.url);
  if (pathname !== "/api/explain") return json({ error: "not-found" }, 404);
  if (request.method !== "POST") return json({ error: "method-not-allowed" }, 405);
  // Other websites must not be able to spend this deployment's credits from a visitor's browser.
  if ((request.headers.get("origin") ?? origin) !== origin) return json({ error: "forbidden-origin" }, 403);
  if (!env.NEBIUS_API_KEY) return json({ error: "not-configured" }, 503);
  if (env.LIMITER) {
    const { success } = await env.LIMITER.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
    if (!success) return json({ error: "too-many-requests" }, 429);
  }

  const raw = await readBody(request);
  if (raw === null) return json({ error: "too-large" }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return json({ error: "invalid-json" }, 400); }
  const images = input?.images;
  if (!Array.isArray(images) || !images.length || images.length > MAX_PAGES
    || !images.every((image) => typeof image === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image))) {
    return json({ error: "invalid-images" }, 400);
  }
  const notified = input.notified || null;
  if (notified && !parseDate(notified)) return json({ error: "invalid-date" }, 400);

  try {
    const [lines, second] = await Promise.all([readLetter(env, images, 1), readLetter(env, images, 2)]);
    if (lines.length < 3) return json({ error: "unreadable" }, 422);
    const analysis = await explainLetter(env, lines, input.language === "en" ? "en" : "es");
    const { findings, discarded } = checkFindings(analysis, lines, second, notified);
    return json({
      sender: analysis.sender, summary: analysis.summary, documentType: analysis.documentType,
      findings, discarded: discarded.length, lines, model: env.NEBIUS_MODEL || DEFAULT_MODEL,
    });
  } catch (error) {
    if (error instanceof ModelError) return json({ error: error.message }, 502);
    throw error;
  }
}

export default { fetch: handle };
