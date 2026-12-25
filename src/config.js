// Settings from environment variables, or from a .env file when running locally.
const { existsSync } = require("node:fs");

function loadConfig() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  return {
    token: required("DISCORD_TOKEN"),
    channelId: required("SLEEP_CHANNEL_ID"),
    dbPath: process.env.DB_PATH || "./sleep.sqlite",
    adminUserId: process.env.ADMIN_USER_ID || null,
    guildId: process.env.GUILD_ID || null,
  };
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Set it in your host's environment variables or in .env.`);
  return value;
}

module.exports = { loadConfig };
