// Works out exactly when a gn or gm happened.
const { DateTime } = require("luxon");
const { HOUR, SOURCE, withSuffix, lastOccurrence } = require("./time");
const { resolveDate } = require("./dates");
const { problem, formatClock, formatDayTime } = require("./format");

// Returns { ms, source }, or { reply } if the bot has to ask or refuse.
// Callers handle a missing am/pm first, with askAmPm.
function resolveMoment(request, zone) {
  const { clock, date, nowMs } = request;
  if (!clock) return { ms: nowMs, source: SOURCE.LIVE };

  if (date) {
    const resolved = resolveDate(date, clock, zone, nowMs);
    if (resolved.problem) return { reply: problem(resolved.problem) };
    return { ms: resolved.ms, source: resolved.ms > nowMs ? SOURCE.PREDICTED : SOURCE.TYPED };
  }

  // "gn 11pm" sent at 10:55 PM could be 5 minutes from now, or last night.
  const last = lastOccurrence(clock, zone, nowMs);
  const withinTheHour = lastOccurrence(clock, zone, nowMs + HOUR);
  if (withinTheHour > nowMs) return { reply: askWhichDay(request, zone, [last, withinTheHour]) };
  return { ms: last, source: SOURCE.TYPED };
}

function askAmPm(request) {
  const { clock, rating } = request;
  const options = ["am", "pm"].map((suffix) => withSuffix(clock, suffix));
  const [am, pm] = options.map(formatClock);
  const couldBeRating = clock.minute === 0 && clock.hour <= 10 && rating == null;
  return {
    text: `Is that **${am}** or **${pm}**?${couldBeRating ? ` (For a rating, use \`!${clock.hour}\`.)` : ""}`,
    choices: options.map((option) => ({
      label: formatClock(option),
      request: { ...request, clock: option },
    })),
  };
}

function askWhichDay(request, zone, moments) {
  return {
    text: `Which **${formatClock(request.clock)}** do you mean?`,
    choices: moments.map((ms) => {
      const { year, month, day } = DateTime.fromMillis(ms, { zone });
      return {
        label: formatDayTime(ms, zone),
        request: { ...request, date: { type: "calendar", year, month, day } },
      };
    }),
  };
}

module.exports = { resolveMoment, askAmPm };
