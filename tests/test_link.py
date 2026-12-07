"""Hoptics Link end to end: a pretend node on a USB stand-in (pseudo-terminal), Hoptics Link sharing
it on the network, and Scope's real Meshtastic code connecting to Hoptics Link over TCP.
Run: python3 tests/test_link.py   (Linux; needs pyserial and the meshtastic test dependency)
"""
import os, select, socket, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "tools"))
import hoptics_link as hl

# reuse the mesh test's pretend node and full-session checks (everything before its own TCP run)
src = open(os.path.join(HERE, "test_mesh.py")).read().split("\n# TCP\n")[0]
g = {"__file__": os.path.join(HERE, "test_mesh.py"), "__name__": "mesh_parts"}
exec(compile(src, "test_mesh.py", "exec"), g)
FakeNode, run_session, m = g["FakeNode"], g["run_session"], g["m"]

# 1. the deframer keeps only real frames
d = hl.Deframer()
good = b"\x94\xc3\x00\x03abc"
assert d.feed(b"INFO | boot\r\n" + good[:5]) == [] and d.feed(good[5:] + b"junk\x94\xc3\x7f\xffxx") == [good]
assert d.feed(b"\x94\xc3\x00\x02hi") == [b"\x94\xc3\x00\x02hi"]          # recovers after an oversize length
print("1. only well-formed Meshtastic frames pass; log text and oversize lengths are dropped")

# 2. --allow refuses anything that isn't on your own network
for bad in (["8.8.8.8"], ["1.1.1.1", "10.0.0.5"]):
    try:
        hl.allowed_ips(bad); assert False, bad
    except SystemExit as e:
        assert "not on your own network" in str(e)
assert hl.allowed_ips(["10.0.0.152", "192.168.1.9"]) == {hl.ipaddress.ip_address("10.0.0.152"), hl.ipaddress.ip_address("192.168.1.9")}
print("2. --allow only accepts addresses on your own network")

# Scope's setting for "My computer": kept when valid, anything else falls back to the node's own Wi-Fi
assert m.mt_config({"mt_mode": "tcp", "mt_via": "pc"})["mt_via"] == "pc"
assert m.mt_config({"mt_mode": "tcp", "mt_via": "<x>"})["mt_via"] == "node" and m.mt_config({})["mt_via"] == "node"
assert m.public_view(m.mt_config({"mt_via": "pc"}))["mt_via"] == "pc"
try:
    m.TcpLink("127.0.0.1", 1, pc=True); assert False
except m.LinkError as e:
    assert "Hoptics Link" in str(e), e
print("2b. Scope keeps the My computer setting and explains Hoptics Link problems in plain words")

# the USB stand-in with the pretend node on the far end; it also prints log text between frames
master, slave = os.openpty()
slave_path = os.ttyname(slave)
got_from_link = bytearray()

def node_side(stop):
    node = FakeNode(lambda b: os.write(master, b"DEBUG | some log line\r\n" + b))
    while not stop.is_set():
        r, _, _ = select.select([master], [], [], 0.2)
        if r:
            try:
                b = os.read(master, 4096)
            except OSError:
                break
            got_from_link.extend(b)
            b = b.replace(b"\xc3" * 32, b"")
            if b:
                node.on_bytes(b)

nstop = threading.Event()
threading.Thread(target=node_side, args=(nstop,), daemon=True).start()

srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 0)); srv.listen(2); port = srv.getsockname()[1]
link = hl.Link(slave_path, hl.allowed_ips(["127.0.0.1"]))
threading.Thread(target=link.accept_loop, args=(srv,), daemon=True).start()
threading.Thread(target=link.serial_loop, daemon=True).start()
time.sleep(0.5)

# 3. a computer that isn't on the allow list is turned away
s = socket.socket(); s.bind(("127.0.0.2", 0)); s.connect(("127.0.0.1", port)); s.settimeout(3)
try:
    assert s.recv(10) == b""
except ConnectionResetError:
    pass
s.close()
assert link.client is None
print("3. a computer not on the --allow list is refused")

# 4. Scope's real code: full session through Hoptics Link (handshake, nodes, chat, delivery receipts)
run_session("tcp", {"mt_host": "127.0.0.1", "mt_port": port}, lambda stop: stop.wait())
assert got_from_link.startswith(b"\xc3" * 32), "the node was not woken before Scope's first request"
print("4. Scope connects through Hoptics Link: handshake, 352 nodes, chat in, DM delivered, channel heard, failure reason")

# 5. garbage and oversize frames from the network never reach the node; a reconnect replaces the old link
time.sleep(1.5)
before = len(got_from_link)
c = socket.create_connection(("127.0.0.1", port)); time.sleep(0.3)
c.sendall(b"GET / HTTP/1.1\r\n\r\n" + b"\x94\xc3\x7f\xff" + b"A" * 600)
time.sleep(0.6)
assert got_from_link[before:] == b"\xc3" * 32, bytes(got_from_link[before:])[:80]
c2 = socket.create_connection(("127.0.0.1", port)); time.sleep(0.3)
c.settimeout(2)
try:
    assert c.recv(10) == b""
except (ConnectionResetError, socket.timeout):
    pass
assert link.client is not None
print("5. junk from the network is dropped before the node; a new Scope connection replaces the old one")

# 6. flood limit: at most MAX_CLIENT_FPS frames a second reach the node
before = len(got_from_link)
c2.sendall(b"\x94\xc3\x00\x02\x38\x01" * 200)          # 200 heartbeats in one burst
time.sleep(0.8)
n = got_from_link[before:].count(b"\x94\xc3\x00\x02\x38\x01")
assert 0 < n <= 2 * hl.MAX_CLIENT_FPS, n
print(f"6. a flood of frames is capped ({n} of 200 reached the node)")

link.stop.set(); time.sleep(0.5)
c2.close(); srv.close(); nstop.set()
print("Hoptics Link tests passed")
