// src/index.js
require("dotenv").config();
const { Client, GatewayIntentBits } = require("discord.js");
const { initDb } = require("./db");
const { registerSlashCommands, handleInteraction } = require("./slash");
const { handleMessage } = require("./text");
const { buildWeeklySummary } = require("./summary");
const { DEFAULT_ZONE } = require("./time");
const { DateTime } = require("luxon");

const TOKEN = process.env.DISCORD_TOKEN;
const SLEEP_CHANNEL_ID = process.env.SLEEP_CHANNEL_ID;
const DB_PATH = process.env.DB_PATH || "./sleep.sqlite";
const ADMIN_USER_ID = process.env.ADMIN_USER_ID || null;
const GUILD_ID = process.env.GUILD_ID || null;

if (!TOKEN) {
  console.error("❌ CRITICAL: DISCORD_TOKEN missing from environment variables");
  console.error("Please set DISCORD_TOKEN in Render dashboard Environment tab");
  process.exit(1);
}
if (!SLEEP_CHANNEL_ID) {
  console.error("❌ CRITICAL: SLEEP_CHANNEL_ID missing from environment variables");
  console.error("Please set SLEEP_CHANNEL_ID in Render dashboard Environment tab");
  process.exit(1);
}

console.log("🔧 Environment check:");
console.log(`  DISCORD_TOKEN: ${TOKEN ? "✅ Set" : "❌ Missing"}`);
console.log(`  SLEEP_CHANNEL_ID: ${SLEEP_CHANNEL_ID ? "✅ Set" : "❌ Missing"}`);
console.log(`  DB_PATH: ${DB_PATH}`);
console.log(`  ADMIN_USER_ID: ${ADMIN_USER_ID || "Not set"}`);
console.log(`  GUILD_ID: ${GUILD_ID || "Not set"}`);

console.log(`💾 Initializing database at: ${DB_PATH}`);
let db;
try {
  db = initDb(DB_PATH);
  console.log("✅ Database initialized successfully");
} catch (dbError) {
  console.error("❌ Failed to initialize database:", dbError);
  console.error("Database error details:", {
    message: dbError.message,
    code: dbError.code,
    errno: dbError.errno
  });
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  // Notes are repeated back, so never let one ping @everyone or a role.
  allowedMentions: { parse: ["users"], repliedUser: true },
});

// Add error handlers for better debugging
client.on("error", (error) => {
  console.error("❌ Discord client error:", error);
  console.error("Error details:", {
    message: error.message,
    code: error.code,
    name: error.name
  });
});

client.on("warn", (warning) => {
  console.warn("⚠️ Discord client warning:", warning);
});

client.on("disconnect", (event) => {
  console.warn("⚠️ Discord client disconnected");
  console.warn("Disconnect event:", {
    code: event.code,
    reason: event.reason,
    wasClean: event.wasClean
  });
});

client.on("reconnecting", () => {
  console.log("🔄 Discord client reconnecting...");
});

// WebSocket connection events
client.on("shardDisconnect", (event, id) => {
  console.warn(`⚠️ Shard ${id} disconnected:`, {
    code: event.code,
    reason: event.reason,
    wasClean: event.wasClean
  });
});

client.on("shardError", (error, id) => {
  console.error(`❌ Shard ${id} error:`, error);
});

client.on("shardReconnecting", (id) => {
  console.log(`🔄 Shard ${id} reconnecting...`);
});

client.on("shardReady", (id) => {
  console.log(`✅ Shard ${id} ready`);
});

// Debug WebSocket connection
client.on("debug", (info) => {
  // Only log important debug info, not everything
  if (info.includes("WebSocket") || info.includes("Heartbeat") || info.includes("error")) {
    console.log(`🔍 [DEBUG] ${info}`);
  }
});

client.once("ready", async () => {
  console.log("=".repeat(50));
  console.log(`✅ Bot is ready! Logged in as ${client.user.tag}`);
  console.log(`📡 Bot ID: ${client.user.id}`);
  console.log(`👀 Watching channel: ${SLEEP_CHANNEL_ID}`);
  console.log(`💾 Database: ${DB_PATH}`);
  console.log(`🔗 Gateway: ${client.ws.gateway}`);
  console.log(`📊 Guilds: ${client.guilds.cache.size}`);
  console.log("=".repeat(50));

  // Verify channel access
  try {
    const channel = await client.channels.fetch(SLEEP_CHANNEL_ID);
    if (!channel) {
      console.error(`❌ ERROR: Channel ${SLEEP_CHANNEL_ID} not found or bot doesn't have access`);
    } else {
      console.log(`✅ Channel verified: #${channel.name} (${channel.id})`);
    }
  } catch (err) {
    console.error(`❌ ERROR: Failed to fetch channel ${SLEEP_CHANNEL_ID}:`, err.message);
  }

  // Register slash commands (keeps text commands working too)
  try {
    console.log("📝 Registering slash commands...");
    await registerSlashCommands(client, TOKEN, GUILD_ID);
    console.log("✅ Slash commands registered successfully");
  } catch (err) {
    console.error("❌ Failed to register slash commands:", err);
  }

  // Check if we should send weekly summary on startup
  try {
    await checkAndSendWeeklySummary();
  } catch (err) {
    console.error("❌ Error checking weekly summary on startup:", err);
  }

  // Check for weekly summary every hour
  setInterval(async () => {
    try {
      await checkAndSendWeeklySummary();
    } catch (err) {
      console.error("❌ Error in weekly summary interval:", err);
    }
  }, 60 * 60 * 1000); // Every hour
});

