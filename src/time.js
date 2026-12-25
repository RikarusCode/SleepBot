// src/time.js
// Time zones and typed times. There is no guessing in here: a typed time is
// either clear, or it is reported as ambiguous so the bot can ask.
const { DateTime } = require("luxon");

const DEFAULT_ZONE = "America/Los_Angeles";
const HOUR = 60 * 60 * 1000;

// Short names people type. "PST" and "PDT" both mean "Pacific time", so nobody
// has to change anything when daylight saving starts or ends.
const ZONES = [
  { label: "PT", name: "Pacific", zone: "America/Los_Angeles", aliases: ["pst", "pdt"] },
  { label: "MT", name: "Mountain", zone: "America/Denver", aliases: ["mst", "mdt"] },
  { label: "CT", name: "Central", zone: "America/Chicago", aliases: ["cst", "cdt"] },
  { label: "ET", name: "Eastern", zone: "America/New_York", aliases: ["est", "edt"] },
  { label: "AKT", name: "Alaska", zone: "America/Anchorage", aliases: ["akst", "akdt"] },
  { label: "HT", name: "Hawaii", zone: "Pacific/Honolulu", aliases: ["hst"] },
  { label: "UTC", name: "UTC", zone: "UTC", aliases: ["gmt"] },
];

const ZONE_BY_WORD = new Map();
// Big cities from the official list: "tokyo", "new york", "chicago".
for (const zone of Intl.supportedValuesOf("timeZone")) {
  ZONE_BY_WORD.set(zone.split("/").pop().replace(/_/g, " ").toLowerCase(), zone);
}
for (const z of ZONES) {
  for (const word of [z.label, z.name, ...z.aliases]) ZONE_BY_WORD.set(word.toLowerCase(), z.zone);
}

const simplify = (text) =>
  text
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[_-]/g, " ")
    .replace(/\b(?:time ?zone|time|zone|standard|daylight|us|usa)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Accepts "CT", "c.s.t.", "central", "Central Standard Time", "US Central",
// "Chicago", "America/Chicago". Returns an IANA zone, or null if unknown.
function resolveZone(text) {
  const raw = String(text || "").trim();
  if (raw.includes("/")) {
    try {
      // Also fixes capitalisation, so the CSV never has two spellings of a zone.
      return new Intl.DateTimeFormat("en-US", { timeZone: raw.replace(/\s+/g, "_") }).resolvedOptions().timeZone;
    } catch {
      return null;
    }
  }
  return ZONE_BY_WORD.get(simplify(raw)) || null;
}

// True for "CT" or "central", false for a city like "Chicago".
function isZoneWord(text) {
  const word = simplify(text);
  return ZONES.some((z) => [z.label, z.name, ...z.aliases].some((w) => w.toLowerCase() === word));
}

function zoneLabel(zone) {
  const known = ZONES.find((z) => z.zone === zone);
  return known ? known.label : zone;
}

// Up to 25 { name, value } suggestions for the slash-command zone picker.
function suggestZones(query) {
  const q = String(query || "").trim().toLowerCase().replace(/\s+/g, "_");
  const common = ZONES.map((z) => ({
    name: z.name === z.label ? z.label : `${z.name} (${z.label})`,
    value: z.zone,
    search: [z.name, z.label, z.zone, ...z.aliases].join(" ").toLowerCase(),
  }));
  const known = new Set(ZONES.map((z) => z.zone));
  const rest = Intl.supportedValuesOf("timeZone")
    .filter((zone) => !known.has(zone))
    .map((zone) => ({ name: zone, value: zone, search: zone.toLowerCase() }));
  return [...common, ...rest]
    .filter((c) => c.search.includes(q))
    .slice(0, 25)
    .map(({ name, value }) => ({ name, value }));
}

// "11pm", "9:30 am", "21:15" -> { hour, minute }
// "8:54"                     -> { ambiguous: true, hour, minute }  (needs am/pm)
// anything else              -> null
function parseClock(text) {
  const m = String(text || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const suffix = m[3] ? m[3][0].toLowerCase() : null;
  if (minute > 59) return null;

  if (suffix) {
    if (hour < 1 || hour > 12) return null;
    return { hour: (hour % 12) + (suffix === "p" ? 12 : 0), minute };
  }
  if (hour > 23) return null;
  if (hour === 0 || hour > 12) return { hour, minute };
  return { ambiguous: true, hour, minute };
}

function withSuffix(clock, suffix) {
  return { hour: (clock.hour % 12) + (suffix === "pm" ? 12 : 0), minute: clock.minute };
}

function atClock(day, clock) {
  return day.set({ hour: clock.hour, minute: clock.minute, second: 0, millisecond: 0 });
}

// The most recent moment (at or before `beforeMs`) that a clock in `zone` showed this time.
function lastOccurrence(clock, zone, beforeMs) {
  const before = DateTime.fromMillis(beforeMs, { zone });
  const today = atClock(before, clock);
  return (today <= before ? today : atClock(before.minus({ days: 1 }), clock)).toMillis();
}

// True if this time is coming up within the next hour, so it has probably been
// typed ahead of time rather than being about yesterday.
function isAboutToHappen(clock, zone, nowMs) {
  const soon = nowMs + HOUR;
  return lastOccurrence(clock, zone, soon) > nowMs;
}

function formatClock(clock) {
  return DateTime.fromObject({ year: 2000, hour: clock.hour, minute: clock.minute }).toFormat("h:mm a");
}

// "11:00 PM PT"
function formatTime(ms, zone) {
  return `${DateTime.fromMillis(ms, { zone }).toFormat("h:mm a")} ${zoneLabel(zone)}`;
}

// "Tue Dec 23, 11:00 PM PT"
function formatDayTime(ms, zone) {
  return `${DateTime.fromMillis(ms, { zone }).toFormat("ccc LLL d, h:mm a")} ${zoneLabel(zone)}`;
}

// "8h 30m"
function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

module.exports = {
  DEFAULT_ZONE,
  HOUR,
  resolveZone,
  isZoneWord,
  zoneLabel,
  suggestZones,
  parseClock,
  withSuffix,
  lastOccurrence,
  isAboutToHappen,
  formatClock,
  formatTime,
  formatDayTime,
  formatDuration,
};
