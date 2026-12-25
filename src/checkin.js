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

// How a time was given. Stored in bed_typed and wake_typed.
const LIVE = 0;
const TYPED = 1;
const PREDICTED = 2;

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

// "gn 11pm" sent at 10:55 PM: 5 minutes from now, or last night?
function askWhichDay(req, zone, lastMs) {
  const next = lastOccurrence(req.clock, zone, req.nowMs + HOUR);
  const choice = (ms) => {
    const { year, month, day } = DateTime.fromMillis(ms, { zone });
    return { label: formatDayTime(ms, zone), request: { ...req, date: { type: "calendar", year, month, day } } };
  };
  return { text: `Which **${formatClock(req.clock)}** do you mean?`, choices: [choice(lastMs), choice(next)] };
}

// The moment a request is about: { ms, typed }, or { reply } if there isn't one.
// Callers have already dealt with a missing am/pm.
function resolveMoment(req, zone) {
  if (!req.clock) return { ms: req.nowMs, typed: LIVE };
  if (req.date) {
    const { ms, problem: why } = resolveDate(req.date, req.clock, zone, req.nowMs);
    return why ? { reply: problem(why) } : { ms, typed: ms > req.nowMs ? PREDICTED : TYPED };
  }
  const last = lastOccurrence(req.clock, zone, req.nowMs);
  if (isAboutToHappen(req.clock, zone, req.nowMs)) return { reply: askWhichDay(req, zone, last) };
  return { ms: last, typed: TYPED };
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

// What the bot says after saving something: exactly what is now stored.
function describeSaved(row) {
  const nap = row.type === "nap";
  const parts = [];
  if (row.status === "complete") {
    parts.push(`${nap ? "😴 Nap" : "☀️ Slept"}: ${describeSleep(row)}`);
    if (row.evening_rating != null) parts.push(`${nap ? "before" : "evening"} ${row.evening_rating}/10`);
    if (row.morning_rating != null) parts.push(`${nap ? "after" : "morning"} ${row.morning_rating}/10`);
    if (row.morning_note) parts.push(`"${row.morning_note}"`);
  } else {
    parts.push(`${nap ? "😴 Nap started" : "🌙 In bed"}: **${bedText(row)}**`);
    if (row.evening_rating != null) parts.push(`${row.evening_rating}/10`);
    if (row.evening_note) parts.push(`"${row.evening_note}"`);
  }
  let tip = "";
  if (row.status === "incomplete") tip = `\nFinish it with something like ${finishExample(row)}.`;
  else if ((row.wake_typed ?? row.bed_typed) === PREDICTED) tip = "\n🔮 Logged ahead of time. If plans change, send `!reset last` and log it again.";
  return parts.join(" · ") + tip;
}

function overlapProblem(row) {
  return problem(`That overlaps \`#${row.id}\`: ${describeSleep(row)}. To remove it, send \`!delete ${row.id}\`.`);
}

function askReplace(req, open, ms, zone) {
  // Close together, it's a new bedtime for the same night, not a forgotten gm.
  const forgotGm = ms - open.bed_ms > 4 * HOUR;
  return {
    text:
      `You still have an unfinished \`gn\` from **${bedText(open)}**. Replace it with **${formatDayTime(ms, zone)}**?` +
      (forgotGm ? `\nIf you just forgot the \`gm\`, press Cancel, send something like ${finishExample(open)}, then send your \`gn\` again.` : ""),
    choices: [
      { label: "Replace it", danger: true, request: { ...req, replaceId: open.id } },
      { label: "Cancel", quiet: true, text: `Kept your \`gn\` from **${bedText(open)}**. The new one wasn't logged.` },
    ],
  };
}

// Anything over a day ago is too old to expect a rating for.
const isOlder = (req, ms) => req.nowMs - ms > 24 * HOUR;

// Adds 1-10 buttons to a reply about an entry that is already saved. The user
// can press one, send "!7", or ignore it: the entry stays either way.
//   field: "evening_rating" or "morning_rating"
//   older: the night is long past, so the rating is clearly optional
function askRating(db, req, text, { sleepId, field, older }) {
  const evening = field === "evening_rating";
  const row = db.getSleep(req.userId, sleepId);
  const reminder = evening && row.status === "complete" && row.wake_ms <= req.nowMs;
  let question;
  if (reminder) question = "You didn't rate last night. **How energetic were you yesterday, 1–10?**";
  else if (older) question = `**How energetic ${evening ? "were you that day" : "did you feel when you woke up"}, 1–10?** Optional, skip it if you don't remember.`;
  else question = `**How energetic ${evening ? "were you today" : "do you feel now"}, 1–10?** Tap a number or send one like \`!7\`.`;

  db.setAsking(req.userId, { sleepId, field, older });
  const base = { userId: req.userId, username: req.username, nowMs: req.nowMs, sleepId, field, older };
  const choices = Array.from({ length: 10 }, (_, i) => ({
    label: String(i + 1),
    request: { ...base, kind: "RATING", rating: i + 1, label: `!${i + 1}` },
  }));
  if (older || reminder) choices.push({ label: "Skip", quiet: true, request: { ...base, kind: "SKIP" } });
  return { text: `${text}\n${question}`, choices };
}

// After last night's rating is given or skipped, ask about this morning.
function afterRating(db, req, text, { sleepId, field, older }) {
  db.clearAsking(req.userId);
  const row = db.getSleep(req.userId, sleepId);
  const needsMorning = field === "evening_rating" && row.status === "complete" && row.type === "sleep" && row.morning_rating == null && row.wake_ms <= req.nowMs;
  return needsMorning && !older ? askRating(db, req, text, { sleepId, field: "morning_rating", older }) : { text };
}

function handleSkip(db, req) {
  const row = db.getSleep(req.userId, req.sleepId);
  if (!row) return { text: "That entry was deleted." };
  return afterRating(db, req, describeSaved(row), req);
}

function handleGN(db, req) {
  if (req.clock?.ambiguous) return askAmPm(req);
  const zone = req.zone || userZone(db, req.userId);
  const { ms, typed, reply } = resolveMoment(req, zone);
  if (reply) return reply;

  const open = db.openSleep(req.userId);
  const laterSleep = db.findOverlap(req.userId, ms, Math.max(req.nowMs, ms) + 1);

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

  db.clearAsking(req.userId);
  const saved = db.latestSleep(req.userId);
  const lines = [describeSaved(saved)];
  if (replacing) {
    lines.push(`Your \`gn\` from ${bedText(open)} won't count, unless you finish it with something like ${finishExample(open)}.`);
  }
  const text = lines.join("\n");
  // A day that is still far off can't be rated yet.
  if (req.nap || req.rating != null || ms - req.nowMs > 24 * HOUR) return { text };
  return askRating(db, req, text, { sleepId: saved.id, field: "evening_rating", older: isOlder(req, ms) });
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

  // "gm nap" for a gn that wasn't marked as a nap: ask which it was.
  if (req.nap && target.type !== "nap" && req.wasNap == null) {
    return {
      text: `⚠️ Your \`gn\` from **${bedText(target)}** wasn't marked as a nap. **Was it a nap?** Your \`gm\` isn't saved until you answer.`,
      choices: [
        { label: "Yes, a nap", request: { ...req, wasNap: true } },
        { label: "No, a night's sleep", quiet: true, request: { ...req, wasNap: false } },
      ],
    };
  }

  db.change(req.userId, req.label, [
    {
      id: target.id,
      type: req.wasNap ? "nap" : target.type,
      status: "complete",
      wake_ms: moment.ms,
      wake_zone: zone,
      wake_typed: moment.typed,
      morning_rating: req.rating,
      morning_note: req.note,
    },
  ]);

  db.clearAsking(req.userId);
  const saved = db.getSleep(req.userId, target.id);
  const text = describeSaved(saved);
  if (saved.type === "nap") return { text };

  // Not awake yet, so the only thing to rate is the day before.
  const predicted = moment.ms > req.nowMs;
  const older = isOlder(req, moment.ms);
  // One reminder about last night, but never about older nights.
  if (saved.evening_rating == null && !older) {
    return askRating(db, req, text, { sleepId: saved.id, field: "evening_rating", older });
  }
  if (saved.morning_rating == null && predicted) return { text: `${text}\nWhen you wake up, rate it with something like \`!7\`.` };
  if (saved.morning_rating == null) {
    return askRating(db, req, text, { sleepId: saved.id, field: "morning_rating", older });
  }
  return { text };
}

// A button rates the entry it was shown for. A rating on its own answers the
// question the bot asked last, or else goes to your latest gn or gm.
function handleRating(db, req) {
  const button = req.sleepId != null;
  const about = button ? req : db.getAsking(req.userId);
  const row = about ? db.getSleep(req.userId, about.sleepId) : db.latestSleep(req.userId);
  if (!row) return button ? { text: "That entry was deleted." } : problem("There's no `gn` or `gm` to rate yet.");

  const field = about?.field ?? (row.status === "complete" ? "morning_rating" : "evening_rating");
  db.change(req.userId, req.label, [{ id: row.id, [field]: req.rating, keepOrder: true }]);

  const saved = db.getSleep(req.userId, row.id);
  const text = button
    ? describeSaved(saved)
    : `✅ **${req.rating}/10** for your ${field === "evening_rating" ? `\`gn\` at ${bedText(row)}` : `\`gm\` at ${formatDayTime(row.wake_ms, row.wake_zone)}`}.`;
  return afterRating(db, req, text, { sleepId: row.id, field, older: about?.older ?? true });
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
  db.clearAsking(userId);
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
    case "SKIP":
      return handleSkip(db, req);
    case "ERROR":
      return { text: `⚠️ ${req.message}` };
    default:
      throw new Error(`Unknown request: ${req.kind}`);
  }
}

module.exports = { handleRequest, handleZone, handleHistory, handleDelete };
