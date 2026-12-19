"""Regression tests for the openHop catalogue review of 0.8.3 (PR #87). Simulated radio only, no network.

1. Message expiry is rechecked right before each hand-over to a Hoptics MT radio: after waiting in the queue,
   after a "busy" answer, after signing in again (HTTP 401) or a slow connection, and when Scope is stopping
   after a slow dashboard poll.
2. The radio's certificate record: first enrollment is allowed, but a damaged or unreadable existing record
   never lets a new certificate be trusted until the next explicit Save (a new trust token).
Run: python3 tests/test_hoptics_mt_review.py
"""
import hashlib, json, os, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import hoptics_scope_mesh as m

CFG = m.mt_config({"mt_mode": "hoptics", "mt_host": "127.0.0.1", "mt_port": 443, "mt_pin": "246810", "mt_trust": "abcd1234"})


class SimRadio:
    """Stands in for HopticsMtClient.send: records what reached the radio; can answer busy first."""
    def __init__(self, busy=0):
        self.busy, self.got = busy, []

    def send(self, ch, text, cleared=None):
        if self.busy:
            self.busy -= 1
            return "busy"
        self.got.append((ch, text))
        return ""


def mesh():
    mt = m.Mesh(CFG, tempfile.mkdtemp())
    mt.hx = {"chat": True}
    mt.channels = {0: {"i": 0}}
    return mt


def queue(mt, mid, ts_ms=None):
    mt.take_outbox(m.outbox([{"id": mid, "to": m.BROADCAST, "ch": 0, "text": "hi " + mid, "ts": ts_ms or time.time() * 1000}]))


def status(mt, mid):
    x = [x for x in mt.msgs if x.get("id") == mid][0]
    return x["st"], x.get("err") or ""


def expire(mt):
    """Pretend the queued messages have waited past the 15-minute limit."""
    for it in mt.queue:
        it["exp"] = time.monotonic() - 1


# ---- 1. expiry and cancellation at hand-over
# 1a. fresh message goes through
mt, r = mesh(), SimRadio()
queue(mt, "a0000001")
mt._send_hx(r)
assert r.got == [(0, "hi a0000001")] and status(mt, "a0000001")[0] == "sent", (r.got, mt.msgs)

# 1b. accepted in time, but waited in the queue past 15 minutes: never reaches the radio
mt, r = mesh(), SimRadio()
queue(mt, "a0000002")
expire(mt)
mt._send_hx(r)
assert r.got == [] and status(mt, "a0000002")[0] == "failed" and "too old" in status(mt, "a0000002")[1], mt.msgs

# 1c. the radio answers busy, and the message expires while waiting to retry: not sent on the retry
mt, r = mesh(), SimRadio(busy=1)
queue(mt, "a0000003")
mt._send_hx(r)
assert r.got == [] and status(mt, "a0000003")[0] == "sending" and len(mt.queue) == 1
expire(mt)
mt.last_send = 0                                # the 3-second gap has passed
mt._send_hx(r)
assert r.got == [] and status(mt, "a0000003")[0] == "failed" and not mt.queue, mt.msgs

# 1d. busy then fine within the limit still sends once (the 3-second spacing is kept)
mt, r = mesh(), SimRadio(busy=1)
queue(mt, "a0000004")
mt._send_hx(r)
mt._send_hx(r)                                  # too soon after the busy answer: waits for the gap
assert r.got == []
mt.last_send = 0
mt._send_hx(r)
assert r.got == [(0, "hi a0000004")] and status(mt, "a0000004")[0] == "sent"

# 1e. page timestamp already older than the limit (also with a little clock skew the other way)
mt, r = mesh(), SimRadio()
queue(mt, "a0000005", ts_ms=(time.time() - m.MSG_MAX_AGE - 5) * 1000)
queue(mt, "a0000006", ts_ms=(time.time() - m.MSG_MAX_AGE + 60) * 1000)   # 14 minutes old: 60 s left
assert status(mt, "a0000005")[0] == "failed" and len(mt.queue) == 1
assert mt.queue[0]["exp"] - time.monotonic() <= 61, "remaining time must count from the page's timestamp"

