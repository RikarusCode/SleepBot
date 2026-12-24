// src/checkin.js
// The rules for gn, gm, slept, ratings and time zones. Nothing here touches
// Discord: each function takes a request and returns what to say back.
//
// A request is { userId, username, nowMs, label, ...parsed message }.
// A reply is { text } or, when am/pm is missing, { text, choices }.
const {
  DEFAULT_ZONE,
  HOUR,
  resolveZone,
  zoneLabel,
  withSuffix,
  lastOccurrence,
  isAboutToHappen,
  formatClock,
  formatTime,
  formatDayTime,
  formatDuration,
} = require("./time");

const MAX_SLEEP_MS = 24 * HOUR;
const RATE = "`!1`–`!10`";

const userZone = (db, userId) => db.getZone(userId) || DEFAULT_ZONE;
const problem = (text) => ({ text: `⚠️ ${text} Nothing was logged.` });

function askAmPm(req) {
  const am = withSuffix(req.clock, "am");
  const pm = withSuffix(req.clock, "pm");
  const looksLikeRating = req.clock.minute === 0 && req.clock.hour <= 10 && req.rating == null;
  return {
    text: `Is that **${formatClock(am)}** or **${formatClock(pm)}**?${looksLikeRating ? ` (For a rating, use \`!${req.clock.hour}\`.)` : ""}`,
    choices: [
      { label: formatClock(am), request: { ...req, clock: am } },
      { label: formatClock(pm), request: { ...req, clock: pm } },
    ],
  };
}

// Works out the moment a request is about, or returns { reply } if it can't.
function resolveMoment(req, zone) {
  if (!req.clock) return { ms: req.nowMs, typed: 0 };
  if (req.clock.ambiguous) return { reply: askAmPm(req) };
  if (isAboutToHappen(req.clock, zone, req.nowMs)) {
    const when = `${formatClock(req.clock)} ${zoneLabel(zone)}`;
    const word = req.kind === "GM" ? "gm" : "gn";
    return { reply: problem(`${when} hasn't happened yet. Just send \`${word}\` when it does.`) };
  }
  return { ms: lastOccurrence(req.clock, zone, req.nowMs), typed: 1 };
}

function describeSleep(row) {
  // Name the zone twice only when it changed overnight.
  const bed = formatTime(row.bed_ms, row.bed_zone);
  const wake = formatTime(row.wake_ms, row.wake_zone);
  const from = row.bed_zone === row.wake_zone ? bed.slice(0, bed.lastIndexOf(" ")) : bed;
  return `${from} → ${wake}, **${formatDuration(Math.round((row.wake_ms - row.bed_ms) / 60000))}**`;
}

function extras(rating, note) {
  return `${rating != null ? ` · ${rating}/10` : ""}${note ? ` · "${note}"` : ""}`;
}

function overlapProblem(row) {
  return problem(`That overlaps a sleep you already logged (${describeSleep(row)}). To remove your latest entry, send \`!reset last\`.`);
}

// A new entry always replaces an unfinished one, and always says so.
function supersede(open) {
  if (!open) return { items: [], text: "" };
  return {
    items: [{ id: open.id, status: "incomplete" }],
    text: `\nYour \`gn\` from ${formatDayTime(open.bed_ms, open.bed_zone)} never got a \`gm\`, so it's marked incomplete and won't count.`,
  };
}

function handleGN(db, req) {
  const zone = req.zone || userZone(db, req.userId);
  const { ms, typed, reply } = resolveMoment(req, zone);
  if (reply) return reply;

  const overlap = db.findOverlap(req.userId, ms, req.nowMs + 1);
  if (overlap) return overlapProblem(overlap);

  const old = supersede(db.openSleep(req.userId));
  db.change(req.userId, req.label, [
    ...old.items,
    {
      type: req.nap ? "nap" : "sleep",
      status: "open",
      bed_ms: ms,
      bed_zone: zone,
      bed_zone_flagged: req.zone ? 1 : 0,
      bed_typed: typed,
      evening_rating: req.rating,
      evening_note: req.note,
    },
  ]);

  const what = req.nap ? "😴 Nap started" : "🌙 In bed";
  const ask = req.nap || req.rating != null ? "" : `\nHow energetic were you today? ${RATE}`;
  return { text: `${what}: **${formatDayTime(ms, zone)}**${extras(req.rating, req.note)}${old.text}${ask}` };
}

