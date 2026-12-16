#!/usr/bin/env python3
"""
Reproducible Blender 4.x High-Detail Procedural 3D Vehicle Generator for Horizon
================================================================================
Generates two original, license-clean (CC0-1.0 / MIT) playable 3D vehicles:
  1. public/horizon/gravel_rs.glb — 「砾石 RS」(Short-wheelbase widebody rally hatch)
  2. public/horizon/cape_gt.glb   — 「岬湾 GT」(Long-hood front-mid RWD grand tourer coupe)

Key engineering guarantees:
  - True cut-out window openings (windshield, side windows, rear window): ZERO opaque
    `body_color` faces behind or overlapping `glass_tinted`, exposing full 3D cabin
    depth (bucket seats, dashboard, steering wheel, roll-cage / GT parcel deck).
  - True open cylindrical wheel wells: underbody floor narrows inward (`|X| <= 0.46 m`)
    across axles and omits outer floor-to-arch faces inside wheel wells, replacing them
    with enclosed matte-dark semicircular inner wheelhouse drums (`wheel_liners`) so
    spokes, brake rotors, calipers, and full-lock ±25° steered front tires have 100%
    clean clearance and zero body-color bleed behind the wheels.
  - Plan-view rounded front & rear fascias, stepped bumpers, flush surface-conformal
    4-layer headlight & taillight assemblies (dark cavity + running LED guides +
    unlit/brake local chambers + crystal-clear outer lens covers), 3-part side mirrors
    (stalk + aero cap + reflective mirror glass), and 3D recessed panel shutlines.

Usage:
  blender -b -P scripts/build_horizon_cars.py
"""

from __future__ import annotations

import bisect
import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "public" / "horizon"


# ---------------------------------------------------------------------------
# Monotone Piecewise Cubic Hermite Interpolator (PCHIP — zero overshoot)
# ---------------------------------------------------------------------------


class PchipSpline:
    """1D shape-preserving cubic Hermite spline (C1 continuous, no ringing)."""

    def __init__(self, xs: list[float], ys: list[float]) -> None:
        assert len(xs) == len(ys) and len(xs) >= 2
        self.xs = list(xs)
        self.ys = list(ys)
        n = len(xs)
        h = [xs[i + 1] - xs[i] for i in range(n - 1)]
        delta = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]

        d = [0.0] * n
        if n == 2:
            d[0] = d[1] = delta[0]
        else:
            for i in range(1, n - 1):
                if delta[i - 1] * delta[i] <= 0.0:
                    d[i] = 0.0
                else:
                    w1 = 2.0 * h[i] + h[i - 1]
                    w2 = h[i] + 2.0 * h[i - 1]
                    d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i])
            d0 = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1])
            if d0 * delta[0] <= 0.0:
                d0 = 0.0
            elif delta[0] * delta[1] <= 0.0 and abs(d0) > abs(3.0 * delta[0]):
                d0 = 3.0 * delta[0]
            d[0] = d0

            dn = ((2.0 * h[-1] + h[-2]) * delta[-1] - h[-1] * delta[-2]) / (h[-1] + h[-2])
            if dn * delta[-1] <= 0.0:
                dn = 0.0
            elif delta[-1] * delta[-2] <= 0.0 and abs(dn) > abs(3.0 * delta[-1]):
                dn = 3.0 * delta[-1]
            d[-1] = dn
        self.d = d

    def __call__(self, x: float) -> float:
        if x <= self.xs[0]:
            return self.ys[0]
        if x >= self.xs[-1]:
            return self.ys[-1]
        i = bisect.bisect_right(self.xs, x) - 1
        i = max(0, min(len(self.xs) - 2, i))
        h = self.xs[i + 1] - self.xs[i]
        t = (x - self.xs[i]) / h
        t2 = t * t
        t3 = t2 * t
        return (
            (2.0 * t3 - 3.0 * t2 + 1.0) * self.ys[i]
            + (t3 - 2.0 * t2 + t) * h * self.d[i]
            + (-2.0 * t3 + 3.0 * t2) * self.ys[i + 1]
            + (t3 - t2) * h * self.d[i + 1]
        )


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if abs(edge1 - edge0) < 1e-9:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Scene, PBR Materials & Mesh Helpers
# ---------------------------------------------------------------------------


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_material(
    name: str,
    base_color: tuple[float, float, float, float],
    metallic: float = 0.0,
    roughness: float = 0.5,
    emission: tuple[float, float, float] | None = None,
    emission_strength: float = 0.0,
    alpha: float = 1.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs and name in ("body_color", "taillight_lens", "glass_tinted"):
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.035
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    if emission is not None and emission_strength > 0.0:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        elif "Emission" in bsdf.inputs:
            bsdf.inputs["Emission"].default_value = (*emission, 1.0)
    return mat


def create_material_palette() -> dict[str, bpy.types.Material]:
    return {
        "body_color": make_pbr_material(
            "body_color", (0.78, 0.06, 0.15, 1.0), metallic=0.44, roughness=0.14
        ),
        "glass_tinted": make_pbr_material(
            "glass_tinted", (0.035, 0.065, 0.11, 1.0), metallic=0.12, roughness=0.045, alpha=0.70
        ),
        # Crystal-clear glossy outer polycarbonate lamp cover (specular highlights without dimming LEDs!)
        "taillight_lens": make_pbr_material(
            "taillight_lens", (0.22, 0.04, 0.07, 1.0), metallic=0.06, roughness=0.03, alpha=0.20
        ),
        "rim_alloy": make_pbr_material(
            "rim_alloy", (0.22, 0.25, 0.31, 1.0), metallic=0.88, roughness=0.22
        ),
        "tire_rubber": make_pbr_material(
            "tire_rubber", (0.042, 0.045, 0.052, 1.0), metallic=0.03, roughness=0.84
        ),
        "brake_disc": make_pbr_material(
            "brake_disc", (0.58, 0.61, 0.66, 1.0), metallic=0.84, roughness=0.32
        ),
        "brake_caliper": make_pbr_material(
            "brake_caliper", (0.88, 0.59, 0.08, 1.0), metallic=0.48, roughness=0.26
        ),
        "headlight_lens": make_pbr_material(
            "headlight_lens",
            (1.0, 0.98, 0.92, 1.0),
            metallic=0.06,
            roughness=0.08,
            emission=(1.0, 0.95, 0.84),
            emission_strength=3.8,
        ),
        "drl_led": make_pbr_material(
            "drl_led",
            (0.96, 0.99, 1.0, 1.0),
            metallic=0.0,
            roughness=0.08,
            emission=(0.90, 0.97, 1.0),
            emission_strength=4.5,
        ),
        "taillight_glass": make_pbr_material(
            "taillight_glass",
            (0.88, 0.06, 0.16, 1.0),
            metallic=0.12,
            roughness=0.12,
            emission=(1.0, 0.06, 0.15),
            emission_strength=2.8,
        ),
        "taillight_brake": make_pbr_material(
            "taillight_brake",
            (0.42, 0.03, 0.07, 1.0),
            metallic=0.22,
            roughness=0.18,
            emission=(0.75, 0.04, 0.10),
            emission_strength=0.18,
        ),
        "mirror_glass": make_pbr_material(
            "mirror_glass", (0.86, 0.91, 0.97, 1.0), metallic=0.98, roughness=0.025
        ),
        "carbon_trim": make_pbr_material(
            "carbon_trim", (0.055, 0.062, 0.075, 1.0), metallic=0.24, roughness=0.40
        ),
        "grill_dark": make_pbr_material(
            "grill_dark", (0.018, 0.020, 0.026, 1.0), metallic=0.26, roughness=0.70
        ),
        "chrome_exhaust": make_pbr_material(
            "chrome_exhaust", (0.84, 0.87, 0.92, 1.0), metallic=0.94, roughness=0.15
        ),
        "interior_dark": make_pbr_material(
            "interior_dark", (0.042, 0.046, 0.056, 1.0), metallic=0.06, roughness=0.80
        ),
    }


def new_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    material: bpy.types.Material,
    parent: bpy.types.Object | None = None,
    smooth: bool = True,
    auto_smooth_deg: float | None = 44.0,
) -> bpy.types.Object:
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(name + "_mesh")
    bm.to_mesh(mesh)
    bm.free()

    for poly in mesh.polygons:
        poly.use_smooth = smooth

    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent

    if smooth and auto_smooth_deg is not None:
        mod = obj.modifiers.new(name="EdgeSplit", type="EDGE_SPLIT")
        mod.split_angle = math.radians(auto_smooth_deg)
        mod.use_edge_angle = True
    return obj


def add_rounded_box_bm(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    bevel: float = 0.012,
    segments: int = 2,
    rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> None:
    res = bmesh.ops.create_cube(bm, size=1.0)
    verts = res["verts"]
    scale_m = Matrix.Diagonal(Vector((size[0], size[1], size[2], 1.0)))
    bmesh.ops.transform(bm, matrix=scale_m, verts=verts)

    vert_set = set(verts)
    edges = [e for e in bm.edges if e.verts[0] in vert_set and e.verts[1] in vert_set]
    max_b = min(size[0], size[1], size[2]) * 0.42
    eff_b = min(bevel, max_b)
    if eff_b > 1e-4 and edges:
        b_res = bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=eff_b,
            offset_type="OFFSET",
            segments=segments,
            profile=0.5,
            affect="EDGES",
        )
        all_verts = [v for v in set(verts) | set(b_res.get("verts", [])) if v.is_valid]
    else:
        all_verts = [v for v in verts if v.is_valid]

    xf = (
        Matrix.Translation(Vector(center))
        @ Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
    )
    bmesh.ops.transform(bm, matrix=xf, verts=all_verts)


def add_cylinder_bm(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    radius_a: float,
    radius_b: float,
    depth: float,
    segments: int = 28,
    rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
    cap_ends: bool = True,
) -> None:
    mat = (
        Matrix.Translation(Vector(center))
        @ Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
    )
    bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=radius_a,
        radius2=radius_b,
        depth=depth,
        matrix=mat,
    )


def add_tube_along_curve_bm(
    bm: bmesh.types.BMesh,
    points: list[tuple[float, float, float]],
    radius: float,
    sides: int = 12,
    closed: bool = False,
    scale_z: float = 1.0,
) -> None:
    n = len(points)
    if n < 2:
        return
    pts = [Vector(p) for p in points]
    rings: list[list[bmesh.types.BMVert]] = []
    for i in range(n):
        if closed:
            tangent = (pts[(i + 1) % n] - pts[(i - 1) % n]).normalized()
        elif i == 0:
            tangent = (pts[1] - pts[0]).normalized()
        elif i == n - 1:
            tangent = (pts[-1] - pts[-2]).normalized()
        else:
            tangent = (pts[i + 1] - pts[i - 1]).normalized()

        up_ref = Vector((0.0, 0.0, 1.0))
        if abs(tangent.dot(up_ref)) > 0.94:
            up_ref = Vector((1.0, 0.0, 0.0))
        side_v = tangent.cross(up_ref).normalized()
        norm_v = side_v.cross(tangent).normalized()

        ring = []
        for s in range(sides):
            ang = (s / sides) * math.tau
            offset = side_v * (math.cos(ang) * radius) + norm_v * (
                math.sin(ang) * radius * scale_z
            )
            ring.append(bm.verts.new(pts[i] + offset))
        rings.append(ring)

    seg_count = n if closed else n - 1
    for i in range(seg_count):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for s in range(sides):
            sn = (s + 1) % sides
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    if not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])


def add_curved_ribbon_box_bm(
    bm: bmesh.types.BMesh,
    centerline: list[tuple[float, float, float]],
    half_height: float,
    depth_y: float,
) -> None:
    """
    Extrudes a smooth curved 3D housing/lens ribbon following a plan-view (X, Y, Z) curve
    along the front or rear fascia so lamp housings & lenses sit 100% flush with curved bumpers!
    """
    n = len(centerline)
    if n < 2:
        return
    rings: list[list[bmesh.types.BMVert]] = []
    hy = depth_y * 0.5
    hz = half_height
    # 6-point beveled rectangular cross-section in (Y, Z) around each centerline point
    sec = [
        (-hy, -hz * 0.78),
        (-hy * 0.6, -hz),
        (hy * 0.6, -hz),
        (hy, -hz * 0.78),
        (hy, hz * 0.78),
        (hy * 0.6, hz),
        (-hy * 0.6, hz),
        (-hy, hz * 0.78),
    ]
    for cx, cy, cz in centerline:
        rings.append([bm.verts.new((cx, cy + dy, cz + dz)) for dy, dz in sec])

    m = len(sec)
    for i in range(n - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(m):
            jn = (j + 1) % m
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])


# ---------------------------------------------------------------------------
# High-Precision Parametric Car Body, Open Wheelhouses & Cutout Windows
# ---------------------------------------------------------------------------


