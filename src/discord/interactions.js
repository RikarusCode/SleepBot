// Handles slash commands, button presses and time zone suggestions.
const { MessageFlags } = require("discord.js");
const { parseClock } = require("../core/time");
const { extractDate } = require("../core/dates");
const { resolveZone, explainZone, suggestZones } = require("../core/zones");
const { handleRequest } = require("../core/requests");
const { toMessage, rememberQuestion, closeQuestion, handleButton } = require("./buttons");
const { runCommand } = require("./commands");
const { isAdmin, resolveTarget } = require("./users");

const PRIVATE_COMMANDS = new Set(["help", "history"]);

// Where each command's argument comes from. Others don't take one.
const ARGUMENTS = {
  history: (options) => options.getInteger("count"),
  delete: (options) => options.getInteger("number"),
  tz: (options) => options.getString("timezone"),
  reset: () => "last",
};

async function handleInteraction(interaction, context) {
  try {
    if (interaction.isAutocomplete()) await interaction.respond(suggestZones(interaction.options.getFocused()));
    else if (interaction.isButton()) await handleButton(interaction, context);
    else if (interaction.isChatInputCommand()) await handleSlashCommand(interaction, context);
  } catch (error) {
    console.error("Could not handle an interaction:", error);
    if (!interaction.isRepliable() || interaction.replied) return;
    const text = "Something went wrong handling that.";
    const response = interaction.deferred ? interaction.editReply(text) : replyPrivately(interaction, text);
    await response.catch(() => {});
  }
}

async function handleSlashCommand(interaction, context) {
  const { commandName, options, user: requester, createdTimestamp: nowMs } = interaction;
  if (interaction.channelId !== context.channelId) {
    return replyPrivately(interaction, `Please use me in <#${context.channelId}>.`);
  }
  const user = await resolveTarget(options.getUser("user")?.id, requester, interaction.guild, context);
  if (!user) return replyPrivately(interaction, "❌ Only the admin can do that for someone else.");

  if (["gn", "gm", "rate"].includes(commandName)) {
    const request = commandName === "rate" ? readRating(options) : readCheckin(commandName, options);
    if (request.problem) return replyPrivately(interaction, `⚠️ ${request.problem} Nothing was logged.`);
    const reply = handleRequest(context.db, { ...request, userId: user.id, username: user.username, nowMs, isFull: true });
    await interaction.reply(toMessage(context.db, reply, requester.id));
    if (reply.asking) rememberQuestion(context.db, reply, (await interaction.fetchReply()).id);
    await closeQuestion(context, reply);
    return;
  }

  // The export can take longer than the 3 seconds Discord allows for a reply.
  const isExport = commandName === "export";
  if (isExport) await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const arg = String(ARGUMENTS[commandName]?.(options) ?? "");
  const { text } = await runCommand(context.db, commandName, {
    user,
    requester,
    isAdmin: isAdmin(requester, context),
    nowMs,
    label: `/${commandName} ${arg}`.trim(),
    arg,
  });
  if (isExport) return interaction.editReply(text);
  return PRIVATE_COMMANDS.has(commandName) ? replyPrivately(interaction, text) : interaction.reply(text);
}

const replyPrivately = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

// ---------- reading options ----------
// These return a request for core/requests.js, or { problem }.

function readRating(options) {
  const rating = options.getInteger("rating");
  return { kind: "RATING", rating, label: `/rate ${rating}` };
}

function readCheckin(commandName, options) {
  const timeText = options.getString("time");
  const dateText = options.getString("date");
  const zoneText = options.getString("timezone");

  const zone = zoneText ? resolveZone(zoneText) : null;
  if (zoneText && !zone) {
    return { problem: explainZone(zoneText) ?? `I don't know the time zone "${zoneText}". Pick one from the list.` };
  }

  const clock = timeText ? parseClock(timeText.replace(/[()]/g, "")) : null;
  if (timeText && !clock) return { problem: `I couldn't read "${timeText}" as a time. Try 11pm or 7:30am.` };

  if (dateText && !clock) return { problem: "Add the time as well as the date." };
  const { date, problem } = dateText ? readDate(dateText) : { date: null };
  if (problem) return { problem };

  const given = options.data.filter(({ name }) => name !== "user").map(({ name, value }) => `${name}:${value}`);
  return {
    kind: commandName.toUpperCase(),
    clock,
    date,
    zone,
    nap: options.getBoolean("nap") ?? false,
    rating: options.getInteger("rating"),
    note: options.getString("note")?.replace(/\s+/g, " ").trim() || null,
    label: `/${[commandName, ...given].join(" ")}`,
  };
}

function readDate(text) {
  const { date, rest, problem } = extractDate(text.replaceAll(",", " ").trim());
  if (problem) return { problem };
  const isFullyRead = date && !rest.replace(/\b(?:on|the)\b/gi, "").trim();
  return isFullyRead ? { date } : { problem: `I couldn't read "${text}" as a date. Try dec 20.` };
}

module.exports = { handleInteraction };
