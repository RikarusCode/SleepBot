// Posts the weekly summary on Mondays, Pacific time.
const { DateTime } = require("luxon");
const { HOUR, DAY } = require("../core/time");
const { DEFAULT_ZONE } = require("../core/zones");
const { buildWeeklySummary } = require("../reports/weekly-summary");

const MONDAY = 1;
const LAST_POSTED = "last_summary_date";

// Checks now and every hour, so a restart on Monday can't skip or repeat it.
function startWeeklySummary(context) {
  const check = () =>
    postIfDue(context).catch((error) => console.error("Could not post the weekly summary:", error));
  check();
  setInterval(check, HOUR);
}

async function postIfDue({ db, client, channelId }, now = DateTime.now()) {
  const local = now.setZone(DEFAULT_ZONE);
  const today = local.toISODate();
  if (local.weekday !== MONDAY || db.getState(LAST_POSTED) === today) return;

  // A little more than a week, since people can be in other time zones.
  const sleeps = db.getCompletedSleeps(now.toMillis() - 10 * DAY);
  const channel = await client.channels.fetch(channelId);
  await channel.send(buildWeeklySummary(sleeps, now.toMillis(), DEFAULT_ZONE));
  db.setState(LAST_POSTED, today);
}

module.exports = { startWeeklySummary, postIfDue };