def arch_cutout_and_flare(
    y: float,
    arches: list[dict[str, float]],
) -> tuple[float, float, float, bool]:
    """
    Computes smooth wheel arch opening height, lateral widebody flare, arch lip weight,
    and whether `y` is inside the open wheel well cavity (`in_well`).
    """
    arch_z = -1.0
    flare_w = 0.0
    lip_w = 0.0
    in_well = False
    for a in arches:
        ay = a["y"]
        az = a["z"]
        r_open = a["r_open"]
        flare = a["flare"]
        box_flat = a.get("box_flat", 0.0)
        dy = abs(y - ay)

        r_flare = r_open * a.get("flare_span", 1.52)
        if dy < r_flare:
            u_f = dy / r_flare
            if box_flat > 0.0:
                plateau = 0.30 * box_flat
                if u_f < plateau:
                    bell = 1.0
                else:
                    bell = math.cos(((u_f - plateau) / (1.0 - plateau)) * math.pi * 0.5) ** 1.65
            else:
                bell = math.cos(u_f * math.pi * 0.5) ** 1.70
            flare_w = max(flare_w, flare * bell)

        r_fillet = r_open * 1.04
        if dy < r_fillet:
            in_well = True
            if dy <= r_open * 0.96:
                circ = math.sqrt(max(0.0, r_open * r_open - dy * dy))
                z_here = az + circ
            else:
                t_f = 1.0 - smoothstep(r_open * 0.96, r_fillet, dy)
                z_here = az + math.sqrt(max(0.0, 1.0 - 0.96 * 0.96)) * r_open * t_f
            arch_z = max(arch_z, z_here)
            lip_w = max(lip_w, 1.0 - smoothstep(r_open * 0.90, r_fillet, dy))

    return arch_z, flare_w, lip_w, in_well


def build_automotive_body_with_windows(
    control_stations: list[dict[str, float]],
    arches: list[dict[str, float]],
    greenhouse: dict[str, float],
    seams: dict[str, object],
    nose_curvature: tuple[float, float],
    mats: dict[str, bpy.types.Material],
    root: bpy.types.Object,
) -> dict[str, PchipSpline]:
    """
    Builds the painted outer shell (`body`), window & B-pillar seals (`window_trim`),
    flush tinted glass (`glass`), and enclosed dark wheelhouse drums (`wheel_liners`).
    `nose_curvature = (rear_bow_y, front_bow_y)` bows center vertices forward/aft at the
    bumpers so both front and rear ends have smooth, organic plan-view curvature instead
    of flat planar end-walls!
    """
    ctrl_sorted = sorted(control_stations, key=lambda s: s["y"])
    ys_ctrl = [s["y"] for s in ctrl_sorted]
    keys = [
        "z_floor",
        "w_floor",
        "w_sill",
        "z_sill",
        "w_flank",
        "z_flank",
        "w_shoulder",
        "z_shoulder",
        "w_belt",
        "z_belt",
        "w_cantrail",
        "z_cantrail",
        "z_roof",
        "dome",
    ]
    splines = {k: PchipSpline(ys_ctrl, [s.get(k, 0.0) for s in ctrl_sorted]) for k in keys}

    y_min, y_max = ys_ctrl[0], ys_ctrl[-1]
    rear_bow, front_bow = nose_curvature

    y_ws_bot = greenhouse["y_ws_bot"]
    y_ws_top = greenhouse["y_ws_top"]
    y_rw_top = greenhouse["y_rw_top"]
    y_rw_bot = greenhouse["y_rw_bot"]
    y_sw_front = greenhouse["y_sw_front"]
    y_sw_rear = greenhouse["y_sw_rear"]
    y_bpillar_bot = greenhouse["y_bpillar_bot"]
    y_bpillar_top = greenhouse.get("y_bpillar_top", y_bpillar_bot)
    bpillar_half = greenhouse.get("bpillar_half", 0.036)
    a_pillar_w = greenhouse.get("a_pillar_w", 0.084)
    c_pillar_w = greenhouse.get("c_pillar_w", 0.135)

    base_samples: list[float] = []
    n_uni = 104
    for i in range(n_uni + 1):
        base_samples.append(y_min + (y_max - y_min) * (i / n_uni))

    for a in arches:
        ay, ro = a["y"], a["r_open"] * 1.06
        for k in range(33):
            base_samples.append(ay - ro + 2.0 * ro * (k / 32.0))

    critical_ys = [
        y_min,
        y_max,
        y_rw_bot,
        y_rw_top,
        y_sw_rear,
        y_ws_top,
        y_sw_front,
        y_ws_bot,
    ]
    if abs(y_bpillar_top - y_bpillar_bot) < 0.01:
        critical_ys.extend([y_bpillar_bot - bpillar_half, y_bpillar_bot + bpillar_half])

    seam_grooves_y: list[float] = list(seams.get("transverse_y", []))  # type: ignore[arg-type]
    seam_half_w = 0.0045
    for sy in seam_grooves_y:
        critical_ys.extend([sy - seam_half_w, sy, sy + seam_half_w])

    filtered = list(critical_ys)
    for y_cand in base_samples:
        if y_min <= y_cand <= y_max and all(abs(y_cand - cy) > 0.006 for cy in filtered):
            filtered.append(y_cand)
    ys = sorted(filtered)

    bm_body = bmesh.new()
    bm_trim = bmesh.new()
    bm_glass = bmesh.new()
    bm_liner = bmesh.new()

    right_grid: list[list[bmesh.types.BMVert]] = []
    left_grid: list[list[bmesh.types.BMVert]] = []
    coords_right: list[list[tuple[float, float, float]]] = []
    well_flags: list[bool] = []

    hood_y_min, hood_y_max = seams.get("hood_y_range", (y_ws_bot, y_max))  # type: ignore[misc]
    tail_seam_y_max = float(seams.get("tailgate_y_max", y_rw_bot))  # type: ignore[arg-type]
    door_y_min, door_y_max = seams.get("door_y_range", (-0.45, 0.60))  # type: ignore[misc]
    door_seams_y: list[float] = list(seams.get("door_seams_y", []))  # type: ignore[arg-type]
    bumper_seams_y: list[float] = list(seams.get("bumper_seams_y", []))  # type: ignore[arg-type]
    hood_seams_y: list[float] = list(seams.get("hood_seams_y", []))  # type: ignore[arg-type]

    for y in ys:
        z_floor = splines["z_floor"](y)
        w_floor_raw = splines["w_floor"](y)
        w_sill = splines["w_sill"](y)
        z_sill = splines["z_sill"](y)
        w_flank = splines["w_flank"](y)
        w_sh = splines["w_shoulder"](y)
        z_sh = splines["z_shoulder"](y)
        w_belt = splines["w_belt"](y)
        z_belt = splines["z_belt"](y)
        w_cant = splines["w_cantrail"](y)
        z_cant = splines["z_cantrail"](y)
        z_roof = splines["z_roof"](y)
        dome = splines["dome"](y)

        arch_z, flare_w, lip_w, in_well = arch_cutout_and_flare(y, arches)
        well_flags.append(in_well)

        # CRITICAL FIX: Narrow underbody floor (`w_floor <= 0.45 m`) across wheel wells so the
        # chassis floor sits completely INSIDE the inner tire sidewall (`|wx| - hw ≈ 0.71 m`)!
        if in_well:
            w_floor = min(w_floor_raw, 0.45)
        else:
            # Smooth transition of underbody rail near wheel wells
            min_well_dist = min(abs(y - a["y"]) / (a["r_open"] * 1.28) for a in arches)
            t_rail = smoothstep(0.82, 1.0, min(1.0, min_well_dist))
            w_floor = 0.45 + (w_floor_raw - 0.45) * t_rail

        is_door_v_seam = any(abs(y - sy) < 0.0012 for sy in door_seams_y)
        is_bumper_v_seam = any(abs(y - sy) < 0.0012 for sy in bumper_seams_y)
        is_hood_v_seam = any(abs(y - sy) < 0.0012 for sy in hood_seams_y)

        z_bot_open = max(z_sill, arch_z)
        z_belt_safe = max(z_belt, z_bot_open + 0.125)
        z_sh_safe = max(z_sh, z_bot_open + 0.082)
        z_sh_safe = min(z_sh_safe, z_belt_safe - 0.030)

        z2 = z_bot_open
        z3 = z2 + (0.020 if lip_w > 0.15 else (z_sh_safe - z2) * 0.18)
        z4 = z3 + (z_sh_safe - z3) * 0.50
        z5 = z_sh_safe
        z6 = z_belt_safe

        w2 = w_sill + flare_w * (0.95 if lip_w > 0.1 else 0.65)
        w3 = w_sill + (w_flank - w_sill) * 0.48 + flare_w * 1.00
        w4 = w_flank + flare_w * 0.96
        w5 = w_sh + flare_w * 0.68
        w6 = w_belt + flare_w * 0.22

        flank_in = -0.0042 if (is_door_v_seam or is_bumper_v_seam) else 0.0
        sill_in = -0.0038 if (is_door_v_seam and lip_w < 0.05) else 0.0
        hood_in = -0.0040 if is_hood_v_seam else 0.0

        z8 = max(z6 + 0.014, z_cant)
        w8 = min(w6 - 0.024, w_cant)
        z7 = z6 + (z8 - z6) * 0.48
        w7 = w6 + (w8 - w6) * 0.44 + 0.006

        if y_ws_top <= y <= y_ws_bot:
            t_ws = (y - y_ws_top) / max(1e-4, y_ws_bot - y_ws_top)
            pillar_base_w = w8 + (w6 - w8) * t_ws
            w9 = max(0.14, pillar_base_w - a_pillar_w)
            z9 = z8 + (z6 - z8) * t_ws + 0.005
        elif y_rw_bot <= y <= y_rw_top:
            t_rw = (y_rw_top - y) / max(1e-4, y_rw_top - y_rw_bot)
            pillar_base_w = w8 + (w6 - w8) * t_rw
            w9 = max(0.14, pillar_base_w - c_pillar_w)
            z9 = z8 + (z6 - z8) * t_rw + 0.004
        else:
            w9 = max(0.10, w8 * 0.76)
            z9 = z8 + (z_roof - z8) * 0.36 + dome * 0.35

        w10 = w9 * 0.48
        z11 = max(z8 + 0.008, z_roof + dome) + hood_in
        z10 = z9 + (z11 - z9) * 0.66 + hood_in * 0.7

        in_hood_lat = hood_y_min < y < hood_y_max
        in_tail_lat = y < tail_seam_y_max and y > y_min + 0.06
        lat_seam_dz = -0.0042 if (in_hood_lat or in_tail_lat) else 0.0
        in_door_sill = door_y_min < y < door_y_max and lip_w < 0.05
        sill_seam_dx = -0.0038 if in_door_sill else 0.0

        # Plan-view organic bumper nose & tail curvature: center points bow forward at nose & aft at tail!
        front_weight = smoothstep(y_max - 0.55, y_max, y)
        rear_weight = 1.0 - smoothstep(y_min, y_min + 0.42, y)

        def bow_y(x_abs: float, ref_w: float) -> float:
            ux = min(1.0, x_abs / max(0.22, ref_w))
            parab = 1.0 - ux * ux
            return y + front_weight * front_bow * parab - rear_weight * rear_bow * parab

        ref_outer = max(0.35, w4)
        raw_x_z = [
            (0.0, z_floor + 0.012),                                # 0
            (max(0.05, w_floor), z_floor),                         # 1
            (max(0.08, w2 + sill_in), z2),                         # 2
            (max(0.09, w3 + flank_in + sill_seam_dx), z3),         # 3
            (max(0.10, w4 + flank_in), z4),                        # 4
            (max(0.10, w5 + flank_in), z5),                        # 5
            (max(0.10, w6 + flank_in * 0.6), z6),                  # 6
            (max(0.09, w7), z7),                                   # 7
            (max(0.08, w8), z8 + lat_seam_dz),                     # 8
            (max(0.06, w9), z9 + hood_in * 0.5),                   # 9
            (max(0.03, w10), z10),                                 # 10
            (0.0, z11),                                            # 11
        ]
        pts_r = [(px, bow_y(px, ref_outer), pz) for (px, pz) in raw_x_z]
        coords_right.append(pts_r)

        rv = [bm_body.verts.new(p) for p in pts_r]
        lv: list[bmesh.types.BMVert] = [rv[0]]
        for k in range(1, 11):
            px, py, pz = pts_r[k]
            lv.append(bm_body.verts.new((-px, py, pz)))
        lv.append(rv[11])

        right_grid.append(rv)
        left_grid.append(lv)

    def is_side_window_quad(ym: float) -> bool:
        return (y_sw_rear + 1e-4) < ym < (y_sw_front - 1e-4)

    def is_windshield_quad(ym: float) -> bool:
        return (y_ws_top + 1e-4) < ym < (y_ws_bot - 1e-4)

    def is_rear_window_quad(ym: float) -> bool:
        return (y_rw_bot + 1e-4) < ym < (y_rw_top - 1e-4)

    # 1. Connect painted `body` faces — SKIPPING open windows AND open wheel-well underfaces (j == 1)!
    n_y = len(ys)
    for i in range(n_y - 1):
        ym = 0.5 * (ys[i] + ys[i + 1])
        side_open = is_side_window_quad(ym)
        ws_open = is_windshield_quad(ym)
        rw_open = is_rear_window_quad(ym)
        in_wheel_cavity = well_flags[i] or well_flags[i + 1]

        for j in range(11):
            # CRITICAL: Do NOT bridge underbody rail (1) to outer wheel arch rim (2) across wheel wells!
            if in_wheel_cavity and j == 1:
                continue
            if side_open and j in (6, 7):
                continue
            if (ws_open or rw_open) and j in (9, 10):
                continue

            r0, r1 = right_grid[i], right_grid[i + 1]
            try:
                bm_body.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))
            except ValueError:
                pass

            l0, l1 = left_grid[i], left_grid[i + 1]
            try:
                bm_body.faces.new((l0[j + 1], l0[j], l1[j], l1[j + 1]))
            except ValueError:
                pass

    # Cap rear end (i = 0) and front nose (i = n_y - 1)
    for idx_end, rev in ((0, True), (n_y - 1, False)):
        rr = right_grid[idx_end]
        ll = left_grid[idx_end]
        for k in range(11):
            quad = [rr[k], rr[k + 1], ll[k + 1], ll[k]]
            uniq: list[bmesh.types.BMVert] = []
            for v in quad:
                if v not in uniq:
                    uniq.append(v)
            if len(uniq) >= 3:
                if rev:
                    uniq.reverse()
                try:
                    bm_body.faces.new(uniq)
                except ValueError:
                    pass

    # 2. Build rolled painted wheel-arch lips + fully enclosed matte-black inner wheelhouse drums!
    for i in range(n_y - 1):
        if well_flags[i] or well_flags[i + 1]:
            for side_sign, grid in ((1.0, right_grid), (-1.0, left_grid)):
                v0 = grid[i][2]
                v1 = grid[i + 1][2]
                # Rolled 26 mm painted sheet-metal return flange inside arch lip
                in0 = bm_body.verts.new((v0.co.x - side_sign * 0.026, v0.co.y, v0.co.z + 0.003))
                in1 = bm_body.verts.new((v1.co.x - side_sign * 0.026, v1.co.y, v1.co.z + 0.003))
                if side_sign > 0:
                    bm_body.faces.new((v1, v0, in0, in1))
                else:
                    bm_body.faces.new((v0, v1, in1, in0))

                # Dark semicircular wheelhouse roof + inner chassis wall at |X| = 0.45 m
                # (completely clear of inner tire sidewall at |X| ≈ 0.71 m even at ±26° full lock!)
                lx_out0 = v0.co.x - side_sign * 0.024
                lx_out1 = v1.co.x - side_sign * 0.024
                lx_in = side_sign * 0.45
                lo0 = bm_liner.verts.new((lx_out0, v0.co.y, v0.co.z + 0.004))
                lo1 = bm_liner.verts.new((lx_out1, v1.co.y, v1.co.z + 0.004))
                li0 = bm_liner.verts.new((lx_in, v0.co.y, v0.co.z + 0.004))
                li1 = bm_liner.verts.new((lx_in, v1.co.y, v1.co.z + 0.004))
                lb0 = bm_liner.verts.new((lx_in, coords_right[i][1][1], coords_right[i][1][2]))
                lb1 = bm_liner.verts.new((lx_in, coords_right[i + 1][1][1], coords_right[i + 1][1][2]))
                if side_sign > 0:
                    bm_liner.faces.new((lo1, lo0, li0, li1))
                    bm_liner.faces.new((li1, li0, lb0, lb1))
                else:
                    bm_liner.faces.new((lo0, lo1, li1, li0))
                    bm_liner.faces.new((li0, li1, lb1, lb0))

    # Front & rear wheelhouse splash bulkheads closing the ends of each wheel arch drum!
    for idx_i in range(1, n_y - 1):
        if well_flags[idx_i] != well_flags[idx_i - 1]:
            is_entering = well_flags[idx_i]
            bi = idx_i if is_entering else idx_i - 1
            for side_sign, grid in ((1.0, right_grid), (-1.0, left_grid)):
                v_arch = grid[bi][2]
                v_rail = grid[bi][1]
                p_a = bm_liner.verts.new((v_arch.co.x - side_sign * 0.024, v_arch.co.y, v_arch.co.z + 0.004))
                p_b = bm_liner.verts.new((side_sign * 0.45, v_arch.co.y, v_arch.co.z + 0.004))
                p_c = bm_liner.verts.new((side_sign * 0.45, v_rail.co.y, v_rail.co.z))
                p_d = bm_liner.verts.new((v_arch.co.x - side_sign * 0.024, v_rail.co.y, v_rail.co.z))
                verts_bh = [p_a, p_b, p_c, p_d]
                if (side_sign > 0) == is_entering:
                    verts_bh.reverse()
                bm_liner.faces.new(verts_bh)

    # 3. Inward 3D pillar thickness flanges along all window openings
    boundary_edges = [e for e in bm_body.edges if len(e.link_faces) == 1]
    window_z_min = min(splines["z_belt"](y_ws_bot), splines["z_belt"](y_rw_bot)) - 0.04
    win_edges = [
        e
        for e in boundary_edges
        if (
            e.verts[0].co.z > window_z_min
            and e.verts[1].co.z > window_z_min
            and (y_rw_bot - 0.03) <= 0.5 * (e.verts[0].co.y + e.verts[1].co.y) <= (y_ws_bot + 0.03)
        )
    ]
    if win_edges:
        ext = bmesh.ops.extrude_edge_only(bm_body, edges=win_edges)
        ext_verts = [g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)]
        cab_center_y = 0.5 * (y_ws_top + y_rw_top)
        for v in ext_verts:
            dx = -0.022 * (1.0 if v.co.x > 0.02 else (-1.0 if v.co.x < -0.02 else 0.0))
            dy = -0.018 * (1.0 if v.co.y > cab_center_y else -1.0)
            v.co.x += dx
            v.co.y += dy
            v.co.z -= 0.018

    # 4. Build Satin-Black Window Perimeter Seals, Raked/Vertical B-Pillars & Flush Tinted Glass!
    for i in range(n_y - 1):
        ym = 0.5 * (ys[i] + ys[i + 1])
        cr0, cr1 = coords_right[i], coords_right[i + 1]

        if is_side_window_quad(ym):
            is_front_edge = (y_sw_front - ym) < 0.036
            is_rear_edge = (ym - y_sw_rear) < 0.036

            for sx in (1.0, -1.0):
                def side_pt(cr: list[tuple[float, float, float]], u: float, inset_x: float) -> tuple[float, float, float]:
                    if u <= 0.5:
                        t = u * 2.0
                        bx = cr[6][0] + (cr[7][0] - cr[6][0]) * t
                        by = cr[6][1] + (cr[7][1] - cr[6][1]) * t
                        bz = cr[6][2] + (cr[7][2] - cr[6][2]) * t
                    else:
                        t = (u - 0.5) * 2.0
                        bx = cr[7][0] + (cr[8][0] - cr[7][0]) * t
                        by = cr[7][1] + (cr[8][1] - cr[7][1]) * t
                        bz = cr[7][2] + (cr[8][2] - cr[7][2]) * t
                    return (sx * (bx - inset_x), by, bz)

                # Supports both upright hatchback B-pillar AND sleek raked coupe quarter-divider!
                def is_in_bpillar(u_mid: float) -> bool:
                    if abs(y_bpillar_top - y_bpillar_bot) > 0.03:
                        return False
                    return abs(ym - y_bpillar_bot) <= bpillar_half + 1e-4

                if is_front_edge or is_rear_edge:
                    for u0, u1 in ((0.0, 0.5), (0.5, 1.0)):
                        p00 = bm_trim.verts.new(side_pt(cr0, u0, 0.005))
                        p01 = bm_trim.verts.new(side_pt(cr0, u1, 0.005))
                        p11 = bm_trim.verts.new(side_pt(cr1, u1, 0.005))
                        p10 = bm_trim.verts.new(side_pt(cr1, u0, 0.005))
                        if sx > 0:
                            bm_trim.faces.new((p00, p01, p11, p10))
                        else:
                            bm_trim.faces.new((p01, p00, p10, p11))
                else:
                    # Top & bottom rubber window moldings
                    for u0, u1 in ((0.0, 0.08), (0.92, 1.0)):
                        p00 = bm_trim.verts.new(side_pt(cr0, u0, 0.004))
                        p01 = bm_trim.verts.new(side_pt(cr0, u1, 0.004))
                        p11 = bm_trim.verts.new(side_pt(cr1, u1, 0.004))
                        p10 = bm_trim.verts.new(side_pt(cr1, u0, 0.004))
                        if sx > 0:
                            bm_trim.faces.new((p00, p01, p11, p10))
                        else:
                            bm_trim.faces.new((p01, p00, p10, p11))

                    # Subdivide vertical span into 4 bands so raked coupe divider is smooth
                    for u0, u1 in ((0.075, 0.29), (0.29, 0.50), (0.50, 0.71), (0.71, 0.925)):
                        if is_in_bpillar(0.5 * (u0 + u1)):
                            target_bm = bm_trim
                            ins = 0.005
                        else:
                            target_bm = bm_glass
                            ins = 0.007
                        g00 = target_bm.verts.new(side_pt(cr0, u0, ins))
                        g01 = target_bm.verts.new(side_pt(cr0, u1, ins))
                        g11 = target_bm.verts.new(side_pt(cr1, u1, ins))
                        g10 = target_bm.verts.new(side_pt(cr1, u0, ins))
                        if sx > 0:
                            target_bm.faces.new((g00, g01, g11, g10))
                        else:
                            target_bm.faces.new((g01, g00, g10, g11))

        if is_windshield_quad(ym) or is_rear_window_quad(ym):
            if is_windshield_quad(ym):
                is_end_band = (ym - y_ws_top) < 0.038 or (y_ws_bot - ym) < 0.044
            else:
                is_end_band = (y_rw_top - ym) < 0.038 or (ym - y_rw_bot) < 0.040

            def span_pt(cr: list[tuple[float, float, float]], u: float, dz: float) -> tuple[float, float, float]:
                if u <= 0.5:
                    t = u * 2.0
                    bx = cr[9][0] + (cr[10][0] - cr[9][0]) * t
                    by = cr[9][1] + (cr[10][1] - cr[9][1]) * t
                    bz = cr[9][2] + (cr[10][2] - cr[9][2]) * t
                else:
                    t = (u - 0.5) * 2.0
                    bx = cr[10][0] * (1.0 - t)
                    by = cr[10][1] + (cr[11][1] - cr[10][1]) * t
                    bz = cr[10][2] + (cr[11][2] - cr[10][2]) * t
                return (bx, by, bz + dz)

            for sx in (1.0, -1.0):
                def s_pt(cr: list[tuple[float, float, float]], u: float, dz: float) -> tuple[float, float, float]:
                    px, py, pz = span_pt(cr, u, dz)
                    return (sx * px, py, pz)

                if is_end_band:
                    for u0, u1 in ((0.0, 0.12), (0.12, 0.55), (0.55, 1.0)):
                        p00 = bm_trim.verts.new(s_pt(cr0, u0, -0.004))
                        p01 = bm_trim.verts.new(s_pt(cr0, u1, -0.004))
                        p11 = bm_trim.verts.new(s_pt(cr1, u1, -0.004))
                        p10 = bm_trim.verts.new(s_pt(cr1, u0, -0.004))
                        if sx > 0:
                            bm_trim.faces.new((p00, p01, p11, p10))
                        else:
                            bm_trim.faces.new((p01, p00, p10, p11))
                else:
                    p00 = bm_trim.verts.new(s_pt(cr0, 0.0, -0.004))
                    p01 = bm_trim.verts.new(s_pt(cr0, 0.085, -0.004))
                    p11 = bm_trim.verts.new(s_pt(cr1, 0.085, -0.004))
                    p10 = bm_trim.verts.new(s_pt(cr1, 0.0, -0.004))
                    if sx > 0:
                        bm_trim.faces.new((p00, p01, p11, p10))
                    else:
                        bm_trim.faces.new((p01, p00, p10, p11))

                    for u0, u1 in ((0.08, 0.38), (0.38, 0.70), (0.70, 1.0)):
                        g00 = bm_glass.verts.new(s_pt(cr0, u0, -0.003))
                        g01 = bm_glass.verts.new(s_pt(cr0, u1, -0.003))
                        g11 = bm_glass.verts.new(s_pt(cr1, u1, -0.003))
                        g10 = bm_glass.verts.new(s_pt(cr1, u0, -0.003))
                        if sx > 0:
                            bm_glass.faces.new((g00, g01, g11, g10))
                        else:
                            bm_glass.faces.new((g01, g00, g10, g11))

    new_mesh_object("body", bm_body, mats["body_color"], parent=root, auto_smooth_deg=44.0)
    new_mesh_object("window_trim", bm_trim, mats["carbon_trim"], parent=root, auto_smooth_deg=44.0)
    new_mesh_object("glass", bm_glass, mats["glass_tinted"], parent=root, auto_smooth_deg=52.0)
    new_mesh_object("wheel_liners", bm_liner, mats["interior_dark"], parent=root, auto_smooth_deg=48.0)

    return splines


