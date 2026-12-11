# Trading Insight

A web app, also installable as a phone or desktop app, for **NSE and BSE trading**. It charts stocks, indices and crypto, detects chart patterns, ranks which instruments currently look like the best **buy** and **sell** candidates, and lets you trade Indian equities: **paper trading** out of the box, or **live orders through Zerodha Kite** once you connect your account. Every prediction shows how it performed on data it had not seen.

> **Educational tool, not financial advice.** Short-term price direction is close to random. The app is built to show that honestly, so treat its signals as a guide to what to study, not as orders.

## Run it

Requires Node.js 18 or newer and git.

```bash
git clone https://github.com/umang988/trading.git
cd trading
npm install
npm start          # http://localhost:3000
```

`npm run dev` restarts the server on file changes. `npm test` runs the unit tests.

### Use it as an app

* **Desktop:** open http://localhost:3000 in Chrome or Edge and click **Install app** in the top bar (or the install icon in the address bar).
* **Phone:** see below. Phones install apps (and accept push notifications) only from **HTTPS** pages. Opening `http://<your-PC-IP>:3000` over Wi-Fi (`HOST=0.0.0.0`) works in the browser, but it can't be installed properly or send notifications.

### Install on your phone

The server keeps running on your PC; the phone reaches it over HTTPS through a tunnel. Through a tunnel the app is reachable beyond your PC, so **set `APP_PIN` first**: without it, trading and alerts are refused through a tunnel.

**Tailscale (recommended: private, free, the address never changes)**

