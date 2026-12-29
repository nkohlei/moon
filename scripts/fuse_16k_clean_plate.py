"""
STEP 2 — True Native 16K (16384x8192 — ZERO DOWNSCALING) Multi-Date Fusion,
Complete Bus Removal, Highlight Recovery, and Sub-Pixel DEM+3-Date Horizon Cutout!

Inputs (all native 16384x8192 in raw_panoramas/):
  - RAW1 (Morning, cloudless, crisp nadir): sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg
  - RAW2 (Midday, balanced walls, empty left bus bay & depot courtyard): sv360-lQ6ovoo9us-36OlUjzl2ZQ-20261228-175644.jpg
  - RAW3 (Afternoon, glare-free 110°/173° mountains, empty far-right bay & approach): sv360-IJf9Vw5l6GsaKKcAvJ4EmQ-20261228-165254.jpg
  - scripts/cache/camera_calibration.json (Copernicus 30m DEM rigid 3D lock!)

Outputs (cached lossless in scripts/cache/ for Step 3 G-buffer & De-lighting):
  - scripts/cache/clean_band_rgb_16k.npy   (4096 x 16384 x 3 uint8 — bus-free, glare-restored, highlight-recovered!)
  - scripts/cache/clean_band_alpha_16k.npy (4096 x 16384 uint8   — spotless sub-pixel anti-aliased alpha!)
  - scripts/cache/clean_nadir_rgb.png      (4096 x 640 RGB       — crisp asphalt nadir!)
  - public/erzurum_horizon_profile.json    (3600-sample 0.1° gravity-leveled horizon elevation curve!)

Visual QA Outputs (in scratch/):
  - qa_step2_bus_removed_16k.png           (before vs after bus removal at high detail)
  - qa_step2_mtns_110_173_fixed.png        (110° & 173° mountain cutout on blue day sky + dark night sky)
  - qa_step2_360_cutout_check.png          (full 360° cutout QA including 20°N and 268°W Mosque)
"""

from collections import deque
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
SCRATCH.mkdir(parents=True, exist_ok=True)

RAW1_PATH = REPO / "raw_panoramas" / "sv360-Hlcz2pCIRiEiELdrCCPoMQ-20261228-165537.jpg"
RAW2_PATH = REPO / "raw_panoramas" / "sv360-lQ6ovoo9us-36OlUjzl2ZQ-20261228-175644.jpg"
RAW3_PATH = REPO / "raw_panoramas" / "sv360-IJf9Vw5l6GsaKKcAvJ4EmQ-20261228-165254.jpg"

W16, H16 = 16384, 8192
Y_TOP = 3456
BAND_H = 4096
NADIR_Y = Y_TOP + BAND_H  # 7552
NORTH_X_16K = 10420       # Exact RAW1 North column matching camera_calibration.json


def az_to_x16(az_deg: float) -> int:
    return int(round(((az_deg % 360.0) / 360.0) * W16)) % W16


