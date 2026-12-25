// Runs conversations against an in-memory database, without Discord.
const { DateTime } = require("luxon");
const { openDatabase } = require("../src/storage/database");
const { parseMessage } = require("../src/core/parse");
const { handleRequest } = require("../src/core/requests");
const { buildCsv } = require("../src/reports/csv");

const PT = "America/Los_Angeles";
const at = (text, zone = PT) => DateTime.fromISO(text, { zone }).toMillis();

function setup() {
  const db = openDatabase(":memory:");

  // Sends a message at a given time and returns the reply, or null if it was ignored.
  const send = (when, text, userId = "1") => {
    const parsed = parseMessage(text);
    if (!parsed) return null;
    const nowMs = typeof when === "string" ? at(when) : when;
    return handleRequest(db, { ...parsed, userId, username: `user${userId}`, nowMs, label: text });
  };

  // Presses the button with this label.
  const pick = (reply, label) => {
    const choice = reply.choices.find((c) => c.label === label);
    return choice.request ? handleRequest(db, choice.request) : { text: choice.text };
  };

  // Like send, but answers 5 whenever the bot asks for a rating.
  const say = (when, text, userId) => {
    let reply = send(when, text, userId);
    while (reply?.choices?.length >= 10) reply = pick(reply, "5");
    return reply;
  };

  // Logs a finished night: night("2026-01-09T23:00", "2026-01-10T07:00")
  const night = (bed, wake, userId) => {
    say(bed, "gn", userId);
    say(wake, "gm", userId);
  };

  // The CSV as objects. Only for tests whose notes have no commas.
  const rows = () => {
    const [header, ...lines] = buildCsv(db.getCompletedSleeps()).trim().split("\n").map((line) => line.split(","));
    return lines.map((cells) => Object.fromEntries(cells.map((cell, i) => [header[i], cell])));
  };

  return { db, send, pick, say, night, rows };
}

module.exports = { PT, at, setup };
