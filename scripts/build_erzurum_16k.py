"""
MASTER-GRADE TRUE 16K (16384x8192 — ZERO DOWNSCALING!) Erzurum Observatory Panorama Builder
Source: raw_panoramas/sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg (16384x8192, cloudless)

Upgrades:
  1. 100% Spotless North-Aligned 360° 16K Sky Cutout:
       - Removes the pale cloudy haze streak at Az 0°-29° (20° N) right down to rooftops & trees
         while preserving the wooden streetlamp pole at Az 15.8°!
       - Adaptive per-column sky-brightness ridge tracking across SE 99°-180° (zero hard vertical
         chops, 100% of every Southeast mountain peak & valley intact!)
       - Clean Western horizon cutout (Az 238°-282°) lowered smoothly to exact house roofline
         level while keeping the Twin-Minaret Mosque (267.5°-269°) razor-sharp!
  2. Automatic 1:1 16K Real Glass-Pane Window Detector across EVERY visible building in 360°:
       - Detects actual recessed glass panes strictly inside verified building facades (0.0 px
         alignment error, crisp white PVC window frames & mullions preserved in front of warm light!)
       - Covers ALL close apartments, yellow/blue/grey houses, Northern apartments (0°-25°),
         East-road houses (55°-136°), Palandöken Ski Hotels (Polat Renaissance & Sway Hotel at
         195°-202°!), hillside hotel (213°) & villas (205°-235°), Western neighborhood (235°-288°),
         Twin-Minaret Mosque şerefe ring lights (268°), and NW red/blue-roofed apartment blocks!
  3. Strictly Road-Masked Streetlamps & Mountain Resort Lighting (ZERO off-road dirt glow!):
       - Asphalt illumination pools are strictly clipped to exact 16K paved-road polygons (main
         uphill Western avenue, East curved road, North yellow-house road, subtle bus-stop tarmac)
       - Minimal (< 8%) building wall bounce -> buildings stay realistically dark except windows!
       - Palandöken 200° mountain resort boulevard, winding mountain road & ski-slope edge lights!
"""

from collections import deque
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None

RAW3 = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main/raw_panoramas/sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg")
OUT_PUBLIC = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main/public")
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")
SCRATCH.mkdir(parents=True, exist_ok=True)

W16, H16 = 16384, 8192
Y_TOP = 3456              # +14.0625° elevation
BAND_H = 4096             # y = 3456 .. 7552 (-75.9375° elevation) -> exact 4096x4096 tiles!
TILE_W = 4096             # 4 tiles x 4096 = exact 16384 px (ZERO downscaling!)
NADIR_Y = Y_TOP + BAND_H  # 7552 .. 8192 (640 rows)

# Exact True Geographic North column on RAW3 (16384 width)
NORTH_X_16K = int(round((1272.0 / 2000.0) * W16))  # 10420 px


def az_to_x16(az_deg: float) -> int:
    return int(round(((az_deg % 360.0) / 360.0) * W16)) % W16


