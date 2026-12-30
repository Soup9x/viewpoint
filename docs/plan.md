# Plan and open work

## Phases

| Phase | What it adds | Needs first |
| --- | --- | --- |
| 1. App with simulated TVs | Power, inputs, layout drawing, accounts, roles, presets, activity log, encrypted sign-ins, two-step sign-in | Built, in trial |
| 2. Pilot | Real power and input control on one TV of each brand | LG, Sony and Samsung business drivers and infrared are built. Needs TV models, a server and a device network to try them on |
| 3. Launch | Power and inputs for every standalone TV, and power for the shared group | Any infrared hardware the pilot calls for |
| 4. Channels and events | DIRECTV channels and EverPass events | DIRECTV's written permission, EverPass API access |
| 5. Shared group and extras | Input switching for a group of TVs fed by one switch or matrix, Roku by infrared, sound | Equipment models |
| 6. Custom image on every TV | One image on all TVs at once | Research. It must replace the program, never sit on top of it |

## Known gaps

- The LG, Sony and Samsung business drivers have only met the pretend TVs in `tests/tvs.ts`. Check on real ones: pairing, waking from off, how long each step takes, and what each reports while off.
- Infrared has only met a pretend Global Caché sender. The Hisense codes come from Hisense's own document. The Samsung, Roku and LG ones come from public lists and may not fit every model. Check each on a real TV.
- Infrared codes are built in per brand. There's no way yet to learn one from a remote, and no Roku TV code for HDMI 4.
- The search for TVs has only met pretend ones. It asks for LG, Sony and Samsung TVs by name and never tries addresses one by one, because that would contact the boxes. We don't know which Samsung business displays answer. Infrared senders aren't searched for.
- An encrypted TV connection isn't checked against a known certificate, because TVs sign their own. Someone already on the TV network could pose as a TV and collect its key.
- TV keys and PINs are encrypted in the database with the key file in `data/keys`. Restoring a database without that file means connecting LG, Sony and Samsung TVs again.
- Each device warns about the certificate until someone installs it there. A real domain name would avoid that.
- If the server's address changes, the installer has to run again to put the new one in the certificate.
- The Cloudflare tunnel rules are tested with made-up requests, not with a real tunnel. The installer doesn't set one up.
- Two-step sign-in uses authenticator apps. Passkeys resist fake sign-in pages better, but they need a real domain name.
- No scheduled backup. The installer makes a copy only before an update.
- The shared group's input is simulated as if its TVs switch it. In reality a switch or matrix in front of them probably does.
- Channel listings and games are made up.
- The installer was tested on a real Docker daemon, not yet on an Ubuntu Server machine.
- Adding Viewpoint to the Home Screen hasn't been tried on real phones with its own certificate. Android needs [trusted HTTPS](https://web.dev/articles/install-criteria) to install it as a full-screen app, so it may only make a shortcut. iPhones can [add any site as a web app](https://www.macrumors.com/how-to/save-safari-bookmark-web-app-iphone-home-screen/).
- A phone that can't reach the server shows the browser's own error page. A service worker could show a friendlier one, once the certificate is trusted.
- Screens were tested in Chromium at phone, tablet and computer sizes, not on real phones or iPads.

## Phone app

Viewpoint on a phone is the same web app, added to the Home Screen. A store app would need Apple and Google accounts, reviews and a separate release for every change, and would control nothing more. Look at this again only if staff need alerts while the app is closed.

Keep phone screens simple: a TV's name and what it shows, and the few buttons staff use every shift. Setup details such as HDMI ports stay on bigger screens.

## Reaching it from outside

Viewpoint is never opened to the internet directly. A Cloudflare tunnel is an optional way to reach it from home. Requests that come through one carry the `CF-Connecting-IP` header, and `src/server/app.ts` treats those as outside: two-step sign-in is needed, and first setup, PINs and tablet approval are refused. Anyone on the bar's network could add that header, but it only puts them under the stricter rules. Never use it to give someone more access.

## Good review targets

- Sign-in, PIN lockout, sessions and role checks: `src/server/auth.ts`, `src/server/app.ts`
- Real TVs, and finding them: `src/server/drivers/`, `src/server/discover.ts`
- Two-step sign-in: `src/server/two-step.ts`
- Certificates, written out byte by byte: `src/server/tls.ts`
- Undo, presets, queueing and polling when two people act at once: `src/server/engine.ts`
- Update and rollback: `deploy/install.sh`

## What each vendor allows

Read on 2026-12-30. This is research, not legal advice. Check the source again before building on it.

| Device | What we found | What we do |
| --- | --- | --- |
| DIRECTV | The only published [command document](https://blog.solidsignal.com/docs/DTV-MD-0359-DIRECTV_SHEF_Command_Set-V1.3.C.pdf), from 2011, is for personal, non-commercial use unless DIRECTV agrees in writing. The [commercial agreement](https://www.directv.com/legal/directv-commercial-customer-agreement-satellite/) also bars adding anything on screen. | Infrared until there is written permission. No overlays, ever. |
| EverPass | A cloud [Control API](https://help.everpass.com/hc/en-us/articles/42548145244567-EverPass-Control-API-For-Integrators-and-Customers) exists. EverPass reviews each request for access. | Official API only. |
| Roku | [Network commands](https://developer.roku.com/dev/docs/external-control-api) may not come from third-party platforms. This may cover Roku-based Hisense TVs too. | Infrared only, built for Roku TVs. Streaming sticks have no infrared receiver. |
| LG TVs | Local network control with a one-time approval on the TV. [Home Assistant](https://www.home-assistant.io/integrations/webostv/) switches inputs on webOS 2.0 or later. Some models had a [pairing security hole](https://thehackernews.com/2026/10/lg-smart-tvs-vulnerable-to-pre-auth.html) fixed in October 2026, so keep their software current. | Local network, built. Infrared as fallback. |
| Sony BRAVIA TVs | Sony publishes a [REST API](https://pro-bravia.sony.net/remote-display-control/rest-api/reference) unlocked by a key set on the TV. | Local network, built. |
| Samsung business displays | Samsung's display protocol, [MDC](https://pypi.org/project/python-samsung-mdc/), works over the network and reports power and input. | Local network, built. |
| Samsung home TVs | Samsung's [IP commands](https://image-us.samsung.com/SamsungUS/samsungbusiness/resources/pdfs/ip-command-list/IP-Command-List_2023.pdf) need a token given only to authorized partners. Without it, [no local command picks an input](https://www.openhab.org/addons/bindings/samsungtv). | Infrared, built. SmartThings (cloud) would add feedback, undecided. |
| Hisense TVs | Depends on the TV's software: VIDAA, Google TV, Fire TV or Roku. The [VIDAA route](https://community.home-assistant.io/t/hisense-tv-mqtt-ip-control/991347) people use is unofficial. | Infrared, built, using [Hisense's published codes](https://assets.hisense-usa.com/assets/ProductDownloads/18/5342defe83/Hisense-RS-232-and-IR-Protocol-English_2.pdf). |
