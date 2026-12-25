// What Discord shows when someone types "/".
const { SlashCommandBuilder } = require("discord.js");

// Options shared by several commands
const text = (name, description) => (option) => option.setName(name).setDescription(description);
const number = (name, description, min, max) => (option) => {
  option.setName(name).setDescription(description).setMinValue(min);
  return max ? option.setMaxValue(max) : option;
};
const required = (build) => (option) => build(option).setRequired(true);
const rating = (description) => number("rating", description, 1, 10);
const zone = (description) => (option) => text("timezone", description)(option).setAutocomplete(true);
const nap = text("nap", "Is this a nap?");
const user = text("user", "(Admin only) Do this for someone else");
const date = text("date", "If it was another day, e.g. dec 20 or yesterday. Needs a time");
const zoneOnce = zone("Only for this sleep. Use /tz to change your default");

function defineSlashCommands() {
  const make = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description);
  return [
    make("gn", "Going to bed")
      .addStringOption(text("time", "If it wasn't just now, e.g. 11pm"))
      .addStringOption(date)
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic were you today? 1-10. Optional for naps"))
      .addStringOption(text("note", "What you were up to"))
      .addStringOption(zoneOnce)
      .addUserOption(user),
    make("gm", "Waking up")
      .addStringOption(text("time", "If it wasn't just now, e.g. 7:30am"))
      .addStringOption(date)
      .addBooleanOption(nap)
      .addIntegerOption(rating("How energetic do you feel now? 1-10. Optional for naps"))
      .addStringOption(text("note", "How you slept"))
      .addStringOption(zoneOnce)
      .addUserOption(user),
    make("rate", "Rate your latest gn or gm")
      .addIntegerOption(required(rating("Energy, 1-10")))
      .addUserOption(user),
    make("tz", "See or change your time zone")
      .addStringOption(zone("Your new default time zone"))
      .addUserOption(user),
    make("history", "See your past entries and their numbers")
      .addIntegerOption(number("count", "How many, up to 20", 1, 20))
      .addUserOption(user),
    make("delete", "Delete one of your entries")
      .addIntegerOption(required(number("number", "Its number in /history", 1)))
      .addUserOption(user),
    make("reset", "Take back the last thing you did").addUserOption(user),
    make("undo", "Reverse a delete or reset").addUserOption(user),
    make("export", "Get everyone's sleep data as a CSV in a DM"),
    make("help", "How to use SleepBot"),
  ];
}

async function registerSlashCommands(client, guildId) {
  const definitions = defineSlashCommands().map((command) => command.toJSON());
  const { commands } = client.application;
  if (!guildId) {
    await commands.set(definitions);
    return;
  }
  // Server commands update instantly. Clear global ones so nothing shows twice.
  await commands.set([]);
  await commands.set(definitions, guildId);
}

module.exports = { defineSlashCommands, registerSlashCommands };
