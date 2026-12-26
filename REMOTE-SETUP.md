# PROJECT ECHO — Secure Remote Control: setup, costs, limits

## What you built
Your phone (`remote.html`) controls the device that shows ECHO (the *display*) from any network. Both devices connect **outward** over HTTPS to a small relay (`server.js`), so no router settings are needed.

## What you must run: the relay
Netlify (where your site is now) hosts static files. The relay is a **long-running Node program**, so it must run somewhere else:

| Option | Cost (read from the providers' docs on 13 Dec 2026 — check before relying on it) | Notes |
|---|---|---|
| **Render – Free web service** | $0. 750 free instance-hours/month. | Sleeps after 15 min with no inbound traffic (HTTP requests count; the docs don't say whether an open event stream counts); waking takes about a minute. **No persistent disk: paired phones are forgotten on every restart/redeploy/sleep** (ECHO then tells you to pair again). Render may restart free services at any time. |
| **Fly.io – smallest machine** | $2.19/month for a shared-cpu-1x 256 MB machine while running; volumes $0.15/GB/month. Plan text: "$1 of credit with no credit card, and $5 of usage every month once you add a card". | A volume keeps pairings across restarts. |
| **Your own computer / Raspberry Pi** | $0 hosting. | Needs a public HTTPS address (e.g. a tunnel service); the computer must stay on. |

Nothing else costs money: the relay has **no dependencies and uses no paid API**. I could not deploy to any host from my sandbox, so the hosting steps below are untested on a real host.

## Steps
1. Put the whole `echo` folder in a GitHub repository (Render and Fly deploy from one). Do **not** commit a `.env` file.
2. Create a Node web service on your host. Start command: `node server.js` (Node 18+).
3. Set the environment variables from `.env.example`. Important ones:
   - `HOST=0.0.0.0`, `TRUST_PROXY=1`, `REQUIRE_HTTPS=1`
   - `ALLOWED_ORIGIN=https://projectechoai.netlify.app` (your Netlify address)
   - `ECHO_ACCESS_TOKEN=` a long random string (stops strangers from registering on your server)
   - `REMOTE_DATA_DIR=` a folder on a persistent disk/volume if your host offers one
4. Re-upload the updated folder to Netlify (drag and drop again). Open the site **twice** so the new version replaces the cached one.
5. On the display: set a **password** (Security) — pairing requires owner authentication — then open **Remote control**, enter the relay address (`https://your-relay…`) and the access token, tick **Allow remote control**, press **Save & connect**. The status must read *Connected*.
6. Press **Pair a device**, unlock, and read the 6-digit code.
7. On your phone open `https://projectechoai.netlify.app/remote.html` (or the link shown on the display), type the relay address if asked, the code and a name. Add the page to your home screen if you like.

## Security model
- Everything goes over HTTPS (the relay refuses plain http when `REQUIRE_HTTPS=1`).
- Pairing code: 6 digits from a cryptographic random generator, valid 2 minutes, **usable once**, replaced by any newer code; wrong guesses are rate-limited (5 per 10 min per address, 15 per minute overall).
- Each phone gets its own 256-bit token; the relay stores only hashes. Removing a device cuts its live connection immediately and its token stops working.
- Only paired phones can send commands; only the display (with its secret) can pair/remove devices or acknowledge commands. A phone cannot manage other devices.
- A phone can never switch on the display's microphone or camera, change security settings, or read documents/memory. Interrupt always works.
- No API keys exist in the browser code; the relay's secrets live only in the server's environment.

## Known limits (honest list)
- **Tested here:** the real relay + real browser pages on one machine (pairing, expiry, single use, throttling, every command, interruption, slides, pause/resume, server restart, removal, strangers) — 34 relay tests and 21 browser tests, all passing. **Not tested:** two physically separate networks, real Android phones, a real hosting service, real speaker audio, and the real 3D renderer (the 3D library was stubbed in the browser test because my sandbox cannot reach its CDN).
- The display page must be **open and awake**. Phone browsers freeze background tabs; keep the display in the foreground (installed app, screen on).
- The relay operator can read commands in transit (TLS protects the network, not the relay) — host it yourself and trust it accordingly.
- No QR code yet: six-digit code plus a link.
- The phone page has no extra lock of its own: whoever can open your phone's browser can use it. Use your phone's screen lock, and remove a lost phone from the display.
- Someone who spams wrong codes can temporarily block *new pairing* (not existing phones) for a minute or so.
- Up to 8 paired devices; commands are limited to 120/min per device.
- Push/e-mail alerts to your other devices are not built; the display shows a notice when a phone pairs.

## Run the tests
```
node test-remote.mjs        # relay + client + display logic over real HTTP
node test-conversation.mjs  # barge-in logic (not yet wired into the screen)
python3 test-browser.py     # real Chromium: display + phone through server.js (needs Playwright)
```
