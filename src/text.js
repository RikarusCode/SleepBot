// src/text.js
// Handles normal chat messages in the sleep channel.
const { parseMessage } = require("./parse");
const { handleRequest, handleZone } = require("./checkin");
const { HELP, toPayload, resetLast, undoReset, sendExport, resolveTarget } = require("./commands");

const NOT_ALLOWED = "❌ I couldn't find that user, or you're not the admin. Nothing was changed.";

async function handleMessage(message, { db, client, adminUserId }) {
  const raw = message.content.trim();
  const say = (content) => message.reply(typeof content === "string" ? { content } : content);
  const target = (param) => resolveTarget(param, message.author, message.guild, client, adminUserId);

  const command = raw.match(/^!\s*(help|export|reset|undo|tz|timezone)\b\s*(.*)$/is);
  if (command) {
    const name = command[1].toLowerCase();
    const mention = command[2].match(/<@!?\d+>|\buser:\s*(\S+)/i);
    const arg = command[2].replace(mention?.[0] ?? "", "").trim();
    const who = await target(mention && (mention[1] || mention[0]));
    if (!who) return say(NOT_ALLOWED);

    if (name === "help") return say(HELP);
    if (name === "export") return say(await sendExport(message.author, db));
    if (name === "undo") return say(undoReset(db, who.id));
    if (name === "tz" || name === "timezone") {
      db.seeUser(who.id, who.username);
      return say(handleZone(db, who.id, arg).text);
    }
    if (arg.toLowerCase() === "last") return say(resetLast(db, who.id));
    if (arg.toLowerCase() === "all") {
      if (!adminUserId || message.author.id !== adminUserId) return say("❌ Only the admin can do that.");
      if (mention) return say("`!reset all` wipes everyone, so it doesn't take a user. Nothing was changed.");
      db.wipeAll();
      return say("♻️ Wiped all logged sleep.");
    }
    return say("Use `!reset last` to remove your latest entry.");
  }

  const parsed = parseMessage(raw);
  if (!parsed) return;
  const who = await target(parsed.userParam);
  if (!who) return say(NOT_ALLOWED);

  const reply = handleRequest(db, {
    ...parsed,
    userId: who.id,
    username: who.username,
    nowMs: message.createdTimestamp,
    label: raw,
  });
  await say(toPayload(reply, message.author.id));
}

module.exports = { handleMessage };
