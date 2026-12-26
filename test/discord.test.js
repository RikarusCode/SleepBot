const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");
const { HELP } = require("../src/discord/commands");
const { handleInteraction } = require("../src/discord/interactions");
const { handleMessage } = require("../src/discord/messages");
const { defineSlashCommands } = require("../src/discord/slash-commands");
const { postIfDue } = require("../src/discord/weekly-post");
const { PT, at, setup } = require("./helpers");

// Stand-ins for Discord's objects.
let edits = []; // changes to messages the bot sent earlier
let lastId = 0;
const nextId = () => String(++lastId);
const channel = {
  messages: {
    delete: async (id) => edits.push({ id, deleted: true }),
    edit: async (id, { content, components }) => edits.push({ id, content, buttons: components.length }),
  },
};
const context = (db) => ({
  db,
  adminUserId: "99",
  channelId: "c",
  client: { users: { fetch: async (id) => ({ id, username: `user${id}` }) }, channels: { fetch: async () => channel } },
});

// Sends a chat message and returns everything the bot sent back.
async function chat(db, userId, content, nowMs = Date.now(), overrides = {}) {
  const out = [];
  const message = {
    content,
    channelId: "c",
    createdTimestamp: nowMs,
    guild: null,
    author: { id: userId, username: `user${userId}`, send: async (m) => out.push(m) },
    reply: async (m) => { const sent = { ...m, id: nextId() }; out.push(sent); return sent; },
    react: async (emoji) => out.push({ emoji }),
    ...overrides,
  };
  await handleMessage(message, context(db));
  return out;
}

// Presses a button and returns what the bot did with it.
async function press(db, userId, customId, canReact = true, id = nextId()) {
  const out = {};
  const interaction = {
    customId,
    user: { id: userId },
    isAutocomplete: () => false,
    isButton: () => true,
    reply: async (m) => { out.reply = m; },
    update: async (m) => { out.update = m; },
    deferUpdate: async () => {},
    editReply: async (m) => { out.update = m; },
    deleteReply: async () => { out.deleted = true; },
    message: {
      id,
      fetchReference: async () => {
        if (!canReact) throw new Error("Unknown message");
        return { react: async (emoji) => { out.emoji = emoji; } };
      },
    },
  };
  await handleInteraction(interaction, context(db));
  return out;
}

// Runs a slash command and returns the public reply.
async function slash(db, commandName, opts, when) {
  let out;
  const get = (key) => opts[key] ?? null;
  await handleInteraction({
    commandName, channelId: "c", user: { id: "1", username: "user1" }, guild: null, createdTimestamp: at(when),
    isAutocomplete: () => false, isButton: () => false, isChatInputCommand: () => true,
    options: { getString: get, getInteger: get, getBoolean: get, getUser: get, data: [] },
    reply: async (m) => { out = { ...m, id: nextId() }; },
    fetchReply: async () => out,
  }, context(db));
  return out;
}

test("text commands and admin targeting", async () => {
  const { db } = setup();
  await chat(db, "99", "gn <@7> !7");
  assert.equal(db.getOpenSleep("7").evening_rating, 7);
  assert.match((await chat(db, "1", "gn <@7>"))[0].content, /not the admin/);
  assert.match((await chat(db, "99", "!reset last <@7>"))[0].content, /Took back/);
  assert.equal(db.getOpenSleep("7"), null);
  assert.match((await chat(db, "99", "!undo <@7>"))[0].content, /Reversed/);
  await chat(db, "1", "!tz CT");
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.match((await chat(db, "1", "!reset all"))[0].content, /Only the admin/);
  await chat(db, "1", "gn 1am 3 days ago !5");
  await chat(db, "1", "gm 2am 3 days ago !5");
  assert.match((await chat(db, "1", "!history"))[0].content, /1h/);
  assert.match((await chat(db, "1", "!delete 999"))[0].content, /no entry/);
  await chat(db, "5", "gn !5");
  await chat(db, "5", `gm ${DateTime.now().setZone(PT).plus({ hours: 3 }).toFormat("h:mma yyyy-MM-dd")}`);
  const [dm, note] = await chat(db, "1", "!export");
  assert.match(dm.content, /^1 completed.*1 still in the future/);
  assert.equal(dm.files[0].name, "sleep.csv");
  assert.match(note.content, /DM/);
  await chat(db, "99", "!reset all");
  assert.equal(db.getOpenSleep("7"), null);
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.ok(HELP.length < 2000);
});

