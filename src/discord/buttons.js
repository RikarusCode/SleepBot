// Sends the bot's questions as buttons, and handles the answers.
const { randomUUID } = require("node:crypto");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const { DAY } = require("../core/time");
const { handleRequest } = require("../core/requests");

const LIFETIME = 7 * DAY;
const BUTTONS_PER_ROW = 5; // Discord's limit
const ID_PREFIX = "ask";

// Turns a reply from core/ into a Discord message.
function toMessage(db, reply, askedBy) {
  if (!reply.choices) return { content: reply.text, components: [] };

  const now = Date.now();
  const key = randomUUID();
  db.deleteExpiredButtons(now);
  db.addButtons({ key, askedBy, choices: reply.choices, expiresMs: now + LIFETIME });

  const buttons = reply.choices.map((choice, index) =>
    new ButtonBuilder()
      .setCustomId(`${ID_PREFIX}:${key}:${index}`)
      .setLabel(choice.label)
      .setStyle(styleOf(choice)),
  );
  const components = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
    components.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + BUTTONS_PER_ROW)));
  }
  return { content: reply.text, components };
}

// Adds the reply's reaction, if it has one, and returns what is left to say:
// just the question, or null. If reacting fails, the whole reply is still due.
async function react(reply, getMessage) {
  if (!reply.reaction) return reply;
  try {
    const message = await getMessage();
    await message.react(reply.reaction);
  } catch (error) {
    console.error("Could not add a reaction, so replying instead:", error.message);
    return reply;
  }
  return reply.choices ? { ...reply, text: reply.question, isAlone: true } : null;
}

// Notes which message asked for a rating, so that typing one can settle it.
function rememberQuestion(db, { asking, isAlone = false }, messageId) {
  const question = asking && db.getQuestion(asking);
  if (question) db.setQuestion(asking, { ...question, messageId, isAlone });
}

// Removes a question that was answered by typing a rating instead of tapping one.
async function closeQuestion({ client, channelId }, { answered }) {
  if (!answered) return;
  try {
    const { messages } = await client.channels.fetch(channelId);
    if (answered.text == null) await messages.delete(answered.messageId);
    else await messages.edit(answered.messageId, { content: answered.text, components: [] });
  } catch (error) {
    console.error("Could not remove an answered question:", error.message);
  }
}

function styleOf({ danger, quiet }) {
  if (danger) return ButtonStyle.Danger;
  return quiet ? ButtonStyle.Secondary : ButtonStyle.Primary;
}

async function handleButton(interaction, { db }) {
  const [prefix, key, index] = interaction.customId.split(":");
  if (prefix !== ID_PREFIX) return;

  const question = db.getButtons(key, Date.now());
  if (!question) {
    await interaction.update({
      content: "These buttons no longer work. Send `!history` to see what's logged.",
      components: [],
    });
    return;
  }
  if (interaction.user.id !== question.askedBy) {
    await interaction.reply({
      content: "Only the person who sent this can answer it.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  db.deleteButtons(key);
  const choice = question.choices[Number(index)];
  const reply = choice.request ? handleRequest(db, choice.request) : { text: choice.text };
  if (!reply.reaction) {
    await interaction.update(toMessage(db, reply, question.askedBy));
    rememberQuestion(db, reply, interaction.message.id);
    return;
  }

  // The reaction goes on the gn itself, and an answered question is removed.
  await interaction.deferUpdate();
  const remaining = await react(reply, () => interaction.message.fetchReference());
  if (!remaining) {
    await interaction.deleteReply();
    return;
  }
  await interaction.editReply(toMessage(db, remaining, question.askedBy));
  rememberQuestion(db, remaining, interaction.message.id);
}

module.exports = { toMessage, react, rememberQuestion, closeQuestion, handleButton };
