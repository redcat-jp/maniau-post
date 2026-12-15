#!/usr/bin/env python3
"""OSM の郵便ポスト（osmium export の GeoJSON Sequence）を、アプリの区画ごとの JSON に分ける。

使い方: python3 scripts/build_data.py postboxes.geojsonseq data [OSMデータの日時]
出力:   data/cells/{区画}.json（その区画のポストの配列）と data/meta.json（作成日時・区画の一覧）
区画の大きさとタグの選び方は js/data.js と同じにしておくこと。
"""
import json
import math
import os
import shutil
import sys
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


def build(src, out, osm_time=''):
    by_cell = {}
    seen = set()
    with open(src, encoding='utf-8') as f:
        for line in f:
            line = line.strip().lstrip('\x1e')  # GeoJSON Sequence の区切り文字
            if not line:
                continue
            b = to_box(json.loads(line))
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
    m = build(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else '')
    print(f"ポスト {m['count']} 件、区画 {len(m['cells'])} 個")