test("am/pm buttons only work once, for the person asked", async () => {
  const { db } = setup();
  const [{ components }] = await chat(db, "1", "gn 8:54 !5", at("2026-01-10T12:00"));
  const customId = components[0].toJSON().components[1].custom_id;
  assert.match((await press(db, "2", customId)).reply.content, /Only the person/);
  assert.deepEqual(await press(db, "1", customId), { emoji: "🌙", deleted: true });
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-09T20:54"));
  assert.match((await press(db, "1", customId)).update.content, /no longer work/);
});

test("rating buttons are laid out in rows Discord accepts", async () => {
  const { db } = setup();
  const [, { components }] = await chat(db, "1", "gn");
  assert.deepEqual(components.map((r) => r.toJSON().components.length), [5, 5]);
});

test("slash command replies stay full after a rating button", async () => {
  const { db } = setup();
  const tap = async ({ components }, n) => (await press(db, "1", components[n > 5 ? 1 : 0].toJSON().components[(n - 1) % 5].custom_id)).update;

  const night = await slash(db, "gn", { note: "long day" }, "2026-01-09T23:00");
  assert.match(night.content, /^🌙 In bed: \*\*Fri Jan 9, 11:00 PM PT\*\* · "long day"\n/);
  assert.equal((await tap(night, 7)).content, '🌙 In bed: **Fri Jan 9, 11:00 PM PT** · 7/10 · "long day"');
  const morning = await slash(db, "gm", { note: "ok" }, "2026-01-10T07:00");
  assert.match((await tap(morning, 4)).content, /^☀️ Slept: .*PT, \*\*8h\*\* · evening 7\/10 · morning 4\/10 · "ok"$/);

  // The am/pm question and last night's reminder keep it too.
  const which = await slash(db, "gn", { time: "11:00" }, "2026-01-11T01:00");
  await tap(which, 2);
  const reminder = await slash(db, "gm", {}, "2026-01-11T07:00");
  const next = await tap(reminder, 3);
  assert.match(next.content, /^☀️ Slept: .*evening 3\/10/);
  assert.match((await tap(next, 9)).content, /morning 9\/10$/);
});

test("a typed gn only gets a reaction, and its questions go away once answered", async () => {
  const { db } = setup();
  const idOf = ({ components }, n) => components[0].toJSON().components[n - 1].custom_id;
  assert.deepEqual(await chat(db, "1", "gn !5", at("2026-01-09T23:00")), [{ emoji: "🌙" }]);
  assert.match((await chat(db, "1", "gm !5", at("2026-01-10T07:00")))[0].content, /^☀️ 11:00 PM → 7:00 AM, \*\*8h\*\*$/);
  assert.deepEqual(await chat(db, "1", "gn nap", at("2026-01-10T13:00")), [{ emoji: "😴" }]);
  await chat(db, "1", "gm", at("2026-01-10T14:00"));

  const [moon, rating] = await chat(db, "1", "gn", at("2026-01-10T23:00"));
  assert.deepEqual(moon, { emoji: "🌙" });
  assert.match(rating.content, /^\*\*How energetic were you today/);
  assert.deepEqual(await press(db, "1", idOf(rating, 4)), { emoji: "🌙", deleted: true });
  assert.equal(db.getOpenSleep("1").evening_rating, 4);

  // Am/pm first, then the rating, in the same message.
  const [which] = await chat(db, "2", "gn 8:54", at("2026-01-10T12:00"));
  const next = await press(db, "2", idOf(which, 1));
  assert.equal(next.emoji, "🌙");
  assert.match(next.update.content, /^\*\*How energetic/);

  // Without permission to react, or if the gn was deleted, it replies as text.
  const react = async () => { throw new Error("Missing Permissions"); };
  const [text] = await chat(db, "3", "gn", at("2026-01-10T23:00"), { react });
  assert.match(text.content, /^🌙 11:00 PM\n\*\*How energetic/);
  assert.equal((await press(db, "3", idOf(text, 5), false)).update.content, "🌙 11:00 PM");
});

