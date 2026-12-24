// src/export.js
// One row per completed sleep or nap. The README explains every column.
const { DateTime } = require("luxon");

const TIME = "yyyy-MM-dd HH:mm:ss";
const round2 = (n) => Math.round(n * 100) / 100;
const hourOfDay = (t) => t.hour + t.minute / 60 + t.second / 3600;
const yesNo = (flag) => (flag ? "true" : "false");

function toCsvRow(s) {
  const bed = DateTime.fromMillis(s.bed_ms, { zone: s.bed_zone });
  const wake = DateTime.fromMillis(s.wake_ms, { zone: s.wake_zone });
  const bedHour = hourOfDay(bed);
  return {
    sleep_id: s.id,
    user_id: s.user_id,
    username: s.username,
    type: s.type,
    wake_date: wake.toFormat("yyyy-MM-dd"),
    wake_weekday: wake.setLocale("en-US").toFormat("cccc"),
    bed_time_local: bed.toFormat(TIME),
    bed_timezone: s.bed_zone,
    wake_time_local: wake.toFormat(TIME),
    wake_timezone: s.wake_zone,
    bed_time_utc: bed.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'"),
    wake_time_utc: wake.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'"),
    duration_minutes: Math.round((s.wake_ms - s.bed_ms) / 60000),
    // 11 PM is -1 and 1 AM is 1, so bedtimes average correctly across midnight.
    bed_hour_from_midnight: round2(bedHour >= 12 ? bedHour - 24 : bedHour),
    wake_hour: round2(hourOfDay(wake)),
    evening_energy: s.evening_rating,
    morning_energy: s.morning_rating,
    evening_note: s.evening_note,
    morning_note: s.morning_note,
    bed_time_was_typed: yesNo(s.bed_typed),
    wake_time_was_typed: yesNo(s.wake_typed),
  };
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Returns the CSV text for rows from db.completedSleeps().
function buildCsv(sleeps) {
  const rows = sleeps.map(toCsvRow);
  if (rows.length === 0) return "";
  const header = Object.keys(rows[0]);
  return [header, ...rows.map((r) => header.map((h) => r[h]))]
    .map((cells) => cells.map(csvCell).join(","))
    .join("\n") + "\n";
}

module.exports = { buildCsv };
