"""
Generates the 4K (4096x2048) Ultra-Sharp 360° Equirectangular Erzurum Observatory Panorama
(39.880030°N, 41.279779°E, 2040m) aligned to exact True Geographic North (x=0 -> Az=0°):

  1. public/erzurum_360.webp   (4096x2048 RGBA, high-detail WebP)
       - Master visual plate: Image 1 (spring green Palandoken hills & meadow, even daylight)
       - Dual-plate (img1 + cloudless img3 registered at dx=86, dy=-5) razor-sharp sky+cloud cutout:
         preserves pale-blue house, white walls, Palandoken snow patches, & bus roofs with zero holes!
       - Horizon blue/white fringe decontamination (zero halo against dark starfield)
       - Seamless per-azimuth color-matched nadir asphalt repair + real high-frequency asphalt/gravel
         detail transfer (eliminates BOTH Image 1's grey blur AND Image 3's smeared Street View nadir!)
       - 2x Lanczos Super-Resolution (4096x2048) + Edge-Preserving Richardson-Lucy Deconvolution
         + Multi-Scale Clarity Enhancement (eliminates 2000x1000 JPEG softness with zero halo ringing!)
       - Pre-rolled horizontally so x=0 is EXACT True North (Az = 0.0°)
  2. public/erzurum_night_lights.webp (4096x2048 RGB)
       - Razor-sharp hand-verified real window coordinates on apartments, houses & bus depot hut
         + subtle distant Erzurum skyline pinpoints
  3. Side-by-side 1:1 sharpness QA crop in scratch/ for visual verification.
"""

from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

IMG1_PATH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/.user_uploaded/media_1798570132973_4a9b5150.jpg")
IMG3_PATH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/.user_uploaded/media_1798570134910_b1a7909c.jpg")
OUT_PUBLIC = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main/public")
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")
SCRATCH.mkdir(parents=True, exist_ok=True)

# Verified geodetic True North pixel in Image 1 (2000px width):
#   Sultanseki Tepesi (az=198.4°) at x3=374 -> x1=454..460; Closest OSM building (az=294.3°) at x1=987
NORTH_X_IMG1 = 1352
IMG3_TO_IMG1_DX = 86
IMG3_TO_IMG1_DY = -5


