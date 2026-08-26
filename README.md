# Xior availability monitor

Checks the three room types at Xior Kronehoefstraat through the site's public booking widget.
It runs a real Chrome session because the underlying endpoint is protected by Cloudflare and is
not usable as a plain HTTP API.

The monitor only observes availability. It never logs in, submits the waitlist form, solves an
interactive challenge, or starts a reservation.

## Commands

```bash
npm install
npm test
npm run dashboard
npm run setup
npm run check:dry
npm run check
```

## Dashboard

The local dashboard is available at [http://127.0.0.1:4317](http://127.0.0.1:4317). It shows
monitor health, the last confirmed result for all three room types, and recent check history. The
page polls its local API every 30 seconds; no dashboard data is exposed outside this computer.

The dashboard runs at login through `eu.xior.kronehoefstraat-dashboard`:

```bash
launchctl print gui/$(id -u)/eu.xior.kronehoefstraat-dashboard
launchctl kickstart -k gui/$(id -u)/eu.xior.kronehoefstraat-dashboard
launchctl bootout gui/$(id -u)/eu.xior.kronehoefstraat-dashboard
```

`npm run setup` opens the dedicated monitor profile in visible Chrome for up to five minutes. If
Xior shows a Cloudflare verification control, complete it yourself. The monitor does not automate
or bypass that control. After setup succeeds, `npm run check:dry` verifies whether the same profile
can run unattended before the LaunchAgent is enabled.

Runtime state, browser data, and logs are stored under `.local/xior-monitor/`, which is ignored by
Git. A successful first run records a baseline. Later runs send a notification only when a room
type becomes available or ceases to be available.

Native macOS notifications are enabled by default. Telegram is optional:

```bash
export XIOR_TELEGRAM_BOT_TOKEN='<bot token>'
export XIOR_TELEGRAM_CHAT_ID='<chat id>'
npm run check
```

Do not commit those values.

## Availability schedule

Availability is checked every 10 minutes by the local Chrome extension under `chrome-extension/`.
It runs in a dedicated Chrome for Testing session through the
`eu.xior.kronehoefstraat-coded-monitor` LaunchAgent and reports to the dashboard's localhost API.
It does not use Codex or any AI API. The former Codex heartbeat is paused.

```bash
launchctl print gui/$(id -u)/eu.xior.kronehoefstraat-coded-monitor
launchctl kickstart -k gui/$(id -u)/eu.xior.kronehoefstraat-coded-monitor
```

The older Playwright checker remains available for diagnostics but is not scheduled because Xior
rejects its unattended requests with Cloudflare HTTP 403 responses.

The computer must be awake and connected to the internet for a check to run.
