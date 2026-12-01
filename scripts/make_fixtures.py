"""Generates sample/test files for every supported format.

Usage: python scripts/make_fixtures.py <out_dir_samples> <out_dir_tests>
Requires: pyarrow fastavro netCDF4 openpyxl numpy cramjam zstandard vortex-data
"""
import datetime as dt
import decimal
import json
import random
import sys
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.feather as feather
import pyarrow.orc as orc
import pyarrow.parquet as pq

samples = Path(sys.argv[1]); samples.mkdir(parents=True, exist_ok=True)
tests = Path(sys.argv[2]); tests.mkdir(parents=True, exist_ok=True)
rng = random.Random(42)
N = 1200
cities = ["São Paulo", "Lisboa", "Tóquio", "Nairóbi", "Reykjavík", "Buenos Aires", "Montréal", "Sydney"]
cats = ["alpha", "beta", "gamma", "delta"]

def rows():
    base = dt.datetime(2024, 1, 1, 8, 30)
    for i in range(N):
        yield {
            "id": i + 1,
            "city": rng.choice(cities),
            "category": cats[i % 4] if i % 17 else None,
            "temperature": round(rng.uniform(-10, 38), 2) if i % 23 else None,
            "visitors": rng.randint(0, 2_000_000),
            "big": (i - 600) * 123_456_789_012,
            "active": i % 3 == 0,
            "price": decimal.Decimal(rng.randint(0, 10_000_000)) / 100,
            "day": (base + dt.timedelta(days=i)).date(),
            "ts": base + dt.timedelta(minutes=37 * i, microseconds=i * 7),
            "tags": [rng.choice(cats) for _ in range(i % 4)],
            "point": {"x": round(rng.uniform(-180, 180), 4), "y": round(rng.uniform(-90, 90), 4)},
            "small": (i % 250) - 125,
            "ratio": float(i) / 7,
        }

data = list(rows())
schema = pa.schema([
    ("id", pa.int64()), ("city", pa.string()), ("category", pa.string()),
    ("temperature", pa.float64()), ("visitors", pa.int32()), ("big", pa.int64()),
    ("active", pa.bool_()), ("price", pa.decimal128(12, 2)), ("day", pa.date32()),
    ("ts", pa.timestamp("us")), ("tags", pa.list_(pa.string())),
    ("point", pa.struct([("x", pa.float64()), ("y", pa.float64())])),
    ("small", pa.int8()), ("ratio", pa.float32()),
])
table = pa.Table.from_pylist(data, schema=schema)

# Parquet / Feather / Arrow
pq.write_table(table, samples / "cidades.parquet", compression="zstd")
pq.write_table(table, tests / "snappy.parquet", compression="snappy")
pq.write_table(table, tests / "gzip.parquet", compression="gzip")
feather.write_feather(table, samples / "cidades.feather", compression="uncompressed")
feather.write_feather(table, tests / "lz4.feather", compression="lz4")
with pa.ipc.new_stream(tests / "stream.arrows", table.schema) as w:
    w.write_table(table)
with pa.ipc.new_file(samples / "cidades.arrow", table.schema) as w:
    w.write_table(table)

# ORC: several codecs and both RLE versions; tiny stripes to exercise multi-stripe reads
orc_table = table.set_column(table.schema.get_field_index("ts"), "ts", table.column("ts").cast(pa.timestamp("ns")))
orc.write_table(orc_table, samples / "cidades.orc", compression="zstd")
for comp in ["uncompressed", "zlib", "snappy", "lz4", "zstd"]:
    orc.write_table(orc_table, tests / f"{comp}.orc", compression=comp, stripe_size=64 * 1024)
orc.write_table(orc_table, tests / "v011.orc", file_version="0.11", compression="zlib")
orc.write_table(orc_table, tests / "nodict.orc", dictionary_key_size_threshold=0)
orc_extra = pa.table({
    "m": pa.array([{"a": 1, "b": 2}, None, {}] * 50, type=pa.map_(pa.string(), pa.int32())),
    "bin": pa.array([b"\x00\x01", None, b"hello"] * 50),
    "u": pa.array([i * i * (-1) ** i for i in range(150)], type=pa.int64()),
    "seq": pa.array(list(range(1000, 1150)), type=pa.int64()),
    "const": pa.array([7] * 150, type=pa.int16()),
    "f": pa.array([None if i % 5 == 0 else i * 0.5 for i in range(150)], type=pa.float32()),
})
orc.write_table(orc_extra, tests / "extra.orc", compression="zlib")
(tests / "orc_expected.json").write_text(json.dumps({
    "main": orc_table.slice(0, 50).to_pylist(),
    "extra": orc_extra.to_pylist(),
    "rows": orc_table.num_rows,
}, default=str, ensure_ascii=False))

# Avro
import fastavro
avro_schema = {
    "type": "record", "name": "Cidade", "namespace": "parview",
    "fields": [
        {"name": "id", "type": "long"},
        {"name": "city", "type": "string"},
        {"name": "category", "type": ["null", {"type": "enum", "name": "Cat", "symbols": cats}]},
        {"name": "temperature", "type": ["null", "double"]},
        {"name": "visitors", "type": "int"},
        {"name": "active", "type": "boolean"},
        {"name": "price", "type": {"type": "bytes", "logicalType": "decimal", "precision": 12, "scale": 2}},
        {"name": "day", "type": {"type": "int", "logicalType": "date"}},
        {"name": "ts", "type": {"type": "long", "logicalType": "timestamp-micros"}},
        {"name": "tags", "type": {"type": "array", "items": "string"}},
        {"name": "attrs", "type": {"type": "map", "values": "float"}},
        {"name": "point", "type": {"type": "record", "name": "Point", "fields": [
            {"name": "x", "type": "double"}, {"name": "y", "type": "double"}]}},
        {"name": "hash", "type": {"type": "fixed", "name": "H", "size": 4}},
        {"name": "uid", "type": {"type": "string", "logicalType": "uuid"}},
    ],
}
avro_rows = [{
    "id": r["id"], "city": r["city"], "category": r["category"], "temperature": r["temperature"],
    "visitors": r["visitors"], "active": r["active"], "price": r["price"], "day": r["day"], "ts": r["ts"],
    "tags": r["tags"], "attrs": {"k": 1.5, "z": -2.0} if r["id"] % 2 else {}, "point": r["point"],
    "hash": r["id"].to_bytes(4, "big"), "uid": "123e4567-e89b-12d3-a456-%012d" % r["id"],
} for r in data]
parsed = fastavro.parse_schema(avro_schema)
with open(samples / "cidades.avro", "wb") as f:
    fastavro.writer(f, parsed, avro_rows, codec="deflate", sync_interval=16000)