def build_side_mirrors_and_handles(
    mirror_pos: tuple[float, float, float],
    handle_pos: tuple[float, float, float],
    is_gt: bool,
    mats: dict[str, bpy.types.Material],
    root: bpy.types.Object,
) -> None:
    bm_cap = bmesh.new()
    bm_stalk = bmesh.new()
    bm_mirror = bmesh.new()

    mx, my, mz = mirror_pos
    hx, hy, hz = handle_pos

    for sx in (-1.0, 1.0):
        add_rounded_box_bm(
            bm_stalk,
            center=(sx * (mx - 0.085), my + 0.03, mz - 0.035),
            size=(0.045, 0.13, 0.065),
            bevel=0.012,
            rot_deg=(0.0, sx * 18.0, sx * -10.0),
        )
        add_rounded_box_bm(
            bm_stalk,
            center=(sx * (mx - 0.042), my + 0.012, mz - 0.018),
            size=(0.105, 0.048, 0.028),
            bevel=0.008,
            rot_deg=(0.0, sx * -16.0, sx * -12.0),
        )
        if is_gt:
            add_rounded_box_bm(
                bm_stalk,
                center=(sx * (mx - 0.048), my + 0.008, mz + 0.015),
                size=(0.095, 0.036, 0.016),
                bevel=0.005,
                rot_deg=(0.0, sx * 8.0, sx * -12.0),
            )

        cap_w, cap_l, cap_h = (0.155, 0.175, 0.088) if is_gt else (0.150, 0.165, 0.096)
        add_rounded_box_bm(
            bm_cap,
            center=(sx * mx, my, mz),
            size=(cap_w, cap_l, cap_h),
            bevel=0.034,
            segments=3,
            rot_deg=(4.0, sx * -5.0, sx * -11.0),
        )
        add_rounded_box_bm(
            bm_stalk,
            center=(sx * (mx + 0.003), my - cap_l * 0.43, mz),
            size=(cap_w * 0.86, 0.028, cap_h * 0.80),
            bevel=0.014,
            segments=2,
            rot_deg=(4.0, sx * -5.0, sx * -11.0),
        )
        add_rounded_box_bm(
            bm_mirror,
            center=(sx * (mx + 0.003), my - cap_l * 0.47, mz),
            size=(cap_w * 0.78, 0.012, cap_h * 0.70),
            bevel=0.004,
            segments=1,
            rot_deg=(4.0, sx * -5.0, sx * -11.0),
        )

        add_rounded_box_bm(
            bm_stalk,
            center=(sx * (hx - 0.005), hy, hz),
            size=(0.016, 0.145, 0.042),
            bevel=0.006,
        )
        add_rounded_box_bm(
            bm_cap,
            center=(sx * (hx + 0.007), hy, hz),
            size=(0.022, 0.165, 0.026),
            bevel=0.008,
            segments=2,
        )

    new_mesh_object("mirror_caps", bm_cap, mats["body_color"], parent=root, auto_smooth_deg=46.0)
    new_mesh_object("mirror_stalks", bm_stalk, mats["carbon_trim"], parent=root, auto_smooth_deg=44.0)
    new_mesh_object("mirror_glass", bm_mirror, mats["mirror_glass"], parent=root, auto_smooth_deg=44.0)


