// src/checkin.js
// The rules for gn, gm, ratings, history and time zones. Nothing here touches
// Discord: each function takes a request and returns what to say back.
//
// A request is { userId, username, nowMs, label, ...parsed message }.
// A reply is { text } or, when the bot has to ask, { text, choices }. Each
// choice has a label and either the request to run or the text to show.
const { DateTime } = require("luxon");
const { resolveDate } = require("./dates");
const {
  DEFAULT_ZONE,
  HOUR,
  resolveZone,
  zoneLabel,
  withSuffix,
  lastOccurrence,
  isAboutToHappen,
  formatClock,
  formatDayTime,
  formatDuration,
} = require("./time");

const MAX_SLEEP_MS = 24 * HOUR;
const RATE = "`!1`–`!10`";

const userZone = (db, userId) => db.getZone(userId) || DEFAULT_ZONE;
const problem = (text) => ({ text: `⚠️ ${text} Nothing was logged.` });
const bedText = (row) => formatDayTime(row.bed_ms, row.bed_zone);

// "gm 7am dec 21": how to finish a gn, using the day you'd have woken up.
function finishExample(row) {
  const day = DateTime.fromMillis(row.bed_ms + 8 * HOUR, { zone: row.bed_zone });
  return `\`gm 7am ${day.toFormat("LLL d").toLowerCase()}\``;
}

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

// The moment a request is about: { ms, typed }, or { reply } if there isn't one.
// Callers have already dealt with a missing am/pm.
function resolveMoment(req, zone) {
  if (!req.clock) return { ms: req.nowMs, typed: 0 };
  if (req.date) {
    const { ms, problem: why } = resolveDate(req.date, req.clock, zone, req.nowMs);
    return why ? { reply: problem(why) } : { ms, typed: 1 };
  }
  if (isAboutToHappen(req.clock, zone, req.nowMs)) {
    const when = `${formatClock(req.clock)} ${zoneLabel(zone)}`;
    return { reply: problem(`${when} hasn't happened yet. Just send \`${req.kind.toLowerCase()}\` when it does.`) };
  }
  return { ms: lastOccurrence(req.clock, zone, req.nowMs), typed: 1 };
}

// "Tue Dec 22, 11:00 PM → Wed Dec 23, 7:30 AM PT, **8h 30m**"
function describeSleep(row) {
  let bed = bedText(row);
  let wake = formatDayTime(row.wake_ms, row.wake_zone);
  // Name the zone twice only when it changed overnight, and the day only once for naps.
  if (row.bed_zone === row.wake_zone) bed = bed.slice(0, -zoneLabel(row.bed_zone).length - 1);
  const [bedDay] = bed.split(", ");
  const [wakeDay, wakeTime] = wake.split(", ");
  if (bedDay === wakeDay) wake = wakeTime;
  return `${bed} → ${wake}, **${formatDuration(Math.round((row.wake_ms - row.bed_ms) / 60000))}**`;
}

function extras(rating, note) {
  return `${rating != null ? ` · ${rating}/10` : ""}${note ? ` · "${note}"` : ""}`;
}

function overlapProblem(row) {
  return problem(`That overlaps \`#${row.id}\`: ${describeSleep(row)}. To remove it, send \`!delete ${row.id}\`.`);
}

function askReplace(req, open, ms, zone) {
  return {
    text:
      `You still have an unfinished \`gn\` from **${bedText(open)}**. Replace it with **${formatDayTime(ms, zone)}**?\n` +
      `If you just forgot the \`gm\`, press Cancel, send something like ${finishExample(open)}, then send your \`gn\` again.`,
    choices: [
      { label: "Replace it", danger: true, request: { ...req, replaceId: open.id } },
      { label: "Cancel", text: `Kept your \`gn\` from **${bedText(open)}**. The new one wasn't logged.` },
    ],
  };
}

