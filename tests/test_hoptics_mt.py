"""Hoptics MT link (0.8): Scope against the pretend radio in tests/fake_hoptics_mt.py.
Covers PIN sign-in, certificate pinning, local-network-only, channel sends, and that a message
reaches the radio once even across an abrupt restart. Standard library + openssl.
Run: python3 tests/test_hoptics_mt.py
"""
import json, os, socket, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import hoptics_scope_mesh as m

PIN = "246810"


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def start_radio(port, away=False):
    env = dict(os.environ, FAKE_HX_AWAY="1" if away else "0")
    p = subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "tests", "fake_hoptics_mt.py"), str(port), PIN], stdout=subprocess.PIPE, text=True, env=env)
    assert "fake Hoptics MT" in p.stdout.readline()
    return p


def client(port, data, pin=PIN, trust="abcd1234"):
    return m.HopticsMtClient("127.0.0.1", port, pin, data, trust)


port = free_port()
radio = start_radio(port)
try:
    # 1. sign in and read the dashboard; the certificate is pinned, owner-only
    data = tempfile.mkdtemp()
    c = client(port, data)
    c.login()
    t0 = time.monotonic()
    j = c.snapshot()                         # first read after a quiet spell: the radio answers 503 "starting" first
    assert time.monotonic() - t0 >= 3, "expected the radio's warm-up 503 to be waited out"
    assert j["v"] == 1 and j["me"] == "!1a2b3c4d"
    tf = os.path.join(data, "mt_cert.json")
    assert os.stat(tf).st_mode & 0o777 == 0o600
    assert len(json.load(open(tf))["fp"]) == 64
    assert PIN not in open(tf).read()

    # 2. a different certificate after pinning is refused before the PIN is sent
    t = json.load(open(tf)); t["fp"] = "0" * 64; json.dump(t, open(tf, "w"))
    try:
        client(port, data).login(); raise AssertionError("changed certificate accepted")
    except m.HoldError as e:
        assert "certificate changed" in str(e)
    # pressing Save (a new trust token) trusts the radio's certificate again
    client(port, data, trust="beef5678").login()

    # 3. a wrong PIN stops (HoldError: no retry loop that would lock the owner out)
    try:
        client(port, tempfile.mkdtemp(), pin="000000").login(); raise AssertionError("wrong PIN accepted")
    except m.HoldError:
        pass
    # malformed PIN never goes on the wire
    try:
        client(port, tempfile.mkdtemp(), pin="12ab56").login(); raise AssertionError
    except m.HoldError:
        pass

    # 4. only radios on your own network
    for host in ("8.8.8.8", "example.com"):
        try:
            m.HopticsMtClient(host, 443, PIN, data, "abcd1234"); raise AssertionError(host)
        except m.LinkError:
            pass

    # 5. full link: a channel message from the page reaches the radio once, also across an abrupt restart
    cfg = m.mt_config({"mt_mode": "hoptics", "mt_host": "127.0.0.1", "mt_port": port, "mt_pin": PIN, "mt_trust": "abcd1234"})
    sd = tempfile.mkdtemp()
    box = m.outbox([{"id": "cafe0001", "to": m.BROADCAST, "ch": 1, "text": "hoptics scope test"}])

    def run_once(wait_sent):
        mt = m.Mesh(cfg, sd)
        mt.start()
        deadline = time.time() + 25
        while time.time() < deadline and mt.state != "live":
            time.sleep(0.2)
        assert mt.state == "live", (mt.state, mt.error)
        mt.take_outbox(box)
        if wait_sent:
            while time.time() < deadline and not any(x.get("id") == "cafe0001" and x.get("st") in ("sent", "heard", "quiet") for x in mt.msgs):
                time.sleep(0.2)
        else:
            time.sleep(m.SEND_GAP + 2)
        mt.stop.set()                          # abrupt: no final save
        return mt

    a = run_once(True)
    assert any(x.get("id") == "cafe0001" and x.get("st") == "sent" for x in a.msgs), [x for x in a.msgs if x.get("mine")]
    b = run_once(False)
    snap = client(port, tempfile.mkdtemp()); snap.login()
    hits = [x for x in snap.snapshot()["chat"] if x["text"] == "hoptics scope test"]
    assert len(hits) == 1, f"radio got it {len(hits)} times"

    # 5b. multi-line text and a long emoji message: the radio refuses control characters and >200 bytes, so Scope
    # turns line breaks into spaces and trims at a whole character
    sd2 = tempfile.mkdtemp()
    mt = m.Mesh(cfg, sd2); mt.start()
    t0 = time.time()
    while time.time() - t0 < 25 and mt.state != "live":
        time.sleep(0.2)
    mt.take_outbox(m.outbox([{"id": "cafe0003", "to": m.BROADCAST, "ch": 1, "text": "line one\nline two\tend"},
                             {"id": "cafe0004", "to": m.BROADCAST, "ch": 1, "text": "📡" * 80}]))
    while time.time() - t0 < 40 and not all(any(x.get("id") == i and x.get("st") in ("sent", "failed") for x in mt.msgs) for i in ("cafe0003", "cafe0004")):
        time.sleep(0.3)
    mt.stop.set()
    st = {x["id"]: (x.get("st"), x.get("err")) for x in mt.msgs if x.get("id") in ("cafe0003", "cafe0004")}
    assert st == {"cafe0003": ("sent", None), "cafe0004": ("sent", None)}, st
    got = [x["text"] for x in snap.snapshot()["chat"]]
    assert "line one line two end" in got, got[-3:]
    assert "📡" * 50 in got, [len(x.encode()) for x in got[-3:]]

    # 6. DMs are refused with a reason, never sent
    dm = m.Mesh(cfg, tempfile.mkdtemp()); dm.start()
    t0 = time.time()
    while time.time() - t0 < 25 and dm.state != "live":
        time.sleep(0.2)
    dm.take_outbox(m.outbox([{"id": "cafe0002", "to": 0x40000000, "ch": 0, "text": "dm test"}]))
    time.sleep(m.SEND_GAP + 2)
    dm.stop.set()
    x = [x for x in dm.msgs if x.get("id") == "cafe0002"][0]
    assert x["st"] == "failed" and "direct messages" in x["err"], x
finally:
    radio.terminate()

# 7. a radio left on another screen never builds its data: Scope says so clearly instead of looping silently
port2 = free_port()
away = start_radio(port2, away=True)
try:
    m.HX_WARMUP = 6
    c = client(port2, tempfile.mkdtemp()); c.login()
    try:
        c.snapshot(); raise AssertionError("snapshot from a radio away from its home screen")
    except m.LinkError as e:
        assert "home screen" in str(e), e
finally:
    away.terminate()
print("Hoptics MT link tests passed")