# ---------------------------------------------------------------------------
# Detailed Wheel, Tire, Multi-Spoke Rim, Ventilated Rotor & Caliper Builder
# ---------------------------------------------------------------------------


def build_wheel_assembly(
    wheel_name: str,
    pos: tuple[float, float, float],
    is_right: bool,
    tire_radius: float,
    tire_width: float,
    rim_radius: float,
    spoke_count: int,
    spoke_style: str,
    mats: dict[str, bpy.types.Material],
    root_parent: bpy.types.Object,
) -> bpy.types.Object:
    suffix = wheel_name.split("_")[-1]
    wheel_root = bpy.data.objects.new(wheel_name, None)
    wheel_root.empty_display_size = 0.2
    wheel_root.location = Vector(pos)
    bpy.context.collection.objects.link(wheel_root)
    wheel_root.parent = root_parent

    out_sign = 1.0 if is_right else -1.0
    hw = tire_width * 0.5
    sw_h = tire_radius - rim_radius

    # 1. Rounded-shoulder Tire
    bm_tire = bmesh.new()
    prof = [
        (-hw * 0.76, rim_radius - 0.006),
        (-hw * 0.92, rim_radius + sw_h * 0.22),
        (-hw * 1.00, rim_radius + sw_h * 0.56),
        (-hw * 0.94, rim_radius + sw_h * 0.84),
        (-hw * 0.76, tire_radius - 0.005),
        (-hw * 0.38, tire_radius),
        (0.0, tire_radius),
        (hw * 0.38, tire_radius),
        (hw * 0.76, tire_radius - 0.005),
        (hw * 0.94, rim_radius + sw_h * 0.84),
        (hw * 1.00, rim_radius + sw_h * 0.56),
        (hw * 0.92, rim_radius + sw_h * 0.22),
        (hw * 0.76, rim_radius - 0.006),
    ]
    radial_segs = 48
    loops: list[list[bmesh.types.BMVert]] = []
    for seg in range(radial_segs):
        ang = (seg / radial_segs) * math.tau
        lug = 0.0038 * (1.0 if seg % 2 == 0 else -0.5) if spoke_style == "rally" else 0.0
        cs, sn = math.cos(ang), math.sin(ang)
        ring = []
        for idx_p, (px, pr) in enumerate(prof):
            rr = pr + (lug if idx_p in (3, 4, 8, 9) else 0.0)
            ring.append(bm_tire.verts.new((px, rr * cs, rr * sn)))
        loops.append(ring)

    for seg in range(radial_segs):
        r0 = loops[seg]
        r1 = loops[(seg + 1) % radial_segs]
        for j in range(len(prof) - 1):
            bm_tire.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))

    new_mesh_object(
        f"tire_{suffix}", bm_tire, mats["tire_rubber"], parent=wheel_root, auto_smooth_deg=54.0
    )

    # 2. Forged Alloy Rim (`rim_alloy`)
    bm_rim = bmesh.new()
    add_cylinder_bm(
        bm_rim,
        center=(0.0, 0.0, 0.0),
        radius_a=rim_radius * 0.95,
        radius_b=rim_radius * 0.95,
        depth=tire_width * 0.74,
        segments=40,
        rot_deg=(0.0, 90.0, 0.0),
        cap_ends=False,
    )
    lip_prof = [
        (out_sign * hw * 0.60, rim_radius * 0.88),
        (out_sign * hw * 0.83, rim_radius * 0.95),
        (out_sign * hw * 0.86, rim_radius * 1.005),
        (out_sign * hw * 0.70, rim_radius * 1.005),
        (out_sign * hw * 0.60, rim_radius * 0.96),
    ]
    lip_loops: list[list[bmesh.types.BMVert]] = []
    for seg in range(40):
        ang = (seg / 40) * math.tau
        cs, sn = math.cos(ang), math.sin(ang)
        lip_loops.append([bm_rim.verts.new((lx, lr * cs, lr * sn)) for lx, lr in lip_prof])
    for seg in range(40):
        r0, r1 = lip_loops[seg], lip_loops[(seg + 1) % 40]
        for j in range(len(lip_prof) - 1):
            if is_right:
                bm_rim.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))
            else:
                bm_rim.faces.new((r0[j + 1], r0[j], r1[j], r1[j + 1]))

    hub_x = out_sign * hw * 0.44
    add_cylinder_bm(
        bm_rim,
        center=(hub_x, 0.0, 0.0),
        radius_a=rim_radius * 0.28,
        radius_b=rim_radius * 0.22,
        depth=0.056,
        segments=24,
        rot_deg=(0.0, 90.0 * out_sign, 0.0),
    )
    if spoke_style == "rally":
        add_cylinder_bm(
            bm_rim,
            center=(out_sign * hw * 0.68, 0.0, 0.0),
            radius_a=rim_radius * 0.84,
            radius_b=rim_radius * 0.78,
            depth=0.022,
            segments=36,
            rot_deg=(0.0, 90.0 * out_sign, 0.0),
            cap_ends=False,
        )

    spoke_len = rim_radius * 0.77
    for s_idx in range(spoke_count):
        base_ang = (s_idx / spoke_count) * math.tau
        if spoke_style == "split_y":
            # True Y-forked forged spokes angling apart from hub to outer rim!
            arms = [(-0.04, -0.14), (0.04, 0.14)]
        else:
            arms = [(0.0, 0.0)]
        for a_in, a_out in arms:
            p_in = Vector(
                (
                    out_sign * hw * 0.50,
                    math.cos(base_ang + a_in) * rim_radius * 0.21,
                    math.sin(base_ang + a_in) * rim_radius * 0.21,
                )
            )
            p_out = Vector(
                (
                    out_sign * hw * 0.78,
                    math.cos(base_ang + a_out) * rim_radius * 0.94,
                    math.sin(base_ang + a_out) * rim_radius * 0.94,
                )
            )
            mid = 0.5 * (p_in + p_out)
            span_v = p_out - p_in
            s_len = span_v.length
            rad_dir = span_v.normalized()
            tan_dir = Vector((1.0, 0.0, 0.0)).cross(rad_dir).normalized()
            ax_dir = rad_dir.cross(tan_dir).normalized()
            rot_m = Matrix((ax_dir, tan_dir, rad_dir)).transposed().to_4x4()
            spoke_w = 0.020 if spoke_style == "split_y" else 0.025

            res_s = bmesh.ops.create_cube(bm_rim, size=1.0)
            sv = res_s["verts"]
            bmesh.ops.transform(
                bm_rim,
                matrix=Matrix.Diagonal(Vector((0.024, spoke_w, s_len, 1.0))),
                verts=sv,
            )
            sv_set = set(sv)
            sedges = [e for e in bm_rim.edges if e.verts[0] in sv_set and e.verts[1] in sv_set]
            b_res = bmesh.ops.bevel(
                bm_rim, geom=sedges, offset=0.0035, segments=1, profile=0.5, affect="EDGES"
            )
            all_sv = [v for v in sv_set | set(b_res.get("verts", [])) if v.is_valid]
            bmesh.ops.transform(
                bm_rim,
                matrix=Matrix.Translation(mid) @ rot_m,
                verts=all_sv,
            )

    new_mesh_object(
        f"rim_{suffix}", bm_rim, mats["rim_alloy"], parent=wheel_root, auto_smooth_deg=45.0
    )

    # 3. Ventilated Metallic Brake Rotor Disc + Center Bell + Center Lock / Lug Nuts
    bm_disc = bmesh.new()
    disc_x = out_sign * hw * 0.18
    add_cylinder_bm(
        bm_disc,
        center=(disc_x, 0.0, 0.0),
        radius_a=rim_radius * 0.78,
        radius_b=rim_radius * 0.78,
        depth=0.026,
        segments=36,
        rot_deg=(0.0, 90.0, 0.0),
    )
    add_cylinder_bm(
        bm_disc,
        center=(out_sign * hw * 0.34, 0.0, 0.0),
        radius_a=rim_radius * 0.33,
        radius_b=rim_radius * 0.29,
        depth=0.042,
        segments=24,
        rot_deg=(0.0, 90.0 * out_sign, 0.0),
    )
    add_cylinder_bm(
        bm_disc,
        center=(out_sign * hw * 0.54, 0.0, 0.0),
        radius_a=rim_radius * 0.095,
        radius_b=rim_radius * 0.085,
        depth=0.018,
        segments=18,
        rot_deg=(0.0, 90.0 * out_sign, 0.0),
    )
    for b_idx in range(5):
        bang = (b_idx / 5.0) * math.tau
        add_cylinder_bm(
            bm_disc,
            center=(
                out_sign * hw * 0.51,
                math.cos(bang) * rim_radius * 0.155,
                math.sin(bang) * rim_radius * 0.155,
            ),
            radius_a=0.011,
            radius_b=0.011,
            depth=0.022,
            segments=8,
            rot_deg=(0.0, 90.0, 0.0),
        )
    new_mesh_object(
        f"brake_{suffix}", bm_disc, mats["brake_disc"], parent=wheel_root, auto_smooth_deg=42.0
    )

    # 4. Brake Caliper (`brake_caliper`)
    bm_cal = bmesh.new()
    cal_ang = math.radians(22.0 if pos[1] > 0 else 158.0)
    add_rounded_box_bm(
        bm_cal,
        center=(
            disc_x + out_sign * 0.018,
            math.cos(cal_ang) * rim_radius * 0.61,
            math.sin(cal_ang) * rim_radius * 0.61,
        ),
        size=(0.072, 0.095, 0.175),
        bevel=0.016,
        segments=2,
        rot_deg=(-math.degrees(cal_ang), 0.0, 0.0),
    )
    new_mesh_object(
        f"caliper_{suffix}",
        bm_cal,
        mats["brake_caliper"],
        parent=wheel_root,
        auto_smooth_deg=42.0,
    )

    return wheel_root


# ---------------------------------------------------------------------------
# Hollow 3D Cabin Tub, Bolstered Seats, Roll-Cage & Animated Steering Wheel
# ---------------------------------------------------------------------------


