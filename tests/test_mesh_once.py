"""R1 regression: a Meshtastic message from the page reaches the node at most once,
across clean restarts, abrupt restarts (no final save) and failed history saves.
Standard library only. Run: python3 tests/test_mesh_once.py
"""
import os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hoptics_scope_mesh as m

BOB = 0x0BADBEEF
CFG = m.mt_config({"mt_mode": "tcp", "mt_host": "10.0.0.5"})


class FakeLink:
    """Stands in for the node: counts every text handed to it."""
    def __init__(self, log):
        self.log = log

    def write(self, data):
        self.log.append(data)

    def close(self):
        pass


def outbox():
    return m.outbox([{"id": "bbbb0001", "to": BOB, "text": "one message"}])


def boot(data, log):
    """Start a Mesh the way the service does on start-up, then let it send what is queued."""
    mt = m.Mesh(CFG, data)
    mt.link = FakeLink(log)
    mt.take_outbox(outbox())
    mt.last_send = 0
    mt._send_queued()
    return mt


def mine(mt):
    return [x for x in mt.msgs if x.get("mine") and x.get("id") == "bbbb0001"]


# 1. clean restart: one handoff
data, log = tempfile.mkdtemp(), []
a = boot(data, log)
a.save(force=True)
boot(data, log)
assert len(log) == 1, f"clean restart sent {len(log)} times"

# 2. abrupt restart: the service dies right after sending, before any periodic save
data, log = tempfile.mkdtemp(), []
boot(data, log)                    # no save(), no shutdown(): killed
b = boot(data, log)
assert len(log) == 1, f"abrupt restart sent {len(log)} times"
assert mine(b) and mine(b)[0]["st"] == "unknown", "the earlier send shows as unknown, not resent"

# 3. abrupt restart twice in a row
boot(data, log)
assert len(log) == 1

# 4. the history save fails (SD card full / read-only): nothing is sent, the page is told why
data, log = tempfile.mkdtemp(), []
real_fsync = m.os.fsync


def broken(_fd):
    raise OSError(28, "No space left on device")


m.os.fsync = broken
try:
    c = boot(data, log)
    assert len(log) == 0, "must not send when the send record can't be saved"
    assert mine(c)[0]["st"] == "failed" and "couldn't save" in mine(c)[0]["err"], mine(c)
    assert not [f for f in os.listdir(data) if f.endswith(".tmp")], "no temp files left behind"
    # same outbox seen again while still broken (settings file touched): still not sent, not re-queued
    c.take_outbox(outbox())
    c._send_queued()
    assert len(log) == 0
finally:
    m.os.fsync = real_fsync

# 5. ...then a restart after the failed save: sent at most once in total
boot(data, log)
boot(data, log)
assert len(log) <= 1, f"after a failed save + restarts it was sent {len(log)} times"

# 6. save fails after a successful send, then restart: the earlier on-disk record still holds
data, log = tempfile.mkdtemp(), []
d = boot(data, log)
m.os.fsync = broken
try:
    d.msgs_dirty = True
    assert d.save() is False
finally:
    m.os.fsync = real_fsync
boot(data, log)
assert len(log) == 1, f"failed later save + restart sent {len(log)} times"

print("mesh at-most-once tests passed")
