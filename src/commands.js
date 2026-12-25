// src/commands.js
// Everything besides logging sleep, plus the glue that sends replies.
// Text messages and slash commands both end up here, so they always agree.
const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { randomUUID } = require("node:crypto");
const { buildCsv } = require("./export");
const { handleRequest } = require("./checkin");
const { HOUR } = require("./time");

const HELP = `**SleepBot** 💤
Good Night: gn, good night, etc.
Good Morning: gm, good morning, etc.

Add energy ratings from 1-10:
\`gn !5\`
**energy ratings are mandatory**

Add notes or other clarifications:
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

// ---------- buttons ----------

// Buttons keep working for a week, even if the bot restarts.
const QUESTION_LIFETIME = 7 * 24 * HOUR;
const BUTTONS_PER_ROW = 5; // Discord's limit

function buttonStyle(choice) {
  if (choice.danger) return ButtonStyle.Danger;
  return choice.quiet ? ButtonStyle.Secondary : ButtonStyle.Primary;
}

// Turns a reply from checkin.js into something Discord can send.
function toPayload(reply, askedBy, db) {
  if (!reply.choices) return { content: reply.text, components: [] };

  const key = randomUUID();
  db.addQuestion(key, askedBy, reply.choices, Date.now() + QUESTION_LIFETIME);

  const buttons = reply.choices.map((choice, i) =>
    new ButtonBuilder().setCustomId(`ask:${key}:${i}`).setLabel(choice.label).setStyle(buttonStyle(choice)),
  );
  const components = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
    components.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + BUTTONS_PER_ROW)));
  }
  return { content: reply.text, components };
}

async function handleButton(interaction, db) {
  const [type, key, index] = interaction.customId.split(":");
  if (type !== "ask") return;

  const question = db.getQuestion(key, Date.now());
  if (!question) {
    await interaction.update({ content: "These buttons no longer work. Send `!history` to see what's logged.", components: [] });
    return;
  }
  if (interaction.user.id !== question.askedBy) {
    await interaction.reply({ content: "Only the person who sent this can answer it.", ephemeral: true });
    return;
  }
  db.deleteQuestion(key);
  const choice = question.choices[Number(index)];
  const reply = choice.request ? handleRequest(db, choice.request) : { text: choice.text };
  await interaction.update(toPayload(reply, question.askedBy, db));
}

// ---------- reset, undo, export ----------

function resetLast(db, userId) {
  db.clearAsking(userId);
  const label = db.resetLast(userId);
  return label
    ? `♻️ Took back: \`${clean(label)}\`. Changed your mind? Send \`!undo\`.`
    : "There's nothing to reset.";
}

function undo(db, userId) {
  const label = db.undo(userId);
  return label ? `✅ Reversed: \`${clean(label)}\`. Send \`!history\` to check.` : "There's no delete or reset to undo.";
}

const clean = (label) => label.replace(/`/g, "'").slice(0, 200);

async function sendExport(user, db) {
  const all = db.completedSleeps();
  const sleeps = all.filter((s) => s.wake_ms <= Date.now()); // predictions wait until they've happened
  if (sleeps.length === 0) return "No completed sleep to export yet.";
  const left = [
    [db.countIncomplete(), "incomplete"],
    [all.length - sleeps.length, "still in the future"],
  ].filter(([n]) => n).map(([n, why]) => `${n} ${why}`);
  try {
    await user.send({
      content: `${sleeps.length} completed sleep${sleeps.length === 1 ? "" : "s"} and naps.${left.length ? ` Left out: ${left.join(", ")}.` : ""}`,
      files: [new AttachmentBuilder(Buffer.from(buildCsv(sleeps), "utf8"), { name: "sleep.csv" })],
    });
    return "📩 I sent you the CSV in a DM.";
  } catch (err) {
    console.error("Could not DM the export:", err.message);
    return "I couldn't DM you the file. Allow DMs from this server's members, then try again.";
  }
}

// ---------- who is this for? ----------

// Admins can act for someone else with a mention, user ID or username.
// Returns { id, username }, or null if not allowed or not found.
async function resolveTarget(userParam, requester, guild, client, adminUserId) {
  if (!userParam) return { id: requester.id, username: requester.username };
  if (!adminUserId || requester.id !== adminUserId) return null;

  const id = userParam.match(/^(?:<@!?)?(\d+)>?$/)?.[1];
  try {
    if (id) {
      const user = await client.users.fetch(id);
      return { id: user.id, username: user.username };
    }
    const found = await guild.members.search({ query: userParam, limit: 10 });
    const member = found.find((m) => m.user.username.toLowerCase() === userParam.toLowerCase());
    return member ? { id: member.user.id, username: member.user.username } : null;
  } catch {
    return null;
  }
}

module.exports = { HELP, toPayload, handleButton, resetLast, undo, sendExport, resolveTarget };