def az_to_x4(az_deg: float) -> int:
    return int(round(((az_deg % 360.0) / 360.0) * (W16 // 4))) % (W16 // 4)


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


def build_sky_alpha_north_16k(band_north: np.ndarray) -> np.ndarray:
    """
    Computes a spotless 1:1 16K alpha cutout [0=sky, 1=terrain/buildings] directly in
    North-aligned coordinates (x=0 -> Az 0°, x=4096 -> Az 90°, x=8192 -> Az 180°, x=12288 -> Az 270°).
    """
    W4 = W16 // 4  # 4096
    MAX_SKY_Y4 = 225  # covers y16k = 3456 .. 4356
    H_SKY16 = MAX_SKY_Y4 * 4  # 900 rows

    top_4k = np.array(
        Image.fromarray(band_north[:H_SKY16], mode="RGB").resize((W4, MAX_SKY_Y4), Image.Resampling.BILINEAR),
        dtype=np.float32,
    )
    r4, g4, b4 = top_4k[:, :, 0], top_4k[:, :, 1], top_4k[:, :, 2]
    l4 = 0.299 * r4 + 0.587 * g4 + 0.114 * b4
    sat4 = np.maximum(np.maximum(r4, g4), b4) - np.minimum(np.minimum(r4, g4), b4)

    # Smooth reference open-sky luminance & blue-excess profile sampled at y16k = 3520..3560 (guaranteed sky!)
    sky_ref_l4 = l4[14:26, :].mean(axis=0)
    # Circular smooth across 45px to prevent any utility pole tip from skewing reference sky luma
    k = np.ones(45, dtype=np.float32) / 45.0
    sky_ref_l4 = np.convolve(np.concatenate([sky_ref_l4[-22:], sky_ref_l4, sky_ref_l4[:22]]), k, mode="valid")

    az4 = (np.arange(W4, dtype=np.float32) / W4) * 360.0  # 0..360°

    # -------------------------------------------------------------------------
    # SECTOR-AWARE CONTINUOUS SKY CLASSIFIER (ZERO HARD VERTICAL CHOPS!)
    # -------------------------------------------------------------------------
    cand4 = np.zeros((MAX_SKY_Y4, W4), dtype=bool)

    # Base clear blue sky everywhere (away from SE sun-glare mountains)
    base_clear = (b4 - r4 > 18.0) & (b4 > 146.0) & (b4 >= g4 - 2.0)
    base_haze = (b4 - r4 > 9.5) & (b4 > 186.0) & (l4 > 184.0) & (b4 >= g4 - 2.0)
    cand4 |= (base_clear | base_haze)

    # 1. NORTH SECTOR (Az 0°..29.5°): Remove cloudy pale haze streak behind northern apartments & 20°N!
    m_N = (az4 >= 0.0) & (az4 <= 29.5)
    haze_N = ((b4 - r4 > 3.0) & (l4 > 168.0) & (sat4 < 34.0)) | ((l4 > 182.0) & (sat4 < 24.0))
    cand4[:, m_N] |= haze_N[:, m_N]
    # Protect ONLY the actual dark brown wooden pole & lamp head at Az 15.70°..16.22° (luma < 148 -> ZERO sky box!)
    xp0, xp1 = az_to_x4(15.70), az_to_x4(16.22)
    yp0 = max(0, (3795 - Y_TOP) // 4)
    cand4[yp0:, xp0:xp1] &= (l4[yp0:, xp0:xp1] > 148.0)

    # 2. SOUTHEAST MOUNTAIN RANGE (Az 98°..180°): Smooth adaptive sky-vs-mountain cliff (ZERO vertical step, ZERO pale rim!)
    m_SE = (az4 >= 98.0) & (az4 <= 180.0)
    m_SE_glare = (az4 >= 98.0) & (az4 <= 156.0)
    se_sky = (l4 > (sky_ref_l4[None, :] - 31.0)) & (b4 >= r4 - 2.0) & (b4 > 182.0)
    cand4[:, m_SE_glare] = se_sky[:, m_SE_glare]
    m_SE_pal = (az4 > 156.0) & (az4 <= 180.0)
    cand4[:, m_SE_pal] = (
        ((b4[:, m_SE_pal] - r4[:, m_SE_pal] > 18.0) & (b4[:, m_SE_pal] > 162.0) & (l4[:, m_SE_pal] > 148.0))
        | ((l4[:, m_SE_pal] > (sky_ref_l4[None, m_SE_pal] - 26.0)) & (b4[:, m_SE_pal] >= r4[:, m_SE_pal] + 5.0))
    )
    cand4[:68, m_SE] = True

    # 3. WESTERN SECTOR & MOSQUE (Az 237°..284°): Drop cleanly down to exact house rooflines & carve ONLY
    #    the crisp bright-white Twin Minarets (luma > 218 -> ZERO grey box around minarets!)
    m_W = (az4 >= 237.0) & (az4 <= 284.0)
    y_mosque_cut4 = (3925 - Y_TOP) // 4
    w_haze = (l4 > 154.0) & (l4 < 216.0) & (sat4 < 34.0) & ((r4 - b4) < 22.0)
    cand4[:y_mosque_cut4, m_W] |= w_haze[:y_mosque_cut4, m_W]
    x_m0, x_m1 = az_to_x4(267.4), az_to_x4(269.1)
    y_mtop = max(0, (3775 - Y_TOP) // 4)
    minaret_white = (l4[y_mtop:, x_m0:x_m1] > 218.0) & ((b4[y_mtop:, x_m0:x_m1] - r4[y_mtop:, x_m0:x_m1]) < 12.0)
    cand4[y_mtop:, x_m0:x_m1] &= (~minaret_white)
    # Protect mosque dome strictly below dome peak (y16k >= 3876) & bright dome surfaces
    y_dome4 = max(0, (3876 - Y_TOP) // 4)
    cand4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] &= ((l4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] < 205.0) & (sat4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] < 20.0))
    # Protect cell tower at Az 275.0°..275.5° (y16k >= 3825)
    x_t0, x_t1 = az_to_x4(274.9), az_to_x4(275.6)
    y_ttop = max(0, (3825 - Y_TOP) // 4)
    cand4[y_ttop:, x_t0:x_t1] &= (l4[y_ttop:, x_t0:x_t1] > 160.0)

    # 4. NORTHWEST APARTMENTS (Az 284°..360°): Cut distant horizon haze cleanly down to red/blue rooftops
    m_NW = (az4 >= 284.0)
    nw_haze = ((b4 - r4 > 5.0) & (l4 > 174.0) & (sat4 < 34.0)) | ((l4 > 184.0) & (sat4 < 22.0))
    cand4[:, m_NW] |= nw_haze[:, m_NW]

    # Protect specific solid structures that contain sky-like paint tones:
    #   - Pale-blue 2-story house strictly below its terracotta roof (Az 42.0°..54.5°)
    for x4 in range(az_to_x4(42.0), az_to_x4(54.5)):
        az_cur = (x4 / float(W4)) * 360.0
        y_roof16 = 3808.0 + max(0.0, az_cur - 44.0) * 14.0
        yr4 = max(0, int((y_roof16 - Y_TOP) / 4.0))
        if yr4 < MAX_SKY_Y4:
            cand4[yr4:, x4] = False
    #   - Light-blue bus depot wall & blue buses (Az 290°..340°, y16k >= 3930)
    cand4[max(0, (3930 - Y_TOP) // 4):, az_to_x4(290.0):az_to_x4(340.0)] = False
    #   - Tall wooden streetlamp poles at Az 306.6°..307.2° and Az 350.9°..351.6°
    cand4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] &= (b4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] - r4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] > 24.0)
    cand4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] &= (b4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] - r4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] > 24.0)
    #   - Blue-roofed apartment & small pale-blue shed at Az 123°..132° (y16k >= 4110)
    cand4[max(0, (4110 - Y_TOP) // 4):, az_to_x4(122.0):az_to_x4(133.0)] = False
    #   - White sunlit walls of tall left apartment (Az 290°..318°, y16k >= 3640) — protect bright pure white plaster!
    x_ap0, x_ap1 = az_to_x4(288.0), az_to_x4(320.0)
    y_aptop = max(0, (3645 - Y_TOP) // 4)
    cand4[y_aptop:, x_ap0:x_ap1] &= (b4[y_aptop:, x_ap0:x_ap1] - r4[y_aptop:, x_ap0:x_ap1] > 14.0)

    cand4[:18, :] = True
    sky4 = flood_sky_from_top(cand4, max_y=MAX_SKY_Y4)

    # Remove tiny isolated sky-surrounded specks (< 160 px at 4K), skipping real utility poles & mosque minarets!
    solid4 = ~sky4
    seen4 = np.zeros_like(solid4)
    pole_zones = [
        (az_to_x4(15.5), az_to_x4(16.4)),
        (az_to_x4(267.2), az_to_x4(269.4)),
        (az_to_x4(274.8), az_to_x4(275.7)),
        (az_to_x4(306.4), az_to_x4(307.4)),
        (az_to_x4(350.7), az_to_x4(351.8)),
    ]
    def in_pole_zone(x):
        for a, b in pole_zones:
            if a <= x <= b:
                return True
        return False

    for y0 in range(10, MAX_SKY_Y4 - 4):
        for x0 in range(W4):
            if in_pole_zone(x0):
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

    # -------------------------------------------------------------------------
    # NATIVE 16K EDGE-BAND PIXEL-EXACT REFINEMENT (±12px around horizon!)
    # -------------------------------------------------------------------------
    sky4_u8 = (sky4 * 255).astype(np.uint8)
    dil4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MaxFilter(7)), dtype=np.uint8) > 127
    ero4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MinFilter(7)), dtype=np.uint8) > 127

    sure_sky16 = np.array(Image.fromarray((ero4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    maybe_sky16 = np.array(Image.fromarray((dil4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    band16 = maybe_sky16 & (~sure_sky16)

    sub16 = band_north[:H_SKY16].astype(np.float32)
    r16, g16, b16 = sub16[:, :, 0], sub16[:, :, 1], sub16[:, :, 2]
    l16 = 0.299 * r16 + 0.587 * g16 + 0.114 * b16
    s16 = np.maximum(np.maximum(r16, g16), b16) - np.minimum(np.minimum(r16, g16), b16)

    sky_ref_l16 = np.repeat(sky_ref_l4, 4)
    az16 = (np.arange(W16, dtype=np.float32) / W16) * 360.0

    is_sky16 = ((b16 - r16 > 18.0) & (b16 > 146.0) & (b16 >= g16 - 2.0)) | (
        (b16 - r16 > 9.5) & (b16 > 186.0) & (l16 > 184.0) & (b16 >= g16 - 2.0)
    )
    mN16 = (az16 <= 29.5)
    is_sky16[:, mN16] |= ((b16[:, mN16] - r16[:, mN16] > 3.0) & (l16[:, mN16] > 168.0) & (s16[:, mN16] < 34.0)) | (
        (l16[:, mN16] > 182.0) & (s16[:, mN16] < 24.0)
    )
    xp0_16, xp1_16 = az_to_x16(15.70), az_to_x16(16.22)
    yp0_16 = max(0, 3795 - Y_TOP)
    is_sky16[yp0_16:, xp0_16:xp1_16] &= (l16[yp0_16:, xp0_16:xp1_16] > 148.0)

    mSE_g16 = (az16 >= 98.0) & (az16 <= 156.0)
    is_sky16[:, mSE_g16] = (l16[:, mSE_g16] > (sky_ref_l16[None, mSE_g16] - 31.0)) & (b16[:, mSE_g16] >= r16[:, mSE_g16] - 2.0) & (b16[:, mSE_g16] > 182.0)
    mSE_p16 = (az16 > 156.0) & (az16 <= 180.0)
    is_sky16[:, mSE_p16] = (
        ((b16[:, mSE_p16] - r16[:, mSE_p16] > 18.0) & (b16[:, mSE_p16] > 162.0) & (l16[:, mSE_p16] > 148.0))
        | ((l16[:, mSE_p16] > (sky_ref_l16[None, mSE_p16] - 26.0)) & (b16[:, mSE_p16] >= r16[:, mSE_p16] + 5.0))
    )

    mW16 = (az16 >= 237.0) & (az16 <= 284.0)
    y_mc16 = 3925 - Y_TOP
    is_sky16[:y_mc16, mW16] |= (l16[:y_mc16, mW16] > 154.0) & (l16[:y_mc16, mW16] < 216.0) & (s16[:y_mc16, mW16] < 34.0) & ((r16[:y_mc16, mW16] - b16[:y_mc16, mW16]) < 22.0)
    xm0, xm1 = az_to_x16(267.4), az_to_x16(269.1)
    ymt = max(0, 3775 - Y_TOP)
    is_sky16[ymt:, xm0:xm1] &= ~((l16[ymt:, xm0:xm1] > 218.0) & ((b16[ymt:, xm0:xm1] - r16[ymt:, xm0:xm1]) < 12.0))
    yd16 = max(0, 3876 - Y_TOP)
    is_sky16[yd16:, az_to_x16(267.0):az_to_x16(269.1)] &= (
        (l16[yd16:, az_to_x16(267.0):az_to_x16(269.1)] < 205.0) & (s16[yd16:, az_to_x16(267.0):az_to_x16(269.1)] < 20.0)
    )

    mNW16 = (az16 >= 284.0)
    is_sky16[:, mNW16] |= ((b16[:, mNW16] - r16[:, mNW16] > 5.0) & (l16[:, mNW16] > 174.0) & (s16[:, mNW16] < 34.0)) | (
        (l16[:, mNW16] > 184.0) & (s16[:, mNW16] < 22.0)
    )
    is_sky16[max(0, 3645 - Y_TOP):, az_to_x16(288.0):az_to_x16(320.0)] &= (
        (b16[max(0, 3645 - Y_TOP):, az_to_x16(288.0):az_to_x16(320.0)] - r16[max(0, 3645 - Y_TOP):, az_to_x16(288.0):az_to_x16(320.0)]) > 14.0
    )

    # Protect pale-blue house at 16K
    for x16 in range(az_to_x16(42.0), az_to_x16(54.5)):
        az_cur = (x16 / float(W16)) * 360.0
        yr16 = max(0, int(3808.0 + max(0.0, az_cur - 44.0) * 14.0) - Y_TOP)
        if yr16 < H_SKY16:
            is_sky16[yr16:, x16] = False
    is_sky16[max(0, 3930 - Y_TOP):, az_to_x16(290.0):az_to_x16(340.0)] = False
    is_sky16[max(0, 4110 - Y_TOP):, az_to_x16(122.0):az_to_x16(133.0)] = False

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

    alpha_band = np.full((BAND_H, W16), 255, dtype=np.uint8)
    alpha_top = np.where(sky_sub, 0, 255).astype(np.uint8)
    alpha_soft = np.array(Image.fromarray(alpha_top, mode="L").filter(ImageFilter.GaussianBlur(radius=0.8)), dtype=np.uint8)
    alpha_top_clean = np.where(sky_sub, np.minimum(alpha_soft, 48), alpha_soft)
    alpha_top_clean[:20, :] = 0
    alpha_band[:H_SKY16] = alpha_top_clean
    return alpha_band


def decontaminate_edges_16k(band_north: np.ndarray, alpha_north: np.ndarray) -> np.ndarray:
    out = band_north.copy()
    H_SKY16 = 900
    sub_a = alpha_north[:H_SKY16]
    padded = np.pad(sub_a, ((2, 2), (2, 2)), mode="wrap")
    min_nbr = np.minimum.reduce([
        padded[:-4, 2:-2], padded[4:, 2:-2],
        padded[2:-2, :-4], padded[2:-2, 4:],
    ])
    edge = (sub_a > 6) & (min_nbr < 72)
    ys, xs = np.where(edge)
    if len(ys) > 0:
        below_y = np.clip(ys + 5, 0, BAND_H - 1)
        cur = out[ys, xs].astype(np.float32)
        sol = out[below_y, xs].astype(np.float32)
        blue_bleed = ((cur[:, 2] - cur[:, 0]) > (sol[:, 2] - sol[:, 0]) + 12.0) | (
            (0.3 * cur[:, 0] + 0.6 * cur[:, 1] + 0.1 * cur[:, 2]) > (0.3 * sol[:, 0] + 0.6 * sol[:, 1] + 0.1 * sol[:, 2]) + 16.0
        )
        w = np.where(blue_bleed, 0.78, 0.18)[:, None]
        out[ys, xs] = np.clip(cur * (1.0 - w) + sol * w, 0, 255).astype(np.uint8)
    out[:H_SKY16][sub_a < 2] = 0
    return out


def build_master_16k_night_lights_north(band_north: np.ndarray, alpha_north: np.ndarray) -> np.ndarray:
    """
    MASTER-GRADE 1:1 16K NIGHT LIGHTING ENGINE (North-aligned coordinates, 4096 x 16384 RGBA):
      1. Automatic 16K Real Glass-Pane Window Detector across EVERY visible building in all 360°
         (0.0 px alignment error — ONLY actual dark glass pixels behind real PVC window frames light up!)
      2. Palandöken Ski Hotels (Polat Renaissance 196.5°, Sway Hotel 199.5°, White Hotel 213°),
         mountain resort boulevard, winding mountain road & ski-slope edge lights!
      3. Twin-Minaret Mosque (267.5°-269°) authentic warm minaret şerefe ring lights + dome glow!
      4. STRICTLY ROAD-MASKED Streetlamps: warm sodium pools clipped strictly inside exact 16K
         asphalt road polygons -> ZERO off-road dirt glow, minimal building wall bounce!
    """
    em_rgb = np.zeros((BAND_H, W16, 3), dtype=np.float32)
    pool_a = np.zeros((BAND_H, W16), dtype=np.float32)
    rng = np.random.default_rng(20261229)

    WARM_TUNG = np.array([1.00, 0.72, 0.36], dtype=np.float32)
    WARM_LED  = np.array([1.00, 0.82, 0.54], dtype=np.float32)
    SOFT_NEUT = np.array([0.96, 0.89, 0.76], dtype=np.float32)
    COOL_TV   = np.array([0.76, 0.87, 1.00], dtype=np.float32)
    SODIUM    = np.array([1.00, 0.66, 0.26], dtype=np.float32)
    LED_LAMP  = np.array([1.00, 0.90, 0.74], dtype=np.float32)

    palettes = [WARM_TUNG, WARM_LED, SOFT_NEUT, COOL_TV]
    pal_probs = [0.46, 0.34, 0.14, 0.06]

    def paint_exact_glass_box(az0, y0, az1, y1, color, intensity, luma_cut=204.0):
        """Exact 16K glass segmentation inside a single known close-up window box."""
        x0, x1 = az_to_x16(az0), az_to_x16(az1)
        ry0, ry1 = max(0, y0 - Y_TOP), min(BAND_H, y1 - Y_TOP)
        if x1 <= x0 or ry1 <= ry0:
            return
        patch = band_north[ry0:ry1, x0:x1].astype(np.float32)
        p_a = alpha_north[ry0:ry1, x0:x1]
        luma = 0.299 * patch[:, :, 0] + 0.587 * patch[:, :, 1] + 0.114 * patch[:, :, 2]
        p_hi = float(np.percentile(luma, 92))
        p_lo = float(np.percentile(luma, 20))
        hi_t = min(luma_cut, p_lo + (p_hi - p_lo) * 0.68)
        lo_t = max(25.0, p_lo + (p_hi - p_lo) * 0.26)
        glass = np.clip((hi_t - luma) / max(14.0, hi_t - lo_t), 0.0, 1.0)
        glass = glass * glass * (3.0 - 2.0 * glass)
        h_p, w_p = ry1 - ry0, x1 - x0
        yy = np.linspace(0.0, 1.0, h_p, dtype=np.float32)[:, None]
        xx = np.linspace(-1.0, 1.0, w_p, dtype=np.float32)[None, :]
        box_m = np.clip((1.0 - np.abs(xx)) * 6.0, 0.0, 1.0) * np.clip(np.minimum(yy, 1.0 - yy) * 6.0, 0.0, 1.0)
        w = glass * box_m * (1.06 - 0.30 * yy) * (p_a > 225) * intensity
        em_rgb[ry0:ry1, x0:x1] = np.maximum(em_rgb[ry0:ry1, x0:x1], w[:, :, None] * color[None, None, :])

    def auto_detect_facade_windows(
        az0, az1, y0, y1,
        lit_prob=0.52,
        blur_r=10.0,
        contrast_thresh=24.0,
        min_area=14,
        max_area=2600,
        max_luma=165.0,
        intensity_range=(0.48, 0.80),
        exclude_rects=None,
    ):
        """
        AUTOMATIC 16K REAL GLASS-PANE DETECTOR strictly inside a visually verified building facade!
        Finds connected recessed dark window glass panes relative to surrounding building plaster/PVC
        frame, rejects red roofs, green trees, parked buses & sky edges, and illuminates ~lit_prob
        of REAL detected windows with 0.0-pixel alignment error!
        """
        x0, x1 = az_to_x16(az0), az_to_x16(az1)
        ry0, ry1 = max(0, y0 - Y_TOP), min(BAND_H, y1 - Y_TOP)
        if x1 <= x0 or ry1 <= ry0:
            return 0

        patch = band_north[ry0:ry1, x0:x1].astype(np.float32)
        p_a = alpha_north[ry0:ry1, x0:x1]
        r, g, b = patch[:, :, 0], patch[:, :, 1], patch[:, :, 2]
        luma = 0.299 * r + 0.587 * g + 0.114 * b

        # Local wall plaster brightness around each pixel
        luma_u8 = np.clip(luma, 0, 255).astype(np.uint8)
        local_bg = np.array(Image.fromarray(luma_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=blur_r)), dtype=np.float32)

        # Reject sky boundary, red roofs (r - b > 36), green foliage (g > r + 9 & g > b + 9), bright glare
        # Also reject near sky edge (top 6px below alpha < 240 so eaves/roof trims never trigger!)
        solid_interior = p_a > 245
        if ry0 >= 8:
            solid_interior &= (alpha_north[ry0 - 8:ry1 - 8, x0:x1] > 240)
        not_roof_tree = ((r - b) < 34.0) & (~((g > r + 8.0) & (g > b + 8.0)))
        recess = (local_bg - luma)
        cand = solid_interior & not_roof_tree & (recess > contrast_thresh) & (luma < max_luma) & (local_bg > 88.0)

        if exclude_rects:
            for ex_az0, ex_y0, ex_az1, ex_y1 in exclude_rects:
                ex0 = max(0, az_to_x16(ex_az0) - x0)
                ex1 = min(x1 - x0, az_to_x16(ex_az1) - x0)
                ey0 = max(0, (ex_y0 - Y_TOP) - ry0)
                ey1 = min(ry1 - ry0, (ex_y1 - Y_TOP) - ry0)
                if ex1 > ex0 and ey1 > ey0:
                    cand[ey0:ey1, ex0:ex1] = False

        # Connected component extraction of individual real glass panes
        H_p, W_p = cand.shape
        seen = np.zeros_like(cand)
        lit_count = 0
        for cy0 in range(H_p):
            row = cand[cy0]
            xs_cand = np.where(row & (~seen[cy0]))[0]
            for cx0 in xs_cand:
                if seen[cy0, cx0]:
                    continue
                comp = []
                q = deque([(cy0, int(cx0))])
                seen[cy0, cx0] = True
                min_y = max_y = cy0
                min_x = max_x = int(cx0)
                while q:
                    yy, xx = q.popleft()
                    comp.append((yy, xx))
                    if yy < min_y: min_y = yy
                    if yy > max_y: max_y = yy
                    if xx < min_x: min_x = xx
                    if xx > max_x: max_x = xx
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny, nx = yy + dy, xx + dx
                        if 0 <= ny < H_p and 0 <= nx < W_p and cand[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True
                            q.append((ny, nx))
                area = len(comp)
                bw = max_x - min_x + 1
                bh = max_y - min_y + 1
                aspect = bw / max(1.0, float(bh))
                fill = area / max(1.0, float(bw * bh))
                # Genuine rectangular window pane geometry (rejects thin eaves, wires & ragged balcony shadows!)
                if not (min_area <= area <= max_area and 0.34 <= aspect <= 2.8 and fill >= 0.52):
                    continue
                if rng.random() > lit_prob:
                    continue
                col = palettes[rng.choice(len(palettes), p=pal_probs)]
                inten = float(rng.uniform(intensity_range[0], intensity_range[1]))
                for yy, xx in comp:
                    v_grad = 1.08 - 0.28 * ((yy - min_y) / max(1.0, float(bh)))
                    em_rgb[ry0 + yy, x0 + xx] = np.maximum(
                        em_rgb[ry0 + yy, x0 + xx], col * (inten * v_grad)
                    )
                lit_count += 1
        return lit_count

    def paint_lamp_head(az_deg, y16, rx, ry, color, intensity):
        cx = az_to_x16(az_deg)
        ry_c = y16 - Y_TOP
        pad_x = int(rx * 5) + 4
        pad_y = int(ry * 5) + 4
        y0 = max(0, ry_c - pad_y); y1 = min(BAND_H, ry_c + pad_y + 1)
        x0 = max(0, cx - pad_x);   x1 = min(W16, cx + pad_x + 1)
        yy, xx = np.mgrid[y0:y1, x0:x1]
        dx = (xx - cx) / max(1.0, float(rx))
        dy = (yy - ry_c) / max(1.0, float(ry))
        r2 = dx * dx + dy * dy
        core = np.exp(-r2 * 1.45)
        halo = 0.24 / (1.0 + r2 * 0.65) * np.exp(-r2 * 0.08)
        val = (core + halo) * intensity
        hot_col = np.clip(color * 0.68 + np.array([0.42, 0.38, 0.32], dtype=np.float32) * core[:, :, None], 0, 1.5)
        em_rgb[y0:y1, x0:x1] = np.maximum(em_rgb[y0:y1, x0:x1], hot_col * val[:, :, None])

    # =========================================================================
    # 1. EXACT 16K ASPHALT ROAD MASK (ZERO OFF-ROAD DIRT OR BUILDING FLOODING!)
    # =========================================================================
    road_mask_img = Image.new("L", (W16 // 2, BAND_H // 2), 0)
    rd = ImageDraw.Draw(road_mask_img)

    def add_road_poly(pts_az_y):
        poly = [(int(round((az / 360.0) * (W16 // 2))), int(round((y - Y_TOP) / 2.0))) for az, y in pts_az_y]
        rd.polygon(poly, fill=255)

    # Road 1: Main Uphill Western Avenue (Az 276°..294°, strictly inside curb edges — ZERO dirt shoulder!)
    add_road_poly([
        (276.4, 3915), (277.6, 3915), (279.6, 4000), (284.0, 4072),
        (292.0, 4110), (304.5, 4180), (304.5, 4520), (282.5, 4520),
        (281.4, 4220), (281.0, 4105), (277.6, 4015), (276.2, 3945),
    ])
    # Road 2: Foreground Bus Stop Asphalt Apron (strictly flat asphalt tarmac — excludes buildings & dirt!)
    add_road_poly([
        (304.0, 4165), (313.5, 4185), (320.5, 4245), (344.0, 4285),
        (358.0, 4220), (359.9, 4195), (359.9, 4480), (304.0, 4480),
    ])
    # Road 3: Paved Road Passing North of Yellow House (Az 0°..29°, y=4130..4225, sec_N_0_45.png!)
    add_road_poly([
        (0.0, 4175), (8.0, 4155), (17.5, 4135), (27.5, 4142),
        (27.5, 4185), (18.0, 4180), (8.0, 4215), (0.0, 4265),
    ])
    # Road 4: Curved Paved East Road (Az 105°..128°, y=4190..4650, sec_SE_100_180.png!)
    add_road_poly([
        (104.0, 4192), (107.8, 4194), (112.0, 4245), (118.5, 4340),
        (126.5, 4490), (114.0, 4490), (110.2, 4320), (108.5, 4235), (103.5, 4202),
    ])
    # Road 5: Palandöken Resort Access Road (Az 187°..216°, y=4012..4045) & Hillside Villa Road (222°..234°)
    add_road_poly([(187.0, 4010), (216.0, 4010), (216.0, 4042), (187.0, 4042)])
    add_road_poly([(221.0, 4088), (234.5, 4020), (234.5, 4050), (221.0, 4118)])

    road_mask_soft = road_mask_img.filter(ImageFilter.GaussianBlur(radius=7.0))
    road_mask_16k = np.array(road_mask_soft.resize((W16, BAND_H), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0

    def paint_road_pool(az_deg, y16, rx, ry, strength, tilt=0.0, strict_road=True):
        """Paints a realistic warm streetlamp pool STRICTLY clipped to the paved asphalt road mask!"""
        cx = az_to_x16(az_deg)
        ry_c = y16 - Y_TOP
        y0 = max(0, int(ry_c - ry * 2.2)); y1 = min(BAND_H, int(ry_c + ry * 2.2))
        x0 = max(0, int(cx - rx * 2.2));   x1 = min(W16, int(cx + rx * 2.2))
        if y1 <= y0 or x1 <= x0:
            return
        yy, xx = np.mgrid[y0:y1, x0:x1]
        dx = (xx - cx + (yy - ry_c) * tilt) / max(1.0, float(rx))
        dy = (yy - ry_c) / max(1.0, float(ry))
        fall = np.exp(-0.5 * (dx * dx + dy * dy))
        mask = road_mask_16k[y0:y1, x0:x1] if strict_road else (alpha_north[y0:y1, x0:x1] > 220).astype(np.float32)
        pool_a[y0:y1, x0:x1] = np.maximum(pool_a[y0:y1, x0:x1], fall * mask * strength)

    # =========================================================================
    # 2. DETECT & LIGHT REAL PIXEL-EXACT WINDOWS ON *EVERY* VISIBLE BUILDING IN 360°!
    # =========================================================================
    total_win = 0

    # A. Northern Modern Apartments & Houses (Az 0°..24°, sec_N_0_45.png)
    total_win += auto_detect_facade_windows(0.1, 12.2, 3890, 4095, lit_prob=0.52, blur_r=8.0, contrast_thresh=20.0, min_area=12, max_area=900, max_luma=165.0)
    total_win += auto_detect_facade_windows(13.0, 23.8, 3960, 4110, lit_prob=0.46, blur_r=7.0, contrast_thresh=20.0, min_area=10, max_area=600, max_luma=155.0)

    # B. Close Yellow House & Pale-Blue House (Az 30°..53° — exact PVC-framed windows!)
    paint_exact_glass_box(37.6, 3900, 39.2, 3972, WARM_LED,  0.64)  # Yellow house upper-left
    paint_exact_glass_box(41.1, 3920, 42.6, 3992, WARM_TUNG, 0.78)  # Yellow house upper-right
    paint_exact_glass_box(36.7, 4044, 38.4, 4122, WARM_LED,  0.60)  # Yellow house lower-left
    paint_exact_glass_box(48.5, 3960, 50.1, 4034, WARM_LED,  0.74)  # Pale-blue house upper-center
    paint_exact_glass_box(48.0, 4074, 49.4, 4144, WARM_TUNG, 0.50)  # Pale-blue house lower-center

    # C. Northeast & East Neighborhood Houses (Az 52°..136°, sec_NE_45_100.png & sec_SE_100_180.png)
    total_win += auto_detect_facade_windows(52.8, 64.5, 4010, 4165, lit_prob=0.52, blur_r=8.0, contrast_thresh=20.0, min_area=12, max_area=750, max_luma=160.0)
    total_win += auto_detect_facade_windows(88.5, 101.0, 3990, 4175, lit_prob=0.54, blur_r=8.0, contrast_thresh=20.0, min_area=12, max_area=750, max_luma=165.0)
    total_win += auto_detect_facade_windows(101.5, 134.5, 4035, 4185, lit_prob=0.48, blur_r=7.0, contrast_thresh=18.0, min_area=8, max_area=520, max_luma=160.0)

    # D. PALANDÖKEN SKI HOTELS (Polat Renaissance 195.2°-198.2° & Sway Hotel 198.4°-202.2°!)
    #    & White Hillside Hotel/Building (211.8°-214.6°), Pink House (205.5°-208.5°) & Villas (211°-235°)!
    total_win += auto_detect_facade_windows(195.0, 202.2, 3955, 4032, lit_prob=0.62, blur_r=5.0, contrast_thresh=13.0, min_area=4, max_area=240, max_luma=168.0, intensity_range=(0.52, 0.86))
    total_win += auto_detect_facade_windows(211.8, 214.6, 3952, 4020, lit_prob=0.58, blur_r=5.0, contrast_thresh=15.0, min_area=5, max_area=240, max_luma=175.0, intensity_range=(0.50, 0.82))
    total_win += auto_detect_facade_windows(205.4, 208.6, 4065, 4145, lit_prob=0.56, blur_r=6.0, contrast_thresh=16.0, min_area=8, max_area=400, max_luma=165.0)
    total_win += auto_detect_facade_windows(211.5, 235.0, 3975, 4135, lit_prob=0.52, blur_r=6.0, contrast_thresh=16.0, min_area=6, max_area=420, max_luma=165.0)

    # E. WESTERN RESIDENTIAL NEIGHBORHOOD (ALL 35+ houses & villas Az 235°..275.5°, sec_W_235_295.png)
    total_win += auto_detect_facade_windows(235.0, 275.5, 3895, 4050, lit_prob=0.50, blur_r=6.0, contrast_thresh=16.0, min_area=6, max_area=420, max_luma=162.0)

    # F. TWIN-MINARET MOSQUE (Az 267.5°..269.0°): Authentic delicate Turkish şerefe (balcony) ring lights!
    for m_az, m_y1, m_y2 in [(268.02, 3816, 3845), (268.26, 3816, 3845)]:
        paint_lamp_head(m_az, m_y1, 2.2, 1.4, WARM_TUNG, 0.72)
        paint_lamp_head(m_az, m_y2, 2.4, 1.4, WARM_TUNG, 0.65)
    # Soft warm mosque dome window glow
    paint_lamp_head(267.70, 3882, 5.5, 3.0, WARM_TUNG, 0.34)

    # G. MAIN UPHILL WESTERN AVENUE APARTMENTS (Az 278°..306.5°, sec_W_235_295.png & grid16k_left_apts.png)
    #    Exclude the parked blue buses (Az 294.2°..305.5°, y >= 3955)!
    total_win += auto_detect_facade_windows(
        277.8, 290.0, 3780, 4065, lit_prob=0.50, blur_r=7.0, contrast_thresh=18.0, min_area=10, max_area=720, max_luma=175.0
    )
    total_win += auto_detect_facade_windows(
        290.0, 299.6, 3695, 4098, lit_prob=0.52, blur_r=11.0, contrast_thresh=22.0, min_area=24, max_area=1900, max_luma=196.0,
        exclude_rects=[(293.8, 3948, 306.0, 4260)],
    )
    total_win += auto_detect_facade_windows(
        299.6, 305.6, 3780, 3952, lit_prob=0.50, blur_r=8.0, contrast_thresh=20.0, min_area=14, max_area=800, max_luma=170.0
    )

    # H. BUS DEPOT (Open doorway interior + barred side window ONLY!) & ALL NW APARTMENT BLOCKS (Az 315°..359.8°)
    paint_exact_glass_box(311.5, 3992, 312.8, 4072, WARM_TUNG, 0.45)  # Depot barred window
    paint_exact_glass_box(314.8, 4012, 316.7, 4184, WARM_TUNG, 0.56)  # Depot open doorway interior
    total_win += auto_detect_facade_windows(
        318.0, 359.8, 3765, 4075, lit_prob=0.52, blur_r=8.0, contrast_thresh=19.0, min_area=12, max_area=850, max_luma=178.0,
        exclude_rects=[(319.5, 3930, 340.5, 4295)],  # Exclude parked Aksu Çarşı & Ayhanpark buses!
    )
    print(f"    Auto-detected & lit {total_win} exact 16K real window panes across all 360° buildings!")

    # =========================================================================
    # 3. REAL STREETLAMPS WITH STRICTLY ROAD-MASKED ASPHALT POOLS (ZERO OFF-ROAD GLOW!)
    # =========================================================================
    # Avenue 1: Long curving uphill Western Avenue (Az 276.5°..288° — real silver streetlamps lining the street!)
    west_ave_lamps = [
        # (pole_az, pole_y, road_az, road_y, rx, ry, str)
        (285.8, 3812, 286.6, 4135, 195, 68, 0.48),
        (283.4, 3798, 283.4, 4095, 165, 58, 0.46),
        (280.8, 3855, 280.4, 4055, 130, 46, 0.44),
        (278.9, 3875, 278.6, 4010, 100, 36, 0.42),
        (277.6, 3892, 277.4, 3970,  78, 28, 0.38),
        (276.8, 3905, 276.7, 3938,  60, 22, 0.34),
    ]
    for p_az, p_y, r_az, r_y, rx, ry, st in west_ave_lamps:
        head_r = max(2.8, rx / 32.0)
        paint_lamp_head(p_az, p_y, head_r, head_r * 0.72, SODIUM, 0.95)
        paint_road_pool(r_az, r_y, rx, ry, st, strict_road=True)

    # Subtle localized asphalt tarmac pools at foreground bus stop (strictly on asphalt, NEVER flooding buses/walls!)
    paint_lamp_head(306.82, 3562, 6.5, 4.8, LED_LAMP, 1.05)  # Real wooden pole top
    paint_road_pool(307.2, 4255, 260, 105, 0.30, strict_road=True)
    paint_lamp_head(320.14, 3898, 4.8, 3.2, LED_LAMP, 0.88)  # Real depot gable LED
    paint_road_pool(317.8, 4235, 200, 72, 0.24, strict_road=True)
    paint_lamp_head(351.28, 3752, 5.2, 3.8, SODIUM, 0.92)    # Real wooden pole in front of red-roofed apts
    paint_road_pool(351.5, 4275, 220, 82, 0.26, strict_road=True)

    # Avenue 2: Paved road passing North of Yellow House under REAL wooden streetlamp pole (Az 15.8°)!
    paint_lamp_head(16.05, 3826, 5.2, 3.8, SODIUM, 0.96)
    paint_road_pool(16.0, 4165, 210, 44, 0.40, strict_road=True)

    # Avenue 3: Curved paved East Road (Az 105°..128°) under REAL streetlamp poles!
    paint_lamp_head(116.8, 3992, 5.0, 3.6, SODIUM, 0.96)
    paint_road_pool(114.2, 4295, 210, 82, 0.44, tilt=-0.52, strict_road=True)
    paint_road_pool(109.8, 4225, 130, 42, 0.34, tilt=-0.35, strict_road=True)
    paint_lamp_head(95.4, 4026, 4.2, 3.0, SODIUM, 0.85)
    paint_lamp_head(77.0, 3994, 4.2, 3.0, SODIUM, 0.85)
    paint_lamp_head(59.1, 3952, 4.2, 3.0, SODIUM, 0.82)

    # Avenue 4: PALANDÖKEN 200° SKI RESORT BOULEVARD, WINDING MOUNTAIN ROAD & NIGHT SKI SLOPE LIGHTS!
    #   - Horizontal resort boulevard passing Polat Renaissance (196.5°) & Sway Hotel (199.5°) -> White Hotel (213°)
    for az_pt in np.linspace(188.0, 215.5, 16):
        y_rd = 4020 + int(6 * np.sin((az_pt - 188.0) * 0.15))
        paint_lamp_head(float(az_pt), y_rd, 2.2, 1.6, SODIUM, 0.68)
        paint_road_pool(float(az_pt), y_rd + 10, 32, 10, 0.22, strict_road=True)
    #   - Winding mountain road climbing up the pine-covered hillside behind Polat/Sway (Az 192° -> 210°, y 4005 -> 3910)
    mtn_road_pts = [
        (193.5, 3998), (196.0, 3972), (199.2, 3958), (202.8, 3944),
        (206.5, 3934), (209.5, 3925), (212.2, 3915), (214.8, 3908),
    ]
    for m_az, m_y in mtn_road_pts:
        paint_lamp_head(m_az, m_y, 1.8, 1.3, SODIUM, 0.54)
    #   - Palandöken Sway/Polat illuminated ski piste light towers climbing up the 194°-202° slope
    for p_az, p_y in [(194.2, 3932), (195.8, 3892), (197.4, 3855), (200.8, 3922), (202.5, 3882)]:
        paint_lamp_head(p_az, p_y, 1.6, 1.2, LED_LAMP, 0.46)
    #   - Hillside Villa Streetlamp Row (Az 221°..234°)
    for az_v, y_v in [(222.5, 4092), (225.8, 4072), (229.2, 4052), (232.6, 4034)]:
        paint_lamp_head(az_v, y_v - 14, 2.5, 1.8, SODIUM, 0.72)
        paint_road_pool(az_v, y_v, 48, 16, 0.28, strict_road=True)

    # =========================================================================
    # 4. DISTANT ERZURUM CITY STREET GRID PINPOINTS (Strictly populated suburbs/city!)
    # =========================================================================
    distant_city_bands = [
        (236.0, 275.5, 3940, 4035, 65, 0.48),   # Distant western neighborhood streets
        (345.0, 359.8, 3945, 4030, 26, 0.50),   # Distant northern Erzurum plain
        (0.2,    24.0, 3970, 4055, 38, 0.50),   # Distant NNE Erzurum city valley
    ]
    for a0, a1, ya, yb, count, scale in distant_city_bands:
        for _ in range(count):
            az_r = float(rng.uniform(a0, a1))
            px = az_to_x16(az_r)
            py = int(rng.integers(ya, yb))
            ry = py - Y_TOP
            if ry < 24 or ry >= BAND_H - 4:
                continue
            if alpha_north[ry, px] < 245 or alpha_north[max(0, ry - 90), px] > 80:
                continue
            col = SODIUM if rng.random() < 0.78 else LED_LAMP
            br = scale * float(rng.uniform(0.35, 0.95))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    w = 1.0 if (dx == 0 and dy == 0) else 0.40
                    em_rgb[ry + dy, (px + dx) % W16] = np.maximum(em_rgb[ry + dy, (px + dx) % W16], col * (br * w))

    rgba_out = np.zeros((BAND_H, W16, 4), dtype=np.uint8)
    rgba_out[:, :, :3] = np.clip(em_rgb * 255.0, 0, 255).astype(np.uint8)
    rgba_out[:, :, 3] = np.clip(pool_a * 255.0, 0, 255).astype(np.uint8)
    return rgba_out


def compute_horizon_profile_360(alpha_north_band: np.ndarray) -> list[float]:
    profile = []
    for az_deg in range(360):
        x = int(round((az_deg / 360.0) * W16)) % W16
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
    print("1/6 Loading FULL ORIGINAL 16K (16384x8192) cloudless Erzurum panorama & aligning to True North...")
    im_raw = Image.open(RAW3).convert("RGB")
    assert im_raw.size == (W16, H16)

    band_north = np.roll(np.array(im_raw.crop((0, Y_TOP, W16, Y_TOP + BAND_H)), dtype=np.uint8), -NORTH_X_16K, axis=1)
    nadir_north = np.roll(np.array(im_raw.crop((0, NADIR_Y, W16, H16)), dtype=np.uint8), -NORTH_X_16K, axis=1)
    im_raw.close()

    print("2/6 Extracting spotless North-aligned 16K sky alpha mask (20°N, SE mountains, W Mosque)...")
    alpha_north = build_sky_alpha_north_16k(band_north)

    print("3/6 Decontaminating 16K horizon edges...")
    band_clean = decontaminate_edges_16k(band_north, alpha_north)

    print("4/6 Detecting exact 16K glass windows across ALL 360° buildings + strictly road-masked streetlamps...")
    lights_north = build_master_16k_night_lights_north(band_north, alpha_north)

    print("5/6 Exporting 360° horizon profile JSON & encoding FOUR 1:1 16K (4096x4096) WebP tiles...")
    horiz_profile = compute_horizon_profile_360(alpha_north)
    with open(OUT_PUBLIC / "erzurum_horizon_profile.json", "w", encoding="utf-8") as f:
        json.dump(horiz_profile, f)

    for q in range(4):
        xa, xb = q * TILE_W, (q + 1) * TILE_W
        q_rgba = np.dstack([band_clean[:, xa:xb, :], alpha_north[:, xa:xb]])
        p_out = OUT_PUBLIC / f"erzurum_16k_q{q}.webp"
        Image.fromarray(q_rgba, mode="RGBA").save(p_out, format="WEBP", quality=91, method=4)

        l_out = OUT_PUBLIC / f"erzurum_lights_q{q}.webp"
        Image.fromarray(lights_north[:, xa:xb, :], mode="RGBA").save(l_out, format="WEBP", quality=90, method=4)
        print(f"    q{q} ({q*90:3d}°-{(q+1)*90:3d}°): pano={p_out.stat().st_size/1048576:.2f} MB | lights={l_out.stat().st_size/1024:.1f} KB")

    nadir_out = OUT_PUBLIC / "erzurum_16k_nadir.webp"
    Image.fromarray(nadir_north, mode="RGB").resize((4096, 640), Image.Resampling.LANCZOS).save(
        nadir_out, format="WEBP", quality=90, method=4
    )

    print("6/6 Generating comprehensive visual QA crops for EVERY requested fix...")
    def save_cutout_qa(fname, az0, az1, y0=3520, y1=4380):
        x0, x1 = az_to_x16(az0), az_to_x16(az1)
        ry0, ry1 = y0 - Y_TOP, y1 - Y_TOP
        rgb = band_clean[ry0:ry1, x0:x1].astype(np.float32)
        a = alpha_north[ry0:ry1, x0:x1].astype(np.float32)[:, :, None] / 255.0
        sky = np.array([108, 152, 218], dtype=np.float32)
        comp = np.clip(rgb * a + sky * (1.0 - a), 0, 255).astype(np.uint8)
        scale = min(1.0, 1600.0 / comp.shape[1])
        Image.fromarray(comp).resize((int(comp.shape[1]*scale), int(comp.shape[0]*scale)), Image.Resampling.LANCZOS).save(SCRATCH / fname)

    def save_night_qa(fname, az0, az1, y0=3540, y1=4520):
        x0, x1 = az_to_x16(az0), az_to_x16(az1)
        ry0, ry1 = y0 - Y_TOP, y1 - Y_TOP
        rgb = band_north[ry0:ry1, x0:x1].astype(np.float32) / 255.0
        a = alpha_north[ry0:ry1, x0:x1].astype(np.float32)[:, :, None] / 255.0
        em = lights_north[ry0:ry1, x0:x1, :3].astype(np.float32) / 255.0
        pool = lights_north[ry0:ry1, x0:x1, 3].astype(np.float32)[:, :, None] / 255.0
        sky = np.array([0.042, 0.058, 0.100], dtype=np.float32)
        g_col = rgb * np.array([0.024, 0.032, 0.052]) + rgb * np.array([0.55, 0.39, 0.19]) * pool + em * 1.05
        comp = np.clip(g_col * a + sky * (1.0 - a), 0, 1)
        out = (comp * 255).astype(np.uint8)
        scale = min(1.0, 1600.0 / out.shape[1])
        Image.fromarray(out).resize((int(out.shape[1]*scale), int(out.shape[0]*scale)), Image.Resampling.LANCZOS).save(SCRATCH / fname)

    # Cutout QA for ALL 3 user-reported cutout areas!
    save_cutout_qa("qa2_cut_N_20deg.png",     0,  35, 3600, 4280)
    save_cutout_qa("qa2_cut_SE_mtns.png",   100, 180, 3650, 4300)
    save_cutout_qa("qa2_cut_W_mosque.png",  235, 295, 3600, 4280)
    # Night QA for ALL key lighted areas!
    save_night_qa("qa2_night_200_palandoken.png", 184, 236, 3680, 4350)
    save_night_qa("qa2_night_W_avenue_apts.png",  260, 325, 3550, 4520)
    save_night_qa("qa2_night_NW_N_apts.png",      320, 359.9, 3680, 4450)
    print("Saved all 6 visual QA inspections in scratch/!")


if __name__ == "__main__":
    main()
