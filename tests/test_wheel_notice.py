"""R4 regression: the wheel carries the licence notice of every third-party package bundled into app.js.
Run after building the UI and wheel: python3 tests/test_wheel_notice.py dist/hoptics_scope-X.Y.Z-py3-none-any.whl
"""
import json, os, re, sys, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
whl = sys.argv[1]
z = zipfile.ZipFile(whl)
names = z.namelist()
app = z.read(next(n for n in names if n.endswith("ui/assets/app.js"))).decode()
ui_notice = z.read(next(n for n in names if n.endswith("ui/THIRD_PARTY_NOTICES.txt"))).decode()
dist_notice = z.read(next(n for n in names if ".dist-info/" in n and n.endswith("THIRD_PARTY_NOTICES.txt"))).decode()
assert ui_notice == dist_notice

pkg = json.load(open(os.path.join(ROOT, "frontend/node_modules/@liamcottle/meshcore.js/package.json")))
for text in (ui_notice, app[:20000]):
    assert f"@liamcottle/meshcore.js {pkg['version']} (MIT)" in text
    assert "Copyright (c) 2025-2026 Liam Cottle" in text
    assert "The above copyright notice and this permission notice shall be included" in text
    for dep in ("@noble/curves", "@noble/hashes"):
        assert dep in text, dep
assert app.startswith("/*! Hoptics Scope "), "notice sits at the top of app.js"
ver = json.load(open(os.path.join(ROOT, "openhop-plugin.json")))["version"]
assert f"-{ver}-" in os.path.basename(whl) and f'"{ver}"' in app
print("wheel notice tests passed:", os.path.basename(whl))
