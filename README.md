# Hoptics Scope

A command deck for your [openHop](https://github.com/openhop-dev/openhop_repeater) MeshCore repeater, in the Hoptics look, with a Meshtastic node alongside if you have one. Made by Bluffs.

- **Command Deck:** a dashboard you arrange yourself. Move, resize, hide and add widgets: repeater health, traffic, noise floor, packet mix, where packets went, direct neighbours and nodes known, Pi health, a big clock, latest packets, a mini map, alerts, Hoptics Network, your Meshtastic node, and both chats. Many charts can switch style (stacked area, heatmap, Sankey flow, honeycomb, radar, link quality). **Wall display** mode fills the screen. Every tile opens a deeper view.
- **Meshtastic:** plug a Meshtastic node into the Pi's USB or into your computer (with **Hoptics Link**), point Scope at one on your Wi-Fi, or sign in to a **Hoptics MT** radio's own dashboard with its PIN. See its battery, channel use, airtime, node list, map, telemetry and 24-hour health, and chat on Meshtastic.
- **Doppler map:** the nodes your repeater has heard on a zoomable map with a radar sweep. Live packets travel their real paths as LoRa chirps shaped by your radio settings (SF, bandwidth, coding rate).
- **Live Traffic:** a live list of packets your repeater hears, with filters and a plain-English story for each one.
- **Chat on both meshes:** MeshCore (through your companion, with Message Detective: whether it went out, how many repeaters passed it on, whether it was delivered, and a **✓ Verified** mark once enough Hoptics Network observers heard it) and Meshtastic (channels and direct messages, with delivered and relayed status) side by side, or one at a time.
- **Reach:** where your packets go. Follow one hop by hop on a map, test a new node and get a plain answer, see who hears you and who you hear, and keep a log of everything your repeater sends on. See [How to use Reach](#how-to-use-reach).
- **Insights:** what uses your channel's airtime, whether a change you made helped, and which channels are active nearby. See [How to use Insights](#how-to-use-insights).
- **Hoptics Network:** what your region's observers hear, your Hoptics boards included, next to what your repeater hears. Reads a CoreScope live feed or an MQTT broker you choose. Read-only and off until you pick a source. Optional **Make my own broker** guide sets up a password-protected MQTT broker on your Pi for your own boards.
- **Help:** plain answers for people setting up MeshCore: why nobody sees a node, whether a message arrived, what the numbers mean. Checked against MeshCore 1.19.0 and openHop 1.1.5.
- **Alerts desk:** US National Weather Service alerts (United States only) and USGS earthquakes for your area. New alerts pop up ready to send to your alert channel. Nothing is ever sent automatically.

## Requirements

- An openHop Repeater, version 1.1.2 or newer, with the Plugins page (System > Plugins). **Trace a route** needs 1.1.5.
- Your repeater's location set in openHop (for the map, distances and alerts).
- A companion set up in openHop (for MeshCore chat and Message Detective).
- Optional: a Meshtastic node (for the Meshtastic page and chat): on the Pi's USB, on your computer's USB with Hoptics Link running, on the same Wi-Fi with its Wi-Fi turned on, or a Hoptics MT radio on the same Wi-Fi.
- Internet on the Pi (for weather and earthquake alerts, and Hoptics Network) and in your browser (only if you turn on the street map).

## Install

1. Download the latest `hoptics_scope-*.whl` from [Releases](../../releases).
2. In the openHop dashboard: **System → Plugins → Install wheel**, pick the file.
3. **Enable**, then **Start** (the alerts service). The repeater keeps running.
4. Open `http://<your-repeater>:8000/plugins/hoptics.scope/`.
5. **Alerts → Use repeater location → Save** to turn on alerts for your area.

You must be signed in to the openHop dashboard; Scope uses the same login.

**Updating:** install the new `.whl` the same way, then press **Restart** on Hoptics Scope in the Plugins list. Installing alone doesn't restart Scope's service, so the old version keeps running until you do. Scope shows a reminder at the top of the page until it's restarted.

## How to use it

| Page | What you can do |
| --- | --- |
| Command Deck | Tap a tile, chart or bar for detail and time ranges (1h to 7d); the Direct neighbours tile opens the map. **Direct neighbours** counts the repeaters your repeater has heard directly (zero hops). openHop keeps that mark for good, so the tile also says how many passed it packets in the last day; **nodes known** is every node whose advert it has heard, from any distance. Tap a packet type to filter Live Traffic. **Chart styles:** charts with small buttons in their corner can be shown another way; the first button is the default and your pick is remembered in this browser. **Traffic:** Stacked (sent and dropped add up to everything received), Lines, or Week heatmap (busy hours by day). **Where packets went:** Flow (heard, then forwarded or dropped, then why; tap a reason for details) or Bars. **Nodes chart:** Table (latest 10 with signal bars), Honeycomb (every node as one cell, green good, amber fair, red weak, grey not heard for a day), Radar, or Link quality (SNR against RSSI; dots in *Loud but noisy* hint at local interference). **Counts** (heard, sent, per hour, per minute) are added up from the packets openHop stored, not from its chart feed, so they match its database. Charts show no data, rather than zero, for the time before your repeater's first stored packet. **Noise floor:** Line or Week heatmap. Tap any node to open it. |
| Live Traffic | Filter by type or outcome, search by hash, pause. Tap a packet for its story, path and raw bytes. |
| Scope & Nodes | Scroll or pinch to zoom, drag to move, **FIT** to zoom to nodes within about 250 miles. **Direct neighbours only** on the Nodes list shows just the repeaters heard directly. Only nodes that share a location appear on the map. Tap a node for link quality and distance; a Message button appears when Chat is connected and it's one of your contacts. Dotted trails are likely routes (a short hop code matched more than one repeater). |
| Command Deck → Customize | **Customize** shows a toolbar on every widget: drag it (or use the arrows) to move it, pick a size (S, M, L, XL, Full), or × to hide it. **Add widget** lists everything you can add. **Reset** goes back to the default. **Make this the default for everyone** shares your layout with other browsers that haven't customised theirs. **Done** to finish. Your layout is saved in this browser. |
| Command Deck → Wall display | Fills the screen with just the deck, for a spare monitor or tablet. Press Esc or the × in the corner to leave. |
| Meshtastic | **Connect a Meshtastic node:** pick **Node Wi-Fi** (the node's address on your network, port 4403), **Hoptics MT** (a radio running Hoptics MT, see [Hoptics MT radios](#hoptics-mt-radios)), **My computer** (a node plugged into your computer, see [Hoptics Link](#hoptics-link-a-node-plugged-into-your-computer)) or **Pi USB** (plug the node into the Pi, then pick it from the list; ports another program has open are greyed out), then **Save and connect**. Then: the node's battery, channel use and airtime, packets in and out, noise floor, a 24-hour health chart, a map of nodes that share a position, and every node with hardware, role, SNR, hops, distance and battery. Tap a node for its details, sensors and a **Message** button. **Change** switches the connection. |
| Chat | **Both** shows MeshCore and Meshtastic side by side; **MeshCore** or **Meshtastic** shows one, full size. Each box sends on its own mesh. MeshCore: **Connect** takes the companion link (the MeshCore app is signed out while Scope holds it), tap the status on a sent message to open Message Detective, **Release link** gives it back. **Direct** lists everyone you have direct messages with, newest first, with a count of unread ones; **Channels** lists your channels; **Contacts** lists people first, then repeaters, rooms and sensors. The search box looks through all three. To start a direct message, pick someone under Contacts. **Earlier messages** come back after a refresh if this companion has `message_history` on in openHop (1.1.5 or later): Scope shows the last 300 of each conversation, looking back through up to 20,000 stored messages. openHop stores a channel message by channel number, so if you moved a channel to a different slot, its older messages show under whatever is in that slot now. A message you sent earlier shows **Sent**, because openHop doesn't record whether it was delivered. The counter is in bytes: 160 for a direct message, less on a channel because your name is sent with it. Scope won't send a message that is too long, rather than lose the end of it. Unsent text stays with the conversation and the companion you typed it on. **Advert** announces your companion: **Zero-hop** reaches only radios that hear you directly, **Flood** is passed on by repeaters (wait 10 s after a zero-hop, 60 s after a flood). The wait applies to the whole plugin: it is kept with Scope's settings on the repeater, so refreshing, another tab, another browser or a new session can't skip it. If openHop doesn't confirm an advert within 30 s, Scope closes the companion link so a late reply can't be mistaken for your next message; connect again to carry on. To advert the repeater itself, use **Send Advert** in the openHop dashboard. Meshtastic: pick a channel or a direct message (**New direct message…** to start one), type up to 200 bytes, Enter sends. **Reply** under a message answers it: on Meshtastic it's a real reply that other Meshtastic apps show threaded (Esc or × cancels); on a MeshCore channel it starts your message with `@[Name]`, the mention the MeshCore app uses. **Type `@`** in the MeshCore box to pick a person: people in this chat come first, then your contacts (not repeaters). Keep typing to narrow the list, ↑ ↓ to move, Enter, Tab or a tap to insert `@[Name]`, Esc to close. Tap the status on a sent message to see what happened: **Sent**, **Heard relayed** (a neighbour passed it on), **Delivered** (the other node confirmed), or why it failed, with **Send again**. **✓ Verified** (on by default; Settings > Chat) appears next to a message you sent once at least 2 different observers on Hoptics Network heard it (change it to 1, 3 or 5). It needs the Network feed on (for SMF: Network > CoreScope feed, `wss://scope.sacmesh.org/ws`). Boards you marked as yours on the Network page don't count, so your own observer next to you can't verify your message. Scope checks for 15 minutes after sending. |
| Network | **Source** picks where the data comes from: **CoreScope feed** (enter your region's address, or press your area's button to fill it in; none is set to begin with) or **MQTT broker** (address, port, user, password, topic; TLS, WebSocket or plain TCP). **Regions** lists every region in the feed, nearest to your repeater first: tap a region to turn it on or off, or use **Only nearest**, **Nearby (within 100 mi)** or **All regions**, then **Save regions**. Picking the SacMesh feed starts with SMF only. Tap an observer for its details and **Mark as one of my boards** to pin it under My Hoptics boards. Tap a packet to see which observers heard it and whether your repeater heard it too. |
| Network → Make my own broker | Optional. Six steps: choose a login (Scope makes a strong password), paste three commands into the Pi over SSH (install Mosquitto, add the Hoptics settings, set the password and start it), press **Connect Scope**, then enter the shown server, port, user and password on your boards. **Not working?** and **Remove the broker** have their own commands. |
| Help | Tap a question to open the answer. |
| Alerts | Set area, radius, quake size and channel. Weather alerts cover the United States only; elsewhere the page says so. Outside the US, USGS often doesn't list earthquakes below about magnitude 4.5. **Send** posts the alert text to your alert channel through openHop (not yet confirmed with a live send; please report how it goes); **Details** shows the full alert first. |
| Settings | Accent colour (including **Night red** for night vision), comfortable or compact spacing, normal or large text, animations, 12 or 24-hour clock, miles or km, °C or °F, the street map (off by default; when on, map pictures load from OpenStreetMap), Meshtastic nodes on the Scope map, what the Chat page shows, a chime for new messages (direct only, or all), the ✓ Verified mark and how many observers it takes, and how often the dashboard refreshes. All saved in this browser. |

## How to use Reach

Open **Reach** in the menu. It has five tabs.

**First, pick a server (optional).** Reach asks a public CoreScope server for the reports its observers uploaded. None is set for you: press your area's button on the Reach page, or **Use another CoreScope address** to type your own (it must start with `wss://`). The list has Australia, Belgium, Czechia, Germany (Rhineland), the United Kingdom, Chicago and Northern California. Without a server, Reach still shows what your own repeater hears.

| Tab | What to do | What you get |
| --- | --- | --- |
| **Follow a packet** | Tap a packet in the list, or paste a 16-character packet hash. You can also press **See where it went** on any packet in Live Traffic or any message you sent in Chat. | A replay on the map, with how many repeaters carried it, how many observers heard it, how far it got and how many hops. **Who heard it** shows the exact route to each observer. |
| **Test a node** | **This repeater:** press **Send one advert and listen**. **Another node:** type its name exactly as you set it (or the start of its key), press **Start listening**, then send a flood advert from it. | A plain answer (Working well, Getting out, Getting out barely, Nobody heard it), who heard it directly, what to try next, and how it compares with your last test of the same node. |
| **Who hears you** | Opens on your repeater. Type a name and press **Check** for any other node. Needs a server. | The last 3 days of links in both directions (1 day when the server is slow), and a compass of how far the signal gets out each way. |
| **TX log** | Tap a row to follow that packet. **Download CSV** saves the list. | Every flood packet your repeater sent on, whose echo it heard for each one, and how far away they are. No server needed. |
| **Trace a route** | Tap up to 6 repeaters in order (or type a name), then **Send one trace**. | One small packet goes along that exact route and back, and you see the signal at every step, both ways, with the weakest one marked. Needs an openHop version that has trace. No server needed. |

**Trying a new antenna or spot?** Test the node, make the change, then test it again. The second answer says how much better or worse it did. Results are remembered in the browser you test from.

**Good to know**
- Every number is the *least* it did. A node that heard the packet but didn't repeat or report it can't show up.
- A dashed line, dashed box or `?` is a likely guess: a repeater is named in a packet by the first 1 to 3 bytes of its key, and 1-byte codes are shared by many. 2-byte path codes make routes much clearer, but repeaters older than MeshCore 1.14 drop packets that use them, so check with your local group before switching.
- Your own other boards right next to the node (within 250 m) are listed but don't count towards the verdict.
- Signal colours and words are judged for your spreading factor: green is 10 dB or more above the weakest signal it can read, amber 5 to 10, red under 5.
- Repeaters on MeshCore 1.16 and newer stop passing adverts on after 8 hops by default, so a test shows local reach. Send a channel message and follow it to see the full distance.
- Distances need a location set on both nodes.
- A packet sent along a set route (direct) doesn't list who carried it, so only its observers are shown.

**Echoes:** an echo is your repeater hearing another one pass its packet on. *No echo* is normal and doesn't mean the packet was lost. In the TX log, **Only echoes** hides the rest.

**Listening only** in Who hears you marks an observer that wasn't seen repeating anything in that time, so there is nothing to hear back from it.

**On the Scope map:** violet chirps are packets other observers reported (from Hoptics Network), and mint ones show a repeater picking up yours. A trail stays for about 7 seconds after each one; dotted trails are likely routes. **Settings > Other packets on the Scope map** picks between the whole server, only the regions you follow, or none.

## How to use Insights

Open **Insights** in the menu. Everything on it comes from your repeater's own records, and nothing on it transmits.

| Tab | What to do | What you get |
| --- | --- | --- |
| **Airtime** | Pick 1h, 6h or 24h. | How much of the time the channel is in use, and which packet types use it. A few long packets can use more air than many short ones. |
| **Before and after** | Type what you changed and when, then **Add to the log**. You can log a change you already made. Tap a change to compare; press **Delete** twice to remove one. | How strongly you hear the same neighbours before and after, the noise floor, packets a day, and who is new or no longer heard. It uses up to 7 whole days on each side, so the first answer comes a day after the change. |
| **Channels** | Pick 24h, 3d or 7d. Add a channel name people use near you. | Which hashtag channels are active, how busy they are and how far they come from. Channels Scope can't name show as a code. The names you add are kept in Scope's settings, so every browser shows the same. |

**Good to know**
- Airtime is worked out from each packet's length and your radio settings, the same way the radio does it. It counts only what your repeater could hear and send. A packet your repeater passes on counts twice, once heard and once sent; openHop's own chart can count those as sent only, so its heard figure is lower.
- Scope's service adds up airtime and channels on the Pi, and refreshes them about every five minutes.
- Before and after shows how well **you hear them**. For how well **they hear you**, use **Reach > Test a node** before and after the change.
- A neighbour needs at least 20 readings on both sides to count. One neighbour moving can be a change at their end; most of them moving the same way points to yours.
- Packets a day are counted from the packets openHop stored, minute by minute.
- openHop keeps about a month of history unless you changed that, so older changes can't be compared.
- The change log is kept in Scope's settings on the repeater, so everyone who signs in sees it. Added channel names are kept in your browser.
- Channels are recognised by name only. Scope never opens a message on this page, and private channels stay unknown.
- Channel counts cover the whole week: Scope's service keeps them up to date on the Pi. After a restart it needs a few seconds to a minute to count again. If it can't read openHop's records, the page asks openHop itself in small batches, which is slower and stops at 8,000 channel packets (24,000 for Airtime). Either way, a note says so when the counts don't cover the time you picked.

## Hoptics MT radios

Colour-screen boards running Hoptics MT (Heltec V4 kits, T-Deck Plus, ThinkNode M9) have no Meshtastic Wi-Fi API on port 4403, so **Node Wi-Fi** gets "refused the connection". Use **Hoptics MT** instead: Scope signs in to the radio's own dashboard, the same way its web page does.

1. On the radio, turn Wi-Fi on. **Settings > Connect > Web page** shows its address and 6-digit PIN.
2. Optional: turn on **Web chat** there too, to see and send channel messages from Scope.
3. In Scope: **Meshtastic → Change → Hoptics MT**, enter the address and PIN (port 443), **Save and connect**.

What you get: the radio's node list, map, battery, channel use, airtime, packet counters, noise floor, sensors and city labels, plus channel chat with how far your messages got (repeats heard and MQTT gateways) when Web chat is on.

Good to know:
- Channel messages only. Direct messages never leave the radio's web link; use **Pi USB** or **My computer** for those.
- You can keep using the radio's dashboard and the phone app at the same time. Scope reads the radio every 8 seconds over a short HTTPS connection and never holds one open (the radio serves two at a time).
- Make a new PIN on the radio and Scope stops until you enter the new one and save.
- If you reflash or reset the radio, its certificate changes: press **Save and connect** again to trust the new one.

## Hoptics Link: a node plugged into your computer

Hoptics Link is a small program for a node plugged into your computer instead of the Pi. It runs on Windows, Mac, Linux, and Linux handhelds like the Cardputer Zero, and works with any Meshtastic node, nRF52 included. It passes the node's data to Scope over your home network, so every phone, tablet or computer that opens Scope sees it.

- The computer must be on the same network as your repeater, and stay on with Hoptics Link running.
- Phones and tablets can't do this: browsers and phone apps don't let other programs use their USB like this.
- While Hoptics Link has the node, the Meshtastic app can't use that USB port (Bluetooth still works).

**1. Install Python and pyserial (once)**

| Computer | What to do |
| --- | --- |
| Windows | Install Python from [python.org](https://www.python.org/downloads/) (tick **Add python.exe to PATH**). Open **Command Prompt** and run `py -m pip install pyserial` |
| Mac | Open **Terminal** and run `python3 -m pip install --user pyserial` (if it offers to install developer tools, say yes, then run it again; if it says *externally managed*, add `--break-system-packages`) |
| Linux, Raspberry Pi, Cardputer Zero | `sudo apt install python3-serial`, then `sudo usermod -aG dialout $USER` and log out and back in (lets you use USB serial ports) |

**2. Download Hoptics Link**

Get `hoptics_link.py` from the latest [release](../../releases) (under **Assets**) and put it somewhere easy, like your Downloads folder.

**3. Plug in the node and start it**

Plug the node into the computer with a data cable (some cables only charge). Close the Meshtastic app, a serial monitor or anything else using the node. Then, in Command Prompt or Terminal, from the folder you saved it in (`cd Downloads`):

```
py hoptics_link.py --allow 10.0.0.152          (Windows)
python3 hoptics_link.py --allow 10.0.0.152     (Mac, Linux)
```

Put your repeater's address after `--allow` (the address you open openHop with; Scope shows it on the **My computer** screen). Only that address can connect. You should see `Node found on COM5` (or `/dev/ttyUSB0`, `/dev/cu.usbmodem…`).

- **More than one USB device?** Run it with `--list` to see the ports, then add `--port COM5` (your node's port).
- **Windows Firewall** or **macOS** asks whether to allow incoming connections: allow it on **private networks**. Without that, Scope can't reach it.

**4. Connect Scope**

Find your computer's address: Windows `ipconfig` (IPv4 Address), Mac `ipconfig getifaddr en0`, Linux `hostname -I`. In Scope: **Meshtastic → Change → My computer**, enter that address, port 4403, **Save and connect**. The Hoptics Link window shows `Scope connected from 10.0.0.152`.

**Good to know**

- Leave the window open. Press **Ctrl+C** to stop it. Scope reconnects by itself when you start it again.
- Unplugging the node is fine: Hoptics Link waits for it to come back.
- If something else on your computer already uses port 4403, start it with `--listen 4404` and use 4404 in Scope.
- Computers often change address. If Scope stops connecting, check the address again, or give the computer a fixed address in your router.

## Security

- The page itself is reachable by anyone who can reach your repeater, but it shows no data and can do nothing without your openHop login.
- The page loads nothing from the internet (strict content policy), except OpenStreetMap pictures if you turn the street map on.
- The service opens **no network port**. It writes its results where only signed-in openHop users can read them. It reaches out only to the services you turn on: weather, earthquakes, Hoptics Network, and your Meshtastic node.
- To count channels and airtime, the service opens openHop's database file **read-only**, and the connection is locked to the packet records: it can't read the keys, messages, contacts or tokens kept in the same file.
- Mesh names and messages are always shown as plain text, never run as code.
- Hoptics Network is **read-only**: it never publishes or sends on the mesh. Connections are encrypted with the certificate checked; plain `ws://` and plain TCP are refused unless the server is on your own network, and a password is never sent unencrypted to the internet. Messages are size- and rate-capped and checked before use. For a CoreScope feed, Scope also reads that server's public observer list every 30 minutes to learn each observer's region (no redirects followed).
- **Reach** only reads. It asks the CoreScope server you picked about one packet or node at a time, over https with the certificate checked and no redirects followed, with every reply size-capped and checked. That server sees your repeater's internet address and what you looked up. Reach sends on the mesh only when you press a button: **Send one advert and listen** sends a single flood advert, and **Send one trace** sends a single trace packet. Both share one cooldown with the companion's **Advert** button (60 s after a flood advert, 10 s after a trace or a zero-hop advert), kept with Scope's settings on the repeater, so another tab, another browser or a refresh can't skip it.
- An MQTT password is kept in the plugin's settings on the repeater, which signed-in openHop users can read. Scope never shows it on the page or puts it in the status data.
- **Make my own broker** never runs anything on the Pi by itself: it shows the commands and you paste them. The broker it sets up (Mosquitto) refuses guests, needs the password, only carries the `meshcore/` and `msh/` topics, and is for your home network: never port-forward 1883 on your router. On your own network it is plain MQTT, so use a strong Wi-Fi password.
- **Meshtastic:** Scope only ever sends the text messages you type. It never changes the node's settings, sends admin commands, or broadcasts positions. Messages go out at most one every 3 seconds. A Wi-Fi node or Hoptics Link computer must be on your own network (checked after the name is looked up). A Hoptics MT radio is reached over HTTPS only. Scope trusts the radio's certificate the first time it connects after each Save and refuses a different one after that, so nothing else on your network can pose as the radio and collect the PIN. One wrong PIN and Scope stops trying until you save again, so it can never lock you out of your own radio. The PIN is kept in Scope's settings on the Pi (like the MQTT password: readable by signed-in openHop users, never shown on the Scope page or in its status data). A USB port is only opened if no other program has it open, so Scope can never take your repeater's own radio, and it is locked to Scope while connected. The page never talks to the node: it hands your message to the Scope service through the plugin settings (saved without a restart).
- Meshtastic messages are kept on the Pi (the last 200, in the plugin's data folder) so the chat survives restarts. Like everything Scope shows, they can be read by anyone signed in to your openHop dashboard.
- **Where the node goes:** it doesn't have to be plugged into the Pi. An ESP32 node (Heltec, T-Deck, Station G2 and similar) with Wi-Fi on can sit anywhere on your network, and every phone, tablet or computer that opens Scope sees it, because the Pi holds the link. Turning on Wi-Fi turns off the node's Bluetooth, and over Wi-Fi it talks to one app at a time, so while Scope is connected the Meshtastic phone app can't connect to it. nRF52 nodes (RAK, T-Echo, T1000-E) have no Wi-Fi: plug them into the Pi's USB, where the phone app can still use Bluetooth.
- The Scope page itself can't use a node plugged into the device you're viewing it on: browsers only allow USB and Bluetooth on secure (https) pages, the openHop dashboard is plain http on your network, and iPhones and iPads don't allow it at all. On a computer, Hoptics Link does it instead. The Pi holding the link also keeps Meshtastic working when no browser is open.
- **Hoptics Link** only lets the addresses you give with `--allow` connect, and only accepts addresses on your own network there. Only well-formed Meshtastic messages pass in either direction (anything else is dropped), at most 20 a second towards the node, and one connection at a time. It saves nothing to disk. Like the node's own Wi-Fi link, the traffic on your home network is not encrypted: never port-forward 4403 on your router.
- Many shared observer brokers only accept uploads. If yours won't let Scope read, Scope tells you; a CoreScope feed is the usual way to see a region's observers.
- Companion commands are allow-listed: chat, contacts, channels, device time and stats, adverts, traces and route reset only. Scope cannot export keys, reboot, or change radio settings through the companion.
- MeshCore message history is read from openHop through your login and kept only in the open page's memory. Scope doesn't store a copy.
- The service uses only the Python standard library.

Tip: in openHop, set your companion's `bind_address` to `127.0.0.1` so devices on your Wi-Fi can't reach its unauthenticated TCP port. Scope keeps working.

## Build from source

```
cd frontend && npm install && node build.mjs && cd ..
pip install build
python3 -m build --wheel
```

## License

MIT

## Third-party code

The page bundles [meshcore.js](https://github.com/liamcottle/meshcore.js) and its `@noble` crypto libraries, all MIT licensed. Their copyright and licence notices ship in the wheel in `THIRD_PARTY_NOTICES.txt` and at the top of `ui/assets/app.js`.
