import json, os, sys
os.environ['OPENHOP_PLUGIN_DATA'] = '/tmp/hsdata'
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hoptics_scope_service as s
# no area -> friendly error
cfg = s.load_config(); snap = s.poll_once(cfg); assert snap['errors'] and not snap['alerts'], snap
# hostile config is clamped
json.dump({"lat": "999", "lon": -121.2, "radius_km": 1e9, "channel": "#a<script>", "nws": "yes"}, open('/tmp/hsdata/config.json', 'w'))
c = s.load_config(); assert c['lat'] is None and c['radius_km'] == 150 and c['channel'] == '#alert' and c['nws'] is False, c
# parsers with sample payloads
json.dump({"lat": 38.68, "lon": -121.21}, open('/tmp/hsdata/config.json', 'w')); c = s.load_config()
def fake(url):
    if 'weather.gov' in url:
        return {"features": [{"properties": {"id": "x1", "event": "Dense Fog Advisory", "areaDesc": "Western Yolo County\x07", "severity": "Minor", "ends": "2026-12-07T12:00:00-08:00", "description": "d" * 5000}}]}
    return {"features": [{"id": "nc1", "properties": {"mag": 4.2, "place": "10 km N of Folsom, CA", "time": 1796630000000, "title": "M 4.2"}}]}
s.get_json = fake
# outside the US the weather service answers 404: no error, and the page is told it isn't covered
import io, urllib.error
def abroad(url):
    if 'weather.gov/points' in url: raise urllib.error.HTTPError(url, 404, 'x', {}, io.BytesIO())
    assert 'weather.gov' not in url; return {"features": []}
s.get_json = abroad; x = s.poll_once(dict(c, lat=51.5, lon=-0.12)); assert x['nws_covers'] is False and not x['errors'] and not x['alerts'], x
def down(url): raise urllib.error.HTTPError(url, 503, 'x', {}, io.BytesIO())
s._covers.clear(); s.get_json = down; x = s.poll_once(c); assert x['nws_covers'] is None and len(x['errors']) == 2, x
s.get_json = fake
snap = s.poll_once(c); s.write_runtime(snap)
a = {x['source']: x for x in snap['alerts']}
assert a['NWS']['text'] == 'NWS: Dense Fog Advisory until 12:00 - Western Yolo County', a['NWS']['text']
assert s.fit('word ' * 60).endswith('\u2026') and len(s.fit('word ' * 60)) <= 140 and not s.fit('word ' * 60)[:-1].endswith(' ')
assert len(a['NWS']['detail']) == 1200 and '\x07' not in a['NWS']['area']
assert a['USGS']['text'].startswith('QUAKE M4.2 ') and a['USGS']['text'].endswith('10 km N of Folsom, CA') and len(a['USGS']['text']) <= 140
assert json.load(open('/tmp/hsdata/runtime.json'))['alerts']
print('service tests passed:', [x['text'] for x in snap['alerts']])