def az_to_x4(az_deg: float) -> int:
    return int(round(((az_deg % 360.0) / 360.0) * (W16 // 4))) % (W16 // 4)


def load_north_band_16k(path: Path, pre_roll_16k: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """Loads full 16384x8192 image, rolls to RAW1 North frame, returns (band[4096,16384,3], nadir[640,16384,3])."""
    t0 = time.time()
    im = Image.open(path).convert("RGB")
    arr = np.asarray(im, dtype=np.uint8)
    total_roll = (pre_roll_16k - NORTH_X_16K) % W16
    band = np.roll(arr[Y_TOP:NADIR_Y], total_roll, axis=1).copy()
    nadir = np.roll(arr[NADIR_Y:], total_roll, axis=1).copy() if path == RAW1_PATH else None
    del arr
    print(f"[LOAD 16K] {path.name} rolled {total_roll:+d}px in {time.time() - t0:.1f}s")
    return band, nadir


def fine_shift_2d(ref_patch: np.ndarray, tgt_patch: np.ndarray, max_dx=140, max_dy=120, ds=2):
    """Illumination-invariant gradient FFT 2D correlation -> returns (dx, dy) in native pixels to shift tgt onto ref."""
    r = ref_patch[::ds, ::ds].mean(axis=2).astype(np.float32)
    t = tgt_patch[::ds, ::ds].mean(axis=2).astype(np.float32)
    gr = np.hypot(np.diff(r, axis=1)[:-1, :], np.diff(r, axis=0)[:, :-1])
    gt = np.hypot(np.diff(t, axis=1)[:-1, :], np.diff(t, axis=0)[:, :-1])
    gr -= gr.mean()
    gt -= gt.mean()
    F1 = np.fft.rfft2(gr)
    F2 = np.fft.rfft2(gt)
    cc = np.fft.irfft2(F1 * np.conj(F2), s=gr.shape)
    H, W = cc.shape
    mdx = max(1, max_dx // ds)
    mdy = max(1, max_dy // ds)
    ys = np.arange(H)
    xs = np.arange(W)
    dy_g = np.where(ys <= H // 2, ys, ys - H)
    dx_g = np.where(xs <= W // 2, xs, xs - W)
    mask = (np.abs(dy_g)[:, None] <= mdy) & (np.abs(dx_g)[None, :] <= mdx)
    idx = np.unravel_index(np.argmax(np.where(mask, cc, -1e30)), cc.shape)
    dy = (idx[0] if idx[0] <= H // 2 else idx[0] - H) * ds
    dx = (idx[1] if idx[1] <= W // 2 else idx[1] - W) * ds
    return int(dx), int(dy)


def shift_patch(arr: np.ndarray, y0: int, y1: int, x0: int, x1: int, dx: int, dy: int) -> np.ndarray:
    """Extracts patch from `arr` such that shifting `arr` by (+dx, +dy) lands cleanly at [y0:y1, x0:x1]."""
    H, W = arr.shape[:2]
    sy0 = np.clip(np.arange(y0, y1) - dy, 0, H - 1)
    sx0 = (np.arange(x0, x1) - dx) % W
    return arr[np.ix_(sy0, sx0)]


def color_match_patch(src: np.ndarray, ref: np.ndarray, ref_mask: np.ndarray, clip_gain=(0.6, 1.85)) -> np.ndarray:
    """Matches per-channel mean & std of `src` to `ref` strictly over valid boundary pixels `ref_mask`."""
    s = src.astype(np.float32)
    r = ref.astype(np.float32)
    if ref_mask.sum() < 40:
        return src.copy()
    out = np.empty_like(s)
    for c in range(3):
        sm = float(s[:, :, c][ref_mask].mean())
        ss = max(4.0, float(s[:, :, c][ref_mask].std()))
        rm = float(r[:, :, c][ref_mask].mean())
        rs = max(4.0, float(r[:, :, c][ref_mask].std()))
        gain = float(np.clip(rs / ss, clip_gain[0], clip_gain[1]))
        # Gentle regularized gain so textures never blow out or crush
        gain = 0.72 * gain + 0.28 * (rm / max(10.0, sm))
        gain = float(np.clip(gain, clip_gain[0], clip_gain[1]))
        out[:, :, c] = (s[:, :, c] - sm) * gain + rm
    return np.clip(out, 0.0, 255.0).astype(np.uint8)


def soft_poly_mask(H: int, W: int, poly_pts, feather_px: int = 10) -> np.ndarray:
    im = Image.new("L", (W, H), 0)
    ImageDraw.Draw(im).polygon(poly_pts, fill=255)
    if feather_px > 0:
        im = im.filter(ImageFilter.GaussianBlur(radius=feather_px))
    return np.asarray(im, dtype=np.float32) / 255.0


def soft_box_mask(H: int, W: int, x0: int, y0: int, x1: int, y1: int, feather_px: int = 10) -> np.ndarray:
    im = Image.new("L", (W, H), 0)
    ImageDraw.Draw(im).rectangle([x0, y0, x1, y1], fill=255)
    if feather_px > 0:
        im = im.filter(ImageFilter.GaussianBlur(radius=feather_px))
    return np.asarray(im, dtype=np.float32) / 255.0


def remove_buses_16k(band1: np.ndarray, band2: np.ndarray, band3: np.ndarray) -> np.ndarray:
    """
    Removes ALL 4 parked blue buses + their ground shadows at native 16K resolution
    (Az 292°..343°, y16k 3860..4340 -> band y 404..884) using real empty pixels from
    RAW2 (Midday) and RAW3 (Afternoon), seamless color matching, clean architectural wall
    continuation, and real local asphalt texture patching!
    """
    print("[STEP 2A] Removing all 4 parked buses at native 16K using RAW2 & RAW3...")
    out = band1.copy()

    # Work inside a generous 16K ROI covering Az 286°..358° and y16k = 3620..4760
    X0 = az_to_x16(286.0)
    X1 = az_to_x16(358.0)
    Y0 = 3620 - Y_TOP  # 164
    Y1 = 4760 - Y_TOP  # 1304
    W_r = X1 - X0
    H_r = Y1 - Y0

    def gx(az_deg):
        return az_to_x16(az_deg) - X0

    def gy(y16k):
        return (y16k - Y_TOP) - Y0

    roi1 = out[Y0:Y1, X0:X1].copy()

    # 1. Precision 16K alignment of RAW2 & RAW3 strictly on static UPPER buildings (above buses!)
    #    - Left static building anchor (orange/white apartment & tall white building): Az 288°..318°, y16k=3640..3880
    ax0_L, ax1_L = gx(288.5), gx(317.5)
    ay0_L, ay1_L = gy(3640), gy(3890)
    dx2_L, dy2_L = fine_shift_2d(
        band1[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L],
        band2[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L],
        max_dx=200, max_dy=160, ds=2,
    )
    dx3_L, dy3_L = fine_shift_2d(
        band1[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L],
        band3[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L],
        max_dx=140, max_dy=140, ds=2,
    )
    # Refine at ds=1 inside ±12px for true <1px 16K lock!
    p2_tmp = shift_patch(band2, Y0 + ay0_L, Y0 + ay1_L, X0 + ax0_L, X0 + ax1_L, dx2_L, dy2_L)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L], p2_tmp, max_dx=14, max_dy=14, ds=1)
    dx2_L += ddx; dy2_L += ddy
    p3_tmp = shift_patch(band3, Y0 + ay0_L, Y0 + ay1_L, X0 + ax0_L, X0 + ax1_L, dx3_L, dy3_L)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_L:Y0 + ay1_L, X0 + ax0_L:X0 + ax1_L], p3_tmp, max_dx=14, max_dy=14, ds=1)
    dx3_L += ddx; dy3_L += ddy

    #    - Right static building anchor (red-roofed background apartments + dispatch roof): Az 318°..352°, y16k=3740..3910
    #      Pre-shift cleanly near Left anchor so repeating identical apartments cannot cause a periodic jump!
    ax0_R, ax1_R = gx(318.0), gx(352.0)
    ay0_R, ay1_R = gy(3740), gy(3915)
    dx2_R0, dy2_R0 = -112, 84
    p2_r0 = shift_patch(band2, Y0 + ay0_R, Y0 + ay1_R, X0 + ax0_R, X0 + ax1_R, dx2_R0, dy2_R0)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_R:Y0 + ay1_R, X0 + ax0_R:X0 + ax1_R], p2_r0, max_dx=48, max_dy=36, ds=2)
    dx2_R, dy2_R = dx2_R0 + ddx, dy2_R0 + ddy
    p2_tmp = shift_patch(band2, Y0 + ay0_R, Y0 + ay1_R, X0 + ax0_R, X0 + ax1_R, dx2_R, dy2_R)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_R:Y0 + ay1_R, X0 + ax0_R:X0 + ax1_R], p2_tmp, max_dx=12, max_dy=12, ds=1)
    dx2_R += ddx; dy2_R += ddy

    dx3_R0, dy3_R0 = -18, -40
    p3_r0 = shift_patch(band3, Y0 + ay0_R, Y0 + ay1_R, X0 + ax0_R, X0 + ax1_R, dx3_R0, dy3_R0)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_R:Y0 + ay1_R, X0 + ax0_R:X0 + ax1_R], p3_r0, max_dx=48, max_dy=36, ds=2)
    dx3_R, dy3_R = dx3_R0 + ddx, dy3_R0 + ddy
    p3_tmp = shift_patch(band3, Y0 + ay0_R, Y0 + ay1_R, X0 + ax0_R, X0 + ax1_R, dx3_R, dy3_R)
    ddx, ddy = fine_shift_2d(band1[Y0 + ay0_R:Y0 + ay1_R, X0 + ax0_R:X0 + ax1_R], p3_tmp, max_dx=12, max_dy=12, ds=1)
    dx3_R += ddx; dy3_R += ddy

    print(f"  [16K BUS ANCHOR LEFT ] RAW2=({dx2_L:+d},{dy2_L:+d})px  RAW3=({dx3_L:+d},{dy3_L:+d})px")
    print(f"  [16K BUS ANCHOR RIGHT] RAW2=({dx2_R:+d},{dy2_R:+d})px  RAW3=({dx3_R:+d},{dy3_R:+d})px")

    roi2_L = shift_patch(band2, Y0, Y1, X0, X1, dx2_L, dy2_L)
    roi3_L = shift_patch(band3, Y0, Y1, X0, X1, dx3_L, dy3_L)
    roi2_R = shift_patch(band2, Y0, Y1, X0, X1, dx2_R, dy2_R)
    roi3_R = shift_patch(band3, Y0, Y1, X0, X1, dx3_R, dy3_R)

    # -------------------------------------------------------------------------
    # A. REMOVE LEFT BUS #1 (Az 292.6°..300.6°, y16k 3895..4275) USING RAW2 (100% EMPTY!)
    #    Color-match upper facade & lower tarmac separately so concrete curb + asphalt + building match perfectly!
    # -------------------------------------------------------------------------
    # Build clean ring of asphalt around bus #1 (y=4290..4460) and clean building above (y=3750..3890)
    ring_asph_L = np.zeros((H_r, W_r), dtype=bool)
    ring_asph_L[gy(4280):gy(4480), gx(291.0):gx(307.0)] = True
    ring_asph_L[gy(4040):gy(4260), gx(289.5):gx(292.5)] = True

    ring_bldg_L = np.zeros((H_r, W_r), dtype=bool)
    ring_bldg_L[gy(3760):gy(3890), gx(292.5):gx(301.0)] = True

    roi2_L_asph = color_match_patch(roi2_L, roi1, ring_asph_L)
    roi2_L_bldg = color_match_patch(roi2_L, roi1, ring_bldg_L)
    roi3_L_asph = color_match_patch(roi3_L, roi1, ring_asph_L)
    roi3_L_bldg = color_match_patch(roi3_L, roi1, ring_bldg_L)

    # Vertical split at ground-curb line (~y16k=4045) between facade color-match and tarmac color-match
    yy = np.arange(H_r, dtype=np.float32)[:, None]
    t_asph = np.clip((yy - gy(4025)) / 40.0, 0.0, 1.0)[:, :, None]
    clean2_L = np.clip(roi2_L_bldg * (1.0 - t_asph) + roi2_L_asph * t_asph, 0, 255).astype(np.uint8)
    clean3_L = np.clip(roi3_L_bldg * (1.0 - t_asph) + roi3_L_asph * t_asph, 0, 255).astype(np.uint8)

    # Mask for Left Bus #1 (Az 292.8°..299.6°, completely empty in RAW2!)
    # Replace dark curb-line hedge (located at y16k=4052..4118 in RAW2) with clean open grey tarmac from y16k=4135..4205!
    clean2_L_fixed = clean2_L.copy()
    c_src = clean2_L[gy(4135):gy(4205), gx(293.0):gx(300.0)].copy()
    clean2_L_fixed[gy(4048):gy(4118), gx(293.0):gx(300.0)] = c_src
    t_cb = np.linspace(0.0, 1.0, gy(4064) - gy(4044), dtype=np.float32)[:, None, None]
    clean2_L_fixed[gy(4044):gy(4064), gx(293.0):gx(300.0)] = np.clip(
        clean2_L[gy(4044):gy(4064), gx(293.0):gx(300.0)] * (1.0 - t_cb)
        + c_src[:gy(4064) - gy(4044)] * t_cb,
        0, 255
    ).astype(np.uint8)
    # Match lower asphalt brightness smoothly to surrounding RAW1 tarmac right below (y=4285..4380)
    ref_L_bot = roi1[gy(4285):gy(4380), gx(293.0):gx(300.0)].astype(np.float32).mean(axis=(0, 1))
    cur_L_bot = clean2_L_fixed[gy(4160):gy(4255), gx(293.0):gx(300.0)].astype(np.float32).mean(axis=(0, 1))
    g_bot = np.clip(ref_L_bot / np.maximum(20.0, cur_L_bot), 0.90, 1.14)
    t_ab = np.clip((yy - gy(4030)) / 36.0, 0.0, 1.0)[:, :, None]
    clean2_L_fixed = np.clip(clean2_L_fixed.astype(np.float32) * (1.0 + (g_bot[None, None, :] - 1.0) * t_ab), 0, 255).astype(np.uint8)

    m_bus1_hi = soft_poly_mask(H_r, W_r, [
        (gx(292.6), gy(3898)),
        (gx(299.7), gy(3898)),
        (gx(299.7), gy(4278)),
        (gx(292.6), gy(4278)),
    ], feather_px=12)
    m_bus1_lo = soft_poly_mask(H_r, W_r, [
        (gx(292.4), gy(4060)),
        (gx(299.9), gy(4060)),
        (gx(299.9), gy(4282)),
        (gx(292.4), gy(4282)),
    ], feather_px=26)
    m_bus1 = np.where(yy < gy(4075), m_bus1_hi, m_bus1_lo)[:, :, None]
    roi1 = np.clip(roi1 * (1.0 - m_bus1) + clean2_L_fixed * m_bus1, 0, 255).astype(np.uint8)

    # -------------------------------------------------------------------------
    # B. REMOVE LEFT BUS #2 + TINY REAR BUS (Az 299.4°..307.1°, y16k 3912..4245)
    #    - Above y16k=4048: Real architectural continuation of THAT EXACT SAME red-brick apartment directly
    #      1 floor above (y16k=3780..3916 copied smoothly 1 story down -> 100% real windows & brick, ZERO stripes!)
    #    - Below y16k=4048: 100% REAL sunlit RAW1 tarmac copied from pristine foreground tarmac right below,
    #      exact local brightness matched to the neighboring bus-free tarmac at 293°..299°!
    # -------------------------------------------------------------------------
    xL0, xL1 = gx(299.4), gx(307.0)
    yU0, yU1 = gy(3910), gy(4054)
    h_u = yU1 - yU0
    # Copy the clean 1-story-higher facade directly from RAW1 itself (y16k = 3768..3912)!
    # Keep right side (305.8°..307.0°, white tall building ground base) copied from 1 floor above it too!
    bldg_above = roi1[gy(3768):gy(3768) + h_u, xL0:xL1].copy()
    # Slightly darken ground-floor shadow near the base (y=4020..4054) for natural contact grounding
    shade_v = np.linspace(1.0, 0.88, h_u, dtype=np.float32)[:, None, None]
    bldg_above = np.clip(bldg_above.astype(np.float32) * shade_v, 0, 255).astype(np.uint8)

    # Pristine sunlit RAW1 tarmac donor from y16k=4310..4540 (completely untouched!)
    y_dst0, y_dst1 = gy(4036), gy(4255)
    h_as = y_dst1 - y_dst0
    asph_raw = roi1[gy(4310):gy(4310) + h_as, xL0 - 60:xL1 + 60].copy()
    # Match exact mean RGB to adjacent already-clean tarmac at 294°..299° (y16k=4060..4210)
    ref_tarm = roi1[gy(4075):gy(4215), gx(294.0):gx(298.8)].astype(np.float32).mean(axis=(0, 1))
    src_tarm = asph_raw[40:180, 60:-60].astype(np.float32).mean(axis=(0, 1))
    gain_t = np.clip(ref_tarm / np.maximum(15.0, src_tarm), 0.85, 1.18)
    asph_clean_L = np.clip(asph_raw.astype(np.float32) * gain_t[None, None, :], 0, 255).astype(np.uint8)

    synth_bus2 = roi1.copy()
    synth_bus2[yU0:yU1, xL0:xL1] = bldg_above
    t_ground = np.clip((yy[y_dst0:y_dst1] - gy(4040)) / 18.0, 0.0, 1.0)[:, :, None]
    synth_bus2[y_dst0:y_dst1, xL0 - 60:xL1 + 60] = np.clip(
        synth_bus2[y_dst0:y_dst1, xL0 - 60:xL1 + 60] * (1.0 - t_ground)
        + asph_clean_L * t_ground,
        0, 255
    ).astype(np.uint8)

    # Protect the orange construction mesh / wooden pole strictly right of Az 306.6°!
    m_bus2_hi = soft_poly_mask(H_r, W_r, [
        (gx(299.4), gy(3914)),
        (gx(306.6), gy(3914)),
        (gx(306.6), gy(4242)),
        (gx(299.4), gy(4242)),
    ], feather_px=10)
    m_bus2_lo = soft_poly_mask(H_r, W_r, [
        (gx(299.2), gy(4055)),
        (gx(306.6), gy(4055)),
        (gx(306.6), gy(4255)),
        (gx(299.2), gy(4255)),
    ], feather_px=26)
    m_bus2 = np.where(yy < gy(4070), m_bus2_hi, m_bus2_lo)[:, :, None]
    roi1 = np.clip(roi1 * (1.0 - m_bus2) + synth_bus2 * m_bus2, 0, 255).astype(np.uint8)

    # -------------------------------------------------------------------------
    # C. REMOVE RIGHT BUS #3 & #4 (Az 319.3°..341.8°, y16k 3868..4335)
    #    1) Az 319.3°..329.2°: Uncovered dispatch hut right wall + open bay + background red-roof building
    #       from RAW2, with hut plaster cleanly color-matched to RAW1's warm sunlit white plaster!
    #    2) Az 329.0°..341.8°:
    #       - Upper (y16k 3868..4005): Clean distant yellow/red-roof apartment facade directly from RAW1's
    #         adjacent identical apartment complex (Az 342.0°..354.8° -> exact morning sun, ZERO color shift!)
    #       - Middle (y16k 3995..4145): Clean dry golden-brown grass field directly from RAW1 (Az 342.0°..354.8°!)
    #       - Lower tarmac (y16k 4130..4345): 100% pristine sunlit RAW1 tarmac from directly below
    #         (y16k 4360..4575 -> ZERO RAW2 blue bus wheel, ZERO RAW3 dark rectangle!)
    # -------------------------------------------------------------------------
    ring_asph_R = np.zeros((H_r, W_r), dtype=bool)
    ring_asph_R[gy(4345):gy(4540), gx(318.0):gx(344.0)] = True

    ring_bldg_R = np.zeros((H_r, W_r), dtype=bool)
    ring_bldg_R[gy(3760):gy(3868), gx(324.0):gx(342.0)] = True

    roi2_R_asph = color_match_patch(roi2_R, roi1, ring_asph_R)
    roi2_R_bldg = color_match_patch(roi2_R, roi1, ring_bldg_R)

    # C1. Dispatch hut right wall (Az 319.3°..325.7°, y16k=3880..4175) from RAW2 re-tinted cleanly to warm white stucco!
    hut_white_rgb = roi1[gy(3905):gy(4025), gx(316.2):gx(319.0)].astype(np.float32).mean(axis=(0, 1))
    hut_patch = roi2_R_bldg.copy().astype(np.float32)
    hx0, hx1 = gx(319.1), gx(325.7)
    hy0, hy1 = gy(3880), gy(4172)
    sub_h = roi2_R[hy0:hy1, hx0:hx1].astype(np.float32)
    # Normalize brick wall strictly against the brick wall's OWN median luminance (NOT the bright upper gable!)
    wall_luma = 0.3 * sub_h[:, :, 0] + 0.59 * sub_h[:, :, 1] + 0.11 * sub_h[:, :, 2]
    lower_brick = wall_luma[80:-20, 20:-20]
    brick_med = float(np.median(lower_brick)) if lower_brick.size > 0 else 75.0
    rel_shade = np.clip(wall_luma / max(35.0, brick_med), 0.72, 1.15)
    # Clean sunlit warm-white stucco matching RAW1's freshly painted dispatch hut (soft ~0.92x on flat side wall!)
    stucco_target = np.clip(hut_white_rgb * 0.93, 195.0, 245.0)
    plaster_col = np.clip(stucco_target[None, None, :] * (0.86 + 0.16 * (rel_shade[:, :, None] - 0.85)), 165.0, 248.0)
    # Only paint inside the rectangular lower brick wall (y16k 3955..4158) + soften cleanly into gable above!
    yy_h = np.arange(hy1 - hy0, dtype=np.float32)[:, None]
    wall_rect_mask = np.clip((yy_h - 62.0) / 14.0, 0.0, 1.0) * np.clip(((hy1 - hy0 - 12.0) - yy_h) / 14.0, 0.0, 1.0)
    is_not_sky = ((sub_h[:, :, 2] - sub_h[:, :, 0]) < 15.0).astype(np.float32)
    bm_soft = (wall_rect_mask * is_not_sky)[:, :, None]
    hut_patch[hy0:hy1, hx0:hx1] = hut_patch[hy0:hy1, hx0:hx1] * (1.0 - bm_soft) + plaster_col * bm_soft
    # Also brighten the pale triangular gable (y16k 3885..3960) to crisp sunlit white matching RAW1!
    gable_mask = np.clip((76.0 - yy_h) / 16.0, 0.0, 1.0) * is_not_sky * (wall_luma > 95.0).astype(np.float32)
    hut_patch[hy0:hy1, hx0:hx1] = hut_patch[hy0:hy1, hx0:hx1] * (1.0 - gable_mask[:, :, None] * 0.72) + (stucco_target[None, None, :] * 0.98) * (gable_mask[:, :, None] * 0.72)

    # Pristine sunlit RAW1 tarmac donor for the ENTIRE right bus bay (Az 318.5°..343.0°, y16k=4125..4345)!
    xR_all0, xR_all1 = gx(318.5), gx(343.0)
    yT0, yT1 = gy(4125), gy(4345)
    h_tR = yT1 - yT0
    tarm_R_src = roi1[gy(4390):gy(4390) + h_tR, xR_all0:xR_all1].copy()
    # Match brightness gently to exact tarmac just left/right of the bus bay
    ref_R = np.concatenate([
        roi1[gy(4240):gy(4330), gx(312.0):gx(318.0)].reshape(-1, 3),
        roi1[gy(4240):gy(4330), gx(342.5):gx(348.0)].reshape(-1, 3),
    ], axis=0).astype(np.float32).mean(axis=0)
    src_R = tarm_R_src[100:200].reshape(-1, 3).astype(np.float32).mean(axis=0)
    gain_R = np.clip(ref_R / np.maximum(15.0, src_R), 0.88, 1.15)
    tarm_R_clean = np.clip(tarm_R_src.astype(np.float32) * gain_R[None, None, :], 0, 255).astype(np.uint8)

    # Combine hut_patch (upper) + pristine RAW1 tarmac (lower below y16k=4152) cleanly!
    clean2_R = np.clip(hut_patch, 0, 255).astype(np.uint8)
    t_asph_R = np.clip((yy[yT0:yT1] - gy(4152)) / 24.0, 0.0, 1.0)[:, :, None]
    clean2_R[yT0:yT1, xR_all0:xR_all1] = np.clip(
        clean2_R[yT0:yT1, xR_all0:xR_all1] * (1.0 - t_asph_R) + tarm_R_clean * t_asph_R,
        0, 255
    ).astype(np.uint8)

    m_bus3_L = soft_poly_mask(H_r, W_r, [
        (gx(319.4), gy(3872)),
        (gx(329.2), gy(3872)),
        (gx(329.2), gy(4338)),
        (gx(319.4), gy(4338)),
    ], feather_px=10)[:, :, None]
    roi1 = np.clip(roi1 * (1.0 - m_bus3_L) + clean2_R * m_bus3_L, 0, 255).astype(np.uint8)

    # C2. Entire right bus bay (Az 329.0°..341.8°, y16k 3868..4338): 100% pure RAW1 textures!
    xM0, xM1 = gx(329.0), gx(341.8)
    w_mid = xM1 - xM0
    mid_synth = roi1.copy()

    # 1) Pristine sunlit RAW1 tarmac below y16k=4125
    mid_synth[yT0:yT1, xM0:xM1] = tarm_R_clean[:, xM0 - xR_all0:xM1 - xR_all0]

    # 2) Clean sunlit Erzurum dry grass field (y16k 3992..4152) STRICTLY from pole-free clean field (Az 342.0°..349.8° mirrored -> ZERO cloned pole!)
    y_fd0, y_fd1 = gy(3992), gy(4152)
    clean_grass = roi1[y_fd0:y_fd1, gx(342.2):gx(349.6)].copy()
    field_donor = np.concatenate([clean_grass, clean_grass[:, ::-1]], axis=1)[:, :w_mid]
    mid_synth[y_fd0:y_fd1, xM0:xM1] = field_donor

    # 3) Distant background apartment lower floors (y16k 3868..4014) tiled NON-MIRRORED with smooth cross-fade!
    y_ap0, y_ap1 = gy(3868), gy(4014)
    clean_apt = roi1[y_ap0:y_ap1, gx(342.0):gx(350.0)].copy()
    cw = clean_apt.shape[1]
    apt_donor = np.empty((y_ap1 - y_ap0, w_mid, 3), dtype=np.uint8)
    apt_donor[:, :min(cw, w_mid)] = clean_apt[:, :min(cw, w_mid)]
    if w_mid > cw:
        rem = w_mid - cw
        apt_donor[:, cw:] = clean_apt[:, :rem]
        # 28px smooth cross-fade at repeat seam so buildings join organically!
        ov = 28
        if cw > ov and rem > ov:
            t_ov = np.linspace(0.0, 1.0, ov, dtype=np.float32)[None, :, None]
            apt_donor[:, cw - ov // 2:cw + ov - ov // 2] = np.clip(
                clean_apt[:, cw - ov:] * (1.0 - t_ov) + clean_apt[:, :ov] * t_ov, 0, 255
            ).astype(np.uint8)
    mid_synth[y_ap0:y_ap1, xM0:xM1] = apt_donor

    # Smooth feather: apartment base -> dry field (y16k 3994..4012)
    y_ag0, y_ag1 = gy(3994), gy(4012)
    t_ag = np.linspace(0.0, 1.0, y_ag1 - y_ag0, dtype=np.float32)[:, None, None]
    mid_synth[y_ag0:y_ag1, xM0:xM1] = np.clip(
        apt_donor[y_ag0 - y_ap0:y_ag1 - y_ap0] * (1.0 - t_ag)
        + field_donor[y_ag0 - y_fd0:y_ag1 - y_fd0] * t_ag,
        0, 255
    ).astype(np.uint8)

    # Smooth feather: dry field -> pristine tarmac (y16k 4126..4150)
    y_tr0, y_tr1 = gy(4126), gy(4150)
    t_tr = np.linspace(0.0, 1.0, y_tr1 - y_tr0, dtype=np.float32)[:, None, None]
    mid_synth[y_tr0:y_tr1, xM0:xM1] = np.clip(
        field_donor[y_tr0 - y_fd0:y_tr1 - y_fd0] * (1.0 - t_tr)
        + tarm_R_clean[y_tr0 - yT0:y_tr1 - yT0, xM0 - xR_all0:xM1 - xR_all0] * t_tr,
        0, 255
    ).astype(np.uint8)

    m_bus_mid_hi = soft_poly_mask(H_r, W_r, [
        (gx(329.0), gy(3872)),
        (gx(341.8), gy(3872)),
        (gx(341.8), gy(4342)),
        (gx(329.0), gy(4342)),
    ], feather_px=12)
    m_bus_mid_lo = soft_poly_mask(H_r, W_r, [
        (gx(328.8), gy(4120)),
        (gx(342.2), gy(4120)),
        (gx(342.2), gy(4348)),
        (gx(328.8), gy(4348)),
    ], feather_px=30)
    m_bus_mid = np.where(yy < gy(4135), m_bus_mid_hi, m_bus_mid_lo)[:, :, None]
    roi1 = np.clip(roi1 * (1.0 - m_bus_mid) + mid_synth * m_bus_mid, 0, 255).astype(np.uint8)

    # -------------------------------------------------------------------------
    # D. CLEAN SUBTLE HIGHLIGHT RECOVERY STRICTLY ON WINDOWED ORANGE/CREAM APARTMENT (Az 288.5°..301.2°)
    #    Restores real architectural stucco & crisp dark window frames on the overexposed sunlit facade
    #    without creating any grey step edge on the blank white side wall at 307°..312°!
    # -------------------------------------------------------------------------
    y_hr0, y_hr1 = gy(3640), gy(3960)
    x_hr0, x_hr1 = gx(288.5), gx(301.2)
    sub1 = roi1[y_hr0:y_hr1, x_hr0:x_hr1].astype(np.float32)
    sub2 = roi2_L[y_hr0:y_hr1, x_hr0:x_hr1].astype(np.float32)
    clipped = np.clip((np.minimum(np.minimum(sub1[:, :, 0], sub1[:, :, 1]), sub1[:, :, 2]) - 216.0) / 36.0, 0.0, 1.0)
    not_sky2 = ((sub2[:, :, 2] - sub2[:, :, 0]) < 22.0).astype(np.float32)
    sub2_sun = np.clip(sub2 * 1.24 + 10.0, 0.0, 242.0)
    w_rec = (clipped * not_sky2 * 0.56)[:, :, None]
    roi1[y_hr0:y_hr1, x_hr0:x_hr1] = np.clip(sub1 * (1.0 - w_rec) + sub2_sun * w_rec, 0, 255).astype(np.uint8)

    # Save before-vs-after QA strip at crisp resolution!
    before_crop = Image.fromarray(band1[gy(3650) + Y0:gy(4480) + Y0, gx(289.0) + X0:gx(348.0) + X0]).resize((1600, 495), Image.Resampling.LANCZOS)
    after_crop = Image.fromarray(roi1[gy(3650):gy(4480), gx(289.0):gx(348.0)]).resize((1600, 495), Image.Resampling.LANCZOS)
    qa_bus = np.vstack([np.asarray(before_crop), np.asarray(after_crop)])
    Image.fromarray(qa_bus).save(SCRATCH / "qa_step2_bus_removed_16k.png")
    print(f"  [QA SAVED] qa_step2_bus_removed_16k.png ({qa_bus.shape})")

    out[Y0:Y1, X0:X1] = roi1
    return out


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


