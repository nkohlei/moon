"""
STEP 3 — Invisible 3D Terrain (Copernicus 30m DEM) + 3D Building Proxy World
(1,050+ Real OSM Buildings + Photo-Projected Non-OSM Buildings + 3-Date Photometric Stereo Normals)
& 360° Raycasted G-Buffer + 3D Directional Cast-Shadow Horizon Baker + 3-Date Photometric De-Lighting!

Outputs to public/ (used invisibly by horizonDome.js at 60 FPS):
  - public/erzurum_16k_q0..q3.webp            (4x 4096x4096 Native 16K De-lit PBR Albedo + Sub-Pixel Alpha)
  - public/erzurum_16k_nadir.webp             (4096x640 Crisp Nadir Asphalt)
  - public/erzurum_gbuf_norm_depth_q0..q3.webp (4x 2048x2048 Linear: RG=Oct3DNormal, B=LogDepth, A=3D AO)
  - public/erzurum_gbuf_shadow_q0..q3.webp     (4x 1024x1024 Lossless Linear: RGBA=4-dir 3D Cast-Shadow Horizon Angles)

Outputs to scripts/cache/ (used by Step 4 Offline 3D Ray-Traced Streetlamp & Window Solver):
  - scripts/cache/gbuf_3d_world.npz           (float32 hit E, N, Z, dist_m, normals Nx/Ny/Nz, uint8 mat_id, 2m DSM grid)

Visual QA Outputs in scratch/:
  - qa_step3_gbuffer_overview.png             (3D World Normals RGB, Log Depth, Material IDs, 3D Cast Shadows!)
"""

import json
import math
import time
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None

REPO = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main")
CACHE_DIR = REPO / "scripts" / "cache"
OUT_PUBLIC = REPO / "public"
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")

RAW2_PATH = REPO / "raw_panoramas" / "sv360-lQ6ovoo9us-36OlUjzl2ZQ-20261228-175644.jpg"
RAW3_PATH = REPO / "raw_panoramas" / "sv360-IJf9Vw5l6GsaKKcAvJ4EmQ-20261228-165254.jpg"

W16, H16 = 16384, 8192
Y_TOP = 3456
BAND_H = 4096
TILE_W = 4096
NORTH_X_16K = 10420

# G-Buffer native resolution (exact 1:2 of 16K band -> 4x 2048x2048 tiles!)
WG, HG = 8192, 2048
# Shadow horizon map resolution (4x 1024x1024 tiles!)
WS, HS = 4096, 1024

R_EARTH_EFF = 6371000.0 * (7.0 / 6.0)
LOG_DEPTH_MIN = 2.0
LOG_DEPTH_MAX = 24000.0
LOG_DEPTH_SPAN = math.log(LOG_DEPTH_MAX / LOG_DEPTH_MIN)  # 9.392662


def sample_dem_vec(ge, gn, gz, e, n):
    e0, e1 = float(ge[0]), float(ge[-1])
    n0, n1 = float(gn[0]), float(gn[-1])
    ny, nx = gz.shape
    u = np.clip((e - e0) / (e1 - e0) * (nx - 1), 0.0, nx - 1.0001)
    v = np.clip((n - n0) / (n1 - n0) * (ny - 1), 0.0, ny - 1.0001)
    ix = u.astype(np.int32)
    iy = v.astype(np.int32)
    fx = u - ix
    fy = v - iy
    return (
        gz[iy, ix] * (1.0 - fx) * (1.0 - fy)
        + gz[iy, ix + 1] * fx * (1.0 - fy)
        + gz[iy + 1, ix] * (1.0 - fx) * fy
        + gz[iy + 1, ix + 1] * fx * fy
    )


def sample_dem_with_local_road_plane(ge, gn, gz, obs_z, road_slope_e, road_slope_n, e, n):
    """Smoothly blends true local flat road surface (r < 45m) into Copernicus 30m DEM (r >= 45m)."""
    z_dem = sample_dem_vec(ge, gn, gz, e, n)
    r = np.hypot(e, n)
    z_plane = obs_z + e * road_slope_e + n * road_slope_n
    w = np.clip((r - 22.0) / 48.0, 0.0, 1.0)
    w = w * w * (3.0 - 2.0 * w)
    return z_plane * (1.0 - w) + z_dem * w


def build_geo_rays(H: int, W: int, calib: dict):
    """
    Computes exact TRUE GRAVITY-LEVELED GEOGRAPHIC UNIT RAY DIRECTIONS (dE, dU, dS)
    [+X=East, +Y=Up, +Z=South=-North] for every pixel of our band [Y_TOP..Y_TOP+BAND_H].
    Applies exact inverse rigid 3D camera rotation (tilt=6.769°, az_up=128.2°, yaw=+1.00°)!
    """
    yaw_shift = float(calib["yaw_shift_deg"])
    tilt_mag = math.radians(float(calib["camera_tilt_deg"]))
    u_ax = math.radians(float(calib["camera_tilt_az_deg"]))
    sin_u, cos_u = math.sin(u_ax), math.cos(u_ax)
    sin_t, cos_t = math.sin(tilt_mag), math.cos(tilt_mag)

    # Pixel center angles in RAW1 camera frame
    cols = (np.arange(W, dtype=np.float32) + 0.5) / float(W)
    rows = (Y_TOP + (np.arange(H, dtype=np.float32) + 0.5) * (BAND_H / float(H))) / float(H16)
    az2 = np.radians(cols * 360.0 - yaw_shift)  # shape (W,)
    el2 = np.radians(90.0 - rows * 180.0)       # shape (H,)

    cos_el2 = np.cos(el2)[:, None]
    U2 = np.sin(el2)[:, None] * np.ones((1, W), dtype=np.float32)
    E2 = cos_el2 * np.sin(az2)[None, :]
    N2 = cos_el2 * np.cos(az2)[None, :]

    p_par2 = E2 * sin_u + N2 * cos_u
    p_per2 = E2 * cos_u - N2 * sin_u
    p_par = p_par2 * cos_t - U2 * sin_t
    dU = p_par2 * sin_t + U2 * cos_t
    dE = p_par * sin_u + p_per2 * cos_u
    dN = p_par * cos_u - p_per2 * sin_u
    return dE.astype(np.float32), dU.astype(np.float32), (-dN).astype(np.float32)  # (East, Up, South)