1. Install [Tailscale](https://tailscale.com/download) on the PC and on the phone, and sign in to the same account on both.
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. Start the app with a PIN. PowerShell: `$env:APP_PIN="your-pin"; npm start`
4. In a second terminal: `tailscale serve --bg 3000`. It prints your app's address, `https://<pc-name>.<tailnet>.ts.net`.
5. On the phone, with Tailscale connected, open that address:
   * **Android (Chrome):** menu ⋮ → **Install app** (or *Add to Home screen*).
   * **iPhone (Safari):** Share → **Add to Home Screen**.
6. Open the installed app, enter the PIN on the **Trade** screen, then on **Alerts** press **Turn on notifications** and **Send a test alert**.

Only your own devices can open the address. Notifications arrive even when Tailscale is off on the phone; opening the app needs it on.

**Cloudflare quick tunnel (no account, for a quick try)**

`winget install Cloudflare.cloudflared`, start the app with `APP_PIN`, then run `cloudflared tunnel --url http://localhost:3000` and open the `https://….trycloudflare.com` address it prints. Anyone who has the address can reach the app (they still need the PIN). The address changes every time you run the tunnel, so an installed app and its notifications stop working after a restart: use Tailscale or a host for everyday use.

**A hosting service:** deploy to any Node host with HTTPS (Railway, Fly.io, a VPS) with `APP_PIN` set and a persistent disk for `DATA_DIR`. Alerts then keep running while your PC is off. Free plans that sleep when idle stop the alert checks.

### Updates

When a new version is published, **Update available** appears in the top bar. It shows what's new, and **Update now** has the server fetch the new version from GitHub (with git), run `npm install` if its packages changed, and restart. The page reloads by itself when the server is back. The paper account, alerts and notification settings in `data/` are kept. The Zerodha session lives in memory, so log in again afterwards. Other windows and phones still on the old version show **Reload**.

The server checks GitHub when it starts and every 6 hours. **Check for updates**, next to the version at the bottom of every page, checks at once.

Updating from the app needs:

* a copy installed with `git clone` and no uncommitted changes to its files;
* the server started with `npm start`, which starts it again after the update. After `npm run dev` or `node server.js`, restart it yourself;
* a browser on the computer running the server or, when `APP_PIN` is set, any device with the PIN.

To update by hand: `git pull`, `npm install`, then restart the server. How to publish a new version is in [CHANGELOG.md](CHANGELOG.md).

Zerodha login: Kite sends you back to the redirect URL registered in your Kite Connect app. Log in from the device that URL points to (e.g. the PC at `http://127.0.0.1:3000`), or register the Tailscale address to log in from the phone.

## What it does

| Screen | What you get |
|---|---|
| **Scanner** | Scans a watchlist (NSE NIFTY leaders, BSE SENSEX leaders, US large caps, indices and commodities, crypto, or your own ★ list) and ranks every symbol by a combined score from −100 to +100. It shows the top buy and sell/avoid candidates, a sortable table, and a "model reality check" of how the ML model did on unseen data. |
| **Market strip** | NSE/BSE session status in IST (pre-open, open, closed, weekend, likely holiday) and NIFTY 50, SENSEX, BANK NIFTY, NIFTY IT, MIDCAP 50, INDIA VIX and USD/INR with today's change and an intraday sparkline. Click one to chart it. |
| **Trade** | Paper or live account: account value, today's P&L, holdings, available funds, then Positions (with **Exit**), Holdings (with **Sell**) and the order book (with **Cancel**). |
| **Order ticket** | Buy/Sell on NSE or BSE (both prices side by side), Delivery (CNC) or Intraday (MIS), Market / Limit / SL / SL-M, Day or IOC. Shows order value, funds or margin required, an itemised **charges estimate**, and **sizes the position by risk** from the analysis trade plan's stop-loss. |
| **Alerts** | Price levels (stop-loss, target, support/resistance), big daily moves and buy/sell **signal changes**, checked by the server even when the app is closed. Notifications go to your phone and desktop (Web Push) and optionally Telegram. |
| **Chart & analysis** | Candlestick chart (15m / 1H / 1D / 1W) with volume, SMA 20/50/200, Bollinger Bands, RSI and MACD panes, support and resistance lines, chart-pattern trendlines, candlestick-pattern markers and a projected price path. A side panel shows the signal, a trade plan (entry, stop-loss, targets, reward:risk), the reasons for and against, the patterns found, the ML prediction with its track record, similar past setups and key levels. A backtest compares strategies against buy & hold. |

Search any symbol Yahoo Finance knows: NSE `TCS.NS`, BSE `RELIANCE.BO`, US `AAPL`, indices `^NSEI`, crypto `BTC-USD`, futures `GC=F`. Indian results are listed first, NSE before BSE. Press `/` to jump to search. On an Indian stock's chart, the **NSE | BSE** switch flips to the other listing, and **Buy / Sell** open the order ticket with the analysis plan pre-filled.

The data feed's daily history for some BSE listings (e.g. `RELIANCE.BO`) only goes back a few weeks. For those, older bars are taken from the NSE listing of the same company, with volumes rescaled to BSE's level. The chart says so when that happens.

## Trading on NSE and BSE

Only NSE (`.NS`) and BSE (`.BO`) cash equities can be traded. Indices, US stocks, crypto and F&O are chart-only.

### Paper trading (default)

Starts with ₹10,00,000 of virtual cash (**Reset** on the Trade screen to change it). The account is a JSON file in `data/` (set `DATA_DIR` to move it). It follows a discount broker's rules:

* **Session (IST):** 09:15 to 15:30, Monday to Friday. Orders placed outside it become **AMOs** and execute at the next open. Unfilled DAY orders expire at the close.
* **Delivery (CNC):** the full value is debited; no short selling. Buys move from Positions to Holdings the next day.
* **Intraday (MIS):** 20% margin (5× leverage), shorting allowed, new orders blocked after 15:20, and open positions **squared off automatically at 15:20**.
* **Fills:** at the last traded price, and only when that price is from today's session (so nothing fills on an exchange holiday). The whole quantity fills at once. Limit buys fill at or below the limit, limit sells at or above it. SL and SL-M orders wait for the trigger. Limit and trigger prices must be within ±20% of the last price.
* **Funds:** pending buy orders block funds; the ticket and the server both refuse orders you can't afford or shares you don't hold.
* **Charges** (estimated per fill, typical discount broker): brokerage ₹0 on delivery, 0.03% capped at ₹20 intraday; STT, exchange transaction charges (NSE and BSE rates differ), SEBI fee, stamp duty, GST and the DP charge on delivery sells.

Simulated fills are optimistic: no queue, no slippage, no partial fills, and the price feed may lag the exchange. Treat paper results as a best case.

### Live trading with Zerodha Kite

1. Create a Kite Connect app at <https://developers.kite.trade> and set its redirect URL to `http://127.0.0.1:3000/api/broker/kite/callback` (or your deployed URL plus `/api/broker/kite/callback`).
2. Start the server with your app's key and secret:
   ```bash
   KITE_API_KEY=xxxx KITE_API_SECRET=yyyy npm start
   # PowerShell: $env:KITE_API_KEY="xxxx"; $env:KITE_API_SECRET="yyyy"; npm start
   ```
3. On **Trade**, switch to **Live · Zerodha** and press **Log in with Kite**. Kite expires the session every morning, so you log in once per trading day. The token is kept only in the server's memory.

Funds, orders, positions and holdings then come from Zerodha, and the ticket places real orders: regular orders during market hours, AMOs outside them. **Every live order needs a second "Confirm real order" press.** Check your broker's current rules for API orders (for example, registering a static IP for your Kite Connect app). If Kite rejects an order, its message is shown as-is.

The adapter follows the Kite Connect v3 API and is tested against a fake Kite server (`test/kite.test.js`), but it has not been run against a real account from this repository. Place a small order first and check it in Kite.

### Safety settings

| Variable | Effect |
|---|---|
| `APP_PIN` | Requires this PIN (sent as the `X-App-Pin` header; the Trade screen asks for it) for every trading and alerts call. **Required** to use trading and alerts through a tunnel or reverse proxy. |
| `HOST` | `127.0.0.1` by default (this PC only). With `0.0.0.0` other devices on your Wi-Fi can open the app. Without `APP_PIN`, live trading is accepted only from a browser on this PC: never from other devices or through a tunnel, so nobody else can place orders on your account. |
| `MARKET_HOLIDAYS` | Comma-separated exchange holidays (`2026-12-25,...`). Without it, a holiday is detected because the index stops updating. |

State-changing requests are POST/DELETE with JSON bodies, and requests from another site are refused.

## Alerts

Create an alert from a chart (**Alert** button: the trade plan's stop and targets and the support/resistance levels are one tap away), from the **Alerts** screen, or for a whole watchlist with **Alert on signal changes** on the Scanner.

| Type | Fires when |
|---|---|
| **Price level** | The price rises above or falls below a level. With *Repeat* it re-arms once the price is back on the other side (15 min cooldown). Active levels are drawn on the chart as dashed lines. |
| **Daily move** | The stock is up, down, or either, by at least N% on the day. At most once per day. |
| **Signal change** | The buy/sell signal on a timeframe (15m, 1H, 1D, 1W) changes, e.g. Hold → Buy. Optionally only when it turns Buy or turns Sell. Signals are re-analysed every 5 min (15m, 1H), 10 min (1D) or 30 min (1W). |

The server checks prices every 30 seconds: NSE/BSE symbols while the market is open (and briefly after the close), crypto and other markets around the clock. Alerts live in `data/alerts.json`.

**Where notifications go**

* **This app, while it's open:** a toast and a count on the Alerts tab.
* **Phone and desktop, even with the app closed:** on the Alerts screen, **Turn on notifications** on each device. This uses Web Push, which browsers only allow on **HTTPS** pages or on `localhost`, so a phone needs the app served over HTTPS (see *Use it as an app*). On iPhone, add the app to the Home Screen first (iOS 16.4+). **Send a test alert** checks the setup.
* **Telegram (works with the server on your PC):** create a bot with @BotFather, send it a message, get your chat id from `https://api.telegram.org/bot<TOKEN>/getUpdates`, then start the server with `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

| Variable | Effect |
|---|---|
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Also send every alert to this Telegram chat. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web Push keys. Generated on first start and saved in `data/vapid.json` if not set. Changing them means each device must turn notifications on again. |
| `VAPID_SUBJECT` | Contact URL for push services, e.g. `mailto:you@example.com`. |

The server must be running for alerts to be checked. Push messages carry only the alert text.

## How the prediction works

The score combines four sources of evidence. Each is computed only from data up to the latest bar.

1. **Technical indicators (45%)**: trend (price vs SMA 50/200, SMA slope, ADX direction), momentum (MACD, RSI, Stochastic), Bollinger stretch, volume (relative volume, OBV) and recent candlestick patterns.
2. **Chart patterns (15%)**: double top/bottom, head & shoulders (and inverse), triangles, wedges, channels, breakouts and breakdowns on volume, golden and death crosses, MACD crosses and RSI divergences.
3. **ML model (up to 25%)**: a logistic regression on 17 technical features predicting whether price will be higher in 5 bars. It is **evaluated walk-forward**: trained only on the past, tested on the following unseen period, repeated across 5 folds. Its weight is scaled by that track record: full weight only if it beat the naive "most common direction" baseline *and* its bullish calls did better than average. Otherwise it is cut to 50% or 15%.
4. **Similar past setups (15%)**: nearest-neighbour matching of the last 20 bars' shape against the whole history, and what happened over the next 10 bars. The average of those outcomes is drawn on the chart as the dashed *projection* line.

Score ≥ +35 is **Strong Buy**, ≥ +12 **Buy**, ≤ −12 **Sell**, ≤ −35 **Strong Sell**, and anything between is **Hold**. Confidence reflects both the size of the score and how much the four sources agree.

**Backtests** are long-only. Decisions are made at a bar's close and executed at the next bar's open, with a 0.1% cost per side. The signal strategy uses a 2.5 ATR stop-loss, and the ML strategy uses only out-of-sample predictions. A unit test checks that future bars can't change past trades.

### What to expect

Expect the ML model to sit near its baseline on most symbols, often 48–53% accuracy against a baseline of about 50%. Expect the timing strategies to often trail buy & hold. That is the truth about short-term prediction, and the app shows it rather than hiding it. Use the scanner to find setups worth a closer look, then read the reasons, check the levels, and size positions with the stop-loss.

## Project layout

```
server.js                 HTTP server: static files + /api/chart, /api/search, /api/quote (cached) + trading routes
CHANGELOG.md              What changed in each version, and how to publish one
server/market.js          Yahoo Finance client, quotes, BSE history backfill from NSE
server/trading/
  paper.js                Paper broker: orders, fills, funds/margin, positions, holdings, square-off, rollover
  kite.js                 Zerodha Kite Connect v3 adapter (live orders)
  routes.js               /api/trade/*, /api/broker/kite/* (PIN, live-trading lock)
server/alerts/
  engine.js               Alert rules, checks, re-arming, event log
  webpush.js              Web Push (VAPID + RFC 8291 encryption, node:crypto only)
  routes.js               /api/alerts/*, delivery to push devices and Telegram
server/update/
  releases.js             GitHub Releases client, version comparison
  installer.js            Moves this git checkout to a release's tag, runs npm install if needed
  updater.js              Update state: check, install, restart
  routes.js               /api/update/* (installing needs this computer or the PIN)
server/auth.js            APP_PIN check; tells local requests from network/tunnel ones
public/
  index.html, css/        UI shell and styles (dark + light themes, responsive)
  manifest.webmanifest    PWA manifest; sw.js = offline-capable service worker
  js/app.js               Routing, search, views
  js/trade-api.js         Trading API client
  js/shared/              Shared by browser, server and tests:
    india.js              NSE/BSE session clock (IST), AMO dates, symbol mapping
    charges.js            Brokerage + statutory charges estimate
  js/api.js               Data client (+ clearly labelled simulated data when offline)
  js/worker.js            Runs the analysis in a Web Worker
  js/ui/                  chart.js (Lightweight Charts), panels.js, scanner.js,
                          ticker.js (market strip), ticket.js (order ticket), portfolio.js (Trade screen),
                          alerts.js (Alerts screen, dialog, push), symbol-search.js,
                          updates.js (version, Update available, What's new)
  js/analysis/            The engine, plain ES modules shared by browser and tests:
    indicators.js         SMA, EMA, RSI, MACD, Bollinger, ATR, Stochastic, ADX, OBV
    patterns.js           Candlestick + chart patterns, pivots, support/resistance
    model.js              Logistic regression (walk-forward) + historical analogs
    signals.js            Scoring, reasons, trade plan
    backtest.js           Next-bar-execution backtester
    engine.js             analyze(bars) → everything above
test/                     Unit tests (node --test): analysis, paper trading + market hours, Kite adapter, alerts + Web Push, request trust, updates
scripts/run.js            npm start: runs the server and starts it again after an update
scripts/publish-release.ps1  Publishes the current version as a GitHub Release
scripts/make-icons.js     Regenerates the PNG app icons
```

## Notes

* Market data comes from Yahoo Finance's public endpoints (no API key). Prices may be delayed and the endpoints may change. If live data can't be loaded, the app switches to **simulated** data and labels it clearly everywhere.
* Charts use [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/) (Apache-2.0).