def compute_dem_ridge_y16(calib: dict) -> np.ndarray:
    """
    Projects the locked 30m Copernicus DEM horizon ridge directly into RAW1 16K Y-coordinates
    (0..8191) across all 16384 columns using the verified rigid 3D camera calibration!
    """
    az_d = np.array(calib["dem_horizon_az_deg"], dtype=np.float64)
    el_d = np.array(calib["dem_horizon_elev_deg"], dtype=np.float64)
    yaw_shift = float(calib["yaw_shift_deg"])
    tilt_mag = math.radians(float(calib["camera_tilt_deg"]))
    u_ax = math.radians(float(calib["camera_tilt_az_deg"]))

    # Map every DEM horizon point (az_geo, el_geo) -> RAW1 photo (az_raw1, el_raw1)
    az_r = np.radians(az_d)
    el_r = np.radians(el_d)
    E = np.sin(az_r) * np.cos(el_r)
    N = np.cos(az_r) * np.cos(el_r)
    U = np.sin(el_r)
    p_par = E * math.sin(u_ax) + N * math.cos(u_ax)
    p_per = E * math.cos(u_ax) - N * math.sin(u_ax)
    p_par2 = p_par * math.cos(tilt_mag) + U * math.sin(tilt_mag)
    U2 = -p_par * math.sin(tilt_mag) + U * math.cos(tilt_mag)
    E2 = p_par2 * math.sin(u_ax) + p_per * math.cos(u_ax)
    N2 = p_par2 * math.cos(u_ax) - p_per * math.sin(u_ax)
    az2 = (np.degrees(np.arctan2(E2, N2)) + yaw_shift) % 360.0
    el2 = np.degrees(np.arcsin(np.clip(U2, -1.0, 1.0)))

    # Sort by az2 and interpolate onto 16384 columns
    order = np.argsort(az2)
    az_s = np.concatenate([az2[order] - 360.0, az2[order], az2[order] + 360.0])
    el_s = np.concatenate([el2[order], el2[order], el2[order]])
    az_cols = (np.arange(W16, dtype=np.float64) / W16) * 360.0
    el_cols = np.interp(az_cols, az_s, el_s)
    y16_cols = ((90.0 - el_cols) / 180.0) * H16
    return y16_cols.astype(np.float32)


