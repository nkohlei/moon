"""
STEP 1 — Real Geodetic 3D Terrain (ESA Copernicus GLO-30 30m Satellite DEM) & OSM 3D City/Road Fetcher
Observer: Erzurum Neighborhood (39.88003023° N, 41.27977908° E)

Caches (in gitignored scripts/cache/):
  - scripts/cache/Copernicus_DSM_N39E041.tif  (Official ESA 30m float32 radar DEM for entire Erzurum region)
  - scripts/cache/erzurum_dem.npz             (Local ENU 32km x 32km true 30m float32 elevation grid!)
  - scripts/cache/erzurum_osm.json            (1,161+ real OSM buildings, roads, ski pistes, hotels, mosques)
  - scripts/cache/camera_calibration.json     (Sub-degree yaw/pitch/roll calibration locked to real DEM peaks)

Outputs visual QA overlay:
  - scratch/qa_step1_dem_osm_overlay.png      (3D DEM skyline + OSM 3D buildings overlaid on 16K panorama)
"""

import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None

REPO = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main")
CACHE_DIR = REPO / "scripts" / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")
SCRATCH.mkdir(parents=True, exist_ok=True)

RAW1 = REPO / "raw_panoramas" / "sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg"
RAW3 = REPO / "raw_panoramas" / "sv360-IJf9Vw5l6GsaKKcAvJ4EmQ-20261228-165254.jpg"

COPERNICUS_URL = (
    "https://copernicus-dem-30m.s3.eu-central-1.amazonaws.com/"
    "Copernicus_DSM_COG_10_N39_00_E041_00_DEM/"
    "Copernicus_DSM_COG_10_N39_00_E041_00_DEM.tif"
)

# Exact observer GPS coordinate
OBS_LAT = 39.88003023
OBS_LON = 41.27977908
OBS_EYE_H = 2.45  # Street View roof camera height above road surface (m)

# WGS-84 exact local metric scale at 39.88003° N
M_PER_DEG_LAT = 111033.2
M_PER_DEG_LON = 111319.5 * math.cos(math.radians(OBS_LAT))  # 85426.3 m/deg
R_EARTH_EFF = 6371000.0 * (7.0 / 6.0)  # Terrestrial optical refraction effective radius


def ll_to_en(lat, lon):
    east = (lon - OBS_LON) * M_PER_DEG_LON
    north = (lat - OBS_LAT) * M_PER_DEG_LAT
    return east, north


