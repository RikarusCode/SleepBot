# SleepBot 💤

A Discord bot for tracking sleep with friends. Say `gn` when you go to bed and `gm` when you wake up.

## Using it

| Send | What it does |
|---|---|
| `gn` / `gm` | Going to bed / waking up, right now |
| `gn 11pm` / `gm 7:30am` | Same, if you forgot to say it at the time |
| `gn 11pm dec 20` / `gm 7am dec 21` | Same, for another day |
| `gn nap` | Start a nap. End it with a normal `gm` |
| `!7` | Rate your energy (1-10) for your latest `gn` or `gm` |
| `!history` | See your last 10 entries and their numbers. `!history 20` shows more |
| `!delete 12` | Delete entry 12. Entries are numbered from your oldest, so newer ones move down a number |
| `!reset last` | Take back the last thing you did. Repeat to go further back |
| `!undo` | Reverse a delete or reset |
| `!tz central` | Set your time zone. `!tz` shows it |
| `!export` | Get everyone's data as a CSV in a DM |
| `!help` | Show the commands |

Add extras to `gn` or `gm` in any order:

```
gn 11pm ET !7 "long day"
```

- `!7` is an energy rating
- `"long day"` is a note
- `ET` is a time zone for this sleep only

Everything also works as a slash command: `/gn`, `/gm`, `/rate`, `/history`, `/delete`, `/reset`, `/undo`, `/tz`, `/export`, `/help`.

## The rules

The bot never guesses. A typed `gn` just gets a 🌙 reaction (😴 for a nap). If the bot has to ask something, like your rating, the question disappears once you answer it, by button or by typing `!7`. A typed `gm` gets a short reply, like `☀️ 11:00 PM → 7:30 AM, 8h 30m`. Slash commands get a full one with the date, time zone, ratings and note, since there is no message to look back at. `!history` shows everything too.

1. **Times need am or pm**, unless they are clearly 24-hour (`21:15`, `0:30`). If it's missing, the bot asks with two buttons.
2. **Without a date, a time means the last time it was that time.** If it's also coming up within an hour, the bot asks which day you mean.
3. **Everything saves right away, rated or not.** For nights, the bot then asks for an energy rating with buttons from 1 to 10. If `gn` wasn't rated, the next `gm` asks about it once more. For anything over 24 hours ago, ratings are optional and there are no reminders.
4. **Only one `gn` can be open.** A second one asks before replacing it.
5. **A rating on its own answers the bot's last question,** or else goes to your latest `gn` or `gm`.
6. **Sleeps can't overlap or last more than 24 hours.** The bot refuses and says why.

Buttons work for a week, even if the bot restarts.

A `gn` that never got a `gm` is left out of stats and the CSV until you finish it.

### Dates

These all work: `dec 20`, `20th of December`, `12/20`, `12/20/2026`, `2026-12-20`, `the 20th`, `monday`, `last monday`, `yesterday`, `last night`, `3 days ago`, `a week ago`.

- A date needs a time with it, and means the calendar day of that time: `gn 1am dec 21` is early on the 21st.
- Numeric dates are month first. Without a year, it's the nearest such date.
- To log ahead of time, use `today`, `tonight`, `tomorrow` or an exact date, up to 48 hours ahead: `gn 11pm today`, then `gm 7am tomorrow`. Weekday names always mean the last one.
- `gm` with a date finishes your latest unfinished `gn` from the 24 hours before it.
- To fill in several days, send a `gn` and a `gm` for each. This doesn't affect a `gn` that's open now.
- `8/10` could be a rating or a date, so the bot asks you to write `!8` or `aug 10`.

### Time zones

Everyone starts on Pacific time. `!tz` changes your default for new entries. A zone on a message (`gn ET`) applies to that sleep only, including its `gm`.

These all work:

- **US zones:** `CT`, `CST`, `central`, `Central Time`, `US Central`. PST and PDT both mean Pacific time.
- **Cities:** `Chicago`, `Austin`, `Austin TX`, `Mumbai`, `São Paulo`
- **Countries, states and provinces:** `Japan`, `UK`, `California`, `Ontario`
- **Other abbreviations:** `JST`, `CET`, `AEST`
- **Offsets:** `UTC+5:30`, `GMT-3`. With `!tz`, `+5:30` is enough.
- **Official names:** `America/Chicago`

Daylight saving is handled for you, except with offsets, which never change.

If a name could mean more than one time zone, like `Canada`, `Portland` or `IST`, the bot asks for something more exact. `gn austin` could be said to a friend, so when a place is also a person's name and there's nothing else in the message, write `gn austin time`.

To add a place, edit `src/core/places.js`.

### Naps

Naps add to that day's total sleep. They don't count as the longest or shortest sleep, and the bot never asks for ratings, though you can add them. `gm nap` works too. If the `gn` wasn't marked as a nap, the bot asks which it was.

## The CSV

