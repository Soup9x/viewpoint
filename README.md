<p align="center"><img src="public/icon.svg" width="72" alt=""></p>
<h1 align="center">Viewpoint</h1>
<p align="center"><b>Every TV in the building, on one screen.</b><br>
See your whole bar from above, tap a TV, and turn it on or off or switch its input.</p>

![Overhead view of a bar with three TVs selected and power and input buttons beside it](docs/images/overhead.png)

> [!NOTE]
> **This is a development trial.** Every TV is simulated until you [connect a real one](#connect-your-real-tvs). Control of real TVs is new and has only been tested against software that imitates them. Speakers you add on the **Sound** page are real too, and just as untested. Try one of each before relying on them.

## What it does

- **Shows your building from above.** Use a photo of your floor plan or draw the rooms yourself, then put each TV where it really hangs.
- **Controls one TV or all of them.** Tap a few TVs, a room name or **Select all**, then pick power or an input. **Undo** takes back your last change.
- **Finds the game.** Pick a game and the TVs that should show it. Viewpoint switches them to DIRECTV and tells you which channel to set on the box. [It can't change the channel itself yet.](#find-a-game)
- **Turns the sound up and down.** Set the volume, mute, or pause the music for each set of speakers.
- **Saves your favorites.** One tap on a preset sets the TVs, the volume and which speakers are muted, such as for game day or closing.
- **Opens and closes by itself.** [Schedules](#set-a-schedule) use a preset or turn every TV off at set times, with exceptions for holidays and late nights.
- **Gives everyone the right access.** You decide what each role can do, and the activity log shows who changed what.
- **Keeps sign-ins safe.** Every connection is encrypted, and two-step sign-in is there for anyone who wants it. An admin can require it.
- **Works on what you have.** Use a phone, tablet or computer. Nothing to install on them.

| Draw your own layout | On a phone |
| --- | --- |
| ![Layout editor with the bar counter selected](docs/images/layout.png) | <img src="docs/images/phone-list.png" width="190" alt="List of TVs on a phone"> <img src="docs/images/phone-map.png" width="190" alt="Overhead map on a phone"> |

## Get started

You need a server running Ubuntu or Debian, on the same network as the TVs, with internet access and 2 GB of free space. The installer adds [Docker](https://docs.docker.com/engine/) if it's missing, and everything else Viewpoint needs runs inside it.

**1. Install it.** Sign in to the server and run these two lines:

```
curl -fsSLo viewpoint-install.sh https://raw.githubusercontent.com/Soup9x/viewpoint/main/deploy/install.sh
bash viewpoint-install.sh
```

It downloads the newest version and takes a few minutes. No internet on the server? [Make an installer with the app packed inside.](#install-without-github)

When it finishes, it shows a web address, a setup code and a certificate fingerprint.

Your browser warns you the first time you open the address. That's expected, because the certificate was made on your own server. Choose to continue. [Here's how to stop the warning.](#stop-the-browser-warning)

**2. Create the admin account.** Open the address and enter the setup code. A new install has no accounts and no default password. This step creates the only one, and it can't be repeated.

<img src="docs/images/first-setup.png" width="560" alt="First setup page asking for the setup code, business name and admin account">

**3. Create your roles.** The admin starts on the **People** page. Choose **Create a role**, start from Manager, Shift lead or Staff, or make your own, then change anything you like. A role can also be limited to certain rooms.

<img src="docs/images/new-role.png" width="560" alt="New role form with starting points and permissions">

**4. Add your people.** Give each person a role and a temporary password. They choose their own the first time they sign in.

**5. Add your floor plan.** Open **Setup** and choose **Start with an empty floor plan** to clear the made-up bar. Then pick either way, or both:

- **Use a picture:** choose a photo of a paper plan, a fire exit map or a screenshot, and drag the corners to crop it. For a PDF, take a screenshot of it first. The picture is stored only on your own server.
- **Draw it:** choose **+ Room** and drag from corner to corner, then name it. Walls, doors, tables and the bar counter work the same way. **Undo last edit** takes back a mistake.

Draw a room over each part of the picture where you want to control the TVs together or limit who can change them. Then choose **+ TV** and drag each TV to where it hangs. Nothing you draw changes for staff until you choose **Save layout**. New TVs are the exception: they're added right away. To take something off, select it and choose **Remove** or press Delete. **Undo last edit** brings it back until you save. Turn off **Staff see the picture too** to use the picture only as a guide to draw over.

<img src="docs/images/floor-plan-picture.png" width="560" alt="Cropping a made-up floor plan picture by dragging its corners">

**6. Connect your TVs.** See [Connect your real TVs](#connect-your-real-tvs).

**7. Turn on two-step sign-in.** Do this for the admin account at least. [See how below.](#two-step-sign-in)

> [!IMPORTANT]
> Keep Viewpoint on your own network and never forward its port from the internet. If you want to reach it from home, use a [Cloudflare tunnel](#reach-it-from-outside-optional).

## Put it on your phone

Viewpoint runs in the phone's browser, so there's nothing to get from an app store.

1. On a computer, open Viewpoint at the server's address, choose your name at the top right, then **Open on a phone**. It shows a code to scan.
2. Join the same Wi-Fi on the phone and scan the code. Continue past the certificate warning and sign in.
3. Tap **More**, then **Trust this device**, and follow the steps for your phone. This [stops the warning](#stop-the-browser-warning). If you [requested a certificate](#request-a-certificate), there's no warning and you skip this step.
4. Add it to the Home Screen. **iPhone:** in Safari, tap Share, then **Add to Home Screen**. **Android:** in Chrome, open the menu, then **Add to Home screen**.
5. Open Viewpoint from its new icon and sign in.

On a phone it works on your own Wi-Fi, or through a [tunnel](#reach-it-from-outside-optional) if you've set one up. The icon is meant to open Viewpoint full screen. That hasn't been tried on real phones yet, and Android may open it in a Chrome tab instead.

## Keeping it secure

### Two-step sign-in

Open your name, or **More** on a phone, and choose **Turn on two-step sign-in**. After your password, you enter a 6-digit code from an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password.

<img src="docs/images/two-step.png" width="560" alt="Two-step sign-in setup with a QR code and a box for the 6-digit code">

You also get ten recovery codes. Keep them somewhere other than your phone.

- **Require it:** an admin can require it for everyone, or only for some roles, at the bottom of **People**. Anyone who doesn't have it sets it up before they can do anything else.
- **Shared tablets:** PINs keep working on tablets an admin approved. The approved tablet counts as the second step.
- **Lost phone:** sign in with a recovery code. If those are gone too, an admin can open the person under **People** and choose **Reset two-step sign-in**.
- **Only admin locked out:** on the server, run `docker exec -u node viewpoint node src/server/reset-two-step.ts <username>`.

### Stop the browser warning

There are two ways. [Requesting a certificate](#request-a-certificate) works on every device at once, but needs a domain you own. Without one, trust each device by hand:

Open your name and choose **Trust this device**. It has the certificate to download, steps for each kind of device, and a fingerprint to compare with the one the installer showed. You do this once per device.

The certificate can only vouch for private addresses and local names, never for public websites. Give your server a fixed address. If the address changes, run the installer again.

### Request a certificate

With a name such as `viewpoint.example.com`, phones open Viewpoint without a warning and with nothing to install. As an admin, open **Setup** and choose **Request a certificate**. It takes you through four steps, and you can stop and come back at any point.

You need a domain you own and access to its DNS settings, and the server needs to reach the internet. The certificate is free and comes from [Let's Encrypt](https://letsencrypt.org). Nothing is opened to the internet: Let's Encrypt checks a record in your domain's public DNS and never connects to your server.

1. **Choose a name.** Put any word in front of your domain. Your website and email aren't affected.
2. **Prove it's yours.** This depends on where your domain's DNS is managed:
   - **Cloudflare:** paste an API token with **Zone Read** and **DNS Edit**, limited to that one domain. Viewpoint adds the record, removes it again, and renews by itself.
   - **Anywhere else:** Viewpoint shows a TXT record to add. You do this again at each renewal, and admins see a warning when it's time. That's every two months today, and more often as Let's Encrypt [shortens its certificates](https://letsencrypt.org/2026/10/07/64-day-certs).
3. **Get the certificate.** Viewpoint fetches and installs it. If something goes wrong, it says what and what to do.
4. **Connect your network.** Point the name at your server's own address, in one of two ways:
   - **On your own DNS server**, if you run one, such as a firewall, router or Pi-hole. If you have to add the whole domain there, set it to pass on names it doesn't know, often called non-authoritative. Otherwise the rest of your domain stops opening on that network.
   - **At your DNS company**, next to your domain's other records. Anyone can then look up the server's private address, but can't reach it from outside. Some routers block this until you allow the name under DNS rebind protection.

Viewpoint notices when a device opens the new address, and the request is done.

**To leave out the port:** the address is `https://viewpoint.example.com:8080` until you run the installer again with `--port 443`. Then it's `https://viewpoint.example.com`.

Good to know:

- People sign in again at the new address, and shared tablets need approving again.
- The old address keeps working, with its warning.
- The name appears in public certificate lists.
- If your firewall inspects encrypted traffic, exempt `acme-v02.api.letsencrypt.org` and `api.cloudflare.com` for this server.
- If one phone can't open the name, turn off Private DNS, iCloud Private Relay or a VPN on it. Those skip your DNS server.
- If only some devices can't open it, add any TXT record for the name itself, such as `viewpoint.example.com` with the value `internal`, at your DNS company. Your own DNS server may pass lookups it has no answer for, such as IPv6, to public DNS, and a few devices give up if that says the name doesn't exist.
- If the certificate ever runs out, open Viewpoint by its IP address and renew it in **Setup**.

### Reach it from outside (optional)

Viewpoint is ready for a [Cloudflare tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/), but nothing is set up for you. The rules for anyone coming through one are stricter, and they switch on by themselves:

- Only people with two-step sign-in can get in.
- First setup, PINs and tablet approval are refused.
- Password guesses against one account are counted together, wherever they come from.

To connect one, point the tunnel at `https://localhost:8080` when `cloudflared` runs on the same server. Leave certificate checking on, and set **CA Pool** to a copy of Viewpoint's certificate:

```
curl -k https://localhost:8080/api/certificate -o viewpoint.crt
```

Putting [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/) in front adds another sign-in before anyone reaches Viewpoint. We recommend it.

## Connect your real TVs

Put the Viewpoint server on the same network as the TVs. It talks to them directly, with no cloud account. For each TV:

1. Give the TV a fixed address in your router, so it doesn't change later.
2. Get the TV ready, using the table below.
3. In Viewpoint, open **Setup**, tap the TV and choose **Connect a real TV**. Viewpoint looks for TVs on your network. Pick yours, or enter its kind and address.
4. Check that each input's HDMI number matches the real cables, then try power and inputs.

| TV | Get it ready | When you connect |
| --- | --- | --- |
| LG smart TV (webOS) | Allow turning it on over the network, often called **TV On With Mobile** or **Mobile TV On** | Choose **Yes** on the TV when it asks |
| Sony BRAVIA | In the network settings, turn on **Pre-Shared Key** under IP control and make one up. Turn on **Control remotely** | Enter the Pre-Shared Key |
| Samsung business display | Turn on network standby | Enter its PIN, if it has one |
| Samsung home TV, Hisense, Roku TV | Use [infrared](#tvs-that-need-infrared). [Here's why](docs/plan.md#what-each-vendor-allows) | Choose **Another TV, by infrared** |

What to expect:

- A command counts only once the TV reports the change, so you may see "Sending" for a few seconds. Turning a TV on can take up to 25.
- Many TVs leave the network when they're off. Viewpoint then shows **Off** with **Last sent**, because it can't check.
- TVs you haven't connected stay simulated and are marked **Practice**.
- If a TV won't turn on, check its network setting above. It also has to be on the same network as the server, because the wake-up signal doesn't cross into another one.
- Searching only finds TVs that are on and announce themselves. Some Samsung business displays may not, so enter their address. A firewall on the server can also block the answers.
- The DIRECTV, EverPass and Roku boxes are never contacted. Viewpoint only switches the TV to their input.

### TVs that need infrared

For these you need a Global Caché infrared sender on the same network, such as an iTach IP2IR, Flex or Global Connect. One sender has up to three outputs, and each output controls one TV.

1. Give the sender a fixed address in your router.
2. Stick one of its emitters over the TV's remote sensor and plug it into an output.
3. In **Setup**, tap the TV, choose **Connect a real TV**, then **Another TV, by infrared**. Pick the brand, the sender's address and the output, and say whether the TV is on.
4. Try on, off and each input while you watch the TV.

Infrared only goes one way. Viewpoint shows the last thing it sent, marked **Last sent**, and can't notice if someone uses the TV's own remote. After turning a TV on, it waits 12 seconds before switching the input, because TVs ignore their remote while they start. HDMI 4 isn't available on Roku TVs.

### Try the first TV of each brand

The LG, Sony, Samsung and infrared code has only been tested against pretend TVs. Before connecting them all, take one TV of each brand and go through this list while the bar is closed. Stand where you can see the TV.

1. **Find:** with the TV on, does it appear in the list under **Connect a real TV**? Note its model either way.
2. **Connect:** does it connect? On an LG, does the question appear on the screen?
3. **Off and on:** turn it off, wait a minute, then turn it on. How many seconds does each take?
4. **Overnight:** leave it off for a few hours, then turn it on. Some TVs sleep more deeply after a while.
5. **Inputs:** try every input. Does the TV show the one Viewpoint says?
6. **TV's own remote:** change the input and power with it. Does Viewpoint show the change within about 10 seconds? Infrared TVs won't.
7. **Undo:** switch the input, then press **Undo**.
8. **Unplugged:** pull the TV's power for a minute. Does Viewpoint say there's a problem, and recover afterwards? If it was off, **Last sent** is right.

If something fails, write down the brand, model, step and the exact message, and send them to whoever looks after Viewpoint for you. Keep them off GitHub, because this repository is public. Logs can hold names and network addresses, so the same goes for those.

## Make a preset

Set the TVs the way you want them, open **Presets** and choose **New preset**. It saves whether each TV is on, and its input. Under **Speakers**, pick the ones it should set, then choose their volume and whether they're muted. Anything you leave out stays as it is.

Someone who uses a preset only changes the TVs and speakers their role allows. Viewpoint tells them what it left alone.

## Set a schedule

<img src="docs/images/schedules.png" width="560" alt="Schedules page with opening and closing times and a holiday">

Open **Schedules** (under **More** on a phone) and choose **New schedule**. Pick a preset or **Turn every TV off**, then a time and days.

- **Stay open late tonight:** choose **Change once** on the closing schedule and enter a new time, or skip it.
- **Holidays and other days:** choose **Add a day**. Mark it closed, or change what runs and when.
- **After midnight:** times before 5:00 AM belong to the night before. Friday's 1:30 AM closing runs early on Saturday.
- **Time zone:** it comes from the device that saves the first schedule. Change it at the bottom of the page.
- **No questions asked:** a schedule doesn't stop to ask before changing the building's sound.
- **If the server was off:** a schedule less than 15 minutes late still runs. After that it's skipped, and **Activity** says so.
- **If a TV doesn't answer:** the TV shows it, and so does **Activity**. A schedule doesn't try again.

Roles need **Set schedules for the whole building**. Roles you made before this was added don't have it, so turn it on under **People**. People limited to certain rooms can't set schedules.

## Add your speakers

Open **Sound** and choose **Add speakers**. Viewpoint looks for Bluesound and HEOS speakers on your network. Tap one, check its name and room, and save. If yours isn't listed, choose **Enter an address**.

| System | How it connects | What you need |
| --- | --- | --- |
| Bluesound and other BluOS players | Your own network | Nothing. It's found automatically. |
| Denon and Marantz with HEOS | Your own network | Nothing. They're found automatically. |
| Sonos | Sonos's cloud, so it needs the internet | A free developer key and an https redirect address, entered once |
| UniFi Play | Not available | Ubiquiti has no official way for other apps to control it. See [why, and a workaround](docs/plan.md#sound). |

- Viewpoint searches only when an admin opens **Add speakers**, and otherwise contacts only the speakers you added. The demo's speakers are pretend.
- The search reaches the network Viewpoint is on. Speakers on another network need their address typed in.
- Reserve each speaker's address in your router so it doesn't change.
- Changes made in the maker's own app show up within 15 to 30 seconds, or about a minute for Sonos.
- If a speaker drops off, its card says **No answer** with what it last reported, and recovers by itself when the speaker is back.
- Play picks up whatever was on last. Choose the music in the maker's app.
- A [preset](#make-a-preset) can set volume and mute, and **Undo** puts both back. **Undo** doesn't cover changes made on the **Sound** page, and presets never start or pause music.
- Roles need **Change volume and music**. Roles you made before this was added don't have it, so turn it on under **People**.

### Find a game

**Games** lists the day's games with their DIRECTV channel numbers. Pick a game, tap the TVs, and Viewpoint turns them on and switches them to DIRECTV. Then it shows the channel to set with the DIRECTV remote.

| Part | Works now? |
| --- | --- |
| Finding a game and its channel | Yes, once an admin connects the listings below. Not tried with a real key yet. |
| Turning the TVs on and switching them to DIRECTV | Yes, like any other input change. |
| Changing the DIRECTV channel | No. DIRECTV has to give written permission first. |
| EverPass games | No. EverPass has to approve access first. |

To connect the listings:

1. Get a paid key from [TheSportsDB](https://www.thesportsdb.com/pricing). Its free key returns only one game and isn't for daily use. Each business needs its own key.
2. As an admin, open **Games**, choose **Connect game listings** and paste the key. Viewpoint asks TheSportsDB for US listings about once an hour. It sends only the date and your key.
3. Choose **Set up** and check the channel numbers against your own box. Add your local ABC, CBS, FOX and NBC stations, and any regional sports channels you get.

A listed game can still be blacked out in your area or missing from your package. In the demo, the games are made up.

### Try your first real speaker

Nobody has tried Viewpoint on a real speaker yet. Do this once for each brand, when the room is empty and the volume is low.

1. Play some music from the maker's own app.
2. Open **Sound**, choose **Add speakers**, and add the speaker. Note whether it was found or you had to type its address.
3. Check that the card shows the same volume as the maker's app.
4. Move the volume a little, then press **Mute**, **Unmute**, **Pause** and **Play**. Listen each time. On Bluesound, check **Mute** first, because the maker's instructions contradict themselves about it.
5. Change the volume in the maker's app. The card should follow within 30 seconds, or about a minute for Sonos.
6. If the speaker is grouped with others, check which ones change. Volume and mute should change only the one you picked. Pause and play affect its whole group.
7. Unplug the speaker, then change its volume in Viewpoint. The card should say **No answer**. Plug it back in, and the card should recover by itself.

If a step went wrong, describe it in [the plan](docs/plan.md#sound) by brand only. Keep your models, software versions, addresses and serial numbers off GitHub, because this repository is public.

## Check on the server

Admins get a separate **server console** for the technical side: how busy the server is, whether TVs are answering, errors, logs, the installed version and backups.

<img src="docs/images/console-overview.png" width="720" alt="Server console with a warning about one TV, server usage charts and disk space">

Open Viewpoint on a computer, choose your name, then **Server console**. Or add `/console` to the address.

- **Admins only.** Everyone else is refused by the server, whatever permissions their role has. It needs a password sign-in, not a PIN.
- **Not in the phone app.** Phones have no link to it and are sent back to the TVs.
- **Updates:** it can ask GitHub whether there's a newer version, only when you press the button. Installing one still happens on the server.
- **Logs** say when Viewpoint started and stopped, what went wrong, why a TV or speaker didn't answer, and when an update failed. They're kept in the data folder, at most about 4 MB, with passwords, codes and keys taken out. Look through a downloaded log before you share it, because it can still name TVs and network addresses.

## Good to know about the installer

- It uses port 8080, or the next free one up to 8099. Choose your own with `--port 9000`. With `--port 443` the address needs no number at the end.
- It shares the server's own network, so it can wake sleeping TVs. If the server's firewall is on, allow the port, such as `sudo ufw allow 8080/tcp`.
- To update, run the same two lines again. Data is backed up first, and if the new version doesn't start, the old one comes back and the server console's log says why.
- If Docker is missing, it installs `docker.io` from Ubuntu's or Debian's own packages, so it gets security updates with the rest of the server. On other kinds of Linux, install Docker yourself first.
- It builds the app in a throwaway container, so nothing else is added to the server.
- If your firewall inspects encrypted traffic, add its certificate to the server first: copy it to `/usr/local/share/ca-certificates/` with a name ending in `.crt`, run `sudo update-ca-certificates`, and restart Docker if it's already installed. The installer passes it on to Viewpoint.
- `--ref some-branch` installs a branch, tag or commit other than `main`, to try something out.
- `--uninstall` removes the app and keeps its data, which lives in the Docker volume `viewpoint-data`.
- `docker logs -f viewpoint` follows the log on the server. It has the same lines as the server console, plus the setup code until setup is finished. Docker keeps at most about 30 MB, and an update starts it fresh. The server console's log carries on.
- If your Docker sends logs to a central place, such as journald or syslog, Viewpoint's go there too.

### Install without GitHub

On a computer with [Node.js](https://nodejs.org) 22.18 or newer and Git, run `npm run package` in this folder. It creates `viewpoint-install.sh` with the app packed inside, so the server never contacts GitHub or npm. It still needs Docker, and Docker Hub the first time. Copy it over and run it:

```
scp viewpoint-install.sh you@your-server:
ssh -t you@your-server bash viewpoint-install.sh
```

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

`npm run build`, then `npm start`. Data is kept in `data/viewpoint.db`. The first visit asks for the setup code printed in the terminal, then creates the admin account. It uses the same encryption as a real install, so your browser warns you once.

| Setting | Meaning |
| --- | --- |
| `--lan` | Accept connections from other devices. Without it, only this computer can connect. |
| `--port` or `PORT` | Port to use, 8080 by default |
| `VIEWPOINT_DB` | Where the database file lives |
| `VIEWPOINT_HOSTS` | Extra addresses or names for the certificate, separated by commas |
| `VIEWPOINT_ACME` | Another ACME directory address for trusted certificates, such as a test server. Let's Encrypt by default. |
| `VIEWPOINT_HTTPS=1` | Turns off Viewpoint's own encryption, for use behind a reverse proxy that already provides HTTPS. Make sure nothing else can reach the port. |

Certificates, the Cloudflare token and the key that protects two-step secrets, TV keys and the Sonos sign-in are in `data/keys`. Back it up together with the database, and keep both private.

### How it fits together

- `src/shared`: types and permissions used by both sides
- `src/server/engine.ts`: checks every command, sends it, tracks what each device reports, and handles undo
- `src/server/presets.ts`: presets across TVs and speakers, and undoing both
- `src/server/schedules.ts`: when schedules run, special days and time zones
- `src/server/devices.ts`: the small interface each device driver implements, and the simulator
- `src/server/drivers/`: real TVs. `lan.ts` does the waking, waiting and checking for every brand, and each brand has one file for its protocol. `find.ts` looks for TVs on the network. `infrared.ts` holds the infrared codes and the Global Caché sender
- `src/server/discover.ts`: searching the building's network, shared by TVs and speakers
- `src/server/audio`: speakers. `engine.ts` checks and queues commands, with one driver file per maker
- `src/server/games`: game listings and DIRECTV channel numbers. It never contacts a box
- `src/server/auth.ts`: passwords, PINs, sessions, roles
- `src/server/two-step.ts`: authenticator codes, recovery codes and who must use them
- `src/server/tls.ts`: the certificates, and sending plain connections to HTTPS
- `src/server/trusted.ts`: the public certificate for a real domain name. `acme.ts` talks to Let's Encrypt and `cloudflare.ts` adds the DNS record
- `src/server/app.ts`: the web API and the live update stream
- `src/server/console.ts`, `monitor.ts` and `server-log.ts`: the server console's routes, measurements and log
- `src/web`: the React app. Colors, fonts and logos in `styles.css` and `public` follow the Havron brand guide v1.0. `src/web/console` is the server console, a separate page that staff never load

Two rules hold everywhere. Viewpoint only sends control commands and never touches video. A device that can't report back is always labelled "Last sent", never shown as confirmed.

### Checks

`npm run typecheck`, `npm test`, and `npm run build && npm run e2e`. The browser tests need Chromium: `npx playwright install chromium`. To retake the pictures on this page, run `npm run build`, then `node docs/screenshots.mjs`.