def build_cabin_interior_and_steering(
    root: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    tub_y_range: tuple[float, float],
    tub_width: float,
    floor_z: float,
    belt_z: float,
    roof_z: float,
    seat_y: float,
    seat_z: float,
    dash_y: float,
    dash_z: float,
    steer_pos: tuple[float, float, float],
    include_rollcage: bool = False,
) -> None:
    bm_int = bmesh.new()
    y_back, y_front = tub_y_range
    tub_len = y_front - y_back
    tub_cy = 0.5 * (y_back + y_front)

    add_rounded_box_bm(bm_int, (0.0, tub_cy, floor_z), (tub_width, tub_len, 0.045), bevel=0.01)
    add_rounded_box_bm(
        bm_int,
        (0.0, y_front - 0.06, 0.5 * (floor_z + belt_z)),
        (tub_width, 0.10, belt_z - floor_z + 0.04),
        bevel=0.015,
    )
    parcel_len = max(0.36, (seat_y - 0.34) - y_back)
    add_rounded_box_bm(
        bm_int,
        (0.0, y_back + parcel_len * 0.5, belt_z - 0.19),
        (tub_width * 0.96, parcel_len, 0.08),
        bevel=0.02,
    )
    add_rounded_box_bm(
        bm_int,
        (0.0, y_back + 0.05, 0.5 * (floor_z + belt_z - 0.14)),
        (tub_width * 0.96, 0.10, belt_z - floor_z - 0.10),
        bevel=0.015,
    )
    for sx in (-1.0, 1.0):
        add_rounded_box_bm(
            bm_int,
            (sx * (tub_width * 0.5 - 0.035), tub_cy + 0.08, 0.5 * (floor_z + belt_z) - 0.02),
            (0.065, tub_len * 0.86, belt_z - floor_z - 0.04),
            bevel=0.018,
        )
        add_rounded_box_bm(
            bm_int,
            (sx * (tub_width * 0.5 - 0.075), seat_y + 0.12, seat_z + 0.20),
            (0.06, 0.62, 0.045),
            bevel=0.012,
        )

    add_rounded_box_bm(
        bm_int,
        center=(0.0, dash_y, dash_z),
        size=(tub_width * 0.95, 0.44, 0.23),
        bevel=0.035,
        rot_deg=(-10.0, 0.0, 0.0),
    )
    add_rounded_box_bm(
        bm_int,
        center=(-0.35, dash_y - 0.06, dash_z + 0.125),
        size=(0.35, 0.25, 0.12),
        bevel=0.026,
    )
    add_rounded_box_bm(
        bm_int,
        center=(0.0, seat_y + 0.20, seat_z - 0.03),
        size=(0.22, 1.18, 0.22),
        bevel=0.03,
    )
    add_rounded_box_bm(
        bm_int,
        center=(0.0, dash_y - 0.16, roof_z - 0.11),
        size=(0.20, 0.045, 0.058),
        bevel=0.012,
    )

    for sx in (-0.35, 0.35):
        add_rounded_box_bm(
            bm_int,
            center=(sx, seat_y + 0.07, seat_z),
            size=(0.43, 0.48, 0.10),
            bevel=0.025,
            rot_deg=(7.0, 0.0, 0.0),
        )
        for bx in (-0.195, 0.195):
            add_rounded_box_bm(
                bm_int,
                center=(sx + bx, seat_y + 0.08, seat_z + 0.065),
                size=(0.075, 0.45, 0.13),
                bevel=0.022,
                rot_deg=(7.0, 0.0, 0.0),
            )
        add_rounded_box_bm(
            bm_int,
            center=(sx, seat_y - 0.19, seat_z + 0.33),
            size=(0.41, 0.105, 0.56),
            bevel=0.028,
            rot_deg=(-17.0, 0.0, 0.0),
        )
        for bx in (-0.21, 0.21):
            add_rounded_box_bm(
                bm_int,
                center=(sx + bx, seat_y - 0.16, seat_z + 0.42),
                size=(0.07, 0.14, 0.30),
                bevel=0.02,
                rot_deg=(-17.0, 0.0, -bx * 45.0),
            )
        add_rounded_box_bm(
            bm_int,
            center=(sx, seat_y - 0.29, seat_z + 0.67),
            size=(0.26, 0.10, 0.23),
            bevel=0.032,
            rot_deg=(-11.0, 0.0, 0.0),
        )

    new_mesh_object(
        "interior_cabin", bm_int, mats["interior_dark"], parent=root, auto_smooth_deg=46.0
    )

    if include_rollcage:
        bm_cage = bmesh.new()
        cage_y = seat_y - 0.38
        z_low = seat_z + 0.14
        z_hi = roof_z - 0.13
        add_tube_along_curve_bm(
            bm_cage,
            [
                (-0.53, cage_y, z_low),
                (-0.52, cage_y, z_hi - 0.05),
                (-0.44, cage_y, z_hi),
                (0.44, cage_y, z_hi),
                (0.52, cage_y, z_hi - 0.05),
                (0.53, cage_y, z_low),
            ],
            radius=0.022,
            sides=12,
        )
        add_tube_along_curve_bm(
            bm_cage, [(-0.50, cage_y, z_low + 0.06), (0.46, cage_y, z_hi - 0.03)], 0.019, 10
        )
        add_tube_along_curve_bm(
            bm_cage, [(0.50, cage_y, z_low + 0.06), (-0.46, cage_y, z_hi - 0.03)], 0.019, 10
        )
        add_tube_along_curve_bm(
            bm_cage, [(-0.52, cage_y, seat_z + 0.44), (0.52, cage_y, seat_z + 0.44)], 0.020, 10
        )
        for sx in (-1.0, 1.0):
            add_tube_along_curve_bm(
                bm_cage,
                [(sx * 0.45, cage_y, z_hi - 0.02), (sx * 0.48, y_back + 0.18, belt_z - 0.15)],
                0.020,
                10,
            )
            add_tube_along_curve_bm(
                bm_cage,
                [(sx * 0.46, cage_y, z_hi), (sx * 0.46, dash_y - 0.18, z_hi - 0.03)],
                0.018,
                10,
            )
        add_tube_along_curve_bm(
            bm_cage,
            [(-0.48, y_back + 0.18, belt_z - 0.15), (0.48, y_back + 0.18, belt_z - 0.15)],
            0.020,
            10,
        )
        new_mesh_object(
            "rally_rollcage", bm_cage, mats["chrome_exhaust"], parent=root, auto_smooth_deg=46.0
        )

    sw_root = bpy.data.objects.new("steering_wheel", None)
    sw_root.location = Vector(steer_pos)
    sw_root.rotation_euler = Euler((math.radians(68.0), 0.0, 0.0), "XYZ")
    bpy.context.collection.objects.link(sw_root)
    sw_root.parent = root

    bm_sw = bmesh.new()
    sw_r = 0.172
    tube_r = 0.019
    segs_u, segs_v = 32, 12
    sw_rings = []
    for i in range(segs_u):
        a = (i / segs_u) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        rad = sw_r * (0.87 if sa < -0.55 else 1.0)
        ring = []
        for j in range(segs_v):
            b = (j / segs_v) * math.tau
            rr = rad + math.cos(b) * tube_r
            zz = math.sin(b) * tube_r
            ring.append(bm_sw.verts.new((rr * ca, rr * sa, zz)))
        sw_rings.append(ring)
    for i in range(segs_u):
        r0, r1 = sw_rings[i], sw_rings[(i + 1) % segs_u]
        for j in range(segs_v):
            jn = (j + 1) % segs_v
            bm_sw.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
    add_cylinder_bm(bm_sw, (0.0, 0.0, 0.0), 0.050, 0.046, 0.036, 18)
    add_cylinder_bm(bm_sw, (0.0, 0.0, -0.10), 0.028, 0.032, 0.18, 14)
    add_rounded_box_bm(bm_sw, (-0.09, 0.01, 0.0), (0.14, 0.028, 0.016), bevel=0.004)
    add_rounded_box_bm(bm_sw, (0.09, 0.01, 0.0), (0.14, 0.028, 0.016), bevel=0.004)
    add_rounded_box_bm(bm_sw, (0.0, -0.08, 0.0), (0.028, 0.12, 0.016), bevel=0.004)
    new_mesh_object(
        "steering_rim", bm_sw, mats["interior_dark"], parent=sw_root, auto_smooth_deg=45.0
    )


# ---------------------------------------------------------------------------
# Vehicle 01 (Reference Sample Car): 「砾石 RS」(public/horizon/gravel_rs.glb)
# ---------------------------------------------------------------------------


