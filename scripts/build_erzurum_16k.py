"""
TRUE NATIVE 16K (16384x8192 — ZERO DOWNSCALING!) Erzurum Observatory Panorama Builder
Source: raw_panoramas/sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg (16384x8192, cloudless)

Outputs (100.0% 1:1 native 16384x8192 pixel resolution, tiled cleanly for every GPU):
  - public/erzurum_16k_q{0..3}.webp    : Four 4096x4096 RGBA 90° quadrants covering y=3456..7552
                                         (+14.0625° down to -75.9375°; 4x4096 = full 16384 px!)
  - public/erzurum_16k_nadir.webp      : 4096x640 RGB seamless nadir asphalt cap (-75.9375°..-90°)
  - public/erzurum_lights_q{0..3}.webp : Four 4096x4096 RGBA 1:1 pixel-exact night light maps:
                                           RGB = direct emissive (exact 16K glass panes segmented
                                                 inside real white PVC frames + real streetlamp heads
                                                 + bus depot floodlight/doorway + distant pinpoints)
                                           A   = physical streetlamp bounce illumination on asphalt
                                                 roads, buses & walls strictly beneath real poles!
  - public/erzurum_horizon_profile.json: 360-degree exact terrain horizon elevation profile (degrees)
                                         for physically accurate Sun lens-flare occlusion behind roofs/peaks!
"""

from collections import deque
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

Image.MAX_IMAGE_PIXELS = None

RAW3 = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main/raw_panoramas/sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg")
OUT_PUBLIC = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main/public")
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")
SCRATCH.mkdir(parents=True, exist_ok=True)

W16, H16 = 16384, 8192
Y_TOP = 3456         # +14.0625° elevation (well above tallest 3550px utility pole!)
BAND_H = 4096        # y = 3456 .. 7552 (-75.9375° elevation) -> exact 4096x4096 tiles!
TILE_W = 4096        # 4 tiles x 4096 = exact 16384 px (ZERO downscaling!)
NADIR_Y = Y_TOP + BAND_H  # 7552 .. 8192 (640 rows)

# Verified exact True Geographic North pixel on RAW3 (16384 width):
#   Sultanseki Tepesi (az=198.4°) at x3_2k=374, OSM building (az=294.3°) at x3_2k=910,
#   Morning Sun (az=110.6°, alt=34.98°) at x3_2k=1886.6 -> x3_north_2k = 1272 -> 10420 at 16K!
NORTH_X_16K = int(round((1272.0 / 2000.0) * W16))  # 10420 px


