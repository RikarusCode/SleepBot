// src/summary.js
const { DateTime } = require("luxon");
const { formatDuration } = require("./time");

// Summary of the 7 days before today. A sleep belongs to the day you woke up,
// in the time zone you woke up in.
function buildWeeklySummary(sleeps, nowMs, zone) {
  const today = DateTime.fromMillis(nowMs, { zone }).startOf("day");
  const first = today.minus({ days: 7 });
  const last = today.minus({ days: 1 });
  const title = `📊 **Weekly Sleep Summary** (${first.toFormat("MMM d")} - ${last.toFormat("MMM d")})`;

  const week = sleeps
    .map((s) => ({
      ...s,
      date: DateTime.fromMillis(s.wake_ms, { zone: s.wake_zone }).toISODate(),
      minutes: Math.round((s.wake_ms - s.bed_ms) / 60000),
    }))
    .filter((s) => s.date >= first.toISODate() && s.date <= last.toISODate());
  if (week.length === 0) return `${title}\n\nNo completed sleep this week.`;

  // Naps add to that day's total for that person.
  const people = new Map();
  for (const s of week) {
    if (!people.has(s.user_id)) people.set(s.user_id, { days: new Map(), naps: 0 });
    const person = people.get(s.user_id);
    person.days.set(s.date, (person.days.get(s.date) || 0) + s.minutes);
    if (s.type === "nap") person.naps += 1;
  }

  const lines = [title, "", "**Average sleep per logged day** (naps included)"];
  const averages = [...people].map(([userId, { days, naps }]) => ({
    userId,
    naps,
    days: days.size,
    average: Math.round([...days.values()].reduce((a, b) => a + b, 0) / days.size),
  }));
  for (const p of averages.sort((a, b) => b.average - a.average)) {
    const naps = p.naps ? `, ${p.naps} nap${p.naps === 1 ? "" : "s"}` : "";
    lines.push(`<@${p.userId}>: **${formatDuration(p.average)}** (${p.days} day${p.days === 1 ? "" : "s"}${naps})`);
  }

  const nights = week.filter((s) => s.type === "sleep").sort((a, b) => a.minutes - b.minutes);
  if (nights.length > 0) {
    const longest = nights[nights.length - 1];
    lines.push("", `**Longest sleep:** ${formatDuration(longest.minutes)} (${longest.username})`);
    lines.push(`**Shortest sleep:** ${formatDuration(nights[0].minutes)} (${nights[0].username})`);
  }

  const mean = (key) => {
    const values = week.map((s) => s[key]).filter((v) => v != null);
    return values.length ? `${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}/10` : null;
  };
  const energy = [["evening", mean("evening_rating")], ["morning", mean("morning_rating")]].filter(([, v]) => v);
  if (energy.length) lines.push(`**Average energy:** ${energy.map(([k, v]) => `${v} ${k}`).join(", ")}`);

  return lines.join("\n");
}

module.exports = { buildWeeklySummary };
