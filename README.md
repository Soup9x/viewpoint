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
- **Keeps sign-ins safe.** Every connection is encrypted, and two-step sign-in is there for anyone who wants it. An admin can require it.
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

When it finishes, it shows a web address, a setup code and a certificate fingerprint.

Your browser warns you the first time you open the address. That's expected, because the certificate was made on your own server. Choose to continue. [Here's how to stop the warning.](#stop-the-browser-warning)

**2. Create the admin account.** Open the address and enter the setup code. A new install has no accounts and no default password. This step creates the only one, and it can't be repeated.

<img src="docs/images/first-setup.png" width="560" alt="First setup page asking for the setup code, business name and admin account">

**3. Create your roles.** The admin starts on the **People** page. Choose **Create a role**, start from Manager, Shift lead or Staff, or make your own, then change anything you like. A role can also be limited to certain rooms.

<img src="docs/images/new-role.png" width="560" alt="New role form with starting points and permissions">

**4. Add your people.** Give each person a role and a temporary password. They choose their own the first time they sign in.

**5. Draw your bar.** Open **Setup** and choose **Start with an empty floor plan** to clear the made-up bar. Then use **Edit layout** and **Add a TV**.

**6. Turn on two-step sign-in.** Do this for the admin account at least. [See how below.](#two-step-sign-in)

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
- **Only admin locked out:** on the server, run `docker exec viewpoint node src/server/reset-two-step.ts <username>`.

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

`npm run build`, then `npm start`. Data is kept in `data/viewpoint.db`. The first visit asks for the setup code printed in the terminal, then creates the admin account. It uses the same encryption as a real install, so your browser warns you once.

| Setting | Meaning |
| --- | --- |
| `--lan` | Accept connections from other devices. Without it, only this computer can connect. |
| `--port` or `PORT` | Port to use, 8080 by default |
| `VIEWPOINT_DB` | Where the database file lives |
| `VIEWPOINT_HOSTS` | Extra addresses or names for the certificate, separated by commas |
| `VIEWPOINT_ACME` | Another ACME directory address for trusted certificates, such as a test server. Let's Encrypt by default. |
| `VIEWPOINT_HTTPS=1` | Turns off Viewpoint's own encryption, for use behind a reverse proxy that already provides HTTPS. Make sure nothing else can reach the port. |

Certificates, the Cloudflare token and the key that protects two-step and Sonos secrets are in `data/keys`. Back it up together with the database, and keep both private.

### How it fits together

- `src/shared`: types and permissions used by both sides
- `src/server/engine.ts`: checks every command, sends it, tracks what each device reports, and handles undo and presets
- `src/server/devices.ts`: the small interface each device driver implements, and the simulator behind it today
- `src/server/audio`: speakers. `engine.ts` checks and queues commands, with one driver file per maker
- `src/server/auth.ts`: passwords, PINs, sessions, roles
- `src/server/two-step.ts`: authenticator codes, recovery codes and who must use them
- `src/server/tls.ts`: the certificates, and sending plain connections to HTTPS
- `src/server/trusted.ts`: the public certificate for a real domain name. `acme.ts` talks to Let's Encrypt and `cloudflare.ts` adds the DNS record
- `src/server/app.ts`: the web API and the live update stream
- `src/web`: the React app. Colors, fonts and logos in `styles.css` and `public` follow the Havron brand guide v1.0

Two rules hold everywhere. Viewpoint only sends control commands and never touches video. A device that can't report back is always labelled "Last sent", never shown as confirmed.

### Checks

`npm run typecheck`, `npm test`, and `npm run build && npm run e2e`. The browser tests need Chromium: `npx playwright install chromium`. To retake the pictures on this page, run `npm run build`, then `node docs/screenshots.mjs`.