function handleGM(db, req) {
  const open = db.openSleep(req.userId);
  if (!open) {
    return problem("You don't have a `gn` to finish. To log a whole night at once, send `slept 11pm - 7am`.");
  }

  // A zone flagged on the gn carries over to its gm, unless the gm has its own.
  const zone = req.zone || (open.bed_zone_flagged ? open.bed_zone : userZone(db, req.userId));
  const { ms, typed, reply } = resolveMoment(req, zone);
  if (reply) return reply;

  const bed = formatDayTime(open.bed_ms, open.bed_zone);
  if (ms <= open.bed_ms) {
    return problem(`${formatDayTime(ms, zone)} is before your \`gn\` (${bed}).`);
  }
  if (ms - open.bed_ms > MAX_SLEEP_MS) {
    return problem(`Your last \`gn\` was ${bed}, over 24 hours before that. To log last night, send \`slept 11pm - 7am\`.`);
  }
  const overlap = db.findOverlap(req.userId, open.bed_ms, ms);
  if (overlap) return overlapProblem(overlap);

  const done = {
    id: open.id,
    status: "complete",
    wake_ms: ms,
    wake_zone: zone,
    wake_typed: typed,
    morning_rating: req.rating,
    morning_note: req.note,
  };
  db.change(req.userId, req.label, [done]);

  const isNap = open.type === "nap";
  const ask = isNap || req.rating != null ? "" : `\nHow energetic do you feel now? ${RATE}`;
  return { text: `${isNap ? "😴 Nap" : "☀️ Slept"}: ${describeSleep({ ...open, ...done })}${extras(req.rating, req.note)}${ask}` };
}

function handleSlept(db, req) {
  const zone = req.zone || userZone(db, req.userId);
  const { ms: wakeMs, reply } = resolveMoment({ ...req, kind: "GM", clock: req.wakeClock }, zone);
  if (reply) return reply;
  const bedMs = lastOccurrence(req.bedClock, zone, wakeMs - 1);

  const overlap = db.findOverlap(req.userId, bedMs, wakeMs);
  if (overlap) return overlapProblem(overlap);

  const old = supersede(db.openSleep(req.userId));
  const row = {
    type: req.nap ? "nap" : "sleep",
    status: "complete",
    bed_ms: bedMs,
    bed_zone: zone,
    bed_zone_flagged: req.zone ? 1 : 0,
    bed_typed: 1,
    wake_ms: wakeMs,
    wake_zone: zone,
    wake_typed: 1,
    morning_rating: req.rating,
    morning_note: req.note,
  };
  db.change(req.userId, req.label, [...old.items, row]);

  const day = formatDayTime(bedMs, zone).split(",")[0];
  return { text: `${req.nap ? "😴 Nap" : "☀️ Slept"} (${day}): ${describeSleep(row)}${extras(req.rating, req.note)}${old.text}` };
}

// A rating on its own always belongs to your latest gn or gm.
function handleRating(db, req) {
  const latest = db.latestSleep(req.userId);
  if (!latest) return problem("There's no `gn` or `gm` to rate yet.");
  const evening = latest.status === "open";
  db.change(req.userId, req.label, [
    { id: latest.id, [evening ? "evening_rating" : "morning_rating"]: req.rating },
  ]);
  const about = evening
    ? `your \`gn\` at ${formatDayTime(latest.bed_ms, latest.bed_zone)}`
    : `your \`gm\` at ${formatDayTime(latest.wake_ms, latest.wake_zone)}`;
  return { text: `✅ **${req.rating}/10** for ${about}.` };
}

function handleZone(db, userId, text) {
  if (!text) {
    return { text: `🌍 Your time zone is **${zoneLabel(userZone(db, userId))}**. Change it with \`!tz CT\`.` };
  }
  const zone = resolveZone(text);
  if (!zone) {
    return { text: "⚠️ I don't know that time zone. Use PT, MT, CT, ET, AKT, HT, UTC, or a full name like `Europe/London`. Nothing was changed." };
  }
  db.setZone(userId, zone);
  return { text: `🌍 Your time zone is now **${zoneLabel(zone)}**. Entries you already logged keep theirs.` };
}

function handleRequest(db, req) {
  db.seeUser(req.userId, req.username);
  switch (req.kind) {
    case "GN":
      return handleGN(db, req);
    case "GM":
      return handleGM(db, req);
    case "SLEPT":
      return handleSlept(db, req);
    case "RATING":
      return handleRating(db, req);
    case "ERROR":
      return { text: `⚠️ ${req.message}` };
    default:
      throw new Error(`Unknown request: ${req.kind}`);
  }
}

module.exports = { handleRequest, handleZone, describeSleep };
