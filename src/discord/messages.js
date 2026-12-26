// Handles chat messages in the sleep channel.
const { parseMessage } = require("../core/parse");
const { handleRequest } = require("../core/requests");
const { toMessage, react, rememberQuestion, closeQuestion } = require("./buttons");
const { COMMAND_NAMES, runCommand } = require("./commands");
const { isAdmin, resolveTarget } = require("./users");

const COMMAND = new RegExp(String.raw`^!\s*(${COMMAND_NAMES.join("|")})\b\s*(.*)$`, "is");
const NAMED_USER = /(<@!?\d+>)|\buser:\s*(\S+)/i;

async function handleMessage(message, context) {
  if (message.author.bot || message.channelId !== context.channelId) return;
  try {
    const reply = await replyTo(message, context);
    if (!reply) return;
    const remaining = await react(reply, () => message);
    if (!remaining) return;
    const sent = await message.reply(toMessage(context.db, remaining, message.author.id));
    rememberQuestion(context.db, remaining, sent.id);
    await closeQuestion(context, reply);
  } catch (error) {
    console.error("Could not handle a message:", error);
    await message.reply("Something went wrong handling that.").catch(() => {});
  }
}

// Returns null if the message isn't for the bot.
async function replyTo(message, context) {
  const label = message.content.trim();
  const nowMs = message.createdTimestamp;
  const command = label.match(COMMAND);
  const request = command ? null : parseMessage(label);
  if (!command && !request) return null;

  const named = command?.[2].match(NAMED_USER);
  const userParam = command ? (named?.[1] ?? named?.[2]) : request.userParam;
  const user = await resolveTarget(userParam, message.author, message.guild, context);
  if (!user) return { text: "❌ I couldn't find that user, or you're not the admin. Nothing was changed." };

  if (request) {
    return handleRequest(context.db, { ...request, userId: user.id, username: user.username, nowMs, label });
  }
  return runCommand(context.db, command[1].toLowerCase(), {
    user,
    requester: message.author,
    isAdmin: isAdmin(message.author, context),
    nowMs,
    label,
    arg: command[2].replace(NAMED_USER, "").trim(),
  });
}

module.exports = { handleMessage };
