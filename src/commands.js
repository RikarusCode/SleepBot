// src/commands.js
// Everything besides logging sleep, plus the glue that sends replies.
// Text messages and slash commands both end up here, so they always agree.
const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { randomUUID } = require("node:crypto");
const { buildCsv } = require("./export");
const { handleRequest } = require("./checkin");
const { HOUR } = require("./time");

const HELP = `**SleepBot** 💤
\`gn\` going to bed · \`gm\` waking up

**Forgot to send it?** Add the time, with am or pm:
\`gn 11pm\` · \`gm 7:30am\`

**From another day?** Add the date too:
\`gn 11pm dec 20\` · \`gm 7am dec 21\` · \`gm 7am yesterday\`

**Optional extras**, in any order: \`gn 11pm ET !7 "long day"\`
\`nap\` it's a nap (end it with a normal \`gm\`)
\`!7\` energy from 1 to 10
\`"long day"\` a note
\`ET\` time zone for this sleep only

**After you log**
\`!7\` rate your latest \`gn\` or \`gm\`
\`!history\` see your past entries and their numbers
\`!delete 12\` delete entry 12
\`!reset last\` take back the last thing you did
\`!undo\` reverse a delete or reset

**Settings and data**
\`!tz central\` set your time zone (everyone starts on Pacific)
\`!export\` get everyone's data as a CSV in a DM`;

// ---------- buttons ----------

// Kept for a day, so a "Replace it?" missed at night still works in the morning.
const QUESTION_LIFETIME = 24 * HOUR;
const questions = new Map(); // key -> { askedBy, choices, expiresAt }

// Turns a reply from checkin.js into something Discord can send.
function toPayload(reply, askedBy) {
  if (!reply.choices) return { content: reply.text, components: [] };

  const now = Date.now();
  for (const [key, q] of questions) if (q.expiresAt < now) questions.delete(key);
  const key = randomUUID();
  questions.set(key, { askedBy, choices: reply.choices, expiresAt: now + QUESTION_LIFETIME });

  const buttons = reply.choices.map((choice, i) =>
    new ButtonBuilder().setCustomId(`ask:${key}:${i}`).setLabel(choice.label).setStyle(choice.danger ? ButtonStyle.Danger : choice.text ? ButtonStyle.Secondary : ButtonStyle.Primary),
  );
  return { content: reply.text, components: [new ActionRowBuilder().addComponents(buttons)] };
}

async function handleButton(interaction, db) {
  const [type, key, index] = interaction.customId.split(":");
  if (type !== "ask") return;

  const question = questions.get(key);
  if (!question || question.expiresAt < Date.now()) {
    await interaction.update({ content: "This question expired. Nothing was logged, so please send it again.", components: [] });
    return;
  }
  if (interaction.user.id !== question.askedBy) {
    await interaction.reply({ content: "Only the person who sent this can answer it.", ephemeral: true });
    return;
  }
  questions.delete(key);
  const choice = question.choices[Number(index)];
  const reply = choice.request ? handleRequest(db, choice.request) : { text: choice.text };
  await interaction.update(toPayload(reply, question.askedBy));
}

// ---------- reset, undo, export ----------

function resetLast(db, userId) {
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
  const sleeps = db.completedSleeps();
  if (sleeps.length === 0) return "No completed sleep to export yet.";
  const skipped = db.countIncomplete();
  try {
    await user.send({
      content: `${sleeps.length} completed sleep${sleeps.length === 1 ? "" : "s"} and naps.${skipped ? ` ${skipped} incomplete left out.` : ""}`,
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
