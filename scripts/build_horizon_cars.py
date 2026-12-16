#!/usr/bin/env python3
"""
Reproducible Blender 4.x Procedural 3D Vehicle Generator for Web-Cenj Horizon
=============================================================================
Generates two original, license-clean (CC0-1.0 / MIT) playable 3D vehicles:
  1. public/horizon/cape_gt.glb   — 「岬湾 GT」(Front-mid-engine RWD grand tourer coupe)
     Long sculpted hood, set-back teardrop cabin, muscular widened rear haunches,
     integrated ducktail spoiler, dual-ring quad circular taillights, 5-fin aero
     diffuser & quad exhausts, visible bucket-seat cockpit & animated steering wheel,
     10-spoke split-Y forged rims with ventilated brake discs & calipers.
  2. public/horizon/gravel_rs.glb — 「砾石 RS」(Short-wheelbase widebody rally hatch)
     Vented rally hood + quad fog-pod nose + skid plate, box-flared widebody arches,
     upright rear hatch window, high-mount twin-deck WRC roof wing with endplates,
     4-corner rally mudflaps, roll-cage interior, chunky thick-sidewall gravel tires,
     12-spoke rally gravel rims & brake discs.

Coordinate convention (Blender Z-up -> glTF 2.0 Y-up via export_yup=True):
  - Blender +X (Right)   -> glTF +X (Right)
  - Blender +Y (Forward) -> glTF -Z (Forward in HorizonScene)
  - Blender +Z (Up)      -> glTF +Y (Up, tire contact patch at Z = 0.0)
  - Independent wheel roots: wheel_fl, wheel_fr, wheel_rl, wheel_rr (origin at axle center)
  - Independent steering wheel root: steering_wheel (origin at column pivot)

Usage:
  blender -b -P scripts/build_horizon_cars.py
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Iterable

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "public" / "horizon"


# ---------------------------------------------------------------------------
# Scene & Material Helpers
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
        "body_color": make_pbr_material("body_color", (0.78, 0.10, 0.18, 1.0), metallic=0.55, roughness=0.16),
        "glass_tinted": make_pbr_material("glass_tinted", (0.05, 0.08, 0.13, 1.0), metallic=0.10, roughness=0.06, alpha=0.80),
        "rim_alloy": make_pbr_material("rim_alloy", (0.20, 0.23, 0.28, 1.0), metallic=0.88, roughness=0.24),
        "tire_rubber": make_pbr_material("tire_rubber", (0.045, 0.048, 0.055, 1.0), metallic=0.02, roughness=0.88),
        "brake_disc": make_pbr_material("brake_disc", (0.52, 0.55, 0.60, 1.0), metallic=0.78, roughness=0.38),
        "brake_caliper": make_pbr_material("brake_caliper", (0.85, 0.58, 0.08, 1.0), metallic=0.45, roughness=0.32),
        "headlight_lens": make_pbr_material(
            "headlight_lens",
            (1.0, 0.97, 0.90, 1.0),
            metallic=0.05,
            roughness=0.10,
            emission=(1.0, 0.92, 0.76),
            emission_strength=3.2,
        ),
        "drl_led": make_pbr_material(
            "drl_led",
            (0.95, 0.99, 1.0, 1.0),
            metallic=0.0,
            roughness=0.12,
            emission=(0.88, 0.96, 1.0),
            emission_strength=3.6,
        ),
        "taillight_glass": make_pbr_material(
            "taillight_glass",
            (1.0, 0.10, 0.20, 1.0),
            metallic=0.15,
            roughness=0.14,
            emission=(1.0, 0.08, 0.18),
            emission_strength=3.2,
        ),
        "carbon_trim": make_pbr_material("carbon_trim", (0.07, 0.08, 0.10, 1.0), metallic=0.22, roughness=0.46),
        "grill_dark": make_pbr_material("grill_dark", (0.03, 0.035, 0.045, 1.0), metallic=0.30, roughness=0.65),
        "chrome_exhaust": make_pbr_material("chrome_exhaust", (0.82, 0.85, 0.90, 1.0), metallic=0.94, roughness=0.16),
        "interior_dark": make_pbr_material("interior_dark", (0.06, 0.065, 0.08, 1.0), metallic=0.05, roughness=0.78),
        "rally_accent": make_pbr_material("rally_accent", (0.76, 0.98, 0.20, 1.0), metallic=0.25, roughness=0.35),
    }


def new_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    material: bpy.types.Material,
    parent: bpy.types.Object | None = None,
    smooth: bool = True,
    auto_smooth_deg: float | None = 42.0,
) -> bpy.types.Object:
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
        # Split sharp edges above threshold so hard creases stay crisp while panels stay glossy
        mod = obj.modifiers.new(name="EdgeSplit", type="EDGE_SPLIT")
        mod.split_angle = math.radians(auto_smooth_deg)
        mod.use_edge_angle = True
    return obj


def add_box_bm(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    rot_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> None:
    mat = (
        Matrix.Translation(Vector(center))
        @ Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal(Vector((size[0], size[1], size[2], 1.0)))
    )
    bmesh.ops.create_cube(bm, size=1.0, matrix=mat)


def add_cylinder_bm(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    radius_a: float,
    radius_b: float,
    depth: float,
    segments: int = 24,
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


# ---------------------------------------------------------------------------
# Lofted Automotive Body Shell Builder (Symmetric cross-section lofting)
# ---------------------------------------------------------------------------


def build_lofted_shell(
    stations: list[dict[str, float]],
    wheel_arches: list[tuple[float, float, float, float]],
    subdiv_levels: int = 1,
) -> bmesh.types.BMesh:
    """
    Lofts a smooth symmetric automotive body from longitudinal Y stations.
    Each station defines half-widths and Z heights across a 14-point perimeter loop:
      bottom_center -> underbody_out -> sill -> lower_flank -> fender_crest ->
      shoulder -> beltline -> greenhouse_rail -> roof_crown (mirrored across X=0).
    wheel_arches: list of (axle_y, axle_z, arch_radius, arch_flare) to carve & flare wheel wells!
    """
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []

    for st in stations:
        y = st["y"]
        z_floor = st["z_floor"]
        w_floor = st["w_floor"]
        w_sill = st["w_sill"]
        z_sill = st["z_sill"]
        w_flank = st["w_flank"]
        z_flank = st["z_flank"]
        w_shoulder = st["w_shoulder"]
        z_shoulder = st["z_shoulder"]
        w_cabin = st["w_cabin"]
        z_cabin = st["z_cabin"]
        z_roof = st["z_roof"]
        hood_dome = st.get("dome", 0.0)

        # Arch cutout & muscular fender flare around front and rear axles
        arch_lift = 0.0
        arch_flare = 0.0
        for ay, az, ar, af in wheel_arches:
            dy = abs(y - ay)
            if dy < ar * 1.18:
                u = max(0.0, 1.0 - (dy / (ar * 1.04)) ** 2)
                arch_lift = max(arch_lift, az + math.sqrt(u) * ar - z_floor)
                flare_bell = math.cos(min(1.0, dy / (ar * 1.18)) * math.pi * 0.5) ** 1.4
                arch_flare = max(arch_flare, af * flare_bell)

        eff_z_sill = max(z_sill, z_floor + arch_lift * 0.92)
        eff_z_flank = max(z_flank, z_floor + arch_lift * 1.04 + 0.03)
        eff_w_sill = w_sill + arch_flare * 0.72
        eff_w_flank = w_flank + arch_flare * 1.0
        eff_w_shoulder = w_shoulder + arch_flare * 0.82

        # Right side profile from bottom centerline (X=0) up to roof centerline (X=0)
        right_pts = [
            (0.0, y, z_floor + 0.02),
            (w_floor * 0.68, y, z_floor),
            (eff_w_sill, y, eff_z_sill),
            (eff_w_flank, y, eff_z_flank),
            (eff_w_shoulder, y, z_shoulder),
            (w_cabin, y, z_cabin),
            (w_cabin * 0.48, y, z_roof - 0.012 + hood_dome * 0.6),
            (0.0, y, z_roof + hood_dome),
        ]
        # Mirror left side (skipping duplicate centerline vertices at index 0 and -1)
        left_pts = [(-px, py, pz) for (px, py, pz) in reversed(right_pts[1:-1])]
        loop_coords = right_pts + left_pts
        ring = [bm.verts.new(co) for co in loop_coords]
        rings.append(ring)

    bm.verts.ensure_lookup_table()
    ring_len = len(rings[0])

    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(ring_len):
            jn = (j + 1) % ring_len
            v00, v01 = r0[j], r0[jn]
            v11, v10 = r1[jn], r1[j]
            try:
                bm.faces.new((v00, v01, v11, v10))
            except ValueError:
                pass

    # Cap rear (rings[0]) and front nose (rings[-1]) symmetrically
    def cap_ring(ring: list[bmesh.types.BMVert], reverse: bool) -> None:
        # Pair right (1..6) with mirrored left (13..8)
        n_half = ring_len // 2  # 7
        for k in range(n_half):
            a0 = ring[k]
            a1 = ring[k + 1]
            b0 = ring[(ring_len - k) % ring_len]
            b1 = ring[ring_len - (k + 1)]
            verts = [a0, a1, b1, b0]
            unique: list[bmesh.types.BMVert] = []
            for v in verts:
                if v not in unique:
                    unique.append(v)
            if len(unique) >= 3:
                if reverse:
                    unique.reverse()
                try:
                    bm.faces.new(unique)
                except ValueError:
                    pass

    cap_ring(rings[0], reverse=True)
    cap_ring(rings[-1], reverse=False)

    if subdiv_levels > 0:
        bmesh.ops.subdivide_edges(
            bm,
            edges=bm.edges[:],
            cuts=subdiv_levels,
            use_grid_fill=True,
            smooth=0.45,
        )

    return bm


def extract_greenhouse_glass(
    stations: list[dict[str, float]],
    y_min: float,
    y_max: float,
    inset: float = 0.014,
) -> bmesh.types.BMesh:
    """Builds a slightly raised/flush tinted glass canopy shell over the cabin stations."""
    bm = bmesh.new()
    cab_stations = [s for s in stations if y_min <= s["y"] <= y_max]
    rings: list[list[bmesh.types.BMVert]] = []
    for st in cab_stations:
        y = st["y"]
        w_sh = max(0.12, st["w_shoulder"] - inset * 0.6)
        z_sh = st["z_shoulder"] + 0.008
        w_cb = max(0.10, st["w_cabin"] + 0.006)
        z_cb = st["z_cabin"] + 0.007
        z_rf = st["z_roof"] + 0.006
        pts = [
            (-w_sh * 0.94, y, z_sh),
            (-w_cb, y, z_cb),
            (-w_cb * 0.46, y, z_rf - 0.01),
            (0.0, y, z_rf),
            (w_cb * 0.46, y, z_rf - 0.01),
            (w_cb, y, z_cb),
            (w_sh * 0.94, y, z_sh),
        ]
        rings.append([bm.verts.new(p) for p in pts])

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(len(r0) - 1):
            bm.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))
    return bm


# ---------------------------------------------------------------------------
# Detailed Wheel, Tire, Rim, Ventilated Rotor & Caliper Builder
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
    """
    Creates an independent wheel root Empty (`wheel_fl` / `wheel_fr` / `wheel_rl` / `wheel_rr`)
    at axle center `pos`, containing separated child meshes:
      - tire_<suffix>   (tire_rubber)
      - rim_<suffix>    (rim_alloy -> player customizable rim color!)
      - brake_<suffix>  (brake_disc)
      - caliper_<suffix>(brake_caliper)
    """
    suffix = wheel_name.split("_")[-1]
    wheel_root = bpy.data.objects.new(wheel_name, None)
    wheel_root.empty_display_size = 0.2
    wheel_root.location = Vector(pos)
    bpy.context.collection.objects.link(wheel_root)
    wheel_root.parent = root_parent

    out_sign = 1.0 if is_right else -1.0
    hw = tire_width * 0.5

    # 1. Sculpted rounded-shoulder Tire (lathed torus profile around X axis)
    bm_tire = bmesh.new()
    # Cross-section in (x, r) revolved around X axis
    prof = [
        (-hw * 0.78, rim_radius - 0.005),
        (-hw * 0.96, rim_radius + (tire_radius - rim_radius) * 0.36),
        (-hw * 1.00, rim_radius + (tire_radius - rim_radius) * 0.74),
        (-hw * 0.86, tire_radius - 0.008),
        (-hw * 0.45, tire_radius),
        (hw * 0.45, tire_radius),
        (hw * 0.86, tire_radius - 0.008),
        (hw * 1.00, rim_radius + (tire_radius - rim_radius) * 0.74),
        (hw * 0.96, rim_radius + (tire_radius - rim_radius) * 0.36),
        (hw * 0.78, rim_radius - 0.005),
    ]
    radial_segs = 36
    loops: list[list[bmesh.types.BMVert]] = []
    for seg in range(radial_segs):
        ang = (seg / radial_segs) * math.tau
        # Subtle tread shoulder relief for Gravel RS chunky rally tire
        lug = (
            0.006 * (1.0 if seg % 2 == 0 else -0.4)
            if spoke_style == "rally"
            else 0.0
        )
        cs, sn = math.cos(ang), math.sin(ang)
        ring = []
        for idx_p, (px, pr) in enumerate(prof):
            rr = pr + (lug if 3 <= idx_p <= 6 else 0.0)
            ring.append(bm_tire.verts.new((px, rr * cs, rr * sn)))
        loops.append(ring)

    for seg in range(radial_segs):
        r0 = loops[seg]
        r1 = loops[(seg + 1) % radial_segs]
        for j in range(len(prof) - 1):
            bm_tire.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))

    new_mesh_object(f"tire_{suffix}", bm_tire, mats["tire_rubber"], parent=wheel_root, auto_smooth_deg=52.0)

    # 2. Forged Alloy Rim (outer lip + inner barrel + concave center hub + sculpted spokes)
    bm_rim = bmesh.new()
    # Inner barrel sleeve
    add_cylinder_bm(
        bm_rim,
        center=(0.0, 0.0, 0.0),
        radius_a=rim_radius * 0.97,
        radius_b=rim_radius * 0.97,
        depth=tire_width * 1.50 * 0.5,
        segments=32,
        rot_deg=(0.0, 90.0, 0.0),
        cap_ends=False,
    )
    # Outer lip flange ring
    lip_prof = [
        (out_sign * hw * 0.68, rim_radius * 0.90),
        (out_sign * hw * 0.84, rim_radius * 0.96),
        (out_sign * hw * 0.84, rim_radius * 1.01),
        (out_sign * hw * 0.64, rim_radius * 1.01),
    ]
    lip_loops: list[list[bmesh.types.BMVert]] = []
    for seg in range(32):
        ang = (seg / 32) * math.tau
        cs, sn = math.cos(ang), math.sin(ang)
        lip_loops.append([bm_rim.verts.new((lx, lr * cs, lr * sn)) for lx, lr in lip_prof])
    for seg in range(32):
        r0, r1 = lip_loops[seg], lip_loops[(seg + 1) % 32]
        for j in range(len(lip_prof) - 1):
            if is_right:
                bm_rim.faces.new((r0[j], r0[j + 1], r1[j + 1], r1[j]))
            else:
                bm_rim.faces.new((r0[j + 1], r0[j], r1[j], r1[j + 1]))

    # Center concave hub + 5 lug bolts
    hub_x = out_sign * hw * 0.44
    add_cylinder_bm(
        bm_rim,
        center=(hub_x, 0.0, 0.0),
        radius_a=rim_radius * 0.27,
        radius_b=rim_radius * 0.23,
        depth=0.055,
        segments=20,
        rot_deg=(0.0, 90.0 * out_sign, 0.0),
    )

    # Spokes from concave hub out to outer lip (gives rich depth in low-angle garage cam!)
    spoke_len = rim_radius * 0.76
    for s_idx in range(spoke_count):
        base_ang = (s_idx / spoke_count) * math.tau
        offsets = [-0.09, 0.09] if spoke_style == "split_y" else [0.0]
        for s_off in offsets:
            ang = base_ang + s_off
            mid_r = rim_radius * 0.56
            cy = math.cos(ang) * mid_r
            cz = math.sin(ang) * mid_r
            cx = out_sign * hw * 0.61
            spoke_thick = 0.022 if spoke_style == "split_y" else 0.030
            # Build oriented spoke bar along radial vector with concave dish angle
            rad_dir = Vector((out_sign * 0.22, math.cos(ang), math.sin(ang))).normalized()
            tan_dir = Vector((0.0, -math.sin(ang), math.cos(ang))).normalized()
            ax_dir = rad_dir.cross(tan_dir).normalized()
            rot_m = Matrix((ax_dir, tan_dir, rad_dir)).transposed().to_4x4()
            mat = (
                Matrix.Translation(Vector((cx, cy, cz)))
                @ rot_m
                @ Matrix.Diagonal(Vector((0.024, spoke_thick, spoke_len, 1.0)))
            )
            bmesh.ops.create_cube(bm_rim, size=1.0, matrix=mat)

    new_mesh_object(f"rim_{suffix}", bm_rim, mats["rim_alloy"], parent=wheel_root, auto_smooth_deg=45.0)

    # 3. Ventilated Metallic Brake Rotor Disc (visible behind spokes!)
    bm_disc = bmesh.new()
    disc_x = out_sign * hw * 0.22
    add_cylinder_bm(
        bm_disc,
        center=(disc_x, 0.0, 0.0),
        radius_a=rim_radius * 0.76,
        radius_b=rim_radius * 0.76,
        depth=0.026,
        segments=28,
        rot_deg=(0.0, 90.0, 0.0),
    )
    new_mesh_object(f"brake_{suffix}", bm_disc, mats["brake_disc"], parent=wheel_root, auto_smooth_deg=40.0)

    # 4. Brake Caliper
    bm_cal = bmesh.new()
    cal_ang = math.radians(25.0 if pos[1] > 0 else -155.0)
    add_box_bm(
        bm_cal,
        center=(
            disc_x + out_sign * 0.016,
            math.cos(cal_ang) * rim_radius * 0.62,
            math.sin(cal_ang) * rim_radius * 0.62,
        ),
        size=(0.065, 0.095, 0.165),
        rot_deg=(-math.degrees(cal_ang), 0.0, 0.0),
    )
    new_mesh_object(f"caliper_{suffix}", bm_cal, mats["brake_caliper"], parent=wheel_root, auto_smooth_deg=38.0)

    return wheel_root


# ---------------------------------------------------------------------------
# Detailed Cockpit Interior & Animated Steering Wheel Builder
# ---------------------------------------------------------------------------


def build_interior_and_steering(
    root: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    seat_y: float,
    seat_z: float,
    dash_y: float,
    dash_z: float,
    steer_pos: tuple[float, float, float],
    include_rollcage: bool = False,
) -> None:
    bm_int = bmesh.new()
    # Dashboard cowling + instrument binnacle + center console tunnel
    add_box_bm(bm_int, center=(0.0, dash_y, dash_z), size=(1.32, 0.44, 0.24), rot_deg=(-12.0, 0.0, 0.0))
    add_box_bm(bm_int, center=(-0.36, dash_y - 0.05, dash_z + 0.13), size=(0.34, 0.24, 0.12))
    add_box_bm(bm_int, center=(0.0, seat_y + 0.22, seat_z - 0.06), size=(0.24, 1.15, 0.20))

    # Twin bolstered sport bucket seats (left & right)
    for sx in (-0.36, 0.36):
        # Cushion
        add_box_bm(bm_int, center=(sx, seat_y + 0.06, seat_z), size=(0.44, 0.48, 0.11), rot_deg=(6.0, 0.0, 0.0))
        # Side thigh bolsters
        for bx in (-0.20, 0.20):
            add_box_bm(bm_int, center=(sx + bx, seat_y + 0.08, seat_z + 0.06), size=(0.07, 0.44, 0.12), rot_deg=(6.0, 0.0, 0.0))
        # Reclined backrest + integrated headrest
        add_box_bm(bm_int, center=(sx, seat_y - 0.19, seat_z + 0.34), size=(0.42, 0.11, 0.56), rot_deg=(-18.0, 0.0, 0.0))
        add_box_bm(bm_int, center=(sx, seat_y - 0.29, seat_z + 0.68), size=(0.25, 0.10, 0.22), rot_deg=(-12.0, 0.0, 0.0))

    new_mesh_object("interior_cabin", bm_int, mats["interior_dark"], parent=root, auto_smooth_deg=45.0)

    if include_rollcage:
        bm_cage = bmesh.new()
        for sx in (-0.54, 0.54):
            add_cylinder_bm(bm_cage, (sx, seat_y - 0.36, seat_z + 0.46), 0.024, 0.024, 0.76, 12)
            add_cylinder_bm(bm_cage, (sx, seat_y + 0.12, seat_z + 0.78), 0.022, 0.022, 0.92, 12, rot_deg=(82.0, 0.0, 0.0))
        # Cross brace visible through upright rear window!
        add_cylinder_bm(bm_cage, (0.0, seat_y - 0.38, seat_z + 0.80), 0.024, 0.024, 1.08, 12, rot_deg=(0.0, 90.0, 0.0))
        add_cylinder_bm(bm_cage, (0.0, seat_y - 0.38, seat_z + 0.46), 0.020, 0.020, 1.18, 12, rot_deg=(0.0, 58.0, 0.0))
        add_cylinder_bm(bm_cage, (0.0, seat_y - 0.38, seat_z + 0.46), 0.020, 0.020, 1.18, 12, rot_deg=(0.0, -58.0, 0.0))
        new_mesh_object("rally_rollcage", bm_cage, mats["chrome_exhaust"], parent=root, auto_smooth_deg=45.0)

    # Independent Steering Wheel Pivot (`steering_wheel`)
    sw_root = bpy.data.objects.new("steering_wheel", None)
    sw_root.location = Vector(steer_pos)
    # Tilted ~22 deg upward toward driver; local Y/Z spin matches driver steering
    sw_root.rotation_euler = Euler((math.radians(68.0), 0.0, 0.0), "XYZ")
    bpy.context.collection.objects.link(sw_root)
    sw_root.parent = root

    bm_sw = bmesh.new()
    # Steering rim torus in local XY plane (so rotating around local Z spins the wheel cleanly!)
    sw_r = 0.175
    tube_r = 0.020
    segs_u, segs_v = 28, 10
    sw_rings = []
    for i in range(segs_u):
        a = (i / segs_u) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        # Flat-bottom D-shape sport steering wheel
        rad = sw_r * (0.86 if sa < -0.55 else 1.0)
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
    # 3 spokes + center hub + column
    add_cylinder_bm(bm_sw, (0.0, 0.0, 0.0), 0.052, 0.048, 0.036, 16)
    add_cylinder_bm(bm_sw, (0.0, 0.0, -0.10), 0.028, 0.032, 0.18, 12)
    add_box_bm(bm_sw, (-0.09, 0.01, 0.0), (0.14, 0.028, 0.018))
    add_box_bm(bm_sw, (0.09, 0.01, 0.0), (0.14, 0.028, 0.018))
    add_box_bm(bm_sw, (0.0, -0.08, 0.0), (0.030, 0.12, 0.018))
    new_mesh_object("steering_rim", bm_sw, mats["interior_dark"], parent=sw_root, auto_smooth_deg=45.0)


# ---------------------------------------------------------------------------
# Vehicle 01: 「岬湾 GT」(public/horizon/cape_gt.glb)
# ---------------------------------------------------------------------------


def build_cape_gt() -> None:
    reset_scene()
    mats = create_material_palette()

    root = bpy.data.objects.new("cape_gt_root", None)
    bpy.context.collection.objects.link(root)

    # Front-mid RWD Grand Tourer proportions:
    # Long sculpted hood (+0.32..+2.36), compact fastback cabin (-1.35..+0.35),
    # Muscular widened rear haunches (±1.01m at rear axle Y=-1.32) + integrated ducktail (-2.22)!
    stations = [
        # Rear valence & ducktail trailing edge
        {"y": -2.26, "z_floor": 0.25, "w_floor": 0.72, "w_sill": 0.84, "z_sill": 0.34, "w_flank": 0.89, "z_flank": 0.56, "w_shoulder": 0.84, "z_shoulder": 0.84, "w_cabin": 0.66, "z_cabin": 0.94, "z_roof": 0.97},
        # Integrated upswept ducktail lip!
        {"y": -2.14, "z_floor": 0.21, "w_floor": 0.78, "w_sill": 0.90, "z_sill": 0.30, "w_flank": 0.95, "z_flank": 0.55, "w_shoulder": 0.90, "z_shoulder": 0.86, "w_cabin": 0.68, "z_cabin": 0.96, "z_roof": 0.99},
        # Short rear decklid & widened rear haunches over rear axle (Y = -1.32)
        {"y": -1.82, "z_floor": 0.17, "w_floor": 0.84, "w_sill": 0.94, "z_sill": 0.24, "w_flank": 0.98, "z_flank": 0.54, "w_shoulder": 0.93, "z_shoulder": 0.84, "w_cabin": 0.62, "z_cabin": 0.94, "z_roof": 0.96},
        {"y": -1.32, "z_floor": 0.15, "w_floor": 0.86, "w_sill": 0.95, "z_sill": 0.22, "w_flank": 1.00, "z_flank": 0.55, "w_shoulder": 0.95, "z_shoulder": 0.86, "w_cabin": 0.58, "z_cabin": 1.06, "z_roof": 1.11},
        # Fastback C-pillar & muscular Coke-bottle waist tuck
        {"y": -0.82, "z_floor": 0.14, "w_floor": 0.84, "w_sill": 0.91, "z_sill": 0.20, "w_flank": 0.94, "z_flank": 0.52, "w_shoulder": 0.89, "z_shoulder": 0.84, "w_cabin": 0.57, "z_cabin": 1.17, "z_roof": 1.23},
        # Peak cabin roof (set back toward rear axle for classic GT silhouette!)
        {"y": -0.28, "z_floor": 0.14, "w_floor": 0.83, "w_sill": 0.89, "z_sill": 0.20, "w_flank": 0.92, "z_flank": 0.50, "w_shoulder": 0.87, "z_shoulder": 0.83, "w_cabin": 0.59, "z_cabin": 1.19, "z_roof": 1.245},
        # Base of A-pillar / cowl
        {"y": 0.36, "z_floor": 0.14, "w_floor": 0.84, "w_sill": 0.91, "z_sill": 0.20, "w_flank": 0.94, "z_flank": 0.51, "w_shoulder": 0.88, "z_shoulder": 0.84, "w_cabin": 0.66, "z_cabin": 0.88, "z_roof": 0.89, "dome": 0.02},
        # Long sculpted hood mid-section with power dome
        {"y": 0.92, "z_floor": 0.14, "w_floor": 0.84, "w_sill": 0.92, "z_sill": 0.20, "w_flank": 0.95, "z_flank": 0.50, "w_shoulder": 0.88, "z_shoulder": 0.80, "w_cabin": 0.62, "z_cabin": 0.82, "z_roof": 0.83, "dome": 0.032},
        # Front axle arch (Y = +1.36)
        {"y": 1.36, "z_floor": 0.15, "w_floor": 0.84, "w_sill": 0.92, "z_sill": 0.21, "w_flank": 0.96, "z_flank": 0.49, "w_shoulder": 0.88, "z_shoulder": 0.75, "w_cabin": 0.58, "z_cabin": 0.77, "z_roof": 0.78, "dome": 0.022},
        # Sloping GT shark-nose
        {"y": 1.92, "z_floor": 0.15, "w_floor": 0.80, "w_sill": 0.88, "z_sill": 0.21, "w_flank": 0.91, "z_flank": 0.44, "w_shoulder": 0.82, "z_shoulder": 0.65, "w_cabin": 0.52, "z_cabin": 0.67, "z_roof": 0.68, "dome": 0.01},
        {"y": 2.28, "z_floor": 0.16, "w_floor": 0.72, "w_sill": 0.79, "z_sill": 0.22, "w_flank": 0.82, "z_flank": 0.38, "w_shoulder": 0.70, "z_shoulder": 0.53, "w_cabin": 0.42, "z_cabin": 0.55, "z_roof": 0.56},
        {"y": 2.38, "z_floor": 0.17, "w_floor": 0.60, "w_sill": 0.66, "z_sill": 0.23, "w_flank": 0.68, "z_flank": 0.34, "w_shoulder": 0.54, "z_shoulder": 0.45, "w_cabin": 0.30, "z_cabin": 0.47, "z_roof": 0.48},
    ]

    arches = [
        (-1.32, 0.355, 0.405, 0.055),  # Prominent widened rear wheel arch flare!
        (1.36, 0.355, 0.395, 0.032),   # Crisp front fender arch
    ]

    bm_body = build_lofted_shell(stations, arches, subdiv_levels=1)
    # Sculpted body-colored aerodynamic side mirror caps
    for sx in (-1.0, 1.0):
        add_box_bm(bm_body, (sx * 0.98, 0.26, 0.88), (0.16, 0.21, 0.09), rot_deg=(0.0, sx * -8.0, sx * -14.0))
    new_mesh_object("body", bm_body, mats["body_color"], parent=root, auto_smooth_deg=44.0)

    # Tinted cabin glass canopy (windshield + side windows + fastback rear glass)
    bm_glass = extract_greenhouse_glass(stations, y_min=-1.75, y_max=0.38)
    new_mesh_object("glass", bm_glass, mats["glass_tinted"], parent=root, auto_smooth_deg=48.0)

    # Satin Carbon Aero Package: front splitter, side skirts, 5-fin rear diffuser, ducktail gurney lip, mirror stalks
    bm_aero = bmesh.new()
    # Front carbon chin splitter + side canards
    add_box_bm(bm_aero, (0.0, 2.31, 0.145), (1.64, 0.26, 0.032))
    for sx in (-1.0, 1.0):
        add_box_bm(bm_aero, (sx * 0.83, 2.24, 0.21), (0.04, 0.22, 0.12), rot_deg=(0.0, sx * 12.0, sx * -15.0))
        # Sculpted side skirt blades
        add_box_bm(bm_aero, (sx * 0.93, 0.02, 0.135), (0.12, 1.84, 0.032))
        # Mirror stalks
        add_box_bm(bm_aero, (sx * 0.90, 0.28, 0.84), (0.10, 0.06, 0.05), rot_deg=(0.0, sx * 22.0, 0.0))
        # Front fender air breather vent behind front wheel
        add_box_bm(bm_aero, (sx * 0.955, 0.88, 0.46), (0.035, 0.24, 0.19), rot_deg=(12.0, 0.0, 0.0))

    # Carbon ducktail gurney flap accent along rear trailing lip
    add_box_bm(bm_aero, (0.0, -2.23, 0.975), (1.34, 0.085, 0.035), rot_deg=(18.0, 0.0, 0.0))

    # Rear carbon lower valence & 5-fin vertical diffuser tunnels!
    add_box_bm(bm_aero, (0.0, -2.20, 0.24), (1.58, 0.22, 0.15), rot_deg=(-10.0, 0.0, 0.0))
    for fx in (-0.48, -0.24, 0.0, 0.24, 0.48):
        add_box_bm(bm_aero, (fx, -2.23, 0.20), (0.022, 0.28, 0.16), rot_deg=(-8.0, 0.0, 0.0))

    new_mesh_object("carbon_trim", bm_aero, mats["carbon_trim"], parent=root, auto_smooth_deg=38.0)

    # Recessed Dark Grilles & Taillight Cavity Bezels (layered housing depth!)
    bm_grill = bmesh.new()
    # Shark-nose front intake grille + twin hood extractor vents
    add_box_bm(bm_grill, (0.0, 2.37, 0.31), (1.16, 0.06, 0.17), rot_deg=(8.0, 0.0, 0.0))
    for sx in (-1.0, 1.0):
        add_box_bm(bm_grill, (sx * 0.68, 2.29, 0.28), (0.28, 0.08, 0.13), rot_deg=(0.0, 0.0, sx * -16.0))
        add_box_bm(bm_grill, (sx * 0.26, 1.48, 0.78), (0.18, 0.34, 0.025), rot_deg=(-7.0, 0.0, sx * -6.0))
    # Recessed dark rear fascia panel housing the quad round taillights
    add_box_bm(bm_grill, (0.0, -2.255, 0.68), (1.66, 0.06, 0.21))
    # Dark inner cores inside the 4 circular taillight rings for multi-layer depth!
    for sx in (-1.0, 1.0):
        for cx_off, r_core in ((0.56, 0.056), (0.73, 0.050)):
            add_cylinder_bm(bm_grill, (sx * cx_off, -2.282, 0.68), r_core, r_core * 0.85, 0.04, 20, rot_deg=(90.0, 0.0, 0.0))
    new_mesh_object("grills", bm_grill, mats["grill_dark"], parent=root, auto_smooth_deg=40.0)

    # Signature Dual-Ring Quad Circular Taillights (`lights_red` / `taillight_glass`)
    bm_tail = bmesh.new()
    for sx in (-1.0, 1.0):
        for cx_off, r_outer in ((0.56, 0.086), (0.73, 0.078)):
            # Sculpted 3D torus ring for each circular lamp!
            segs_u, segs_v = 24, 8
            t_rings = []
            for iu in range(segs_u):
                au = (iu / segs_u) * math.tau
                cu, su = math.cos(au), math.sin(au)
                loop = []
                for iv in range(segs_v):
                    av = (iv / segs_v) * math.tau
                    rr = r_outer + math.cos(av) * 0.019
                    yy = -2.275 - math.sin(av) * 0.022
                    loop.append(bm_tail.verts.new((sx * cx_off + rr * cu, yy, 0.68 + rr * su)))
                t_rings.append(loop)
            for iu in range(segs_u):
                r0, r1 = t_rings[iu], t_rings[(iu + 1) % segs_u]
                for iv in range(segs_v):
                    ivn = (iv + 1) % segs_v
                    bm_tail.faces.new((r0[iv], r0[ivn], r1[ivn], r1[iv]))
    # Center third brake light strip under ducktail
    add_box_bm(bm_tail, (0.0, -2.26, 0.86), (0.42, 0.03, 0.022))
    new_mesh_object("lights_red", bm_tail, mats["taillight_glass"], parent=root, auto_smooth_deg=45.0)

    # Quad Polished Brushed-Chrome Exhaust Tips (flanking the 5-fin diffuser!)
    bm_exh = bmesh.new()
    for sx in (-1.0, 1.0):
        for ex_off in (0.58, 0.70):
            add_cylinder_bm(bm_exh, (sx * ex_off, -2.26, 0.255), 0.046, 0.042, 0.14, 20, rot_deg=(90.0, 0.0, 0.0), cap_ends=False)
    new_mesh_object("chrome_exhaust", bm_exh, mats["chrome_exhaust"], parent=root, auto_smooth_deg=45.0)

    # Swept GT Projector Headlights (`lights`) & Razor DRL Blades (`leds`)
    bm_hl = bmesh.new()
    bm_drl = bmesh.new()
    for sx in (-1.0, 1.0):
        add_box_bm(bm_hl, (sx * 0.67, 2.15, 0.53), (0.26, 0.28, 0.085), rot_deg=(-16.0, sx * 10.0, sx * -20.0))
        add_box_bm(bm_drl, (sx * 0.69, 2.20, 0.555), (0.30, 0.22, 0.024), rot_deg=(-16.0, sx * 12.0, sx * -22.0))
    new_mesh_object("lights", bm_hl, mats["headlight_lens"], parent=root, auto_smooth_deg=40.0)
    new_mesh_object("leds", bm_drl, mats["drl_led"], parent=root, auto_smooth_deg=40.0)

    # Visible Cockpit Interior + Animated Steering Wheel
    build_interior_and_steering(
        root=root,
        mats=mats,
        seat_y=-0.52,
        seat_z=0.34,
        dash_y=0.18,
        dash_z=0.68,
        steer_pos=(-0.36, -0.02, 0.72),
        include_rollcage=False,
    )

    # 4 Independent Forged Split-Y Wheels (exact ground contact Z = 0.0!)
    build_wheel_assembly("wheel_fl", (-0.84, 1.36, 0.355), False, 0.355, 0.255, 0.255, 5, "split_y", mats, root)
    build_wheel_assembly("wheel_fr", (0.84, 1.36, 0.355), True, 0.355, 0.255, 0.255, 5, "split_y", mats, root)
    build_wheel_assembly("wheel_rl", (-0.86, -1.32, 0.355), False, 0.355, 0.295, 0.260, 5, "split_y", mats, root)
    build_wheel_assembly("wheel_rr", (0.86, -1.32, 0.355), True, 0.355, 0.295, 0.260, 5, "split_y", mats, root)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = str(OUT_DIR / "cape_gt.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
    )
    print(f"Exported Cape GT -> {out_path}")


# ---------------------------------------------------------------------------
# Vehicle 02: 「砾石 RS」(public/horizon/gravel_rs.glb)
# ---------------------------------------------------------------------------


def build_gravel_rs() -> None:
    reset_scene()
    mats = create_material_palette()

    root = bpy.data.objects.new("gravel_rs_root", None)
    bpy.context.collection.objects.link(root)

    # Short-wheelbase WRC Widebody Hot-Hatch Rally Car proportions:
    # Compact overall length (~4.14m), tall upright greenhouse (Z=1.44m), steep upright rear hatch window,
    # Box-flared widebody blister arches, high-mount twin-deck roof wing, thick gravel tires & mudflaps!
    stations = [
        # Upright boxy rear bumper & lower hatch
        {"y": -2.02, "z_floor": 0.25, "w_floor": 0.78, "w_sill": 0.88, "z_sill": 0.34, "w_flank": 0.93, "z_flank": 0.62, "w_shoulder": 0.86, "z_shoulder": 0.94, "w_cabin": 0.72, "z_cabin": 0.98, "z_roof": 1.00},
        {"y": -1.94, "z_floor": 0.22, "w_floor": 0.84, "w_sill": 0.94, "z_sill": 0.31, "w_flank": 0.97, "z_flank": 0.64, "w_shoulder": 0.89, "z_shoulder": 0.97, "w_cabin": 0.72, "z_cabin": 1.06, "z_roof": 1.08},
        # Steep upright rear hatch window (~58 deg!) rising rapidly to roof spoiler edge (Y = -1.62, Z = 1.41)
        {"y": -1.62, "z_floor": 0.19, "w_floor": 0.86, "w_sill": 0.96, "z_sill": 0.26, "w_flank": 0.99, "z_flank": 0.64, "w_shoulder": 0.91, "z_shoulder": 0.98, "w_cabin": 0.68, "z_cabin": 1.36, "z_roof": 1.41},
        # Rear axle with aggressive box-flared rally arch (Y = -1.22)
        {"y": -1.22, "z_floor": 0.18, "w_floor": 0.88, "w_sill": 0.96, "z_sill": 0.24, "w_flank": 1.00, "z_flank": 0.64, "w_shoulder": 0.92, "z_shoulder": 0.99, "w_cabin": 0.69, "z_cabin": 1.39, "z_roof": 1.44},
        # Tall flat rally hatchback roof (B-pillar)
        {"y": -0.45, "z_floor": 0.18, "w_floor": 0.86, "w_sill": 0.91, "z_sill": 0.24, "w_flank": 0.94, "z_flank": 0.62, "w_shoulder": 0.88, "z_shoulder": 0.97, "w_cabin": 0.70, "z_cabin": 1.40, "z_roof": 1.445},
        {"y": 0.18, "z_floor": 0.18, "w_floor": 0.86, "w_sill": 0.91, "z_sill": 0.24, "w_flank": 0.94, "z_flank": 0.60, "w_shoulder": 0.88, "z_shoulder": 0.96, "w_cabin": 0.70, "z_cabin": 1.37, "z_roof": 1.42},
        # Base of upright rally windshield (Y = +0.68)
        {"y": 0.68, "z_floor": 0.18, "w_floor": 0.86, "w_sill": 0.93, "z_sill": 0.24, "w_flank": 0.96, "z_flank": 0.60, "w_shoulder": 0.89, "z_shoulder": 0.93, "w_cabin": 0.72, "z_cabin": 0.95, "z_roof": 0.96, "dome": 0.02},
        # Front axle with widebody box-flare (Y = +1.28)
        {"y": 1.28, "z_floor": 0.18, "w_floor": 0.86, "w_sill": 0.95, "z_sill": 0.25, "w_flank": 0.99, "z_flank": 0.59, "w_shoulder": 0.90, "z_shoulder": 0.88, "w_cabin": 0.66, "z_cabin": 0.90, "z_roof": 0.91, "dome": 0.03},
        # Short muscular rally hood & upright aggressive front bumper
        {"y": 1.84, "z_floor": 0.20, "w_floor": 0.82, "w_sill": 0.90, "z_sill": 0.27, "w_flank": 0.93, "z_flank": 0.54, "w_shoulder": 0.84, "z_shoulder": 0.79, "w_cabin": 0.58, "z_cabin": 0.81, "z_roof": 0.82, "dome": 0.015},
        {"y": 2.08, "z_floor": 0.22, "w_floor": 0.74, "w_sill": 0.82, "z_sill": 0.29, "w_flank": 0.84, "z_flank": 0.49, "w_shoulder": 0.74, "z_shoulder": 0.70, "w_cabin": 0.48, "z_cabin": 0.72, "z_roof": 0.73},
        {"y": 2.15, "z_floor": 0.24, "w_floor": 0.64, "w_sill": 0.70, "z_sill": 0.31, "w_flank": 0.72, "z_flank": 0.46, "w_shoulder": 0.62, "z_shoulder": 0.64, "w_cabin": 0.38, "z_cabin": 0.66, "z_roof": 0.67},
    ]

    arches = [
        (-1.22, 0.365, 0.425, 0.068),  # Widebody box-flare rear rally arch!
        (1.28, 0.365, 0.425, 0.064),   # Widebody box-flare front rally arch!
    ]

    bm_body = build_lofted_shell(stations, arches, subdiv_levels=1)
    # Roof snorkel air scoop + raised hood intercooler scoop (paintable body color!)
    add_box_bm(bm_body, (0.0, 0.05, 1.465), (0.30, 0.38, 0.07), rot_deg=(-4.0, 0.0, 0.0))
    add_box_bm(bm_body, (0.0, 1.32, 0.945), (0.56, 0.52, 0.075), rot_deg=(-6.0, 0.0, 0.0))
    # Upper painted deck of the high-mount WRC roof wing!
    add_box_bm(bm_body, (0.0, -1.78, 1.54), (1.42, 0.30, 0.036), rot_deg=(11.0, 0.0, 0.0))
    for sx in (-1.0, 1.0):
        add_box_bm(bm_body, (sx * 0.97, 0.52, 0.97), (0.15, 0.19, 0.10), rot_deg=(0.0, 0.0, sx * -10.0))
    new_mesh_object("body", bm_body, mats["body_color"], parent=root, auto_smooth_deg=42.0)

    # Tinted Hatch Greenhouse Glass (including steep upright rear window!)
    bm_glass = extract_greenhouse_glass(stations, y_min=-1.92, y_max=0.68)
    new_mesh_object("glass", bm_glass, mats["glass_tinted"], parent=root, auto_smooth_deg=46.0)

    # WRC Carbon / Rally Aero: Twin-deck roof wing lower blade + large vertical endplates + 4 Mudflaps!
    bm_aero = bmesh.new()
    # Lower roof wing element + 2 struts + 2 vertical endplates (unmistakable WRC silhouette!)
    add_box_bm(bm_aero, (0.0, -1.73, 1.44), (1.38, 0.24, 0.028), rot_deg=(6.0, 0.0, 0.0))
    for sx in (-1.0, 1.0):
        add_box_bm(bm_aero, (sx * 0.44, -1.68, 1.46), (0.035, 0.22, 0.15), rot_deg=(-12.0, 0.0, 0.0))
        add_box_bm(bm_aero, (sx * 0.72, -1.76, 1.49), (0.026, 0.38, 0.22), rot_deg=(6.0, 0.0, 0.0))

    # 4-Corner Rally Mudflaps (`挡泥板`) right behind front & rear tires!
    for sx in (-1.0, 1.0):
        # Rear mudflaps (visible directly in chase camera!)
        add_box_bm(bm_aero, (sx * 0.88, -1.66, 0.21), (0.29, 0.024, 0.27), rot_deg=(4.0, 0.0, 0.0))
        # Front mudflaps
        add_box_bm(bm_aero, (sx * 0.88, 0.84, 0.21), (0.28, 0.024, 0.26), rot_deg=(3.0, 0.0, 0.0))
        # Widebody sill stone-guards & bumper overfender extensions
        add_box_bm(bm_aero, (sx * 0.94, 0.04, 0.19), (0.13, 1.62, 0.055))

    # Front rally bumper guard + hood rally light-pod housing + rear rugged diffuser
    add_box_bm(bm_aero, (0.0, 2.13, 0.25), (1.62, 0.18, 0.12))
    add_box_bm(bm_aero, (0.0, 1.98, 0.77), (0.86, 0.22, 0.11), rot_deg=(-8.0, 0.0, 0.0))
    add_box_bm(bm_aero, (0.0, -2.02, 0.26), (1.56, 0.18, 0.17), rot_deg=(-8.0, 0.0, 0.0))
    for fx in (-0.36, 0.0, 0.36):
        add_box_bm(bm_aero, (fx, -2.06, 0.22), (0.026, 0.22, 0.15))

    new_mesh_object("carbon_trim", bm_aero, mats["carbon_trim"], parent=root, auto_smooth_deg=38.0)

    # Brushed Aluminum Front Rally Skid Plate & Twin Big-Bore Cannon Exhausts
    bm_metal = bmesh.new()
    add_box_bm(bm_metal, (0.0, 2.09, 0.18), (1.02, 0.32, 0.032), rot_deg=(16.0, 0.0, 0.0))
    for sx in (-1.0, 1.0):
        add_cylinder_bm(bm_metal, (sx * 0.56, -2.07, 0.27), 0.058, 0.054, 0.16, 20, rot_deg=(90.0, 0.0, 0.0), cap_ends=False)
    new_mesh_object("chrome_exhaust", bm_metal, mats["chrome_exhaust"], parent=root, auto_smooth_deg=42.0)

    # Dark Intercooler Mesh & Hood Scoop Intake Grilles
    bm_grill = bmesh.new()
    add_box_bm(bm_grill, (0.0, 2.155, 0.42), (1.12, 0.05, 0.24))
    add_box_bm(bm_grill, (0.0, 1.57, 0.935), (0.48, 0.05, 0.055))
    add_box_bm(bm_grill, (0.0, 0.24, 1.465), (0.24, 0.04, 0.05))
    add_box_bm(bm_grill, (0.0, -2.025, 0.88), (1.68, 0.045, 0.16))
    new_mesh_object("grills", bm_grill, mats["grill_dark"], parent=root, auto_smooth_deg=40.0)

    # Rally Full-Width Lightbar + Blocky LED Taillights (`lights_red`)
    bm_tail = bmesh.new()
    # Connecting rear lightbar strip
    add_box_bm(bm_tail, (0.0, -2.035, 0.90), (1.52, 0.032, 0.036))
    # Segmented rally C-block outer brake clusters + high-mount roof wing brake LED
    for sx in (-1.0, 1.0):
        add_box_bm(bm_tail, (sx * 0.68, -2.038, 0.88), (0.30, 0.045, 0.125))
        add_box_bm(bm_tail, (sx * 0.46, -2.036, 0.86), (0.10, 0.040, 0.085))
    add_box_bm(bm_tail, (0.0, -1.86, 1.42), (0.38, 0.03, 0.025))
    new_mesh_object("lights_red", bm_tail, mats["taillight_glass"], parent=root, auto_smooth_deg=40.0)

    # Main Headlights (`lights`) + 4 Iconic Circular Hood Rally Pod Lamps (`leds`)!
    bm_hl = bmesh.new()
    bm_pod = bmesh.new()
    for sx in (-1.0, 1.0):
        add_box_bm(bm_hl, (sx * 0.66, 2.05, 0.64), (0.26, 0.18, 0.12), rot_deg=(-8.0, 0.0, sx * -16.0))
        # Lower bumper fog lamps
        add_cylinder_bm(bm_pod, (sx * 0.68, 2.13, 0.36), 0.055, 0.050, 0.05, 18, rot_deg=(90.0, 0.0, 0.0))
    # Quad hood-mounted circular rally stage lamps!
    for px in (-0.31, -0.11, 0.11, 0.31):
        add_cylinder_bm(bm_pod, (px, 2.09, 0.775), 0.068, 0.062, 0.06, 20, rot_deg=(90.0, 0.0, 0.0))
    new_mesh_object("lights", bm_hl, mats["headlight_lens"], parent=root, auto_smooth_deg=40.0)
    new_mesh_object("leds", bm_pod, mats["drl_led"], parent=root, auto_smooth_deg=42.0)

    # Rally Roll-Cage Cockpit + Bucket Seats + Animated Steering Wheel
    build_interior_and_steering(
        root=root,
        mats=mats,
        seat_y=-0.32,
        seat_z=0.42,
        dash_y=0.44,
        dash_z=0.78,
        steer_pos=(-0.35, 0.22, 0.83),
        include_rollcage=True,
    )

    # 4 Independent Thick-Sidewall Rally Gravel Wheels (radius=0.365m, smaller 0.230m 12-spoke rally rim!)
    for w_name, wx, wy, is_r in (
        ("wheel_fl", -0.86, 1.28, False),
        ("wheel_fr", 0.86, 1.28, True),
        ("wheel_rl", -0.86, -1.22, False),
        ("wheel_rr", 0.86, -1.22, True),
    ):
        build_wheel_assembly(w_name, (wx, wy, 0.365), is_r, 0.365, 0.265, 0.230, 12, "rally", mats, root)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = str(OUT_DIR / "gravel_rs.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
    )
    print(f"Exported Gravel RS -> {out_path}")


if __name__ == "__main__":
    build_cape_gt()
    build_gravel_rs()
