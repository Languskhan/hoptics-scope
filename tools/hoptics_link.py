#!/usr/bin/env python3
"""Hoptics Link: share a Meshtastic node plugged into this computer with Hoptics Scope.

Plug the node into this computer with a USB data cable and run this program. Scope (on your
openHop repeater) then connects to this computer over your home network, the same way it
connects to a node's own Wi-Fi.

  python hoptics_link.py --allow 10.0.0.152          (10.0.0.152 = your repeater's address)
  python hoptics_link.py --list                      (show the USB ports it can see)
  python hoptics_link.py --allow 10.0.0.152 --port COM5

Safety:
  * Only the addresses you list with --allow can connect; everyone else is refused.
  * Only addresses on your own network are accepted for --allow.
  * Only well-formed Meshtastic frames pass in either direction; anything else is dropped.
  * One connection at a time. Nothing is saved to disk.
Needs Python 3.8+ and pyserial:  pip install pyserial
"""
import argparse
import ipaddress
import socket
import sys
import threading
import time

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    sys.exit("Hoptics Link needs pyserial. Install it with:  pip install pyserial")

VERSION = "1.0.0"
START = b"\x94\xc3"
MAX_FRAME = 512
MAX_BUF = 8192
WAKE = b"\xc3" * 32                      # wakes the node's serial API before the first request
MAX_CLIENT_FPS = 20                      # frames per second from Scope; it sends far fewer
# USB chips used on Meshtastic boards: Silicon Labs, WCH, Espressif, FTDI, Adafruit/RAK nRF52, Nordic, Seeed, LilyGO
NODE_VIDS = {0x10C4, 0x1A86, 0x303A, 0x0403, 0x239A, 0x1915, 0x2886, 0x2E8A}


def say(text):
    print(time.strftime("%H:%M:%S"), text, flush=True)


class Deframer:
    """Pulls Meshtastic frames (0x94 0xC3, 2-byte length, protobuf) out of a byte stream."""

    def __init__(self):
        self.buf = bytearray()

    def feed(self, data):
        self.buf += data
        out = []
        while True:
            i = self.buf.find(START)
            if i < 0:
                del self.buf[:-1]                 # keep a possible first half of the marker
                break
            del self.buf[:i]
            if len(self.buf) < 4:
                break
            n = (self.buf[2] << 8) | self.buf[3]
            if n == 0 or n > MAX_FRAME:
                del self.buf[:1]                  # not a real frame: look for the next marker
                continue
            if len(self.buf) < 4 + n:
                break
            out.append(bytes(self.buf[:4 + n]))
            del self.buf[:4 + n]
        if len(self.buf) > MAX_BUF:
            self.buf.clear()
        return out


def node_ports():
    ports = sorted(list_ports.comports(), key=lambda p: p.device)
    return ports, [p for p in ports if p.vid in NODE_VIDS]


def allowed_ips(values):
    ips = set()
    for v in values:
        try:
            infos = socket.getaddrinfo(v.strip("[]"), None, type=socket.SOCK_STREAM)
        except socket.gaierror:
            sys.exit(f"Can't find {v} on your network. Use your repeater's address, like 10.0.0.152.")
        for info in infos:
            ip = ipaddress.ip_address(info[4][0].split("%")[0])
            if not (ip.is_private or ip.is_loopback or ip.is_link_local):
                sys.exit(f"{v} is not on your own network. Hoptics Link only lets local addresses connect.")
            ips.add(ip)
    return ips


def peer_ip(addr):
    ip = ipaddress.ip_address(addr[0].split("%")[0])
    if ip.version == 6 and ip.ipv4_mapped:
        return ip.ipv4_mapped
    return ip