One row per completed sleep or nap, oldest first. Empty cells mean no data. Sleep logged ahead of time appears once its wake time has passed.

| Column | Meaning |
|---|---|
| `sleep_id` | Unique number for the row. Not the same as the numbers in `!history` |
| `user_id`, `username` | Who. Group by `user_id`, since usernames can change |
| `type` | `sleep` or `nap` |
| `wake_date`, `wake_weekday` | The local day you woke up. Group by this for daily totals |
| `bed_time_local`, `bed_timezone` | Clock time where you were, and the zone |
| `wake_time_local`, `wake_timezone` | Same for waking up. Differs from the bed zone if you travelled |
| `bed_time_utc`, `wake_time_utc` | The exact moments, for comparing people across zones |
| `duration_minutes` | Real time asleep, correct across zones and daylight saving |
| `bed_hour_from_midnight` | Local bedtime as a number from -12 to 12: 11 PM is `-1`, 1:30 AM is `1.5`. Safe to average |
| `wake_hour` | Local wake time as a number: 7:30 AM is `7.5` |
| `evening_energy`, `morning_energy` | Ratings from 1 to 10. Empty if not given |
| `evening_note`, `morning_note` | Notes from `gn` and `gm` |
| `bed_time_source`, `wake_time_source` | `live` if it was the moment of the message, `typed` if entered afterwards, `predicted` if entered ahead of time |

```python
import pandas as pd
df = pd.read_csv("sleep.csv", dtype={"user_id": str}, parse_dates=["wake_date", "bed_time_local", "wake_time_local"])
df[df.type == "sleep"].groupby("username")[["duration_minutes", "bed_hour_from_midnight"]].mean()
```

## Weekly summary

Posted on Mondays (Pacific time) for the previous Monday to Sunday: each person's average sleep per logged day, the longest and shortest sleep, and average energy.

## Admin

The user in `ADMIN_USER_ID` can act for someone else by adding a mention (`gn @user 11pm`, `!reset last @user`) or the `user` option on slash commands. `!reset all` wipes everyone's logged sleep.

## Setup

Needs Node.js 22.

```bash
npm install
npm test
npm start
```

Copy `.env.example` to `.env` and fill it in:

| Variable | |
|---|---|
| `DISCORD_TOKEN` | Bot token from the [developer portal](https://discord.com/developers/applications) |
| `SLEEP_CHANNEL_ID` | The channel the bot listens in |
| `DB_PATH` | Where to keep the SQLite file |
| `ADMIN_USER_ID` | Your Discord user ID (optional) |
| `GUILD_ID` | Your server ID, so slash commands update instantly (optional) |

The bot needs the **Message Content** intent, the `bot` and `applications.commands` scopes, and permission to view the channel, send messages, add reactions and read history. If it can't react, it replies with the time instead.

### Hosting on Railway

1. Create a project from this GitHub repo.
2. Attach a **volume** to the service, mounted at `/data`. Without it, the data is lost on every deploy.
3. Add the variables above, with `DB_PATH=/data/sleep.sqlite`. Also add `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=10`, which gives the bot time to shut down.
4. Under Settings → Deploy, set the **Custom Start Command** to `node src/index.js`. With `npm start`, Railway reports a crash every time a deploy replaces the old copy.
5. Deploy. The logs should say `Bot is ready!`.

New Railway accounts start on a 30-day trial. Switch to the Free plan on the Plans page before it ends, then redeploy, or the bot stops and trial volumes can be deleted.

It needs no public domain or port. Only run one copy of the bot at a time, or every message gets two replies.

### Upgrading from the first version

This version starts fresh in new tables. The old tables (`sessions`, `checkins` and others) stay in the database file, unused and unchanged. `DEFAULT_TZ` is no longer used.

## Code

```
src/
├── index.js     Startup and shutdown
├── config.js    Environment variables
├── core/        The rules. Knows nothing about Discord
│   ├── requests.js   Entry point: a request goes in, a reply comes out
│   ├── checkin.js    gn and gm
│   ├── ratings.js    Energy ratings and when to ask for them
│   ├── entries.js    History, delete, reset, undo, time zone setting
│   ├── moments.js    Turns a time and date into an exact moment, or a question
│   ├── parse.js      Reads a chat message
│   ├── dates.js, time.js, zones.js    Reads dates, clock times and time zones
│   ├── places.js     Cities, countries and states for each time zone
│   └── format.js     Wording for times and entries
├── storage/     SQLite tables, queries, and undo history
├── discord/     Messages, slash commands, buttons, and the Monday post
└── reports/     The CSV and the weekly summary
```

A chat message goes `discord/messages.js` → `core/parse.js` → `core/requests.js` → `storage/database.js`, and the reply comes back the same way. Slash commands and buttons join at `core/requests.js`, so every route follows the same rules.

`npm test` runs whole conversations against an in-memory database. GitHub runs it on every push.
