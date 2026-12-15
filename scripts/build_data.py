#!/usr/bin/env python3
"""OSM の郵便ポストを、アプリの区画ごとの JSON に分ける。

使い方:
  python3 scripts/build_data.py --fetch data
      Overpass API に日本全国の郵便ポストを1回だけ問い合わせて作る（毎日の自動処理）
  python3 scripts/build_data.py postboxes.geojsonseq data [OSMデータの日時]
      osmium export の GeoJSON Sequence から作る
出力:   data/cells/{区画}.json（その区画のポストの配列）と data/meta.json（作成日時・区画の一覧）
区画の大きさとタグの選び方は js/data.js と同じにしておくこと。
"""
import json
import math
import os
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

CELL_LAT = 0.02
CELL_LON = 0.025
KEEP = ['collection_times', 'name', 'ref', 'operator', 'note', 'description',
        'check_date', 'check_date:collection_times', 'post_box:type', 'post_box:design', 'post_box:apertures',
        'addr:full', 'addr:province', 'addr:city', 'addr:quarter', 'addr:neighbourhood', 'addr:block_number', 'addr:housenumber',
        'phone', 'contact:phone']
TYPES = {'n': 'node', 'w': 'way', 'r': 'relation', 'node': 'node', 'way': 'way', 'relation': 'relation'}


def cell_id(lat, lon):
    return f'{math.floor(lat / CELL_LAT)}_{math.floor(lon / CELL_LON)}'


def points(coords):
    """GeoJSON の座標（入れ子の配列）から点をすべて取り出す"""
    if coords and isinstance(coords[0], (int, float)):
        yield coords
    else:
        for c in coords or []:
            yield from points(c)


def center(geom):
    pts = list(points(geom.get('coordinates')))
    if not pts:
        return None
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]  # 閉じた形は最後の点が最初の点と同じ
    return sum(p[1] for p in pts) / len(pts), sum(p[0] for p in pts) / len(pts)


def to_box(feature):
    p = feature.get('properties') or {}
    if p.get('amenity') != 'post_box':
        return None
    t = TYPES.get(str(p.get('@type', '')))
    oid = p.get('@id')
    c = center(feature.get('geometry') or {})
    if not t or oid is None or not c:
        return None
    tags = {k: p[k] for k in KEEP if p.get(k)}
    return {'id': f'{t[0]}{oid}', 'osm': f'{t}/{oid}', 'lat': round(c[0], 7), 'lon': round(c[1], 7), 'tags': tags}


ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
]
QUERY = '[out:json][timeout:600];area["ISO3166-1"="JP"][admin_level=2]->.jp;nwr["amenity"="post_box"](area.jp);out center tags;'


def _ipv4_only():
    # GitHub の実行環境では IPv6 で「Network is unreachable」になることがあるので IPv4 だけを使う
    import socket
    orig = socket.getaddrinfo
    socket.getaddrinfo = lambda host, port, family=0, *a, **k: orig(host, port, socket.AF_INET, *a, **k)


def fetch_overpass():
    """日本全国の郵便ポストを Overpass API から取る（1日1回だけ）。混んでいれば次の窓口を試す"""
    body = urllib.parse.urlencode({'data': QUERY}).encode()
    last = None
    for attempt in range(2):
        for url in ENDPOINTS:
            try:
                req = urllib.request.Request(url, data=body, headers={'User-Agent': 'maniau-post-data/1.0 (daily postbox extract)'})
                with urllib.request.urlopen(req, timeout=900) as r:
                    raw = r.read()
                try:
                    data = json.loads(raw)
                except ValueError:
                    raise RuntimeError(f'JSON ではない応答: {raw[:300]!r}')
                if data.get('remark') and 'error' in data['remark'].lower():
                    raise RuntimeError(data['remark'])
                print(f'{url}: {len(data.get("elements", []))} 件', file=sys.stderr)
                return data
            except urllib.error.HTTPError as e:  # 次の窓口へ
                last = e
                print(f'{url}: HTTP {e.code} {e.read()[:300]!r}', file=sys.stderr)
            except Exception as e:  # 次の窓口へ
                last = e
                print(f'{url}: {e}', file=sys.stderr)
        time.sleep(60)
    raise SystemExit(f'Overpass から取得できませんでした: {last}')


def overpass_box(el):
    tags = el.get('tags') or {}
    if tags.get('amenity') != 'post_box':
        return None
    lat = el.get('lat', (el.get('center') or {}).get('lat'))
    lon = el.get('lon', (el.get('center') or {}).get('lon'))
    t = TYPES.get(el.get('type', ''))
    if lat is None or lon is None or not t:
        return None
    return {'id': f'{t[0]}{el["id"]}', 'osm': f'{t}/{el["id"]}', 'lat': round(lat, 7), 'lon': round(lon, 7),
            'tags': {k: tags[k] for k in KEEP if tags.get(k)}}


def read_geojsonseq(src):
    with open(src, encoding='utf-8') as f:
        for line in f:
            line = line.strip().lstrip('\x1e')  # GeoJSON Sequence の区切り文字
            if line:
                yield to_box(json.loads(line))


def build(boxes, out, osm_time=''):
    by_cell = {}
    seen = set()
    for b in boxes:
        if not b or b['id'] in seen:
            continue
        seen.add(b['id'])
        by_cell.setdefault(cell_id(b['lat'], b['lon']), []).append(b)
    cells_dir = os.path.join(out, 'cells')
    shutil.rmtree(cells_dir, ignore_errors=True)
    os.makedirs(cells_dir)
    for cid, boxes in by_cell.items():
        boxes.sort(key=lambda b: b['id'])
        with open(os.path.join(cells_dir, f'{cid}.json'), 'w', encoding='utf-8') as f:
            json.dump(boxes, f, ensure_ascii=False, separators=(',', ':'))
    meta = {
        'built': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'osm': osm_time,
        'count': len(seen),
        'cells': sorted(by_cell),
        'license': 'ODbL 1.0 (https://opendatacommons.org/licenses/odbl/)',
        'attribution': '© OpenStreetMap contributors',
    }
    with open(os.path.join(out, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, separators=(',', ':'))
    return meta


if __name__ == '__main__':
    if sys.argv[1] == '--fetch':
        _ipv4_only()
        data = fetch_overpass()
        if len(data.get('elements', [])) < 1000:  # 取得の失敗で全国のデータを消さないように
            raise SystemExit(f'件数が少なすぎます（{len(data.get("elements", []))} 件）。公開しません')
        m = build(map(overpass_box, data['elements']), sys.argv[2], (data.get('osm3s') or {}).get('timestamp_osm_base', ''))
    else:
        m = build(read_geojsonseq(sys.argv[1]), sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else '')
    print(f"ポスト {m['count']} 件、区画 {len(m['cells'])} 個")
