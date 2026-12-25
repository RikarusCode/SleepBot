// Looking back at entries, fixing mistakes, and the time zone setting.
const { formatEntry } = require("./format");
const { getUserZone, resolveZone, explainZone, isFixedOffset, zoneLabel } = require("./zones");

const DEFAULT_COUNT = 10;
const MAX_COUNT = 20;
const MAX_LIST_LENGTH = 1700; // leaves room for the header within Discord's 2000

function showHistory(db, { user, nowMs, arg }) {
  const count = arg === "" ? DEFAULT_COUNT : Number(arg);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    return { text: `⚠️ Pick a number of entries from 1 to ${MAX_COUNT}, like \`!history ${MAX_COUNT}\`.` };
  }

  const sleeps = db.getHistory(user.id, count);
  if (sleeps.length === 0) return { text: `No entries for ${user.username} yet.` };

  const total = db.countSleeps(user.id);
  const lines = [];
  let length = 0;
  for (const [index, sleep] of sleeps.entries()) {
    const line = formatEntry(sleep, total - index, nowMs);
    if (length + line.length > MAX_LIST_LENGTH) break;
    lines.push(line);
    length += line.length + 1;
  }
  return {
    text: [
      `📖 **${user.username}'s entries**, newest first (${lines.length} of ${total})`,
      ...lines,
      "Delete one with `!delete` and its number. Finish an old one with a date, like `gm 7am dec 21`.",
    ].join("\n"),
  };
}

function deleteEntry(db, { user, nowMs, label, arg }) {
  const number = Number(arg.match(/^#?(\d{1,9})$/)?.[1] ?? NaN);
  if (Number.isNaN(number)) return { text: "⚠️ Which entry? Send `!history` to see the numbers, then `!delete 12`." };
  const sleep = db.getSleepByNumber(user.id, number);
  if (!sleep) {
    return { text: `⚠️ There's no entry \`#${number}\`. Send \`!history\` to see the numbers. Nothing was deleted.` };
  }

  db.recordChange(user.id, label, [{ id: sleep.id, deleted: true }]);
  db.clearQuestion(user.id);
  const wasNewest = number > db.countSleeps(user.id);
  const renumbered = wasNewest ? "" : " Newer entries each moved down a number.";
  return { text: `🗑️ Deleted ${formatEntry(sleep, number, nowMs)}\nTo bring it back, send \`!undo\`.${renumbered}` };
}

function resetLast(db, { user }) {
  db.clearQuestion(user.id);
  const label = db.resetLast(user.id);
  if (!label) return { text: "There's nothing to reset." };
  return { text: `♻️ Took back: \`${escapeLabel(label)}\`. Changed your mind? Send \`!undo\`.` };
}

function undo(db, { user }) {
  const label = db.undo(user.id);
  if (!label) return { text: "There's no delete or reset to undo." };
  db.clearQuestion(user.id); // it may have been about an entry that's gone again
  return { text: `✅ Reversed: \`${escapeLabel(label)}\`. Send \`!history\` to check.` };
}

const escapeLabel = (label) => label.replaceAll("`", "'").slice(0, 200);

function timeZone(db, { user, arg }) {
  if (arg === "") {
    const label = zoneLabel(getUserZone(db, user.id));
    return { text: `🌍 Your time zone is **${label}**. Change it with something like \`!tz central\`.` };
  }
  const zone = resolveZone(arg);
  if (!zone) {
    const reason =
      explainZone(arg) ?? "I don't know that time zone. Try `CT`, a big city, a country, or an offset like `UTC+5:30`.";
    return { text: `⚠️ ${reason} Nothing was changed.` };
  }
  db.setZone(user.id, zone);
  const tip = isFixedOffset(zone) ? "\nIt won't follow daylight saving. If yours does, use a city instead." : "";
  return { text: `🌍 Your time zone is now **${zoneLabel(zone)}**. Entries you already logged keep theirs.${tip}` };
}

module.exports = { showHistory, deleteEntry, resetLast, undo, timeZone };