function handleGN(db, req) {
  if (req.clock?.ambiguous) return askAmPm(req);
  const zone = req.zone || userZone(db, req.userId);
  const { ms, typed, reply } = resolveMoment(req, zone);
  if (reply) return reply;

  const open = db.openSleep(req.userId);
  const laterSleep = db.findOverlap(req.userId, ms, req.nowMs + 1);

  // With a date you can fill in an old night while a newer one is logged or
  // still open. It waits for its own dated gm and leaves the others alone.
  const isOldNight =
    Boolean(req.date) && (laterSleep != null || req.nowMs - ms > MAX_SLEEP_MS || (open != null && open.bed_ms >= ms));
  const overlap = isOldNight ? db.findOverlap(req.userId, ms, ms + 1) : laterSleep;
  if (overlap) return overlapProblem(overlap);

  const replacing = !isOldNight && open;
  if (replacing && req.replaceId !== open.id) return askReplace(req, open, ms, zone);

  const row = {
    type: req.nap ? "nap" : "sleep",
    status: isOldNight ? "incomplete" : "open",
    bed_ms: ms,
    bed_zone: zone,
    bed_zone_flagged: req.zone ? 1 : 0,
    bed_typed: typed,
    evening_rating: req.rating,
    evening_note: req.note,
  };
  db.change(req.userId, req.label, [...(replacing ? [{ id: open.id, status: "incomplete" }] : []), row]);

  const lines = [`${req.nap ? "😴 Nap started" : "🌙 In bed"}: **${formatDayTime(ms, zone)}**${extras(req.rating, req.note)}`];
  if (isOldNight) lines.push(`Finish it with something like ${finishExample(row)}.`);
  if (replacing) {
    lines.push(`Your \`gn\` from ${bedText(open)} won't count, unless you finish it with something like ${finishExample(open)}.`);
  }
  if (!req.nap && req.rating == null) {
    lines.push(`How energetic were you ${isOldNight ? "that day" : "today"}? ${RATE}`);
  }
  return { text: lines.join("\n") };
}

function handleGM(db, req) {
  if (req.clock?.ambiguous) return askAmPm(req);

  // A zone flagged on the gn carries over to its gm, unless the gm has its own.
  const zoneFor = (row) => req.zone || (row?.bed_zone_flagged ? row.bed_zone : userZone(db, req.userId));

  let target = null;
  let zone;
  let moment;
  if (req.date) {
    // With a date: the latest unfinished gn in the 24 hours before it.
    for (const row of db.unfinishedSleeps(req.userId)) {
      zone = zoneFor(row);
      moment = resolveMoment(req, zone);
      const slept = moment.ms - row.bed_ms;
      if (!moment.reply && slept > 0 && slept <= MAX_SLEEP_MS) {
        target = row;
        break;
      }
    }
    if (!target) {
      zone = zoneFor(null);
      moment = resolveMoment(req, zone);
      if (moment.reply) return moment.reply;
      return problem(
        `There's no unfinished \`gn\` in the 24 hours before ${formatDayTime(moment.ms, zone)}. Send that \`gn\` first, with its date, then this \`gm\` again.`,
      );
    }
  } else {
    // Without a date: the gn that's open right now.
    target = db.openSleep(req.userId);
    if (!target) return problem("You don't have an open `gn`. Send it first, like `gn 11pm`, then send your `gm` again.");
    zone = zoneFor(target);
    moment = resolveMoment(req, zone);
    if (moment.reply) return moment.reply;
    if (moment.ms <= target.bed_ms) {
      return problem(`${formatDayTime(moment.ms, zone)} is before your \`gn\` (${bedText(target)}).`);
    }
    if (moment.ms - target.bed_ms > MAX_SLEEP_MS) {
      return problem(`Your last \`gn\` was ${bedText(target)}, over 24 hours before that. Finish it with its date, like ${finishExample(target)}.`);
    }
  }

  const overlap = db.findOverlap(req.userId, target.bed_ms, moment.ms);
  if (overlap) return overlapProblem(overlap);

  const done = {
    id: target.id,
    status: "complete",
    wake_ms: moment.ms,
    wake_zone: zone,
    wake_typed: moment.typed,
    morning_rating: req.rating,
    morning_note: req.note,
  };
  db.change(req.userId, req.label, [done]);

  const isNap = target.type === "nap";
  const ask = isNap || req.rating != null ? "" : `\nHow energetic ${req.date ? "did you feel when you woke up" : "do you feel now"}? ${RATE}`;
  return { text: `${isNap ? "😴 Nap" : "☀️ Slept"}: ${describeSleep({ ...target, ...done })}${extras(req.rating, req.note)}${ask}` };
}

