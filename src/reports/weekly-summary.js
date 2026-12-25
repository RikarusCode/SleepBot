// The summary posted every Monday, covering the 7 days before it. A sleep
// belongs to the day you woke up, in the time zone you woke up in.
const { DateTime } = require("luxon");
const { minutesAsleep } = require("../core/time");
const { formatDuration } = require("../core/format");

function buildWeeklySummary(sleeps, nowMs, zone) {
  const today = DateTime.fromMillis(nowMs, { zone }).startOf("day");
  const first = today.minus({ days: 7 });
  const last = today.minus({ days: 1 });
  const title = `📊 **Weekly Sleep Summary** (${first.toFormat("MMM d")} - ${last.toFormat("MMM d")})`;

  const week = sleeps
    .map((sleep) => ({
      ...sleep,
      date: DateTime.fromMillis(sleep.wake_ms, { zone: sleep.wake_zone }).toISODate(),
      minutes: minutesAsleep(sleep),
    }))
    .filter(({ date }) => date >= first.toISODate() && date <= last.toISODate());
  if (week.length === 0) return `${title}\n\nNo completed sleep this week.`;

  return [
    title,
    "",
    "**Average sleep per logged day** (naps included)",
    ...averageLines(week),
    ...extremeLines(week),
    ...energyLines(week),
  ].join("\n");
}

// One line per person, most sleep first. Naps add to that day's total.
function averageLines(week) {
  return [...Map.groupBy(week, (sleep) => sleep.user_id)]
    .map(([userId, sleeps]) => {
      const days = new Set(sleeps.map((sleep) => sleep.date)).size;
      const naps = sleeps.filter((sleep) => sleep.type === "nap").length;
      const total = sleeps.reduce((sum, sleep) => sum + sleep.minutes, 0);
      return { userId, days, naps, average: Math.round(total / days) };
    })
    .sort((a, b) => b.average - a.average)
    .map(({ userId, days, naps, average }) => {
      const details = [plural(days, "day"), naps && plural(naps, "nap")].filter(Boolean).join(", ");
      return `<@${userId}>: **${formatDuration(average)}** (${details})`;
    });
}

function extremeLines(week) {
  const nights = week.filter((sleep) => sleep.type === "sleep").sort((a, b) => a.minutes - b.minutes);
  if (nights.length === 0) return [];
  const describe = ({ minutes, username }) => `${formatDuration(minutes)} (${username})`;
  return ["", `**Longest sleep:** ${describe(nights.at(-1))}`, `**Shortest sleep:** ${describe(nights[0])}`];
}

function energyLines(week) {
  const averages = ["evening", "morning"].flatMap((time) => {
    const ratings = week.map((sleep) => sleep[`${time}_rating`]).filter((rating) => rating != null);
    if (ratings.length === 0) return [];
    const average = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length;
    return [`${average.toFixed(1)}/10 ${time}`];
  });
  return averages.length > 0 ? [`**Average energy:** ${averages.join(", ")}`] : [];
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

module.exports = { buildWeeklySummary };