# 1f. Scope is stopping (Save or restart) after a slow dashboard poll: nothing more goes to the radio
mt, r = mesh(), SimRadio()
queue(mt, "a0000007")
mt.stop.set()
mt._send_hx(r)
assert r.got == [] and status(mt, "a0000007")[0] == "failed", mt.msgs


class SlowPollRadio(SimRadio):
    """The dashboard poll is where a stop arrives: the session must not send after it."""
    def __init__(self, mt):
        super().__init__()
        self.mt = mt

    def login(self):
        pass

    def snapshot(self, stop=None):
        self.mt.stop.set()
        return {"v": 1}


mt = mesh()
queue(mt, "a0000008")
sim = SlowPollRadio(mt)
orig, m.HopticsMtClient = m.HopticsMtClient, lambda *a, **k: sim
mt._apply_hx = lambda j, now: None
try:
    mt._hoptics_session()
finally:
    m.HopticsMtClient = orig
assert sim.got == [], "sent after the poll that saw Scope stopping"

# 1g. the USB / Wi-Fi node path is checked the same way
mt = mesh()
mt.link = type("L", (), {"wrote": [], "write": lambda self, b: self.wrote.append(b)})()
mt.lora = {}
queue(mt, "a0000009")
expire(mt)
mt._send_queued()
assert mt.link.wrote == [] and status(mt, "a0000009")[0] == "failed"


# 1h. the real client: the radio ends the session (401), and the message expires or Scope stops while signing in again
class Replies(m.HopticsMtClient):
    """The real send() and login(), with scripted radio answers in place of the network."""
    def __init__(self, during_login=None, replies=(401, 202)):
        super().__init__("127.0.0.1", 443, "246810", tempfile.mkdtemp(), "abcd1234")
        self.during_login, self.replies, self.posts, self.logins = during_login, list(replies), [], 0

    def _req(self, method, path, body=None, write=False, cleared=None):
        if path == "/hoptics/login":
            self.logins += 1
            if self.during_login:
                self.during_login()
            return 200, "hx=" + "0" * 32 + "; Path=/", b"{}"
        self.posts.append(body)
        return self.replies.pop(0), "", b"{}"


clock = [1000.0]
real_monotonic, m.time.monotonic = time.monotonic, lambda: clock[0]
try:
    # 898 s old at the first try, 901 s old once signed in again: the reviewer's case
    mt, r = mesh(), Replies(lambda: clock.__setitem__(0, clock[0] + 3))
    queue(mt, "a000000a")
    mt.queue[0]["exp"] = clock[0] + 2
    mt._send_hx(r)
    assert r.logins == 1 and len(r.posts) == 1, ("retried after expiry", r.posts)
    assert status(mt, "a000000a")[0] == "failed" and "too old" in status(mt, "a000000a")[1] and not mt.queue

    # Save or restart while signing in again
    mt = mesh()
    r = Replies(mt.stop.set)
    queue(mt, "a000000b")
    mt._send_hx(r)
    assert r.logins == 1 and len(r.posts) == 1, ("retried while stopping", r.posts)
    assert status(mt, "a000000b") == ("failed", m.STOPPED)

    # still in time after signing in again: goes out on the retry, once
    mt, r = mesh(), Replies(lambda: clock.__setitem__(0, clock[0] + 1))
    queue(mt, "a000000c")
    mt.queue[0]["exp"] = clock[0] + 2
    mt._send_hx(r)
    assert r.logins == 1 and len(r.posts) == 2 and status(mt, "a000000c")[0] == "sent", r.posts

    # 1i. the message expires while the connection itself is being made: nothing is sent on it
    class SlowConn:
        sent = []
        sock = type("S", (), {"getpeercert": lambda self, binary_form: b"radio certificate"})()

        def __init__(self, *a, **k): pass
        def connect(self): clock[0] += 3
        def putrequest(self, *a, **k): pass
        def putheader(self, *a): pass
        def endheaders(self, data=None): self.sent.append(data)
        def close(self): pass

    mt = mesh()
    queue(mt, "a000000d")
    mt.queue[0]["exp"] = clock[0] + 2
    c = m.HopticsMtClient("127.0.0.1", 443, "246810", tempfile.mkdtemp(), "abcd1234")
    orig, m.http.client.HTTPSConnection = m.http.client.HTTPSConnection, SlowConn
    try:
        mt._send_hx(c)
    finally:
        m.http.client.HTTPSConnection = orig
    assert SlowConn.sent == [] and status(mt, "a000000d")[0] == "failed", SlowConn.sent
