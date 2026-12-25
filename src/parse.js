// src/parse.js
// Turns a chat message into a plain description of what was asked for.
//
//   gn | gm   [time] [date] [zone] [nap] [!rating] ["note"] [@user]   (any order)
//   !5        rate your latest gn or gm
//
// Returns null when the message isn't for the bot, or { kind: "ERROR", message }
// when it is but part of it can't be understood. Nothing is silently dropped.
const { parseClock, resolveZone, isZoneWord } = require("./time");
const { extractDate } = require("./dates");

const COMMANDS = [
  { kind: "GN", pattern: /^(?:gn|gngn|good\s?night|good nite|night)(?![\w'’])/i },
  { kind: "GM", pattern: /^(?:gm|good\s?morning|morning)(?![\w'’])/i },
];

const CLOCK = /(?<![\d:!/-])\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z]))?(?![\d:/-])/gi;
const FILLER = new Set(["at", "on", "in", "from", "the", "of", "for"]);

function error(message) {
  return { kind: "ERROR", message: `${message} Nothing was logged.` };
}

function normalizeQuotes(text) {
  return text.replace(/[\u201C\u201D\u201E\u201F\u2033\u2036\u301D\u301E\uFF02]/g, '"');
}

function parseMessage(raw) {
  let rest = normalizeQuotes(raw.trim());

  const take = (pattern) => {
    const m = rest.match(pattern);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.trim();
    return m;
  };

  const command = COMMANDS.find((c) => c.pattern.test(rest));
  if (!command && !/^!\s*\d+/.test(rest)) return null;
  if (command) take(command.pattern);

  // Pull out the pieces that can hold free text first.
  take(/<a?:\w+:\d+>/); // custom Discord emoji
  const note = take(/"([^"]*)"/)?.[1].replace(/\s+/g, " ").trim() || null;
  const userParam = take(/<@!?\d+>/)?.[0] || take(/\buser:\s*(\S+)/i)?.[1] || null;

  const ratingText = take(/!\s*(\d+)(?:\/10)?(?![\w.:/])/)?.[1];
  const rating = ratingText == null ? null : Number(ratingText);

  if (!command) {
    // "!5 is a lot" is just someone talking.
    if (rating == null || rest || note) return null;
    if (rating < 1 || rating > 10) return error("Ratings go from `!1` to `!10`.");
    return { kind: "RATING", rating, userParam };
  }
  if (rating != null && (rating < 1 || rating > 10)) return error("Ratings go from `!1` to `!10`.");

  // Parentheses and commas are optional everywhere.
  rest = rest.replace(/[(),]/g, " ").replace(/\s+/g, " ").trim();
  const nap = Boolean(take(/\bnap\b/i));

  const score = rest.match(/(?<![\d/])([1-9]|10)\s*\/\s*10(?![\d/])/);
  if (score) {
    const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct"][score[1] - 1];
    return error(`\`${score[0]}\` could be a rating or a date. Write \`!${score[1]}\` or \`${month} 10\`.`);
  }

  const found = extractDate(rest);
  if (found.problem) return error(found.problem);
  const { date } = found;
  rest = found.rest;

  const times = [...rest.matchAll(CLOCK)];
  const example = command.kind === "GN" ? "11pm" : "7am";
  if (times.length > 1) return error(`I see more than one time. Send your \`gn\` and \`gm\` separately, like \`gn 11pm\` then \`gm 7am\`.`);
  let clock = null;
  if (times.length === 1) {
    const [{ 0: text, index }] = times;
    clock = parseClock(text);
    if (!clock) return error(`\`${text}\` isn't a time I can read. Try \`${example}\`.`);
    rest = `${rest.slice(0, index)} ${rest.slice(index + text.length)}`;
  }

  // Whatever is left has to be a time zone. "gn!!" and "gn 🌙" are fine.
  const words = rest.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w) && !FILLER.has(w.toLowerCase()));
  const zone = words.length ? resolveZone(words.join(" ")) : null;

  // "good morning everyone" is chat. "gn 11pm everyone" was meant for the bot.
  const greeting = !/^(gn|gm)\b/i.test(raw.trim()) && !clock && !nap && rating == null && !note;
  if (words.length && !zone) {
    if (greeting) return null;
    return error(`I don't understand \`${words.join(" ").replace(/`/g, "").slice(0, 80)}\`. Notes go in "quotes". See \`!help\`.`);
  }
  if (greeting && zone && !isZoneWord(words.join(" "))) return null; // "good morning chicago"

  if (date && !clock) return error(`Add the time too, like \`${command.kind.toLowerCase()} ${example} dec 20\`.`);
  if (command.kind === "GM" && nap) {
    return error("Naps are marked at the start: send `gn nap`, then a normal `gm`.");
  }

  return { kind: command.kind, clock, date, zone, nap, rating, note, userParam };
}

module.exports = { parseMessage };
