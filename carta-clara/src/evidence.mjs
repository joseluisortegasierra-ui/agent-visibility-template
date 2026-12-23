/** Nothing the model says is shown as found in the letter unless the letter says it. */
import { durations, lastDay, plain } from "./deadline.mjs";

const COURT = /\b(juzgado|tribunal|contencioso|demanda|audiencia)\b/;
const amounts = (text) => (String(text).match(/\d[\d.]*(?:,\d{1,2})?\s*(?:€|euros?\b|EUR\b)/gi) ?? [])
  .map((value) => value.replace(/[^\d,]/g, "").replace(/,00$/, ""));

function locate(lines, line, quote) {
  const wanted = plain(quote);
  if (wanted.length < 6 || !Number.isInteger(line) || line < 1 || line > lines.length) return null;
  // A sentence often runs over several printed lines; the cited one must be part of it.
  for (let from = Math.max(1, line - 2); from <= line; from++) {
    for (let to = line; to <= Math.min(lines.length, line + 3); to++) {
      if (plain(lines.slice(from - 1, to).join("\n")).includes(wanted)) {
        while (from < line && plain(lines.slice(from, to).join("\n")).includes(wanted)) from++;
        return { from, to };
      }
    }
  }
  return null;
}

export function checkFindings({ findings, documentType }, lines, secondReading, notified) {
  const shown = [], discarded = [];
  const second = plain(secondReading.join("\n"));
  for (const item of findings) {
    const where = locate(lines, item.line, item.quote);
    if (!where) { discarded.push({ ...item, reason: "quote-not-in-letter" }); continue; }
    const result = { kind: item.kind, text: item.text, quote: item.quote, ...where };

    if (item.kind === "amount") {
      const read = amounts(item.quote);
      if (!read.length || !read.every((value) => amounts(secondReading.join("\n")).includes(value))) {
        result.warning = "read-differently";
      }
    }
    if (item.kind === "deadline") {
      const found = durations(item.quote);
      const context = plain(lines.slice(Math.max(0, where.from - 2), where.to + 1).join("\n"));
      if (found.length !== 1) result.deadline = { status: "not-computed", reason: "no-single-duration" };
      else if (!durations(second).some((d) => d.amount === found[0].amount && d.type === found[0].type)) {
        result.deadline = { status: "not-computed", reason: "read-differently" };
      } else if (documentType !== "administrative" || COURT.test(context)) {
        result.deadline = { status: "not-computed", reason: "not-administrative", duration: found[0] };
      } else if (found[0].type === "hours") {
        result.deadline = { status: "not-computed", reason: "hours", duration: found[0] };
      } else if (/publicacion/.test(context) && !/notificacion|recepcion/.test(context)) {
        result.deadline = { status: "not-computed", reason: "counts-from-publication", duration: found[0] };
      } else if (!notified) {
        result.deadline = { status: "needs-date", duration: found[0] };
      } else {
        result.deadline = { status: "computed", duration: found[0], lastDay: lastDay(notified, found[0]) };
      }
    }
    shown.push(result);
  }
  return { findings: shown, discarded };
}
