// src/dates.js
// Reads dates people type and works out the exact moment they mean.
//
//   dec 20 · december 20th · 20th of dec · dec 20 2026 · 12/20 · 12/20/26
//   2026-12-20 · the 20th · today · yesterday · last night · monday
//   last monday · 3 days ago · a week ago · tonight · tomorrow
//
// Numeric dates are month first. A date without a year is the nearest one.
// Today, tomorrow and exact dates can be up to 48 hours ahead. Weekdays always
// mean the last one.
const { DateTime } = require("luxon");

const MAX_AHEAD_MS = 48 * 60 * 60 * 1000;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const COUNTS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

const MON =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(?:\\s+(\\d{4}))?(?![\\d:])";
const START = "(?<![\\w:/-])";
const END = "(?![\\w:/-])";

const month = (text) => MONTHS.indexOf(text.slice(0, 3).toLowerCase()) + 1;
const calendar = (y, m, d) => ({
  type: "calendar",
  year: y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null,
  month: Number(m),
  day: Number(d),
});

// Tried in order. More specific patterns come first.
const PATTERNS = [
  [`${START}(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})${END}`, (m) => calendar(m[1], m[2], m[3])],
  [`${START}(\\d{1,2})[-/](\\d{1,2})[-/](\\d{4}|\\d{2})${END}`, (m) => calendar(m[3], m[1], m[2])],
  [`${START}(\\d{1,2})/(\\d{1,2})${END}`, (m) => calendar(null, m[1], m[2])],
  [`${START}${MON}\\s*${DAY}${YEAR}(?!\\w|\\s*[ap]\\.?m\\b)`, (m) => calendar(m[3], month(m[1]), m[2])],
  [`${START}${DAY}\\s*(?:of\\s+)?${MON}(?!\\w)${YEAR}`, (m) => calendar(m[3], month(m[2]), m[1])],
  [`${START}day before yesterday${END}`, () => ({ type: "ago", days: 2 })],
  [`${START}last night${END}`, () => ({ type: "lastNight" })],
  [`${START}yesterday${END}`, () => ({ type: "ago", days: 1 })],
  [`${START}(?:tomorrow|tmrw?|tmw)${END}`, () => ({ type: "ago", days: -1 })],
  [`${START}tonight${END}`, () => ({ type: "tonight" })],
  [`${START}(?:today|this morning)${END}`, () => ({ type: "ago", days: 0 })],
  [
    `${START}(\\d{1,3}|${Object.keys(COUNTS).join("|")})\\s+(day|week)s?\\s+ago${END}`,
    (m) => ({ type: "ago", days: (COUNTS[m[1].toLowerCase()] ?? Number(m[1])) * (m[2].toLowerCase() === "week" ? 7 : 1) }),
  ],
  [
    `${START}(last\\s+)?(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)${END}`,
    (m) => ({ type: "weekday", weekday: WEEKDAYS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, last: Boolean(m[1]) }),
  ],
  [`${START}(\\d{1,2})(?:st|nd|rd|th)${END}`, (m) => ({ type: "dayOfMonth", day: Number(m[1]) })],
].map(([source, build]) => [new RegExp(source, "i"), build]);

// "8 dec 20" could be the 8th or the 20th.
const TWO_DAYS = new RegExp(`${START}\\d{1,2}\\s+${MON}\\s*\\d{1,2}(?!\\d|\\s*:|\\s*[ap]\\.?m)`, "i");

// Pulls one date out of the text.
// Returns { date, rest } (date is null if there isn't one) or { problem }.
function extractDate(text) {
  if (TWO_DAYS.test(text)) return { problem: "I can't tell which number is the day. Try `dec 20`." };

  let date = null;
  let rest = text;
  for (const [pattern, build] of PATTERNS) {
    const m = rest.match(pattern);
    if (!m) continue;
    if (date) return { problem: "I see more than one date. Use just one." };
    date = build(m);
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.replace(/\s+/g, " ").trim();
    if (pattern.test(rest)) return { problem: "I see more than one date. Use just one." };

    const tooBig =
      date.type === "calendar"
        ? !DateTime.utc(date.year ?? 2024, date.month, date.day).isValid // 2024 so Feb 29 is allowed
        : date.type === "dayOfMonth" && (date.day < 1 || date.day > 31);
    if (tooBig) return { problem: `\`${m[0].trim()}\` isn't a real date. Numbers go month first, like \`12/20\`.` };
  }
  return { date, rest };
}

// The moment a clock showed this time on this date. Returns { ms } or { problem }.
function resolveDate(date, clock, zone, nowMs) {
  const now = DateTime.fromMillis(nowMs, { zone });
  const time = { hour: clock.hour, minute: clock.minute, second: 0, millisecond: 0 };
  let when;

  if (date.type === "calendar") {
    const on = (year) => DateTime.fromObject({ year, month: date.month, day: date.day, ...time }, { zone });
    const years = date.year ? [date.year] : [now.year - 1, now.year, now.year + 1];
    [when] = years.map(on).filter((t) => t.isValid).sort((a, b) => Math.abs(a - now) - Math.abs(b - now));
    if (!when) return { problem: "That date doesn't exist this year. Add the year." };
  } else if (date.type === "ago") {
    when = now.minus({ days: date.days }).set(time);
  } else if (date.type === "lastNight") {
    when = (clock.hour >= 12 ? now.minus({ days: 1 }) : now).set(time);
  } else if (date.type === "tonight") {
    // "1am tonight" said in the evening is after midnight.
    when = (clock.hour < 12 && now.hour >= 12 ? now.plus({ days: 1 }) : now).set(time);
  } else if (date.type === "weekday") {
    let back = (now.weekday - date.weekday + 7) % 7;
    if (back === 0 && (date.last || now.set(time) > now)) back = 7;
    when = now.minus({ days: back }).set(time);
  } else {
    // The next 48 hours if it falls there, or else the last time it was that day.
    for (let back = -1; back < 4 && !when; back++) {
      const m = now.startOf("month").minus({ months: back });
      if (date.day > m.daysInMonth) continue;
      const t = m.set({ day: date.day, ...time });
      if (t - now <= MAX_AHEAD_MS) when = t;
    }
  }

  if (when - now > MAX_AHEAD_MS) {
    return { problem: `${when.toFormat("ccc LLL d yyyy, h:mm a")} is more than 2 days away.` };
  }
  return { ms: when.toMillis() };
}

module.exports = { extractDate, resolveDate };