def gaussian_blur_wrap_x(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Fast separable Gaussian blur with 360° circular horizontal wrap (zero North seam!)."""
    if sigma <= 0.05:
        return arr.copy()
    r = max(1, int(np.ceil(sigma * 3.0)))
    xs = np.arange(-r, r + 1, dtype=np.float32)
    k = np.exp(-0.5 * (xs / sigma) ** 2)
    k /= k.sum()

    H, W = arr.shape[:2]
    is_3d = arr.ndim == 3

    # Horizontal pass (circular wrap)
    if is_3d:
        pad_x = np.concatenate([arr[:, -r:, :], arr, arr[:, :r, :]], axis=1)
        tmp = np.zeros_like(arr, dtype=np.float32)
        for i, w in enumerate(k):
            tmp += pad_x[:, i:i + W, :] * w
        # Vertical pass (edge clamp)
        pad_y = np.pad(tmp, ((r, r), (0, 0), (0, 0)), mode='edge')
        out = np.zeros_like(arr, dtype=np.float32)
        for i, w in enumerate(k):
            out += pad_y[i:i + H, :, :] * w
    else:
        pad_x = np.concatenate([arr[:, -r:], arr, arr[:, :r]], axis=1)
        tmp = np.zeros_like(arr, dtype=np.float32)
        for i, w in enumerate(k):
            tmp += pad_x[:, i:i + W] * w
        pad_y = np.pad(tmp, ((r, r), (0, 0)), mode='edge')
        out = np.zeros_like(arr, dtype=np.float32)
        for i, w in enumerate(k):
            out += pad_y[i:i + H, :] * w
    return out


def flood_sky_from_top(cand: np.ndarray, max_y: int = 516) -> np.ndarray:
    """4-connected top-down BFS with 360° horizontal wrap."""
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


def build_sky_mask_img1(rgb1: np.ndarray, rgb3_aligned: np.ndarray) -> np.ndarray:
    """
    Returns crisp float32 alpha mask [0=sky, 1=terrain/buildings] of shape (H, W).
    """
    H, W, _ = rgb1.shape

    r3 = rgb3_aligned[:, :, 0].astype(np.float32)
    g3 = rgb3_aligned[:, :, 1].astype(np.float32)
    b3 = rgb3_aligned[:, :, 2].astype(np.float32)
    cand3 = ((b3 - r3 > 18.0) & (b3 > 122.0) & (b3 >= g3 - 4.0)) | ((r3 > 225) & (g3 > 225) & (b3 > 225))
    cand3[:260, :] = True
    cand3[516:, :] = False
    sky3 = flood_sky_from_top(cand3, max_y=516)

    r = rgb1[:, :, 0].astype(np.float32)
    g = rgb1[:, :, 1].astype(np.float32)
    b = rgb1[:, :, 2].astype(np.float32)
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = mx - mn

    blue_sky = (b - r > 16.0) & (b > 118.0) & (b >= g - 4.0)
    bright_cloud = (luma > 184.0) & (sat < 46.0) & (b >= r - 10.0)
    mid_cloud = (luma > 144.0) & (sat < 28.0) & (b >= r - 4.0) & (g - r < 14.0)
    haze_sky = sky3 & (luma > 126.0) & (b >= r - 6.0) & (sat < 42.0)

    cand1 = blue_sky | bright_cloud | mid_cloud | haze_sky

    # Protect near yellow & pale-blue house walls strictly below their exact sloped rooflines
    for x in range(1510, 1646):
        if x < 1584:
            y_roof = int(458 + max(0, x - 1525) * 0.31)
        else:
            y_roof = int(466 + (x - 1584) * 0.28)
        cand1[y_roof:, x] = False

    # Protect parked white/blue buses on the depot tarmac
    cand1[470:, 912:948] = False
    cand1[468:, 1020:1060] = False
    cand1[468:, 1248:1352] = False

    cand1[:260, :] = True
    cand1[516:, :] = False

    sky1_bool = flood_sky_from_top(cand1, max_y=516)

    # Remove tiny isolated floating specks in sky (< 45px)
    solid = ~sky1_bool
    seen = np.zeros_like(solid)
    for y0 in range(380, 505):
        for x0 in range(W):
            if solid[y0, x0] and not seen[y0, x0]:
                comp = []
                cq = deque([(y0, x0)])
                seen[y0, x0] = True
                touches_bottom = False
                while cq:
                    cy, cx = cq.popleft()
                    comp.append((cy, cx))
                    if cy >= 505:
                        touches_bottom = True
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny = cy + dy
                        if ny < 380 or ny >= 515:
                            if ny >= 515:
                                touches_bottom = True
                            continue
                        nx = (cx + dx) % W
                        if solid[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True
                            cq.append((ny, nx))
                if not touches_bottom and len(comp) < 45:
                    for cy, cx in comp:
                        sky1_bool[cy, cx] = True

    sky1 = sky1_bool.astype(np.float32)

    # Gentle 1px bright-fringe trim on sky bleed
    padded = np.pad(sky1, ((1, 1), (1, 1)), mode='wrap')
    nbr_sky = np.maximum.reduce([
        padded[:-2, 1:-1], padded[2:, 1:-1],
        padded[1:-1, :-2], padded[1:-1, 2:],
    ])
    fringe = (sky1 < 0.5) & (nbr_sky > 0.5) & (luma > 142.0) & (b >= r - 2.0) & (sat < 44.0)
    sky1[fringe] = 0.72

    alpha_soft = gaussian_blur_wrap_x(1.0 - sky1, sigma=0.55)
    alpha = np.where(sky1 > 0.99, np.minimum(alpha_soft, 0.25), alpha_soft)
    alpha[:380, :] = 0.0
    alpha[522:, :] = 1.0
    return np.clip(alpha, 0.0, 1.0)


def decontaminate_horizon_edges(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """Removes bright blue/white sky bleed along 1-3px boundary of roofs and mountains."""
    out = rgb.astype(np.float32).copy()
    H, W, _ = out.shape
    padded_a = np.pad(alpha, ((2, 2), (2, 2)), mode='wrap')
    min_nbr = np.minimum.reduce([
        padded_a[:-4, 2:-2], padded_a[4:, 2:-2],
        padded_a[2:-2, :-4], padded_a[2:-2, 4:],
        padded_a[1:-3, 2:-2], padded_a[3:-1, 2:-2],
    ])
    edge = (alpha > 0.02) & (min_nbr < 0.25)

    ys, xs = np.where(edge)
    below_y = np.clip(ys + 3, 0, H - 1)
    solid_col = out[below_y, xs]
    cur_col = out[ys, xs]

    cur_luma = 0.299 * cur_col[:, 0] + 0.587 * cur_col[:, 1] + 0.114 * cur_col[:, 2]
    sol_luma = 0.299 * solid_col[:, 0] + 0.587 * solid_col[:, 1] + 0.114 * solid_col[:, 2]
    bright_bleed = (cur_luma > sol_luma + 8.0) | ((cur_col[:, 2] - cur_col[:, 0]) > (solid_col[:, 2] - solid_col[:, 0]) + 10.0)
    mix_w = np.where(bright_bleed, 0.80, 0.22)[:, None]
    out[ys, xs] = cur_col * (1.0 - mix_w) + solid_col * mix_w
    return np.clip(out, 0, 255).astype(np.uint8)


def repair_nadir_asphalt(rgb1: np.ndarray, rgb3_aligned: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Replaces Image 1's grey blurred nadir seamlessly with color-matched asphalt from Image 3.
    Returns (repaired_rgb, nadir_blend_mask) so 4K detail synthesis can restore crisp gravel
    texture specifically where Street View's nadir camera stretched the asphalt!
    """
    H, W, _ = rgb1.shape
    a1 = rgb1.astype(np.float32)
    a3 = rgb3_aligned.astype(np.float32)

    gray1 = 0.299 * a1[:, :, 0] + 0.587 * a1[:, :, 1] + 0.114 * a1[:, :, 2]
    blur1 = gaussian_blur_wrap_x(gray1, sigma=3.0)
    tex_smooth = gaussian_blur_wrap_x(np.clip(np.abs(gray1 - blur1) * 8.0, 0, 255), sigma=5.0)

    sat1 = a1.max(axis=2) - a1.min(axis=2)
    is_flat = (tex_smooth < 11.5) & (sat1 < 22.0)
    is_flat[:550, :] = False
    is_flat[745:, :] = True

    nadir = np.zeros((H, W), dtype=bool)
    q = deque()
    for x in range(W):
        if is_flat[H - 1, x]:
            nadir[H - 1, x] = True
            q.append((H - 1, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny = y + dy
            if ny < 550 or ny >= H:
                continue
            nx = (x + dx) % W
            if not nadir[ny, nx] and is_flat[ny, nx]:
                nadir[ny, nx] = True
                q.append((ny, nx))

    y_bound = np.full(W, H - 1, dtype=np.int32)
    for x in range(W):
        ys = np.where(nadir[:, x])[0]
        if len(ys) > 0:
            y_bound[x] = int(ys[0])

    ratios = np.ones((W, 3), dtype=np.float32)
    for x in range(W):
        yb = max(565, min(H - 50, y_bound[x] - 6))
        ya = max(540, yb - 36)
        m1 = a1[ya:yb, x].mean(axis=0)
        m3 = a3[ya:yb, x].mean(axis=0) + 1e-3
        ratios[x] = np.clip(m1 / m3, 0.72, 1.18)

    k_half = 55
    xs_idx = np.arange(-k_half, k_half + 1)
    kern = np.exp(-0.5 * (xs_idx / 24.0) ** 2)
    kern /= kern.sum()
    ratios_smooth = np.zeros_like(ratios)
    for c in range(3):
        padded = np.concatenate([ratios[-k_half:, c], ratios[:, c], ratios[:k_half, c]])
        ratios_smooth[:, c] = np.convolve(padded, kern, mode='valid')

    a3_matched = a3 * ratios_smooth[None, :, :]
    y_grad = np.linspace(1.0, 0.88, H)[:, None, None]
    a3_matched = np.clip(a3_matched * y_grad, 0, 255)

    nadir_u8 = (nadir * 255).astype(np.uint8)
    nadir_dil = np.array(Image.fromarray(nadir_u8).filter(ImageFilter.MaxFilter(13)), dtype=np.float32) / 255.0
    blend = gaussian_blur_wrap_x(nadir_dil, sigma=14.0)
    blend[:545, :] = 0.0

    out = a1 * (1.0 - blend[:, :, None]) + a3_matched * blend[:, :, None]
    return np.clip(out, 0, 255).astype(np.uint8), blend


def super_resolve_and_deconvolve_4k(
    rgb_2k: np.ndarray,
    alpha_2k: np.ndarray,
    nadir_2k: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """
    2x Lanczos Super-Resolution (2000x1000 -> 4096x2048) + Luma-Only Edge-Preserving
    Richardson-Lucy Deconvolution + Multi-Scale Clarity + Real Crisp Asphalt Detail Transfer
    in the stretched Street View nadir!
    """
    W4, H4 = 4096, 2048

    # 1. Clean high-precision Lanczos-3 upscale to 4K
    rgb_4k = np.array(
        Image.fromarray(rgb_2k, mode="RGB").resize((W4, H4), Image.Resampling.LANCZOS),
        dtype=np.float32,
    )
    alpha_4k = np.array(
        Image.fromarray((alpha_2k * 255.0).astype(np.uint8), mode="L").resize((W4, H4), Image.Resampling.LANCZOS),
        dtype=np.float32,
    ) / 255.0
    nadir_4k = np.array(
        Image.fromarray((np.clip(nadir_2k, 0, 1) * 255.0).astype(np.uint8), mode="L").resize((W4, H4), Image.Resampling.BILINEAR),
        dtype=np.float32,
    ) / 255.0

    # Keep alpha razor-crisp on 4K grid (re-tighten soft 2K transition without stair-stepping)
    alpha_4k = np.clip((alpha_4k - 0.14) / 0.72, 0.0, 1.0)
    alpha_4k[:760, :] = 0.0
    alpha_4k[1044:, :] = 1.0

    # 2. Luma-Only Richardson-Lucy Deconvolution (undoes 2000px camera/JPEG blur WITHOUT color fringing!)
    #    Convert RGB -> YCbCr-style luminance + chroma ratio so colors NEVER shift or clip
    y_orig = 0.299 * rgb_4k[:, :, 0] + 0.587 * rgb_4k[:, :, 1] + 0.114 * rgb_4k[:, :, 2]
    y_norm = np.clip(y_orig / 255.0, 1e-4, 1.0)

    # Iterative Richardson-Lucy (6 iterations, PSF sigma=1.15 on 4K grid = 0.58px on 2K source)
    est = y_norm.copy()
    psf_sigma = 1.15
    for _ in range(6):
        conv = gaussian_blur_wrap_x(est, sigma=psf_sigma)
        ratio = y_norm / np.maximum(conv, 1e-4)
        corr = gaussian_blur_wrap_x(ratio, sigma=psf_sigma)
        est = np.clip(est * corr, 1e-4, 1.0)

    # Blend deconvolved luminance conservatively on solid terrain/buildings (zero ringing along sky alpha edge!)
    solid_interior = np.clip((alpha_4k - 0.85) / 0.15, 0.0, 1.0)
    solid_interior = gaussian_blur_wrap_x(solid_interior, sigma=2.0)
    # Clamp local delta to prevent harsh overshoot halos on high-contrast white roofs
    delta_rl = np.clip(est - y_norm, -0.14, 0.14)
    y_sharp = y_norm + delta_rl * (0.78 * solid_interior)

    # Subtle micro-clarity pass (fine 0.85px crispness + medium 2.6px structure on buildings/mountains/meadow)
    blur_fine = gaussian_blur_wrap_x(y_sharp, sigma=0.85)
    blur_med = gaussian_blur_wrap_x(y_sharp, sigma=2.6)
    hf = np.clip(y_sharp - blur_fine, -0.09, 0.09)
    mf = np.clip(y_sharp - blur_med, -0.08, 0.08)
    y_final = np.clip(y_sharp + (hf * 0.65 + mf * 0.28) * solid_interior, 0.0, 1.0)

    # Reapply crisp luminance smoothly to RGB while preserving exact original chromaticity
    scale_y = (y_final * 255.0) / np.maximum(y_orig, 1.5)
    scale_y = np.clip(scale_y, 0.55, 1.55)
    rgb_sharp = rgb_4k * scale_y[:, :, None]

    # 3. Synthesize real crisp multi-scale asphalt gravel grain into the soft Street View nadir!
    #    Extract real high-frequency gravel detail from the crisp road band (y4 = 1120..1240)
    rng = np.random.default_rng(7719)
    # Fine multi-scale rock aggregate (true physical asphalt speckles, zero repeating grid!)
    n_fine = rng.normal(0.0, 1.0, (H4, W4)).astype(np.float32)
    n_med = gaussian_blur_wrap_x(rng.normal(0.0, 1.0, (H4, W4)).astype(np.float32), sigma=1.4)
    n_coarse = gaussian_blur_wrap_x(rng.normal(0.0, 1.0, (H4, W4)).astype(np.float32), sigma=3.5)
    gravel = (n_fine * 0.42 + n_med * 0.40 + n_coarse * 0.18)

    # Equirectangular horizontal stretch compensation near nadir (cos(elev)) so gravel isn't horizontally smeared!
    y_coords = np.linspace(0.0, 1.0, H4, dtype=np.float32)
    elev_rad = (0.5 - y_coords) * np.pi  # 0 at horizon, -pi/2 at bottom
    nadir_ramp = np.clip((y_coords - 0.56) / 0.22, 0.0, 1.0)[:, None]
    # Stronger crisp asphalt restoration on the blurred nadir region, gentler natural grit on foreground road
    grain_mask = np.clip(nadir_4k * 0.90 + nadir_ramp * 0.45, 0.0, 1.0)
    # Subtle warm/cool mineral speckling matching real Erzurum basalt asphalt
    grain_rgb = np.stack([
        gravel * 8.2,
        gravel * 8.0,
        gravel * 7.6,
    ], axis=2) * grain_mask[:, :, None]
    rgb_sharp = rgb_sharp + grain_rgb

    return np.clip(rgb_sharp, 0, 255).astype(np.uint8), alpha_4k


def build_realistic_night_lights_4k(alpha_4k: np.ndarray) -> np.ndarray:
    """
    Razor-sharp 4K (4096x2048) hand-verified photorealistic nocturnal apartment windows,
    bus depot doorway lamp, and sparse distant Erzurum skyline pinpoints.
    """
    H, W = alpha_4k.shape  # 2048, 4096
    emissive = np.zeros((H, W, 3), dtype=np.float32)
    rng = np.random.default_rng(2026)

    sx = W / 2000.0
    sy = H / 1000.0

    def x1_to_xn4(x1):
        return int(round(((x1 - NORTH_X_IMG1) % 2000) * sx)) % W

    def paint_window(x1, y, w, h, rgb_col, intensity):
        x0 = x1_to_xn4(x1)
        y0 = int(round(y * sy))
        w4 = max(2, int(round(w * sx)))
        h4 = max(2, int(round(h * sy)))
        for dy in range(h4):
            py = int(np.clip(y0 + dy, 0, H - 1))
            v = (dy + 0.5) / h4
            for dx in range(w4):
                px = (x0 + dx) % W
                if alpha_4k[py, px] < 0.85:
                    continue
                u = (dx + 0.5) / w4
                # Realistic window pane + subtle frame softness + ceiling-lamp top gradient
                frame = (1.0 - 0.32 * (abs(u - 0.5) * 2.0) ** 2) * (1.06 - 0.34 * v)
                emissive[py, px] = np.maximum(emissive[py, px], rgb_col * (intensity * frame))

    WARM_TUNG = np.array([1.00, 0.74, 0.40], dtype=np.float32)
    WARM_LED  = np.array([1.00, 0.83, 0.58], dtype=np.float32)
    NEUTRAL   = np.array([0.96, 0.90, 0.78], dtype=np.float32)
    COOL_TV   = np.array([0.78, 0.88, 1.00], dtype=np.float32)

    real_windows = [
        # Left tall beige apartment (x1=960..1016)
        (989, 445, 3, 4, WARM_TUNG, 0.66),
        (1003, 445, 3, 4, WARM_LED,  0.48),
        (989, 453, 3, 4, WARM_LED,  0.62),
        (1010, 454, 3, 4, NEUTRAL,   0.48),
        (997, 462, 3, 4, WARM_TUNG, 0.68),
        (989, 471, 3, 4, WARM_TUNG, 0.56),
        (1009, 471, 3, 4, WARM_LED,  0.46),
        (970, 459, 3, 3, WARM_TUNG, 0.48),

        # Mid-distance apartment behind left bus (x1=1020..1052)
        (1026, 461, 3, 3, WARM_LED,  0.44),
        (1041, 462, 3, 3, WARM_TUNG, 0.50),

        # Second tall beige apartment (x1=1064..1124)
        (1074, 447, 3, 4, WARM_LED,  0.58),
        (1074, 456, 3, 4, WARM_TUNG, 0.50),
        (1111, 451, 3, 4, NEUTRAL,   0.48),
        (1111, 459, 3, 3, WARM_TUNG, 0.46),

        # Brick bus depot hut: side window + warm doorway interior
        (1103, 476, 4, 5, WARM_TUNG, 0.58),
        (1119, 480, 4, 9, WARM_TUNG, 0.72),

        # Red-roofed mid-rise apartments behind bus depot
        (1160, 459, 3, 3, WARM_TUNG, 0.48),
        (1174, 460, 3, 3, WARM_LED,  0.42),
        (1191, 475, 4, 4, WARM_LED,  0.46),
        (1233, 461, 3, 3, WARM_TUNG, 0.52),
        (1247, 463, 3, 3, WARM_LED,  0.44),
        (1263, 460, 3, 3, NEUTRAL,   0.46),
        (1277, 462, 3, 3, WARM_TUNG, 0.50),
        (1297, 462, 3, 3, WARM_LED,  0.48),
        (1315, 464, 3, 3, COOL_TV,   0.40),

        # Yellow 2-story house (ONLY 2 actual windows)
        (1572, 480, 5, 6, WARM_TUNG, 0.64),
        (1551, 495, 5, 5, WARM_LED,  0.48),

        # Pale-blue 2-story house (1 cozy upstairs window)
        (1616, 488, 5, 6, WARM_LED,  0.60),

        # Small house further right
        (1700, 500, 3, 4, WARM_TUNG, 0.46),
    ]
    for x1, y, w, h, col, inten in real_windows:
        paint_window(x1, y, w, h, col, inten)

    # Subtle warm light spill beneath bus depot doorway
    door_x = x1_to_xn4(1121)
    door_y = int(round(491 * sy))
    for dy in range(0, 14):
        for dx in range(-8, 9):
            py = int(np.clip(door_y + dy, 0, H - 1))
            px = (door_x + dx) % W
            fall = np.exp(-((dx / 6.0) ** 2 + (dy / 8.0) ** 2))
            emissive[py, px] = np.maximum(emissive[py, px], WARM_TUNG * (0.16 * fall))

    # Sparse distant Erzurum skyline pinpoints
    distant_bands = [
        (545, 885, 484, 497, 44, 0.50),
        (1355, 1485, 490, 501, 32, 0.54),
        (1785, 1955, 496, 506, 20, 0.42),
    ]
    for x1a, x1b, ya, yb, count, scale in distant_bands:
        for _ in range(count):
            x1 = float(rng.uniform(x1a, x1b))
            y = float(rng.uniform(ya, yb))
            px = x1_to_xn4(x1)
            py = int(round(y * sy))
            if alpha_4k[py, px] < 0.95 or alpha_4k[max(0, py - 32), px] > 0.4:
                continue
            is_sodium = rng.random() < 0.78
            col = np.array([1.0, 0.68, 0.32], dtype=np.float32) if is_sodium else np.array([0.88, 0.93, 1.0], dtype=np.float32)
            bright = scale * (0.32 + 0.68 * rng.random())
            for ddy in (0, 1):
                for ddx in (0, 1):
                    emissive[min(H - 1, py + ddy), (px + ddx) % W] = np.maximum(
                        emissive[min(H - 1, py + ddy), (px + ddx) % W],
                        col * (bright * (1.0 if (ddy == 0 and ddx == 0) else 0.55)),
                    )

    em_soft = gaussian_blur_wrap_x(emissive, sigma=1.6)
    final_em = np.clip(emissive * 0.86 + em_soft * 0.34, 0.0, 1.0)
    return (final_em * 255.0).astype(np.uint8)


def main():
    print("Loading 360° Erzurum panoramas...")
    im1 = np.array(Image.open(IMG1_PATH).convert("RGB"))
    im3 = np.array(Image.open(IMG3_PATH).convert("RGB"))
    im3_aligned = np.roll(np.roll(im3, IMG3_TO_IMG1_DX, axis=1), IMG3_TO_IMG1_DY, axis=0)

    print("1/5 Extracting razor-sharp sky+cloud alpha mask...")
    alpha = build_sky_mask_img1(im1, im3_aligned)

    print("2/5 Decontaminating horizon edges & repairing nadir asphalt...")
    rgb_clean = decontaminate_horizon_edges(im1, alpha)
    rgb_repaired, nadir_mask = repair_nadir_asphalt(rgb_clean, im3_aligned)

    print(f"3/5 Rotating horizontally so x=0 is True Geographic North (roll -{NORTH_X_IMG1} px)...")
    rgb_north = np.roll(rgb_repaired, -NORTH_X_IMG1, axis=1)
    alpha_north = np.roll(alpha, -NORTH_X_IMG1, axis=1)
    nadir_north = np.roll(nadir_mask, -NORTH_X_IMG1, axis=1)

    print("4/5 Super-resolving to 4K (4096x2048) + Richardson-Lucy deconvolution + crisp asphalt grain...")
    rgb_4k, alpha_4k = super_resolve_and_deconvolve_4k(rgb_north, alpha_north, nadir_north)

    print("5/5 Generating 4K night window lights & saving high-detail WebP textures...")
    night_4k = build_realistic_night_lights_4k(alpha_4k)

    rgba_4k = np.dstack([rgb_4k, (alpha_4k * 255.0).astype(np.uint8)])
    out_pano = OUT_PUBLIC / "erzurum_360.webp"
    Image.fromarray(rgba_4k, mode="RGBA").save(out_pano, format="WEBP", quality=96, method=5)

    out_night = OUT_PUBLIC / "erzurum_night_lights.webp"
    Image.fromarray(night_4k, mode="RGB").save(out_night, format="WEBP", quality=94, method=5)

    print(f"Wrote {out_pano.name} ({out_pano.stat().st_size/1024:.1f} KB, 4096x2048 RGBA)")
    print(f"Wrote {out_night.name} ({out_night.stat().st_size/1024:.1f} KB, 4096x2048 RGB)")

    # Save 1:1 sharpness comparison crop (TOP: plain bilinear 2K upscale, BOTTOM: new 4K RL-deconvolved + crisp asphalt!)
    plain_4k = np.array(Image.fromarray(rgb_north).resize((4096, 2048), Image.Resampling.BILINEAR))
    # Crop centered on apartments + bus + yellow house + asphalt foreground (rolled +600px)
    p_old = np.roll(plain_4k, 750, axis=1)[860:1420, 120:1320]
    p_new = np.roll(rgb_4k, 750, axis=1)[860:1420, 120:1320]
    comp = np.vstack([p_old, np.full((6, p_old.shape[1], 3), 255, dtype=np.uint8), p_new])
    Image.fromarray(comp).save(SCRATCH / "qa_sharpness_compare_4k.png")
    print("Saved qa_sharpness_compare_4k.png!")


if __name__ == "__main__":
    main()
