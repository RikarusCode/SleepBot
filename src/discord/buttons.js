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
  await interaction.update(toMessage(db, reply, question.askedBy));
}

module.exports = { toMessage, handleButton };
