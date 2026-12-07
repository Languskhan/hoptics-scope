# Hoptics Scope

A command deck for your [openHop](https://github.com/openhop-dev/openhop_repeater) MeshCore repeater, in the Hoptics look. Made by Bluffs.

- **Command Deck:** repeater health, traffic, noise floor, packet mix and drop reasons. Every tile opens a deeper view.
- **Doppler map:** your neighbours on a zoomable map with a radar sweep. Live packets travel their real paths as LoRa chirps shaped by your radio settings (SF, bandwidth, coding rate).
- **Live Traffic:** a live list of packets your repeater hears, with filters and a plain-English story for each one.
- **Chat with Message Detective:** channels and DMs through your companion. Each sent message shows whether it went out, how many repeaters passed it on, and whether it was delivered, with Retry as flood.
- **Hoptics Network:** what your region's observers hear, your Hoptics boards included, next to what your repeater hears. Reads a CoreScope live feed (such as SacMesh's) or an MQTT broker you choose. Read-only and off until you pick a source. Optional **Make my own broker** guide sets up a password-protected MQTT broker on your Pi for your own boards.
- **Alerts desk:** National Weather Service alerts and USGS earthquakes for your area. New alerts pop up ready to send to your alert channel. Nothing is ever sent automatically.

## Requirements

- An openHop Repeater with the Plugins page (System > Plugins).
- Your repeater's location set in openHop (for the map, distances and alerts).
- A companion set up in openHop (for Chat and Message Detective).
- Internet on the Pi (for weather and earthquake alerts, and Hoptics Network) and in your browser (only if you turn on the street map).

## Install

1. Download the latest `hoptics_scope-*.whl` from [Releases](../../releases).
2. In the openHop dashboard: **System → Plugins → Install wheel**, pick the file.
3. **Enable**, then **Start** (the alerts service). The repeater keeps running.
4. Open `http://<your-repeater>:8000/plugins/hoptics.scope/`.
5. **Alerts → Use repeater location → Save** to turn on alerts for your area.

You must be signed in to the openHop dashboard; Scope uses the same login.

## How to use it

| Page | What you can do |
| --- | --- |
| Command Deck | Tap a tile, chart or bar for detail and time ranges (1h to 7d); the Neighbours tile opens the map. Tap a packet type to filter Live Traffic. |
| Live Traffic | Filter by type or outcome, search by hash, pause. Tap a packet for its story, path and raw bytes. |
| Scope & Nodes | Scroll or pinch to zoom, drag to move, **FIT** to zoom to neighbours within about 250 miles. Only neighbours that share a location appear on the map. Tap a node for link quality and distance; a Message button appears when Chat is connected and it's one of your contacts. Dotted trails are likely routes (a short hop code matched more than one repeater). |
| Chat | **Connect** takes the companion link (the MeshCore app is signed out while Scope holds it). Tap the status on a sent message to open Message Detective. **Release link** gives it back. |
| Network | **Source** picks where the data comes from: **CoreScope feed** (the **SacMesh (SMF)** button fills in `wss://scope.sacmesh.org/ws`) or **MQTT broker** (address, port, user, password, topic; TLS, WebSocket or plain TCP). **Regions** lists every region in the feed, nearest to your repeater first: tap a region to turn it on or off, or use **Only nearest**, **Nearby (within 100 mi)** or **All regions**, then **Save regions**. Picking the SacMesh feed starts with SMF only. Tap an observer for its details and **Mark as one of my boards** to pin it under My Hoptics boards. Tap a packet to see which observers heard it and whether your repeater heard it too. |
| Network → Make my own broker | Optional. Six steps: choose a login (Scope makes a strong password), paste three commands into the Pi over SSH (install Mosquitto, add the Hoptics settings, set the password and start it), press **Connect Scope**, then enter the shown server, port, user and password on your boards. **Not working?** and **Remove the broker** have their own commands. |
| Alerts | Set area, radius, quake size and channel. **Send** posts the alert text to your alert channel through openHop (not yet confirmed with a live send; please report how it goes); **Details** shows the full alert first. |
| Settings | Miles or km, animations, and the street map (off by default; when on, map pictures load from OpenStreetMap). |

## Security

- The page itself is reachable by anyone who can reach your repeater, but it shows no data and can do nothing without your openHop login.
- The page loads nothing from the internet (strict content policy), except OpenStreetMap pictures if you turn the street map on.
- The service opens **no network port**. It writes its results where only signed-in openHop users can read them.
- Mesh names and messages are always shown as plain text, never run as code.
- Hoptics Network is **read-only**: it never publishes or sends on the mesh. Connections are encrypted with the certificate checked; plain `ws://` and plain TCP are refused unless the server is on your own network, and a password is never sent unencrypted to the internet. Messages are size- and rate-capped and checked before use. For a CoreScope feed, Scope also reads that server's public observer list every 30 minutes to learn each observer's region (no redirects followed).
- An MQTT password is kept in the plugin's settings on the repeater, which signed-in openHop users can read. Scope never shows it on the page or puts it in the status data.
- **Make my own broker** never runs anything on the Pi by itself: it shows the commands and you paste them. The broker it sets up (Mosquitto) refuses guests, needs the password, only carries the `meshcore/` and `msh/` topics, and is for your home network: never port-forward 1883 on your router. On your own network it is plain MQTT, so use a strong Wi-Fi password.
- Many shared observer brokers only accept uploads. If yours won't let Scope read, Scope tells you; a CoreScope feed is the usual way to see a region's observers.
- Companion commands are allow-listed: chat, contacts, channels, device time and stats, adverts, traces and route reset only. Scope cannot export keys, reboot, or change radio settings through the companion.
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
