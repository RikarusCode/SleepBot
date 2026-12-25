const test = require("node:test");
const assert = require("node:assert/strict");
const { ABBREVIATIONS, REGIONS, CITIES, NAMES_OF_PEOPLE } = require("../src/core/places");
const { resolveZone, explainZone, suggestZones } = require("../src/core/zones");
const { timeZone } = require("../src/core/entries");
const { parseMessage } = require("../src/core/parse");
const { at, setup } = require("./helpers");

const check = (expected) => {
  for (const [text, zone] of Object.entries(expected)) assert.equal(resolveZone(text), zone, text);
};

test("cities, countries, states and abbreviations", () => {
  check({
    Austin: "America/Chicago",
    "Austin, TX": "America/Chicago",
    "hartford ct": "America/New_York", // here CT is Connecticut
    "Washington, D.C.": "America/New_York",
    "são paulo": "America/Sao_Paulo",
    "St. John's": "America/St_Johns",
    Japan: "Asia/Tokyo",
    UK: "Europe/London",
    "isle of man": "Europe/Isle_of_Man",
    California: "America/Los_Angeles",
    Arizona: "America/Phoenix",
    JST: "Asia/Tokyo",
    "asia/calcutta": "Asia/Kolkata",
    "paris texas": null,
  });
});

test("names with more than one time zone are never guessed", () => {
  for (const text of ["Canada", "Texas", "USA", "Georgia", "IST", "Portland", "Birmingham"]) {
    assert.equal(resolveZone(text), null, text);
    assert.match(explainZone(text), /more than one time zone, like `/, text);
  }
  assert.match(parseMessage("gn 11pm canada").message, /more than one/);
  check({ "portland oregon": "America/Los_Angeles", "Birmingham UK": "Europe/London", "Birmingham, AL": "America/Chicago" });
});

test("UTC offsets", () => {
  check({
    "UTC+5:30": "UTC+5:30", "gmt-3": "UTC-3", "utc +0530": "UTC+5:30", "+8": "UTC+8", "-3:30": "UTC-3:30",
    "UTC+0": "UTC", "UTC+14": "UTC+14", "UTC+15": null, "UTC-13": null, "UTC+5:20": null, "UTC+5:75": null,
  });
  assert.deepEqual(parseMessage("gn 11pm utc+5:30 dec 20 !7"), parseMessage("gn UTC+5:30 !7 dec 20 11pm"));
  assert.match(parseMessage("gn 11pm utc+20").message, /UTC-12/);
  assert.match(parseMessage("gn 11pm utc+2 ET").message, /just one time zone/);

  const { db, say, rows } = setup();
  db.saveUser("1", "user1");
  assert.match(timeZone(db, { user: { id: "1" }, arg: "+5:30" }).text, /UTC\+5:30.*daylight saving/s);
  assert.match(say(at("2026-01-10T09:00", "UTC"), "gn 11pm").text, /Fri Jan 9, 11:00 PM UTC\+5:30/);
  say(at("2026-01-10T09:01", "UTC"), "gm 7am");
  const [row] = rows();
  assert.deepEqual([row.bed_time_local, row.bed_time_utc, row.bed_timezone], ["2026-01-09 23:00:00", "2026-01-09T17:30:00Z", "UTC+5:30"]);
});

test("saying goodnight to a friend isn't a time zone", () => {
  assert.match(parseMessage("gn austin").message, /write `austin time`/);
  assert.equal(parseMessage("gn austin time").zone, "America/Chicago");
  assert.equal(parseMessage("gn 11pm austin").zone, "America/Chicago");
  assert.equal(parseMessage("good morning austin"), null);
});

test("suggestions put the best match first and offer each zone once", () => {
  assert.deepEqual(suggestZones("austi")[0], { name: "Austin (CT)", value: "America/Chicago" });
  assert.deepEqual(suggestZones("utc-3"), [{ name: "UTC-3", value: "UTC-3" }]);
  assert.equal(suggestZones("america/chi")[0].value, "America/Chicago");
  const values = suggestZones("a").map(({ value }) => value);
  assert.equal(new Set(values).size, values.length);
  assert.ok(values.length <= 25);
});

test("every name in the place list can be read", () => {
  for (const table of [ABBREVIATIONS, REGIONS, CITIES]) {
    for (const [zone, names] of Object.entries(table)) {
      assert.equal(resolveZone(zone), zone);
      for (const name of names.split(", ")) assert.ok(resolveZone(name) || explainZone(name), name);
    }
  }
  for (const name of NAMES_OF_PEOPLE.split(", ")) assert.ok(resolveZone(name) || explainZone(name), name);
});
