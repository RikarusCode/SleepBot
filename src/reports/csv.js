// The CSV export: one row per completed sleep or nap. The README explains every column.
const { DateTime } = require("luxon");
const { SOURCE, minutesAsleep } = require("../core/time");

const LOCAL_FORMAT = "yyyy-MM-dd HH:mm:ss";
const UTC_FORMAT = "yyyy-MM-dd'T'HH:mm:ss'Z'";
const round2 = (n) => Math.round(n * 100) / 100;
const hourOfDay = (t) => t.hour + t.minute / 60 + t.second / 3600;
const SOURCE_NAMES = { [SOURCE.LIVE]: "live", [SOURCE.TYPED]: "typed", [SOURCE.PREDICTED]: "predicted" };

function toRow(sleep) {
  const bed = DateTime.fromMillis(sleep.bed_ms, { zone: sleep.bed_zone });
  const wake = DateTime.fromMillis(sleep.wake_ms, { zone: sleep.wake_zone });
  const bedHour = hourOfDay(bed);
  return {
    sleep_id: sleep.id,
    user_id: sleep.user_id,
    username: sleep.username,
    type: sleep.type,
    wake_date: wake.toFormat("yyyy-MM-dd"),
    wake_weekday: wake.toFormat("cccc"),
    bed_time_local: bed.toFormat(LOCAL_FORMAT),
    bed_timezone: sleep.bed_zone,
    wake_time_local: wake.toFormat(LOCAL_FORMAT),
    wake_timezone: sleep.wake_zone,
    bed_time_utc: bed.toUTC().toFormat(UTC_FORMAT),
    wake_time_utc: wake.toUTC().toFormat(UTC_FORMAT),
    duration_minutes: minutesAsleep(sleep),
    // 11 PM is -1 and 1 AM is 1, so bedtimes average correctly across midnight.
    bed_hour_from_midnight: round2(bedHour >= 12 ? bedHour - 24 : bedHour),
    wake_hour: round2(hourOfDay(wake)),
    evening_energy: sleep.evening_rating,
    morning_energy: sleep.morning_rating,
    evening_note: sleep.evening_note,
    morning_note: sleep.morning_note,
    bed_time_source: SOURCE_NAMES[sleep.bed_typed],
    wake_time_source: SOURCE_NAMES[sleep.wake_typed],
  };
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Takes rows from db.getCompletedSleeps().
function buildCsv(sleeps) {
  if (sleeps.length === 0) return "";
  const rows = sleeps.map(toRow);
  const lines = [Object.keys(rows[0]), ...rows.map(Object.values)];
  return lines.map((cells) => `${cells.map(csvCell).join(",")}\n`).join("");
}

module.exports = { buildCsv };
