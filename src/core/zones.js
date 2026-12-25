// Time zone names. Zones are stored as IANA names ("America/Chicago") or as a
// fixed distance from UTC ("UTC+5:30").
const { DateTime } = require("luxon");
const { ABBREVIATIONS, REGIONS, CITIES, REGION_CODES, NAMES_OF_PEOPLE } = require("./places");

const DEFAULT_ZONE = "America/Los_Angeles";
const MAX_OPTIONS_SHOWN = 6;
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

const LABELS = new Map(COMMON_ZONES.map(({ zone, label }) => [zone, label]));
const zoneLabel = (zone) => LABELS.get(zone) ?? zone;

// ---------- looking up names ----------

// "Central Standard Time" and "US Central" -> "central", "São Paulo" -> "sao paulo"
function simplify(text) {
  const plain = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f.'’]/g, "")
    .replace(/[_\-/,&]/g, " ")
    .trim();
  const name = plain
    .replace(/\b(?:time ?zone|time|zone|standard|daylight|us|usa|of|the|and)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return name || plain; // "US" on its own
}

const namesIn = (list) => list.split(", ").filter(Boolean);

// Turns { zone: "name, name" } into name -> [zones].
function indexByName(...tables) {
  const index = new Map();
  for (const table of tables) {
    for (const [zone, names] of Object.entries(table)) {
      for (const name of namesIn(names).map(simplify)) index.set(name, [...(index.get(name) ?? []), zone]);
    }
  }
  return index;
}

// Node still uses some old names, like "Asia/Calcutta". Ours are the current ones.
const officialName = (timeZone) => new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
const OUR_ZONES = new Set([ABBREVIATIONS, REGIONS, CITIES].flatMap(Object.keys));
const CURRENT_NAMES = new Map([...OUR_ZONES].map((zone) => [officialName(zone), zone]));
const currentName = (zone) => CURRENT_NAMES.get(zone) ?? zone;
const ALL_ZONES = [...new Set([...Intl.supportedValuesOf("timeZone").map(currentName), ...OUR_ZONES])];

// "cst" and "central" -> America/Chicago
const COMMON_BY_NAME = new Map(
  COMMON_ZONES.flatMap(({ zone, label, name, aliases }) =>
    [label, name, ...aliases].map((word) => [word.toLowerCase(), zone]),
  ),
);
const ABBREVIATIONS_BY_NAME = indexByName(ABBREVIATIONS);
const REGIONS_BY_NAME = indexByName(REGIONS);
const PLACES_BY_NAME = indexByName(ABBREVIATIONS, REGIONS, CITIES);
// "chicago" and "new york", from the last part of each IANA name
const CITY_BY_IANA_NAME = new Map(ALL_ZONES.map((zone) => [simplify(zone.split("/").pop()), zone]));
const PEOPLE = new Set(namesIn(NAMES_OF_PEOPLE).map(simplify));

// The time in January and July, which tells apart zones that change differently.
const OFFSETS = [1, 7].map((month) => DateTime.utc(2026, month, 15).toMillis());
const clockOf = (zone) => OFFSETS.map((ms) => DateTime.fromMillis(ms, { zone }).offset).join();

// Every zone a name could mean. Zones that always show the same time count once.
function findZones(name) {
  if (COMMON_BY_NAME.has(name)) return [COMMON_BY_NAME.get(name)];
  if (PLACES_BY_NAME.has(name)) return differentClocks(PLACES_BY_NAME.get(name));
  if (CITY_BY_IANA_NAME.has(name)) return [CITY_BY_IANA_NAME.get(name)];
  return findInRegion(name.split(" "));
}

function differentClocks(zones) {
  const byClock = new Map();
  for (const zone of zones) if (!byClock.has(clockOf(zone))) byClock.set(clockOf(zone), zone);
  return [...byClock.values()];
}

// "austin texas", "austin tx" or "birmingham uk": the city, if that region has its time.
function findInRegion(words) {
  for (let i = 1; i < words.length; i++) {
    const tail = words.slice(i).join(" ");
    const region = REGION_CODES[tail.toUpperCase()]?.toLowerCase() ?? tail;
    const regionClocks = (REGIONS_BY_NAME.get(region) ?? []).map(clockOf);
    if (regionClocks.length === 0) continue;
    const zones = findZones(words.slice(0, i).join(" ")).filter((zone) => regionClocks.includes(clockOf(zone)));
    if (zones.length > 0) return zones;
  }
  return [];
}

// ---------- distance from UTC ----------

const OFFSET = String.raw`([+\-−–])\s*(\d{1,2})(?::?(\d{2}))?`;
const UTC_OFFSET = new RegExp(String.raw`(?<!\w)(?:utc|gmt)\s*${OFFSET}(?![\w:])`, "i"); // inside a message
const ONLY_OFFSET = new RegExp(String.raw`^(?:utc|gmt)?\s*${OFFSET}$`, "i"); // "+5:30" is enough on its own

// "UTC+5:30", "gmt-8" -> "UTC+5:30", "UTC-8". Returns null if no place uses it.
function resolveOffset(text) {
  const match = text.trim().match(ONLY_OFFSET);
  if (!match) return null;
  const isAhead = match[1] === "+";
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? 0);
  const total = hours + minutes / 60;
  if (minutes % 15 !== 0 || minutes >= 60 || total > (isAhead ? 14 : 12)) return null;
  if (total === 0) return "UTC";
  return `UTC${isAhead ? "+" : "-"}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

const isFixedOffset = (zone) => /^UTC[+-]/.test(zone);

// ---------- used by the rest of the bot ----------

// Accepts "CT", "c.s.t.", "Central Time", "Chicago", "Austin TX", "Japan",
// "America/Chicago" or "UTC-6". Returns a zone, or null if it's unknown or
// could mean more than one.
function resolveZone(text) {
  const trimmed = text.trim();
  if (ONLY_OFFSET.test(trimmed)) return resolveOffset(trimmed);
  const official = trimmed.includes("/") ? resolveOfficialName(trimmed) : null;
  if (official) return official;
  const zones = findZones(simplify(trimmed));
  return zones.length === 1 ? zones[0] : null;
}

// "america/new york" -> "America/New_York", so the CSV never has two spellings.
function resolveOfficialName(text) {
  try {
    return currentName(officialName(text.replace(/\s+/g, "_")));
  } catch {
    return null;
  }
}

// Says what's wrong with a name that resolveZone couldn't settle, if we know.
function explainZone(text) {
  if (ONLY_OFFSET.test(text.trim())) return "UTC offsets go from `UTC-12` to `UTC+14`, like `UTC+5:30`.";
  const zones = findZones(simplify(text));
  if (zones.length < 2) return null;
  const options = zones.slice(0, MAX_OPTIONS_SHOWN).map((zone) => `\`${LABELS.get(zone) ?? cityName(zone)}\``);
  return `\`${text.trim()}\` could be more than one time zone, like ${options.join(", ")}. Use one of those or a city.`;
}

