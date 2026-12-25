"""Hoptics Scope background service (openHop plugin runtime).

Fetches weather (NWS) and earthquake (USGS) alerts for the configured area,
optionally follows Hoptics Network (hoptics_scope_net) and a Meshtastic node on
the Pi (hoptics_scope_mesh), looks up where packets went (hoptics_scope_reach),
counts the channels heard and the airtime used (hoptics_scope_chan), and publishes them to $OPENHOP_PLUGIN_DATA/runtime.json, which only signed-in openHop
users can read (GET /api/plugins/runtime). It opens no network port. It never
transmits on MeshCore; on Meshtastic it sends only the text messages you send from
Scope's chat (alerts are always a manual button).

Standard library only, so nothing extra is installed on the repeater.
"""
import json
import math
import os
import re
import signal
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import hoptics_scope_chan as chan
import hoptics_scope_mesh as mesh
import hoptics_scope_net as net
import hoptics_scope_reach as reach

try:  # the installed wheel's version, so it can never drift from pyproject.toml
    from importlib.metadata import version as _pkg_version
    VERSION = _pkg_version("hoptics-scope")
except Exception:
    VERSION = "0.8.21"
DATA = os.environ.get("OPENHOP_PLUGIN_DATA") or os.getcwd()
UA = f"HopticsScope/{VERSION} (openHop plugin; github.com/Languskhan)"
MAX_BYTES = 2 * 1024 * 1024
MAX_ALERTS = 25
SHUTDOWN_BUDGET = 3.0      # seconds; openHop's default stop budget is 5, so stay well inside it
DEFAULTS = {
    "lat": None, "lon": None, "radius_km": 150, "quake_min_mag": 3.0,
    "nws": True, "usgs": True, "poll_minutes": 5, "channel": "#alert",
}
_stop = False


def _on_term(*_):
    global _stop
    _stop = True


def clean(s, n=300):
    """Plain text only: drop control characters, collapse spaces, cap length."""
    s = re.sub(r"[\x00-\x1f\x7f]+", " ", str(s or ""))
    return re.sub(r"\s+", " ", s).strip()[:n]


def fit(s, n=140):
    """Trim to n characters at a word boundary, with an ellipsis."""
    s = clean(s, 1000)
    if len(s) <= n:
        return s
    cut = s[: n - 1].rsplit(" ", 1)[0].rstrip(" ,;-")
    return (cut or s[: n - 1]) + "\u2026"


def read_raw_config():
    try:
        with open(os.path.join(DATA, "config.json"), encoding="utf-8") as f:
            raw = json.load(f)
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def load_config(raw=None):
    cfg = dict(DEFAULTS)
    raw = read_raw_config() if raw is None else raw
    for k in DEFAULTS:
        if k in raw:
            cfg[k] = raw[k]
    # validate every field; anything odd falls back to the default
    def num(v, lo, hi, d):
        try:
            v = float(v)
            return v if lo <= v <= hi and math.isfinite(v) else d
        except (TypeError, ValueError):
            return d
    cfg["lat"] = num(cfg["lat"], -90, 90, None)
    cfg["lon"] = num(cfg["lon"], -180, 180, None)
    cfg["radius_km"] = num(cfg["radius_km"], 10, 1000, 150)
    cfg["quake_min_mag"] = num(cfg["quake_min_mag"], 1, 9, 3.0)
    cfg["poll_minutes"] = num(cfg["poll_minutes"], 2, 60, 5)
    cfg["nws"] = cfg["nws"] is True
    cfg["usgs"] = cfg["usgs"] is True
    ch = clean(cfg["channel"], 32)
    cfg["channel"] = ch if re.fullmatch(r"#?[\w-]{1,31}", ch) else "#alert"
    return cfg


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/geo+json, application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:  # nosec B310: fixed https hosts below
        body = r.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ValueError("response too large")
    return json.loads(body.decode("utf-8"))


def nws_covers(cfg):
    """The National Weather Service only covers the United States: False when it says it has nothing for this spot.
    Asked once for each place; a network problem counts as an error, not as an answer."""
    spot = f"{cfg['lat']:.4f},{cfg['lon']:.4f}"
    if spot not in _covers:
        try:
            get_json("https://api.weather.gov/points/" + urllib.parse.quote(spot))
            ok = True
        except urllib.error.HTTPError as e:
            e.close()
            if e.code != 404:
                raise
            ok = False
        _covers.clear()
        _covers[spot] = ok
    return _covers[spot]