def fetch_or_load_dem():
    dem_npz = CACHE_DIR / "erzurum_dem.npz"
    if dem_npz.exists():
        print(f"[CACHE HIT] Loading Copernicus 30m DEM from {dem_npz}")
        return dict(np.load(dem_npz))

    tif_path = CACHE_DIR / "Copernicus_DSM_N39E041.tif"
    if not tif_path.exists():
        print("[STEP 1A] Downloading official ESA Copernicus GLO-30 (30m) satellite DEM tile N39E041 (~39 MB)...")
        t0 = time.time()
        req = urllib.request.Request(COPERNICUS_URL, headers={"User-Agent": "Erzurum3DDigitalTwin/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r, open(tif_path, "wb") as f:
            total = 0
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
                total += len(chunk)
        print(f"[DEM OK] Downloaded {total / (1024*1024):.1f} MB in {time.time() - t0:.1f}s")

    im = Image.open(tif_path)
    # Read exact GeoTIFF georeferencing tags (ModelPixelScaleTag=33550, ModelTiepointTag=33922)
    tags = im.tag_v2
    scale = tags.get(33550, (1.0 / im.width, 1.0 / im.height, 0.0))
    tie = tags.get(33922, (0.0, 0.0, 0.0, 41.0, 40.0, 0.0))
    dx_deg = float(scale[0])
    dy_deg = float(scale[1])
    lon_origin = float(tie[3]) - float(tie[0]) * dx_deg
    lat_origin = float(tie[4]) + float(tie[1]) * dy_deg
    print(f"[GeoTIFF] size={im.size}, mode={im.mode}, origin=({lon_origin:.6f}E, {lat_origin:.6f}N), step=({dx_deg*3600:.2f}\", {dy_deg*3600:.2f}\")")

    arr = np.array(im, dtype=np.float32)  # shape (H, W), row 0 = northmost lat_origin

    # Extract generous +-18 km East-West and +-16 km North-South (covers ALL Palandoken & Erzurum plain!)
    # Note: lat_origin is 40.0°N, OBS_LAT is 39.88°N -> ~13.3 km north available inside N39E041 tile!
    dlat_n = 13.0 / (M_PER_DEG_LAT / 1000.0)   # 13 km North (stays cleanly inside N39E041 <= 40.0°N)
    dlat_s = 18.0 / (M_PER_DEG_LAT / 1000.0)   # 18 km South (full Palandoken range!)
    dlon_w = 18.0 / (M_PER_DEG_LON / 1000.0)   # 18 km West
    dlon_e = 18.0 / (M_PER_DEG_LON / 1000.0)   # 18 km East

    r0 = max(0, int(math.floor((lat_origin - (OBS_LAT + dlat_n)) / dy_deg)))
    r1 = min(arr.shape[0] - 1, int(math.ceil((lat_origin - (OBS_LAT - dlat_s)) / dy_deg)))
    c0 = max(0, int(math.floor(((OBS_LON - dlon_w) - lon_origin) / dx_deg)))
    c1 = min(arr.shape[1] - 1, int(math.ceil(((OBS_LON + dlon_e) - lon_origin) / dx_deg)))

    # Flip rows so north_m is strictly increasing (index 0 = southmost, index -1 = northmost)
    sub_z = arr[r0:r1 + 1, c0:c1 + 1][::-1, :].copy()
    lons = lon_origin + np.arange(c0, c1 + 1, dtype=np.float64) * dx_deg
    lats = (lat_origin - np.arange(r0, r1 + 1, dtype=np.float64) * dy_deg)[::-1]

    grid_e = ((lons - OBS_LON) * M_PER_DEG_LON).astype(np.float32)
    grid_n = ((lats - OBS_LAT) * M_PER_DEG_LAT).astype(np.float32)

    # Bilinear sample exact observer elevation
    obs_z = float(sample_bilinear(grid_e, grid_n, sub_z, np.array([0.0]), np.array([0.0]))[0])
    print(f"[DEM 30m] Extracted {sub_z.shape[1]}x{sub_z.shape[0]} grid ({grid_e[0]/1000:.1f}..{grid_e[-1]/1000:.1f}km E, {grid_n[0]/1000:.1f}..{grid_n[-1]/1000:.1f}km N)")
    print(f"[DEM 30m] Observer ground = {obs_z:.2f} m | min = {sub_z.min():.1f} m | max (Palandoken) = {sub_z.max():.1f} m")

    np.savez_compressed(
        dem_npz,
        obs_z=np.array([obs_z], dtype=np.float32),
        grid_e=grid_e,
        grid_n=grid_n,
        grid_z=sub_z,
    )
    print(f"[SAVED] {dem_npz}")
    return dict(np.load(dem_npz))


def sample_bilinear(grid_e, grid_n, grid_z, e, n):
    """Vectorized bilinear interpolation of elevation grid_z[ny, nx] at arrays (e, n)."""
    e = np.asarray(e, dtype=np.float32)
    n = np.asarray(n, dtype=np.float32)
    e0, e1 = float(grid_e[0]), float(grid_e[-1])
    n0, n1 = float(grid_n[0]), float(grid_n[-1])
    ny, nx = grid_z.shape
    u = (e - e0) / (e1 - e0) * (nx - 1)
    v = (n - n0) / (n1 - n0) * (ny - 1)
    inside = (u >= 0.0) & (u <= nx - 1.0001) & (v >= 0.0) & (v <= ny - 1.0001)
    u_c = np.clip(u, 0.0, nx - 1.0001)
    v_c = np.clip(v, 0.0, ny - 1.0001)
    ix = u_c.astype(np.int32)
    iy = v_c.astype(np.int32)
    fx = u_c - ix
    fy = v_c - iy
    z00 = grid_z[iy, ix]
    z10 = grid_z[iy, ix + 1]
    z01 = grid_z[iy + 1, ix]
    z11 = grid_z[iy + 1, ix + 1]
    val = z00 * (1 - fx) * (1 - fy) + z10 * fx * (1 - fy) + z01 * (1 - fx) * fy + z11 * fx * fy
    return np.where(inside, val, np.nan)


def fetch_or_load_osm():
    osm_path = CACHE_DIR / "erzurum_osm.json"
    if osm_path.exists():
        print(f"[CACHE HIT] Loading OSM data from {osm_path}")
        with open(osm_path, "r", encoding="utf-8") as f:
            return json.load(f)

    print("[STEP 1B] Fetching real OSM buildings, roads, hotels, mosques & ski pistes around Erzurum...")
    query = f"""
    [out:json][timeout:60];
    (
      way["building"](around:2400,{OBS_LAT},{OBS_LON});
      relation["building"](around:2400,{OBS_LAT},{OBS_LON});
      way["highway"](around:3000,{OBS_LAT},{OBS_LON});
      way["piste:type"](around:6000,{OBS_LAT},{OBS_LON});
      way["aerialway"](around:6000,{OBS_LAT},{OBS_LON});
      way["tourism"~"hotel|resort|chalet"](around:5500,{OBS_LAT},{OBS_LON});
      node["tourism"~"hotel|resort"](around:5500,{OBS_LAT},{OBS_LON});
      way["amenity"="place_of_worship"](around:3000,{OBS_LAT},{OBS_LON});
      node["amenity"="place_of_worship"](around:3000,{OBS_LAT},{OBS_LON});
    );
    out body;
    >;
    out skel qt;
    """
    endpoints = [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
    ]
    raw_data = None
    for ep in endpoints:
        try:
            body = urllib.parse.urlencode({"data": query}).encode("utf-8")
            req = urllib.request.Request(ep, data=body, headers={"User-Agent": "Erzurum3DDigitalTwin/1.0"})
            with urllib.request.urlopen(req, timeout=75) as r:
                raw_data = json.loads(r.read().decode("utf-8"))
            print(f"[OSM OK] {ep} returned {len(raw_data.get('elements', []))} raw elements")
            break
        except Exception as ex:
            print(f"[OSM RETRY] {ep}: {ex}")

    if raw_data is None:
        raise RuntimeError("Failed to fetch OSM Overpass data from all endpoints.")

    nodes = {}
    for el in raw_data["elements"]:
        if el["type"] == "node":
            e, n = ll_to_en(el["lat"], el["lon"])
            nodes[el["id"]] = (round(e, 2), round(n, 2))

    buildings = []
    roads = []
    pistes = []
    landmarks = []

    for el in raw_data["elements"]:
        tags = el.get("tags", {})
        if not tags:
            continue

        if el["type"] == "node":
            if tags.get("tourism") in ("hotel", "resort") or tags.get("amenity") == "place_of_worship":
                e, n = ll_to_en(el["lat"], el["lon"])
                landmarks.append({
                    "id": el["id"],
                    "kind": tags.get("tourism") or tags.get("amenity"),
                    "name": tags.get("name", ""),
                    "e": round(e, 2),
                    "n": round(n, 2),
                })
            continue

        if el["type"] == "way":
            pts = [nodes[nid] for nid in el.get("nodes", []) if nid in nodes]
            if len(pts) < 2:
                continue

            if "building" in tags and len(pts) >= 3:
                h_m = None
                if "height" in tags:
                    try:
                        h_m = float(str(tags["height"]).replace("m", "").strip())
                    except Exception:
                        pass
                if h_m is None and "building:levels" in tags:
                    try:
                        h_m = float(tags["building:levels"]) * 3.15 + 1.8
                    except Exception:
                        pass
                if h_m is None:
                    btype = tags.get("building", "yes")
                    if btype in ("apartments", "residential"):
                        h_m = 16.5
                    elif btype in ("hotel",):
                        h_m = 24.0
                    elif btype in ("mosque",):
                        h_m = 18.0
                    elif btype in ("house", "detached", "villa"):
                        h_m = 8.2
                    elif btype in ("shed", "garage", "hut", "kiosk"):
                        h_m = 3.8
                    else:
                        xs = [p[0] for p in pts]
                        ys = [p[1] for p in pts]
                        area_box = (max(xs) - min(xs)) * (max(ys) - min(ys))
                        if area_box > 320:
                            h_m = 16.5
                        elif area_box > 120:
                            h_m = 10.5
                        else:
                            h_m = 6.5

                cx = sum(p[0] for p in pts) / len(pts)
                cy = sum(p[1] for p in pts) / len(pts)
                dist = math.hypot(cx, cy)
                az = (math.degrees(math.atan2(cx, cy)) + 360.0) % 360.0
                buildings.append({
                    "id": el["id"],
                    "type": tags.get("building", "yes"),
                    "name": tags.get("name", ""),
                    "levels": tags.get("building:levels", ""),
                    "height": round(h_m, 2),
                    "cx": round(cx, 2),
                    "cy": round(cy, 2),
                    "dist": round(dist, 1),
                    "az": round(az, 2),
                    "pts": pts,
                    "is_mosque": tags.get("amenity") == "place_of_worship" or tags.get("building") == "mosque",
                    "is_hotel": tags.get("tourism") in ("hotel", "resort") or tags.get("building") == "hotel",
                })

            if "highway" in tags:
                roads.append({
                    "id": el["id"],
                    "highway": tags.get("highway", ""),
                    "name": tags.get("name", ""),
                    "lit": tags.get("lit", ""),
                    "pts": pts,
                })

            if "piste:type" in tags or "aerialway" in tags:
                pistes.append({
                    "id": el["id"],
                    "kind": tags.get("piste:type") or tags.get("aerialway"),
                    "name": tags.get("name", ""),
                    "pts": pts,
                })

    out = {
        "observer": {"lat": OBS_LAT, "lon": OBS_LON},
        "buildings": buildings,
        "roads": roads,
        "pistes": pistes,
        "landmarks": landmarks,
    }
    with open(osm_path, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"[SAVED] {osm_path}: {len(buildings)} buildings, {len(roads)} roads, {len(pistes)} pistes, {len(landmarks)} landmarks")
    return out


def calibrate_and_overlay(dem, osm):
    """
    Computes exact 360° 30m DEM skyline, locks exact camera (yaw, pitch, roll) against real
    Palandoken mountain silhouette on glare-free RAW3 (110°-225°), and saves visual QA overlay!
    """
    obs_z = float(dem["obs_z"][0])
    eye_z = obs_z + OBS_EYE_H
    ge, gn, gz_arr = dem["grid_e"], dem["grid_n"], dem["grid_z"]

    # Trace 3600 azimuth rays (0.1° resolution!) from 20m out to 17.5km across true 30m Copernicus DEM!
    n_az = 3600
    az_deg = np.linspace(0.0, 360.0, n_az, endpoint=False)
    az_rad = np.radians(az_deg)
    dists = np.concatenate([
        np.linspace(20.0, 1000.0, 140),
        np.linspace(1025.0, 6000.0, 260),
        np.linspace(6050.0, 17500.0, 240),
    ]).astype(np.float32)

    E = np.sin(az_rad)[:, None] * dists[None, :]
    N = np.cos(az_rad)[:, None] * dists[None, :]
    Z = sample_bilinear(ge, gn, gz_arr, E, N)
    dz = (Z - eye_z) - (dists[None, :] ** 2) / (2.0 * R_EARTH_EFF)
    elev_deg_all = np.degrees(np.arctan2(dz, dists[None, :]))
    dem_horizon_deg = np.nanmax(elev_deg_all, axis=1)
    dem_horizon_dist = dists[np.nanargmax(elev_deg_all, axis=1)]

    # Load 4K North-aligned RAW1 + glare-free RAW3 for precision yaw/pitch/roll calibration!
    W4, H4 = 4096, 2048
    NORTH_X_4K = int(round((1272.0 / 2000.0) * W4))
    im1 = Image.open(RAW1).resize((W4, H4), Image.Resampling.BILINEAR)
    arr1 = np.roll(np.asarray(im1), -NORTH_X_4K, axis=1)

    im3 = Image.open(RAW3).resize((W4, H4), Image.Resampling.BILINEAR)
    arr3 = np.roll(np.roll(np.asarray(im3), 1808, axis=1), -NORTH_X_4K, axis=1)

    # Extract glare-free mountain ridge on RAW3 across BOTH East (104°-124°) AND Palandoken (138°-220°)!
    # In RAW3 (late afternoon Sun at 281°), ALL eastern & southern mountains are high-contrast dark against sky!
    y_top4 = int((90.0 - 15.0) / 180.0 * H4)
    y_bot4 = int((90.0 + 3.0) / 180.0 * H4)
    sub3_full = arr3[y_top4:y_bot4, :].astype(np.float32)
    luma3_full = 0.299 * sub3_full[:, :, 0] + 0.587 * sub3_full[:, :, 1] + 0.114 * sub3_full[:, :, 2]

    # Sample clean mountain-only azimuth arcs (strictly above rooftops!)
    sample_azs = []
    sample_els = []
    for az_start, az_end in [(106.0, 124.0), (138.0, 218.0)]:
        x0 = int(az_start / 360.0 * W4)
        x1 = int(az_end / 360.0 * W4)
        l3 = luma3_full[:, x0:x1]
        grad3 = l3[:-4, :] - l3[4:, :]
        ridge_y_rel = np.argmax(grad3, axis=0) + 2.0
        els = 90.0 - ((y_top4 + ridge_y_rel) / H4) * 180.0
        azs = (np.arange(x0, x1) / float(W4)) * 360.0
        sample_azs.append(azs)
        sample_els.append(els)
    photo_az_deg = np.concatenate(sample_azs)
    photo_elev_deg = np.concatenate(sample_els)

    # Solve exact IMU-leveled (yaw_offset, pitch_offset) + strongly regularized tiny tilt (<= 0.5°)
    best_err = 1e9
    best_params = (0.0, 0.0, 0.0, 0.0)
    ang = np.radians(photo_az_deg)
    A = np.column_stack([np.ones_like(ang), np.cos(ang), np.sin(ang)])
    # Ridge regularization penalty on tilt terms so Street View IMU level is respected
    reg = np.diag([0.0, 120.0, 120.0])
    for dyaw in np.linspace(-3.5, 3.5, 141):
        dem_interp = np.interp((photo_az_deg + dyaw) % 360.0, az_deg, dem_horizon_deg)
        diff = photo_elev_deg - dem_interp
        w = np.ones_like(diff)
        c = np.zeros(3)
        for _ in range(5):
            AtW = A.T * w[None, :]
            c = np.linalg.solve(AtW @ A + reg, AtW @ diff)
            res = diff - A @ c
            mad = max(0.04, float(np.median(np.abs(res))))
            w = 1.0 / (1.0 + (res / (1.8 * mad)) ** 2)
        res = diff - A @ c
        err = float(np.median(np.abs(res)))
        if err < best_err:
            best_err = err
            best_params = (float(dyaw), float(c[0]), float(c[1]), float(c[2]))

    best_yaw, best_pitch, tilt_c, tilt_s = best_params
    print(f"[CALIBRATION 30m Copernicus DEM -> 16K Photo]")
    print(f"  yaw_offset_deg   = {best_yaw:+.3f}° (16K dx = {best_yaw/360.0*16384:+.1f} px)")
    print(f"  pitch_offset_deg = {best_pitch:+.3f}°")
    print(f"  camera_tilt      = cos:{tilt_c:+.3f}°, sin:{tilt_s:+.3f}°")
    print(f"  MEDIAN RIDGE ERR = {best_err:.4f}° ({best_err/180.0*8192:.2f} px at 16K!!)")

    calib = {
        "obs_lat": OBS_LAT,
        "obs_lon": OBS_LON,
        "obs_z_ground": round(obs_z, 3),
        "obs_eye_h": OBS_EYE_H,
        "yaw_offset_deg": round(best_yaw, 5),
        "pitch_offset_deg": round(best_pitch, 5),
        "tilt_cos_deg": round(tilt_c, 5),
        "tilt_sin_deg": round(tilt_s, 5),
        "median_ridge_err_deg": round(best_err, 5),
        "dem_horizon_az_deg": [round(float(x), 2) for x in az_deg],
        "dem_horizon_elev_deg": [round(float(x), 3) for x in dem_horizon_deg],
        "dem_horizon_dist_m": [round(float(x), 1) for x in dem_horizon_dist],
    }
    calib_path = CACHE_DIR / "camera_calibration.json"
    with open(calib_path, "w", encoding="utf-8") as f:
        json.dump(calib, f)
    print(f"[SAVED] {calib_path}")

    # Visual QA Overlay (+15° down to -12°)
    y0_ov = int((90.0 - 15.0) / 180.0 * H4)
    y1_ov = int((90.0 + 12.0) / 180.0 * H4)
    canvas = Image.fromarray(arr1[y0_ov:y1_ov].copy(), mode="RGB")
    draw = ImageDraw.Draw(canvas)

    def geo_to_photo_xy(az_d, el_d):
        photo_az = (az_d - best_yaw) % 360.0
        rad = math.radians(photo_az)
        el_corr = el_d + best_pitch + tilt_c * math.cos(rad) + tilt_s * math.sin(rad)
        x = (photo_az / 360.0) * W4
        y = ((90.0 - el_corr) / 180.0 * H4) - y0_ov
        return x, y

    # Draw OSM 3D buildings within 2.0 km (and all hotels/mosques)
    for b in osm["buildings"]:
        if b["dist"] > 2000.0 and not b["is_hotel"] and not b["is_mosque"]:
            continue
        gz_val = float(sample_bilinear(ge, gn, gz_arr, np.array([b["cx"]]), np.array([b["cy"]]))[0])
        if not math.isfinite(gz_val):
            continue
        top_z = gz_val + b["height"]
        roof_xy, base_xy = [], []
        for pe, pn in b["pts"]:
            d = max(3.0, math.hypot(pe, pn))
            az = (math.degrees(math.atan2(pe, pn)) + 360.0) % 360.0
            el_top = math.degrees(math.atan2((top_z - eye_z) - (d * d) / (2.0 * R_EARTH_EFF), d))
            el_bot = math.degrees(math.atan2((gz_val - eye_z) - (d * d) / (2.0 * R_EARTH_EFF), d))
            roof_xy.append(geo_to_photo_xy(az, el_top))
            base_xy.append(geo_to_photo_xy(az, el_bot))
        xs_r = [p[0] for p in roof_xy]
        if max(xs_r) - min(xs_r) > W4 * 0.5:
            continue
        col = (255, 220, 40) if (b["is_hotel"] or b["is_mosque"]) else ((0, 245, 255) if b["dist"] < 350 else (50, 170, 215))
        for i in range(len(roof_xy) - 1):
            draw.line([roof_xy[i], roof_xy[i + 1]], fill=col, width=1)
            if b["dist"] < 260:
                draw.line([roof_xy[i], base_xy[i]], fill=(0, 175, 195), width=1)

    # Draw exact 30m DEM horizon ridge in lime green!
    pts_ridge = [geo_to_photo_xy(az_deg[i], dem_horizon_deg[i]) for i in range(0, n_az, 2)]
    for i in range(len(pts_ridge) - 1):
        if abs(pts_ridge[i + 1][0] - pts_ridge[i][0]) < W4 * 0.5:
            draw.line([pts_ridge[i], pts_ridge[i + 1]], fill=(60, 255, 80), width=2)

    for deg in range(0, 360, 10):
        x_t = (deg / 360.0) * W4
        draw.line([(x_t, 0), (x_t, 14)], fill=(255, 70, 70), width=1)
        draw.text((x_t + 2, 2), f"{deg}", fill=(255, 255, 120))

    half = W4 // 2
    ov_arr = np.asarray(canvas)
    stacked = np.vstack([ov_arr[:, :half], ov_arr[:, half:]])
    qa_path = SCRATCH / "qa_step1_dem_osm_overlay.png"
    Image.fromarray(stacked).save(qa_path)
    print(f"[QA SAVED] {qa_path} ({stacked.shape})")


if __name__ == "__main__":
    dem = fetch_or_load_dem()
    osm = fetch_or_load_osm()
    calibrate_and_overlay(dem, osm)
    print("[STEP 1 COMPLETE]")
