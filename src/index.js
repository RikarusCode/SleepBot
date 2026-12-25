// Starts the bot: settings, database, Discord connection, shutdown.
const { Client, Events, GatewayIntentBits } = require("discord.js");
const { loadConfig } = require("./config");
const { openDatabase } = require("./storage/database");
const { registerSlashCommands } = require("./discord/slash-commands");
const { handleInteraction } = require("./discord/interactions");
const { handleMessage } = require("./discord/messages");
const { startWeeklySummary } = require("./discord/weekly-post");

const LOGIN_TIMEOUT = 30 * 1000;

function main() {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  console.log(`Database open at ${config.dbPath}`);

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    // Notes are repeated back, so never let one ping @everyone or a role.
    allowedMentions: { parse: ["users"], repliedUser: true },
  });
  const context = { db, client, adminUserId: config.adminUserId, channelId: config.channelId };

  client.on(Events.MessageCreate, (message) => handleMessage(message, context));
  client.on(Events.InteractionCreate, (interaction) => handleInteraction(interaction, context));
  client.on(Events.Error, (error) => console.error("Discord error:", error));
  client.on(Events.Warn, (warning) => console.warn("Discord warning:", warning));
  client.on(Events.ShardDisconnect, ({ code }) => console.warn(`Disconnected from Discord (code ${code})`));
  client.on(Events.ShardReconnecting, () => console.log("Reconnecting to Discord..."));

  client.once(Events.ClientReady, async () => {
    console.log(`Bot is ready! Logged in as ${client.user.tag}`);
    await checkChannel(client, config.channelId);
    await registerSlashCommands(client, config.guildId).catch((error) =>
      console.error("Could not register slash commands:", error),
    );
    startWeeklySummary(context);
  });

  closeOnExit(client, db);
  logIn(client, config.token);
}

async function checkChannel(client, channelId) {
  try {
    const channel = await client.channels.fetch(channelId);
    console.log(`Watching #${channel.name}`);
  } catch (error) {
    console.error(`Can't see channel ${channelId}. Check SLEEP_CHANNEL_ID and the bot's permissions:`, error.message);
  }
}

// If anything goes wrong here the process exits, and the host restarts it.
async function logIn(client, token) {
  const timeout = setTimeout(() => fail("Could not connect to Discord within 30 seconds."), LOGIN_TIMEOUT);
  try {
    await client.login(token);
    clearTimeout(timeout);
  } catch (error) {
    fail("Could not log in to Discord. Check DISCORD_TOKEN and that Message Content Intent is on:", error);
  }
}

function closeOnExit(client, db) {
  process.on("unhandledRejection", (error) => console.error("Unhandled rejection:", error));
  process.on("uncaughtException", (error) => {
    db.close();
    fail("Uncaught exception:", error);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      console.log(`Received ${signal}, shutting down`);
      await client.destroy();
      db.close();
      process.exit(0);
    });
  }
}

function fail(...details) {
  console.error(...details);
  process.exit(1);
}

try {
  main();
} catch (error) {
  fail("Could not start:", error);
}