_covers = {}


def nws_alerts(cfg):
    if not nws_covers(cfg):
        return []
    url = "https://api.weather.gov/alerts/active?point=" + urllib.parse.quote(f"{cfg['lat']:.4f},{cfg['lon']:.4f}")
    out = []
    for f in (get_json(url).get("features") or [])[:MAX_ALERTS]:
        p = f.get("properties") or {}
        event = clean(p.get("event"), 60)
        area = clean(p.get("areaDesc"), 400)
        ends = clean(p.get("ends") or p.get("expires"), 40)
        until = f" until {ends[11:16]}" if re.match(r"\d{4}-\d\d-\d\dT\d\d:\d\d", ends) else ""
        out.append({
            "id": "nws:" + clean(p.get("id") or f.get("id"), 120),
            "source": "NWS", "title": event, "area": area,
            "severity": clean(p.get("severity"), 20).lower() or "unknown",
            "at": clean(p.get("effective") or p.get("sent"), 40), "expires": ends,
            "detail": clean(p.get("description"), 1200), "instruction": clean(p.get("instruction"), 600),
            "text": fit(f"NWS: {event}{until} - {area}"),
        })
    return out


def usgs_alerts(cfg):
    q = urllib.parse.urlencode({
        "format": "geojson", "latitude": f"{cfg['lat']:.4f}", "longitude": f"{cfg['lon']:.4f}",
        "maxradiuskm": int(cfg["radius_km"]), "minmagnitude": cfg["quake_min_mag"],
        "starttime": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() - 6 * 3600)), "orderby": "time", "limit": MAX_ALERTS,
    })
    out = []
    for f in get_json("https://earthquake.usgs.gov/fdsnws/event/1/query?" + q).get("features") or []:
        p = f.get("properties") or {}
        try:
            mag = float(p.get("mag"))
        except (TypeError, ValueError):
            continue
        place = clean(p.get("place"), 160)
        t = p.get("time")
        when = time.strftime("%H:%M", time.localtime(t / 1000)) if isinstance(t, (int, float)) else ""
        out.append({
            "id": "usgs:" + clean(f.get("id"), 60), "source": "USGS", "title": f"M{mag:.1f} earthquake", "area": place,
            "severity": "severe" if mag >= 5 else "moderate" if mag >= 4 else "minor",
            "at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t / 1000)) if isinstance(t, (int, float)) else "", "expires": "",
            "detail": clean(p.get("title"), 200), "instruction": "", "mag": mag,
            "text": fit(f"QUAKE M{mag:.1f} {when} {place}"),
        })
    return out


