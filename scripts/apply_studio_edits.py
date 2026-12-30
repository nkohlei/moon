"""
ERZURUM 16K DIGITAL TWIN STUDIO — Native 16K Backend Asset Preparer & Baker!

Modes:
  1) `python scripts/apply_studio_edits.py --prepare`
     Exports fast-loading Studio preview layers (cached in scripts/cache/studio/):
       - raw_q0..q3.jpg     : Native 4096x1200 uncropped RAW1 horizon quadrants (for live 1:1 Restore brush!)
       - base_q0..q3.webp   : Current clean 4096x1200 bus-removed horizon quadrants (RGBA with current cutout!)
       - mat_preview.png    : 4096x300 colorized 3D Material ID map (Walls/Roofs/LitRoads/ObserverRoad/Mountains)
       - Initialized studio/project.json if not yet created (seeded with verified pole catalog!)

  2) `python scripts/apply_studio_edits.py --bake fast`  (~8-14 seconds!)
     Applies ALL user Studio edits from studio/project.json directly at NATIVE 16K (16384x8192):
       - Alpha Cutout & Restore strokes/polygons (restoring straight from uncropped native 16K RAW1!)
       - 16K Clone Stamp touch-up strokes
       - Crisp rectangular architectural windows (with PVC mullions & night-schedule persistence)
       - 3D Ray-Traced Streetlamps (inverse-square falloff, downward IES cone, 3D building DSM occlusion,
         height-attenuated lower-wall building spill, and ZERO direct glare on MatID=0 observer road!)
     Exports directly into public/erzurum_16k_q0..q3.webp, public/erzurum_lights_q0..q3.webp,
     public/erzurum_street_q0..q3.webp, updates public/erzurum_horizon_profile.json &
     public/erzurum_studio_ver.json so refreshing the telescope shows changes IMMEDIATELY!

  3) `python scripts/apply_studio_edits.py --bake full3d` (~2.5 min)
     First applies all 16K cutout/clone/MatID overrides into clean_band_rgb_16k.npy / alpha,
     re-runs full 3D G-Buffer + 8-azimuth shadow baking, then applies all Studio windows & streetlamps!
"""

import argparse
import json
import math
import sys
import time
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None

REPO = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main")
CACHE_DIR = REPO / "scripts" / "cache"
STUDIO_CACHE = CACHE_DIR / "studio"
STUDIO_DIR = REPO / "studio"
OUT_PUBLIC = REPO / "public"
RAW1_PATH = REPO / "raw_panoramas" / "sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg"

W16, H16 = 16384, 8192
Y_TOP = 3456
BAND_H = 4096
TILE_W = 4096
NORTH_X_16K = 10420
# Studio interactive horizon band height (covers y16k = 3456 .. 4656 -> +14° down to -12.3°, 100% of skyline/buildings/roads!)
STUDIO_H = 1200

WINDOW_COLORS = {
    "tungsten":   np.array([1.00, 0.72, 0.34], dtype=np.float32),
    "warm_led":   np.array([1.00, 0.85, 0.56], dtype=np.float32),
    "soft_white": np.array([0.96, 0.93, 0.85], dtype=np.float32),
    "tv_cool":    np.array([0.70, 0.84, 1.00], dtype=np.float32),
}

LAMP_COLORS = {
    "sodium": np.array([1.00, 0.62, 0.22], dtype=np.float32),
    "led":    np.array([0.96, 0.95, 0.88], dtype=np.float32),
    "mosque": np.array([1.00, 0.74, 0.32], dtype=np.float32),
}


def az_to_x16(az_deg: float) -> int:
    return int(round(((az_deg % 360.0) / 360.0) * W16)) % W16


def get_default_project() -> dict:
    """Seeds initial editable project with verified real streetlamp positions & clean user layers."""
    sys.path.insert(0, str(REPO / "scripts"))
    import build_3d_night_lighting as bnl

    lamps = []
    for idx, (name, h_az, h_y, b_az, b_y, h_m, col, inten, rad_m, cpow, draw_head) in enumerate(bnl.VERIFIED_STREETLAMPS):
        c_key = "led" if float(col[2]) > 0.7 else "sodium"
        lamps.append({
            "id": f"lamp_{idx+1}",
            "name": name,
            "headX": az_to_x16(h_az),
            "headY": int(h_y - Y_TOP),
            "groundX": az_to_x16(b_az),
            "groundY": int(b_y - Y_TOP),
            "lampHeightM": float(h_m),
            "color": c_key,
            "intensity": float(inten),
            "radiusM": float(rad_m),
            "conePow": float(cpow),
            "wallSpill": 0.34,
            "showHead": bool(draw_head),
        })

    return {
        "version": 1,
        "includeAutoWindows": True,
        "includeAutoStreets": True,
        "includePalandokenAutoLamps": True,
        "alphaStrokes": [],
        "cloneStrokes": [],
        "matPolys": [],
        "windows": [],
        "streetlamps": lamps,
    }


def load_raw1_top_band() -> np.ndarray:
    """Loads uncropped north-aligned 16K RAW1 horizon band [STUDIO_H, 16384, 3]."""
    cache_npy = STUDIO_CACHE / "raw1_top_16k.npy"
    if cache_npy.exists():
        return np.load(cache_npy)
    STUDIO_CACHE.mkdir(parents=True, exist_ok=True)
    print("[STUDIO PREPARE] Extracting native 16K uncropped RAW1 horizon strip...", flush=True)
    im = Image.open(RAW1_PATH).convert("RGB")
    arr = np.asarray(im, dtype=np.uint8)
    total_roll = (-NORTH_X_16K) % W16
    raw_top = np.roll(arr[Y_TOP:Y_TOP + STUDIO_H], total_roll, axis=1).copy()
    del arr
    np.save(cache_npy, raw_top)
    return raw_top