test("typing a rating removes the question too", async () => {
  const { db } = setup();
  edits = [];
  const [, asked] = await chat(db, "1", "gn", at("2026-01-09T23:00"));
  assert.match((await chat(db, "1", "!7", at("2026-01-09T23:01")))[0].content, /^✅ \*\*7\/10\*\*/);
  assert.deepEqual(edits, [{ id: asked.id, deleted: true }]);
  assert.equal(db.getOpenSleep("1").evening_rating, 7);

  // A gm's question is part of its reply, so only the question goes.
  edits = [];
  const [gm] = await chat(db, "1", "gm", at("2026-01-10T07:00"));
  await chat(db, "1", "!4", at("2026-01-10T07:01"));
  await chat(db, "1", "!5", at("2026-01-10T07:02")); // nothing left to remove
  assert.deepEqual(edits, [{ id: gm.id, content: "☀️ 11:00 PM → 7:00 AM, **8h**", buttons: 0 }]);

  // Slash commands show the rating in the log.
  edits = [];
  const night = await slash(db, "gn", { note: "hi" }, "2026-01-10T23:00");
  await chat(db, "1", "!6", at("2026-01-10T23:01"));
  assert.deepEqual(edits, [{ id: night.id, content: '🌙 In bed: **Sat Jan 10, 11:00 PM PT** · 6/10 · "hi"', buttons: 0 }]);
  await chat(db, "1", "gm !5", at("2026-01-11T07:00"));

  // Last night's reminder, then this morning's question. /rate works as well.
  await chat(db, "1", "gn", at("2026-01-11T23:00"));
  edits = [];
  const [reminder] = await chat(db, "1", "gm", at("2026-01-12T07:00"));
  const [next] = await chat(db, "1", "!3", at("2026-01-12T07:01"));
  assert.match(next.content, /^✅ .*\n.*do you feel now/);
  await slash(db, "rate", { rating: 8 }, "2026-01-12T07:02");
  assert.deepEqual(edits.map((e) => [e.id, e.content.split("\n").length, e.buttons]), [[reminder.id, 1, 0], [next.id, 1, 0]]);

  // A question reached through an am/pm button.
  edits = [];
  const [which] = await chat(db, "2", "gn 8:54", at("2026-01-10T12:00"));
  await press(db, "2", which.components[0].toJSON().components[0].custom_id, true, which.id);
  await chat(db, "2", "!7", at("2026-01-10T12:01"));
  assert.deepEqual(edits, [{ id: which.id, deleted: true }]);
});

