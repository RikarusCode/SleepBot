// Turns a chat message into a request.
//
//   gn | gm   [time] [date] [zone] [nap] [!rating] ["note"] [@user]   (any order)
//   !7        a rating on its own
//
// Returns null when the message isn't for the bot, or { kind: "ERROR", message }
// when it is but part of it can't be understood. Nothing is silently dropped.
const { parseClock } = require("./time");
const { UTC_OFFSET, resolveZone, explainZone, isZoneAbbreviation, couldBePerson } = require("./zones");
const { extractDate, MONTHS } = require("./dates");

const GREETINGS = [
  { kind: "GN", pattern: /^(?:gn|gngn|good\s?night|good nite|night)(?![\w'’])/i },
  { kind: "GM", pattern: /^(?:gm|good\s?morning|morning)(?![\w'’])/i },
];

const CUSTOM_EMOJI = /<a?:\w+:\d+>/;
const NOTE = /"([^"]*)"/;
const MENTION = /<@!?\d+>/;
const NAMED_USER = /\buser:\s*(\S+)/i;
const RATING = /!\s*(\d+)(?:\/10)?(?![\w.:/])/;
const RATING_OR_DATE = /(?<![\d/])([1-9]|10)\s*\/\s*10(?![\d/])/; // "8/10"
const CLOCK = /(?<![\d:!/-])\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z]))?(?![\d:/-])/gi;
const CURLY_QUOTES = /[\u201C\u201D\u201E\u201F\u2033\u2036\u301D\u301E\uFF02]/g; // phones type these
const FILLER_WORDS = new Set(["at", "on", "in", "from", "the", "of", "for"]);

const error = (message) => ({ kind: "ERROR", message: `${message} Nothing was logged.` });

function parseMessage(raw) {
  const text = raw.trim().replace(CURLY_QUOTES, '"');
  const greeting = GREETINGS.find(({ pattern }) => pattern.test(text));
  if (greeting) return parseGreeting(greeting.kind, text.replace(greeting.pattern, " "), /^g[nm]\b/i.test(text));
  if (/^!\s*\d/.test(text)) return parseLoneRating(text);
  return null;
}

function parseLoneRating(text) {
  const scanner = createScanner(text);
  scanner.take(CUSTOM_EMOJI);
  const userParam = takeUser(scanner);
  const rating = takeRating(scanner);
  if (rating == null || scanner.rest) return null; // "!5 is a lot" is just someone talking
  if (!isValidRating(rating)) return invalidRating();
  return { kind: "RATING", rating, userParam };
}

// `isShort` is true for "gn" and "gm", which are always meant for the bot.
// "good morning everyone" is just chat.
function parseGreeting(kind, text, isShort) {
  const scanner = createScanner(text);

  // Free text comes out first, so nothing inside it is read as an option.
  scanner.take(CUSTOM_EMOJI);
  const note = scanner.take(NOTE)?.[1].replace(/\s+/g, " ").trim() || null;
  const userParam = takeUser(scanner);
  const rating = takeRating(scanner);
  if (rating != null && !isValidRating(rating)) return invalidRating();

  scanner.rest = scanner.rest.replace(/[(),]/g, " ").replace(/\s+/g, " ").trim();
  const nap = Boolean(scanner.take(/\bnap\b/i));
  const offset = scanner.take(UTC_OFFSET)?.[0]; // before times, so "+5:30" isn't read as one

  const unclear = scanner.rest.match(RATING_OR_DATE);
  if (unclear) {
    const month = MONTHS[unclear[1] - 1];
    return error(`\`${unclear[0]}\` could be a rating or a date. Write \`!${unclear[1]}\` or \`${month} 10\`.`);
  }

  const { date, rest, problem } = extractDate(scanner.rest);
  if (problem) return error(problem);
  scanner.rest = rest;

  const example = kind === "GN" ? "11pm" : "7am";
  const times = scanner.rest.match(CLOCK) ?? [];
  if (times.length > 1) {
    return error("I see more than one time. Send your `gn` and `gm` separately, like `gn 11pm` then `gm 7am`.");
  }
  const clock = times.length === 1 ? parseClock(times[0]) : null;
  if (times.length === 1 && !clock) return error(`\`${times[0]}\` isn't a time I can read. Try \`${example}\`.`);
  scanner.rest = scanner.rest.replace(CLOCK, " ");

  // Whatever is left has to be a time zone.
  const leftover = meaningfulWords(scanner.rest).join(" ");
  const isPlain = !clock && !nap && !offset && rating == null && !note;
  if (leftover && isPlain && !isShort && !isZoneAbbreviation(leftover)) return null;

  const shown = leftover.replaceAll("`", "").slice(0, 80);
  if (leftover && offset) return error(`I see \`${shown}\` and \`${offset}\`. Use just one time zone.`);
  if (isPlain && couldBePerson(leftover)) {
    return error(`If \`${shown}\` is your time zone, write \`${shown} time\`.`);
  }
  const zoneText = offset ?? leftover;
  const zone = zoneText ? resolveZone(zoneText) : null;
  if (zoneText && !zone) {
    return error(explainZone(offset ?? shown) ?? `I don't understand \`${shown}\`. Notes go in "quotes". See \`!help\`.`);
  }

  if (date && !clock) return error(`Add the time too, like \`${kind.toLowerCase()} ${example} dec 20\`.`);
  return { kind, clock, date, zone, nap, rating, note, userParam };
}

// Holds the text still to be read. take() removes the first match and returns it.
function createScanner(text) {
  return {
    rest: text.trim(),
    take(pattern) {
      const match = this.rest.match(pattern);
      if (match) this.rest = this.rest.replace(pattern, " ").trim();
      return match;
    },
  };
}

function takeUser(scanner) {
  return scanner.take(MENTION)?.[0] ?? scanner.take(NAMED_USER)?.[1] ?? null;
}

function takeRating(scanner) {
  const match = scanner.take(RATING);
  return match ? Number(match[1]) : null;
}

const isValidRating = (rating) => rating >= 1 && rating <= 10;
const invalidRating = () => error("Ratings go from `!1` to `!10`.");

// Drops emoji, punctuation and words like "at", so "gn!! 🌙" and "gn at 11pm" work.
function meaningfulWords(text) {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word) && !FILLER_WORDS.has(word.toLowerCase()));
}

module.exports = { parseMessage };
