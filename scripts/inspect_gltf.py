#!/usr/bin/env python3
"""Validate a .glb file and report mesh hierarchy, triangle counts and bounds.

Stdlib only. Usage:  python3 scripts/inspect_gltf.py <file.glb> [<file2.glb> ...]

Exit code is non-zero if any file is not a valid binary glTF (magic/version/
length/JSON chunk), so it can be used as a CI gate for downloaded assets.
"""
import json
import struct
import sys


def parse_glb(path):
    data = open(path, "rb").read()
    if len(data) < 20 or data[:4] != b"glTF":
        raise ValueError(f"{path}: bad magic {data[:16]!r} (not a binary .glb)")
    version, length = struct.unpack_from("<II", data, 4)
    if version != 2:
        raise ValueError(f"{path}: unsupported glTF version {version}")
    if length != len(data):
        raise ValueError(f"{path}: header length {length} != file size {len(data)}")
    chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    if chunk_type != b"JSON":
        raise ValueError(f"{path}: first chunk is not JSON ({chunk_type!r})")
    return json.loads(data[20 : 20 + chunk_len]), data


def mat_mul(a, b):
    # 4x4 matrices as flat column-major lists (glTF convention)
    out = [0.0] * 16
    for col in range(4):
        for row in range(4):
            out[col * 4 + row] = sum(a[k * 4 + row] * b[col * 4 + k] for k in range(4))
    return out


def node_matrix(node):
    if "matrix" in node:
        return list(node["matrix"])
    import math

    t = node.get("translation", [0, 0, 0])
    r = node.get("rotation", [0, 0, 0, 1])  # xyzw
    s = node.get("scale", [1, 1, 1])
    x, y, z, w = r
    rot = [
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
        0, 0, 0, 1,
    ]
    out = [0.0] * 16
    for col in range(3):
        for row in range(3):
            out[col * 4 + row] = rot[col * 4 + row] * s[col]
    out[12], out[13], out[14] = t
    out[15] = 1.0
    return out


IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def xform(m, p):
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def inspect(path):
    gltf, _ = parse_glb(path)
    accessors = gltf.get("accessors", [])
    meshes = gltf.get("meshes", [])
    nodes = gltf.get("nodes", [])
    materials = gltf.get("materials", [])

    total_tris = 0
    mesh_info = []
    for mi, mesh in enumerate(meshes):
        tris = 0
        for prim in mesh.get("primitives", []):
            mode = prim.get("mode", 4)
            count = accessors[prim["indices"]]["count"] if "indices" in prim else accessors[prim["attributes"]["POSITION"]]["count"]
            if mode == 4:
                tris += count // 3
            elif mode == 5:
                tris += max(0, count - 2)
            elif mode == 6:
                tris += max(0, (count - 2) * 2)
        total_tris += tris
        mat_names = [materials[p["material"]].get("name", f"material#{p['material']}") if "material" in p else "(none)" for p in mesh.get("primitives", [])]
        mesh_info.append((mesh.get("name", f"mesh#{mi}"), tris, mat_names))

    # world-space bounds by walking the node hierarchy
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3

    def walk(idx, parent):
        node = nodes[idx]
        world = mat_mul(parent, node_matrix(node))
        if "mesh" in node:
            for prim in meshes[node["mesh"]].get("primitives", []):
                acc = accessors[prim["attributes"]["POSITION"]]
                mn, mx = acc.get("min"), acc.get("max")
                if mn and mx:
                    for cx in (mn[0], mx[0]):
                        for cy in (mn[1], mx[1]):
                            for cz in (mn[2], mx[2]):
                                p = xform(world, (cx, cy, cz))
                                for a in range(3):
                                    lo[a] = min(lo[a], p[a])
                                    hi[a] = max(hi[a], p[a])
        for child in node.get("children", []):
            walk(child, world)

    roots = gltf.get("scenes", [{}])[gltf.get("scene", 0)].get("nodes", []) if gltf.get("scenes") else []
    if not roots and nodes:
        roots = [0]
    for r in roots:
        walk(r, IDENT)

    size = [hi[a] - lo[a] for a in range(3)] if lo[0] != float("inf") else [0, 0, 0]
    print(f"\n== {path}")
    print(f"   generator={gltf.get('asset', {}).get('generator', '?')}  nodes={len(nodes)} meshes={len(meshes)} materials={len(materials)}")
    print(f"   triangles={total_tris}  bounds_min={[round(v,3) for v in lo]} bounds_max={[round(v,3) for v in hi]}")
    print(f"   size_xyz_m={[round(v,3) for v in size]}  (x=width y=height z=length in glTF Y-up)")
    print(f"   extensionsUsed={gltf.get('extensionsUsed', [])}")
    for name, tris, mats in mesh_info:
        print(f"   - mesh {name!r}: {tris} tris, materials={mats}")
    node_names = [n.get("name", "") for n in nodes]
    wheelish = [n for n in node_names if any(k in n.lower() for k in ("wheel", "tire", "tyre", "rim"))]
    if wheelish:
        print(f"   wheel-like nodes: {wheelish}")
    mat_desc = []
    for m in materials:
        pbr = m.get("pbrMetallicRoughness", {})
        mat_desc.append(
            f"{m.get('name','?')}: base={pbr.get('baseColorFactor')} metal={pbr.get('metallicFactor','1?')} rough={pbr.get('roughnessFactor','1?')} "
            f"tex={'Y' if 'baseColorTexture' in pbr else '-'} alpha={m.get('alphaMode','OPAQUE')}"
            + (f" ext={list(m.get('extensions', {}).keys())}" if m.get("extensions") else "")
        )
    for d in mat_desc:
        print(f"   mat: {d}")
    return total_tris


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    bad = 0
    for p in sys.argv[1:]:
        try:
            inspect(p)
        except Exception as e:
            print(f"\n== {p}\n   INVALID: {e}")
            bad += 1
    sys.exit(1 if bad else 0)