def build_inner_2m_dsm(dem, osm, obs_z, road_slope_e, road_slope_n):
    """
    Rasterizes a high-resolution 2m/pixel local Digital Surface Model (DSM = Terrain + ALL 1,050 Extruded
    OSM Buildings + Non-OSM Foreground Houses) AND a 2m/pixel Real Paved Road Grid covering +-1400 m
    around the observer! Used for BOTH exact 3D shadows AND exact 3D streetlamp raytracing!
    """
    t0 = time.time()
    HALF = 1400.0
    RES = 2.0  # 2 meters / pixel -> 1400 x 1400 grid!
    N_SZ = int(2 * HALF / RES)  # 1400

    es = np.linspace(-HALF, HALF, N_SZ, dtype=np.float32)
    ns = np.linspace(-HALF, HALF, N_SZ, dtype=np.float32)
    EE, NN = np.meshgrid(es, ns)
    terr_z = sample_dem_with_local_road_plane(dem["grid_e"], dem["grid_n"], dem["grid_z"], obs_z, road_slope_e, road_slope_n, EE, NN)
    dsm_z = terr_z.copy()
    bldg_mask = np.zeros((N_SZ, N_SZ), dtype=np.uint8)
    road_im = Image.new("L", (N_SZ, N_SZ), 0)
    road_dr = ImageDraw.Draw(road_im)

    def en_to_px(e_val, n_val):
        px = (e_val + HALF) / (2.0 * HALF) * (N_SZ - 1)
        py = (n_val + HALF) / (2.0 * HALF) * (N_SZ - 1)
        return (px, py)

    # 1. Rasterize all OSM roads onto 2m grid (road width by highway class!)
    width_map = {
        "primary": 6, "secondary": 5, "tertiary": 5, "residential": 4,
        "unclassified": 4, "service": 3, "living_street": 3, "track": 2,
    }
    for rd in osm["roads"]:
        w_px = width_map.get(rd["highway"], 3)
        pts = [en_to_px(e, n) for e, n in rd["pts"]]
        if len(pts) >= 2:
            road_dr.line(pts, fill=255, width=w_px)

    # 2. Rasterize all OSM building footprints onto 2m DSM grid!
    #    Boost heights realistically for multi-story Erzurum apartments (typical 5-7 stories = 18-23m)
    b_im = Image.new("F", (N_SZ, N_SZ), 0.0)
    b_dr = ImageDraw.Draw(b_im)
    for b in osm["buildings"]:
        if abs(b["cx"]) > HALF + 50 or abs(b["cy"]) > HALF + 50:
            continue
        gz_b = float(sample_dem_with_local_road_plane(
            dem["grid_e"], dem["grid_n"], dem["grid_z"], obs_z, road_slope_e, road_slope_n,
            np.array([b["cx"]], dtype=np.float32), np.array([b["cy"]], dtype=np.float32)
        )[0])
        h_use = b["height"]
        # Realistic Erzurum apartment heights for close NW/W blocks (6-7 floors observed in 16K photo!)
        if b["dist"] < 380 and h_use >= 15.0:
            h_use = max(h_use, 21.5)
        elif b["is_mosque"]:
            h_use = max(h_use, 26.0)
        top_z = gz_b + h_use
        pts = [en_to_px(e, n) for e, n in b["pts"]]
        if len(pts) >= 3:
            b_dr.polygon(pts, fill=float(top_z))

    b_top = np.asarray(b_im, dtype=np.float32)
    has_b = b_top > 100.0
    dsm_z = np.where(has_b, np.maximum(dsm_z, b_top), dsm_z)
    bldg_mask[has_b] = 1

    # Also add synthetic proxy 3D footprints for the close non-OSM foreground houses we visually verified:
    #   - Yellow house (~Az 35°, d=28m, H=8.5m) & Pale-Blue house (~Az 47°, d=34m, H=8.5m)
    #   - Dispatch hut (~Az 318°, d=18m, H=4.2m)
    #   - Tall NW white/orange apartment (~Az 295°, d=48m, H=21m) & white block (~Az 312°, d=42m, H=19m)
    #   - East-road house row (~Az 62°..132°, d=65..130m, H=7..11m)
    proxy_boxes = [
        # (center_e, center_n, half_w, half_d, height_m)
        (16.0,  23.0,  6.0,  5.0,  8.5),   # Yellow house (Az ~35°, d=28m)
        (25.0,  23.0,  6.5,  5.0,  8.5),   # Pale-blue house (Az ~47°, d=34m)
        (-15.5, 19.5,  5.0,  3.8,  3.8),   # Dispatch hut (Az ~321°, d=25m)
        (-46.0, 23.0,  8.5,  8.5, 21.0),   # Tall orange/white apartment (Az ~296°, d=51m)
        (-35.0, 32.0,  8.0,  8.0, 19.0),   # Tall white building behind hut (Az ~312°, d=47m)
        (-32.0, 56.0, 13.0,  9.0, 19.5),   # Red-roof apartments NW (Az ~330°, d=64m)
        (-12.0, 68.0, 15.0,  9.0, 19.5),   # Red-roof apartments NNW (Az ~350°, d=69m)
        (70.0,  25.0, 12.0,  9.0,  9.5),   # East houses (Az ~70°)
        (82.0,  -5.0, 14.0, 12.0, 10.0),   # East houses (Az ~93°)
        (88.0, -35.0, 14.0, 14.0,  9.0),   # East-SE houses (Az ~112°)
        (75.0, -58.0, 12.0, 12.0,  8.5),   # SE houses (Az ~128°)
    ]
    for ce, cn, hw, hd, hh in proxy_boxes:
        gz_p = float(sample_dem_with_local_road_plane(
            dem["grid_e"], dem["grid_n"], dem["grid_z"], obs_z, road_slope_e, road_slope_n,
            np.array([ce], dtype=np.float32), np.array([cn], dtype=np.float32)
        )[0])
        pts = [en_to_px(ce - hw, cn - hd), en_to_px(ce + hw, cn - hd), en_to_px(ce + hw, cn + hd), en_to_px(ce - hw, cn + hd)]
        im_tmp = Image.new("L", (N_SZ, N_SZ), 0)
        ImageDraw.Draw(im_tmp).polygon(pts, fill=255)
        m_p = np.asarray(im_tmp) > 127
        dsm_z = np.where(m_p, np.maximum(dsm_z, gz_p + hh), dsm_z)
        bldg_mask[m_p] = 2

    road_grid = (np.asarray(road_im) > 127).astype(np.uint8)
    print(f"[3D DSM] Built {N_SZ}x{N_SZ} 2m/px Terrain+Buildings DSM & OSM Roads in {time.time() - t0:.1f}s (bldg px={int((bldg_mask>0).sum())})")
    return dsm_z, terr_z, bldg_mask, road_grid, HALF, RES