finally:
    m.time.monotonic = real_monotonic
print("expiry and cancellation: ok")


# ---- 2. certificate record
def client(data, trust):
    return m.HopticsMtClient("127.0.0.1", 443, "246810", data, trust)


CERT_A, CERT_B = b"radio certificate A", b"something else on the network"
FP_A = hashlib.sha256(CERT_A).hexdigest()


def held(c, der):
    try:
        c._check_cert(der)
    except m.HoldError:
        return True
    return False


# 2a. initial enrollment: no record, first certificate is trusted and pinned (owner-only)
d = tempfile.mkdtemp()
tf = os.path.join(d, "mt_cert.json")
client(d, "abcd1234")._check_cert(CERT_A)
assert json.load(open(tf))["fp"] == FP_A and os.stat(tf).st_mode & 0o777 == 0o600
assert held(client(d, "abcd1234"), CERT_B), "a changed certificate must be refused"
assert not held(client(d, "abcd1234"), CERT_A)

# 2b. a new Save (new trust token) with a readable record re-enrolls, as before
client(d, "beef5678")._check_cert(CERT_B)
assert json.load(open(tf))["trust"] == "beef5678"

# 2c. damaged / unreadable records hold, and keep holding, until the next Save
for bad in (b"{not json", b"", b'{"host": "127.0.0.1", "trust": "abcd1234", "fp": "zz"}', b"[1,2]",
            json.dumps({"host": "127.0.0.1", "trust": "abcd1234"}).encode(), b"\xff\xfe", b"x" * 5000):
    d = tempfile.mkdtemp()
    tf = os.path.join(d, "mt_cert.json")
    open(tf, "wb").write(bad)
    assert held(client(d, "abcd1234"), CERT_B), bad[:30]
    assert not os.path.exists(tf) or open(tf, "rb").read() == bad, "the damaged record was overwritten"
    assert held(client(d, "abcd1234"), CERT_B), "retrying without a Save must still hold"
    assert not os.path.exists(tf), "nothing may be enrolled without a Save"
    client(d, "cafe9999")._check_cert(CERT_A)  # the user pressed Save: trust the radio again
    assert json.load(open(tf))["fp"] == FP_A
    assert not [n for n in os.listdir(d) if ".damaged-" in n], "set-aside record not cleaned up"

# 2d. a record that can't be opened at all (a folder in its place) holds too, and isn't replaced
d = tempfile.mkdtemp()
os.mkdir(os.path.join(d, "mt_cert.json"))
assert held(client(d, "abcd1234"), CERT_B)

# 2e. a damaged record found when there's no Save token yet: the first Save after that enrolls
d = tempfile.mkdtemp()
tf = os.path.join(d, "mt_cert.json")
open(tf, "w").write("garbage")
assert held(client(d, ""), CERT_B) and held(client(d, ""), CERT_B)
client(d, "abcd1234")._check_cert(CERT_A)
assert json.load(open(tf))["fp"] == FP_A

# 2f. same Save token but a different address: hold instead of re-enrolling
d = tempfile.mkdtemp()
client(d, "abcd1234")._check_cert(CERT_A)
other = m.HopticsMtClient("127.0.0.2", 443, "246810", d, "abcd1234")
assert held(other, CERT_B)
print("certificate record: ok")
