// Entry point for everything that logs sleep. Nothing in core/ knows about
// Discord: a request goes in and a reply comes out.
//
// Request: { kind, userId, username, nowMs, label, ...what was asked for }
//   `label` is what the user sent, shown again by reset and undo.
//   `isFull` asks for every detail in the reply, not just the time.
//
// Reply: { text } or, when the bot has a question, { text, choices }
//   Each choice has a label and either the request to run next or a final text.
//   Choices are stored in the database, so they must stay plain JSON.
//   A rating question also has `question`, its text without the rest of the
//   reply, and `asking`, the user it's for.
//   `reaction` is an emoji that can stand in for everything but the question.
//   `answered` is { messageId, text }: an earlier question that is now settled.
const { handleGoodNight, handleGoodMorning } = require("./checkin");
const { handleRating, handleSkip } = require("./ratings");

const HANDLERS = {
  GN: handleGoodNight,
  GM: handleGoodMorning,
  RATING: handleRating,
  SKIP: handleSkip,
  ERROR: (_db, { message }) => ({ text: `⚠️ ${message}` }),
};

function handleRequest(db, request) {
  db.saveUser(request.userId, request.username);
  return HANDLERS[request.kind](db, request);
}

module.exports = { handleRequest };
