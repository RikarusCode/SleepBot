# SleepBot 💤

A Discord bot for tracking sleep with friends. Say `gn` when you go to bed and `gm` when you wake up.

## Using it

| Send | What it does |
|---|---|
| `gn` / `gm` | Going to bed / waking up, right now |
| `gn 11pm` / `gm 7:30am` | Same, if you forgot to say it at the time |
| `slept 11pm - 7am` | Log a whole night at once |
| `gn nap` | Start a nap. End it with a normal `gm` |
| `!7` | Rate your energy (1-10) for your latest `gn` or `gm` |
| `!tz CT` | Set your time zone. `!tz` shows it |
| `!reset last` | Remove your latest entry. Repeat to go further back |
| `!undo` | Bring back what you just reset |
| `!export` | Get everyone's data as a CSV in a DM |
| `!help` | Show the commands |

Add extras to `gn`, `gm` or `slept` in any order:

```
gn 11pm ET !7 "long day"
```

- `!7` is an energy rating
- `"long day"` is a note
- `ET` is a time zone for this sleep only

Everything also works as a slash command: `/gn`, `/gm`, `/slept`, `/rate`, `/tz`, `/reset`, `/undo`, `/export`, `/help`.

## The rules

The bot never guesses, and it always replies with exactly what it saved.

1. **Times need am or pm**, unless they are clearly 24-hour (`21:15`, `0:30`). If it's missing, the bot asks with two buttons.
2. **A time means the last time it was that time.** It is never in the future. If it's coming up within an hour, the bot tells you to wait.
3. **A new `gn` or `slept` replaces an unfinished `gn`.** The old one is marked incomplete and left out of stats and the CSV.
4. **A rating on its own goes to your latest `gn` or `gm`.**
5. **Sleeps can't overlap or last more than 24 hours.** The bot refuses and says why.

### Time zones

Everyone starts on Pacific time. `!tz` changes your default for new entries. A zone on a message (`gn ET`) applies to that sleep only, including its `gm`.

You can use PT, MT, CT, ET, AKT, HT, UTC, or a full name like `Europe/London`. PST and PDT both mean Pacific time, and daylight saving is handled for you.

### Naps

Naps add to that day's total sleep. They don't count as the longest or shortest sleep, and the bot doesn't ask for ratings.

## The CSV

One row per completed sleep or nap, oldest first. Empty cells mean no data.

| Column | Meaning |
|---|---|
| `sleep_id` | Unique number for the row |
| `user_id`, `username` | Who. Group by `user_id`, since usernames can change |
| `type` | `sleep` or `nap` |
| `wake_date`, `wake_weekday` | The local day you woke up. Group by this for daily totals |
| `bed_time_local`, `bed_timezone` | Clock time where you were, and the zone |
| `wake_time_local`, `wake_timezone` | Same for waking up. Differs from the bed zone if you travelled |
| `bed_time_utc`, `wake_time_utc` | The exact moments, for comparing people across zones |
| `duration_minutes` | Real time asleep, correct across zones and daylight saving |
| `bed_hour_from_midnight` | Local bedtime as a number from -12 to 12: 11 PM is `-1`, 1:30 AM is `1.5`. Safe to average |
| `wake_hour` | Local wake time as a number: 7:30 AM is `7.5` |
| `evening_energy`, `morning_energy` | Ratings from 1 to 10 |
| `evening_note`, `morning_note` | Notes from `gn` and `gm` |
| `bed_time_was_typed`, `wake_time_was_typed` | `true` if entered from memory, `false` if it was the moment of the message |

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

The bot needs the **Message Content** intent, the `bot` and `applications.commands` scopes, and permission to view the channel, send messages and read history.

### Hosting on Railway

1. Create a project from this GitHub repo.
2. Attach a **volume** to the service, mounted at `/data`. Without it, the data is lost on every deploy.
3. Add the variables above, with `DB_PATH=/data/sleep.sqlite`.
4. Deploy. The logs should say `Bot is ready!`.

New Railway accounts start on a 30-day trial. Switch to the Free plan on the Plans page before it ends, then redeploy, or the bot stops and trial volumes can be deleted.

It needs no public domain or port. Only run one copy of the bot at a time, or every message gets two replies.

### Upgrading from the first version

This version starts fresh in new tables. The old tables (`sessions`, `checkins` and others) stay in the database file, unused and unchanged. `DEFAULT_TZ` is no longer used.

## Code

```
src/
├── index.js     Startup, Discord connection, weekly timer
├── text.js      Chat messages
├── slash.js     Slash commands
├── commands.js  Help, am/pm buttons, reset, undo, export, admin lookup
├── parse.js     Reads a chat message
├── checkin.js   The rules for gn, gm, slept, ratings and time zones
├── time.js      Clock times and time zones
├── db.js        SQLite storage and undo history
├── export.js    The CSV
└── summary.js   The weekly summary
```
