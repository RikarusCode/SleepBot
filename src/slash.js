// src/slash.js
// Slash commands. These build the same requests as text messages do.
const { SlashCommandBuilder, REST, Routes } = require("discord.js");
const { parseClock, resolveZone, suggestZones } = require("./time");
const { extractDate } = require("./dates");
const { handleRequest, handleZone, handleHistory, handleDelete } = require("./checkin");
const { HELP, toPayload, handleButton, resetLast, undo, sendExport, resolveTarget } = require("./commands");

// ---------- definitions ----------

const rating = (text, required = false) => (o) =>
  o.setName("rating").setDescription(text).setMinValue(1).setMaxValue(10).setRequired(required);
const text = (name, description, required = false) => (o) =>
  o.setName(name).setDescription(description).setRequired(required);
const nap = (o) => o.setName("nap").setDescription("Is this a nap?");
const zone = (description, required = false) => (o) =>
  o.setName("timezone").setDescription(description).setAutocomplete(true).setRequired(required);
const user = (o) => o.setName("user").setDescription("(Admin only) Do this for someone else");

const JUST_THIS = "Only for this sleep. Use /tz to change your default";

function buildSlashCommands() {
  const make = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description);
  return [
    make("gn", "Going to bed")
      .addStringOption(text("time", "If it wasn't just now, e.g. 11pm"))
      .addStringOption(text("date", "If it was another day, e.g. dec 20 or yesterday. Needs a time"))
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic were you today? 1-10. Optional for naps"))
      .addStringOption(text("note", "What you were up to"))
      .addStringOption(zone(JUST_THIS))
      .addUserOption(user),
    make("gm", "Waking up")
      .addStringOption(text("time", "If it wasn't just now, e.g. 7:30am"))
      .addStringOption(text("date", "If it was another day, e.g. dec 20 or yesterday. Needs a time"))
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic do you feel now? 1-10. Optional for naps"))
      .addStringOption(text("note", "How you slept"))
      .addStringOption(zone(JUST_THIS))
      .addUserOption(user),
    make("rate", "Rate your latest gn or gm")
      .addIntegerOption(rating("Energy, 1-10", true))
      .addUserOption(user),
    make("tz", "See or change your time zone")
      .addStringOption(zone("Your new default time zone"))
      .addUserOption(user),
    make("history", "See your past entries and their numbers")
      .addIntegerOption((o) => o.setName("count").setDescription("How many, up to 20").setMinValue(1).setMaxValue(20))
      .addUserOption(user),
    make("delete", "Delete one of your entries")
      .addIntegerOption((o) => o.setName("number").setDescription("Its number in /history").setMinValue(1).setRequired(true))
      .addUserOption(user),
    make("reset", "Take back the last thing you did").addUserOption(user),
    make("undo", "Reverse a delete or reset").addUserOption(user),
    make("export", "Get everyone's sleep data as a CSV in a DM"),
    make("help", "How to use SleepBot"),
  ];
}

async function registerSlashCommands(client, token, guildId) {
  const body = buildSlashCommands().map((c) => c.toJSON());
  const rest = new REST({ version: "10" }).setToken(token);
  if (guildId) {
    // Server commands update instantly. Clear global ones so nothing shows twice.
    await rest.put(Routes.applicationCommands(client.user.id), { body: [] });
    await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body });
  } else {
    await rest.put(Routes.applicationCommands(client.user.id), { body });
  }
}

// ---------- handling ----------

// Returns a request for checkin.js, or { problem } if an option can't be read.
function buildRequest(interaction) {
  const { options, commandName } = interaction;
  if (commandName === "rate") {
    return { kind: "RATING", rating: options.getInteger("rating"), label: `/rate ${options.getInteger("rating")}` };
  }

  const request = {
    kind: commandName.toUpperCase(),
    nap: options.getBoolean("nap") || false,
    rating: options.getInteger("rating"),
    note: options.getString("note")?.replace(/\s+/g, " ").trim() || null,
    zone: null,
    label: `/${[commandName, ...options.data.filter((o) => o.name !== "user").map((o) => `${o.name}:${o.value}`)].join(" ")}`,
  };

  const zoneText = options.getString("timezone");
  if (zoneText) {
    request.zone = resolveZone(zoneText);
    if (!request.zone) return { problem: `I don't know the time zone "${zoneText}". Pick one from the list.` };
  }

  const timeText = options.getString("time");
  if (timeText) {
    request.clock = parseClock(timeText.replace(/[()]/g, ""));
    if (!request.clock) return { problem: `I couldn't read "${timeText}" as a time. Try 11pm or 7:30am.` };
  }

  const dateText = options.getString("date");
  if (dateText) {
    if (!request.clock) return { problem: "Add the time as well as the date." };
    const { date, rest, problem } = extractDate(dateText.replace(/,/g, " ").trim());
    if (problem) return { problem };
    if (!date || rest.replace(/\b(?:on|the)\b/gi, "").trim()) return { problem: `I couldn't read "${dateText}" as a date. Try dec 20.` };
    request.date = date;
  }
  return request;
}

async function handleInteraction(interaction, { db, client, adminUserId, channelId }) {
  if (interaction.isAutocomplete()) {
    await interaction.respond(suggestZones(interaction.options.getFocused()));
    return;
  }
  if (interaction.isButton()) {
    await handleButton(interaction, db);
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  const whisper = (content) => interaction.reply({ content, ephemeral: true });
  if (interaction.channelId !== channelId) {
    await whisper(`Please use me in <#${channelId}>.`);
    return;
  }

  const who = await resolveTarget(
    interaction.options.getUser("user")?.id, interaction.user, interaction.guild, client, adminUserId,
  );
  if (!who) {
    await whisper("❌ Only the admin can do that for someone else.");
    return;
  }

  switch (interaction.commandName) {
    case "help":
      return whisper(HELP);
    case "export":
      await interaction.deferReply({ ephemeral: true });
      return interaction.editReply(await sendExport(interaction.user, db));
    case "reset":
      return interaction.reply(resetLast(db, who.id));
    case "undo":
      return interaction.reply(undo(db, who.id));
    case "history":
      return whisper(handleHistory(db, {
        userId: who.id,
        username: who.username,
        nowMs: interaction.createdTimestamp,
        count: interaction.options.getInteger("count"),
      }).text);
    case "delete": {
      const id = interaction.options.getInteger("number");
      const entry = { userId: who.id, nowMs: interaction.createdTimestamp, label: `/delete ${id}`, id };
      return interaction.reply(handleDelete(db, entry).text);
    }
    case "tz":
      db.seeUser(who.id, who.username);
      return interaction.reply(handleZone(db, who.id, interaction.options.getString("timezone")).text);
  }

  const request = buildRequest(interaction);
  if (request.problem) return whisper(`⚠️ ${request.problem} Nothing was logged.`);
  const reply = handleRequest(db, {
    ...request,
    userId: who.id,
    username: who.username,
    nowMs: interaction.createdTimestamp,
  });
  return interaction.reply(toPayload(reply, interaction.user.id, db));
}

module.exports = { buildSlashCommands, registerSlashCommands, handleInteraction };