class Link:
    def __init__(self, port_name, allow):
        self.port_name, self.allow = port_name, allow
        self.ser, self.client = None, None
        self.lock = threading.Lock()              # guards self.client and sends to it
        self.ser_lock = threading.Lock()          # guards writes to the serial port
        self.stop = threading.Event()
        self.refused = {}

    # ---- serial side ----
    def open_serial(self):
        try:
            # exclusive: no other program can open the port while we hold it (macOS/Linux; Windows always does this)
            s = serial.Serial(self.port_name, 115200, timeout=0.2, write_timeout=2, exclusive=True)
        except (serial.SerialException, OSError, ValueError) as e:
            t = str(e).lower()
            if "denied" in t or "busy" in t or "resource temporarily" in t or "permission" in t:
                return "another program has it open, or you need permission for it"
            if "no such" in t or "not find" in t or "cannot find" in t or "filenotfound" in t:
                return "not plugged in"
            return "can't open it"
        self.ser = s
        return None

    def serial_loop(self):
        said = None
        while not self.stop.is_set():
            if self.ser is None:
                err = self.open_serial()
                if err:
                    if err != said:
                        say(f"Waiting for the node on {self.port_name}: {err}. Close the Meshtastic app, a serial monitor or anything else using it.")
                        said = err
                    self.stop.wait(3)
                    continue
                said = None
                say(f"Node found on {self.port_name}.")
                with self.lock:
                    if self.client:
                        self.write_serial(WAKE)
            df = Deframer()
            try:
                while not self.stop.is_set():
                    data = self.ser.read(1024)
                    if data:
                        for f in df.feed(data):
                            self.to_client(f)
            except (serial.SerialException, OSError, TypeError):
                say(f"Lost the node on {self.port_name} (unplugged?). Waiting for it to come back.")
            try:
                self.ser.close()
            except Exception:
                pass
            self.ser = None

    def write_serial(self, b):
        with self.ser_lock:
            s = self.ser
            if s is None:
                return False
            try:
                s.write(b)
                return True
            except (serial.SerialException, OSError):
                return False

    # ---- network side ----
    def to_client(self, frame):
        with self.lock:
            c = self.client
            if c is None:
                return
            try:
                c.sendall(frame)
            except OSError:
                self.drop(c, "Scope disconnected.")

    def drop(self, c, why):
        # caller holds self.lock
        if self.client is c:
            self.client = None
            say(why)
        try:
            c.close()
        except OSError:
            pass

    def client_loop(self, c):
        df, window, count = Deframer(), int(time.time()), 0
        while not self.stop.is_set():
            try:
                data = c.recv(4096)
            except OSError:
                data = b""
            if not data:
                break
            for f in df.feed(data):
                now = int(time.time())
                if now != window:
                    window, count = now, 0
                count += 1
                if count > MAX_CLIENT_FPS:
                    continue
                self.write_serial(f)
        with self.lock:
            self.drop(c, "Scope disconnected. Waiting for it to reconnect.")

    def accept_loop(self, srv):
        while not self.stop.is_set():
            try:
                c, addr = srv.accept()
            except OSError:
                if self.stop.is_set():
                    return
                continue
            ip = peer_ip(addr)
            if ip not in self.allow:
                now = time.time()
                if now - self.refused.get(ip, 0) > 60:
                    say(f"Refused a connection from {ip}: it isn't in your --allow list.")
                    self.refused[ip] = now
                c.close()
                continue
            c.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            with self.lock:
                if self.client:
                    self.drop(self.client, "Scope reconnected; closing its old connection.")
                self.client = c
                say(f"Scope connected from {ip}.")
                self.write_serial(WAKE)
            threading.Thread(target=self.client_loop, args=(c,), daemon=True).start()


def main():
    ap = argparse.ArgumentParser(description="Share a Meshtastic node plugged into this computer with Hoptics Scope.")
    ap.add_argument("--allow", nargs="+", metavar="ADDRESS", help="your repeater's address (only these may connect)")
    ap.add_argument("--port", help="the node's USB port, like COM5, /dev/ttyUSB0 or /dev/cu.usbmodem101 (found automatically if there is only one)")
    ap.add_argument("--listen", type=int, default=4403, metavar="PORT", help="network port Scope connects to (default 4403)")
    ap.add_argument("--list", action="store_true", help="list USB serial ports and exit")
    ap.add_argument("--version", action="version", version=f"Hoptics Link {VERSION}")
    a = ap.parse_args()

    ports, likely = node_ports()
    if a.list:
        if not ports:
            print("No USB serial ports found. Plug the node in with a data cable (some cables only charge).")
        for p in ports:
            print(f"{p.device:24} {p.description}{'   <- looks like a radio' if p in likely else ''}")
        return
    if not a.allow:
        ap.error("add --allow with your repeater's address, for example:  --allow 10.0.0.152")
    if not 1 <= a.listen <= 65535:
        ap.error("--listen must be a port from 1 to 65535")
    allow = allowed_ips(a.allow)

    port = a.port
    if not port:
        if len(likely) == 1:
            port = likely[0].device
        else:
            print("Couldn't tell which USB port is your node." if likely else "No Meshtastic node found on USB. Plug it in with a data cable.")
            for p in ports:
                print(f"  {p.device:24} {p.description}")
            sys.exit("Run again with --port and the node's port, for example:  --port COM5")

    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if sys.platform != "win32":
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        srv.bind(("0.0.0.0", a.listen))
    except OSError:
        sys.exit(f"Port {a.listen} is already in use on this computer. Close the other program, or use --listen with another port (and set the same port in Scope).")
    srv.listen(2)

    link = Link(port, allow)
    say(f"Hoptics Link {VERSION}: sharing the node on {port}.")
    say(f"In Scope: Meshtastic > My computer > this computer's address, port {a.listen}.")
    say(f"Only {', '.join(str(i) for i in sorted(allow, key=str))} may connect. Press Ctrl+C to stop.")
    threading.Thread(target=link.accept_loop, args=(srv,), daemon=True).start()
    try:
        link.serial_loop()
    except KeyboardInterrupt:
        pass
    finally:
        link.stop.set()
        srv.close()
        with link.lock:
            if link.client:
                link.drop(link.client, "Stopped.")
        say("Hoptics Link stopped.")


if __name__ == "__main__":
    main()