def write_runtime(snapshot):
    fd, tmp = tempfile.mkstemp(dir=DATA, prefix=".runtime-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(snapshot, f, separators=(",", ":"))
        os.replace(tmp, os.path.join(DATA, "runtime.json"))
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def poll_once(cfg):
    alerts, errors = [], []
    if cfg["lat"] is None or cfg["lon"] is None:
        errors.append("Set the alert area in Hoptics Scope > Alerts.")
    else:
        for on, fn, name in ((cfg["nws"], nws_alerts, "NWS"), (cfg["usgs"], usgs_alerts, "USGS")):
            if not on:
                continue
            try:
                alerts.extend(fn(cfg))
            except Exception as e:  # network or format problem: report, keep running
                errors.append(f"{name}: {clean(type(e).__name__)}")
    return {
        "service": "hoptics-scope", "version": VERSION, "updated": int(time.time()),
        "config": {k: cfg[k] for k in ("lat", "lon", "radius_km", "quake_min_mag", "nws", "usgs", "poll_minutes", "channel")},
        "alerts": alerts[:MAX_ALERTS], "errors": errors[:5],
        "nws_covers": next(iter(_covers.values()), None),
    }


def config_mtime():
    try:
        return os.stat(os.path.join(DATA, "config.json")).st_mtime_ns
    except OSError:
        return 0


class AlertPoller(threading.Thread):
    """Fetches NWS/USGS alerts on its own thread, so a slow or stalled provider can
    never hold up the main loop or shutdown. Daemon: it is simply left behind on exit."""

    def __init__(self):
        super().__init__(daemon=True, name="hoptics-alerts")
        self.stop = threading.Event()
        self.fresh = threading.Event()
        self._lock = threading.Lock()
        self._snap = None

    def latest(self):
        with self._lock:
            return self._snap

    def run(self):
        backoff = 0
        while not self.stop.is_set():
            cfg = load_config()
            snap = poll_once(cfg)
            if self.stop.is_set():
                return
            with self._lock:
                self._snap = snap
            self.fresh.set()
            backoff = min(backoff + 1, 4) if snap["errors"] and cfg["lat"] is not None else 0
            self.stop.wait(min(cfg["poll_minutes"] * 60 * (2 ** backoff if backoff else 1), 3600))


def waiting_snapshot():
    """What the page sees before the first alert check has finished."""
    cfg = load_config()
    return {
        "service": "hoptics-scope", "version": VERSION, "updated": int(time.time()),
        "config": {k: cfg[k] for k in ("lat", "lon", "radius_km", "quake_min_mag", "nws", "usgs", "poll_minutes", "channel")},
        "alerts": [], "errors": [],
    }


def main():
    signal.signal(signal.SIGTERM, _on_term)
    signal.signal(signal.SIGINT, _on_term)
    os.makedirs(DATA, exist_ok=True)
    # openHop restarts the service when settings are saved with restart; Meshtastic messages
    # from the page are saved without a restart, so the settings file is watched for those
    raw = read_raw_config()
    ncfg = net.net_config(raw)
    network = net.Network(ncfg, UA)
    network.start()
    old_ask = reach.ask_config(raw)
    rch = reach.Reach(ncfg, UA, network.col, seen=old_ask["id"] if old_ask else None)
    rch.start()
    chans = chan.Channels(DATA, raw)
    chans.start()
    mcfg = mesh.mt_config(raw)
    mt = mesh.Mesh(mcfg, DATA)
    mt.start()
    mt.take_outbox(mcfg["mt_outbox"])
    seen_mtime = config_mtime()
    poller = AlertPoller()
    poller.start()
    base = waiting_snapshot()
    next_write, next_ports, next_save = 0.0, 0.0, 0.0
    ports, last_write = [], 0.0
    while not _stop:
        now = time.time()
        if poller.fresh.is_set():
            poller.fresh.clear()
            base = poller.latest() or base
            next_write = 0
        mtime = config_mtime()
        if mtime != seen_mtime:
            seen_mtime = mtime
            raw = read_raw_config()
            mt.take_outbox(mesh.outbox(raw.get("mt_outbox")))
            rch.ask(reach.ask_config(raw))
            chans.settings(raw)
            mine = net.net_config(raw)["net_mine"]      # "my boards" changes apply live: no restart, so the feed stays connected
            if mine != ncfg["net_mine"]:
                ncfg["net_mine"] = mine
                network.col.set_mine(mine)
                next_write = 0
        if now >= next_ports:
            held = getattr(mt.link, "real", None)
            fresh = mesh.serial_ports(held)
            if fresh != ports:
                ports, next_write = fresh, 0
            next_ports = now + 30
        if (mt.urgent and now - last_write >= 2) or (mt.dirty and now - last_write >= 15):
            next_write = 0                        # chat reaches the page within ~2 s; other Meshtastic news is batched (spares the SD card)
        if rch.fresh.is_set() and now - last_write >= 1:
            rch.fresh.clear()
            next_write = 0
        if chans.fresh.is_set():
            chans.fresh.clear()
            next_write = 0
        if now >= next_write:
            last_write = now
            snap = dict(base)
            snap["network"] = network.col.snapshot(ncfg)
            snap["reach"] = rch.snapshot(network.col.live_hops())
            snap["channels"] = chans.snapshot()
            snap["meshtastic"] = mt.snapshot(ports)
            snap["updated_net"] = int(now)
            write_runtime(snap)
            next_write = now + (5 if ncfg["net_source"] != "off" or mcfg["mt_mode"] != "off" else 3600)
        if now >= next_save:
            mt.save()
            next_save = now + 15
        time.sleep(0.25)
    # stop everything at once, then wait for the Meshtastic thread only as long as the budget allows
    deadline = time.monotonic() + SHUTDOWN_BUDGET
    poller.stop.set()
    network.shutdown()
    rch.shutdown()
    chans.shutdown()
    mt.shutdown(deadline)
    return 0


if __name__ == "__main__":
    sys.exit(main())