for codec in ["null", "deflate", "snappy", "zstandard"]:
    with open(tests / f"{codec}.avro", "wb") as f:
        fastavro.writer(f, parsed, avro_rows, codec=codec, sync_interval=8000)

# CSV / JSON / NDJSON
import csv
with open(samples / "cidades.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    keys = ["id", "city", "category", "temperature", "visitors", "active", "price", "day", "ts"]
    w.writerow(keys)
    for r in data[:500]:
        w.writerow([r[k] if r[k] is not None else "" for k in keys])
def jsonable(r):
    return {k: (str(v) if isinstance(v, (dt.date, decimal.Decimal)) else v) for k, v in r.items()}
(samples / "cidades.json").write_text(json.dumps({"source": "parview", "generated": "2026-12-01",
    "items": [jsonable(r) for r in data[:200]]}, ensure_ascii=False, indent=2), encoding="utf-8")
(tests / "rows.ndjson").write_text("\n".join(json.dumps(jsonable(r), ensure_ascii=False) for r in data[:100]), encoding="utf-8")

# GeoJSON
feats = []
places = [("São Paulo", -46.63, -23.55), ("Lisboa", -9.14, 38.72), ("Tóquio", 139.69, 35.69),
          ("Nairóbi", 36.82, -1.29), ("Reykjavík", -21.94, 64.15), ("Sydney", 151.21, -33.87),
          ("Montréal", -73.57, 45.50), ("Buenos Aires", -58.38, -34.60)]
for name, x, y in places:
    feats.append({"type": "Feature", "properties": {"name": name, "pop_m": round(rng.uniform(0.1, 22), 2)},
                  "geometry": {"type": "Point", "coordinates": [x, y]}})
feats.append({"type": "Feature", "properties": {"name": "Rota atlântica", "kind": "line"},
              "geometry": {"type": "LineString", "coordinates": [[-46.63, -23.55], [-9.14, 38.72], [-21.94, 64.15]]}})
feats.append({"type": "Feature", "properties": {"name": "Região exemplo", "kind": "polygon"},
              "geometry": {"type": "Polygon", "coordinates": [[[100, -10], [130, -10], [140, 10], [110, 20], [100, -10]]]}})
(samples / "cidades.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, indent=1), encoding="utf-8")

# NetCDF (classic and NetCDF-4/HDF5)
import netCDF4
for fmt, name in [("NETCDF3_CLASSIC", "clima_classic.nc"), ("NETCDF4", "clima.nc")]:
    target = samples / name if fmt == "NETCDF4" else tests / name
    ds = netCDF4.Dataset(target, "w", format=fmt)
    ds.title = "Temperatura sintética"
    ds.institution = "parview"
    ds.createDimension("time", 12); ds.createDimension("lat", 18); ds.createDimension("lon", 36)
    t = ds.createVariable("time", "f8", ("time",)); t.units = "days since 2024-01-01"; t[:] = np.arange(12) * 30
    la = ds.createVariable("lat", "f4", ("lat",)); la.units = "degrees_north"; la[:] = np.linspace(-85, 85, 18)
    lo = ds.createVariable("lon", "f4", ("lon",)); lo.units = "degrees_east"; lo[:] = np.linspace(-175, 175, 36)
    tas = ds.createVariable("tas", "f4", ("time", "lat", "lon")); tas.units = "K"; tas.long_name = "Near-surface air temperature"
    lat2 = np.linspace(-85, 85, 18)[None, :, None]
    lon2 = np.linspace(-175, 175, 36)[None, None, :]
    tm = np.arange(12)[:, None, None]
    tas[:] = 288 - 0.5 * np.abs(lat2) + 8 * np.sin(np.deg2rad(lon2) * 2) * np.cos(tm / 12 * 2 * np.pi)
    ds.close()

# Excel
from openpyxl import Workbook
wb = Workbook()
ws = wb.active; ws.title = "Cidades"
ws.append(["id", "Cidade", "Categoria", "Temperatura", "Visitantes", "Ativo", "Data", "Total"])
for i, r in enumerate(data[:300], start=2):
    ws.append([r["id"], r["city"], r["category"], r["temperature"], r["visitors"], r["active"], r["ts"], f"=E{i}*2"])
ws2 = wb.create_sheet("Resumo")
ws2.append(["Categoria", "Quantidade"])
for c in cats:
    ws2.append([c, sum(1 for r in data if r["category"] == c)])
ws2["D1"] = "Notas"; ws2["D2"] = "Planilha gerada para demonstração"
wb.save(samples / "cidades.xlsx")

# Vortex
try:
    import vortex as vx
    vt = table.drop_columns(["price"])
    vx.io.write(vx.array(vt), str(samples / "cidades.vortex"))
except Exception as e:  # pragma: no cover
    print("vortex skipped:", e)

print("ok")