def build_gravel_rs() -> None:
    reset_scene()
    mats = create_material_palette()

    root = bpy.data.objects.new("gravel_rs_root", None)
    bpy.context.collection.objects.link(root)

    # Stepped muscular rear bumper + upright WRC hatch + sculpted sloped rally nose
    stations = [
        # Lower rear bumper step (extends aft to Y = -1.98 + 0.08 bow = -2.06 at center!)
        {"y": -1.98, "z_floor": 0.24, "w_floor": 0.72, "w_sill": 0.84, "z_sill": 0.30, "w_flank": 0.90, "z_flank": 0.54, "w_shoulder": 0.85, "z_shoulder": 0.64, "w_belt": 0.78, "z_belt": 0.70, "w_cantrail": 0.66, "z_cantrail": 0.73, "z_roof": 0.74},
        # Sculpted tailgate step-in shelf above rear bumper (`Z = 0.65..0.95`)
        {"y": -1.93, "z_floor": 0.21, "w_floor": 0.78, "w_sill": 0.88, "z_sill": 0.27, "w_flank": 0.93, "z_flank": 0.57, "w_shoulder": 0.88, "z_shoulder": 0.86, "w_belt": 0.81, "z_belt": 0.95, "w_cantrail": 0.70, "z_cantrail": 0.97, "z_roof": 0.985},
        # Base of steep upright rear hatch glass (Y = -1.86)
        {"y": -1.86, "z_floor": 0.19, "w_floor": 0.81, "w_sill": 0.90, "z_sill": 0.25, "w_flank": 0.94, "z_flank": 0.60, "w_shoulder": 0.89, "z_shoulder": 0.92, "w_belt": 0.82, "z_belt": 0.985, "w_cantrail": 0.69, "z_cantrail": 1.03, "z_roof": 1.05},
        {"y": -1.65, "z_floor": 0.18, "w_floor": 0.83, "w_sill": 0.91, "z_sill": 0.22, "w_flank": 0.94, "z_flank": 0.61, "w_shoulder": 0.90, "z_shoulder": 0.93, "w_belt": 0.83, "z_belt": 0.99, "w_cantrail": 0.65, "z_cantrail": 1.24, "z_roof": 1.27},
        # Top rear roof header (Y = -1.44, Z_roof = 1.402)
        {"y": -1.44, "z_floor": 0.175, "w_floor": 0.84, "w_sill": 0.91, "z_sill": 0.20, "w_flank": 0.94, "z_flank": 0.61, "w_shoulder": 0.90, "z_shoulder": 0.93, "w_belt": 0.83, "z_belt": 0.99, "w_cantrail": 0.63, "z_cantrail": 1.365, "z_roof": 1.402},
        # Rear axle center (Y = -1.22)
        {"y": -1.22, "z_floor": 0.17, "w_floor": 0.84, "w_sill": 0.91, "z_sill": 0.19, "w_flank": 0.93, "z_flank": 0.60, "w_shoulder": 0.89, "z_shoulder": 0.92, "w_belt": 0.83, "z_belt": 0.985, "w_cantrail": 0.64, "z_cantrail": 1.39, "z_roof": 1.430},
        # B-pillar & peak hatchback roof (Y = -0.38)
        {"y": -0.38, "z_floor": 0.17, "w_floor": 0.83, "w_sill": 0.89, "z_sill": 0.185, "w_flank": 0.915, "z_flank": 0.58, "w_shoulder": 0.88, "z_shoulder": 0.90, "w_belt": 0.825, "z_belt": 0.965, "w_cantrail": 0.65, "z_cantrail": 1.402, "z_roof": 1.442},
        # Front windshield top header (Y = +0.16)
        {"y": 0.16, "z_floor": 0.17, "w_floor": 0.83, "w_sill": 0.89, "z_sill": 0.185, "w_flank": 0.915, "z_flank": 0.57, "w_shoulder": 0.88, "z_shoulder": 0.88, "w_belt": 0.825, "z_belt": 0.95, "w_cantrail": 0.64, "z_cantrail": 1.375, "z_roof": 1.412},
        {"y": 0.43, "z_floor": 0.17, "w_floor": 0.83, "w_sill": 0.90, "z_sill": 0.185, "w_flank": 0.92, "z_flank": 0.56, "w_shoulder": 0.88, "z_shoulder": 0.87, "w_belt": 0.83, "z_belt": 0.935, "w_cantrail": 0.68, "z_cantrail": 1.15, "z_roof": 1.18},
        # Windshield cowl base (Y = +0.69)
        {"y": 0.69, "z_floor": 0.17, "w_floor": 0.83, "w_sill": 0.90, "z_sill": 0.19, "w_flank": 0.925, "z_flank": 0.56, "w_shoulder": 0.885, "z_shoulder": 0.86, "w_belt": 0.83, "z_belt": 0.925, "w_cantrail": 0.72, "z_cantrail": 0.94, "z_roof": 0.952, "dome": 0.012},
        # Front axle center (Y = +1.28)
        {"y": 1.28, "z_floor": 0.175, "w_floor": 0.83, "w_sill": 0.90, "z_sill": 0.195, "w_flank": 0.925, "z_flank": 0.55, "w_shoulder": 0.88, "z_shoulder": 0.83, "w_belt": 0.80, "z_belt": 0.885, "w_cantrail": 0.67, "z_cantrail": 0.90, "z_roof": 0.910, "dome": 0.022},
        # Tapered sculpted front hood & headlight chamfer shelf (leaves front corners cleanly sculpted for headlights!)
        {"y": 1.74, "z_floor": 0.18, "w_floor": 0.80, "w_sill": 0.87, "z_sill": 0.20, "w_flank": 0.89, "z_flank": 0.50, "w_shoulder": 0.82, "z_shoulder": 0.72, "w_belt": 0.72, "z_belt": 0.78, "w_cantrail": 0.57, "z_cantrail": 0.805, "z_roof": 0.818, "dome": 0.012},
        {"y": 1.94, "z_floor": 0.185, "w_floor": 0.74, "w_sill": 0.82, "z_sill": 0.21, "w_flank": 0.84, "z_flank": 0.45, "w_shoulder": 0.74, "z_shoulder": 0.60, "w_belt": 0.63, "z_belt": 0.66, "w_cantrail": 0.48, "z_cantrail": 0.685, "z_roof": 0.698},
        {"y": 2.04, "z_floor": 0.195, "w_floor": 0.64, "w_sill": 0.72, "z_sill": 0.23, "w_flank": 0.74, "z_flank": 0.40, "w_shoulder": 0.63, "z_shoulder": 0.51, "w_belt": 0.52, "z_belt": 0.56, "w_cantrail": 0.36, "z_cantrail": 0.58, "z_roof": 0.59},
    ]

    arches = [
        {"y": -1.22, "z": 0.365, "r_open": 0.426, "flare": 0.082, "box_flat": 0.75, "flare_span": 1.54},
        {"y": 1.28, "z": 0.365, "r_open": 0.428, "flare": 0.078, "box_flat": 0.75, "flare_span": 1.50},
    ]

    greenhouse = {
        "y_ws_bot": 0.68,
        "y_ws_top": 0.16,
        "y_rw_top": -1.44,
        "y_rw_bot": -1.85,
        "y_sw_front": 0.56,
        "y_sw_rear": -1.30,
        "y_bpillar_bot": -0.36,
        "y_bpillar_top": -0.38,
        "bpillar_half": 0.040,
        "a_pillar_w": 0.082,
        "c_pillar_w": 0.132,
    }

    seams = {
        "transverse_y": [-1.86, -0.44, 0.60, 0.70, 1.84],
        "door_seams_y": [-0.44, 0.60],
        "bumper_seams_y": [-1.86, 1.84],
        "hood_seams_y": [0.70, 1.84],
        "hood_y_range": (0.70, 1.84),
        "tailgate_y_max": -1.85,
        "door_y_range": (-0.44, 0.60),
    }

    build_automotive_body_with_windows(
        stations, arches, greenhouse, seams, nose_curvature=(0.075, 0.115), mats=mats, root=root
    )
    build_side_mirrors_and_handles(
        mirror_pos=(0.945, 0.48, 0.99),
        handle_pos=(0.916, -0.24, 0.84),
        is_gt=False,
        mats=mats,
        root=root,
    )

    # --- Painted Rally Add-ons (`body_addons` -> `body_color`) ---
    bm_rbody = bmesh.new()
    add_rounded_box_bm(
        bm_rbody,
        center=(0.0, -0.02, 1.450),
        size=(0.22, 0.34, 0.040),
        bevel=0.016,
        segments=3,
        rot_deg=(-3.5, 0.0, 0.0),
    )
    add_rounded_box_bm(
        bm_rbody,
        center=(0.0, 1.32, 0.932),
        size=(0.52, 0.42, 0.032),
        bevel=0.013,
        segments=2,
        rot_deg=(-6.5, 0.0, 0.0),
    )
    # WRC Twin-Deck Roof Wing Upper Cambered Airfoil (`body_color`)
    add_rounded_box_bm(
        bm_rbody,
        center=(0.0, -1.72, 1.545),
        size=(0.74, 0.27, 0.026),
        bevel=0.009,
        segments=2,
        rot_deg=(10.0, 0.0, 0.0),
    )
    for sx in (-1.0, 1.0):
        add_rounded_box_bm(
            bm_rbody,
            center=(sx * 0.52, -1.73, 1.554),
            size=(0.36, 0.28, 0.026),
            bevel=0.009,
            segments=2,
            rot_deg=(10.0, sx * -4.0, sx * 3.0),
        )
    new_mesh_object("body_addons", bm_rbody, mats["body_color"], parent=root, auto_smooth_deg=44.0)

    # --- WRC Carbon Aero, Wing Pylons, Thin Mudflaps, Wipers & Diffuser (`carbon_trim`) ---
    bm_aero = bmesh.new()
    add_rounded_box_bm(
        bm_aero,
        center=(0.0, -1.66, 1.452),
        size=(1.36, 0.22, 0.022),
        bevel=0.007,
        segments=2,
        rot_deg=(6.0, 0.0, 0.0),
    )
    for sx in (-1.0, 1.0):
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.41, -1.58, 1.465),
            size=(0.026, 0.22, 0.175),
            bevel=0.008,
            segments=2,
            rot_deg=(-18.0, 0.0, 0.0),
        )
        add_rounded_box_bm(
            bm_aero, center=(sx * 0.41, -1.50, 1.395), size=(0.052, 0.13, 0.026), bevel=0.007
        )
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.70, -1.71, 1.50),
            size=(0.020, 0.36, 0.20),
            bevel=0.008,
            segments=2,
            rot_deg=(7.0, 0.0, 0.0),
        )
        # 4-Corner Thin Rally Mudflaps
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.875, -1.65, 0.195),
            size=(0.265, 0.010, 0.245),
            bevel=0.004,
            rot_deg=(3.0, 0.0, 0.0),
        )
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.875, 0.84, 0.195),
            size=(0.255, 0.010, 0.235),
            bevel=0.004,
            rot_deg=(2.5, 0.0, 0.0),
        )
        add_rounded_box_bm(
            bm_aero, center=(sx * 0.902, 0.03, 0.172), size=(0.065, 1.62, 0.038), bevel=0.010
        )
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.78, 1.98, 0.29),
            size=(0.055, 0.18, 0.018),
            bevel=0.005,
            rot_deg=(12.0, sx * -14.0, sx * -22.0),
        )

    # Curved front rally chin splitter following bowed nose + rear 4-fin diffuser
    front_lip_curve = [
        (x, 2.04 + 0.115 * (1.0 - min(1.0, (x / 0.76) ** 2)) + 0.03, 0.185)
        for x in (-0.76, -0.52, -0.26, 0.0, 0.26, 0.52, 0.76)
    ]
    add_curved_ribbon_box_bm(bm_aero, front_lip_curve, half_height=0.016, depth_y=0.16)

    rear_diff_curve = [
        (x, -1.97 - 0.075 * (1.0 - min(1.0, (x / 0.74) ** 2)), 0.255)
        for x in (-0.74, -0.48, -0.24, 0.0, 0.24, 0.48, 0.74)
    ]
    add_curved_ribbon_box_bm(bm_aero, rear_diff_curve, half_height=0.075, depth_y=0.14)
    for fx in (-0.38, -0.13, 0.13, 0.38):
        fy = -1.99 - 0.075 * (1.0 - (fx / 0.74) ** 2)
        add_rounded_box_bm(
            bm_aero, (fx, fy - 0.03, 0.215), (0.018, 0.18, 0.145), bevel=0.005, rot_deg=(-6.0, 0.0, 0.0)
        )

    # Wipers + curved satin-black tailgate garnish strip + recessed license plate bezel
    add_rounded_box_bm(
        bm_aero, (-0.18, 0.65, 0.955), (0.48, 0.022, 0.018), bevel=0.004, rot_deg=(0.0, 0.0, 8.0)
    )
    add_rounded_box_bm(
        bm_aero, (0.24, 0.64, 0.955), (0.44, 0.022, 0.018), bevel=0.004, rot_deg=(0.0, 0.0, 6.0)
    )
    add_rounded_box_bm(
        bm_aero, (0.14, -1.83, 1.025), (0.34, 0.018, 0.018), bevel=0.004, rot_deg=(42.0, 0.0, -8.0)
    )
    garnish_curve = [
        (x, -1.958 - 0.075 * (1.0 - (x / 0.86) ** 2), 0.885)
        for x in (-0.42, -0.20, 0.0, 0.20, 0.42)
    ]
    add_curved_ribbon_box_bm(bm_aero, garnish_curve, half_height=0.020, depth_y=0.028)
    add_rounded_box_bm(
        bm_aero, (0.0, -2.025, 0.56), (0.55, 0.034, 0.160), bevel=0.010, rot_deg=(-4.0, 0.0, 0.0)
    )

    new_mesh_object("carbon_trim", bm_aero, mats["carbon_trim"], parent=root, auto_smooth_deg=42.0)

    # --- Surface-Conformal Dark Grilles, Arch Vents & Curved 3D Lamp Cavities (`grill_dark`) ---
    bm_grill = bmesh.new()

    def rs_front_y(x_abs: float, base_y: float) -> float:
        return base_y + 0.040 + 0.115 * (1.0 - min(1.0, (x_abs / 0.82) ** 2))

    def rs_rear_y(x_abs: float, base_y: float = -1.925) -> float:
        return base_y - 0.034 - 0.075 * (1.0 - min(1.0, (x_abs / 0.86) ** 2))

    # Front curved lower intercooler mouth + upper rally grille slot + hood/roof vents
    ic_curve = [(x, rs_front_y(abs(x), 2.025), 0.35) for x in (-0.48, -0.24, 0.0, 0.24, 0.48)]
    add_curved_ribbon_box_bm(bm_grill, ic_curve, half_height=0.105, depth_y=0.055)
    ug_curve = [(x, rs_front_y(abs(x), 1.985), 0.565) for x in (-0.40, -0.20, 0.0, 0.20, 0.40)]
    add_curved_ribbon_box_bm(bm_grill, ug_curve, half_height=0.038, depth_y=0.048)

    add_rounded_box_bm(bm_grill, (0.0, 1.51, 0.928), (0.44, 0.05, 0.026), bevel=0.006)
    add_rounded_box_bm(bm_grill, (0.0, 0.145, 1.450), (0.17, 0.04, 0.026), bevel=0.005)

    for sx in (-1.0, 1.0):
        # Surface-conformal Front Headlight Cavity (proud of chamfered front corner so 100% visible!)
        hl_curve = [
            (sx * x, rs_front_y(x, 1.955) - (x - 0.40) * 0.28, 0.610 + (x - 0.40) * 0.16)
            for x in (0.39, 0.52, 0.65, 0.76)
        ]
        add_curved_ribbon_box_bm(bm_grill, hl_curve, half_height=0.062, depth_y=0.078)

        # Front corner fog/brake-duct housings
        fog_y = rs_front_y(0.64, 2.00)
        add_rounded_box_bm(
            bm_grill,
            (sx * 0.64, fog_y, 0.35),
            (0.20, 0.065, 0.135),
            bevel=0.014,
            rot_deg=(0.0, 0.0, sx * -20.0),
        )
        # Widebody rear fender extractor vents
        add_rounded_box_bm(
            bm_grill,
            (sx * 0.915, -1.72, 0.56),
            (0.045, 0.10, 0.24),
            bevel=0.008,
            rot_deg=(6.0, 0.0, sx * 8.0),
        )
        # Surface-conformal Rear Taillight Cavity (`灯腔` — follows exact rear curvature!)
        tl_curve = [
            (sx * x, rs_rear_y(x, -1.922), 0.885)
            for x in (0.41, 0.53, 0.66, 0.78, 0.85)
        ]
        add_curved_ribbon_box_bm(bm_grill, tl_curve, half_height=0.056, depth_y=0.046)

        # Hollow dark inner bore inside each exhaust cannon
        ex_y = rs_rear_y(0.52, -1.99)
        add_cylinder_bm(
            bm_grill, (sx * 0.52, ex_y, 0.255), 0.045, 0.045, 0.14, 20, rot_deg=(90.0, 0.0, 0.0)
        )

    new_mesh_object("grills", bm_grill, mats["grill_dark"], parent=root, auto_smooth_deg=42.0)

    # --- Brushed Skid Plate, Intercooler Core, Reverse Bars & Exhausts (`chrome_exhaust`) ---
    bm_metal = bmesh.new()
    add_rounded_box_bm(
        bm_metal, (0.0, 2.13, 0.168), (0.88, 0.24, 0.024), bevel=0.006, rot_deg=(15.0, 0.0, 0.0)
    )
    add_rounded_box_bm(bm_metal, (0.0, 2.115, 0.35), (0.82, 0.025, 0.15), bevel=0.005)
    for sx in (-1.0, 1.0):
        ex_y = rs_rear_y(0.52, -2.00)
        add_cylinder_bm(
            bm_metal,
            (sx * 0.52, ex_y, 0.255),
            0.056,
            0.052,
            0.15,
            24,
            rot_deg=(90.0, 0.0, 0.0),
            cap_ends=False,
        )
        # Silver reverse / turn-signal optical strip tucked inside each taillight cavity
        rev_pts = [
            (sx * x, rs_rear_y(x, -1.940), 0.856) for x in (0.46, 0.58, 0.70)
        ]
        add_tube_along_curve_bm(bm_metal, rev_pts, radius=0.0075, sides=8)
    new_mesh_object(
        "chrome_exhaust", bm_metal, mats["chrome_exhaust"], parent=root, auto_smooth_deg=44.0
    )

    # --- Multi-Layer RS Lamp System: C-Hook Guides + Unlit/Brake Jewels + Crystal Outer Lens! ---
    bm_tail_run = bmesh.new()
    bm_tail_brk = bmesh.new()
    bm_lens = bmesh.new()

    for sx in (-1.0, 1.0):
        # 1. Conformal C-hook 3D LED running light guide (`taillight_glass`)
        c_pts = [
            (sx * 0.42, rs_rear_y(0.42, -1.944), 0.922),
            (sx * 0.62, rs_rear_y(0.62, -1.944), 0.924),
            (sx * 0.79, rs_rear_y(0.79, -1.944), 0.920),
            (sx * 0.835, rs_rear_y(0.835, -1.942), 0.885),
            (sx * 0.79, rs_rear_y(0.79, -1.944), 0.848),
            (sx * 0.64, rs_rear_y(0.64, -1.944), 0.846),
        ]
        add_tube_along_curve_bm(bm_tail_run, c_pts, radius=0.0115, sides=10)

        # 2. Three stepped jewel brake-chamber blocks (`taillight_brake` — unlit dark ruby, blazes on brake!)
        for x_off in (0.48, 0.59, 0.70):
            add_rounded_box_bm(
                bm_tail_brk,
                center=(sx * x_off, rs_rear_y(x_off, -1.941), 0.888),
                size=(0.078, 0.022, 0.038),
                bevel=0.006,
                rot_deg=(0.0, 0.0, sx * 10.0),
            )

        # 3. Flush crystal-clear curved outer polycarbonate lens cover (`taillight_lens`)
        tl_lens_curve = [
            (sx * x, rs_rear_y(x, -1.946), 0.885)
            for x in (0.415, 0.53, 0.66, 0.78, 0.845)
        ]
        add_curved_ribbon_box_bm(bm_lens, tl_lens_curve, half_height=0.052, depth_y=0.016)

        # Front headlight crystal-clear curved outer lens cover
        hl_lens_curve = [
            (sx * x, rs_front_y(x, 1.992) - (x - 0.40) * 0.28, 0.610 + (x - 0.40) * 0.16)
            for x in (0.40, 0.52, 0.65, 0.755)
        ]
        add_curved_ribbon_box_bm(bm_lens, hl_lens_curve, half_height=0.058, depth_y=0.014)

    # High-mount roof spoiler 3rd brake light strip (`CHMSL`) + F1 lower diffuser rain light
    add_rounded_box_bm(bm_tail_brk, (0.0, -1.48, 1.392), (0.36, 0.022, 0.018), bevel=0.004)
    add_rounded_box_bm(bm_tail_brk, (0.0, -2.055, 0.255), (0.075, 0.022, 0.042), bevel=0.005)

    new_mesh_object(
        "lights_red", bm_tail_run, mats["taillight_glass"], parent=root, auto_smooth_deg=46.0
    )
    new_mesh_object(
        "lights_brake", bm_tail_brk, mats["taillight_brake"], parent=root, auto_smooth_deg=44.0
    )
    new_mesh_object(
        "lamp_lenses", bm_lens, mats["taillight_lens"], parent=root, auto_smooth_deg=48.0
    )

    # --- Front Bi-LED Projector Headlights (`lights`) & Rally Fog/DRL LEDs (`leds`) ---
    bm_hl = bmesh.new()
    bm_drl = bmesh.new()
    for sx in (-1.0, 1.0):
        for x_p in (0.48, 0.62):
            py_p = rs_front_y(x_p, 1.982) - (x_p - 0.40) * 0.28
            pz_p = 0.615 + (x_p - 0.40) * 0.16
            add_cylinder_bm(
                bm_hl,
                (sx * x_p, py_p, pz_p),
                0.032,
                0.026,
                0.042,
                22,
                rot_deg=(90.0, 0.0, sx * -18.0),
            )
        # Sharp Rally LED DRL eyebrow & hockey-stick lightguide
        drl_pts = [
            (sx * 0.41, rs_front_y(0.41, 1.990), 0.575),
            (sx * 0.65, rs_front_y(0.65, 1.990) - 0.25 * 0.28, 0.575 + 0.25 * 0.16),
            (sx * 0.74, rs_front_y(0.74, 1.988) - 0.34 * 0.28, 0.648 + 0.34 * 0.16),
        ]
        add_tube_along_curve_bm(bm_drl, drl_pts, radius=0.010, sides=10)
        # Lower bumper round rally fog projectors + twin upper-grille auxiliary rally spot lamps!
        add_cylinder_bm(
            bm_drl,
            (sx * 0.64, rs_front_y(0.64, 2.025), 0.35),
            0.046,
            0.040,
            0.040,
            20,
            rot_deg=(90.0, 0.0, sx * -16.0),
        )
        add_cylinder_bm(
            bm_drl,
            (sx * 0.24, rs_front_y(0.24, 2.005), 0.565),
            0.034,
            0.030,
            0.035,
            20,
            rot_deg=(90.0, 0.0, 0.0),
        )
    new_mesh_object("lights", bm_hl, mats["headlight_lens"], parent=root, auto_smooth_deg=44.0)
    new_mesh_object("leds", bm_drl, mats["drl_led"], parent=root, auto_smooth_deg=44.0)

    # --- Enclosed Dark Cabin Tub + WRC Roll-Cage + Bucket Seats + Animated Steering Wheel ---
    build_cabin_interior_and_steering(
        root=root,
        mats=mats,
        tub_y_range=(-1.83, 0.66),
        tub_width=1.46,
        floor_z=0.22,
        belt_z=0.92,
        roof_z=1.39,
        seat_y=-0.30,
        seat_z=0.40,
        dash_y=0.44,
        dash_z=0.77,
        steer_pos=(-0.35, 0.21, 0.82),
        include_rollcage=True,
    )

    # --- 4 Independent Thick-Sidewall Gravel Wheels (exact Z = 0.000 ground contact!) ---
    for w_name, wx, wy, is_r in (
        ("wheel_fl", -0.845, 1.28, False),
        ("wheel_fr", 0.845, 1.28, True),
        ("wheel_rl", -0.850, -1.22, False),
        ("wheel_rr", 0.850, -1.22, True),
    ):
        build_wheel_assembly(
            w_name, (wx, wy, 0.365), is_r, 0.365, 0.255, 0.224, 12, "rally", mats, root
        )

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = str(OUT_DIR / "gravel_rs.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
    )
    print(f"Exported Gravel RS -> {out_path}")