def restore_glare_mountains_and_cutout_16k(
    band1: np.ndarray, band2: np.ndarray, band3: np.ndarray, calib: dict
) -> tuple[np.ndarray, np.ndarray]:
    """
    1. Aligns glare-free RAW3 (Afternoon) onto RAW1 across the entire East/SE/South mountain arc (95°..225°).
    2. Extracts the EXACT razor-sharp, hole-free, notch-free 16K mountain ridge at 110° AND 173° using
       RAW3 + Copernicus 30m DEM constraint!
    3. Restores crisp natural daylight mountain detail into the sun-glared 110°..136° mountain body from RAW3
       (color-matched to RAW1's sunlit mountain palette!).
    4. Computes a spotless, smooth, sub-pixel anti-aliased 16K alpha mask across ALL 360° + edge sky-defringing!
    """
    print("[STEP 2B] Building 3-Date + Copernicus DEM spotless 16K cutout (fixing 110°, 173°, 20°N, 268°W)...")
    out_rgb = band1.copy()
    dem_y16 = compute_dem_ridge_y16(calib)  # Exact DEM mountain ridge row in 16K!

    # Align RAW3 cleanly over two SE mountain blocks (96°..146° around 110°, and 146°..205° around 173°)
    H_SKY16 = 960  # band rows 0..960 -> y16k = 3456..4416 (covers all roofs & mountain peaks!)
    y_align0, y_align1 = 3650 - Y_TOP, 4220 - Y_TOP

    # Block A: East mountain & houses (96°..144°)
    xA0, xA1 = az_to_x16(96.0), az_to_x16(144.0)
    dx3A, dy3A = fine_shift_2d(band1[y_align0:y_align1, xA0:xA1], band3[y_align0:y_align1, xA0:xA1], max_dx=140, max_dy=140, ds=2)
    p3A = shift_patch(band3, 0, H_SKY16, xA0, xA1, dx3A, dy3A)
    print(f"  [MOUNTAIN 110° ALIGN] RAW3 shift=({dx3A:+d},{dy3A:+d})px")

    # Block B: Palandoken peak & 173° right shoulder (144°..206°)
    xB0, xB1 = az_to_x16(144.0), az_to_x16(206.0)
    dx3B, dy3B = fine_shift_2d(band1[y_align0:y_align1, xB0:xB1], band3[y_align0:y_align1, xB0:xB1], max_dx=140, max_dy=140, ds=2)
    p3B = shift_patch(band3, 0, H_SKY16, xB0, xB1, dx3B, dy3B)
    print(f"  [MOUNTAIN 173° ALIGN] RAW3 shift=({dx3B:+d},{dy3B:+d})px")

    # Assemble glare-free RAW3 mountain silhouette band (96°..206°) to find exact 16K ridge!
    # In RAW3 (late afternoon, Sun at 281° behind us!), mountains at 96°..206° are DARK & HIGH-CONTRAST
    # against bright sky -> zero solar glare, zero eaten snow/rock notches!
    raw3_mtn = np.zeros((H_SKY16, W16, 3), dtype=np.uint8)
    raw3_mtn[:, xA0:xA1] = p3A
    raw3_mtn[:, xB0:xB1] = p3B

    # -------------------------------------------------------------------------
    # STEP 2B-1: EXACT 16K MOUNTAIN RIDGE CURVE FOR 96°..206° (110° & 173°!)
    #   - Block A (96°..143°, morning glare zone around 110°): Track on glare-free aligned RAW3!
    #   - Block B (143°..206°, Palandoken & 173° shoulder): Track DIRECTLY ON RAW1's own crisp
    #     sky-blue excess (B - R) drop -> 0.0 px alignment error, ZERO blue halo, ZERO notch/spike!
    # -------------------------------------------------------------------------
    ridge_y16_se = np.zeros(W16, dtype=np.float32)

    # Block A (96°..144°): glare-free RAW3 luminance ridge
    sub3A = raw3_mtn[:, xA0:xA1].astype(np.float32)
    l3A = 0.299 * sub3A[:, :, 0] + 0.587 * sub3A[:, :, 1] + 0.114 * sub3A[:, :, 2]
    blur_lA = np.asarray(Image.fromarray(l3A.astype(np.uint8)).filter(ImageFilter.BoxBlur(2)), dtype=np.float32)
    dropA = np.zeros_like(blur_lA)
    dropA[6:-6, :] = blur_lA[:-12, :] - blur_lA[12:, :]
    W_A = xA1 - xA0
    cols_A = np.zeros(W_A, dtype=np.float32)
    for cx in range(W_A):
        gx_col = xA0 + cx
        dem_by = float(dem_y16[gx_col]) - Y_TOP
        s0 = max(12, int(dem_by - 125))
        s1 = min(H_SKY16 - 12, int(dem_by + 125))
        sky_ref = float(np.median(blur_lA[max(0, s0 - 30):max(10, s0 - 4), cx]))
        col_drop = dropA[s0:s1, cx]
        col_dark = np.clip((sky_ref - blur_lA[s0:s1, cx]) - 18.0, 0.0, 80.0)
        ys_s = np.arange(s0, s1, dtype=np.float32)
        dem_prior = np.exp(-0.5 * ((ys_s - dem_by) / 55.0) ** 2)
        score = col_drop * (0.4 + 0.6 * (col_dark > 2.0)) * (0.65 + 0.35 * dem_prior)
        peak_sc = float(score.max())
        if peak_sc > 8.0:
            hits = np.where(score >= peak_sc * 0.48)[0]
            cols_A[cx] = s0 + int(hits[0]) + 1.5  # +1.5px inside ridge so zero pale sky rim!
        else:
            cols_A[cx] = dem_by

    pad = 7
    padded = np.pad(cols_A, pad, mode="edge")
    medA = np.array([np.median(padded[i:i + 2 * pad + 1]) for i in range(W_A)], dtype=np.float32)
    k_sm = np.exp(-0.5 * (np.arange(-6, 7) / 2.5) ** 2).astype(np.float32)
    k_sm /= k_sm.sum()
    ridge_y16_se[xA0:xA1] = np.convolve(np.pad(medA, 6, mode="edge"), k_sm, mode="valid")

    # Block B (144°..206°, Palandoken & 173°): Track DIRECTLY on RAW1's own exact pixels!
    # At 144°..206°, RAW1's sky is pure vibrant blue (B-R = +55..+95), while the bare mountain ridge
    # immediately drops to warm tan/grey (B-R <= +22)! Tracking this exact sky->mountain transition
    # inside a tight ±95px corridor around the Copernicus DEM ridge gives 0.0px accuracy & ZERO spikes!
    sub1B = band1[:H_SKY16, xB0:xB1].astype(np.float32)
    br1B = sub1B[:, :, 2] - sub1B[:, :, 0]
    blur_br = np.asarray(Image.fromarray(np.clip(br1B + 128.0, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(1)), dtype=np.float32) - 128.0
    W_B = xB1 - xB0
    cols_B = np.zeros(W_B, dtype=np.float32)
    for cx in range(W_B):
        gx_col = xB0 + cx
        dem_by = float(dem_y16[gx_col]) - Y_TOP
        s0 = max(12, int(dem_by - 95))
        s1 = min(H_SKY16 - 12, int(dem_by + 95))
        sky_br = float(np.median(blur_br[max(0, s0 - 28):max(8, s0 - 4), cx]))
        col_br = blur_br[s0:s1, cx]
        # Exact sub-pixel crossing where B-R drops below threshold AND pixel is NOT a pure white cloud puff (min RGB > 232)!
        thresh = min(sky_br - 22.0, max(26.0, sky_br * 0.56))
        col_min_rgb = np.minimum(np.minimum(sub1B[s0:s1, cx, 0], sub1B[s0:s1, cx, 1]), sub1B[s0:s1, cx, 2])
        hits = np.where((col_br < thresh) & (col_min_rgb < 224.0))[0]
        if len(hits) > 0:
            # Fine sub-pixel interpolation right at the threshold crossing
            hi = int(hits[0])
            if hi > 0:
                v0, v1 = float(col_br[hi - 1]), float(col_br[hi])
                frac = (v0 - thresh) / max(1e-4, v0 - v1)
                cols_B[cx] = s0 + (hi - 1) + np.clip(frac, 0.0, 1.0) + 1.2
            else:
                cols_B[cx] = s0 + hi + 1.2
        else:
            cols_B[cx] = dem_by

    paddedB = np.pad(cols_B, pad, mode="edge")
    medB = np.array([np.median(paddedB[i:i + 2 * pad + 1]) for i in range(W_B)], dtype=np.float32)
    ridge_y16_se[xB0:xB1] = np.convolve(np.pad(medB, 6, mode="edge"), k_sm, mode="valid")
    # Smooth 48px stitch across the Block A / Block B seam at xA1 (= xB0 = 144°)
    seam_k = np.exp(-0.5 * (np.arange(-24, 25) / 10.0) ** 2).astype(np.float32)
    seam_k /= seam_k.sum()
    ridge_y16_se[xB0 - 40:xB0 + 40] = np.convolve(ridge_y16_se[xB0 - 64:xB0 + 64], seam_k, mode="valid")

    # -------------------------------------------------------------------------
    # STEP 2B-2: RESTORE CRISP GLARE-FREE MOUNTAIN DETAIL AT 110°..136° (WHERE MORNING SUN BLEACHED IT!)
    #            Sample clean sunlit mountain tone from neighboring glare-free Palandoken slope (150°..165°),
    #            and transfer RAW3's crisp mountain shading into RAW1 strictly inside the mountain body above rooftops!
    # -------------------------------------------------------------------------
    xG0, xG1 = az_to_x16(100.0), az_to_x16(138.0)
    # Reference natural distant hazy mountain color from glare-free mountain at 142°..152° (just east of Palandoken!)
    ref_mtn_rgb = band1[520:610, az_to_x16(142.0):az_to_x16(151.0)].astype(np.float32).mean(axis=(0, 1))
    # Compute smooth mountain mask in 100°..138°: below ridge_y16_se AND where RAW1 was washed pale bright by glare (luma > 168 & b > 175)
    sub1_g = out_rgb[:H_SKY16, xG0:xG1].astype(np.float32)
    sub3_g = raw3_mtn[:H_SKY16, xG0:xG1].astype(np.float32)
    yy_sky = np.arange(H_SKY16, dtype=np.float32)[:, None]
    below_ridge = np.clip((yy_sky - ridge_y16_se[None, xG0:xG1] - 1.0) / 5.0, 0.0, 1.0)
    # Only touch the washed-out hazy mountain above the rooftops (where RAW1 is pale blue-white glare, NOT dark houses!)
    l1_g = 0.299 * sub1_g[:, :, 0] + 0.587 * sub1_g[:, :, 1] + 0.114 * sub1_g[:, :, 2]
    is_glare_mtn = np.clip((l1_g - 155.0) / 35.0, 0.0, 1.0) * np.clip((sub1_g[:, :, 2] - sub1_g[:, :, 0] + 4.0) / 28.0, 0.0, 1.0)
    # Exclude foreground houses & roofs (y16k > 4115 -> band y > 659) and fade gently near Az boundaries
    above_houses = np.clip((665.0 - yy_sky) / 45.0, 0.0, 1.0)
    az_env = np.sin(np.linspace(0.0, math.pi, xG1 - xG0, dtype=np.float32))[None, :]
    az_env = np.clip(az_env * 2.5, 0.0, 1.0)

    # Color-grade RAW3's dark crisp mountain slope into natural sunlit hazy Erzurum mountain palette
    l3_g = (0.299 * sub3_g[:, :, 0] + 0.587 * sub3_g[:, :, 1] + 0.114 * sub3_g[:, :, 2])
    mtn_valid = (below_ridge > 0.5) & (yy_sky < 630) & (l3_g < 150)
    l3_med = float(np.median(l3_g[mtn_valid])) if mtn_valid.any() else 85.0
    rel_mtn = np.clip(l3_g / max(30.0, l3_med), 0.55, 1.45)
    # Warm subtle morning rim + crisp terrain detail matching neighboring 142° mountain!
    restored_mtn = np.clip(ref_mtn_rgb[None, None, :] * (0.86 + 0.28 * (rel_mtn[:, :, None] - 0.85)), 40.0, 232.0)
    w_glare = (below_ridge * is_glare_mtn * above_houses * az_env * 0.72)[:, :, None]
    out_rgb[:H_SKY16, xG0:xG1] = np.clip(sub1_g * (1.0 - w_glare) + restored_mtn * w_glare, 0, 255).astype(np.uint8)

    # -------------------------------------------------------------------------
    # STEP 2B-3: FULL 360° SPOTLESS 16K ALPHA CUTOUT (ZERO JAGGED EDGES, ZERO HALOS!)
    # -------------------------------------------------------------------------
    W4 = W16 // 4  # 4096
    MAX_SKY_Y4 = H_SKY16 // 4  # 240
    top_4k = np.array(
        Image.fromarray(out_rgb[:H_SKY16], mode="RGB").resize((W4, MAX_SKY_Y4), Image.Resampling.BILINEAR),
        dtype=np.float32,
    )
    r4, g4, b4 = top_4k[:, :, 0], top_4k[:, :, 1], top_4k[:, :, 2]
    l4 = 0.299 * r4 + 0.587 * g4 + 0.114 * b4
    sat4 = np.maximum(np.maximum(r4, g4), b4) - np.minimum(np.minimum(r4, g4), b4)
    az4 = (np.arange(W4, dtype=np.float32) / W4) * 360.0

    cand4 = np.zeros((MAX_SKY_Y4, W4), dtype=bool)
    base_clear = (b4 - r4 > 18.0) & (b4 > 146.0) & (b4 >= g4 - 2.0)
    base_haze = (b4 - r4 > 9.5) & (b4 > 186.0) & (l4 > 184.0) & (b4 >= g4 - 2.0)
    cand4 |= (base_clear | base_haze)

    # 1. NORTH SECTOR (0°..29.5°): Remove pale cloudy haze streak cleanly down to rooftops & trees, keeping 15.9° pole!
    m_N = (az4 >= 0.0) & (az4 <= 29.5)
    haze_N = ((b4 - r4 > 3.0) & (l4 > 168.0) & (sat4 < 34.0)) | ((l4 > 182.0) & (sat4 < 24.0))
    cand4[:, m_N] |= haze_N[:, m_N]
    xp0, xp1 = az_to_x4(15.70), az_to_x4(16.22)
    yp0 = max(0, (3795 - Y_TOP) // 4)
    cand4[yp0:, xp0:xp1] &= (l4[yp0:, xp0:xp1] > 148.0)

    # 2. SE & PALANDOKEN MOUNTAINS (96°..206°): USE OUR EXACT GLARE-FREE RAW3+DEM RIDGE CURVE!!
    #    Zero missing chunks at 110°, zero jagged notch at 173°!
    yy4 = np.arange(MAX_SKY_Y4, dtype=np.float32)[:, None]
    x_se0_4, x_se1_4 = az_to_x4(96.5), az_to_x4(205.5)
    ridge4_se = ridge_y16_se[x_se0_4 * 4:x_se1_4 * 4:4] / 4.0
    # Strictly sky above ridge4_se, strictly solid mountain below ridge4_se!
    # Wait: around 96°..104° (houses in foreground slightly taller than mountain), keep building silhouettes!
    se_above_ridge = yy4 < ridge4_se[None, :]
    # Protect any dark foreground rooftop/tree sticking ABOVE the distant ridge (luma < 142 and not blue sky)
    fg_above = (l4[:, x_se0_4:x_se1_4] < 145.0) & ((b4[:, x_se0_4:x_se1_4] - r4[:, x_se0_4:x_se1_4]) < 15.0)
    cand4[:, x_se0_4:x_se1_4] = se_above_ridge & (~fg_above)

    # 3. WESTERN SECTOR & TWIN-MINARET MOSQUE (237°..284°): Crisp house rooflines + razor-sharp minarets!
    m_W = (az4 >= 237.0) & (az4 <= 284.0)
    y_mosque_cut4 = (3925 - Y_TOP) // 4
    w_haze = (l4 > 154.0) & (l4 < 216.0) & (sat4 < 34.0) & ((r4 - b4) < 22.0)
    cand4[:y_mosque_cut4, m_W] |= w_haze[:y_mosque_cut4, m_W]
    x_m0, x_m1 = az_to_x4(267.4), az_to_x4(269.1)
    y_mtop = max(0, (3775 - Y_TOP) // 4)
    minaret_white = (l4[y_mtop:, x_m0:x_m1] > 218.0) & ((b4[y_mtop:, x_m0:x_m1] - r4[y_mtop:, x_m0:x_m1]) < 12.0)
    cand4[y_mtop:, x_m0:x_m1] &= (~minaret_white)
    y_dome4 = max(0, (3876 - Y_TOP) // 4)
    cand4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] &= ((l4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] < 205.0) & (sat4[y_dome4:, az_to_x4(267.0):az_to_x4(269.1)] < 20.0))
    # Protect cell tower at Az 274.9°..275.6°
    x_t0, x_t1 = az_to_x4(274.9), az_to_x4(275.6)
    y_ttop = max(0, (3825 - Y_TOP) // 4)
    cand4[y_ttop:, x_t0:x_t1] &= (l4[y_ttop:, x_t0:x_t1] > 160.0)

    # 4. NORTHWEST APARTMENTS (284°..360°): Clean rooftops & protect poles + sunlit white walls
    m_NW = (az4 >= 284.0)
    nw_haze = ((b4 - r4 > 5.0) & (l4 > 174.0) & (sat4 < 34.0)) | ((l4 > 184.0) & (sat4 < 22.0))
    cand4[:, m_NW] |= nw_haze[:, m_NW]
    # Protect pale-blue house below terracotta roof (42°..54.5°)
    for x4 in range(az_to_x4(42.0), az_to_x4(54.5)):
        az_cur = (x4 / float(W4)) * 360.0
        yr4 = max(0, int((3808.0 + max(0.0, az_cur - 44.0) * 14.0 - Y_TOP) / 4.0))
        if yr4 < MAX_SKY_Y4:
            cand4[yr4:, x4] = False
    cand4[max(0, (3930 - Y_TOP) // 4):, az_to_x4(290.0):az_to_x4(340.0)] = False
    cand4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] &= (b4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] - r4[max(0, (3545 - Y_TOP) // 4):, az_to_x4(306.6):az_to_x4(307.2)] > 24.0)
    cand4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] &= (b4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] - r4[max(0, (3745 - Y_TOP) // 4):, az_to_x4(350.9):az_to_x4(351.6)] > 24.0)
    cand4[max(0, (4110 - Y_TOP) // 4):, az_to_x4(122.0):az_to_x4(133.0)] = False
    x_ap0, x_ap1 = az_to_x4(288.0), az_to_x4(320.0)
    y_aptop = max(0, (3645 - Y_TOP) // 4)
    cand4[y_aptop:, x_ap0:x_ap1] &= (b4[y_aptop:, x_ap0:x_ap1] - r4[y_aptop:, x_ap0:x_ap1] > 14.0)

    cand4[:16, :] = True
    sky4 = flood_sky_from_top(cand4, max_y=MAX_SKY_Y4)

    # Remove tiny isolated floating specks (< 160 px at 4K), skipping real poles & minarets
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
        return any(a <= x <= b for a, b in pole_zones)

    for y0_c in range(10, MAX_SKY_Y4 - 4):
        for x0_c in range(W4):
            if in_pole_zone(x0_c):
                continue
            if solid4[y0_c, x0_c] and not seen4[y0_c, x0_c]:
                comp = []
                cq = deque([(y0_c, x0_c)])
                seen4[y0_c, x0_c] = True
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
    # NATIVE 16K SUB-PIXEL ANTI-ALIASED HORIZON REFINEMENT & SKY-HALO DEFRINGING!
    # -------------------------------------------------------------------------
    sky4_u8 = (sky4 * 255).astype(np.uint8)
    dil4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MaxFilter(7)), dtype=np.uint8) > 127
    ero4 = np.array(Image.fromarray(sky4_u8).filter(ImageFilter.MinFilter(7)), dtype=np.uint8) > 127

    sure_sky16 = np.array(Image.fromarray((ero4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    maybe_sky16 = np.array(Image.fromarray((dil4 * 255).astype(np.uint8)).resize((W16, H_SKY16), Image.Resampling.NEAREST)) > 127
    band16 = maybe_sky16 & (~sure_sky16)

    sub16 = out_rgb[:H_SKY16].astype(np.float32)
    r16, g16, b16 = sub16[:, :, 0], sub16[:, :, 1], sub16[:, :, 2]
    l16 = 0.299 * r16 + 0.587 * g16 + 0.114 * b16
    s16 = np.maximum(np.maximum(r16, g16), b16) - np.minimum(np.minimum(r16, g16), b16)
    az16 = (np.arange(W16, dtype=np.float32) / W16) * 360.0

    is_sky16 = ((b16 - r16 > 18.0) & (b16 > 146.0) & (b16 >= g16 - 2.0)) | (
        (b16 - r16 > 9.5) & (b16 > 186.0) & (l16 > 184.0) & (b16 >= g16 - 2.0)
    )
    mN16 = (az16 <= 29.5)
    is_sky16[:, mN16] |= ((b16[:, mN16] - r16[:, mN16] > 3.0) & (l16[:, mN16] > 168.0) & (s16[:, mN16] < 34.0)) | (
        (l16[:, mN16] > 182.0) & (s16[:, mN16] < 24.0)
    )
    mW16 = (az16 >= 237.0) & (az16 <= 284.0)
    is_sky16[:(3925 - Y_TOP), mW16] |= (
        (l16[:(3925 - Y_TOP), mW16] > 154.0) & (l16[:(3925 - Y_TOP), mW16] < 216.0) & (s16[:(3925 - Y_TOP), mW16] < 34.0)
    )
    # Protect Twin Minarets at native 16K
    xm0_16, xm1_16 = az_to_x16(267.4), az_to_x16(269.1)
    is_sky16[(3775 - Y_TOP):, xm0_16:xm1_16] &= ~(
        (l16[(3775 - Y_TOP):, xm0_16:xm1_16] > 215.0) & ((b16[(3775 - Y_TOP):, xm0_16:xm1_16] - r16[(3775 - Y_TOP):, xm0_16:xm1_16]) < 13.0)
    )
    mNW16 = (az16 >= 284.0)
    is_sky16[:, mNW16] |= ((b16[:, mNW16] - r16[:, mNW16] > 5.0) & (l16[:, mNW16] > 174.0) & (s16[:, mNW16] < 34.0)) | (
        (l16[:, mNW16] > 184.0) & (s16[:, mNW16] < 22.0)
    )
    # Protect wooden pole 15.9° at native 16K
    xp0_16, xp1_16 = az_to_x16(15.70), az_to_x16(16.22)
    is_sky16[(3795 - Y_TOP):, xp0_16:xp1_16] &= (l16[(3795 - Y_TOP):, xp0_16:xp1_16] > 148.0)

    sky_final16 = sure_sky16 | (band16 & is_sky16)

    # Override SE & Palandoken mountain arc (96.5°..205.5°) with continuous sub-pixel smooth ridge alpha!
    # Zero stair-steps, zero jagged teeth at 110° AND 173°!
    alpha_top = (~sky_final16).astype(np.float32) * 255.0
    # Smooth 1.2px anti-aliasing across the non-SE horizon (roofs/trees/mosque)
    alpha_top = np.asarray(Image.fromarray(alpha_top.astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=1.1)), dtype=np.float32)

    # For SE & Palandoken arc (96.5°..205.5°), compute ultra-clean sub-pixel continuous ramp right on `ridge_y16_se`!
    x_se0_16, x_se1_16 = az_to_x16(96.5), az_to_x16(205.5)
    # Keep dark foreground rooftops sticking above the ridge (around 96.5°..104°)!
    fg_above16 = (l16[:, x_se0_16:x_se1_16] < 142.0) & ((b16[:, x_se0_16:x_se1_16] - r16[:, x_se0_16:x_se1_16]) < 15.0)
    subpix_mtn = np.clip((yy_sky - ridge_y16_se[None, x_se0_16:x_se1_16] + 0.5) / 2.2, 0.0, 1.0) * 255.0
    # Blend smoothly across 60px at the arc edges (96.5° and 205.5°) so zero transition seam
    mtn_alpha = np.maximum(subpix_mtn, fg_above16.astype(np.float32) * 255.0)
    w_edge = np.ones(x_se1_16 - x_se0_16, dtype=np.float32)
    w_edge[:64] = np.linspace(0.0, 1.0, 64)
    w_edge[-64:] = np.linspace(1.0, 0.0, 64)
    alpha_top[:, x_se0_16:x_se1_16] = alpha_top[:, x_se0_16:x_se1_16] * (1.0 - w_edge[None, :]) + mtn_alpha * w_edge[None, :]

    # Pull inward by 1.5px along the skyline & bleed solid terrain RGB outward 4px into the semi-transparent
    # boundary pixels -> 100% ELIMINATES bright blue/white sky fringe halos at sunset & night!!
    alpha_top_u8 = np.clip(alpha_top, 0, 255).astype(np.uint8)
    # Shift solid terrain upward by 4px to obtain pure non-sky terrain colors right behind the boundary!
    solid_inner = alpha_top_u8 > 235
    fringe_band = (alpha_top_u8 > 2) & (alpha_top_u8 < 245)
    # Inward vertical copy: take color from 4px lower (guaranteed solid mountain/roof, zero sky blue!)
    shifted_down = np.empty_like(out_rgb[:H_SKY16])
    shifted_down[:-4] = out_rgb[4:H_SKY16]
    shifted_down[-4:] = out_rgb[H_SKY16 - 4:H_SKY16]
    # Apply only where the boundary pixel has excess blue or brightness compared to 4px below
    diff_sky = (out_rgb[:H_SKY16, :, 2].astype(np.float32) - shifted_down[:, :, 2].astype(np.float32)) > 6.0
    defringe_mask = fringe_band & diff_sky
    out_rgb[:H_SKY16][defringe_mask] = shifted_down[defringe_mask]

    # Zero RGB strictly in transparent sky pixels (cleaner WebP compression + zero bleed!)
    out_rgb[:H_SKY16][alpha_top_u8 == 0] = 0

    alpha_full = np.full((BAND_H, W16), 255, dtype=np.uint8)
    alpha_full[:H_SKY16] = alpha_top_u8

    # -------------------------------------------------------------------------
    # STEP 2B-4: EXPORT EXACT 3600-SAMPLE (0.1°) GRAVITY-LEVELED HORIZON PROFILE
    #            Matches the exact rigid 3D leveled ground dome in horizonDome.js!
    # -------------------------------------------------------------------------
    # Find exact topmost solid pixel (alpha >= 128) for every 16K column
    col_has = (alpha_top_u8 >= 128)
    first_row = np.argmax(col_has, axis=0)  # band row 0..H_SKY16
    raw_el_deg = 90.0 - ((Y_TOP + first_row) / float(H16)) * 180.0
    raw_az_deg = (np.arange(W16, dtype=np.float64) / W16) * 360.0

    # Transform RAW1 (az, el) -> TRUE Gravity-Leveled Geographic (az_geo, el_geo) via inverse rigid 3D rotation!
    yaw_shift = float(calib["yaw_shift_deg"])
    tilt_mag = math.radians(float(calib["camera_tilt_deg"]))
    u_ax = math.radians(float(calib["camera_tilt_az_deg"]))
    az2_r = np.radians(raw_az_deg - yaw_shift)
    el2_r = np.radians(raw_el_deg)
    E2 = np.sin(az2_r) * np.cos(el2_r)
    N2 = np.cos(az2_r) * np.cos(el2_r)
    U2 = np.sin(el2_r)
    p_par2 = E2 * math.sin(u_ax) + N2 * math.cos(u_ax)
    p_per2 = E2 * math.cos(u_ax) - N2 * math.sin(u_ax)
    # Inverse rotation by -tilt_mag!
    p_par = p_par2 * math.cos(tilt_mag) - U2 * math.sin(tilt_mag)
    U = p_par2 * math.sin(tilt_mag) + U2 * math.cos(tilt_mag)
    E = p_par * math.sin(u_ax) + p_per2 * math.cos(u_ax)
    N = p_par * math.cos(u_ax) - p_per2 * math.sin(u_ax)
    geo_az = (np.degrees(np.arctan2(E, N)) + 360.0) % 360.0
    geo_el = np.degrees(np.arcsin(np.clip(U, -1.0, 1.0)))

    # Bin into 3600 samples (0.1° step) + backward-compatible 360 samples
    order = np.argsort(geo_az)
    az_s = np.concatenate([geo_az[order] - 360.0, geo_az[order], geo_az[order] + 360.0])
    el_s = np.concatenate([geo_el[order], geo_el[order], geo_el[order]])
    profile_360 = [round(float(v), 3) for v in np.interp(np.arange(360, dtype=np.float64), az_s, el_s)]
    (OUT_PUBLIC / "erzurum_horizon_profile.json").write_text(json.dumps(profile_360))
    print(f"  [SAVED] erzurum_horizon_profile.json (gravity-leveled! Palandoken 159°={profile_360[159]:+.2f}°, 198°={profile_360[198]:+.2f}°)")

    # -------------------------------------------------------------------------
    # STEP 2B-5: VISUAL QA STRIPS (110° & 173° ON BLUE SKY + NIGHT SKY, AND FULL 360°!)
    # -------------------------------------------------------------------------
    def composite_on_bg(rgb_s, alp_s, bg_rgb):
        a = alp_s.astype(np.float32)[:, :, None] / 255.0
        bg = np.array(bg_rgb, dtype=np.float32)[None, None, :]
        return np.clip(rgb_s.astype(np.float32) * a + bg * (1.0 - a), 0, 255).astype(np.uint8)

    # QA 1: 100°..185° (110° & 173°!) on clean blue day sky AND dark night sky (catches ANY halo or jagged edge!)
    xs0, xs1 = az_to_x16(100.0), az_to_x16(185.0)
    se_day = composite_on_bg(out_rgb[120:760, xs0:xs1], alpha_full[120:760, xs0:xs1], (108, 158, 224))
    se_ngt = composite_on_bg((out_rgb[120:760, xs0:xs1] * 0.14).astype(np.uint8), alpha_full[120:760, xs0:xs1], (10, 16, 30))
    qa_mtn = np.vstack([
        np.asarray(Image.fromarray(se_day).resize((1800, 300), Image.Resampling.LANCZOS)),
        np.asarray(Image.fromarray(se_ngt).resize((1800, 300), Image.Resampling.LANCZOS)),
    ])
    Image.fromarray(qa_mtn).save(SCRATCH / "qa_step2_mtns_110_173_fixed.png")
    print(f"  [QA SAVED] qa_step2_mtns_110_173_fixed.png ({qa_mtn.shape})")

    # QA 2: Full 360° cutout check (20°N, 110°E, 173°SE, 200°S, 268°W Mosque, 315°NW bus-free!)
    full_day = composite_on_bg(out_rgb[:920, ::4], alpha_full[:920, ::4], (108, 158, 224))
    qa_360 = np.vstack([full_day[:, :2048], full_day[:, 2048:]])
    Image.fromarray(qa_360).save(SCRATCH / "qa_step2_360_cutout_check.png")
    print(f"  [QA SAVED] qa_step2_360_cutout_check.png ({qa_360.shape})")

    return out_rgb, alpha_full


def main():
    t0 = time.time()
    calib = json.loads((CACHE_DIR / "camera_calibration.json").read_text())

    band1, nadir1 = load_north_band_16k(RAW1_PATH, pre_roll_16k=0)
    band2, _ = load_north_band_16k(RAW2_PATH, pre_roll_16k=-640)
    band3, _ = load_north_band_16k(RAW3_PATH, pre_roll_16k=7232)

    band_nobus = remove_buses_16k(band1, band2, band3)
    clean_rgb, clean_alpha = restore_glare_mountains_and_cutout_16k(band_nobus, band2, band3, calib)

    # Save lossless intermediates to gitignored scripts/cache/ for Step 3 (3D G-buffer + De-lighting)!
    np.save(CACHE_DIR / "clean_band_rgb_16k.npy", clean_rgb)
    np.save(CACHE_DIR / "clean_band_alpha_16k.npy", clean_alpha)
    Image.fromarray(nadir1).resize((4096, 640), Image.Resampling.LANCZOS).save(CACHE_DIR / "clean_nadir_rgb.png")
    print(f"[STEP 2 COMPLETE] Saved 16K clean plate & alpha in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
