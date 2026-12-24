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
\`gn 11pm\` / \`gm 7:30am\` if you forgot. Always include am or pm. It means the last time it was that time.
\`slept 11pm - 7am\` logs a whole night at once
\`gn nap\` starts a nap (end it with \`gm\`)

**Extras**, in any order: \`gn 11pm ET !7 "long day"\`
\`!1\`–\`!10\` energy · \`"quotes"\` note · \`ET\` time zone, just for this sleep
\`!7\` on its own rates your latest \`gn\` or \`gm\`

\`!tz CT\` set your time zone (everyone starts on PT)
\`!reset last\` remove your latest entry · \`!undo\` bring it back
\`!export\` get the CSV in a DM`;

// ---------- am/pm buttons ----------

const questions = new Map(); // key -> { askedBy, choices, expiresAt }

// Turns a reply from checkin.js into something Discord can send.
function toPayload(reply, askedBy) {
  if (!reply.choices) return { content: reply.text, components: [] };

  const now = Date.now();
  for (const [key, q] of questions) if (q.expiresAt < now) questions.delete(key);
  const key = randomUUID();
  questions.set(key, { askedBy, choices: reply.choices, expiresAt: now + HOUR });

  const buttons = reply.choices.map((choice, i) =>
    new ButtonBuilder().setCustomId(`ampm:${key}:${i}`).setLabel(choice.label).setStyle(ButtonStyle.Primary),
  );
  return { content: reply.text, components: [new ActionRowBuilder().addComponents(buttons)] };
}

async function handleButton(interaction, db) {
  const [type, key, index] = interaction.customId.split(":");
  if (type !== "ampm") return;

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
  const reply = handleRequest(db, question.choices[Number(index)].request);
  await interaction.update(toPayload(reply, question.askedBy));
}

// ---------- reset, undo, export ----------

function resetLast(db, userId) {
  const label = db.resetLast(userId);
  return label
    ? `♻️ Removed: \`${clean(label)}\`. Changed your mind? Send \`!undo\`.`
    : "There's nothing to reset.";
}

function undoReset(db, userId) {
  const label = db.undoReset(userId);
  return label ? `✅ Brought back: \`${clean(label)}\`` : "There's no reset to undo.";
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

module.exports = { HELP, toPayload, handleButton, resetLast, undoReset, sendExport, resolveTarget };
