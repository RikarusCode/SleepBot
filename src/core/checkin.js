// The rules for gn and gm.
const { HOUR, DAY } = require("./time");
const { getUserZone } = require("./zones");
const { resolveMoment, askAmPm } = require("./moments");
const { askForRating } = require("./ratings");
const { problem, formatDayTime, formatBedtime, formatSleep, formatSaved, withReaction, gmExample } = require("./format");

const MAX_SLEEP = DAY;

function handleGoodNight(db, request) {
  if (request.clock?.ambiguous) return askAmPm(request);
  const { userId, nowMs } = request;
  const zone = request.zone ?? getUserZone(db, userId);
  const { ms, source, reply } = resolveMoment(request, zone);
  if (reply) return reply;

  const open = db.getOpenSleep(userId);
  const laterSleep = db.findOverlap(userId, ms, Math.max(nowMs, ms) + 1);

  // With a date you can fill in an old night while a newer one is logged or
  // still open. It waits for its own dated gm and leaves the others alone.
  const isBackfill = Boolean(request.date && (laterSleep || nowMs - ms > MAX_SLEEP || open?.bed_ms >= ms));
  const overlap = isBackfill ? db.findOverlap(userId, ms, ms + 1) : laterSleep;
  if (overlap) return overlapProblem(db, overlap);

  const replaced = isBackfill ? null : open;
  if (replaced && request.replaceId !== replaced.id) return askToReplace(request, replaced, ms, zone);

  const changes = [
    {
      type: request.nap ? "nap" : "sleep",
      status: isBackfill ? "incomplete" : "open",
      bed_ms: ms,
      bed_zone: zone,
      bed_zone_flagged: request.zone ? 1 : 0,
      bed_typed: source,
      evening_rating: request.rating,
      evening_note: request.note,
    },
  ];
  if (replaced) changes.unshift({ id: replaced.id, status: "incomplete" });
  const saved = db.recordChange(userId, request.label, changes);

  let text = formatSaved(saved, request.isFull);
  if (replaced) {
    text += `\nYour \`gn\` from ${formatBedtime(replaced)} won't count, unless you finish it with something like ${gmExample(replaced)}.`;
  }
  return withReaction(askForRating(db, request, saved, text), saved, request.isFull);
}

function handleGoodMorning(db, request) {
  if (request.clock?.ambiguous) return askAmPm(request);
  const { userId } = request;
  const { target, zone, moment, reply } = request.date ? matchDatedGn(db, request) : matchOpenGn(db, request);
  if (reply) return reply;

  const overlap = db.findOverlap(userId, target.bed_ms, moment.ms);
  if (overlap) return overlapProblem(db, overlap);
  if (request.nap && target.type !== "nap" && request.wasNap == null) return askIfNap(request, target);

  const saved = db.recordChange(userId, request.label, [
    {
      id: target.id,
      type: request.wasNap ? "nap" : target.type,
      status: "complete",
      wake_ms: moment.ms,
      wake_zone: zone,
      wake_typed: moment.source,
      morning_rating: request.rating,
      morning_note: request.note,
    },
  ]);
  return askForRating(db, request, saved, formatSaved(saved, request.isFull));
}

// ---------- which gn does a gm finish? ----------
// Both return { target, zone, moment }, or { reply } if there is no match.

// A zone given on the gn carries over to its gm, unless the gm has its own.
function wakeZone(db, request, sleep) {
  return request.zone ?? (sleep?.bed_zone_flagged ? sleep.bed_zone : getUserZone(db, request.userId));
}

// Without a date: the gn that is open right now.
function matchOpenGn(db, request) {
  const target = db.getOpenSleep(request.userId);
  if (!target) {
    return { reply: problem("You don't have an open `gn`. Send it first, like `gn 11pm`, then send your `gm` again.") };
  }

  const zone = wakeZone(db, request, target);
  const moment = resolveMoment(request, zone);
  if (moment.reply) return moment;

  if (moment.ms <= target.bed_ms) {
    return { reply: problem(`${formatDayTime(moment.ms, zone)} is before your \`gn\` (${formatBedtime(target)}).`) };
  }
  if (moment.ms - target.bed_ms > MAX_SLEEP) {
    return {
      reply: problem(
        `Your last \`gn\` was ${formatBedtime(target)}, over 24 hours before that. Finish it with its date, like ${gmExample(target)}.`,
      ),
    };
  }
  return { target, zone, moment };
}

// With a date: the latest unfinished gn in the 24 hours before it.
function matchDatedGn(db, request) {
  for (const target of db.getUnfinishedSleeps(request.userId)) {
    const zone = wakeZone(db, request, target);
    const moment = resolveMoment(request, zone);
    const asleep = moment.ms - target.bed_ms;
    if (asleep > 0 && asleep <= MAX_SLEEP) return { target, zone, moment };
  }

  const zone = wakeZone(db, request, null);
  const moment = resolveMoment(request, zone);
  if (moment.reply) return moment;
  return {
    reply: problem(
      `There's no unfinished \`gn\` in the 24 hours before ${formatDayTime(moment.ms, zone)}. Send that \`gn\` first, with its date, then this \`gm\` again.`,
    ),
  };
}

// ---------- questions and refusals ----------

function overlapProblem(db, sleep) {
  const number = db.getNumber(sleep);
  return problem(`That overlaps \`#${number}\`: ${formatSleep(sleep)}. To remove it, send \`!delete ${number}\`.`);
}

function askToReplace(request, open, ms, zone) {
  let text = `You still have an unfinished \`gn\` from **${formatBedtime(open)}**. Replace it with **${formatDayTime(ms, zone)}**?`;
  // Close together, it's a new bedtime for the same night, not a forgotten gm.
  if (ms - open.bed_ms > 4 * HOUR) {
    text += `\nIf you just forgot the \`gm\`, press Cancel, send something like ${gmExample(open)}, then send your \`gn\` again.`;
  }
  return {
    text,
    choices: [
      { label: "Replace it", danger: true, request: { ...request, replaceId: open.id } },
      {
        label: "Cancel",
        quiet: true,
        text: `Kept your \`gn\` from **${formatBedtime(open)}**. The new one wasn't logged.`,
      },
    ],
  };
}

function askIfNap(request, sleep) {
  return {
    text: `⚠️ Your \`gn\` from **${formatBedtime(sleep)}** wasn't marked as a nap. **Was it a nap?** Your \`gm\` isn't saved until you answer.`,
    choices: [
      { label: "Yes, a nap", request: { ...request, wasNap: true } },
      { label: "No, a night's sleep", quiet: true, request: { ...request, wasNap: false } },
    ],
  };
}

module.exports = { handleGoodNight, handleGoodMorning };
