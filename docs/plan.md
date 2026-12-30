# Plan and open work

## Phases

| Phase | What it adds | Needs first |
| --- | --- | --- |
| 1. App with simulated TVs | Power, inputs, layout drawing, accounts, roles, presets, activity log | Built, in trial |
| 2. Pilot | Real power and input control on one TV of each brand, plus HTTPS | TV models, a server, a device network |
| 3. Launch | Power and inputs for every standalone TV, and power for the shared group | Any infrared hardware the pilot calls for |
| 4. Channels and events | DIRECTV channels and EverPass events | DIRECTV's written permission, EverPass API access |
| 5. Shared group and extras | Input switching for a group of TVs fed by one switch or matrix, Roku by infrared, sound | Equipment models |
| 6. Custom image on every TV | One image on all TVs at once | Research. It must replace the program, never sit on top of it |

## Known gaps

- No real device drivers. `Simulator` in `src/server/devices.ts` stands in for everything.
- No HTTPS. Sign-ins travel unencrypted, so use it only on a trusted network and with throwaway passwords.
- No scheduled backup. The installer makes a copy only before an update.
- The shared group's input is simulated as if its TVs switch it. In reality a switch or matrix in front of them probably does.
- Channel listings and games are made up.
- The installer was tested on a real Docker daemon, not yet on an Ubuntu Server machine.
- Without HTTPS, Android won't install Viewpoint as a full-screen app ([Chrome's rules](https://web.dev/articles/install-criteria)), and no phone can show a friendly page when the server can't be reached. iPhones can [add it as a web app](https://www.macrumors.com/how-to/save-safari-bookmark-web-app-iphone-home-screen/) now.
- Screens were tested in Chromium at phone, tablet and computer sizes, not on real phones or iPads.

## Phone app

Viewpoint on a phone is the same web app, added to the Home Screen. A store app would need Apple and Google accounts, reviews and a separate release for every change, and would control nothing more. Look at this again only if staff need alerts while the app is closed.

Keep phone screens simple: a TV's name and what it shows, and the few buttons staff use every shift. Setup details such as HDMI ports stay on bigger screens.

## Good review targets

- Sign-in, PIN lockout, sessions and role checks: `src/server/auth.ts`, `src/server/app.ts`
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
| Hisense TVs | Depends on the TV's software: VIDAA, Google TV, Fire TV or Roku. | Decide per model. |