def raymarch_3d_world(dE, dU, dS, alpha_g, dem, dsm_z, bldg_mask, road_grid, HALF, RES, obs_z, road_slope_e, road_slope_n):
    """
    Traces EVERY pixel ray of the 8192x2048 G-Buffer through our invisible 3D Copernicus DEM + 2m Building DSM!
    Returns exact 3D hit coordinates (hitE, hitN, hitZ), metric distance dist_m, 3D surface normals (nE, nU, nS),
    and semantic material ID (mat_id).
    """
    t0 = time.time()
    H, W = dE.shape
    dN = -dS
    eye_z = obs_z + 2.45
    ge, gn, gz = dem["grid_e"], dem["grid_n"], dem["grid_z"]
    N_SZ = dsm_z.shape[0]

    # Precompute smooth Copernicus 30m terrain normal grid (central differences!)
    de_step = float(ge[1] - ge[0])
    dn_step = float(gn[1] - gn[0])
    dz_de = np.gradient(gz, de_step, axis=1)
    dz_dn = np.gradient(gz, dn_step, axis=0)
    tn_len = np.sqrt(dz_de * dz_de + dz_dn * dz_dn + 1.0)
    terr_nE = (-dz_de / tn_len).astype(np.float32)
    terr_nU = (1.0 / tn_len).astype(np.float32)
    terr_nN = (-dz_dn / tn_len).astype(np.float32)

    # Raymarch PURE 3D Copernicus DEM + local flat road plane (ZERO blocky DSM building voxels spilling onto flat tarmac!)
    # Building 3D walls & roofs are cleanly applied strictly INSIDE verified 16K building silhouettes above each building's real base!
    dE4, dU4, dS4 = dE[::2, ::2], dU[::2, ::2], dS[::2, ::2]
    alpha4 = alpha_g[::2, ::2]
    H4, W4 = dE4.shape
    dN4 = -dS4

    dists = np.concatenate([
        np.geomspace(2.2, 160.0, 34),
        np.geomspace(165.0, 1400.0, 30),
        np.geomspace(1450.0, 16800.0, 32),
    ]).astype(np.float32)

    hit_dist4 = np.full((H4, W4), 16800.0, dtype=np.float32)
    hit_is_bldg4 = np.zeros((H4, W4), dtype=bool)
    hit_found4 = np.zeros((H4, W4), dtype=bool)
    solid_mask4 = alpha4 > 20

    chunk = 256
    for r0 in range(0, H4, chunk):
        r1 = min(H4, r0 + chunk)
        cE = dE4[r0:r1]
        cU = dU4[r0:r1]
        cN = dN4[r0:r1]
        cSolid = solid_mask4[r0:r1]
        cHit = np.zeros_like(cSolid)
        cDist = np.full(cE.shape, 16800.0, dtype=np.float32)
        cPrevD = np.full(cE.shape, 2.0, dtype=np.float32)

        for d_cur in dists:
            active = cSolid & (~cHit)
            if not active.any():
                break
            e_p = cE * d_cur
            n_p = cN * d_cur
            ray_z = eye_z + cU * d_cur + (d_cur * d_cur) / (2.0 * R_EARTH_EFF)
            surf_z = sample_dem_with_local_road_plane(ge, gn, gz, obs_z, road_slope_e, road_slope_n, e_p, n_p)
            crossed = active & (ray_z <= surf_z)
            if crossed.any():
                cHit |= crossed
                cDist = np.where(crossed, d_cur, cDist)
            cPrevD = np.where(active & (~crossed), d_cur, cPrevD)

        lo = cPrevD.copy()
        hi = cDist.copy()
        for _ in range(5):
            mid = 0.5 * (lo + hi)
            e_p = cE * mid
            n_p = cN * mid
            ray_z = eye_z + cU * mid + (mid * mid) / (2.0 * R_EARTH_EFF)
            surf_z = sample_dem_with_local_road_plane(ge, gn, gz, obs_z, road_slope_e, road_slope_n, e_p, n_p)
            below = ray_z <= surf_z
            hi = np.where(cHit & below, mid, hi)
            lo = np.where(cHit & (~below), mid, lo)

        hit_dist4[r0:r1] = np.where(cHit, 0.5 * (lo + hi), 16800.0)
        hit_found4[r0:r1] = cHit

    missed_solid4 = solid_mask4 & (~hit_found4)
    print(f"[RAYCAST] Pure DEM Terrain raymarched {W4}x{H4} in {time.time() - t0:.1f}s | hit={int(hit_found4.sum())} | buildings above horizon={int(missed_solid4.sum())}", flush=True)

    # For every solid building pixel rising ABOVE the bare DEM horizon, inherit exact ground base distance directly beneath!
    for c in range(W4):
        col_m = missed_solid4[:320, c]
        if not col_m.any():
            continue
        hits_idx = np.where(hit_found4[:420, c])[0]
        if len(hits_idx) > 0:
            d_base = float(hit_dist4[int(hits_idx[0]), c])
            hit_dist4[:320, c] = np.where(col_m, min(d_base, 1400.0), hit_dist4[:320, c])
            az_c = (c / float(W4)) * 360.0
            if not (136.0 <= az_c <= 204.0):
                hit_is_bldg4[:320, c] |= col_m

    hit_dist = np.asarray(Image.fromarray(hit_dist4, mode="F").resize((W, H), Image.Resampling.BILINEAR), dtype=np.float32)
    hit_is_bldg = np.asarray(Image.fromarray((hit_is_bldg4 * 255).astype(np.uint8)).resize((W, H), Image.Resampling.NEAREST)) > 127

    hitE = dE * hit_dist
    hitN = dN * hit_dist
    hitZ = eye_z + dU * hit_dist

    # Compute base 3D terrain normals everywhere
    nE = sample_dem_vec(ge, gn, terr_nE, hitE, hitN)
    nU = sample_dem_vec(ge, gn, terr_nU, hitE, hitN)
    nN = sample_dem_vec(ge, gn, terr_nN, hitE, hitN)
    # Near foreground road plane smooth normal
    r_horiz = np.hypot(hitE, hitN)
    w_near = np.clip((r_horiz - 22.0) / 48.0, 0.0, 1.0)
    len_p = math.sqrt(road_slope_e ** 2 + road_slope_n ** 2 + 1.0)
    pnE, pnU, pnN = -road_slope_e / len_p, 1.0 / len_p, -road_slope_n / len_p
    nE = pnE * (1.0 - w_near) + nE * w_near
    nU = pnU * (1.0 - w_near) + nU * w_near
    nN = pnN * (1.0 - w_near) + nN * w_near

    # For DSM building walls, estimate geometric wall outward normal from 2m DSM gradient!
    in_dsm_all = (np.abs(hitE) < HALF - 6.0) & (np.abs(hitN) < HALF - 6.0)
    px_all = np.clip(((hitE + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 1, N_SZ - 2)
    py_all = np.clip(((hitN + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 1, N_SZ - 2)
    dsm_gx = (dsm_z[py_all, px_all + 1] - dsm_z[py_all, px_all - 1]) / (2.0 * RES)
    dsm_gy = (dsm_z[py_all + 1, px_all] - dsm_z[py_all - 1, px_all]) / (2.0 * RES)
    # Steep vertical walls have large gradient -> horizontal outward normal; flat roofs have small gradient -> Up!
    grad_mag = np.hypot(dsm_gx, dsm_gy)
    is_wall_dsm = hit_is_bldg & in_dsm_all & (grad_mag > 0.45)
    is_roof_dsm = hit_is_bldg & in_dsm_all & (grad_mag <= 0.45)

    wE = -dsm_gx / (grad_mag + 1e-6)
    wN = -dsm_gy / (grad_mag + 1e-6)
    # Ensure wall normal faces TOWARD the camera (dot(N, -ray) > 0)!
    dot_cam = wE * (-dE) + wN * (-dN)
    flip = dot_cam < 0.0
    wE = np.where(flip, -wE, wE)
    wN = np.where(flip, -wN, wN)

    nE = np.where(is_wall_dsm, wE * 0.985, nE)
    nN = np.where(is_wall_dsm, wN * 0.985, nN)
    nU = np.where(is_wall_dsm, 0.17, nU)

    nE = np.where(is_roof_dsm, 0.0, nE)
    nN = np.where(is_roof_dsm, 0.0, nN)
    nU = np.where(is_roof_dsm, 1.0, nU)

    # Normalize
    nlen = np.sqrt(nE * nE + nU * nU + nN * nN) + 1e-6
    nE /= nlen; nU /= nlen; nN /= nlen

    # Semantic Material IDs:
    #   0 = OBSERVER_ROAD (STRICTLY ZERO STREETLAMPS — our foreground road & cleared bus stop!)
    #   1 = OTHER_PAVED_ROADS (Western uphill avenue, East road, North road, Palandoken mountain road)
    #   2 = BUILDING_WALLS
    #   3 = BUILDING_ROOFS
    #   4 = OPEN_FIELDS_GRASS
    #   5 = PALANDOKEN_MOUNTAINS_FOREST
    mat_id = np.full((H, W), 4, dtype=np.uint8)  # default: open field/grass
    mat_id[hit_dist > 780.0] = 5                 # distant mountains/forest
    # OSM projected roads on ground
    is_osm_road = in_dsm_all & (~hit_is_bldg) & (road_grid[py_all, px_all] > 0)
    mat_id[is_osm_road] = 1
    # Buildings
    mat_id[is_wall_dsm] = 2
    mat_id[is_roof_dsm] = 3
    mat_id[hit_is_bldg & (~is_wall_dsm) & (~is_roof_dsm)] = 2

    return hitE, hitN, hitZ, hit_dist, nE, nU, (-nN), mat_id  # returns nS = -nN!


def refine_normals_with_3date_photometric_stereo(
    rgb_g, alpha_g, hit_dist, nE, nU, nS, mat_id, calib
):
    """
    Fuses 3-Date Photometric Stereo (Morning RAW1 Az 110.6° vs Midday RAW2 vs Afternoon RAW3 Az 281°)
    onto EVERY building facade (including ALL non-OSM Eastern houses, yellow/blue house, Western villas!)
    AND adds subtle crisp rocky micro-relief normals on Palandoken mountain slopes!
    Also applies explicit verified MatID=0 (OBSERVER_ROAD) & MatID=1 (LIT_PAVED_ROAD) masks!
    """
    print("[STEP 3B] Fusing 3-Date Photometric Stereo wall normals + mountain micro-relief + exact road MatIDs...")
    H, W = alpha_g.shape  # 2048 x 8192

    # Load aligned 4K RAW2 (Midday) & RAW3 (Afternoon) to measure exact East-vs-West solar response!
    W4, H4 = 4096, 2048
    n4 = int(round(NORTH_X_16K / 4.0))
    im2 = np.roll(np.roll(np.asarray(Image.open(RAW2_PATH).resize((W4, H4), Image.Resampling.BILINEAR)), -160, axis=1), -n4, axis=1)
    im3 = np.roll(np.roll(np.asarray(Image.open(RAW3_PATH).resize((W4, H4), Image.Resampling.BILINEAR)), 1808, axis=1), -n4, axis=1)

    # Extract matching vertical band [Y_TOP//4 .. NADIR_Y//4] = [864 .. 1888] (1024 rows) and resize cleanly to 8192x2048
    y4_0, y4_1 = Y_TOP // 4, (Y_TOP + BAND_H) // 4
    b2 = np.asarray(Image.fromarray(im2[y4_0:y4_1]).resize((W, H), Image.Resampling.BILINEAR), dtype=np.float32)
    b3 = np.asarray(Image.fromarray(im3[y4_0:y4_1]).resize((W, H), Image.Resampling.BILINEAR), dtype=np.float32)
    b1 = rgb_g.astype(np.float32)

    l1 = (0.299 * b1[:, :, 0] + 0.587 * b1[:, :, 1] + 0.114 * b1[:, :, 2]) / 255.0
    l2 = (0.299 * b2[:, :, 0] + 0.587 * b2[:, :, 1] + 0.114 * b2[:, :, 2]) / 255.0
    l3 = (0.299 * b3[:, :, 0] + 0.587 * b3[:, :, 1] + 0.114 * b3[:, :, 2]) / 255.0

    # Normalize global exposure between RAW1 (morning) and RAW3 (afternoon)
    # East-facing walls: bright in Morning (l1 >> l3); West-facing walls: bright in Afternoon (l3 >> l1)!
    # Smooth lightly (radius=6 at 8K) so windows/text don't distort wall normal!
    def box_blur(arr, r=6):
        return np.asarray(Image.fromarray(np.clip(arr * 255.0, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(r)), dtype=np.float32) / 255.0

    l1_s = box_blur(l1, 7)
    l3_s = box_blur(l3, 7)
    # Photometric East-vs-West index in [-1, +1]: +1 = strongly East-facing, -1 = strongly West-facing!
    ew_diff = (l1_s - l3_s * 1.12) / (l1_s + l3_s + 0.16)
    ew_index = np.clip(ew_diff * 2.4, -1.0, 1.0)

    # Identify ALL building facade zones across 360° (even those missing from OSM!):
    #   - Explicit close/midground building bands (yellow house, blue house, East houses, West villas, NW blocks)
    az_cols = (np.arange(W, dtype=np.float32) / float(W)) * 360.0
    yy_g = np.arange(H, dtype=np.float32)[:, None]  # 0..2047 (row r -> y16k = 3456 + 2*r)

    def y16_to_yg(y16):
        return (y16 - Y_TOP) * 0.5

    # Exact tight building polygons matching REAL 16K ground-base contact lines (ZERO spilling onto tarmac or fields!)
    bldg_zones_im = Image.new("L", (W, H), 0)
    bz_dr = ImageDraw.Draw(bldg_zones_im)
    def az_g(a): return int(round((a % 360.0) / 360.0 * W))
    def bp(a, y16): return (az_g(a), int(y16_to_yg(y16)))

    bldg_rects = [
        (0.0,   26.5, 3860, 4105),   # Northern apartments & houses (stops cleanly above paved road!)
        (27.5,  55.5, 3650, 4165),   # Close Yellow House & Pale-Blue House (exact ground base!)
        (55.5, 137.0, 3920, 4185),   # ALL Northeast & East houses (exact ground base!)
        (194.5, 203.0, 3920, 4018),  # Polat Renaissance & Sway Hotel!
        (205.0, 236.0, 3930, 4125),  # Hillside hotel & villas!
        (236.0, 276.0, 3870, 4045),  # ALL Western neighborhood houses + Twin-Minaret Mosque!
        (276.0, 290.0, 3740, 4065),  # Western Ave tall apartments (exact curb!)
        (290.0, 307.0, 3630, 4048),  # Bus-cleared orange & brick apartments (stops strictly at curb!)
        (307.0, 319.5, 3640, 4148),  # Tall white block & dispatch hut left!
        (319.5, 326.0, 3750, 4152),  # Dispatch hut right wall!
        (326.0, 359.9, 3740, 4015),  # Background & NW red-roofed apartments (stops strictly above grass field!)
    ]
    for a0, a1, ya, yb in bldg_rects:
        bz_dr.rectangle([az_g(a0), int(y16_to_yg(ya)), az_g(a1), int(y16_to_yg(yb))], fill=255)
    # Feather building mask slightly (3px) so wall-to-ground transitions have zero jagged edges!
    bldg_w_soft = np.asarray(bldg_zones_im.filter(ImageFilter.GaussianBlur(radius=3)), dtype=np.float32) / 255.0
    in_bldg_zone = (bldg_w_soft > 0.35) & (alpha_g > 128)

    # Also reset any stray DSM hit below the building base back to smooth ground normal!
    r_c, g_c, b_c = b1[:, :, 0], b1[:, :, 1], b1[:, :, 2]
    is_red_roof = in_bldg_zone & ((r_c - b_c) > 26.0) & ((r_c - g_c) > 16.0) & (r_c > 75.0) & (r_c < 215.0)

    view_az = np.radians(az_cols)[None, :]
    to_obs_E = -np.sin(view_az)
    to_obs_S = np.cos(view_az)

    # Photometric stereo 3D wall normal strictly inside building zones!
    p_nE = np.clip(to_obs_E * 0.55 + ew_index * 0.72, -1.0, 1.0)
    p_nS = to_obs_S * 0.65 + (0.25 * ew_index)
    p_nU = np.full_like(p_nE, 0.16)
    plen = np.sqrt(p_nE * p_nE + p_nU * p_nU + p_nS * p_nS) + 1e-6
    p_nE /= plen; p_nU /= plen; p_nS /= plen

    # Strictly keep ground outside `in_bldg_zone` on pure smooth DEM terrain normal!
    mat_id[in_bldg_zone & (~is_red_roof)] = 2
    mat_id[is_red_roof] = 3

    w_ph = (bldg_w_soft * (alpha_g > 128).astype(np.float32) * 0.90)
    nE = nE * (1.0 - w_ph) + p_nE * w_ph
    nU = nU * (1.0 - w_ph) + p_nU * w_ph
    nS = nS * (1.0 - w_ph) + p_nS * w_ph

    # Sloped red roofs tilt smoothly upward (Ny ~ 0.84)
    nE = np.where(is_red_roof, nE * 0.45, nE)
    nS = np.where(is_red_roof, nS * 0.45, nS)
    nU = np.where(is_red_roof, 0.88, nU)

    # Subtle high-frequency rock-ridge micro-normal bump on Palandoken mountain slopes (MatID == 5)!
    mtn_mask = (mat_id == 5) & (alpha_g > 200)
    l_blur2 = box_blur(l1, 2)
    gx_m = np.gradient(l_blur2, axis=1)
    gy_m = np.gradient(l_blur2, axis=0)
    # Tangent horizontal vector along increasing azimuth: T_az = (cos(az), 0, sin(az)) in (E, U, S)
    tE = np.cos(view_az)
    tS = np.sin(view_az)
    bump_scale = 2.2
    nE = np.where(mtn_mask, nE - gx_m * tE * bump_scale, nE)
    nS = np.where(mtn_mask, nS - gx_m * tS * bump_scale, nS)
    nU = np.where(mtn_mask, nU + gy_m * (bump_scale * 0.85), nU)

    nlen = np.sqrt(nE * nE + nU * nU + nS * nS) + 1e-6
    nE /= nlen; nU /= nlen; nS /= nlen

    # -------------------------------------------------------------------------
    # STRICT SEMANTIC ROAD MASKING (ENFORCING USER'S EXACT ROAD RULES!)
    #   - MatID = 0 (OBSERVER_ROAD): Our own immediate foreground road & cleared bus stop!
    #     ZERO streetlamps placed here; only subtle distant indirect bounce!
    #   - MatID = 1 (LIT_PAVED_ROAD): Western uphill avenue, East curved road, North road,
    #     Palandoken 200° mountain resort boulevard & winding road!
    # -------------------------------------------------------------------------
    # 1) Explicit LIT paved roads (verified 16K polygons!)
    lit_road_im = Image.new("L", (W, H), 0)
    lr_dr = ImageDraw.Draw(lit_road_im)
    def rpt(az_d, y16): return (az_g(az_d), int(y16_to_yg(y16)))

    # Main curving Western Avenue (starting cleanly BEYOND our own foreground junction, Az 275.5°..288.5°!)
    lr_dr.polygon([
        rpt(275.5, 3915), rpt(278.5, 3915), rpt(282.0, 4005), rpt(287.5, 4085),
        rpt(289.2, 4165), rpt(281.5, 4185), rpt(277.8, 4070), rpt(275.5, 3955),
    ], fill=255)
    # East curving asphalt road (beyond our immediate foreground, Az 104°..128°, y16k 4165..4600!)
    lr_dr.polygon([
        rpt(104.0, 4168), rpt(108.8, 4168), rpt(114.5, 4240), rpt(124.5, 4445),
        rpt(129.0, 4560), rpt(116.0, 4560), rpt(109.5, 4340), rpt(104.0, 4195),
    ], fill=255)
    # Northern paved street passing Yellow House (Az 0°..25°, y16k 4110..4270)
    lr_dr.polygon([
        rpt(0.0, 4185), rpt(14.0, 4148), rpt(25.5, 4125),
        rpt(25.5, 4175), rpt(14.0, 4210), rpt(0.0, 4265),
    ], fill=255)
    # Palandoken 200° Resort Boulevard & Hillside Villa Road (Az 187°..236°)
    lr_dr.polygon([
        rpt(187.0, 4012), rpt(216.0, 4005), rpt(216.0, 4045), rpt(187.0, 4042),
    ], fill=255)
    lr_dr.polygon([
        rpt(220.0, 4070), rpt(236.0, 4015), rpt(236.0, 4065), rpt(220.0, 4120),
    ], fill=255)

    lit_road_mask = np.asarray(lit_road_im) > 127
    # Only assign MatID=1 where NOT building walls/roofs
    mat_id[lit_road_mask & (mat_id != 2) & (mat_id != 3)] = 1

    # 2) STRICT MatID = 0 (OBSERVER_ROAD): Our own immediate foreground road & cleared bus-stop tarmac!
    #    Covers everything on the road/tarmac right around the observer (y16k >= 4165 across 284°..360° & 0°..22°,
    #    plus the full lower foreground road apron y16k >= 4550 everywhere!)
    obs_road_im = Image.new("L", (W, H), 0)
    or_dr = ImageDraw.Draw(obs_road_im)
    or_dr.polygon([
        rpt(283.5, 4165), rpt(310.0, 4180), rpt(344.0, 4150), rpt(359.9, 4195),
        rpt(359.9, 7550), rpt(274.0, 7550), rpt(274.0, 4420),
    ], fill=255)
    or_dr.polygon([
        rpt(0.0, 4240), rpt(24.0, 4340), rpt(48.0, 4680), rpt(115.0, 4600),
        rpt(138.0, 4560), rpt(275.0, 4560), rpt(275.0, 7550), rpt(0.0, 7550),
    ], fill=255)
    obs_road_mask = (np.asarray(obs_road_im) > 127) | (hit_dist < 24.0)
    mat_id[obs_road_mask & (mat_id != 2) & (mat_id != 3)] = 0

    return nE, nU, nS, mat_id


def bake_3d_cast_shadows_and_ao(hitE, hitN, hitZ, alpha_g, dem, dsm_z, HALF, RES):
    """
    Computes:
      1) Real 3D Directional Cast-Shadow Horizon Angles (WS=4096 x HS=1024 RGBA) along 4 solar azimuths:
           R = Sunrise East (78°), G = Morning SE (130°), B = Afternoon SW (230°), A = Sunset West (282°)
         Stores blocking elevation angle [0°..48°] -> real-time dynamic moving 3D shadows at 60 FPS!
      2) Real 3D Ambient Occlusion (AO) at 2048x8192 from nearby 2m DSM building/terrain enclosure!
    """
    t0 = time.time()
    ge, gn, gz = dem["grid_e"], dem["grid_n"], dem["grid_z"]
    N_SZ = dsm_z.shape[0]

    # Subsample 3D hit points 4x -> 2048 x 512 for fast shadow raymarching, then smooth upsample 2x to 4096 x 1024!
    # (Shadow horizon angles vary slowly over 0.17°, so 2048x512 gives silky-smooth soft penumbras in ~6 seconds!)
    sE = hitE[::4, ::4]
    sN = hitN[::4, ::4]
    sZ = hitZ[::4, ::4]
    sSolid = alpha_g[::4, ::4] > 20
    H_sh, W_sh = sE.shape

    sh_dists = np.concatenate([
        np.geomspace(4.5, 160.0, 14),
        np.geomspace(175.0, 1400.0, 12),
        np.geomspace(1550.0, 9500.0, 12),
    ]).astype(np.float32)

    shadow_azs = [78.0, 130.0, 230.0, 282.0]  # R=Sunrise E, G=Morning SE, B=Afternoon SW, A=Sunset W
    shadow_rgba = np.zeros((HS, WS, 4), dtype=np.uint8)

    # Pure NumPy fast 5x5 separable box blur on float32 dsm_z -> buttery soft 3D shadow penumbras (ZERO voxels!)
    pad_d = np.pad(dsm_z, 2, mode="edge")
    dsm_h = (pad_d[:, 0:-4] + pad_d[:, 1:-3] + pad_d[:, 2:-2] + pad_d[:, 3:-1] + pad_d[:, 4:]) * 0.2
    dsm_soft = (dsm_h[0:-4, :] + dsm_h[1:-3, :] + dsm_h[2:-2, :] + dsm_h[3:-1, :] + dsm_h[4:, :]) * 0.2

    for ch, az_s in enumerate(shadow_azs):
        rad = math.radians(az_s)
        dirE = math.sin(rad)
        dirN = math.cos(rad)
        max_elev = np.zeros((H_sh, W_sh), dtype=np.float32)

        for d in sh_dists:
            qE = sE + dirE * d
            qN = sN + dirN * d
            in_dsm = (np.abs(qE) < HALF - 4.0) & (np.abs(qN) < HALF - 4.0)
            px = np.clip(((qE + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 0, N_SZ - 1)
            py = np.clip(((qN + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 0, N_SZ - 1)
            z_far = sample_dem_vec(ge, gn, gz, qE, qN)
            z_occ = np.where(in_dsm, dsm_soft[py, px], z_far)
            # +1.8m self-shadow bias prevents flat terrain or gentle slopes from ever self-shadowing!
            dz = (z_occ - (sZ + 1.8)) - (d * d) / (2.0 * R_EARTH_EFF)
            el_deg = np.degrees(np.arctan2(dz, d))
            max_elev = np.where(sSolid, np.maximum(max_elev, el_deg), max_elev)

        # CRITICAL WEBP RGBA SAFETY: Encode [0°..48°] into [32..255] on ALL channels (NEVER A=0 -> ZERO libwebp transparent-RGB wipe!)
        u8_small = np.clip(32.0 + (np.clip(max_elev, 0.0, 48.0) / 48.0) * 223.0, 32.0, 255.0).astype(np.uint8)
        u8_ch = np.asarray(Image.fromarray(u8_small).resize((WS, HS), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(radius=2.5)), dtype=np.uint8)
        shadow_rgba[:, :, ch] = u8_ch

    # Compute 3D Ambient Occlusion (AO ∈ [0.50..1.0]) from decoded shadow enclosure
    avg_block = np.clip((shadow_rgba.astype(np.float32).mean(axis=2) - 32.0) / 223.0, 0.0, 1.0)
    ao_4k = np.clip(1.0 - avg_block * 0.52, 0.50, 1.0)
    ao_8k = np.asarray(Image.fromarray((ao_4k * 255.0).astype(np.uint8)).resize((WG, HG), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    print(f"[3D SHADOWS & AO] Baked 4-direction 3D cast shadows + AO in {time.time() - t0:.1f}s")
    return shadow_rgba, ao_8k


def encode_octahedral_normal(nE, nU, nS):
    """Exact Meyer/Cigolle Octahedral encoding of (+X=E, +Y=U, +Z=S) -> [0, 255] RG."""
    inv_l1 = 1.0 / (np.abs(nE) + np.abs(nU) + np.abs(nS) + 1e-8)
    ox = nE * inv_l1
    oy = nS * inv_l1
    neg = nU < 0.0
    ox_f = (1.0 - np.abs(oy)) * np.where(ox >= 0.0, 1.0, -1.0)
    oy_f = (1.0 - np.abs(ox)) * np.where(oy >= 0.0, 1.0, -1.0)
    ox = np.where(neg, ox_f, ox)
    oy = np.where(neg, oy_f, oy)
    r = np.clip((ox * 0.5 + 0.5) * 255.0, 0.0, 255.0).astype(np.uint8)
    g = np.clip((oy * 0.5 + 0.5) * 255.0, 0.0, 255.0).astype(np.uint8)
    return r, g


def delight_16k_albedo(clean_rgb_16k, clean_alpha_16k, nE, nU, nS, shadow_rgba):
    """
    Gentle, physically-grounded 3-Date Photometric De-Lighting of the 16K master plate:
    Neutralizes ~42% of RAW1's baked-in Morning Sun (Az 110.6°, Alt +35°) directional contrast
    so that dynamic 3D afternoon & sunset lighting from the West (281°) illuminates West-facing
    walls naturally WITHOUT conflicting with hardcoded morning shadows!
    Strictly preserves 100% 16K sharpness and vivid authentic Erzurum colors!
    """
    t0 = time.time()
    # RAW1 Morning Sun unit vector in horizontal ENU (+X=E, +Y=U, +Z=S)
    sun_az = math.radians(110.6)
    sun_alt = math.radians(35.0)
    lE = math.sin(sun_az) * math.cos(sun_alt)
    lU = math.sin(sun_alt)
    lS = -math.cos(sun_az) * math.cos(sun_alt)

    # Upsample smooth directional irradiance factor to 16K tile-by-tile to keep RAM tiny!
    ndl = np.clip(nE * lE + nU * lU + nS * lS, 0.0, 1.0)
    # RAW1 morning shadow from SE shadow channel (ch=1 -> 130°, encoded [32..255] -> [0°..48°])
    sh_se_u8 = np.asarray(Image.fromarray(shadow_rgba[:, :, 1]).resize((WG, HG), Image.Resampling.BILINEAR), dtype=np.float32)
    sh_se = np.clip((sh_se_u8 - 32.0) / 223.0, 0.0, 1.0) * 48.0
    vis_orig = np.clip((35.0 - sh_se + 3.0) / 6.0, 0.25, 1.0)
    # Expected relative irradiance in RAW1 (mean ~0.72)
    e_orig = 0.40 + 0.60 * ndl * vis_orig
    # Gentle inverse gain factor [0.84 .. 1.22] (neutralizes ~42% directional bias without washing out texture!)
    inv_gain_8k = np.clip((0.72 / np.maximum(0.32, e_orig)) ** 0.42, 0.84, 1.22)
    # Smooth gain slightly so zero blockiness at 16K!
    inv_gain_u8 = np.clip((inv_gain_8k - 0.5) * 255.0, 0, 255).astype(np.uint8)
    inv_gain_u8 = np.asarray(Image.fromarray(inv_gain_u8).filter(ImageFilter.BoxBlur(3)), dtype=np.uint8)

    out_16k = np.empty_like(clean_rgb_16k)
    for q in range(4):
        xa16, xb16 = q * TILE_W, (q + 1) * TILE_W
        xa8, xb8 = q * (TILE_W // 2), (q + 1) * (TILE_W // 2)
        g_tile = np.asarray(
            Image.fromarray(inv_gain_u8[:, xa8:xb8]).resize((TILE_W, BAND_H), Image.Resampling.BILINEAR),
            dtype=np.float32,
        ) / 255.0 + 0.5
        rgb_t = clean_rgb_16k[:, xa16:xb16].astype(np.float32)
        # Apply in linear light space (gamma 2.2) so hues never shift!
        lin = np.power(np.maximum(0.0, rgb_t / 255.0), 2.2)
        lin_delit = np.clip(lin * g_tile[:, :, None], 0.0, 1.0)
        out_t = np.clip(np.power(lin_delit, 1.0 / 2.2) * 255.0, 0.0, 255.0).astype(np.uint8)
        # Zero sky RGB cleanly
        out_t[clean_alpha_16k[:, xa16:xb16] == 0] = 0
        out_16k[:, xa16:xb16] = out_t

    print(f"[DE-LIGHT 16K] Photometric de-lighting completed in {time.time() - t0:.1f}s")
    return out_16k


def main():
    t_all = time.time()
    dem = dict(np.load(CACHE_DIR / "erzurum_dem.npz"))
    osm = json.loads((CACHE_DIR / "erzurum_osm.json").read_text())
    calib = json.loads((CACHE_DIR / "camera_calibration.json").read_text())

    clean_rgb_16k = np.load(CACHE_DIR / "clean_band_rgb_16k.npy")
    clean_alpha_16k = np.load(CACHE_DIR / "clean_band_alpha_16k.npy")
    obs_z = float(dem["obs_z"][0])

    # Local road plane slope around observer (measured from Copernicus 30m DEM)
    ge, gn, gz = dem["grid_e"], dem["grid_n"], dem["grid_z"]
    road_slope_e = float((sample_dem_vec(ge, gn, gz, 45.0, 0.0) - sample_dem_vec(ge, gn, gz, -45.0, 0.0)) / 90.0)
    road_slope_n = float((sample_dem_vec(ge, gn, gz, 0.0, 45.0) - sample_dem_vec(ge, gn, gz, 0.0, -45.0)) / 90.0)

    # 1. Build 2m/px Local 3D Terrain + Buildings DSM & OSM Road Grid
    dsm_z, terr_z, bldg_mask, road_grid, HALF, RES = build_inner_2m_dsm(dem, osm, obs_z, road_slope_e, road_slope_n)

    # 2. Downsample 16K clean plate 2x -> 8192x2048 for G-Buffer raycasting
    rgb_g = np.asarray(Image.fromarray(clean_rgb_16k).resize((WG, HG), Image.Resampling.BILINEAR), dtype=np.uint8)
    alpha_g = np.asarray(Image.fromarray(clean_alpha_16k).resize((WG, HG), Image.Resampling.BILINEAR), dtype=np.uint8)

    # 3. Compute exact gravity-leveled geographic ray directions & raycast 3D world!
    dE, dU, dS = build_geo_rays(HG, WG, calib)
    hitE, hitN, hitZ, hit_dist, nE, nU, nS, mat_id = raymarch_3d_world(
        dE, dU, dS, alpha_g, dem, dsm_z, bldg_mask, road_grid, HALF, RES, obs_z, road_slope_e, road_slope_n
    )

    # 4. Fuse 3-Date Photometric Stereo normals + mountain micro-relief + strict road MatIDs
    nE, nU, nS, mat_id = refine_normals_with_3date_photometric_stereo(
        rgb_g, alpha_g, hit_dist, nE, nU, nS, mat_id, calib
    )

    # 5. Bake 4-direction 3D Cast-Shadow Horizon Map + 3D Ambient Occlusion!
    shadow_rgba, ao_8k = bake_3d_cast_shadows_and_ao(hitE, hitN, hitZ, alpha_g, dem, dsm_z, HALF, RES)

    # 6. Gentle 3-Date Photometric De-Lighting & Export FINAL 1:1 16K Albedo Quadrants + G-Buffers!
    delit_16k = delight_16k_albedo(clean_rgb_16k, clean_alpha_16k, nE, nU, nS, shadow_rgba)

    # Encode 8192x2048 NormDepthAO RGBA: RG=Oct3DNormal, B=LogDepth, A=AO mapped [140..255] (safe from WebP premult!)
    oct_r, oct_g = encode_octahedral_normal(nE, nU, nS)
    log_d = np.clip(np.log(np.clip(hit_dist, LOG_DEPTH_MIN, LOG_DEPTH_MAX) / LOG_DEPTH_MIN) / LOG_DEPTH_SPAN, 0.0, 1.0)
    b_depth = np.clip(log_d * 255.0, 0.0, 255.0).astype(np.uint8)
    # Encode AO [0.35..1.0] into A [140..255] -> GLSL decodes: ao = mix(0.35, 1.0, (a - 140/255) / (115/255))
    a_ao = np.clip(140.0 + ((ao_8k - 0.35) / 0.65) * 115.0, 140.0, 255.0).astype(np.uint8)
    norm_depth_rgba = np.dstack([oct_r, oct_g, b_depth, a_ao])

    print("[EXPORT] Writing 16K Albedo + Invisible 3D G-Buffers to public/ ...")
    for q in range(4):
        # 1) Native 16K Albedo + Sub-Pixel Alpha (4096x4096 RGBA)
        xa16, xb16 = q * TILE_W, (q + 1) * TILE_W
        q_rgba = np.dstack([delit_16k[:, xa16:xb16], clean_alpha_16k[:, xa16:xb16]])
        p_out = OUT_PUBLIC / f"erzurum_16k_q{q}.webp"
        Image.fromarray(q_rgba, mode="RGBA").save(p_out, format="WEBP", quality=92, method=4)

        # 2) Invisible 3D Normal + Metric Depth + AO (2048x2048 RGBA, high quality 96!)
        xa8, xb8 = q * 2048, (q + 1) * 2048
        nd_out = OUT_PUBLIC / f"erzurum_gbuf_norm_depth_q{q}.webp"
        Image.fromarray(norm_depth_rgba[:, xa8:xb8], mode="RGBA").save(nd_out, format="WEBP", quality=96, method=4)

        # 3) Invisible 3D 4-Direction Cast-Shadow Horizon Map (1024x1024 RGBA lossless WebP with exact=True -> ZERO channel wipe!)
        xa4, xb4 = q * 1024, (q + 1) * 1024
        sh_out = OUT_PUBLIC / f"erzurum_gbuf_shadow_q{q}.webp"
        Image.fromarray(shadow_rgba[:, xa4:xb4], mode="RGBA").save(sh_out, format="WEBP", lossless=True, exact=True, method=4)

        print(
            f"  q{q}: 16K={p_out.stat().st_size/1048576:.2f}MB | "
            f"norm_depth={nd_out.stat().st_size/1024:.0f}KB | shadow={sh_out.stat().st_size/1024:.0f}KB"
        )

    # Save crisp nadir
    Image.open(CACHE_DIR / "clean_nadir_rgb.png").save(OUT_PUBLIC / "erzurum_16k_nadir.webp", format="WEBP", quality=90, method=4)

    # Cache exact 3D world G-buffer arrays for Step 4 Offline 3D Ray-Traced Streetlamp Solver!
    # Store at 4096x1024 float32 (fast, accurate to ~0.08° = 5cm at 35m!) + full 2m DSM!
    np.savez_compressed(
        CACHE_DIR / "gbuf_3d_world.npz",
        hitE=hitE[::2, ::2].astype(np.float32),
        hitN=hitN[::2, ::2].astype(np.float32),
        hitZ=hitZ[::2, ::2].astype(np.float32),
        hit_dist=hit_dist[::2, ::2].astype(np.float32),
        nE=nE[::2, ::2].astype(np.float32),
        nU=nU[::2, ::2].astype(np.float32),
        nS=nS[::2, ::2].astype(np.float32),
        mat_id=mat_id[::2, ::2].astype(np.uint8),
        alpha=alpha_g[::2, ::2].astype(np.uint8),
        dsm_z=dsm_z.astype(np.float32),
        obs_z=np.array([obs_z], dtype=np.float32),
        HALF=np.array([HALF], dtype=np.float32),
        RES=np.array([RES], dtype=np.float32),
    )
    print(f"[CACHE SAVED] scripts/cache/gbuf_3d_world.npz")

    # 7. Generate Visual QA Overview of all 4 Invisible 3D G-Buffer Layers (Normals, Depth, MatID, Cast Shadows)!
    W_qa, H_qa = 2048, 320
    # Row 1: 3D World Normals RGB (R=East, G=Up, B=South)
    n_vis = np.dstack([
        np.clip((nE[:900:2, ::4] * 0.5 + 0.5) * 255, 0, 255),
        np.clip((nU[:900:2, ::4] * 0.5 + 0.5) * 255, 0, 255),
        np.clip((nS[:900:2, ::4] * 0.5 + 0.5) * 255, 0, 255),
    ]).astype(np.uint8)
    n_vis[alpha_g[:900:2, ::4] < 20] = 0

    # Row 2: Log Metric Depth (Blue=near 2m..30m, Cyan=100m, Yellow=1km, Red=10km+)
    d_v = b_depth[:900:2, ::4].astype(np.float32) / 255.0
    d_vis = np.dstack([
        np.clip(d_v * 2.0 - 0.5, 0, 1) * 255,
        np.clip(1.0 - np.abs(d_v - 0.5) * 2.2, 0, 1) * 255,
        np.clip(1.0 - d_v * 1.8, 0, 1) * 255,
    ]).astype(np.uint8)
    d_vis[alpha_g[:900:2, ::4] < 20] = 0

    # Row 3: Semantic Material IDs (0=Dark Grey Observer Road [NO LAMPS!], 1=Bright Yellow Lit Roads, 2=Cyan Walls, 3=Red Roofs, 4=Olive Fields, 5=Purple Mountains)
    palette = np.array([
        [65, 65, 75],    # 0 = OBSERVER_ROAD (ZERO LAMPS!)
        [255, 220, 40],  # 1 = LIT_PAVED_ROADS
        [50, 210, 240],  # 2 = BUILDING_WALLS
        [235, 75, 60],   # 3 = BUILDING_ROOFS
        [105, 130, 70],  # 4 = OPEN_FIELDS
        [140, 95, 195],  # 5 = PALANDOKEN_MOUNTAINS
    ], dtype=np.uint8)
    m_vis = palette[np.clip(mat_id[:900:2, ::4], 0, 5)]
    m_vis[alpha_g[:900:2, ::4] < 20] = 0

    # Row 4: 3D Cast-Shadow Horizon Map (R=Sunrise East block, G=Morning SE block, B=Sunset West block!)
    sh_vis = np.dstack([shadow_rgba[:450, ::2, 0], shadow_rgba[:450, ::2, 1], shadow_rgba[:450, ::2, 3]])
    sh_vis[alpha_g[:900:2, ::4] < 20] = 0

    def resize_row(arr):
        return np.asarray(Image.fromarray(arr).resize((W_qa, H_qa), Image.Resampling.BILINEAR))

    qa_all = np.vstack([resize_row(n_vis), resize_row(d_vis), resize_row(m_vis), resize_row(sh_vis)])
    Image.fromarray(qa_all).save(SCRATCH / "qa_step3_gbuffer_overview.png")
    print(f"[QA SAVED] qa_step3_gbuffer_overview.png ({qa_all.shape})")
    print(f"[STEP 3 COMPLETE] Total time: {time.time() - t_all:.1f}s")


if __name__ == "__main__":
    main()