const cityName = (zone) => zone.split("/").pop().replaceAll("_", " ");

const getUserZone = (db, userId) => db.getZone(userId) ?? DEFAULT_ZONE;

// True for "CT", "central" or "JST", false for a place like "Chicago".
function isZoneAbbreviation(text) {
  const name = simplify(text);
  return COMMON_BY_NAME.has(name) || ABBREVIATIONS_BY_NAME.has(name);
}

// True for "Austin", false for "Austin time" or "Austin TX".
const couldBePerson = (text) => PEOPLE.has(text.trim().toLowerCase());

// ---------- the slash command time zone picker ----------

const forSearch = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[_/]/g, " ");

const SUGGESTIONS = [
  ...COMMON_ZONES.map(({ zone, label, name, aliases }) => ({
    name: name === label ? label : `${name} (${label})`,
    value: zone,
    search: forSearch([name, label, zone, ...aliases].join(" ")),
  })),
  ...[REGIONS, CITIES, ABBREVIATIONS].flatMap((table) =>
    Object.entries(table).flatMap(([zone, names]) =>
      namesIn(names).map((name) => ({ name: `${name} (${zoneLabel(zone)})`, value: zone, search: forSearch(name) })),
    ),
  ),
  ...ALL_ZONES.map((zone) => ({ name: zone, value: zone, search: forSearch(zone) })),
];

// { name, value } choices, best matches first. Each zone is offered once.
function suggestZones(query) {
  const offset = resolveOffset(query);
  if (offset) return [{ name: offset, value: offset }];

  const search = forSearch(query.trim());
  const matches = SUGGESTIONS.filter((s) => s.search.includes(search));
  const best = [...matches.filter((s) => s.search.startsWith(search)), ...matches];
  const byZone = new Map();
  for (const { name, value } of best) if (!byZone.has(value)) byZone.set(value, { name, value });
  return [...byZone.values()].slice(0, MAX_SUGGESTIONS);
}

module.exports = {
  DEFAULT_ZONE,
  UTC_OFFSET,
  getUserZone,
  resolveZone,
  explainZone,
  isZoneAbbreviation,
  couldBePerson,
  isFixedOffset,
  zoneLabel,
  suggestZones,
};
