// Clock times like "11pm". A typed time is either clear or reported as
// ambiguous so the bot can ask. Nothing in here guesses.
const { DateTime } = require("luxon");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// How a time was given. Stored in the bed_typed and wake_typed columns.
const SOURCE = { LIVE: 0, TYPED: 1, PREDICTED: 2 };

const CLOCK_PATTERN = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i;

// "11pm", "9:30 am", "21:15" -> { hour, minute }
// "8:54"                     -> { ambiguous: true, hour, minute }  (needs am/pm)
// anything else              -> null
function parseClock(text) {
  const match = text.trim().match(CLOCK_PATTERN);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (minute > 59) return null;

  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    return withSuffix({ hour, minute }, match[3][0].toLowerCase() === "p" ? "pm" : "am");
  }
  if (hour > 23) return null;
  if (hour === 0 || hour > 12) return { hour, minute };
  return { ambiguous: true, hour, minute };
}

function withSuffix({ hour, minute }, suffix) {
  return { hour: (hour % 12) + (suffix === "pm" ? 12 : 0), minute };
}

// The given day (a luxon DateTime), at this time.
function atClock(day, { hour, minute }) {
  return day.set({ hour, minute, second: 0, millisecond: 0 });
}

// The most recent moment, at or before `beforeMs`, when a clock in `zone` showed this time.
function lastOccurrence(clock, zone, beforeMs) {
  const before = DateTime.fromMillis(beforeMs, { zone });
  const sameDay = atClock(before, clock);
  return (sameDay <= before ? sameDay : atClock(before.minus({ days: 1 }), clock)).toMillis();
}

function minutesAsleep(sleep) {
  return Math.round((sleep.wake_ms - sleep.bed_ms) / MINUTE);
}

module.exports = { HOUR, DAY, SOURCE, parseClock, withSuffix, atClock, lastOccurrence, minutesAsleep };
