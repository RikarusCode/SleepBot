// src/slash.js
// Slash commands. These build the same requests as text messages do.
const { SlashCommandBuilder, REST, Routes } = require("discord.js");
const { parseClock, resolveZone, suggestZones } = require("./time");
const { handleRequest, handleZone } = require("./checkin");
const { HELP, toPayload, handleButton, resetLast, undoReset, sendExport, resolveTarget } = require("./commands");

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
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic were you today? 1-10"))
      .addStringOption(text("note", "What you were up to"))
      .addStringOption(zone(JUST_THIS))
      .addUserOption(user),
    make("gm", "Waking up")
      .addStringOption(text("time", "If it wasn't just now, e.g. 7:30am"))
      .addIntegerOption(rating("How energetic do you feel now? 1-10"))
      .addStringOption(text("note", "How you slept"))
      .addStringOption(zone(JUST_THIS))
      .addUserOption(user),
    make("slept", "Log a whole night or nap at once")
      .addStringOption(text("from", "When you fell asleep, e.g. 11pm", true))
      .addStringOption(text("to", "When you woke up, e.g. 7am", true))
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic did you feel on waking? 1-10"))
      .addStringOption(text("note", "How you slept"))
      .addStringOption(zone(JUST_THIS))
      .addUserOption(user),
    make("rate", "Rate your latest gn or gm")
      .addIntegerOption(rating("Energy, 1-10", true))
      .addUserOption(user),
    make("tz", "See or change your time zone")
      .addStringOption(zone("Your new default time zone"))
      .addUserOption(user),
    make("reset", "Remove your latest entry").addUserOption(user),
    make("undo", "Bring back the entry you just reset").addUserOption(user),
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

  const fields = commandName === "slept" ? { from: "bedClock", to: "wakeClock" } : { time: "clock" };
  for (const [option, field] of Object.entries(fields)) {
    const value = options.getString(option);
    if (!value) continue;
    const clock = parseClock(value.replace(/[()]/g, ""));
    if (!clock) return { problem: `I couldn't read "${value}" as a time. Try 11pm or 7:30am.` };
    if (clock.ambiguous && commandName === "slept") return { problem: `Is "${value}" am or pm? Add it, like 11pm.` };
    request[field] = clock;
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
      return interaction.reply(undoReset(db, who.id));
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
  return interaction.reply(toPayload(reply, interaction.user.id));
}

module.exports = { buildSlashCommands, registerSlashCommands, handleInteraction };