async function checkAndSendWeeklySummary() {
  try {
    const now = DateTime.now().setZone(DEFAULT_ZONE);
    const today = now.toFormat("yyyy-MM-dd");
    const dayOfWeek = now.weekday; // 1 = Monday, 7 = Sunday

    // Only send on Mondays
    if (dayOfWeek !== 1) return;

    // Check if we already sent today
    const lastSummaryDate = db.getState("last_summary_date");
    if (lastSummaryDate === today) return;

    // Generate and send summary
    const channel = await client.channels.fetch(SLEEP_CHANNEL_ID);
    if (!channel) {
      console.error("Could not fetch sleep channel for weekly summary");
      return;
    }

    const summary = buildWeeklySummary(db.completedSleeps(), now.toMillis(), DEFAULT_ZONE);
    await channel.send(summary);

    // Mark as sent
    db.setState("last_summary_date", today);
    console.log(`📊 Weekly summary sent for ${today}`);
  } catch (err) {
    console.error("Error sending weekly summary:", err);
  }
}

const context = { db, client, adminUserId: ADMIN_USER_ID, channelId: SLEEP_CHANNEL_ID };

// Slash commands, am/pm buttons and time zone suggestions
client.on("interactionCreate", async (interaction) => {
  try {
    await handleInteraction(interaction, context);
  } catch (err) {
    console.error("Error handling interaction:", err);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "Something went wrong handling that.", ephemeral: true }).catch(() => {});
    }
  }
});

client.on("messageCreate", async (message) => {
  if (message.author.bot || message.channelId !== SLEEP_CHANNEL_ID) return;
  try {
    await handleMessage(message, context);
  } catch (err) {
    console.error("Error handling message:", err);
    await message.reply("Something went wrong handling that.").catch(() => {});
  }
});

// Global error handlers
process.on("unhandledRejection", (error) => {
  console.error("❌ Unhandled promise rejection:", error);
  console.error("Rejection details:", {
    message: error.message,
    code: error.code,
    name: error.name,
    stack: error.stack?.split('\n').slice(0, 10).join('\n')
  });
  // Don't exit - let the process continue and log the error
});

process.on("uncaughtException", (error) => {
  console.error("❌ Uncaught exception:", error);
  db.close();
  process.exit(1);
});

// Clean shutdown
process.on("SIGINT", () => {
  console.log("🛑 Received SIGINT, shutting down gracefully...");
  db.close();
  client.destroy();
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("🛑 Received SIGTERM, shutting down gracefully...");
  db.close();
  client.destroy();
  process.exit(0);
});

// Start the bot
console.log("🚀 Starting Discord bot...");
console.log(`🔑 Token length: ${TOKEN ? TOKEN.length : 0} characters`);

// Validate token format (basic check)
if (!TOKEN.match(/^[A-Za-z0-9._-]+$/)) {
  console.error("❌ Invalid token format: Token contains invalid characters");
  process.exit(1);
}

// Set a timeout to detect if login hangs
const loginTimeout = setTimeout(() => {
  console.error("❌ Login timeout: Bot failed to connect within 30 seconds");
  console.error("This usually means:");
  console.error("  1. Invalid DISCORD_TOKEN");
  console.error("  2. Network connectivity issues");
  console.error("  3. Discord API is down");
  console.error("  4. Bot account is disabled or banned");
  console.error("  5. Rate limiting (try again in a few minutes)");
  process.exit(1);
}, 30000); // 30 second timeout

// Attempt WebSocket login directly (token validation happens during login)
console.log("🔌 Attempting WebSocket connection to Discord...");
client.login(TOKEN)
  .then(() => {
    clearTimeout(loginTimeout);
    console.log("✅ Login promise resolved, waiting for 'ready' event...");
  })
  .catch((error) => {
    clearTimeout(loginTimeout);
    console.error("❌ Failed to login to Discord:", error);
    console.error("Error details:", {
      message: error.message,
      code: error.code,
      name: error.name,
      stack: error.stack?.split('\n').slice(0, 10).join('\n')
    });
    console.error("\nTroubleshooting:");
    console.error("  1. Verify DISCORD_TOKEN in Render dashboard matches your bot token");
    console.error("  2. Check Discord Developer Portal: https://discord.com/developers/applications");
    console.error("  3. Ensure bot is not disabled or banned");
    console.error("  4. Try regenerating the token");
    console.error("  5. Check Render network/firewall settings");
    process.exit(1);
  });
