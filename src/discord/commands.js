// Everything except logging sleep. "!history" and "/history" both run the
// same function here, so they always agree.
//
// A call is { user, requester, isAdmin, nowMs, label, arg }. `user` is who the
// command is for, `requester` is who sent it, and `arg` is the text after it.
const { AttachmentBuilder } = require("discord.js");
const { showHistory, deleteEntry, resetLast, undo, timeZone } = require("../core/entries");
const { buildCsv } = require("../reports/csv");

const HELP = `**SleepBot** 💤
**Good Night:** gn, good night, etc.
**Good Morning:** gm, good morning, etc.

**Add energy ratings from 1-10:**
\`gn !5\`
**energy ratings are mandatory**

**Add notes or other clarifications:**
\`gn 11:34 pm !6\`
\`gm 7am dec 21\`
\`gn 11pm CST !7 "long day"\`
\`gn !8 nap "yummy lunch"\`

**past times will be defaulted to; for predictive logging, specify "today"/"tomorrow" or the exact date**
**the nap flag is not required to end a nap**

**Other Commands**
\`!history\` see your past entries and their numbers
\`!delete 12\` delete entry 12
\`!reset last\` take back the last thing you did
\`!undo\` reverse a delete or reset
\`!tz EST\` set your time zone
\`!export\` get everyone's data as a CSV in a DM`;

const COMMANDS = {
  help: () => ({ text: HELP }),
  export: exportCsv,
  history: showHistory,
  delete: deleteEntry,
  reset,
  undo,
  tz: timeZone,
  timezone: timeZone,
};

async function runCommand(db, name, call) {
  db.saveUser(call.user.id, call.user.username);
  return COMMANDS[name](db, call);
}

function reset(db, call) {
  const scope = call.arg.toLowerCase();
  if (scope === "last") return resetLast(db, call);
  if (scope === "all") return resetAll(db, call);
  return {
    text: "Use `!reset last` to take back the last thing you did, or `!delete 12` to delete an entry from `!history`.",
  };
}

function resetAll(db, { user, requester, isAdmin }) {
  if (!isAdmin) return { text: "❌ Only the admin can do that." };
  if (user.id !== requester.id) {
    return { text: "`!reset all` wipes everyone, so it doesn't take a user. Nothing was changed." };
  }
  db.wipeSleep();
  return { text: "♻️ Wiped all logged sleep." };
}

async function exportCsv(db, { requester, nowMs }) {
  const completed = db.getCompletedSleeps();
  const sleeps = completed.filter((sleep) => sleep.wake_ms <= nowMs); // predictions wait until they've happened
  if (sleeps.length === 0) return { text: "No completed sleep to export yet." };

  const leftOut = [
    [db.countIncomplete(), "incomplete"],
    [completed.length - sleeps.length, "still in the future"],
  ]
    .filter(([count]) => count > 0)
    .map(([count, reason]) => `${count} ${reason}`)
    .join(", ");
  const summary = `${sleeps.length} completed sleep${sleeps.length === 1 ? "" : "s"} and naps.`;

  try {
    await requester.send({
      content: leftOut ? `${summary} Left out: ${leftOut}.` : summary,
      files: [new AttachmentBuilder(Buffer.from(buildCsv(sleeps)), { name: "sleep.csv" })],
    });
    return { text: "📩 I sent you the CSV in a DM." };
  } catch (error) {
    console.error("Could not DM the export:", error.message);
    return { text: "I couldn't DM you the file. Allow DMs from this server's members, then try again." };
  }
}

module.exports = { HELP, COMMAND_NAMES: Object.keys(COMMANDS), runCommand };
