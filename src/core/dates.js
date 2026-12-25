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
const { DAY, atClock } = require("./time");

const MAX_AHEAD = 2 * DAY;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const COUNTS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

const MONTH_NAME =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY_NUMBER = "(\\d{1,2})(?:st|nd|rd|th)?";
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
  [`${START}${MONTH_NAME}\\s*${DAY_NUMBER}${YEAR}(?!\\w|\\s*[ap]\\.?m\\b)`, (m) => calendar(m[3], month(m[1]), m[2])],
  [`${START}${DAY_NUMBER}\\s*(?:of\\s+)?${MONTH_NAME}(?!\\w)${YEAR}`, (m) => calendar(m[3], month(m[2]), m[1])],
  [`${START}day before yesterday${END}`, () => ({ type: "ago", days: 2 })],
  [`${START}last night${END}`, () => ({ type: "lastNight" })],
  [`${START}yesterday${END}`, () => ({ type: "ago", days: 1 })],
  [`${START}(?:tomorrow|tmrw?|tmw)${END}`, () => ({ type: "ago", days: -1 })],
  [`${START}tonight${END}`, () => ({ type: "tonight" })],
  [`${START}(?:today|this morning)${END}`, () => ({ type: "ago", days: 0 })],
  [
    `${START}(\\d{1,3}|${Object.keys(COUNTS).join("|")})\\s+(day|week)s?\\s+ago${END}`,
    ([, count, unit]) => {
      const number = COUNTS[count.toLowerCase()] ?? Number(count);
      return { type: "ago", days: unit.toLowerCase() === "week" ? number * 7 : number };
    },
  ],
  [
    `${START}(last\\s+)?(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)${END}`,
    (m) => ({ type: "weekday", weekday: WEEKDAYS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, last: Boolean(m[1]) }),
  ],
  [`${START}(\\d{1,2})(?:st|nd|rd|th)${END}`, (m) => ({ type: "dayOfMonth", day: Number(m[1]) })],
].map(([source, build]) => [new RegExp(source, "i"), build]);

// "8 dec 20" could be the 8th or the 20th.
const TWO_DAYS = new RegExp(`${START}\\d{1,2}\\s+${MONTH_NAME}\\s*\\d{1,2}(?!\\d|\\s*:|\\s*[ap]\\.?m)`, "i");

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

    if (!isRealDate(date)) {
      return { problem: `\`${m[0].trim()}\` isn't a real date. Numbers go month first, like \`12/20\`.` };
    }
  }
  return { date, rest };
}

function isRealDate(date) {
  if (date.type === "dayOfMonth") return date.day >= 1 && date.day <= 31;
  if (date.type !== "calendar") return true;
  const year = date.year ?? 2024; // a leap year, so Feb 29 is allowed
  return DateTime.utc(year, date.month, date.day).isValid;
}

// The moment a clock showed this time on this date. Returns { ms } or { problem }.
function resolveDate(date, clock, zone, nowMs) {
  const when = RESOLVERS[date.type](date, clock, DateTime.fromMillis(nowMs, { zone }));
  if (!when) return { problem: "That date doesn't exist this year. Add the year." };
  if (when.toMillis() - nowMs > MAX_AHEAD) {
    return { problem: `${when.toFormat("ccc LLL d yyyy, h:mm a")} is more than 2 days away.` };
  }
  return { ms: when.toMillis() };
}

const RESOLVERS = {
  // Without a year, whichever one puts it closest to now.
  calendar({ year, month, day }, { hour, minute }, now) {
    const years = year ? [year] : [now.year - 1, now.year, now.year + 1];
    const [closest] = years
      .map((y) => DateTime.fromObject({ year: y, month, day, hour, minute }, { zone: now.zone }))
      .filter((t) => t.isValid)
      .sort((a, b) => Math.abs(a - now) - Math.abs(b - now));
    return closest;
  },

  ago: ({ days }, clock, now) => atClock(now.minus({ days }), clock),

  // Yesterday evening through this morning.
  lastNight: (_date, clock, now) => atClock(clock.hour >= 12 ? now.minus({ days: 1 }) : now, clock),

  // "1am tonight" said in the evening is after midnight.
  tonight: (_date, clock, now) =>
    atClock(clock.hour < 12 && now.hour >= 12 ? now.plus({ days: 1 }) : now, clock),

  // Always the last one that has happened. "last" also rules out today.
  weekday({ weekday, last }, clock, now) {
    let daysBack = (now.weekday - weekday + 7) % 7;
    if (daysBack === 0 && (last || atClock(now, clock) > now)) daysBack = 7;
    return atClock(now.minus({ days: daysBack }), clock);
  },

  // The next 48 hours if it falls there, or else the last time it was that day.
  dayOfMonth({ day }, clock, now) {
    for (let monthsBack = -1; ; monthsBack++) {
      const month = now.startOf("month").minus({ months: monthsBack });
      if (day > month.daysInMonth) continue;
      const when = atClock(month.set({ day }), clock);
      if (when - now <= MAX_AHEAD) return when;
    }
  },
};

module.exports = { MONTHS, extractDate, resolveDate };
