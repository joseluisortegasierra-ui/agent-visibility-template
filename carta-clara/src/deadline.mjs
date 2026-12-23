/**
 * Deadlines are read and counted by code, never by the model.
 * Rules: article 30 of Spanish Law 39/2015 (administrative procedure).
 */
const FIXED_HOLIDAYS = ["01-01", "01-06", "05-01", "08-15", "10-12", "11-01", "12-06", "12-08", "12-25"];
const NUMBERS = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, sesenta: 60, noventa: 90,
};
const DURATION = new RegExp(
  `\\b(\\d{1,3}|${Object.keys(NUMBERS).join("|")})\\s*(?:\\(\\s*\\w+\\s*\\)\\s*)?(dias?|mes(?:es)?|anos?|horas?)\\b\\s*(habiles|naturales)?`, "g",
);

export const plain = (text) => String(text ?? "")
  .replace(/[ñÑ]/g, "n").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/-\s*\n\s*/g, "").replace(/\s+/g, " ").trim();

/** Every distinct duration written in the text. */
export function durations(text) {
  const found = new Map();
  for (const [, amount, unit, kind] of plain(text).matchAll(DURATION)) {
    const n = NUMBERS[amount] ?? Number(amount);
    const type = unit.startsWith("dia") ? (kind === "naturales" ? "calendar-days" : "business-days")
      : unit.startsWith("mes") ? "months" : unit.startsWith("ano") ? "years" : "hours";
    if (n > 0) found.set(`${n}:${type}`, { amount: n, type, assumedBusiness: unit.startsWith("dia") && !kind });
  }
  return [...found.values()];
}

const iso = (date) => date.toISOString().slice(0, 10);
const addDays = (date, n) => new Date(date.getTime() + n * 86400000);

function goodFriday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(addDays(new Date(Date.UTC(year, month - 1, day)), -2));
}

export function isBusinessDay(date) {
  const day = iso(date), weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !FIXED_HOLIDAYS.includes(day.slice(5))
    && day !== goodFriday(date.getUTCFullYear());
}

export function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || iso(date) !== value ? null : date;
}

/** `notified` is the day the person received the letter, not the date printed on it. */
export function lastDay(notified, { amount, type }) {
  const start = parseDate(notified);
  if (!start) throw new Error("invalid-notification-date");
  let end = start;
  if (type === "business-days") {
    for (let left = amount; left > 0;) { end = addDays(end, 1); if (isBusinessDay(end)) left--; }
  } else if (type === "calendar-days") {
    end = addDays(start, amount);
  } else if (type === "months" || type === "years") {
    const months = type === "years" ? amount * 12 : amount;
    const y = start.getUTCFullYear(), m = start.getUTCMonth() + months;
    const monthEnd = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    end = new Date(Date.UTC(y, m, Math.min(start.getUTCDate(), monthEnd)));
  } else throw new Error("unsupported-unit");
  while (!isBusinessDay(end)) end = addDays(end, 1);
  return iso(end);
}