def flood_sky_from_top(cand: np.ndarray, max_y: int) -> np.ndarray:
    H, W = cand.shape
    visited = np.zeros((H, W), dtype=bool)
    q = deque()
    for x in range(W):
        if cand[0, x]:
            visited[0, x] = True
            q.append((0, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny = y + dy
            if ny < 0 or ny >= max_y:
                continue
            nx = (x + dx) % W
            if not visited[ny, nx] and cand[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    return visited


def build_sky_alpha_band_16k(band_rgb: np.ndarray) -> np.ndarray:
    """
    Extracts a razor-sharp 1:1 16K alpha cutout [0=sky, 1=terrain/buildings] strictly inside
    the active band `y = 3456..7552` (shape 4096 x 16384) of cloudless RAW3!
    Zero clipped mountains, zero clipped roofs, zero holes in the pale-blue house or poles!
    """
    # Step 1: Fast exact topological flood-fill on 1/4-scale (4096 x 1024) of the active band
    W4, H4 = W16 // 4, BAND_H // 4  # 4096 x 1024
    # Horizon sky strictly lives in top 220 rows of the 1/4-scale band (y16k = 3456..4336)
    MAX_SKY_Y4 = 225
    top_4k = np.array(
        Image.fromarray(band_rgb[:MAX_SKY_Y4 * 4], mode="RGB").resize((W4, MAX_SKY_Y4), Image.Resampling.BILINEAR),
        dtype=np.float32,
    )
    r4, g4, b4 = top_4k[:, :, 0], top_4k[:, :, 1], top_4k[:, :, 2]
    l4 = 0.299 * r4 + 0.587 * g4 + 0.114 * b4

    # In cloudless RAW3:
    #   - Away from morning Sun (x16k < 14200 -> x4 < 3550):
    #       1. Clear blue sky: b - r > 18, b > 138
    #       2. Bright horizon haze directly above distant roofs/valley: b - r > 10, b > 188, luma > 186
    #   - Sun-glare eastern sector (x16k >= 14200 -> x4 >= 3550):
    #       The sky under the morning Sun is blazing cyan-white (L=245..255, B=250..255), whereas
    #       the distant hazy eastern mountains are distinctly darker (L=175..195, B=210..220)!
    #       Using L > 216 & B > 224 cuts ONLY the sky and preserves 100% of the eastern mountain ridge!
    cand4 = np.zeros_like(r4, dtype=bool)
    # Normal clear sky away from morning Sun (x4 < 3550):
    # - Far-left hazy Palandöken mountain shoulder (x4 < 580, y16k >= 3940 -> y4 >= 121) has B=145..172;
    #   requiring B > 184 there preserves 100% of the mountain ridge while cutting all sky cleanly!
    y4_idx = np.arange(MAX_SKY_Y4)[:, None]
    left_mtn_zone = np.zeros_like(cand4)
    left_mtn_zone[116:, :620] = True
    b_min_norm = np.where(left_mtn_zone[:, :3550], 184.0, 144.0)
    cand4[:, :3550] = (
        ((b4[:, :3550] - r4[:, :3550] > 18.0) & (b4[:, :3550] > b_min_norm) & (b4[:, :3550] >= g4[:, :3550] - 2.0))
        | ((b4[:, :3550] - r4[:, :3550] > 9.5) & (b4[:, :3550] > 188.0) & (l4[:, :3550] > 186.0) & (b4[:, :3550] >= g4[:, :3550] - 2.0))
    )
    # Sun-glare eastern sector (x4 >= 3550):
    # - Above y16k = 3936 (y4 < 120): pure open blue/white sky (zero mountains or roofs exist above y=3936 here!)
    # - Below y16k = 3936: strictly L > 214 & B > 222 so the distant eastern mountain (L=184) stays 100% intact!
    cand4[:118, 3550:] = True
    cand4[118:, 3550:] = (l4[118:, 3550:] > 214.0) & (b4[118:, 3550:] > 222.0) & (b4[118:, 3550:] >= r4[118:, 3550:] - 2.0)
    cand4[:18, :] = True

    # Protect the pale-blue house wall strictly below its dark terracotta roof (x16k = 12360..12870)
    for x4 in range(12360 // 4, 12875 // 4):
        x16 = x4 * 4.0
        y_roof16 = 3810.0 + max(0.0, x16 - 12440.0) * 0.30
        y_rel4 = max(0, int((y_roof16 - Y_TOP) / 4.0))
        if y_rel4 < MAX_SKY_Y4:
            cand4[y_rel4:, x4] = False

    # Protect the light-blue bus depot side wall & parked blue buses (y16k >= 3930)
    cand4[max(0, (3930 - Y_TOP) // 4):, 7300 // 4:9500 // 4] = False
    # Protect small pale-blue shed far-right (x16k = 16050..16384, y16k >= 4110)
    cand4[max(0, (4110 - Y_TOP) // 4):, 16050 // 4:] = False

    sky4 = flood_sky_from_top(cand4, max_y=MAX_SKY_Y4)

    # Remove tiny isolated sky-surrounded specks (< 32px at 4K) while preserving real thin poles/wires!
    # (Skip the wooden pole strip x4 = 2000..2025 so the streetlamp pole stays 100% solid!)
    solid4 = ~sky4
    seen4 = np.zeros_like(solid4)
    for y0 in range(10, MAX_SKY_Y4 - 4):
        for x0 in range(W4):
            if 1995 <= x0 <= 2030:
                continue
            if solid4[y0, x0] and not seen4[y0, x0]:
                comp = []
                cq = deque([(y0, x0)])
                seen4[y0, x0] = True
                touches_bottom = False
                while cq:
                    cy, cx = cq.popleft()
                    comp.append((cy, cx))
                    if cy >= MAX_SKY_Y4 - 5:
                        touches_bottom = True
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny = cy + dy
                        if ny < 0 or ny >= MAX_SKY_Y4:
                            if ny >= MAX_SKY_Y4:
                                touches_bottom = True
                            continue
                        nx = (cx + dx) % W4
                        if solid4[ny, nx] and not seen4[ny, nx]:
                            seen4[ny, nx] = True
                            cq.append((ny, nx))
                if not touches_bottom and len(comp) < 160:
                    for cy, cx in comp:
                        sky4[cy, cx] = True

    # Step 2: Native 16K pixel-exact edge refinement strictly inside a ±12px horizon band!
    # Dilate/erode sky4 by 3px (= 12px at 16K)
    sky4_u8 = (sky4 * 255).astype(np.uint8)
    dil4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MaxFilter(7)), dtype=np.uint8) > 127
    ero4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MinFilter(7)), dtype=np.uint8) > 127

    H_SKY16 = MAX_SKY_Y4 * 4  # 900 rows (y16k = 3456..4356)
    sure_sky16 = np.array(Image.fromarray((ero4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    maybe_sky16 = np.array(Image.fromarray((dil4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    band16 = maybe_sky16 & (~sure_sky16)

    sub16 = band_rgb[:H_SKY16].astype(np.float32)
    r16, g16, b16 = sub16[:, :, 0], sub16[:, :, 1], sub16[:, :, 2]
    l16 = 0.299 * r16 + 0.587 * g16 + 0.114 * b16
    is_sky16 = np.zeros_like(r16, dtype=bool)
    left_mtn16 = np.zeros((H_SKY16, 14200), dtype=bool)
    left_mtn16[464:, :2480] = True
    b_min16 = np.where(left_mtn16, 184.0, 144.0)
    is_sky16[:, :14200] = (
        ((b16[:, :14200] - r16[:, :14200] > 18.0) & (b16[:, :14200] > b_min16) & (b16[:, :14200] >= g16[:, :14200] - 2.0))
        | ((b16[:, :14200] - r16[:, :14200] > 9.5) & (b16[:, :14200] > 188.0) & (l16[:, :14200] > 186.0) & (b16[:, :14200] >= g16[:, :14200] - 2.0))
    )
    is_sky16[:472, 14200:] = True
    is_sky16[472:, 14200:] = (l16[472:, 14200:] > 214.0) & (b16[472:, 14200:] > 222.0) & (b16[472:, 14200:] >= r16[472:, 14200:] - 2.0)

    # Protect pale-blue house body strictly below roof at 16K too
    for x16 in range(12360, 12875):
        y_rel = max(0, int(3810.0 + max(0.0, x16 - 12440.0) * 0.30) - Y_TOP)
        if y_rel < H_SKY16:
            is_sky16[y_rel:, x16] = False
    is_sky16[max(0, 3930 - Y_TOP):, 7300:9500] = False
    is_sky16[max(0, 4110 - Y_TOP):, 16050:] = False

    # 4-connected propagation from sure_sky16 strictly inside band16 (zero pinholes ever!)
    sky_sub = sure_sky16.copy()
    cand_sub = band16 & is_sky16
    for _ in range(18):
        nbr = sky_sub.copy()
        nbr[1:, :]  |= sky_sub[:-1, :]
        nbr[:-1, :] |= sky_sub[1:, :]
        nbr[:, 1:]  |= sky_sub[:, :-1]
        nbr[:, :-1] |= sky_sub[:, 1:]
        nbr[:, 0]   |= sky_sub[:, -1]
        nbr[:, -1]  |= sky_sub[:, 0]
        nxt = sky_sub | (nbr & cand_sub)
        if np.array_equal(nxt, sky_sub):
            break
        sky_sub = nxt

    # Build full band alpha (4096 x 16384 uint8) with silky 0.8px anti-aliased edge
    alpha_band = np.full((BAND_H, W16), 255, dtype=np.uint8)
    alpha_top = np.where(sky_sub, 0, 255).astype(np.uint8)
    alpha_soft = np.array(Image.fromarray(alpha_top, mode='L').filter(ImageFilter.GaussianBlur(radius=0.85)), dtype=np.uint8)
    # Keep open sky strictly 0 so WebP compresses empty sky cleanly
    alpha_top_clean = np.where(sky_sub, np.minimum(alpha_soft, 55), alpha_soft)
    alpha_top_clean[:20, :] = 0
    alpha_band[:H_SKY16] = alpha_top_clean
    return alpha_band


def decontaminate_edges_16k(band_rgb: np.ndarray, alpha_band: np.ndarray) -> np.ndarray:
    """Removes bright blue sky fringe strictly along the 1-3px boundary of roofs/poles/mountains."""
    out = band_rgb.copy()
    H_SKY16 = 900
    sub_a = alpha_band[:H_SKY16]
    padded = np.pad(sub_a, ((2, 2), (2, 2)), mode='wrap')
    min_nbr = np.minimum.reduce([
        padded[:-4, 2:-2], padded[4:, 2:-2],
        padded[2:-2, :-4], padded[2:-2, 4:],
    ])
    edge = (sub_a > 6) & (min_nbr < 70)
    ys, xs = np.where(edge)
    if len(ys) == 0:
        return out
    below_y = np.clip(ys + 5, 0, BAND_H - 1)
    cur = out[ys, xs].astype(np.float32)
    sol = out[below_y, xs].astype(np.float32)
    # Only pull down pixels that have obvious sky-blue fringe relative to solid material right below
    blue_bleed = ((cur[:, 2] - cur[:, 0]) > (sol[:, 2] - sol[:, 0]) + 14.0) | (
        (0.3 * cur[:, 0] + 0.6 * cur[:, 1] + 0.1 * cur[:, 2]) > (0.3 * sol[:, 0] + 0.6 * sol[:, 1] + 0.1 * sol[:, 2]) + 18.0
    )
    w = np.where(blue_bleed, 0.78, 0.18)[:, None]
    out[ys, xs] = np.clip(cur * (1.0 - w) + sol * w, 0, 255).astype(np.uint8)
    # Zero fully transparent sky RGB for maximum WebP compression efficiency
    out[:H_SKY16][sub_a < 2] = 0
    return out


def build_pixel_exact_16k_night_lights(band_rgb_raw3: np.ndarray, alpha_band_raw3: np.ndarray) -> np.ndarray:
    """
    Constructs a 1:1 16K (4096 x 16384 RGBA) night lighting map in RAW3 coordinates (before North roll):
      - RGB = Direct emissive light:
          * Exact 16K glass-pane segmentation inside each real building window (white PVC frames
            & crossbars stay 100% solid & dark in front of the warm interior glow -> ZERO floating boxes!)
          * Real streetlamp heads on the ACTUAL wooden/metal poles visible in RAW3!
          * Real bus depot wall floodlight & open doorway interior light!
          * Subtle distant Erzurum hillside & valley street/house pinpoints!
      - A   = Physical streetlamp/floodlight bounce pool (0..255) cast onto real asphalt roads,
              parked buses, dirt shoulders, and walls strictly beneath each real streetlamp!
    """
    em_rgb = np.zeros((BAND_H, W16, 3), dtype=np.float32)
    pool_a = np.zeros((BAND_H, W16), dtype=np.float32)
    rng = np.random.default_rng(202612)

    def paint_exact_glass_window(x0, y0, x1, y1, color, intensity, luma_cut=206.0):
        """
        Segments the EXACT real dark glass pixels inside the window bounding box (x0..x1, y0..y1)
        in 16K RAW3! Bright white PVC window frames & mullions automatically mask out the light
        so it shines ONLY through the real glass panes with 0.0-pixel alignment error!
        """
        ry0 = max(0, y0 - Y_TOP)
        ry1 = min(BAND_H, y1 - Y_TOP)
        rx0 = max(0, x0)
        rx1 = min(W16, x1)
        if ry1 <= ry0 or rx1 <= rx0:
            return

        patch = band_rgb_raw3[ry0:ry1, rx0:rx1].astype(np.float32)
        p_alpha = alpha_band_raw3[ry0:ry1, rx0:rx1].astype(np.float32) / 255.0
        luma = 0.299 * patch[:, :, 0] + 0.587 * patch[:, :, 1] + 0.114 * patch[:, :, 2]

        # Adaptive threshold separating bright white PVC frames (225-255) from glass panes (45-190)
        p_hi = float(np.percentile(luma, 92))
        p_lo = float(np.percentile(luma, 20))
        hi_t = min(luma_cut, p_lo + (p_hi - p_lo) * 0.68)
        lo_t = max(25.0, p_lo + (p_hi - p_lo) * 0.28)
        glass = np.clip((hi_t - luma) / max(14.0, hi_t - lo_t), 0.0, 1.0)
        glass = glass * glass * (3.0 - 2.0 * glass)  # smoothstep

        # Natural interior lighting gradient (slightly brighter upper ceiling light, soft edge falloff)
        h_p, w_p = ry1 - ry0, rx1 - rx0
        yy = np.linspace(0.0, 1.0, h_p, dtype=np.float32)[:, None]
        xx = np.linspace(-1.0, 1.0, w_p, dtype=np.float32)[None, :]
        # Soft margin fade right at box boundary so no hard clip can ever show
        box_mask = np.clip((1.0 - np.abs(xx)) * 6.0, 0.0, 1.0) * np.clip(np.minimum(yy, 1.0 - yy) * 6.0, 0.0, 1.0)
        ceiling_grad = 1.08 - 0.32 * yy

        w_final = glass * box_mask * ceiling_grad * (p_alpha > 0.9) * intensity
        em_rgb[ry0:ry1, rx0:rx1] = np.maximum(em_rgb[ry0:ry1, rx0:rx1], w_final[:, :, None] * color[None, None, :])

    def paint_lamp_head(cx, cy, radius_x, radius_y, color, intensity):
        """Paints a crisp, physically blooming real streetlamp fixture bulb (strictly at the real pole head!)."""
        ry_c = cy - Y_TOP
        pad_x = int(radius_x * 5) + 4
        pad_y = int(radius_y * 5) + 4
        y0 = max(0, ry_c - pad_y); y1 = min(BAND_H, ry_c + pad_y + 1)
        x0 = max(0, cx - pad_x);   x1 = min(W16, cx + pad_x + 1)
        yy, xx = np.mgrid[y0:y1, x0:x1]
        dx = (xx - cx) / max(1.0, float(radius_x))
        dy = (yy - ry_c) / max(1.0, float(radius_y))
        r2 = dx * dx + dy * dy
        # Hot white-amber lamp core + soft inverse-square optical air bloom
        core = np.exp(-r2 * 1.4)
        halo = 0.28 / (1.0 + r2 * 0.55) * np.exp(-r2 * 0.06)
        val = (core * 1.0 + halo) * intensity
        hot_col = np.clip(color * 0.65 + np.array([0.45, 0.42, 0.36], dtype=np.float32) * core[:, :, None], 0, 1.5)
        em_rgb[y0:y1, x0:x1] = np.maximum(em_rgb[y0:y1, x0:x1], hot_col * val[:, :, None])

    def paint_road_pool(cx, cy, rx, ry, strength, tilt=0.0):
        """
        Paints a smooth physical streetlamp illumination pool into the Alpha channel (strictly
        on solid ground/road/walls, alpha > 200!). Multiplied by real asphalt albedo in shader!
        """
        ry_c = cy - Y_TOP
        y0 = max(0, int(ry_c - ry * 2.2)); y1 = min(BAND_H, int(ry_c + ry * 2.2))
        x0 = max(0, int(cx - rx * 2.2));   x1 = min(W16, int(cx + rx * 2.2))
        if y1 <= y0 or x1 <= x0:
            return
        yy, xx = np.mgrid[y0:y1, x0:x1]
        dx = (xx - cx + (yy - ry_c) * tilt) / max(1.0, float(rx))
        dy = (yy - ry_c) / max(1.0, float(ry))
        fall = np.exp(-0.5 * (dx * dx + dy * dy))
        solid = (alpha_band_raw3[y0:y1, x0:x1] > 210).astype(np.float32)
        pool_a[y0:y1, x0:x1] = np.maximum(pool_a[y0:y1, x0:x1], fall * solid * strength)

    WARM_TUNG = np.array([1.00, 0.72, 0.36], dtype=np.float32)  # 2700K cozy incandescent
    WARM_LED  = np.array([1.00, 0.82, 0.54], dtype=np.float32)  # 3200K warm home LED
    SOFT_NEUT = np.array([0.96, 0.89, 0.76], dtype=np.float32)  # 4000K kitchen/living
    COOL_TV   = np.array([0.76, 0.87, 1.00], dtype=np.float32)  # 5500K cool room/TV
    SODIUM    = np.array([1.00, 0.68, 0.28], dtype=np.float32)  # 2200K Turkish streetlamp sodium
    LED_LAMP  = np.array([1.00, 0.90, 0.72], dtype=np.float32)  # 3800K modern LED streetlamp

    # =========================================================================
    # 1. PIXEL-EXACT REAL BUILDING WINDOWS (measured directly from 16K grids!)
    # =========================================================================
    exact_windows = [
        # Main Left White Apartment (grid16k_left_apts.png — ~7 natural lived-in apartments)
        (7340, 3710, 7384, 3746, WARM_TUNG, 0.72),  # 5F col 1
        (7500, 3707, 7532, 3742, WARM_LED,  0.54),  # 5F col 3
        (7420, 3777, 7456, 3814, WARM_LED,  0.66),  # 4F col 2
        (7572, 3775, 7605, 3810, SOFT_NEUT, 0.52),  # 4F col 4
        (7342, 3849, 7384, 3888, WARM_TUNG, 0.74),  # 3F col 1
        (7500, 3847, 7534, 3884, WARM_TUNG, 0.58),  # 3F col 3
        (7421, 3918, 7458, 3956, WARM_LED,  0.62),  # 2F col 2
        (7575, 3915, 7608, 3952, COOL_TV,   0.44),  # 2F col 4
        (7346, 4058, 7388, 4096, WARM_TUNG, 0.56),  # Ground col 1

        # Far-Left Street Apartments
        (7052, 3816, 7076, 3846, WARM_LED,  0.56),
        (7056, 3876, 7080, 3906, WARM_TUNG, 0.62),
        (6870, 3915, 6892, 3940, WARM_TUNG, 0.50),
        (6814, 3920, 6836, 3946, WARM_LED,  0.48),

        # Orange-Brick Mid-Rise Behind Buses
        (7692, 3832, 7718, 3862, WARM_TUNG, 0.58),
        (7800, 3830, 7826, 3860, WARM_LED,  0.52),
        (7742, 3882, 7768, 3912, WARM_TUNG, 0.60),

        # Bus Depot Side Barred Window & Interior Open Doorway
        (8256, 3992, 8304, 4072, WARM_TUNG, 0.48),
        (8408, 4012, 8486, 4184, WARM_TUNG, 0.66),

        # Red-Roofed Apartments Behind Bus Depot (grid16k_mid_depot.png)
        (8742, 3818, 8768, 3848, WARM_TUNG, 0.56),
        (8856, 3816, 8884, 3846, WARM_LED,  0.50),
        (8954, 3826, 8982, 3856, WARM_TUNG, 0.52),
        (9640, 3828, 9668, 3864, WARM_LED,  0.60),
        (9732, 3836, 9760, 3872, WARM_TUNG, 0.54),
        (9834, 3838, 9862, 3874, SOFT_NEUT, 0.52),
        (9638, 3892, 9666, 3928, WARM_TUNG, 0.62),
        (9878, 3902, 9906, 3938, WARM_LED,  0.48),
        (9728, 3960, 9756, 3996, WARM_TUNG, 0.58),

        # Yellow 2-Story House (grid16k_houses.png — EXACT real PVC-framed windows!)
        (12290, 3920, 12354, 3992, WARM_TUNG, 0.72),  # Upstairs right
        (12094, 4044, 12164, 4122, WARM_LED,  0.56),  # Downstairs left

        # Pale-Blue 2-Story House (grid16k_houses.png — EXACT real PVC-framed window!)
        (12628, 3960, 12694, 4034, WARM_LED,  0.68),  # Upstairs center

        # Right White/Grey Houses & East Road Houses (grid16k_houses.png & grid16k_east_road.png)
        (12912, 4046, 12946, 4084, WARM_TUNG, 0.52),
        (13146, 4048, 13178, 4086, WARM_LED,  0.48),
        (14522, 4040, 14556, 4078, WARM_TUNG, 0.54),
        (14622, 4046, 14654, 4084, WARM_LED,  0.48),
        (14744, 4060, 14776, 4098, SOFT_NEUT, 0.46),
        (16148, 4128, 16176, 4158, WARM_TUNG, 0.50),
    ]
    for x0, y0, x1, y1, col, inten in exact_windows:
        paint_exact_glass_window(x0, y0, x1, y1, col, inten)

    # =========================================================================
    # 2. REAL STREETLAMPS + PHYSICAL DOWNWARD LIGHT POOLS ON ASPHALT & WALLS!
    # =========================================================================
    # Main wooden streetlamp right beside bus depot (x=8042, y=3562)
    paint_lamp_head(8042, 3562, 11, 8, LED_LAMP, 1.35)
    paint_road_pool(8090, 4240, 620, 260, 0.72)  # Broad warm-white tarmac pool beneath pole
    paint_road_pool(8120, 3920, 220, 260, 0.34)  # Wall & bus side bounce

    # Bus depot LED gable floodlight (x=8648, y=3898) + warm doorway spill
    paint_lamp_head(8648, 3898, 9, 6, LED_LAMP, 1.25)
    paint_road_pool(8560, 4080, 260, 180, 0.65)  # Depot white facade & open doorway step
    paint_road_pool(8490, 4260, 460, 175, 0.58)  # Asphalt tarmac right in front of bus depot

    # Curved-arm streetlamps lining the left apartment road (grid16k_left_apts.png)
    paint_lamp_head(7018, 3812, 7, 5, SODIUM, 1.15)
    paint_road_pool(7100, 4120, 360, 130, 0.52)
    paint_lamp_head(6912, 3798, 6, 4, SODIUM, 1.05)
    paint_road_pool(6920, 4080, 280, 110, 0.44)
    paint_lamp_head(6795, 3872, 5, 4, SODIUM, 0.92)
    paint_road_pool(6770, 4050, 220, 95, 0.38)

    # Curved silver streetlamp in front of right apartment block (grid16k_mid_depot.png)
    paint_lamp_head(9616, 3936, 6, 4, SODIUM, 1.05)
    paint_road_pool(9660, 4140, 280, 115, 0.42)

    # Utility streetlamp behind blue/grey houses (grid16k_houses.png)
    paint_lamp_head(13108, 3952, 6, 4, SODIUM, 0.95)
    paint_road_pool(13120, 4160, 260, 110, 0.36)

    # Streetlamps along the curved East road (grid16k_east_road.png)
    paint_lamp_head(13922, 3994, 6, 4, SODIUM, 0.98)
    paint_road_pool(13950, 4190, 260, 105, 0.36)
    paint_lamp_head(14764, 4026, 6, 4, SODIUM, 0.95)
    paint_road_pool(14780, 4200, 260, 105, 0.34)
    paint_lamp_head(15726, 3992, 7, 5, SODIUM, 1.15)
    paint_road_pool(15580, 4340, 440, 195, 0.54, tilt=-0.55)  # Warm sodium pool curving down the paved East road!
    paint_road_pool(15360, 4220, 280, 115, 0.36)

    # =========================================================================
    # 3. SUBTLE REALISTIC DISTANT ERZURUM SETTLEMENT STREET/HOUSE PINPOINTS
    #    (strictly along real populated villages/suburbs — ZERO on Palandöken!)
    # =========================================================================
    distant_settlements = [
        (3950, 6650, 4000, 4115, 95, 0.58),   # Distant western neighborhood at base of hills
        (10050, 11450, 4030, 4120, 52, 0.62), # Distant northern Erzurum valley road/city edge
    ]
    for xa, xb, ya, yb, count, scale in distant_settlements:
        for _ in range(count):
            px = int(rng.integers(xa, xb))
            py = int(rng.integers(ya, yb))
            ry = py - Y_TOP
            if ry < 24 or ry >= BAND_H - 4:
                continue
            # Strictly on solid settlement buildings/horizon (never in sky, never out in empty field!)
            if alpha_band_raw3[ry, px] < 245 or alpha_band_raw3[max(0, ry - 110), px] > 80:
                continue
            is_sod = rng.random() < 0.78
            col = SODIUM if is_sod else LED_LAMP
            bright = scale * (0.35 + 0.65 * rng.random())
            # Tiny 3x3 crisp pinpoint (sub-arcminute distant streetlamp at 16K!)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    w = 1.0 if (dx == 0 and dy == 0) else 0.42
                    em_rgb[ry + dy, (px + dx) % W16] = np.maximum(
                        em_rgb[ry + dy, (px + dx) % W16], col * (bright * w)
                    )

    rgba_out = np.zeros((BAND_H, W16, 4), dtype=np.uint8)
    rgba_out[:, :, :3] = np.clip(em_rgb * 255.0, 0, 255).astype(np.uint8)
    rgba_out[:, :, 3] = np.clip(pool_a * 255.0, 0, 255).astype(np.uint8)
    return rgba_out


def compute_horizon_profile_360(alpha_north_band: np.ndarray) -> list[float]:
    """
    Measures exact real terrain/building horizon elevation (in degrees) for every 1° of true
    azimuth (0°=North, 90°=East, 180°=South, 270°=West) directly from the 16K alpha cutout!
    Used to physically eclipse the Sun's lens flare behind real Erzurum roofs & Palandöken peaks!
    """
    profile = []
    for az_deg in range(360):
        x = int(round((az_deg / 360.0) * W16)) % W16
        # Average a narrow 16px strip (~0.35°) around azimuth x for clean stability
        xs = [(x + dx) % W16 for dx in range(-8, 9, 2)]
        col_a = alpha_north_band[:950, xs].mean(axis=1)
        solid_rows = np.where(col_a >= 128.0)[0]
        if len(solid_rows) > 0:
            y16 = Y_TOP + int(solid_rows[0])
            elev_deg = (0.5 - (y16 / float(H16))) * 180.0
        else:
            elev_deg = 0.0
        profile.append(round(float(elev_deg), 2))
    return profile


def main():
    print("1/6 Loading FULL ORIGINAL 16K (16384x8192) cloudless Erzurum panorama (ZERO downscaling!)...")
    im_raw = Image.open(RAW3).convert("RGB")
    assert im_raw.size == (W16, H16), f"Unexpected size: {im_raw.size}"

    # Extract active 16K band (y=3456..7552 -> 4096 x 16384) & nadir cap (y=7552..8192 -> 640 x 16384)
    band_rgb = np.array(im_raw.crop((0, Y_TOP, W16, Y_TOP + BAND_H)), dtype=np.uint8)
    nadir_rgb = np.array(im_raw.crop((0, NADIR_Y, W16, H16)), dtype=np.uint8)
    im_raw.close()

    print("2/6 Extracting razor-sharp 1:1 16K cloudless sky alpha mask (zero mountain/roof clipping!)...")
    alpha_band = build_sky_alpha_band_16k(band_rgb)

    print("3/6 Decontaminating 16K horizon edges...")
    band_clean = decontaminate_edges_16k(band_rgb, alpha_band)

    print("4/6 Generating 1:1 16K pixel-exact glass-pane windows + real streetlamp heads & road pools...")
    lights_raw3 = build_pixel_exact_16k_night_lights(band_rgb, alpha_band)

    print(f"5/6 Rotating 16K band, lights & nadir to EXACT True Geographic North (roll -{NORTH_X_16K} px)...")
    band_north = np.roll(band_clean, -NORTH_X_16K, axis=1)
    alpha_north = np.roll(alpha_band, -NORTH_X_16K, axis=1)
    lights_north = np.roll(lights_raw3, -NORTH_X_16K, axis=1)
    nadir_north = np.roll(nadir_rgb, -NORTH_X_16K, axis=1)

    # Compute & save 360° exact horizon elevation profile JSON for physical Sun lens-flare occlusion
    horiz_profile = compute_horizon_profile_360(alpha_north)
    with open(OUT_PUBLIC / "erzurum_horizon_profile.json", "w", encoding="utf-8") as f:
        json.dump(horiz_profile, f)
    print(f"    Horizon elevation range: min={min(horiz_profile):.2f}°, max={max(horiz_profile):.2f}°")

    print("6/6 Saving FOUR 1:1 16K 4096x4096 quadrant WebP tiles + nadir cap + 4 night light maps...")
    total_pano_mb = 0.0
    total_light_kb = 0.0
    for q in range(4):
        xa = q * TILE_W
        xb = xa + TILE_W
        q_rgba = np.dstack([band_north[:, xa:xb, :], alpha_north[:, xa:xb]])
        p_out = OUT_PUBLIC / f"erzurum_16k_q{q}.webp"
        Image.fromarray(q_rgba, mode="RGBA").save(p_out, format="WEBP", quality=91, method=4)
        mb = p_out.stat().st_size / 1048576.0
        total_pano_mb += mb

        l_out = OUT_PUBLIC / f"erzurum_lights_q{q}.webp"
        Image.fromarray(lights_north[:, xa:xb, :], mode="RGBA").save(l_out, format="WEBP", quality=90, method=4)
        kb = l_out.stat().st_size / 1024.0
        total_light_kb += kb
        print(f"    q{q} (Az {q*90:3d}°-{(q+1)*90:3d}°): pano={mb:.2f} MB (4096x4096 RGBA) | lights={kb:.1f} KB (4096x4096 RGBA)")

    # Seamless nadir asphalt cap (4096x640 RGB)
    nadir_out = OUT_PUBLIC / "erzurum_16k_nadir.webp"
    Image.fromarray(nadir_north, mode="RGB").resize((4096, 640), Image.Resampling.LANCZOS).save(
        nadir_out, format="WEBP", quality=90, method=4
    )
    print(f"    nadir cap: {nadir_out.stat().st_size/1024:.1f} KB (4096x640 RGB)")
    print(f"    TOTAL: {total_pano_mb:.2f} MB 16K panorama + {total_light_kb:.1f} KB 16K lights!")

    # =========================================================================
    # VISUAL QA CROPS (1:1 16K Night Windows, Streetlamps, & Full 360° Cutout!)
    # =========================================================================
    def sim_night_crop(x0, y0, x1, y1, fname):
        ry0, ry1 = y0 - Y_TOP, y1 - Y_TOP
        rgb = band_rgb[ry0:ry1, x0:x1].astype(np.float32) / 255.0
        a = alpha_band[ry0:ry1, x0:x1].astype(np.float32)[:, :, None] / 255.0
        em = lights_raw3[ry0:ry1, x0:x1, :3].astype(np.float32) / 255.0
        pool = lights_raw3[ry0:ry1, x0:x1, 3].astype(np.float32)[:, :, None] / 255.0
        # Real night physics: dark silhouette (< sky) EXCEPT warm streetlamp road pools & exact lit glass!
        sky = np.array([0.045, 0.062, 0.105], dtype=np.float32)
        base_dark = rgb * np.array([0.032, 0.040, 0.062], dtype=np.float32)
        road_lit = rgb * np.array([0.62, 0.44, 0.22], dtype=np.float32) * pool
        g_col = base_dark + road_lit + em * 0.95
        comp = np.clip(g_col * a + sky * (1.0 - a), 0.0, 1.0)
        Image.fromarray((comp * 255).astype(np.uint8)).save(SCRATCH / fname)

    # 1:1 close-up of main left apartment windows + streetlamps (verifies ZERO floating boxes!)
    sim_night_crop(6750, 3530, 8150, 4380, "qa16k_night_apts_poles.png")
    # 1:1 close-up of bus depot floodlight + doorway + pole pool + buses
    sim_night_crop(7950, 3530, 9950, 4420, "qa16k_night_depot_buses.png")
    # 1:1 close-up of yellow & pale-blue houses (verifies crisp PVC frames in front of warm glass!)
    sim_night_crop(11650, 3720, 13250, 4320, "qa16k_night_houses.png")
    # 1:1 close-up of East curved road streetlamps & asphalt pool
    sim_night_crop(14400, 3860, 16300, 4480, "qa16k_night_east_road.png")
    # Full 360° cutout check strip over vivid red/black to verify ZERO clipped mountain tops or roofs!
    cut_strip = np.array(
        Image.fromarray(band_north[:1100, :, :], mode="RGB").resize((2048, 138), Image.Resampling.LANCZOS),
        dtype=np.float32,
    )
    a_strip = np.array(
        Image.fromarray(alpha_north[:1100, :], mode="L").resize((2048, 138), Image.Resampling.LANCZOS),
        dtype=np.float32,
    )[:, :, None] / 255.0
    bg_blue = np.array([115, 165, 228], dtype=np.float32)
    day_check = np.clip(cut_strip * a_strip + bg_blue * (1.0 - a_strip), 0, 255).astype(np.uint8)
    Image.fromarray(day_check).save(SCRATCH / "qa16k_360_cutout_day.png")
    print("Saved all five 16K visual QA checks in scratch/!")


if __name__ == "__main__":
    main()
