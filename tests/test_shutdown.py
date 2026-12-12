"""R3 regression: the service stops quickly even while an alert provider is stalled.
Starts the real service loop in a child process with NWS/USGS hanging for 8 s, sends
SIGTERM mid-stall and checks it exits inside openHop's 5 s budget (we aim for < 3.5 s).
Standard library only. Run: python3 tests/test_shutdown.py
"""
import json, os, signal, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHILD = r"""
import sys, time
sys.path.insert(0, sys.argv[1])
import hoptics_scope_service as s
def stalled(url):
    print("polling", flush=True)
    time.sleep(8)                         # a weather provider that hangs
    return {"features": []}
s.get_json = stalled
sys.exit(s.main())
"""


def stop_time(extra_cfg, stall=True):
    data = tempfile.mkdtemp()
    cfg = {"lat": 38.68, "lon": -121.21}
    cfg.update(extra_cfg)
    with open(os.path.join(data, "config.json"), "w") as f:
        json.dump(cfg, f)
    env = dict(os.environ, OPENHOP_PLUGIN_DATA=data)
    p = subprocess.Popen([sys.executable, "-I", "-c", CHILD if stall else CHILD.replace("time.sleep(8)", "pass"), ROOT],
                         env=env, stdout=subprocess.PIPE, text=True)
    assert p.stdout.readline().strip() == "polling"
    time.sleep(1.0)                           # well inside the stall
    t0 = time.monotonic()
    p.send_signal(signal.SIGTERM)
    try:
        code = p.wait(timeout=10)
    finally:
        if p.poll() is None:
            p.kill()
    took = time.monotonic() - t0
    assert code == 0, f"exit code {code}"
    assert os.path.exists(os.path.join(data, "runtime.json")), "the page still got a status while alerts were stalled"
    return took


t1 = stop_time({})
assert t1 < 3.5, f"stalled provider: stop took {t1:.2f} s"
t2 = stop_time({}, stall=False)
assert t2 < 1.5, f"normal: stop took {t2:.2f} s"
# Meshtastic on but its node unreachable (link thread retrying) must not blow the budget either
t3 = stop_time({"mt_mode": "tcp", "mt_host": "10.255.255.1"})
assert t3 < 3.5, f"stalled provider + Meshtastic link: stop took {t3:.2f} s"
print(f"shutdown tests passed: stalled {t1:.2f} s, normal {t2:.2f} s, with Meshtastic {t3:.2f} s")