def prepare_studio_assets():
    """Generates fast-loading native 16K quadrant tiles & preview overlays for studio.html."""
    t0 = time.time()
    STUDIO_CACHE.mkdir(parents=True, exist_ok=True)
    STUDIO_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Native 16K uncropped RAW1 quadrants (4x 4096x1200 JPEG for instant Restore brush in browser!)
    raw_top = load_raw1_top_band()
    for q in range(4):
        xa, xb = q * TILE_W, (q + 1) * TILE_W
        p_raw = STUDIO_CACHE / f"raw_q{q}.jpg"
        if not p_raw.exists():
            Image.fromarray(raw_top[:, xa:xb], mode="RGB").save(p_raw, format="JPEG", quality=92)

    # 2. Current clean bus-removed base plate quadrants (4x 4096x1200 RGBA WebP)
    clean_rgb = np.load(CACHE_DIR / "clean_band_rgb_16k.npy")[:STUDIO_H]
    clean_alp = np.load(CACHE_DIR / "clean_band_alpha_16k.npy")[:STUDIO_H]
    for q in range(4):
        xa, xb = q * TILE_W, (q + 1) * TILE_W
        rgba = np.dstack([clean_rgb[:, xa:xb], clean_alp[:, xa:xb]])
        Image.fromarray(rgba, mode="RGBA").save(STUDIO_CACHE / f"base_q{q}.webp", format="WEBP", quality=92, method=3)

    # 3. Current 3D Material ID color overlay (4096 x 300 PNG) for Studio 3B Katman view
    gbuf = dict(np.load(CACHE_DIR / "gbuf_3d_world.npz"))
    mat4 = gbuf["mat_id"][:STUDIO_H // 4]
    alp4 = gbuf["alpha"][:STUDIO_H // 4]
    mat_colors = np.array([
        [70, 70, 82, 165],     # 0 = OBSERVER_ROAD (Karanlik Gozlemci Yolu)
        [250, 200, 40, 175],   # 1 = LIT_ROADS (Aydinlatmali Sokak)
        [48, 215, 245, 165],   # 2 = BUILDING_WALLS (Bina Duvari)
        [235, 72, 62, 175],    # 3 = BUILDING_ROOFS (Cati)
        [85, 155, 75, 120],    # 4 = OPEN_FIELDS / TREES
        [155, 105, 210, 145],  # 5 = PALANDOKEN_MOUNTAINS
    ], dtype=np.uint8)
    m_rgba = mat_colors[np.clip(mat4, 0, 5)]
    m_rgba[alp4 < 25, 3] = 0
    Image.fromarray(m_rgba, mode="RGBA").save(STUDIO_CACHE / "mat_preview.png")

    # 4. Export visible auto streetlamps (OSM + Palandöken) for Studio V3 live preview & import!
    sys.path.insert(0, str(REPO / "scripts"))
    import build_3d_night_lighting as bnl
    osm = json.loads((CACHE_DIR / "erzurum_osm.json").read_text())
    dem = dict(np.load(CACHE_DIR / "erzurum_dem.npz"))
    calib = json.loads((CACHE_DIR / "camera_calibration.json").read_text())
    bnl.export_auto_lamps_16k(osm, dem, calib, gbuf)

    # 5. Initialize studio/project.json if missing
    proj_path = STUDIO_DIR / "project.json"
    if not proj_path.exists():
        proj_path.write_text(json.dumps(get_default_project(), indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[STUDIO PREPARE] Initialized {proj_path}", flush=True)

    # 5. Ensure erzurum_studio_ver.json exists
    ver_path = OUT_PUBLIC / "erzurum_studio_ver.json"
    if not ver_path.exists():
        ver_path.write_text(json.dumps({"v": "v7"}), encoding="utf-8")

    print(f"[STUDIO PREPARE] Ready in {time.time() - t0:.1f}s!", flush=True)


def apply_alpha_and_clone_edits_16k(base_rgb: np.ndarray, base_alp: np.ndarray, project: dict):
    """Replays all user 16K cutout/restore strokes & clone-stamp strokes losslessly at 16384x4096."""
    rgb = base_rgb.copy()
    alp = base_alp.copy()
    alpha_strokes = project.get("alphaStrokes", [])
    clone_strokes = project.get("cloneStrokes", [])

    if alpha_strokes:
        raw_top = load_raw1_top_band()
        print(f"[STUDIO BAKE] Applying {len(alpha_strokes)} native 16K cutout/restore edits...", flush=True)
        alp_im = Image.fromarray(alp[:STUDIO_H], mode="L")
        restore_mask_im = Image.new("L", (W16, STUDIO_H), 0)

        for st in alpha_strokes:
            stype = st.get("type", "brush")
            mode = st.get("mode", "erase")  # 'erase' -> sky (0), 'restore' -> solid (255 + copy RAW1!)
            pts = [(float(p[0]), float(p[1])) for p in st.get("pts", [])]
            if not pts:
                continue
            rad = max(1.0, float(st.get("radius", 16.0)))
            soft = max(0.0, float(st.get("softness", 2.0)))

            # Compute tight bounding box for ultra-fast local feathering
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            pad = int(math.ceil(rad + soft * 3 + 6))
            x0 = max(0, int(math.floor(min(xs))) - pad)
            x1 = min(W16, int(math.ceil(max(xs))) + pad)
            y0 = max(0, int(math.floor(min(ys))) - pad)
            y1 = min(STUDIO_H, int(math.ceil(max(ys))) + pad)
            if x1 <= x0 or y1 <= y0:
                continue

            bw, bh = x1 - x0, y1 - y0
            loc = Image.new("L", (bw, bh), 0)
            dr = ImageDraw.Draw(loc)
            lpts = [(px - x0, py - y0) for px, py in pts]

            if stype == "poly" and len(lpts) >= 3:
                dr.polygon(lpts, fill=255)
            else:
                r_int = max(1, int(round(rad)))
                if len(lpts) == 1:
                    cx, cy = lpts[0]
                    dr.ellipse([cx - r_int, cy - r_int, cx + r_int, cy + r_int], fill=255)
                else:
                    dr.line(lpts, fill=255, width=r_int * 2, joint="curve")
                    for cx, cy in lpts:
                        dr.ellipse([cx - r_int, cy - r_int, cx + r_int, cy + r_int], fill=255)

            if soft > 0.3:
                loc = loc.filter(ImageFilter.GaussianBlur(radius=soft))
            m_f = np.asarray(loc, dtype=np.float32) / 255.0

            cur_a = np.asarray(alp_im.crop((x0, y0, x1, y1)), dtype=np.float32)
            if mode == "erase":
                new_a = cur_a * (1.0 - m_f)
            else:
                new_a = cur_a + (255.0 - cur_a) * m_f
                # Where alpha was low (< 240) and user restores, pull pristine original pixels from RAW1!
                prev_rm = np.asarray(restore_mask_im.crop((x0, y0, x1, y1)), dtype=np.float32) / 255.0
                need_raw = np.clip((245.0 - cur_a) / 60.0, 0.0, 1.0) * m_f
                new_rm = np.clip(np.maximum(prev_rm, need_raw), 0.0, 1.0)
                restore_mask_im.paste(Image.fromarray((new_rm * 255.0).astype(np.uint8), mode="L"), (x0, y0))

            alp_im.paste(Image.fromarray(np.clip(new_a, 0, 255).astype(np.uint8), mode="L"), (x0, y0))

        alp[:STUDIO_H] = np.asarray(alp_im, dtype=np.uint8)
        rm_f = (np.asarray(restore_mask_im, dtype=np.float32) / 255.0)[:, :, None]
        if rm_f.max() > 0.001:
            rgb[:STUDIO_H] = np.clip(
                rgb[:STUDIO_H].astype(np.float32) * (1.0 - rm_f) + raw_top.astype(np.float32) * rm_f,
                0, 255
            ).astype(np.uint8)

    if clone_strokes:
        print(f"[STUDIO BAKE] Applying {len(clone_strokes)} native 16K clone-stamp strokes...", flush=True)
        for st in clone_strokes:
            pts = [(float(p[0]), float(p[1])) for p in st.get("pts", [])]
            if not pts:
                continue
            dx = float(st.get("offsetX", 0.0))
            dy = float(st.get("offsetY", 0.0))
            rad = max(2.0, float(st.get("radius", 24.0)))
            soft = max(1.0, float(st.get("softness", rad * 0.4)))
            opac = float(np.clip(st.get("opacity", 1.0), 0.05, 1.0))

            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            pad = int(math.ceil(rad + soft * 2 + 4))
            x0 = max(0, int(math.floor(min(xs))) - pad)
            x1 = min(W16, int(math.ceil(max(xs))) + pad)
            y0 = max(0, int(math.floor(min(ys))) - pad)
            y1 = min(BAND_H, int(math.ceil(max(ys))) + pad)
            if x1 <= x0 or y1 <= y0:
                continue

            bw, bh = x1 - x0, y1 - y0
            loc = Image.new("L", (bw, bh), 0)
            dr = ImageDraw.Draw(loc)
            lpts = [(px - x0, py - y0) for px, py in pts]
            r_int = max(1, int(round(rad)))
            if len(lpts) == 1:
                cx, cy = lpts[0]
                dr.ellipse([cx - r_int, cy - r_int, cx + r_int, cy + r_int], fill=255)
            else:
                dr.line(lpts, fill=255, width=r_int * 2, joint="curve")
                for cx, cy in lpts:
                    dr.ellipse([cx - r_int, cy - r_int, cx + r_int, cy + r_int], fill=255)
            loc = loc.filter(ImageFilter.GaussianBlur(radius=soft))
            m_f = (np.asarray(loc, dtype=np.float32) / 255.0 * opac)[:, :, None]

            sy_idx = np.clip(np.arange(y0, y1) + int(round(dy)), 0, BAND_H - 1)
            sx_idx = (np.arange(x0, x1) + int(round(dx))) % W16
            src_patch = rgb[np.ix_(sy_idx, sx_idx)].astype(np.float32)
            dst_patch = rgb[y0:y1, x0:x1].astype(np.float32)
            rgb[y0:y1, x0:x1] = np.clip(dst_patch * (1.0 - m_f) + src_patch * m_f, 0, 255).astype(np.uint8)

    # Zero sky RGB cleanly
    rgb[:STUDIO_H][alp[:STUDIO_H] == 0] = 0
    return rgb, alp


def compute_window_quad(w_item: dict):
    """Computes exact 4 world-space 16K corners [TL, TR, BR, BL] including rotation, perspective skew & custom corners."""
    x0_f = float(w_item.get("x", 0))
    y0_f = float(w_item.get("y", 0))
    bw_f = max(2.0, float(w_item.get("w", 8)))
    bh_f = max(2.0, float(w_item.get("h", 10)))
    angle_deg = float(w_item.get("angle", 0.0))
    skew_x_deg = float(np.clip(w_item.get("skewX", 0.0), -45.0, 45.0))
    skew_y_deg = float(np.clip(w_item.get("skewY", 0.0), -45.0, 45.0))
    corners_off = w_item.get("corners")

    cx = x0_f + bw_f * 0.5
    cy = y0_f + bh_f * 0.5
    hw = bw_f * 0.5
    hh = bh_f * 0.5
    rad = math.radians(angle_deg)
    ca, sa = math.cos(rad), math.sin(rad)
    tx = math.tan(math.radians(skew_x_deg))
    ty = math.tan(math.radians(skew_y_deg))

    local_pts = [
        (-hw - hh * tx, -hh - hw * ty),
        ( hw - hh * tx, -hh + hw * ty),
        ( hw + hh * tx,  hh + hw * ty),
        (-hw + hh * tx,  hh - hw * ty),
    ]
    quad = []
    for i, (lx, ly) in enumerate(local_pts):
        wx = cx + lx * ca - ly * sa
        wy = cy + lx * sa + ly * ca
        if corners_off and i < len(corners_off) and len(corners_off[i]) >= 2:
            wx += float(corners_off[i][0])
            wy += float(corners_off[i][1])
        quad.append((wx, wy))
    return quad


def stable_window_night_schedule(w_item: dict) -> float:
    """
    Computes a realistic per-window night turn-off rank in [0.06..0.96] WITHOUT moving any window!
    - Explicit all-night windows (user dragged persistence >= 0.97) stay on until dawn (0.94).
    - Default/normal windows are distributed smoothly via deterministic hash of (id, x, y) so
      ~92% shine in early evening (20:30), ~48% at midnight, and ~80% turn OFF by 02:30-04:00!
    """
    pers = float(np.clip(w_item.get("persistence", 0.85), 0.08, 1.0))
    if pers >= 0.97:
        return 0.94
    wid = str(w_item.get("id", ""))
    x_i = int(round(float(w_item.get("x", 0))))
    y_i = int(round(float(w_item.get("y", 0))))
    h = 2166136261
    for ch in f"{wid}:{x_i}:{y_i}":
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    u = (h % 10000) / 10000.0  # deterministic uniform [0..1)
    # Weight curve: ~80% of residential windows fall in [0.08..0.74] (turn off between 22:00 & 03:30),
    # while ~20% land in [0.75..0.92] (night owls / stairwells / hotels stay lit until dawn!)
    if u < 0.80:
        base_rank = 0.08 + (u / 0.80) * 0.65
    else:
        base_rank = 0.75 + ((u - 0.80) / 0.20) * 0.17
    # Respect user slider bias gently: lower persistence turns off earlier, higher stays slightly later
    bias = (pers - 0.75) * 0.22
    return float(np.clip(base_rank + bias, 0.06, 0.93))


def paint_user_windows_16k(em_rgb: np.ndarray, sched_a: np.ndarray, clean_rgb: np.ndarray, windows: list):
    """
    Paints all user-created razor-crisp architectural windows (axis-aligned, rotated, skewed,
    AND arbitrary 4-corner perspective trapezoids!) at native 16K with sub-pixel anti-aliasing
    and realistic midnight/deep-night turn-off scheduling (zero position changes!).
    """
    if not windows:
        return
    print(f"[STUDIO BAKE] Painting {len(windows)} user architectural windows (incl. perspective quads + night turn-off schedule) at native 16K...", flush=True)
    for w_item in windows:
        x0_f = float(w_item.get("x", 0))
        y0_f = float(w_item.get("y", 0))
        bw_f = max(2.0, float(w_item.get("w", 8)))
        bh_f = max(2.0, float(w_item.get("h", 10)))
        angle_deg = float(w_item.get("angle", 0.0))
        skew_x_deg = float(w_item.get("skewX", 0.0))
        skew_y_deg = float(w_item.get("skewY", 0.0))
        corners_off = w_item.get("corners")
        has_custom_corners = bool(
            corners_off
            and len(corners_off) == 4
            and any(abs(float(c[0])) > 0.05 or abs(float(c[1])) > 0.05 for c in corners_off)
        )

        col = WINDOW_COLORS.get(w_item.get("color", "warm_led"), WINDOW_COLORS["warm_led"])
        inten = float(np.clip(w_item.get("intensity", 0.78), 0.1, 1.4))
        pers = stable_window_night_schedule(w_item)
        use_mullion = bool(w_item.get("mullion", True))

        if abs(angle_deg) <= 0.15 and abs(skew_x_deg) <= 0.15 and abs(skew_y_deg) <= 0.15 and not has_custom_corners:
            xa = max(0, int(round(x0_f)))
            ya = max(0, int(round(y0_f)))
            xb = min(W16, int(round(x0_f + bw_f)))
            yb = min(BAND_H, int(round(y0_f + bh_f)))
            bw = xb - xa
            bh = yb - ya
            if bw < 2 or bh < 2:
                continue
            yy = np.linspace(-1.0, 1.0, bh, dtype=np.float32)[:, None]
            xx = np.linspace(-1.0, 1.0, bw, dtype=np.float32)[None, :]
            grad = np.clip(1.06 - 0.14 * (xx * xx) - 0.16 * (yy + 0.18) ** 2, 0.72, 1.08)

            pane = np.ones((bh, bw), dtype=np.float32)
            if bw >= 7 and bh >= 8:
                pane[0, :] *= 0.55; pane[-1, :] *= 0.55
                pane[:, 0] *= 0.55; pane[:, -1] *= 0.55
                if use_mullion:
                    sub = clean_rgb[ya:yb, xa:xb].astype(np.float32)
                    sub_luma = 0.299 * sub[:, :, 0] + 0.587 * sub[:, :, 1] + 0.114 * sub[:, :, 2]
                    if bw >= 12 and bh >= 14:
                        pvc_t = float(np.percentile(sub_luma, 76))
                        if pvc_t > 115.0:
                            pane *= np.clip((pvc_t - sub_luma) / 22.0, 0.18, 1.0)
                        else:
                            pane[:, bw // 2] *= 0.25
                    elif bw >= 11:
                        pane[:, bw // 2] *= 0.25
            elif bw >= 4 and bh >= 4:
                pane[0, 0] *= 0.65; pane[0, -1] *= 0.65; pane[-1, 0] *= 0.65; pane[-1, -1] *= 0.65

            val = pane * grad * inten
            for ch in range(3):
                em_rgb[ya:yb, xa:xb, ch] = np.maximum(em_rgb[ya:yb, xa:xb, ch], val * col[ch])
            sched_a[ya:yb, xa:xb] = np.where(pane > 0.04, np.maximum(sched_a[ya:yb, xa:xb], pers), sched_a[ya:yb, xa:xb])
        else:
            # Exact sub-pixel anti-aliased arbitrary 4-corner perspective quad rasterizer!
            q = compute_window_quad(w_item)
            xs_q = [p[0] for p in q]
            ys_q = [p[1] for p in q]
            xa = max(0, int(math.floor(min(xs_q))) - 2)
            xb = min(W16, int(math.ceil(max(xs_q))) + 2)
            ya = max(0, int(math.floor(min(ys_q))) - 2)
            yb = min(BAND_H, int(math.ceil(max(ys_q))) + 2)
            if xb <= xa or yb <= ya:
                continue

            # Signed shoelace area (screen coords y-down -> positive means clockwise P0->P1->P2->P3)
            area2 = sum(q[i][0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * q[i][1] for i in range(4))
            if abs(area2) < 2.0:
                continue
            sign_in = 1.0 if area2 > 0 else -1.0

            gy_g, gx_g = np.mgrid[ya:yb, xa:xb].astype(np.float32)
            px = gx_g + 0.5
            py = gy_g + 0.5

            # Exact signed inward distance (in pixels) from all 4 edges: 0=Top, 1=Right, 2=Bottom, 3=Left
            dists = []
            for i in range(4):
                ax, ay = q[i]
                bx, by = q[(i + 1) % 4]
                ex, ey = bx - ax, by - ay
                elen = max(1e-5, math.hypot(ex, ey))
                # Inward unit normal for CW quad in y-down screen space is (-ey, +ex) / elen
                nx = (-ey / elen) * sign_in
                ny = (ex / elen) * sign_in
                dists.append((px - ax) * nx + (py - ay) * ny)

            d_top, d_right, d_bot, d_left = dists
            pane = np.minimum(
                np.minimum(np.clip(d_top + 0.45, 0.0, 1.0), np.clip(d_right + 0.45, 0.0, 1.0)),
                np.minimum(np.clip(d_bot + 0.45, 0.0, 1.0), np.clip(d_left + 0.45, 0.0, 1.0)),
            )
            if pane.max() < 0.02:
                continue

            # Smooth perspective-aligned interior UV in [-1..+1]
            u_n = np.clip((d_left / np.maximum(1e-3, d_left + d_right)) * 2.0 - 1.0, -1.0, 1.0)
            v_n = np.clip((d_top / np.maximum(1e-3, d_top + d_bot)) * 2.0 - 1.0, -1.0, 1.0)
            grad = np.clip(1.06 - 0.14 * (u_n * u_n) - 0.16 * (v_n + 0.18) ** 2, 0.72, 1.08)

            # Perspective-aligned central vertical PVC mullion joining top-edge midpoint to bottom-edge midpoint!
            w_avg = 0.5 * (math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1]))
            h_avg = 0.5 * (math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) + math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1]))
            if use_mullion and w_avg >= 11.0 and h_avg >= 8.0:
                mx0, my0 = 0.5 * (q[0][0] + q[1][0]), 0.5 * (q[0][1] + q[1][1])
                mx1, my1 = 0.5 * (q[3][0] + q[2][0]), 0.5 * (q[3][1] + q[2][1])
                mdx, mdy = mx1 - mx0, my1 - my0
                mlen = max(1e-5, math.hypot(mdx, mdy))
                d_mull = np.abs((px - mx0) * (-mdy / mlen) + (py - my0) * (mdx / mlen))
                pane = pane * np.clip((d_mull - 0.50) / 0.85, 0.24, 1.0)

            val = pane * grad * inten
            for ch in range(3):
                em_rgb[ya:yb, xa:xb, ch] = np.maximum(em_rgb[ya:yb, xa:xb, ch], val * col[ch])
            sched_a[ya:yb, xa:xb] = np.where(pane > 0.04, np.maximum(sched_a[ya:yb, xa:xb], pers), sched_a[ya:yb, xa:xb])


def bake_studio_project(bake_mode: str = "fast"):
    t_all = time.time()
    sys.path.insert(0, str(REPO / "scripts"))
    import build_3d_night_lighting as bnl

    proj_path = STUDIO_DIR / "project.json"
    if not proj_path.exists():
        prepare_studio_assets()
    project = json.loads(proj_path.read_text(encoding="utf-8"))

    # 1. Load clean base 16K plate & apply user cutout/restore/clone edits!
    base_rgb = np.load(CACHE_DIR / "clean_band_rgb_16k.npy")
    base_alp = np.load(CACHE_DIR / "clean_band_alpha_16k.npy")
    edited_rgb, edited_alp = apply_alpha_and_clone_edits_16k(base_rgb, base_alp, project)

    # Save edited clean plate temporarily for full3d OR export directly in fast mode
    if bake_mode == "full3d":
        print("[STUDIO FULL-3D] Running full 8K 3D G-Buffer + 4K 8-Azimuth Shadow re-bake directly on edited 16K plate...", flush=True)
        import build_3d_gbuffer as b3d
        b3d.main(custom_rgb=edited_rgb, custom_alpha=edited_alp)
        # Refresh Studio mat_preview.png & base quads cleanly (keeping clean_band_*_16k.npy 100% pristine!)
        prepare_studio_assets()
    else:
        # FAST MODE: Only re-encode the 4 giant 16K albedo/cutout WebPs if the user actually has alpha/clone edits!
        has_plate_edits = bool(project.get("alphaStrokes") or project.get("cloneStrokes"))
        if has_plate_edits:
            print("[STUDIO FAST BAKE] Exporting updated native 16K Albedo + Cutout Quadrants...", flush=True)
            for q in range(4):
                xa, xb = q * TILE_W, (q + 1) * TILE_W
                q_rgba = np.dstack([edited_rgb[:, xa:xb], edited_alp[:, xa:xb]])
                Image.fromarray(q_rgba, mode="RGBA").save(OUT_PUBLIC / f"erzurum_16k_q{q}.webp", format="WEBP", quality=92, method=4)

            calib = json.loads((CACHE_DIR / "camera_calibration.json").read_text())
            first_row = np.argmax(edited_alp[:960] >= 128, axis=0)
            raw_el_deg = 90.0 - ((Y_TOP + first_row) / float(H16)) * 180.0
            raw_az_deg = (np.arange(W16, dtype=np.float64) / W16) * 360.0
            yaw_shift = float(calib["yaw_shift_deg"])
            tilt_mag = math.radians(float(calib["camera_tilt_deg"]))
            u_ax = math.radians(float(calib["camera_tilt_az_deg"]))
            az2_r = np.radians(raw_az_deg - yaw_shift); el2_r = np.radians(raw_el_deg)
            E2 = np.sin(az2_r) * np.cos(el2_r); N2 = np.cos(az2_r) * np.cos(el2_r); U2 = np.sin(el2_r)
            p_par2 = E2 * math.sin(u_ax) + N2 * math.cos(u_ax); p_per2 = E2 * math.cos(u_ax) - N2 * math.sin(u_ax)
            p_par = p_par2 * math.cos(tilt_mag) - U2 * math.sin(tilt_mag)
            U = p_par2 * math.sin(tilt_mag) + U2 * math.cos(tilt_mag)
            E = p_par * math.sin(u_ax) + p_per2 * math.cos(u_ax); N = p_par * math.cos(u_ax) - p_per2 * math.sin(u_ax)
            geo_az = (np.degrees(np.arctan2(E, N)) + 360.0) % 360.0
            geo_el = np.degrees(np.arcsin(np.clip(U, -1.0, 1.0)))
            order = np.argsort(geo_az)
            az_s = np.concatenate([geo_az[order] - 360.0, geo_az[order], geo_az[order] + 360.0])
            el_s = np.concatenate([geo_el[order], geo_el[order], geo_el[order]])
            profile_360 = [round(float(v), 3) for v in np.interp(np.arange(360, dtype=np.float64), az_s, el_s)]
            (OUT_PUBLIC / "erzurum_horizon_profile.json").write_text(json.dumps(profile_360))
        else:
            print("[STUDIO FAST BAKE] No cutout/clone changes -> skipping 16K albedo re-encode for instant light bake!", flush=True)

    # 2. Load 3D G-buffer, apply any user MatID polygon overrides!
    gbuf = dict(np.load(CACHE_DIR / "gbuf_3d_world.npz"))
    osm = json.loads((CACHE_DIR / "erzurum_osm.json").read_text())
    dem = dict(np.load(CACHE_DIR / "erzurum_dem.npz"))
    mat_id = gbuf["mat_id"].copy()
    mat_polys = project.get("matPolys", [])
    if mat_polys:
        print(f"[STUDIO BAKE] Applying {len(mat_polys)} user 3D Material zone polygons...", flush=True)
        H4, W4 = mat_id.shape
        for mp in mat_polys:
            pts4 = [(float(p[0]) * 0.25, float(p[1]) * 0.25) for p in mp.get("pts", [])]
            if len(pts4) >= 3:
                im_m = Image.new("L", (W4, H4), 0)
                ImageDraw.Draw(im_m).polygon(pts4, fill=255)
                mat_id[np.asarray(im_m) > 127] = int(np.clip(mp.get("matId", 2), 0, 5))
        gbuf["mat_id"] = mat_id

    # Refresh exported auto_lamps.json cleanly on every bake!
    calib_cur = json.loads((CACHE_DIR / "camera_calibration.json").read_text())
    bnl.export_auto_lamps_16k(osm, dem, calib_cur, gbuf)

    # 3. 3D Ray-Traced Streetlamps (User Studio streetlamps + optional auto OSM + Palandoken!)
    hitE = gbuf["hitE"]; hitN = gbuf["hitN"]; hitZ = gbuf["hitZ"]
    nE = gbuf["nE"]; nU = gbuf["nU"]; nN = -gbuf["nS"]
    alpha4 = gbuf["alpha"]; dsm_z = gbuf["dsm_z"]
    obs_z = float(gbuf["obs_z"][0]); HALF = float(gbuf["HALF"][0]); N_SZ = dsm_z.shape[0]
    H4, W4 = hitE.shape

    ge, gn, gz = dem["grid_e"], dem["grid_n"], dem["grid_z"]
    # Compute TRUE per-column building-wall height fraction (0.0 at ground curb -> 1.0 at roofline!)
    # (Much cleaner than coarse 30m DEM `hitZ - gz`, which read ~0m on 4th-floor North & SW Villa walls!)
    wall_mask4 = (mat_id == 2) & (alpha4 > 30)
    wall_spill = np.zeros((H4, W4), dtype=np.float32)
    for cx_w in range(W4):
        ys_w = np.where(wall_mask4[:, cx_w])[0]
        if len(ys_w) > 0:
            y_top_w = float(ys_w[0])
            y_bot_w = float(ys_w[-1])
            h_px = max(6.0, y_bot_w - y_top_w)
            h_frac = np.clip((y_bot_w - ys_w.astype(np.float32)) / h_px, 0.0, 1.0)
            # Natural lower-wall curb bounce: 0.22 at sidewalk (scales with user wallSpill!) -> 0.04 mid-wall -> 0.006 at roof!
            # Keeps upper walls dark while letting East lamps with high wallSpill (68-70%) wrap warmly up ground-floor facades!
            wall_spill[ys_w, cx_w] = 0.006 + 0.214 * np.exp(-h_frac * 3.6)

    def wrap_blur_u8(arr_u8, radius):
        """360°-periodic horizontal Gaussian blur -> ZERO seam at Az = 0° (q3 <-> q0)!"""
        pad = max(8, int(math.ceil(radius * 4)))
        if arr_u8.ndim == 3:
            p = np.pad(arr_u8, ((0, 0), (pad, pad), (0, 0)), mode="wrap")
            b = np.asarray(Image.fromarray(p, mode="RGB").filter(ImageFilter.GaussianBlur(radius=radius)), dtype=np.uint8)
            return b[:, pad:-pad]
        p = np.pad(arr_u8, ((0, 0), (pad, pad)), mode="wrap")
        b = np.asarray(Image.fromarray(p, mode="L").filter(ImageFilter.GaussianBlur(radius=radius)), dtype=np.uint8)
        return b[:, pad:-pad]

    # Raise MatID=4 (neighborhood grass/dirt/fences) from 0.065 -> 0.46 so East/West/North streetlamps
    # cast natural round pools across curbs & grass instead of getting sliced into a flat horizontal yellow ribbon!
    # MatID=0 (our own observer parking apron) stays dark at 0.04 unless a lamp explicitly targets MatID=0.
    mat_resp = np.array([0.040, 1.000, 0.240, 0.045, 0.460, 0.280], dtype=np.float32)
    raw_mat_w = np.where(mat_id == 2, wall_spill, mat_resp[np.clip(mat_id, 0, 5)]) * (alpha4 > 30).astype(np.float32)
    pix_mat_w = wrap_blur_u8(np.clip(raw_mat_w * 255.0, 0, 255).astype(np.uint8), 8.5).astype(np.float32) / 255.0
    # Soft 4.2px wall-edge feather -> seamless curb-to-wall wrap with ZERO horizontal or vertical brightness cliffs!
    wall_spill_soft = wrap_blur_u8(np.clip(wall_spill * 255.0, 0, 255).astype(np.uint8), 4.2).astype(np.float32) / 255.0
    pix_mat_w = np.where(mat_id == 2, wall_spill_soft * (alpha4 > 30), pix_mat_w)
    pix_mat_w = np.where(mat_id == 3, np.minimum(pix_mat_w, 0.055), pix_mat_w)

    irrad = np.zeros((H4, W4, 3), dtype=np.float32)

    def lookup_3d_xy(x16, y16_rel, z_lift_m, clamp_to_terrain=False):
        x4 = int(np.clip(x16 * 0.25, 0, W4 - 1))
        y4 = int(np.clip(y16_rel * 0.25, 0, H4 - 1))
        xa, xb = max(0, x4 - 2), min(W4, x4 + 3)
        ya, yb = max(0, y4 - 2), min(H4, y4 + 3)
        e_val = float(np.median(hitE[ya:yb, xa:xb]))
        n_val = float(np.median(hitN[ya:yb, xa:xb]))
        if clamp_to_terrain:
            # Always anchor downward streetlamp poles to true bare ground elevation + pole height
            # (prevents lamps placed over building silhouettes from floating 20m up on rooftops!)
            u_t = int(np.clip((e_val - float(ge[0])) / (float(ge[-1]) - float(ge[0])) * (gz.shape[1] - 1), 0, gz.shape[1] - 1))
            v_t = int(np.clip((n_val - float(gn[0])) / (float(gn[-1]) - float(gn[0])) * (gz.shape[0] - 1), 0, gz.shape[0] - 1))
            z_base = float(gz[v_t, u_t])
            return e_val, n_val, z_base + z_lift_m
        return e_val, n_val, float(np.median(hitZ[ya:yb, xa:xb])) + z_lift_m

    def trace_lamp(
        eL, nL, zL, col, intensity, max_r, cone_pow,
        wall_mul=1.0, is_mountain=False, aim_dir=None, allow_upward=False,
        bounds=None, bound_cx=0.0, bound_cy=0.0, head_y16=None, target_mat=None,
    ):
        dE = eL - hitE; dN = nL - hitN; dZ = zL - hitZ
        d2 = dE * dE + dN * dN + dZ * dZ
        in_rng = (d2 < (max_r * max_r)) & (alpha4 > 30)
        if not in_rng.any():
            return
        ys, xs = np.where(in_rng)
        dist = np.sqrt(d2[ys, xs] + 1e-4)
        inv_d = 1.0 / dist
        # Vector FROM pixel TO lamp is (uE, uN, uZ); vector FROM lamp TO pixel is (-uE, -uN, -uZ)
        uE, uN, uZ = dE[ys, xs] * inv_d, dN[ys, xs] * inv_d, dZ[ys, xs] * inv_d
        ndl_raw = nE[ys, xs] * uE + nN[ys, xs] * uN + nU[ys, xs] * uZ
        is_w = (mat_id[ys, xs] == 2)
        ndl = np.where(is_w, np.maximum(0.26, ndl_raw * 0.7 + 0.32), np.maximum(0.0, ndl_raw))
        if is_mountain or allow_upward:
            ndl = np.maximum(ndl, 0.58 if is_mountain else 0.42)

        if aim_dir is not None:
            aE, aN, aZ = aim_dir
            cos_aim = (-uE) * aE + (-uN) * aN + (-uZ) * aZ
            ies = np.power(np.clip((cos_aim + 0.22) / 1.22, 0.0, 1.0), max(0.8, cone_pow * 1.15))
        else:
            cos_down = np.clip((uZ + (0.28 if not is_mountain else 0.16)) / 1.28, 0.0, 1.0)
            ies = np.power(cos_down, cone_pow)

        r0 = 7.5 if not is_mountain else 18.0
        window = np.clip(1.0 - (dist / max_r) ** 2, 0.0, 1.0) ** 2
        # Strict linear respect for user wallSpill (0.0 -> 0 wall light, 0.10 -> subtle, 0.34 -> default!)
        mw = np.where(is_w, pix_mat_w[ys, xs] * wall_mul, pix_mat_w[ys, xs])
        if is_mountain:
            # Ensure Palandoken mountain highway & roadside slopes shine visibly & continuously under highway lamps!
            m_loc = mat_id[ys, xs]
            mw = np.where(m_loc == 1, np.maximum(mw, 0.92), np.where(m_loc == 5, np.maximum(mw, 0.52), mw))
        if target_mat == 4 and not is_mountain:
            m_loc = mat_id[ys, xs]
            mw = np.where(m_loc == 4, np.maximum(mw, 0.68), mw)
        if target_mat == 0 and not is_mountain:
            # User explicitly placed a lamp on the foreground apron (e.g. lamp_38, lamp_42) -> subtle realistic asphalt glow!
            m_loc = mat_id[ys, xs]
            mw = np.where(m_loc == 0, np.maximum(mw, 0.15), mw)
        if bounds:
            # When the user explicitly boxed a lamp's target zone (e.g. 4000K White LED courtyard/highway lamps),
            # ensure ground/sidewalk/foliage/slope pixels inside the box respond linearly & brightly to `intensity`!
            m_loc = mat_id[ys, xs]
            mw = np.where(m_loc == 3, np.maximum(mw, 0.36), np.where(m_loc == 4, np.maximum(mw, 0.52), np.where(m_loc == 5, np.maximum(mw, 0.62), mw)))
        if allow_upward:
            mw = np.maximum(mw, np.where((mat_id[ys, xs] == 2) | (mat_id[ys, xs] == 3) | (mat_id[ys, xs] == 5), 0.72 * max(0.25, wall_mul), 0.22))
        att = (intensity / (dist * dist + r0 * r0)) * window * ndl * ies * mw

        # Soft physical downward reflector-hood cutoff: prevents downward streetlamps from flooding
        # upper building floors ABOVE their own pole head, with silky 18px rolloff (zero artificial dark band!)
        if (not allow_upward) and (head_y16 is not None):
            py16_h = ys.astype(np.float32) * 4.0
            above_px = np.maximum(0.0, float(head_y16) - py16_h)
            hood_vis = np.exp(-((above_px / 18.0) ** 2))
            att = np.where(is_w, att * hood_vis, att)

        # Enforce user-defined visual Max-Reach Boundary with a SILKY ASYMMETRIC ELLIPTICAL FALLOFF!
        # Guarantees 100% full brightness at center, strictly 0.000 outside any of the 4 walls,
        # and ZERO sharp square boxes or hard 90° frames on the ground (fixes 298° KB & 354° K boxes!).
        if bounds:
            px16 = xs.astype(np.float32) * 4.0
            py16 = ys.astype(np.float32) * 4.0
            dx16 = ((px16 - bound_cx + W16 * 0.5) % W16) - W16 * 0.5
            dy16 = py16 - bound_cy
            b_l = max(8.0, float(bounds.get("left", 300.0)))
            b_r = max(8.0, float(bounds.get("right", 300.0)))
            b_t = max(8.0, float(bounds.get("top", 200.0)))
            b_b = max(8.0, float(bounds.get("bottom", 200.0)))
            nx = np.where(dx16 >= 0.0, dx16 / b_r, dx16 / b_l)
            ny = np.where(dy16 >= 0.0, dy16 / b_b, dy16 / b_t)
            r_ell = np.power(np.abs(nx) ** 2.0 + np.abs(ny) ** 2.0 + 1e-8, 0.5)
            # True physical Gaussian-tapered boundary falloff: 100% at center, melting seamlessly into darkness
            # toward the edge (ZERO hard spotlight rim & ZERO square corners!), strictly 0.000 outside!
            t_edge = np.clip((1.0 - r_ell) / 0.35, 0.0, 1.0)
            edge_cut = t_edge * t_edge * (3.0 - 2.0 * t_edge)
            bnd_mask = np.exp(-2.4 * (r_ell * r_ell)) * edge_cut
            att = att * bnd_mask

        vis = np.ones_like(att)
        if (not is_mountain) and (not allow_upward) and abs(eL) < HALF - 10 and abs(nL) < HALF - 10:
            pE0, pN0, pZ0 = hitE[ys, xs], hitN[ys, xs], hitZ[ys, xs] + 0.7
            for t in (0.22, 0.44, 0.68):
                qE = pE0 + (eL - pE0) * t
                qN = pN0 + (nL - pN0) * t
                qZ = pZ0 + (zL - pZ0) * t
                in_g = (np.abs(qE) < HALF - 4) & (np.abs(qN) < HALF - 4)
                px = np.clip(((qE + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 0, N_SZ - 1)
                py = np.clip(((qN + HALF) / (2.0 * HALF) * (N_SZ - 1)).astype(np.int32), 0, N_SZ - 1)
                vis = np.where(in_g & (dsm_z[py, px] > qZ + 1.4), vis * 0.50, vis)

        contrib = att * vis
        irrad[ys, xs, 0] += contrib * col[0]
        irrad[ys, xs, 1] += contrib * col[1]
        irrad[ys, xs, 2] += contrib * col[2]

    user_lamps = project.get("streetlamps", [])
    print(f"[STUDIO BAKE] Ray-tracing {len(user_lamps)} Studio 3D-aimed streetlamps (strict user intensity/radius/bounds)...", flush=True)
    for lp in user_lamps:
        hx = float(lp.get("headX", 0))
        hy = float(lp.get("headY", 400))
        gx = float(lp.get("groundX", hx))
        gy = float(lp.get("groundY", hy + 60))
        h_m = float(lp.get("lampHeightM", 8.5))
        col = LAMP_COLORS.get(lp.get("color", "sodium"), LAMP_COLORS["sodium"])
        w_mul = float(np.clip(lp.get("wallSpill", 0.34) / 0.34, 0.0, 2.5))
        inten = float(lp.get("intensity", 320.0))
        rad_m = float(lp.get("radiusM", 52.0))
        cpow = float(lp.get("conePow", 1.45))
        bounds = lp.get("bounds")

        # Only genuine upward-aimed spotlights (target strictly ABOVE head by > 2px!) trigger upward mode!
        is_upward = (gy < hy - 2.0)
        x4_h = int(np.clip(hx * 0.25, 0, W4 - 1))
        y4_h = int(np.clip(hy * 0.25, 0, H4 - 1))
        x4_t = int(np.clip(gx * 0.25, 0, W4 - 1))
        y4_t = int(np.clip(gy * 0.25, 0, H4 - 1))
        mat_h = int(mat_id[y4_h, x4_h])
        mat_t = int(mat_id[y4_t, x4_t])

        eH, nH, zH = lookup_3d_xy(hx, hy, 0.0, clamp_to_terrain=not is_upward)
        eT, nT, zT = lookup_3d_xy(gx, gy, 0.0, clamp_to_terrain=not is_upward)
        d_head = math.hypot(eH, nH)
        d_tgt = math.hypot(eT, nT)

        # CRITICAL ANTI-TELEPORT FIX (STRICTLY for short distant mountain poles `dy <= 36px`!):
        # Never triggers on tall foreground streetlamps (e.g. East 67°/77°/137° poles `dy = 107..194px`) whose
        # lamp head happens to project in front of a distant mountain!
        if not is_upward:
            dy_pole = abs(gy - hy)
            y4_up = max(0, y4_h - 3)
            mat_up = int(mat_id[y4_up, x4_h])
            d_up = math.hypot(float(hitE[y4_up, x4_h]), float(hitN[y4_up, x4_h]))
            if (dy_pole <= 36.0 and mat_h == 5 and d_head > 950.0 and d_tgt < d_head - 250.0 and mat_t in (2, 3, 4)):
                eT, nT, zT = eH, nH, zH
                d_tgt = d_head
                mat_t = mat_h
            elif (dy_pole < 28.0 and mat_up == 5 and d_up > 1100.0 and d_tgt < 700.0 and mat_t in (2, 3, 4)):
                eT, nT, zT = lookup_3d_xy(hx, max(0.0, hy - 12.0), 0.0, clamp_to_terrain=True)
                d_tgt = math.hypot(eT, nT)
                mat_t = 5

        d_cur = d_tgt
        # Mountain/highway flag: true distant mountain terrain OR Palandoken highway (d > 850m) — NEVER 450m SW Villas!
        is_mtn = (mat_t in (1, 5) and d_cur > 850.0)

        if is_upward:
            eL, nL, zL = lookup_3d_xy(hx, hy, 1.5, clamp_to_terrain=False)
            d_aim_z = max(8.0, (zT - zL) + max(0.0, hy - gy) * max(0.18, d_cur * 0.00055))
            vE, vN, vZ = (eT - eL), (nT - nL), d_aim_z
            vlen = max(1e-4, math.sqrt(vE * vE + vN * vN + vZ * vZ))
            aim_dir = (vE / vlen, vN / vlen, vZ / vlen)
            # Linear, 100% slider-responsive intensity (NEVER floored to a constant!)
            int_use = inten * (2.2 if is_mtn else 1.25)
            rad_use = rad_m * (1.8 if is_mtn else 1.0)
            trace_lamp(
                eL, nL, zL, col, int_use, rad_use, cpow,
                wall_mul=max(w_mul, 1.2), is_mountain=is_mtn, aim_dir=aim_dir, allow_upward=True,
                bounds=bounds, bound_cx=gx, bound_cy=gy,
            )
        else:
            # Downward streetlamp anchored strictly at true bare-terrain height + pole height (NEVER rooftop height!)
            eL, nL, zL = eT, nT, zT + (12.0 if is_mtn else h_m)
            if not is_mtn and d_cur < 20.0:
                sc = 24.0 / max(1.0, d_cur)
                eL *= sc; nL *= sc
            aim_dir = None
            if abs(gx - hx) > 10.0 and not is_mtn and mat_t != 2:
                d_shift_az = math.radians(((hx - gx) / float(W16)) * 360.0)
                tE, tN = math.cos(math.atan2(eT, nT)), -math.sin(math.atan2(eT, nT))
                shift_m = float(np.clip(d_shift_az * d_cur, -14.0, 14.0))
                eL_s = eT + tE * shift_m
                nL_s = nT + tN * shift_m
                vE, vN, vZ = (eT - eL_s), (nT - nL_s), -h_m
                vlen = max(1e-4, math.sqrt(vE * vE + vN * vN + vZ * vZ))
                eL, nL = eL_s, nL_s
                aim_dir = (vE / vlen, vN / vlen, vZ / vlen)
            # Linear, 100% slider-responsive intensity & radius (boost distant >1.4km highway slope visibility evenly!)
            mtn_gain = 3.6 if (is_mtn and d_cur > 1400.0) else (2.4 if is_mtn else 1.0)
            int_use = inten * mtn_gain
            rad_use = rad_m * (2.1 if (is_mtn and d_cur > 1400.0) else (1.8 if is_mtn else 1.0))
            trace_lamp(
                eL, nL, zL, col, int_use, rad_use, cpow,
                wall_mul=w_mul, is_mountain=is_mtn, aim_dir=aim_dir,
                bounds=bounds, bound_cx=gx, bound_cy=gy, head_y16=hy, target_mat=mat_t,
            )

            # 1:1 Studio-Matched Local Facade Wall Reflection & Curb Pool Pass (fixes East 58°..137° houses!)
            # When the 3D G-buffer places an East house facade 50-80m deeper than the streetlamp pole right in front of it,
            # pure 3D distance falloff leaves the house pitch black even at wallSpill=70%. This angular-calibrated pass
            # wraps warm streetlamp bounce naturally onto adjacent building walls (MatID==2) proportional to wallSpill & intensity,
            # strictly below the lamp head and strictly respecting user elliptical bounds!
            pole_h_px = max(18.0, abs(gy - hy))
            if (not is_mtn) and (w_mul > 0.08) and (pole_h_px >= 42.0) and (d_cur < 360.0):
                span_x16 = float(np.clip(pole_h_px * 1.45 * (rad_m / 60.0), 60.0, 340.0))
                x4_c = int(round(gx * 0.25)) % W4
                rx4 = int(math.ceil(span_x16 * 0.25))
                y4_top = max(0, int(math.floor((hy - pole_h_px * 0.22) * 0.25)))
                y4_bot = min(H4, int(math.ceil((gy + pole_h_px * 0.20) * 0.25)))
                if y4_bot > y4_top and rx4 >= 4:
                    xs_w = (np.arange(x4_c - rx4, x4_c + rx4 + 1) % W4).astype(np.int32)
                    ys_w = np.arange(y4_top, y4_bot, dtype=np.int32)
                    YY4, XX4 = np.meshgrid(ys_w, xs_w, indexing="ij")
                    m_sub = mat_id[YY4, XX4]
                    a_sub = alpha4[YY4, XX4] > 30
                    # Only illuminate building walls (MatID==2) directly adjacent in depth (< +140m behind pole -> never far hills!)
                    d_sub = np.hypot(hitE[YY4, XX4], hitN[YY4, XX4])
                    is_adj_wall = (m_sub == 2) & a_sub & (d_sub < d_cur + 160.0) & (d_sub > max(12.0, d_cur - 35.0))
                    if is_adj_wall.any():
                        px16_w = XX4.astype(np.float32) * 4.0
                        py16_w = YY4.astype(np.float32) * 4.0
                        dx16_w = ((px16_w - gx + W16 * 0.5) % W16) - W16 * 0.5
                        # Smooth horizontal Gaussian spread across building facade
                        horiz_f = np.exp(-2.1 * (dx16_w / max(24.0, span_x16)) ** 2)
                        # Vertical profile: strongest from ground curb (gy) up to lamp head (hy), tapering softly above hy!
                        above_h = np.maximum(0.0, hy - py16_w)
                        below_g = np.maximum(0.0, py16_w - gy)
                        # Gentle height attenuation from curb toward lamp head + smooth hood fade above head
                        h_ratio = np.clip((gy - py16_w) / max(24.0, pole_h_px), 0.0, 1.4)
                        vert_f = (0.35 + 0.65 * np.exp(-h_ratio * 1.15)) * np.exp(-((above_h / max(16.0, pole_h_px * 0.22)) ** 2)) * np.exp(-((below_g / 24.0) ** 2))
                        w_energy = 0.26 * (inten / 320.0) * (w_mul ** 1.15) * horiz_f * vert_f
                        if bounds:
                            dy16_w = py16_w - gy
                            b_l = max(8.0, float(bounds.get("left", 300.0)))
                            b_r = max(8.0, float(bounds.get("right", 300.0)))
                            b_t = max(8.0, float(bounds.get("top", 200.0)))
                            b_b = max(8.0, float(bounds.get("bottom", 200.0)))
                            nx_w = np.where(dx16_w >= 0.0, dx16_w / b_r, dx16_w / b_l)
                            ny_w = np.where(dy16_w >= 0.0, dy16_w / b_b, dy16_w / b_t)
                            r_ew = np.sqrt(nx_w * nx_w + ny_w * ny_w + 1e-8)
                            t_ew = np.clip((1.0 - r_ew) / 0.35, 0.0, 1.0)
                            w_energy = w_energy * (np.exp(-2.4 * (r_ew * r_ew)) * t_ew * t_ew * (3.0 - 2.0 * t_ew))
                        w_energy = np.where(is_adj_wall, w_energy, 0.0)
                        irrad[YY4, XX4, 0] += w_energy * col[0]
                        irrad[YY4, XX4, 1] += w_energy * col[1]
                        irrad[YY4, XX4, 2] += w_energy * col[2]

    if project.get("includeAutoStreets", True):
        osm_lamps = bnl.extract_osm_neighborhood_lamps(osm, dem, obs_z)
        print(f"[STUDIO BAKE] + {len(osm_lamps)} automatic OSM neighborhood lamps...", flush=True)
        for eL, nL, zL, col, inten, rad_m, cpow in osm_lamps:
            trace_lamp(eL, nL, zL, col, inten, rad_m, cpow)

    if project.get("includePalandokenAutoLamps", True):
        for m_az, m_y, m_col, m_int, m_rad in bnl.PALANDOKEN_MOUNTAIN_LAMPS:
            eL, nL, zL = lookup_3d_xy(az_to_x16(m_az), m_y - Y_TOP, 12.0)
            trace_lamp(eL, nL, zL, m_col, m_int, m_rad, 1.3, is_mountain=True)

    # 10.0 HDR dynamic range (matches horizonDome.js `(sEnc * sEnc) * 10.0`) so bright 4000K White LEDs NEVER saturate flat!
    enc = np.sqrt(np.clip(irrad, 0.0, 10.0) / 10.0)
    enc_u8 = wrap_blur_u8(np.clip(enc * 255.0, 0, 255).astype(np.uint8), 2.2)
    street_8k = np.asarray(Image.fromarray(enc_u8, mode="RGB").resize((8192, 2048), Image.Resampling.BILINEAR), dtype=np.uint8)

    # 4. Native 16K Emissive Lights (Optional Auto Windows + ALL User Rectangular Windows + Lamp Heads!)
    if project.get("includeAutoWindows", True):
        base_lights_u8 = bnl.build_clean_rectangular_16k_windows(edited_rgb, edited_alp, gbuf)
        em_rgb = base_lights_u8[:, :, :3].astype(np.float32) / 255.0
        raw_a = base_lights_u8[:, :, 3].astype(np.float32) / 255.0
        sched_a = np.where(raw_a > 0.05, np.clip((raw_a - 0.32) / 0.68, 0.0, 1.0), 0.0)
    else:
        em_rgb = np.zeros((BAND_H, W16, 3), dtype=np.float32)
        sched_a = np.zeros((BAND_H, W16), dtype=np.float32)
        # Keep Mosque şerefe + Palandoken heads if enabled
        if project.get("includePalandokenAutoLamps", True):
            for m_az, m_y, m_col, _, _ in bnl.PALANDOKEN_MOUNTAIN_LAMPS:
                cx = az_to_x16(m_az); cy = m_y - Y_TOP
                rx = 1.8; ry = 1.4
                x0, x1 = max(0, int(cx - 6)), min(W16, int(cx + 7))
                y0, y1 = max(0, int(cy - 6)), min(BAND_H, int(cy + 7))
                yy, xx = np.mgrid[y0:y1, x0:x1]
                r2 = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2
                val = np.exp(-1.15 * r2) * 0.72 + np.exp(-0.18 * r2) * 0.14
                for c in range(3):
                    em_rgb[y0:y1, x0:x1, c] = np.maximum(em_rgb[y0:y1, x0:x1, c], val * m_col[c])
                sched_a[y0:y1, x0:x1] = np.where(val > 0.02, 1.0, sched_a[y0:y1, x0:x1])

    # Paint ALL user architectural rectangular windows!
    paint_user_windows_16k(em_rgb, sched_a, edited_rgb, project.get("windows", []))

    # Paint ALL user visible streetlamp heads + subtle adjustable Volumetric Light Beams ("Işık Hüzmeleri")!
    # Track lamp/beam pixels separately so upward-aimed night beams stay alive in dark sky air!
    lamp_beam_mask = np.zeros((BAND_H, W16), dtype=bool)
    for lp in user_lamps:
        hx = float(lp.get("headX", 0))
        hy = float(lp.get("headY", 400))
        gx = float(lp.get("groundX", hx))
        gy = float(lp.get("groundY", hy + 60))
        col = LAMP_COLORS.get(lp.get("color", "sodium"), LAMP_COLORS["sodium"])
        dx_a = gx - hx
        dy_a = gy - hy
        aim_len = max(14.0, math.hypot(dx_a, dy_a))

        # 1) Subtle atmospheric volumetric light beam (Tyndall cone) from head -> target (scaled by intensity + clipped to bounds!)
        int_scale = float(np.clip(float(lp.get("intensity", 340.0)) / 340.0, 0.18, 4.70))
        beam_op = float(np.clip(lp.get("beamOpacity", 0.20), 0.0, 0.85))
        beam_sp = float(np.clip(lp.get("beamSpread", 0.32), 0.08, 0.90))
        beam_ln = float(np.clip(lp.get("beamLength", 1.0), 0.25, 2.2))
        lp_bounds = lp.get("bounds")
        if beam_op > 0.01:
            ux, uy = dx_a / aim_len, dy_a / aim_len
            L_px = min(460.0, max(22.0, aim_len * beam_ln))
            # Tight bounding box around cone apex + base
            w_end = L_px * beam_sp + 10.0
            end_x, end_y = hx + ux * L_px, hy + uy * L_px
            bx0 = max(0, int(math.floor(min(hx, end_x) - w_end)))
            bx1 = min(W16, int(math.ceil(max(hx, end_x) + w_end)))
            by0 = max(0, int(math.floor(min(hy, end_y) - w_end)))
            by1 = min(BAND_H, int(math.ceil(max(hy, end_y) + w_end)))
            if bx1 > bx0 and by1 > by0:
                yy_b, xx_b = np.mgrid[by0:by1, bx0:bx1].astype(np.float32)
                rx_b = xx_b - hx
                ry_b = yy_b - hy
                along = rx_b * ux + ry_b * uy
                perp = np.abs(-rx_b * uy + ry_b * ux)
                t_a = along / max(1.0, L_px)
                half_w = 2.5 + np.maximum(0.0, along) * beam_sp
                cross_f = np.exp(-1.85 * (perp / np.maximum(1.5, half_w)) ** 2)
                long_f = np.clip(along / 6.0, 0.0, 1.0) * np.clip(1.0 - t_a, 0.0, 1.0) ** 1.35 * (1.0 / (1.0 + 1.8 * np.maximum(0.0, t_a)))
                beam_val = cross_f * long_f * (beam_op * 0.62 * (int_scale ** 0.65))
                if lp_bounds:
                    b_l = max(8.0, float(lp_bounds.get("left", 300.0)))
                    b_r = max(8.0, float(lp_bounds.get("right", 300.0)))
                    b_t = max(8.0, float(lp_bounds.get("top", 200.0)))
                    b_b = max(8.0, float(lp_bounds.get("bottom", 200.0)))
                    dx_g = xx_b - gx
                    dy_g = yy_b - gy
                    nx_b = np.where(dx_g >= 0.0, dx_g / b_r, dx_g / b_l)
                    ny_b = np.where(dy_g >= 0.0, dy_g / b_b, dy_g / b_t)
                    r_eb = np.power(np.abs(nx_b) ** 2.2 + np.abs(ny_b) ** 2.2 + 1e-8, 1.0 / 2.2)
                    t_eb = np.clip((1.0 - r_eb) / 0.58, 0.0, 1.0)
                    beam_val = beam_val * (t_eb * t_eb * (3.0 - 2.0 * t_eb))
                active_b = (along > 0.5) & (t_a < 1.0) & (beam_val > 0.004)
                if active_b.any():
                    for c in range(3):
                        em_rgb[by0:by1, bx0:bx1, c] = np.clip(em_rgb[by0:by1, bx0:bx1, c] + np.where(active_b, beam_val * col[c], 0.0), 0.0, 1.35)
                    sched_a[by0:by1, bx0:bx1] = np.where(active_b, 1.0, sched_a[by0:by1, bx0:bx1])
                    lamp_beam_mask[by0:by1, bx0:bx1] |= active_b

        # 2) Crisp lamp head emitter (scales visibly with user intensity across full 60..1600 range!)
        if not lp.get("showHead", True):
            continue
        rx = float(np.clip((aim_len / 72.0) * (0.80 + 0.28 * math.sqrt(int_scale)), 2.0, 7.2))
        ry = rx * 0.74
        x0, x1 = max(0, int(hx - rx * 3.5)), min(W16, int(hx + rx * 3.5) + 1)
        y0, y1 = max(0, int(hy - ry * 3.5)), min(BAND_H, int(hy + ry * 3.5) + 1)
        if x1 > x0 and y1 > y0:
            yy, xx = np.mgrid[y0:y1, x0:x1]
            r2 = ((xx - hx) / max(0.8, rx)) ** 2 + ((yy - hy) / max(0.8, ry)) ** 2
            h_pow = float(np.clip(0.45 + 0.45 * (int_scale ** 0.75), 0.25, 1.45))
            val = np.exp(-1.15 * r2) * h_pow + np.exp(-0.18 * r2) * (h_pow * 0.24)
            for c in range(3):
                em_rgb[y0:y1, x0:x1, c] = np.maximum(em_rgb[y0:y1, x0:x1, c], val * col[c])
            sched_a[y0:y1, x0:x1] = np.where(val > 0.02, 1.0, sched_a[y0:y1, x0:x1])
            lamp_beam_mask[y0:y1, x0:x1] |= (val > 0.02)

    # Zero emissive strictly in sky pixels EXCEPT active night-only lamp heads & volumetric beams!
    sky_mask = (edited_alp < 20) & (~lamp_beam_mask)
    em_rgb[sky_mask] = 0.0
    sched_a[sky_mask] = 0.0

    # CRITICAL FIX: Dilate `sched_a` outward by 2px (MaxFilter(5)) WITHOUT bloating `em_rgb`!
    # Guarantees WebGL LinearFilter on tiny 2x4 / 3x4 windows NEVER averages window alpha with 0.0 neighbors!
    has_em = (em_rgb.max(axis=2) > 0.004)
    sched_u8 = np.clip(np.where(has_em, 0.32 + 0.68 * np.clip(sched_a, 0.0, 1.0), 0.0) * 255.0, 0, 255).astype(np.uint8)
    sched_dil_u8 = np.asarray(Image.fromarray(sched_u8, mode="L").filter(ImageFilter.MaxFilter(5)), dtype=np.uint8)

    lights_16k = np.zeros((BAND_H, W16, 4), dtype=np.uint8)
    lights_16k[:, :, :3] = np.clip(em_rgb * 255.0, 0, 255).astype(np.uint8)
    lights_16k[:, :, 3] = sched_dil_u8

    # 5. Write 4 quadrants cleanly to public/ — LOSSLESS WebP on lights so ZERO small windows lose their alpha!
    print("[STUDIO BAKE] Writing final 16K WebP quadrants (lossless lights!) to public/ ...", flush=True)
    for q in range(4):
        xa16, xb16 = q * TILE_W, (q + 1) * TILE_W
        Image.fromarray(lights_16k[:, xa16:xb16], mode="RGBA").save(
            OUT_PUBLIC / f"erzurum_lights_q{q}.webp", format="WEBP", lossless=True, exact=True, method=4
        )
        xa8, xb8 = q * 2048, (q + 1) * 2048
        Image.fromarray(street_8k[:, xa8:xb8], mode="RGB").save(OUT_PUBLIC / f"erzurum_street_q{q}.webp", format="WEBP", quality=92, method=4)

    new_ver = f"s{int(time.time())}"
    (OUT_PUBLIC / "erzurum_studio_ver.json").write_text(json.dumps({"v": new_ver}), encoding="utf-8")
    print(f"[STUDIO BAKE COMPLETE] Exported native 16K assets (ver={new_ver}) in {time.time() - t_all:.1f}s!", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--bake", choices=["fast", "full3d"], default=None)
    args = parser.parse_args()

    if args.prepare:
        prepare_studio_assets()
    if args.bake:
        bake_studio_project(args.bake)
    if not args.prepare and not args.bake:
        prepare_studio_assets()


if __name__ == "__main__":
    main()
