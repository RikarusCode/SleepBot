// src/parse.js
// Turns a chat message into a plain description of what was asked for.
//
//   gn | gm     [time] [zone] [nap] [!rating] ["note"] [@user]   (any order)
//   slept       11pm - 7am  + the same extras
//   !5          rate your latest gn or gm
//
// Returns null when the message isn't for the bot, or { kind: "ERROR", message }
// when it is but part of it can't be understood. Nothing is silently dropped.
const { parseClock, resolveZone } = require("./time");

const COMMANDS = [
  { kind: "GN", pattern: /^(?:gn|gngn|good\s?night|good nite|night)(?![\w'’])/i },
  { kind: "GM", pattern: /^(?:gm|good\s?morning|morning)(?![\w'’])/i },
  { kind: "SLEPT", pattern: /^slept(?![\w'’])/i },
];

const CLOCK = String.raw`\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z]))?`;
const RANGE = new RegExp(String.raw`(?<![\d:])(${CLOCK})\s*(?:-|–|—|\bto\b)\s*(${CLOCK})(?![\d:])`, "i");
const SINGLE = new RegExp(String.raw`(?<![\d:!])(${CLOCK})(?![\d:])`, "gi");

function error(message) {
  return { kind: "ERROR", message: `${message} Nothing was logged.` };
}

function normalizeQuotes(text) {
  return text.replace(/[\u201C\u201D\u201E\u201F\u2033\u2036\u301D\u301E\uFF02]/g, '"');
}

function parseMessage(raw) {
  let rest = normalizeQuotes(raw.trim());

  // Pull out the pieces that can hold free text first.
  const take = (pattern) => {
    const m = rest.match(pattern);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.trim();
    return m;
  };

  const command = COMMANDS.find((c) => c.pattern.test(rest));
  const isRating = /^!\s*\d+(?:\s|$)/.test(rest);
  if (!command && !isRating) return null;
  if (command) take(command.pattern);

  take(/<a?:\w+:\d+>/); // custom Discord emoji
  const note = take(/"([^"]*)"/)?.[1].replace(/\s+/g, " ").trim() || null;
  const userParam = take(/<@!?\d+>/)?.[0] || take(/\buser:\s*(\S+)/i)?.[1] || null;

  const ratingText = take(/!\s*(\d+)(?![\w.:])/)?.[1];
  const rating = ratingText == null ? null : Number(ratingText);
  if (rating != null && (rating < 1 || rating > 10)) return error("Ratings go from `!1` to `!10`.");

  if (!command) {
    // "!5 is a lot" is just someone talking.
    if (rest || note) return null;
    return { kind: "RATING", rating, userParam };
  }

  // Parentheses around times are optional.
  rest = rest.replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  const nap = Boolean(take(/\bnap\b/i));
  const result = { kind: command.kind, nap, rating, note, userParam, zone: null };

  if (command.kind === "SLEPT") {
    const range = take(RANGE);
    if (!range) return error("Tell me both times, like `slept 11pm - 7am`.");
    result.bedClock = parseClock(range[1]);
    result.wakeClock = parseClock(range[2]);
    if (!result.bedClock || !result.wakeClock) return error("I couldn't read those times. Try `slept 11pm - 7am`.");
    if (result.bedClock.ambiguous || result.wakeClock.ambiguous) {
      return error("Both times need am or pm, like `slept 11pm - 7am`.");
    }
  } else {
    const times = [...rest.matchAll(SINGLE)];
    if (times.length > 1) return error("I see more than one time. To log a whole night use `slept 11pm - 7am`.");
    const example = command.kind === "GN" ? "11pm" : "7am";
    if (times.length === 1) {
      const [{ 0: text, index }] = times;
      const clock = parseClock(text);
      if (!clock) return error(`\`${text}\` isn't a time I can read. Try \`${example}\`.`);
      result.clock = clock;
      rest = `${rest.slice(0, index)} ${rest.slice(index + text.length)}`.trim();
    }
  }

  if (command.kind === "GM" && nap) {
    return error("Naps are marked at the start: send `gn nap`, then a normal `gm`.");
  }

  const leftovers = [];
  for (const word of rest.split(/\s+/)) {
    if (!/[\p{L}\p{N}]/u.test(word)) continue; // "gn!!" and "gn 🌙" are fine
    const zone = resolveZone(word);
    if (zone && !result.zone) result.zone = zone;
    else leftovers.push(word);
  }

  if (leftovers.length > 0) {
    // "good morning everyone" is chat. "gn 11pm everyone" was meant for the bot.
    const short = /^(gn|gm)\b/i.test(raw.trim());
    const usedOptions = result.clock || result.bedClock || result.zone || nap || rating != null || note;
    if (!short && !usedOptions) return null;
    return error(`I don't understand \`${leftovers.join(" ").replace(/`/g, "").slice(0, 80)}\`. Notes go in "quotes". See \`!help\`.`);
  }

  return result;
}

module.exports = { parseMessage };
