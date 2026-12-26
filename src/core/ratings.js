// Energy ratings. Entries are saved before the bot asks, so a question can
// always be ignored.
const { DAY } = require("./time");
const { problem, formatBedtime, formatWakeTime, formatSaved, withReaction } = require("./format");

const EVENING = "evening_rating";
const MORNING = "morning_rating";

// Replies to a gn or gm that was just saved, asking for a rating if one is due.
function askForRating(db, request, sleep, text) {
  db.clearQuestion(request.userId);
  if (sleep.type === "nap") return { text };

  const { nowMs } = request;
  const isFinished = sleep.status === "complete";
  const eventMs = isFinished ? sleep.wake_ms : sleep.bed_ms;
  const isOld = nowMs - eventMs > DAY; // too long ago to expect them to remember

  if (!isFinished) {
    const isFarOff = eventMs - nowMs > DAY; // that day hasn't been lived yet
    if (sleep.evening_rating != null || isFarOff) return { text };
    return ask(db, request, sleep, text, EVENING, isOld);
  }

  // One reminder about last night, but never about older nights.
  if (sleep.evening_rating == null && !isOld) return ask(db, request, sleep, text, EVENING, isOld);
  if (sleep.morning_rating != null) return { text };
  if (eventMs > nowMs) return { text: `${text}\nWhen you wake up, rate it with something like \`!7\`.` };
  return ask(db, request, sleep, text, MORNING, isOld);
}

// Adds a question and its buttons to a reply.
function ask(db, request, sleep, text, field, isOld) {
  const { userId, username, nowMs, isFull } = request;
  const isReminder = field === EVENING && sleep.status === "complete" && sleep.wake_ms <= nowMs;

  // Buttons are stored in the database, so these names have to stay the same.
  const about = { sleepId: sleep.id, field, older: isOld };
  const base = { userId, username, nowMs, isFull, ...about };
  db.setQuestion(userId, { ...about, isFull, text });

  const choices = Array.from({ length: 10 }, (_, i) => ({
    label: String(i + 1),
    request: { ...base, kind: "RATING", rating: i + 1, label: `!${i + 1}` },
  }));
  if (isOld || isReminder) choices.push({ label: "Skip", quiet: true, request: { ...base, kind: "SKIP" } });
  const question = questionText(field, isOld, isReminder);
  return { text: `${text}\n${question}`, question, choices, asking: userId };
}

function questionText(field, isOld, isReminder) {
  if (isReminder) return "You didn't rate last night. **How energetic were you yesterday, 1–10?**";
  if (isOld) {
    const question = field === EVENING ? "were you that day" : "did you feel when you woke up";
    return `**How energetic ${question}, 1–10?** Optional, skip it if you don't remember.`;
  }
  const question = field === EVENING ? "were you today" : "do you feel now";
  return `**How energetic ${question}, 1–10?** Tap a number or send one like \`!7\`.`;
}

// A button rates the entry it was shown for. A rating on its own answers the
// bot's last question, or else goes to the latest gn or gm.
function handleRating(db, request) {
  const { userId, rating } = request;
  const isButton = request.sleepId != null;
  const about = isButton ? request : db.getQuestion(userId);
  const sleep = about ? db.getSleep(userId, about.sleepId) : db.getLatestSleep(userId);
  if (!sleep) return isButton ? entryDeleted() : problem("There's no `gn` or `gm` to rate yet.");

  const field = about?.field ?? (sleep.status === "complete" ? MORNING : EVENING);
  const saved = db.recordChange(userId, request.label, [{ id: sleep.id, [field]: rating, keepOrder: true }]);

  const text = isButton ? formatSaved(saved, request.isFull) : `✅ **${rating}/10** for your ${ratedEvent(saved, field)}.`;
  const reply = askAboutMorning(db, request, saved, text, field, about?.older ?? true);
  if (isButton) return withReaction(reply, saved, request.isFull);
  return about?.messageId ? { ...reply, answered: withoutQuestion(about, saved) } : reply;
}

// What the message that asked should say now. Null if it was only the question.
function withoutQuestion({ messageId, isAlone, isFull, text }, sleep) {
  if (isAlone) return { messageId, text: null };
  return { messageId, text: isFull ? formatSaved(sleep, isFull) : text };
}

function ratedEvent(sleep, field) {
  return field === EVENING ? `\`gn\` at ${formatBedtime(sleep)}` : `\`gm\` at ${formatWakeTime(sleep)}`;
}

function handleSkip(db, request) {
  const sleep = db.getSleep(request.userId, request.sleepId);
  if (!sleep) return entryDeleted();
  const text = formatSaved(sleep, request.isFull);
  return withReaction(askAboutMorning(db, request, sleep, text, request.field, request.older), sleep, request.isFull);
}

// Once last night is rated or skipped, move on to this morning.
function askAboutMorning(db, request, sleep, text, answeredField, isOld) {
  db.clearQuestion(request.userId);
  const isDue =
    answeredField === EVENING &&
    !isOld &&
    sleep.type === "sleep" &&
    sleep.status === "complete" &&
    sleep.wake_ms <= request.nowMs &&
    sleep.morning_rating == null;
  return isDue ? ask(db, request, sleep, text, MORNING, isOld) : { text };
}

const entryDeleted = () => ({ text: "That entry was deleted." });

module.exports = { askForRating, handleRating, handleSkip };
