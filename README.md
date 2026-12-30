# Viewpoint

One screen to run every TV in the building: power, source and channel, from a phone, tablet or computer.

**This is a development trial.** Every TV and box is simulated, and nothing here can reach real equipment yet. Don't run a business on it.

Contributing, or pointing a coding agent at this? Start with [CLAUDE.md](CLAUDE.md), then [the plan and open work](docs/plan.md).

## Try it

You need [Node.js](https://nodejs.org) 22.18 or newer. In this folder:

```
npm install
npm run demo
```

Open http://localhost:8080 and sign in as `admin`, `manager`, `shift` or `staff`. The password is `viewpoint-demo`, and the PIN for shared tablets is `2468`. Everything resets when you stop it.

To use it from a phone or tablet on the same Wi-Fi, run `npm run demo -- --lan` and open the address it prints. Your computer's firewall may ask you to allow it.

### A pretend shift

1. As `shift`, tap a few TVs, or a room name, then turn them on or off or pick an input. Press **Undo**.
2. Tap **Select all**, then **Turn off**. It asks first, because the **Big Four** group's sound can feed the building's speakers.
3. As `staff`, try to change a TV outside the dining room.
4. As `admin`, open **Setup**, then **Edit layout**. Add a bar counter, tables or walls, and drag the TVs to where they hang.
5. In **Setup**, tap a TV and use **Practice** to unplug it. Then try to change it.
6. In **Setup**, approve your tablet, then sign out to see the name and PIN screen.

**Start with an empty floor plan** in Setup removes the made-up bar so you can draw the real one.

### Channels come after launch

Launch covers power and inputs, so Viewpoint contacts only the TVs. To preview game and channel picking, run `npm run demo -- --channels`.

## Install it on a server

For an Ubuntu server with Docker. Make the installer with `npm run package`, copy the one file over, and run it:

```
scp viewpoint-install.sh you@your-server:
ssh -t you@your-server bash viewpoint-install.sh
```

It prints the address and a setup code for creating the first admin account. The app is packed inside the file, so the server needs no GitHub sign-in and no npm, only Docker Hub the first time.

- It uses port 8080, or the next free one up to 8099. Choose your own with `--port 9000`.
- To update, run a newer installer. Data is backed up first, and if the new version doesn't start, the old one comes back.
- `--uninstall` removes the app and keeps its data, which lives in the Docker volume `viewpoint-data`.
- `docker logs viewpoint` shows what it's doing, including the setup code until setup is finished.

Sign-ins travel unencrypted until HTTPS is added in phase 2. Don't open the port to the internet.

## Run it with saved data

`npm run build`, then `npm start`. Data is kept in `data/viewpoint.db`. The first visit asks for the setup code printed in the terminal, then creates the admin account.

| Setting | Meaning |
| --- | --- |
| `--lan` | Accept connections from other devices. Without it, only this computer can connect. |
| `--port` or `PORT` | Port to use, 8080 by default |
| `VIEWPOINT_DB` | Where the database file lives |
| `VIEWPOINT_HTTPS=1` | Set when Viewpoint is behind HTTPS, so sign-in cookies are only sent securely |

Put it behind HTTPS before real staff use it over Wi-Fi. That is part of phase 2.

## How it fits together

- `src/shared`: types and permissions used by both sides
- `src/server/engine.ts`: checks every command, sends it, tracks what each device reports, and handles undo and presets
- `src/server/devices.ts`: the small interface each device driver implements, and the simulator behind it today
- `src/server/auth.ts`: passwords, PINs, sessions, roles
- `src/server/app.ts`: the web API and the live update stream
- `src/web`: the React app

Two rules hold everywhere. Viewpoint only sends control commands and never touches video. A device that can't report back is always labelled "Last sent", never shown as confirmed.

## Checks

`npm run typecheck`, `npm test`, and `npm run build && npm run e2e`. The browser tests need Chromium: `npx playwright install chromium`.