// A rating on its own always belongs to your latest gn or gm.
function handleRating(db, req) {
  const latest = db.latestSleep(req.userId);
  if (!latest) return problem("There's no `gn` or `gm` to rate yet.");
  const evening = latest.status !== "complete";
  db.change(req.userId, req.label, [
    { id: latest.id, [evening ? "evening_rating" : "morning_rating"]: req.rating },
  ]);
  const about = evening ? `your \`gn\` at ${bedText(latest)}` : `your \`gm\` at ${formatDayTime(latest.wake_ms, latest.wake_zone)}`;
  return { text: `✅ **${req.rating}/10** for ${about}.` };
}

// ---------- history and delete ----------

function describeEntry(row, nowMs) {
  const short = (note) => (note.length > 40 ? `${note.slice(0, 39)}…` : note);
  const parts = [row.status === "complete" ? describeSleep(row) : `${bedText(row)} → no \`gm\` yet`];
  const year = DateTime.fromMillis(row.bed_ms, { zone: row.bed_zone }).year;
  if (year !== DateTime.fromMillis(nowMs, { zone: row.bed_zone }).year) parts.push(`${year}`);
  if (row.evening_rating != null) parts.push(`evening ${row.evening_rating}/10`);
  if (row.morning_rating != null) parts.push(`morning ${row.morning_rating}/10`);
  for (const note of [row.evening_note, row.morning_note]) if (note) parts.push(`"${short(note)}"`);
  return `\`#${row.id}\` ${row.type === "nap" ? "😴 Nap: " : ""}${parts.join(" · ")}`;
}

function handleHistory(db, { userId, username, nowMs, count }) {
  if (count != null && !(Number(count) >= 1 && Number(count) <= 20)) {
    return { text: "⚠️ Pick a number of entries from 1 to 20, like `!history 20`." };
  }
  const rows = db.history(userId, Number(count ?? 10));
  if (rows.length === 0) return { text: `No entries for ${username} yet.` };

  // Discord messages stop at 2000 characters.
  const lines = [];
  let length = 0;
  for (const row of rows) {
    const line = describeEntry(row, nowMs);
    if (length + line.length > 1700) break;
    lines.push(line);
    length += line.length + 1;
  }
  return {
    text: [
      `📖 **${username}'s entries**, newest first (${lines.length} of ${db.countSleeps(userId)})`,
      ...lines,
      "Delete one with `!delete` and its number. Finish an old one with a date, like `gm 7am dec 21`.",
    ].join("\n"),
  };
}

function handleDelete(db, { userId, nowMs, label, id }) {
  const number = String(id ?? "").trim().match(/^#?(\d{1,9})$/)?.[1];
  if (!number) return { text: "⚠️ Which entry? Send `!history` to see the numbers, then `!delete 12`." };
  const row = db.getSleep(userId, Number(number));
  if (!row) return { text: `⚠️ There's no entry \`#${number}\`. Send \`!history\` to see the numbers. Nothing was deleted.` };
  db.change(userId, label, [{ id: row.id, deleted: true }]);
  return { text: `🗑️ Deleted ${describeEntry(row, nowMs)}\nTo bring it back, send \`!undo\`.` };
}

// ---------- time zones ----------

function handleZone(db, userId, text) {
  if (!text) {
    return { text: `🌍 Your time zone is **${zoneLabel(userZone(db, userId))}**. Change it with something like \`!tz central\`.` };
  }
  const zone = resolveZone(text);
  if (!zone) {
    return { text: "⚠️ I don't know that time zone. Try `central`, `CT`, a big city like `Chicago`, or a full name like `Europe/London`. Nothing was changed." };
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
    case "RATING":
      return handleRating(db, req);
    case "ERROR":
      return { text: `⚠️ ${req.message}` };
    default:
      throw new Error(`Unknown request: ${req.kind}`);
  }
}

module.exports = { handleRequest, handleZone, handleHistory, handleDelete };
