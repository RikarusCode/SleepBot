// Turns stored sleep into the text the bot sends.
const { DateTime } = require("luxon");
const { HOUR, SOURCE, minutesAsleep } = require("./time");
const { zoneLabel } = require("./zones");

const MAX_NOTE_IN_LIST = 40;

const problem = (text) => ({ text: `⚠️ ${text} Nothing was logged.` });

const inZone = (ms, zone) => DateTime.fromMillis(ms, { zone });
const formatDay = (ms, zone) => inZone(ms, zone).toFormat("ccc LLL d");
const formatTime = (ms, zone) => inZone(ms, zone).toFormat("h:mm a");

// "Tue Dec 22, 11:00 PM PT"
const formatDayTime = (ms, zone) => `${formatDay(ms, zone)}, ${formatTime(ms, zone)} ${zoneLabel(zone)}`;

const formatBedtime = (sleep) => formatDayTime(sleep.bed_ms, sleep.bed_zone);
const formatWakeTime = (sleep) => formatDayTime(sleep.wake_ms, sleep.wake_zone);

// "11:00 PM"
function formatClock({ hour, minute }) {
  return DateTime.fromObject({ hour, minute }, { zone: "UTC" }).toFormat("h:mm a");
}

// "8h 30m"
function formatDuration(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return [hours && `${hours}h`, (minutes || !hours) && `${minutes}m`].filter(Boolean).join(" ");
}

// "Tue Dec 22, 11:00 PM → Wed Dec 23, 7:30 AM PT, **8h 30m**"
// The first zone is only shown if it differs, and the second day likewise.
function formatSleep(sleep) {
  const bedDay = formatDay(sleep.bed_ms, sleep.bed_zone);
  const bedTime = formatTime(sleep.bed_ms, sleep.bed_zone);
  const bedZone = sleep.bed_zone === sleep.wake_zone ? "" : ` ${zoneLabel(sleep.bed_zone)}`;
  const sameDay = bedDay === formatDay(sleep.wake_ms, sleep.wake_zone);
  const wake = sameDay
    ? `${formatTime(sleep.wake_ms, sleep.wake_zone)} ${zoneLabel(sleep.wake_zone)}`
    : formatWakeTime(sleep);
  return `${bedDay}, ${bedTime}${bedZone} → ${wake}, **${formatDuration(minutesAsleep(sleep))}**`;
}

// "`gm 7am dec 21`": how to finish a gn, using the day you'd have woken up.
function gmExample(sleep) {
  const day = inZone(sleep.bed_ms + 8 * HOUR, sleep.bed_zone).toFormat("LLL d").toLowerCase();
  return `\`gm 7am ${day}\``;
}

// The reply after saving something. Typed messages get a short one, so the
// channel stays tidy. Slash commands leave no message behind, so theirs is full.
function formatSaved(sleep, isFull) {
  const text = isFull ? fullReply(sleep) : shortReply(sleep);
  if (sleep.status === "incomplete") return `${text}\nFinish it with something like ${gmExample(sleep)}.`;
  return text + predictedTip(sleep.status === "complete" ? sleep.wake_typed : sleep.bed_typed);
}

// A typed gn only gets a reaction. Discord falls back to the text if it can't react.
function withReaction(reply, sleep, isFull) {
  if (isFull || sleep.status === "complete") return reply;
  return { ...reply, reaction: sleep.type === "nap" ? "😴" : "🌙" };
}

// "🌙 11:00 PM" or "☀️ 11:00 PM → 7:30 AM, **8h 30m**"
function shortReply(sleep) {
  const isNap = sleep.type === "nap";
  const bedTime = formatTime(sleep.bed_ms, sleep.bed_zone);
  if (sleep.status !== "complete") return `${isNap ? "😴" : "🌙"} ${bedTime}`;
  const wakeTime = formatTime(sleep.wake_ms, sleep.wake_zone);
  return `${isNap ? "😴" : "☀️"} ${bedTime} → ${wakeTime}, **${formatDuration(minutesAsleep(sleep))}**`;
}

// "🌙 In bed: **Tue Dec 22, 11:00 PM PT** · 7/10 · "long day""
function fullReply(sleep) {
  const isNap = sleep.type === "nap";
  const evening = sleep.evening_rating;
  const morning = sleep.morning_rating;
  if (sleep.status !== "complete") {
    return join([
      `${isNap ? "😴 Nap started" : "🌙 In bed"}: **${formatBedtime(sleep)}**`,
      evening != null && `${evening}/10`,
      sleep.evening_note && `"${sleep.evening_note}"`,
    ]);
  }
  return join([
    `${isNap ? "😴 Nap" : "☀️ Slept"}: ${formatSleep(sleep)}`,
    evening != null && `${isNap ? "before" : "evening"} ${evening}/10`,
    morning != null && `${isNap ? "after" : "morning"} ${morning}/10`,
    sleep.morning_note && `"${sleep.morning_note}"`,
  ]);
}

// One line of !history. `number` is its place in the list, not its database id.
function formatEntry(sleep, number, nowMs) {
  const year = inZone(sleep.bed_ms, sleep.bed_zone).year;
  const thisYear = inZone(nowMs, sleep.bed_zone).year;
  const parts = [
    sleep.status === "complete" ? formatSleep(sleep) : `${formatBedtime(sleep)} → no \`gm\` yet`,
    year !== thisYear && String(year),
    sleep.evening_rating != null && `evening ${sleep.evening_rating}/10`,
    sleep.morning_rating != null && `morning ${sleep.morning_rating}/10`,
    sleep.evening_note && `"${shorten(sleep.evening_note)}"`,
    sleep.morning_note && `"${shorten(sleep.morning_note)}"`,
  ];
  return `\`#${number}\` ${sleep.type === "nap" ? "😴 Nap: " : ""}${join(parts)}`;
}

const join = (parts) => parts.filter(Boolean).join(" · ");

const shorten = (note) => (note.length > MAX_NOTE_IN_LIST ? `${note.slice(0, MAX_NOTE_IN_LIST - 1)}…` : note);

const predictedTip = (source) =>
  source === SOURCE.PREDICTED
    ? "\n🔮 Logged ahead of time. If plans change, send `!reset last` and log it again."
    : "";

module.exports = {
  problem,
  formatClock,
  formatDayTime,
  formatBedtime,
  formatWakeTime,
  formatDuration,
  formatSleep,
  formatSaved,
  withReaction,
  formatEntry,
  gmExample,
};
