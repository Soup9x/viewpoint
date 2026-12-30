<p align="center"><img src="public/icon.svg" width="72" alt=""></p>
<h1 align="center">Viewpoint</h1>
<p align="center"><b>Every TV in the building, on one screen.</b><br>
See your whole bar from above, tap a TV, and turn it on or off or switch its input.</p>

![Overhead view of a bar with three TVs selected and power and input buttons beside it](docs/images/overhead.png)

> [!NOTE]
> **This is a development trial.** The TVs are simulated. Speakers you add on the **Sound** page are real, but that hasn't been tested on real speakers yet.

## What it does

- **Shows your bar from above.** Draw the rooms, bar counter, tables and doors, then put each TV where it really hangs.
- **Controls one TV or all of them.** Tap a few TVs, a room name or **Select all**, then pick power or an input. **Undo** takes back your last change.
- **Turns the sound up and down.** Set the volume, mute, or pause the music for each set of speakers.
- **Saves your favorites.** Presets set many TVs in one tap, such as opening or closing.
- **Gives everyone the right access.** You decide what each role can do, and the activity log shows who changed what.
- **Works on what you have.** Use a phone, tablet or computer. Nothing to install on them.

| Draw your own layout | On a phone |
| --- | --- |
| ![Layout editor with the bar counter selected](docs/images/layout.png) | <img src="docs/images/phone-list.png" width="190" alt="List of TVs on a phone"> <img src="docs/images/phone-map.png" width="190" alt="Overhead map on a phone"> |

## Get started

You need an Ubuntu server with [Docker](https://docs.docker.com/engine/install/ubuntu/), and the installer file `viewpoint-install.sh`. If nobody gave you the file, [make it yourself](#make-the-installer).

**1. Install it.** Copy the file to the server and run it:

```
scp viewpoint-install.sh you@your-server:
ssh -t you@your-server bash viewpoint-install.sh
```

When it finishes, it shows a web address and a setup code.

**2. Create the admin account.** Open the address and enter the setup code. A new install has no accounts and no default password. This step creates the only one, and it can't be repeated.

<img src="docs/images/first-setup.png" width="560" alt="First setup page asking for the setup code, business name and admin account">

**3. Create your roles.** The admin starts on the **People** page. Choose **Create a role**, start from Manager, Shift lead or Staff, or make your own, then change anything you like. A role can also be limited to certain rooms.

<img src="docs/images/new-role.png" width="560" alt="New role form with starting points and permissions">

**4. Add your people.** Give each person a role and a temporary password. They choose their own the first time they sign in.

**5. Draw your bar.** Open **Setup** and choose **Start with an empty floor plan** to clear the made-up bar. Then use **Edit layout** and **Add a TV**.

> [!IMPORTANT]
> Sign-ins aren't encrypted yet. Keep Viewpoint on your own network, never open its port to the internet, and don't reuse a password you care about.

### Add your speakers

Open **Sound** and choose **Add speakers**. Viewpoint looks for Bluesound and HEOS speakers on your network. Tap one, check its name and room, and save. If yours isn't listed, choose **Enter an address**.

| System | How it connects | What you need |
| --- | --- | --- |
| Bluesound and other BluOS players | Your own network | Nothing. It's found automatically. |
| Denon and Marantz with HEOS | Your own network | Nothing. They're found automatically. |
| Sonos | Sonos's cloud, so it needs the internet | A free developer key and an https redirect address, entered once |
| UniFi Play | Not available | Ubiquiti has no official way for other apps to control it. See [why, and a workaround](docs/plan.md#sound). |

- Viewpoint searches only when an admin opens **Add speakers**, and otherwise contacts only the speakers you added. The demo's speakers are pretend.
- The search reaches the network Viewpoint is on. Speakers on another network, or behind Docker's own network, need their address typed in.
- Reserve each speaker's address in your router so it doesn't change.
- Changes made in the maker's own app show up within 15 to 30 seconds, or about a minute for Sonos.
- If a speaker drops off, its card says **No answer** with what it last reported, and recovers by itself when the speaker is back.
- Play picks up whatever was on last. Choose the music in the maker's app.
- **Undo** and presets cover TVs only, not sound.
- Roles need **Change volume and music**. Roles you made before this was added don't have it, so turn it on under **People**.

### Good to know about the installer

- It uses port 8080, or the next free one up to 8099. Choose your own with `--port 9000`.
- To update, run a newer installer. Data is backed up first, and if the new version doesn't start, the old one comes back.
- `--uninstall` removes the app and keeps its data, which lives in the Docker volume `viewpoint-data`.
- `docker logs viewpoint` shows what it's doing, including the setup code until setup is finished.

### Make the installer

On a computer with [Node.js](https://nodejs.org) 22.18 or newer and Git, run `npm run package` in this folder. It creates `viewpoint-install.sh` with the app packed inside, so the server needs no GitHub sign-in.

## Just want to look around?

The demo skips setup and forgets everything when you stop it. You need [Node.js](https://nodejs.org) 22.18 or newer. In this folder:

```
npm install
npm run demo
```

Open http://localhost:8080. The demo comes with practice accounts so you can see how each role feels: `admin`, `manager`, `shift` and `staff`, all with the password `viewpoint-demo` and tablet PIN `2468`. They exist only in the demo.

Things to try:

1. As `shift`, tap a few TVs and switch their input. Then press **Undo**.
2. Tap **Select all**, then **Turn off**. It asks first, because the **Big Four** group's sound can feed the building's speakers.
3. As `staff`, try to change a TV outside the dining room.
4. As `admin`, open **Setup**, tap a TV, and use **Practice** to unplug it. Then try to change it.

To open it on a phone on the same Wi-Fi, run `npm run demo -- --lan` and use the address it prints. To preview channel picking, which comes after launch, run `npm run demo -- --channels`.

## For developers

Working on the code, or pointing a coding agent at it? Read [CLAUDE.md](CLAUDE.md) first, then [the plan and open work](docs/plan.md).

### Run it without Docker

`npm run build`, then `npm start`. Data is kept in `data/viewpoint.db`. The first visit asks for the setup code printed in the terminal, then creates the admin account.

| Setting | Meaning |
| --- | --- |
| `--lan` | Accept connections from other devices. Without it, only this computer can connect. |
| `--port` or `PORT` | Port to use, 8080 by default |
| `VIEWPOINT_DB` | Where the database file lives |
| `VIEWPOINT_HTTPS=1` | Set when Viewpoint is behind HTTPS, so sign-in cookies are only sent securely |

Put it behind HTTPS before real staff use it over Wi-Fi. That is part of phase 2.

### How it fits together

- `src/shared`: types and permissions used by both sides
- `src/server/engine.ts`: checks every command, sends it, tracks what each device reports, and handles undo and presets
- `src/server/devices.ts`: the small interface each device driver implements, and the simulator behind it today
- `src/server/audio`: speakers. `engine.ts` checks and queues commands, with one driver file per maker
- `src/server/auth.ts`: passwords, PINs, sessions, roles
- `src/server/app.ts`: the web API and the live update stream
- `src/web`: the React app

Two rules hold everywhere. Viewpoint only sends control commands and never touches video. A device that can't report back is always labelled "Last sent", never shown as confirmed.

### Checks

`npm run typecheck`, `npm test`, and `npm run build && npm run e2e`. The browser tests need Chromium: `npx playwright install chromium`. To retake the pictures on this page, run `npm run build`, then `node docs/screenshots.mjs`.
