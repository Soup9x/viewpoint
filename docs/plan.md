# Plan and open work

## Phases

| Phase | What it adds | Needs first |
| --- | --- | --- |
| 1. App with simulated TVs | Power, inputs, layout drawing, accounts, roles, presets, activity log, encrypted sign-ins, two-step sign-in | Built, in trial |
| 2. Pilot | Real power and input control on one TV of each brand | TV models, a server, a device network |
| 3. Launch | Power and inputs for every standalone TV, and power for the shared group | Any infrared hardware the pilot calls for |
| 4. Channels and events | DIRECTV channels and EverPass events | DIRECTV's written permission, EverPass API access |
| 5. Shared group and extras | Input switching for a group of TVs fed by one switch or matrix, Roku by infrared, sound | Equipment models |
| 6. Custom image on every TV | One image on all TVs at once | Research. It must replace the program, never sit on top of it |

## Sound

Speakers have their own page, engine and drivers in `src/server/audio`. Bluesound (BluOS), Denon and Marantz (HEOS), and Sonos can be added. All three report back, so nothing is a guess.

Known gaps:

- Tested only against pretend speakers that follow the published documents, never a real one.
- The search for speakers uses the makers' published methods (LSDP for BluOS, UPnP search for HEOS). From inside Docker it needs host networking.
- The BluOS document doesn't name the field that carries a multi-zone player's port. Viewpoint reads `port`. If a player's further zones are missing or repeated, enter their address and port by hand.
- All HEOS zones added through one speaker are controlled through that speaker. If it's off, they all say "No answer".
- Volume, mute, play and pause only. No choosing music, grouping, undo or presets.
- BluOS documents mute both ways round. Viewpoint sends `mute=1` to mute, as the examples do, and shows what the player reports. Check it first on a real player.
- Sonos's terms say commercial use may need an extra license. Ask Sonos before a business relies on it.

UniFi Play can't be controlled directly. Ubiquiti publishes no interface for it, and community tools sign in with a private certificate taken from Ubiquiti's own app. Shipping that would break when Ubiquiti replaces it, which has already happened, and would mean using a key that isn't ours. A workaround to try: plug a BluOS or HEOS player into the UniFi Play line input, leave the UniFi volume fixed, and control the player from Viewpoint.

## Games

The Games page works without channel control. It switches TVs to their DIRECTV input through the usual `/api/apply`, then tells a person which channel to set. Nothing in `src/server/games` contacts a box, and the page never says a game is on a TV, because Viewpoint can't know that.

Listings come from [TheSportsDB](https://www.thesportsdb.com/documentation). Its [terms](https://www.thesportsdb.com/docs_terms_of_use.php), read on 2026-12-31, allow commercial use and local storage with a paid plan, and forbid reselling access or keys. Each install enters its own key, so this repository holds no key and no listings. Ruled out: [Gracenote's public API](https://developer.tmsapi.com/apps/tos) is for internal evaluation only.

What each next step needs:

- **Changing DIRECTV channels:** written permission from DIRECTV. Sending channel numbers by infrared would also contact the box, so the owner has to decide that first.
- **EverPass games:** access to its Control API. Its [API terms](https://everpass.com/api-terms-of-service/) also require EverPass's consent before anyone offers or markets an integration, which matters for a public project.

Known gaps:

- Tested only against made-up answers in the documented shape, never with a paid key. Check how complete the US channels are, and what a wrong key returns.
- Listings give no end time, so a game stays listed for four hours after it starts.
- Channel numbers come from DIRECTV's published lineups. Local and regional ones are entered by hand.
- Blackouts and what the bar's package includes aren't known.
- `--channels` still previews its own made-up listings, not these.

## Known gaps

- No real device drivers. `Simulator` in `src/server/devices.ts` stands in for everything.
- Each device warns about the certificate until someone installs it there. A real domain name would avoid that.
- If the server's address changes, the installer has to run again to put the new one in the certificate.
- The Cloudflare tunnel rules are tested with made-up requests, not with a real tunnel. The installer doesn't set one up.
- Two-step sign-in uses authenticator apps. Passkeys resist fake sign-in pages better, but they need a real domain name.
- No scheduled backup. The installer makes a copy only before an update.
- The shared group's input is simulated as if its TVs switch it. In reality a switch or matrix in front of them probably does.
- The channel listings in the `--channels` preview are made up.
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
| Roku | [Network commands](https://developer.roku.com/dev/docs/external-control-api) may not come from third-party platforms. This may cover Roku-based Hisense TVs too. | Infrared only. Streaming sticks have no infrared receiver. |
| LG TVs | Local network control with a one-time approval on the TV. [Home Assistant](https://www.home-assistant.io/integrations/webostv/) switches inputs on webOS 2.0 or later. | Local network, infrared as fallback. |
| Samsung TVs | Samsung's [IP commands](https://image-us.samsung.com/SamsungUS/samsungbusiness/resources/pdfs/ip-command-list/IP-Command-List_2023.pdf) need a token given only to authorized partners. | Undecided until the pilot: SmartThings or infrared. |
| Bluesound (BluOS) | A published [local control document](https://bluesoundprofessional.com/wp-content/uploads/2025/06/BluOS-Custom-Integration-API_v1.7.pdf) "for professional use". Check at most every 30 seconds. | Local network. |
| Denon, Marantz (HEOS) | A published [local control document](https://cdn.hackaday.io/files/1869467998297664/HEOS_CLI_ProtocolSpecification.pdf) "for professional use", without support. | Local network. |
| Sonos | Its [developer terms](https://docs.sonos.com/docs/terms-of-service) forbid the local UPnP method most hobby tools use. Its own local API is [not widely available](https://docs.sonos.com/docs/connected-home-architecture) and needs a separate license. The cloud Control API is open to developers. | Cloud API only, until Sonos grants local access. |
| UniFi Play | No [official API](https://help.ui.com/hc/en-us/articles/30076656117655-Getting-Started-with-the-Official-UniFi-API) lists it. | Not controlled. See [Sound](#sound). |
| Hisense TVs | Depends on the TV's software: VIDAA, Google TV, Fire TV or Roku. | Decide per model. |