# ---------------------------------------------------------------------------
# Vehicle 02: 「岬湾 GT」(public/horizon/cape_gt.glb)
# ---------------------------------------------------------------------------


def build_cape_gt() -> None:
    reset_scene()
    mats = create_material_palette()

    root = bpy.data.objects.new("cape_gt_root", None)
    bpy.context.collection.objects.link(root)

    # Sleek taut front-mid RWD 2-door GT coupe proportions:
    # Continuous flowing long hood (no front-arch camel hump!), raked coupe windshield,
    # teardrop frameless coupe side glass with raked rear quarter-window divider,
    # sensual Coke-bottle rear haunches, and crisp upswept Kammback ducktail!
    stations = [
        # Kammback rear valence & upswept integrated ducktail trailing edge
        {"y": -2.19, "z_floor": 0.24, "w_floor": 0.68, "w_sill": 0.80, "z_sill": 0.31, "w_flank": 0.86, "z_flank": 0.52, "w_shoulder": 0.82, "z_shoulder": 0.78, "w_belt": 0.74, "z_belt": 0.89, "w_cantrail": 0.60, "z_cantrail": 0.945, "z_roof": 0.968},
        {"y": -2.08, "z_floor": 0.20, "w_floor": 0.75, "w_sill": 0.86, "z_sill": 0.27, "w_flank": 0.92, "z_flank": 0.52, "w_shoulder": 0.88, "z_shoulder": 0.80, "w_belt": 0.78, "z_belt": 0.895, "w_cantrail": 0.62, "z_cantrail": 0.940, "z_roof": 0.960},
        # Base of fastback rear glass & start of ducktail kick-up (Y = -1.84)
        {"y": -1.84, "z_floor": 0.165, "w_floor": 0.81, "w_sill": 0.91, "z_sill": 0.22, "w_flank": 0.95, "z_flank": 0.51, "w_shoulder": 0.91, "z_shoulder": 0.81, "w_belt": 0.81, "z_belt": 0.875, "w_cantrail": 0.59, "z_cantrail": 0.910, "z_roof": 0.926},
        # Rear axle center (Y = -1.33) — broad muscular GT rear haunches!
        {"y": -1.33, "z_floor": 0.145, "w_floor": 0.83, "w_sill": 0.92, "z_sill": 0.185, "w_flank": 0.95, "z_flank": 0.51, "w_shoulder": 0.925, "z_shoulder": 0.825, "w_belt": 0.815, "z_belt": 0.885, "w_cantrail": 0.55, "z_cantrail": 1.055, "z_roof": 1.098},
        # Fastback rear roof header (Y = -0.92)
        {"y": -0.92, "z_floor": 0.14, "w_floor": 0.82, "w_sill": 0.90, "z_sill": 0.175, "w_flank": 0.92, "z_flank": 0.49, "w_shoulder": 0.88, "z_shoulder": 0.80, "w_belt": 0.79, "z_belt": 0.865, "w_cantrail": 0.54, "z_cantrail": 1.168, "z_roof": 1.210},
        # Peak set-back GT teardrop cabin roof + Coke-bottle door waist tuck (Y = -0.34, Z_roof = 1.228)
        {"y": -0.34, "z_floor": 0.135, "w_floor": 0.81, "w_sill": 0.88, "z_sill": 0.17, "w_flank": 0.895, "z_flank": 0.48, "w_shoulder": 0.855, "z_shoulder": 0.79, "w_belt": 0.78, "z_belt": 0.85, "w_cantrail": 0.55, "z_cantrail": 1.188, "z_roof": 1.228},
        # Front windshield top header (Y = -0.06)
        {"y": -0.06, "z_floor": 0.135, "w_floor": 0.81, "w_sill": 0.88, "z_sill": 0.17, "w_flank": 0.895, "z_flank": 0.48, "w_shoulder": 0.855, "z_shoulder": 0.79, "w_belt": 0.785, "z_belt": 0.848, "w_cantrail": 0.55, "z_cantrail": 1.168, "z_roof": 1.206},
        # Sleek raked GT windshield mid-slope
        {"y": 0.24, "z_floor": 0.135, "w_floor": 0.81, "w_sill": 0.89, "z_sill": 0.17, "w_flank": 0.905, "z_flank": 0.48, "w_shoulder": 0.865, "z_shoulder": 0.795, "w_belt": 0.795, "z_belt": 0.85, "w_cantrail": 0.61, "z_cantrail": 1.01, "z_roof": 1.04},
        # Base of A-pillar / cowl (Y = +0.52) — smooth transition into long GT hood!
        {"y": 0.52, "z_floor": 0.135, "w_floor": 0.82, "w_sill": 0.895, "z_sill": 0.175, "w_flank": 0.915, "z_flank": 0.48, "w_shoulder": 0.875, "z_shoulder": 0.805, "w_belt": 0.80, "z_belt": 0.858, "w_cantrail": 0.66, "z_cantrail": 0.872, "z_roof": 0.882, "dome": 0.016},
        # Mid long hood with taut central power dome (Y = +0.96)
        {"y": 0.96, "z_floor": 0.138, "w_floor": 0.82, "w_sill": 0.90, "z_sill": 0.175, "w_flank": 0.92, "z_flank": 0.48, "w_shoulder": 0.88, "z_shoulder": 0.80, "w_belt": 0.795, "z_belt": 0.852, "w_cantrail": 0.63, "z_cantrail": 0.860, "z_roof": 0.868, "dome": 0.026},
        # Front axle center (Y = +1.37) — taut continuous fender line (no camel hump!)
        {"y": 1.37, "z_floor": 0.142, "w_floor": 0.82, "w_sill": 0.90, "z_sill": 0.18, "w_flank": 0.925, "z_flank": 0.47, "w_shoulder": 0.88, "z_shoulder": 0.79, "w_belt": 0.78, "z_belt": 0.836, "w_cantrail": 0.60, "z_cantrail": 0.838, "z_roof": 0.844, "dome": 0.020},
        # Low sweeping GT shark-nose (chamfered upper corners so swept headlights sit 100% proud!)
        {"y": 1.86, "z_floor": 0.148, "w_floor": 0.79, "w_sill": 0.86, "z_sill": 0.19, "w_flank": 0.885, "z_flank": 0.43, "w_shoulder": 0.81, "z_shoulder": 0.65, "w_belt": 0.70, "z_belt": 0.71, "w_cantrail": 0.52, "z_cantrail": 0.725, "z_roof": 0.735, "dome": 0.010},
        {"y": 2.14, "z_floor": 0.155, "w_floor": 0.71, "w_sill": 0.78, "z_sill": 0.20, "w_flank": 0.80, "z_flank": 0.37, "w_shoulder": 0.69, "z_shoulder": 0.51, "w_belt": 0.58, "z_belt": 0.565, "w_cantrail": 0.41, "z_cantrail": 0.585, "z_roof": 0.595},
        {"y": 2.24, "z_floor": 0.165, "w_floor": 0.60, "w_sill": 0.66, "z_sill": 0.21, "w_flank": 0.68, "z_flank": 0.33, "w_shoulder": 0.56, "z_shoulder": 0.43, "w_belt": 0.46, "z_belt": 0.475, "w_cantrail": 0.30, "z_cantrail": 0.492, "z_roof": 0.500},
    ]

    arches = [
        {"y": -1.33, "z": 0.355, "r_open": 0.410, "flare": 0.062, "box_flat": 0.0, "flare_span": 1.64},
        {"y": 1.37, "z": 0.355, "r_open": 0.408, "flare": 0.040, "box_flat": 0.0, "flare_span": 1.50},
    ]

    greenhouse = {
        "y_ws_bot": 0.50,
        "y_ws_top": -0.06,
        "y_rw_top": -0.92,
        "y_rw_bot": -1.82,
        "y_sw_front": 0.38,
        "y_sw_rear": -1.14,
        # Sleek raked 2-door GT coupe rear quarter-window divider (pushed aft & tilted 28 deg!)
        "y_bpillar_bot": -0.64,
        "y_bpillar_top": -0.78,
        "bpillar_half": 0.022,
        "a_pillar_w": 0.080,
        "c_pillar_w": 0.148,
    }

    seams = {
        "transverse_y": [-1.94, -0.60, 0.44, 0.52, 1.98],
        "door_seams_y": [-0.60, 0.44],
        "bumper_seams_y": [-1.94, 1.98],
        "hood_seams_y": [0.52, 1.98],
        "hood_y_range": (0.52, 1.98),
        "tailgate_y_max": -1.83,
        "door_y_range": (-0.60, 0.44),
    }

    build_automotive_body_with_windows(
        stations, arches, greenhouse, seams, nose_curvature=(0.065, 0.145), mats=mats, root=root
    )
    build_side_mirrors_and_handles(
        mirror_pos=(0.940, 0.30, 0.895),
        handle_pos=(0.896, -0.46, 0.78),
        is_gt=True,
        mats=mats,
        root=root,
    )

    def gt_front_y(x_abs: float, base_y: float) -> float:
        return base_y + 0.145 * (1.0 - min(1.0, (x_abs / 0.78) ** 2))

    def gt_rear_y(x_abs: float, base_y: float = -2.185) -> float:
        return base_y - 0.065 * (1.0 - min(1.0, (x_abs / 0.84) ** 2))

    # --- Satin Carbon GT Aero Package (`carbon_trim`) ---
    bm_aero = bmesh.new()
    front_spl_curve = [
        (x, gt_front_y(abs(x), 2.20), 0.150)
        for x in (-0.76, -0.52, -0.26, 0.0, 0.26, 0.52, 0.76)
    ]
    add_curved_ribbon_box_bm(bm_aero, front_spl_curve, half_height=0.015, depth_y=0.18)

    for sx in (-1.0, 1.0):
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.77, gt_front_y(0.77, 2.14), 0.205),
            size=(0.028, 0.19, 0.105),
            bevel=0.008,
            rot_deg=(0.0, sx * 10.0, sx * -18.0),
        )
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.892, -0.02, 0.162),
            size=(0.066, 1.78, 0.032),
            bevel=0.009,
        )
        # Clean vertical boomerang aero breather strake behind front wheel
        add_rounded_box_bm(
            bm_aero,
            center=(sx * 0.916, 0.85, 0.51),
            size=(0.016, 0.055, 0.175),
            bevel=0.005,
            rot_deg=(-14.0, 0.0, sx * 3.0),
        )
        # Smooth continuous raked coupe quarter-window divider trim bar (zero stair-stepping!)
        add_tube_along_curve_bm(
            bm_aero,
            [(sx * 0.782, -0.60, 0.865), (sx * 0.668, -0.68, 1.025), (sx * 0.550, -0.76, 1.175)],
            radius=0.014,
            sides=8,
        )

    # Curved carbon Gurney lip along integrated ducktail trailing edge
    duck_curve = [
        (x, gt_rear_y(abs(x), -2.18), 0.968 - 0.014 * (x / 0.64) ** 2)
        for x in (-0.62, -0.32, 0.0, 0.32, 0.62)
    ]
    add_curved_ribbon_box_bm(bm_aero, duck_curve, half_height=0.013, depth_y=0.055)

    add_rounded_box_bm(
        bm_aero, (-0.18, 0.47, 0.888), (0.46, 0.020, 0.016), bevel=0.004, rot_deg=(0.0, 0.0, 8.0)
    )
    add_rounded_box_bm(
        bm_aero, (0.24, 0.46, 0.888), (0.42, 0.020, 0.016), bevel=0.004, rot_deg=(0.0, 0.0, 6.0)
    )
    add_rounded_box_bm(
        bm_aero, (0.0, -2.248, 0.50), (0.55, 0.034, 0.158), bevel=0.010, rot_deg=(-4.0, 0.0, 0.0)
    )

    # Curved rear lower carbon valence & 5-fin sculpted aero diffuser tunnels
    gt_diff_curve = [
        (x, gt_rear_y(abs(x), -2.15), 0.235)
        for x in (-0.75, -0.50, -0.25, 0.0, 0.25, 0.50, 0.75)
    ]
    add_curved_ribbon_box_bm(bm_aero, gt_diff_curve, half_height=0.072, depth_y=0.16)
    for fx in (-0.44, -0.22, 0.0, 0.22, 0.44):
        fy = gt_rear_y(abs(fx), -2.17)
        add_rounded_box_bm(
            bm_aero, (fx, fy - 0.03, 0.195), (0.018, 0.22, 0.148), bevel=0.005, rot_deg=(-7.0, 0.0, 0.0)
        )
    new_mesh_object("carbon_trim", bm_aero, mats["carbon_trim"], parent=root, auto_smooth_deg=42.0)

    # --- Surface-Conformal Dark Grilles & Quad Cylindrical Taillight Cavities (`grill_dark`) ---
    bm_grill = bmesh.new()
    shark_grill = [
        (x, gt_front_y(abs(x), 2.22), 0.305)
        for x in (-0.50, -0.25, 0.0, 0.25, 0.50)
    ]
    add_curved_ribbon_box_bm(bm_grill, shark_grill, half_height=0.082, depth_y=0.055)

    for sx in (-1.0, 1.0):
        # Corner front brake-duct intakes
        add_rounded_box_bm(
            bm_grill,
            (sx * 0.64, gt_front_y(0.64, 2.18), 0.285),
            (0.22, 0.065, 0.115),
            bevel=0.014,
            rot_deg=(0.0, 0.0, sx * -20.0),
        )
        # Twin hood heat-extractor vents
        add_rounded_box_bm(
            bm_grill,
            (sx * 0.25, 1.44, 0.858),
            (0.15, 0.30, 0.018),
            bevel=0.006,
            rot_deg=(-4.0, sx * 4.0, sx * -5.0),
        )
        # Swept GT Front Headlight Cavity (proud & expressive on the front fender slope!)
        gt_hl_curve = [
            (sx * x, gt_front_y(x, 2.165) - (x - 0.44) * 0.54, 0.528 + (x - 0.44) * 0.34)
            for x in (0.43, 0.55, 0.67, 0.77)
        ]
        add_curved_ribbon_box_bm(bm_grill, gt_hl_curve, half_height=0.054, depth_y=0.085)

        # Hollow dark inner bore inside all 4 quad exhaust tips
        for ex_off in (0.55, 0.67):
            ey = gt_rear_y(ex_off, -2.18)
            add_cylinder_bm(
                bm_grill, (sx * ex_off, ey, 0.248), 0.035, 0.035, 0.13, 20, rot_deg=(90.0, 0.0, 0.0)
            )

    # Curved dark Kammback rear fascia panel + 4 deep cylindrical taillight buckets (`灯腔`)
    kamm_curve = [
        (x, gt_rear_y(abs(x), -2.182), 0.695)
        for x in (-0.78, -0.52, -0.26, 0.0, 0.26, 0.52, 0.78)
    ]
    add_curved_ribbon_box_bm(bm_grill, kamm_curve, half_height=0.088, depth_y=0.045)

    for sx in (-1.0, 1.0):
        for cx_off, r_cav in ((0.52, 0.080), (0.70, 0.072)):
            cy_cav = gt_rear_y(cx_off, -2.192)
            add_cylinder_bm(
                bm_grill,
                (sx * cx_off, cy_cav, 0.695),
                r_cav,
                r_cav * 0.80,
                0.052,
                28,
                rot_deg=(90.0, 0.0, sx * 8.0),
            )
    new_mesh_object("grills", bm_grill, mats["grill_dark"], parent=root, auto_smooth_deg=42.0)

    # --- Quad Polished Exhausts, Shark Grille Bar & Taillight Bezels (`chrome_exhaust`) ---
    bm_exh = bmesh.new()
    shark_bar = [(x, gt_front_y(abs(x), 2.248), 0.308) for x in (-0.44, 0.0, 0.44)]
    add_tube_along_curve_bm(bm_exh, shark_bar, radius=0.008, sides=8)
    for sx in (-1.0, 1.0):
        for ex_off in (0.55, 0.67):
            ey = gt_rear_y(ex_off, -2.19)
            add_cylinder_bm(
                bm_exh,
                (sx * ex_off, ey, 0.248),
                0.045,
                0.042,
                0.14,
                24,
                rot_deg=(90.0, 0.0, 0.0),
                cap_ends=False,
            )
        for cx_off, r_bez in ((0.52, 0.081), (0.70, 0.073)):
            cy_b = gt_rear_y(cx_off, -2.202)
            add_cylinder_bm(
                bm_exh,
                (sx * cx_off, cy_b, 0.695),
                r_bez,
                r_bez * 0.95,
                0.016,
                28,
                rot_deg=(90.0, 0.0, sx * 8.0),
                cap_ends=False,
            )
    new_mesh_object(
        "chrome_exhaust", bm_exh, mats["chrome_exhaust"], parent=root, auto_smooth_deg=45.0
    )

    # --- Signature Quad-Ring Taillights: Halo Rings + Unlit/Brake Cores + Crystal Lens Covers! ---
    bm_tail_run = bmesh.new()
    bm_tail_brk = bmesh.new()
    bm_lens = bmesh.new()

    for sx in (-1.0, 1.0):
        for cx_off, r_ring in ((0.52, 0.066), (0.70, 0.059)):
            cy_ring = gt_rear_y(cx_off, -2.208)
            yaw_rad = math.radians(sx * 8.0)
            ring_pts = [
                (
                    sx * cx_off + math.cos((k / 28) * math.tau) * r_ring * math.cos(yaw_rad),
                    cy_ring - math.cos((k / 28) * math.tau) * r_ring * math.sin(yaw_rad),
                    0.695 + math.sin((k / 28) * math.tau) * r_ring,
                )
                for k in range(28)
            ]
            add_tube_along_curve_bm(bm_tail_run, ring_pts, radius=0.0115, sides=10, closed=True)

            # Inner recessed jewel brake projector core (`taillight_brake`)
            add_cylinder_bm(
                bm_tail_brk,
                (sx * cx_off, cy_ring + 0.006, 0.695),
                r_ring * 0.48,
                r_ring * 0.36,
                0.024,
                22,
                rot_deg=(90.0, 0.0, sx * 8.0),
            )

            # Sculpted annular smoked-ruby outer lens ring (`cap_ends=False` bevel dome + thin inner crystal lens)
            add_cylinder_bm(
                bm_lens,
                (sx * cx_off, cy_ring - 0.008, 0.695),
                r_ring * 1.16,
                r_ring * 0.88,
                0.018,
                28,
                rot_deg=(90.0, 0.0, sx * 8.0),
                cap_ends=False,
            )

        # Front headlight flush clear outer glass cover
        gt_hl_lens = [
            (sx * x, gt_front_y(x, 2.202) - (x - 0.44) * 0.54, 0.530 + (x - 0.44) * 0.34)
            for x in (0.435, 0.55, 0.67, 0.765)
        ]
        add_curved_ribbon_box_bm(bm_lens, gt_hl_lens, half_height=0.050, depth_y=0.014)

    # Slim high-mount 3rd brake light tucked under ducktail lip (`taillight_brake`)
    add_rounded_box_bm(bm_tail_brk, (0.0, -2.238, 0.858), (0.42, 0.022, 0.018), bevel=0.004)

    new_mesh_object(
        "lights_red", bm_tail_run, mats["taillight_glass"], parent=root, auto_smooth_deg=46.0
    )
    new_mesh_object(
        "lights_brake", bm_tail_brk, mats["taillight_brake"], parent=root, auto_smooth_deg=44.0
    )
    new_mesh_object(
        "lamp_lenses", bm_lens, mats["taillight_lens"], parent=root, auto_smooth_deg=48.0
    )

    # --- Swept GT Bi-LED Projector Headlights (`lights`) & Razor L-Blade DRLs (`leds`) ---
    bm_hl = bmesh.new()
    bm_drl = bmesh.new()
    for sx in (-1.0, 1.0):
        for x_p in (0.51, 0.64):
            py_p = gt_front_y(x_p, 2.192) - (x_p - 0.44) * 0.54
            pz_p = 0.532 + (x_p - 0.44) * 0.34
            add_cylinder_bm(
                bm_hl,
                (sx * x_p, py_p, pz_p),
                0.029,
                0.024,
                0.042,
                22,
                rot_deg=(84.0, 0.0, sx * -24.0),
            )
        drl_pts = [
            (sx * 0.44, gt_front_y(0.44, 2.200), 0.498),
            (sx * 0.66, gt_front_y(0.66, 2.200) - 0.22 * 0.54, 0.498 + 0.22 * 0.34),
            (sx * 0.76, gt_front_y(0.76, 2.198) - 0.32 * 0.54, 0.562 + 0.32 * 0.34),
        ]
        add_tube_along_curve_bm(bm_drl, drl_pts, radius=0.0095, sides=10)
    new_mesh_object("lights", bm_hl, mats["headlight_lens"], parent=root, auto_smooth_deg=44.0)
    new_mesh_object("leds", bm_drl, mats["drl_led"], parent=root, auto_smooth_deg=44.0)

    # --- Enclosed GT Cabin Tub + Bolstered Sport Bucket Seats + Animated Steering Wheel ---
    build_cabin_interior_and_steering(
        root=root,
        mats=mats,
        tub_y_range=(-1.78, 0.46),
        tub_width=1.44,
        floor_z=0.19,
        belt_z=0.84,
        roof_z=1.19,
        seat_y=-0.50,
        seat_z=0.33,
        dash_y=0.22,
        dash_z=0.67,
        steer_pos=(-0.35, 0.02, 0.71),
        include_rollcage=False,
    )

    # --- 4 Independent Forged 10-Spoke Split-Y Wheels (exact Z = 0.000 ground contact!) ---
    build_wheel_assembly(
        "wheel_fl", (-0.835, 1.37, 0.355), False, 0.355, 0.250, 0.256, 5, "split_y", mats, root
    )
    build_wheel_assembly(
        "wheel_fr", (0.835, 1.37, 0.355), True, 0.355, 0.250, 0.256, 5, "split_y", mats, root
    )
    build_wheel_assembly(
        "wheel_rl", (-0.855, -1.33, 0.355), False, 0.355, 0.290, 0.262, 5, "split_y", mats, root
    )
    build_wheel_assembly(
        "wheel_rr", (0.855, -1.33, 0.355), True, 0.355, 0.290, 0.262, 5, "split_y", mats, root
    )

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = str(OUT_DIR / "cape_gt.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
    )
    print(f"Exported Cape GT -> {out_path}")


if __name__ == "__main__":
    build_gravel_rs()
    build_cape_gt()
