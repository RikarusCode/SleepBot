// Time zone names. Zones are stored as IANA names ("America/Chicago").

const DEFAULT_ZONE = "America/Los_Angeles";
const MAX_SUGGESTIONS = 25; // Discord's limit

// "PST" and "PDT" both mean Pacific time, so nobody has to change anything
// when daylight saving starts or ends.
const COMMON_ZONES = [
  { label: "PT", name: "Pacific", zone: "America/Los_Angeles", aliases: ["PST", "PDT"] },
  { label: "MT", name: "Mountain", zone: "America/Denver", aliases: ["MST", "MDT"] },
  { label: "CT", name: "Central", zone: "America/Chicago", aliases: ["CST", "CDT"] },
  { label: "ET", name: "Eastern", zone: "America/New_York", aliases: ["EST", "EDT"] },
  { label: "AKT", name: "Alaska", zone: "America/Anchorage", aliases: ["AKST", "AKDT"] },
  { label: "HT", name: "Hawaii", zone: "Pacific/Honolulu", aliases: ["HST"] },
  { label: "UTC", name: "UTC", zone: "UTC", aliases: ["GMT"] },
];

const ALL_ZONES = Intl.supportedValuesOf("timeZone");
const LABELS = new Map(COMMON_ZONES.map(({ zone, label }) => [zone, label]));

// "cst" and "central" -> America/Chicago
const COMMON_BY_NAME = new Map(
  COMMON_ZONES.flatMap(({ zone, label, name, aliases }) =>
    [label, name, ...aliases].map((word) => [word.toLowerCase(), zone]),
  ),
);

// "chicago" and "new york", from the last part of each IANA name
const CITY_BY_NAME = new Map(
  ALL_ZONES.map((zone) => [zone.split("/").pop().replaceAll("_", " ").toLowerCase(), zone]),
);

const SUGGESTIONS = [
  ...COMMON_ZONES.map(({ zone, label, name, aliases }) => ({
    name: name === label ? label : `${name} (${label})`,
    value: zone,
    search: [name, label, zone, ...aliases].join(" ").toLowerCase(),
  })),
  ...ALL_ZONES.filter((zone) => !LABELS.has(zone)).map((zone) => ({
    name: zone,
    value: zone,
    search: zone.toLowerCase(),
  })),
];

// "Central Standard Time" and "US Central" -> "central"
function simplify(text) {
  return text
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[_-]/g, " ")
    .replace(/\b(?:time ?zone|time|zone|standard|daylight|us|usa)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Accepts "CT", "c.s.t.", "Central Time", "Chicago" or "America/Chicago".
// Returns an IANA zone, or null if unknown.
function resolveZone(text) {
  const trimmed = text.trim();
  if (!trimmed.includes("/")) {
    const name = simplify(trimmed);
    return COMMON_BY_NAME.get(name) ?? CITY_BY_NAME.get(name) ?? null;
  }
  try {
    // Fixes capitalisation too, so the CSV never has two spellings of a zone.
    const timeZone = trimmed.replace(/\s+/g, "_");
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const getUserZone = (db, userId) => db.getZone(userId) ?? DEFAULT_ZONE;

// True for "CT" or "central", false for a city like "Chicago".
const isCommonZoneName = (text) => COMMON_BY_NAME.has(simplify(text));

const zoneLabel = (zone) => LABELS.get(zone) ?? zone;

// { name, value } choices for the slash command time zone picker.
function suggestZones(query) {
  const search = query.trim().toLowerCase().replace(/\s+/g, "_");
  return SUGGESTIONS.filter((s) => s.search.includes(search))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ name, value }) => ({ name, value }));
}

module.exports = { DEFAULT_ZONE, getUserZone, resolveZone, isCommonZoneName, zoneLabel, suggestZones };