test("slash commands are valid and follow the same rules", async () => {
  const { db } = setup();
  assert.equal(defineSlashCommands().map((c) => c.toJSON()).length, 10);
  const run = async (commandName, opts, when, userId = "1") => {
    let out;
    const get = (k) => opts[k] ?? null;
    await handleInteraction({
      commandName, channelId: "c", user: { id: userId, username: `user${userId}` }, guild: null, createdTimestamp: at(when),
      isAutocomplete: () => false, isButton: () => false, isChatInputCommand: () => true,
      options: { getString: get, getInteger: get, getBoolean: get, getUser: get, data: Object.entries(opts).map(([name, value]) => ({ name, value })) },
      fetchReply: async () => ({ id: nextId() }),
      reply: async (m) => { out = typeof m === "string" ? m : m.content; },
    }, context(db));
    return out;
  };
  assert.match(await run("gn", { time: "11pm", timezone: "ET", nap: true, note: "hi" }, "2026-01-10T12:00"), /^😴 Nap started: \*\*Fri Jan 9, 11:00 PM ET\*\* · "hi"$/);
  const nap = db.getOpenSleep("1");
  assert.deepEqual([nap.bed_ms, nap.bed_zone, nap.evening_note], [at("2026-01-09T23:00", "America/New_York"), "America/New_York", "hi"]);
  assert.match(await run("gm", {}, "2026-01-10T12:00"), /ET, \*\*16h\*\*/);
  assert.match(await run("gn", { time: "8:54" }, "2026-01-10T22:00"), /8:54 AM\*\* or/);
  assert.match(await run("gn", { time: "11pm", date: "Jan 5, 2026", rating: 5 }, "2026-01-11T09:00"), /^🌙 In bed: \*\*Mon Jan 5, 11:00 PM PT\*\* · 5\/10/);
  assert.equal(db.getLatestSleep("1").bed_ms, at("2026-01-05T23:00"));
  assert.match(await run("gm", { time: "7am", date: "the 6th", rating: 5 }, "2026-01-11T09:00"), /8h/);
  assert.match(await run("gn", { date: "jan 5" }, "2026-01-11T09:00"), /Add the time/);
  assert.match(await run("gn", { time: "11pm", date: "blah" }, "2026-01-11T09:00"), /as a date/);
  assert.match(await run("history", {}, "2026-01-11T09:00"), /2 of 2/);
  assert.match(await run("delete", { number: 2 }, "2026-01-11T09:00"), /Deleted `#2`/);
  assert.match(await run("undo", {}, "2026-01-11T09:00"), /Reversed/);
  assert.match(await run("gn", { user: { id: "7" } }, "2026-01-11T09:00"), /Only the admin/);
  assert.match(await run("reset", {}, "2026-01-11T09:00"), /Took back: `\/gm time:7am/);
});

test("buttons saved before an update keep working", async () => {
  const { db } = setup();
  await chat(db, "1", "gn !5", at("2026-01-09T23:00"));
  const base = { userId: "1", username: "user1", nowMs: at("2026-01-10T07:00") };
  // Field names as they are stored in the live database.
  const choices = [{ label: "8", request: { ...base, kind: "RATING", rating: 8, label: "!8", sleepId: 1, field: "evening_rating", older: false } }];
  db.addButtons({ key: "k", askedBy: "1", choices, expiresMs: Date.now() + 1000 });
  assert.deepEqual(await press(db, "1", "ask:k:0"), { emoji: "🌙", deleted: true });
  assert.equal(db.getSleep("1", 1).evening_rating, 8);
});

test("other channels and bots are ignored", async () => {
  const { db } = setup();
  await chat(db, "1", "gn", Date.now(), { channelId: "elsewhere" });
  await chat(db, "1", "gn", Date.now(), { author: { id: "1", bot: true } });
  assert.equal(db.getOpenSleep("1"), null);
});

test("the weekly summary is posted once, on Monday Pacific time", async () => {
  const { db } = setup();
  const posts = [];
  const client = { channels: { fetch: async () => ({ send: async (text) => posts.push(text) }) } };
  const check = (when) => postIfDue({ db, client, channelId: "c" }, DateTime.fromISO(when, { zone: PT }));
  await check("2026-01-11T23:59");
  assert.equal(posts.length, 0);
  await check("2026-01-12T00:10");
  await check("2026-01-12T01:10");
  assert.equal(posts.length, 1);
  await check("2026-01-19T00:10");
  assert.equal(posts.length, 2);
});
