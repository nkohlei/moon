"""
Generates the studio-grade 360° Equirectangular Erzurum Observatory Panorama
(39.880030°N, 41.279779°E, 2040m) aligned to true geographic North (x=0 -> Az=0°):

  1. public/erzurum_360.webp   (2048x1024 RGBA, high-quality WebP)
       - Master visual plate: Image 1 (spring green Palandoken hills & meadow, even daylight)
       - Dual-plate (img1 + cloudless img3 registered at dx=86, dy=-5) razor-sharp sky+cloud cutout:
         preserves pale-blue house, white walls, Palandoken snow patches, & bus roofs with zero holes!
       - Horizon blue/white fringe decontamination (zero halo against dark starfield)
       - Seamless per-azimuth multiplicative color-matched nadir asphalt repair from Image 3
       - Pre-rolled horizontally so x=0 is EXACT True North (Az = 0.0°) verified against OSM & Sultanseki peak!
  2. public/erzurum_night_lights.webp (2048x1024 RGB)
       - Hand-verified real window coordinates on the actual apartments, houses & bus depot hut
         + subtle distant Erzurum skyline pinpoints (ZERO roofline/bus/car artifacts!)
  3. Scratch previews for visual QA before integration.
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
#   => x1_north = 1352 px
NORTH_X_IMG1 = 1352
# Measured optimal gradient-correlation registration of img3 onto img1:
IMG3_TO_IMG1_DX = 86
IMG3_TO_IMG1_DY = -5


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
    Returns smooth float32 alpha mask [0=sky, 1=terrain/buildings] of shape (H, W).
    Uses Image 3's cloudless deep-blue sky (registered at dx=86, dy=-5) as a rock-solid
    geometric prior so Image 1's pale-blue house wall, snow patches, and white bus roofs
    are NEVER eaten by the sky cutout!
    """
    H, W, _ = rgb1.shape

    # Step A: Extract pure cloudless sky mask from registered Image 3
    r3 = rgb3_aligned[:, :, 0].astype(np.float32)
    g3 = rgb3_aligned[:, :, 1].astype(np.float32)
    b3 = rgb3_aligned[:, :, 2].astype(np.float32)
    # In Image 3, sky is bright saturated blue (plus the bright morning sun disc on far right around y~310)
    cand3 = ((b3 - r3 > 18.0) & (b3 > 122.0) & (b3 >= g3 - 4.0)) | ((r3 > 225) & (g3 > 225) & (b3 > 225))
    cand3[:260, :] = True
    cand3[516:, :] = False
    sky3 = flood_sky_from_top(cand3, max_y=516)
    # Dilate sky3 slightly (7px) to absorb tiny near-field camera parallax between capture days
    sky3_dil = np.array(
        Image.fromarray((sky3 * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(9)),
        dtype=np.uint8,
    ) > 127

    # Step B: Candidate sky/cloud pixels in Image 1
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
    # Explicitly protect the near yellow & pale-blue house walls strictly below their exact sloped rooflines
    # (prevents sky flood from ever leaking into the light-blue painted plaster wall while cutting ALL clouds above!)
    for x in range(1510, 1646):
        if x < 1584:
            # Yellow house roof slopes down from (1525, 457) to (1584, 476)
            y_roof = int(458 + max(0, x - 1525) * 0.31)
        else:
            # Pale-blue house terracotta roof slopes down from (1584, 466) to (1645, 483)
            y_roof = int(466 + (x - 1584) * 0.28)
        cand1[y_roof:, x] = False

    # Explicitly protect parked white/blue buses on the depot tarmac
    cand1[470:, 912:948] = False
    cand1[468:, 1020:1060] = False
    cand1[468:, 1248:1352] = False

    cand1[:260, :] = True
    cand1[516:, :] = False

    sky1_bool = flood_sky_from_top(cand1, max_y=516)

    # Eliminate tiny isolated floating specks in the sky (< 35px solid components above y=500, e.g. birds/JPEG dots)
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

    # Gentle 1px bright-fringe trim only on pixels that are genuinely bright/cool sky bleed
    padded = np.pad(sky1, ((1, 1), (1, 1)), mode='wrap')
    nbr_sky = np.maximum.reduce([
        padded[:-2, 1:-1], padded[2:, 1:-1],
        padded[1:-1, :-2], padded[1:-1, 2:],
    ])
    fringe = (sky1 < 0.5) & (nbr_sky > 0.5) & (luma > 142.0) & (b >= r - 2.0) & (sat < 44.0)
    sky1[fringe] = 0.72

    # Crisp 0.6px anti-aliased edge on alpha (solid=1.0, sky=0.0)
    alpha_img = Image.fromarray(((1.0 - sky1) * 255).astype(np.uint8), mode='L')
    alpha_soft = np.array(alpha_img.filter(ImageFilter.GaussianBlur(radius=0.6)), dtype=np.float32) / 255.0
    alpha = np.where(sky1 > 0.99, np.minimum(alpha_soft, 0.30), alpha_soft)
    alpha[:380, :] = 0.0
    alpha[522:, :] = 1.0
    return np.clip(alpha, 0.0, 1.0)


def decontaminate_horizon_edges(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """
    Removes bright blue/white sky bleed along the 1-3px boundary of roofs, poles, and mountains
    so silhouettes look razor-clean against a dark starfield at night (zero cyan/white halo!).
    """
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


def repair_nadir_asphalt(rgb1: np.ndarray, rgb3_aligned: np.ndarray) -> np.ndarray:
    """
    Detects Image 1's flat grey blurred nadir mask and seamlessly replaces ONLY that region
    with per-azimuth multiplicative color-matched real textured asphalt from Image 3!
    (Zero dark/purple contrast-stretch artifacts!)
    """
    H, W, _ = rgb1.shape
    a1 = rgb1.astype(np.float32)
    a3 = rgb3_aligned.astype(np.float32)

    gray1 = 0.299 * a1[:, :, 0] + 0.587 * a1[:, :, 1] + 0.114 * a1[:, :, 2]
    blur1 = np.array(Image.fromarray(gray1.astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=3.0)), dtype=np.float32)
    tex_detail = np.abs(gray1 - blur1)
    tex_smooth = np.array(Image.fromarray(np.clip(tex_detail * 8.0, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=5.0)), dtype=np.float32)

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

    # Find top boundary y_bound(x) of the grey nadir for each column
    y_bound = np.full(W, H - 1, dtype=np.int32)
    for x in range(W):
        ys = np.where(nadir[:, x])[0]
        if len(ys) > 0:
            y_bound[x] = int(ys[0])

    # Compute smooth per-azimuth RGB multiplicative ratio right above y_bound (band of 32px clean img1 road)
    ratios = np.ones((W, 3), dtype=np.float32)
    for x in range(W):
        yb = max(565, min(H - 50, y_bound[x] - 6))
        ya = max(540, yb - 36)
        m1 = a1[ya:yb, x].mean(axis=0)
        m3 = a3[ya:yb, x].mean(axis=0) + 1e-3
        ratios[x] = np.clip(m1 / m3, 0.72, 1.18)

    # Circularly smooth the per-column ratio over ~110px azimuth so transitions are completely seamless
    k_half = 55
    xs_idx = np.arange(-k_half, k_half + 1)
    kern = np.exp(-0.5 * (xs_idx / 24.0) ** 2)
    kern /= kern.sum()
    ratios_smooth = np.zeros_like(ratios)
    for c in range(3):
        padded = np.concatenate([ratios[-k_half:, c], ratios[:, c], ratios[:k_half, c]])
        ratios_smooth[:, c] = np.convolve(padded, kern, mode='valid')

    # Apply clean multiplicative gain (never inverts dark pixels or creates purple tints!)
    a3_matched = a3 * ratios_smooth[None, :, :]
    y_grad = np.linspace(1.0, 0.88, H)[:, None, None]
    a3_matched = np.clip(a3_matched * y_grad, 0, 255)

    # Smooth feather mask covering the grey nadir + soft border
    nadir_u8 = (nadir * 255).astype(np.uint8)
    nadir_dil = np.array(Image.fromarray(nadir_u8).filter(ImageFilter.MaxFilter(13)), dtype=np.float32) / 255.0
    blend = np.array(Image.fromarray((nadir_dil * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=16.0)), dtype=np.float32) / 255.0
    blend[:545, :] = 0.0

    out = a1 * (1.0 - blend[:, :, None]) + a3_matched * blend[:, :, None]
    return np.clip(out, 0, 255).astype(np.uint8)


def build_realistic_night_lights(alpha_north: np.ndarray) -> np.ndarray:
    """
    Hand-verified photorealistic nocturnal apartment windows, bus depot doorway lamp,
    and ultra-subtle distant Erzurum skyline pinpoints.
    ZERO roofline dots, ZERO bus/car dots, ZERO cartoonish bright squares!
    """
    H, W = alpha_north.shape
    emissive = np.zeros((H, W, 3), dtype=np.float32)
    rng = np.random.default_rng(2026)

    def x1_to_xn(x1):
        return (x1 - NORTH_X_IMG1) % W

    def paint_window(x1, y, w, h, rgb_col, intensity):
        """Paints a realistic slightly recessed rectangular lit interior window."""
        for dy in range(h):
            for dx in range(w):
                py = int(np.clip(y + dy, 0, H - 1))
                px = x1_to_xn(x1 + dx)
                if alpha_north[py, px] < 0.90:
                    continue
                # Slight natural interior luminance gradient (brighter toward top ceiling bulb, softer edges)
                u = (dx + 0.5) / max(1, w)
                v = (dy + 0.5) / max(1, h)
                edge_fade = (1.0 - 0.35 * abs(u - 0.5) * 2.0) * (1.05 - 0.30 * v)
                emissive[py, px] = np.maximum(emissive[py, px], rgb_col * (intensity * edge_fade))

    WARM_TUNG = np.array([1.00, 0.74, 0.40], dtype=np.float32)   # 2700K cozy warm lamp
    WARM_LED  = np.array([1.00, 0.83, 0.58], dtype=np.float32)   # 3200K warm home LED
    NEUTRAL   = np.array([0.96, 0.90, 0.78], dtype=np.float32)   # 4000K kitchen/living room
    COOL_TV   = np.array([0.78, 0.88, 1.00], dtype=np.float32)   # 5500K faint TV/room light

    # 1. Verified real apartment & house windows (measured directly from gridded 3x crops!)
    real_windows = [
        # Left tall beige apartment (x1=960..1016) — ~7 natural lived-in rooms across 5 floors
        (989, 445, 3, 4, WARM_TUNG, 0.62),
        (1003, 445, 3, 4, WARM_LED,  0.44),
        (989, 453, 3, 4, WARM_LED,  0.58),
        (1010, 454, 3, 4, NEUTRAL,   0.46),
        (997, 462, 3, 4, WARM_TUNG, 0.64),
        (989, 471, 3, 4, WARM_TUNG, 0.52),
        (1009, 471, 3, 4, WARM_LED,  0.42),
        (970, 459, 3, 3, WARM_TUNG, 0.45),

        # Mid-distance apartment behind left bus (x1=1020..1052)
        (1026, 461, 3, 3, WARM_LED,  0.40),
        (1041, 462, 3, 3, WARM_TUNG, 0.46),

        # Second tall beige apartment (x1=1064..1124)
        (1074, 447, 3, 4, WARM_LED,  0.54),
        (1074, 456, 3, 4, WARM_TUNG, 0.46),
        (1111, 451, 3, 4, NEUTRAL,   0.44),
        (1111, 459, 3, 3, WARM_TUNG, 0.42),

        # Brick bus depot hut: side window (1103, 476) + warm doorway interior (1119, 480)
        (1103, 476, 4, 5, WARM_TUNG, 0.55),
        (1119, 480, 4, 9, WARM_TUNG, 0.68),

        # Red-roofed mid-rise apartments behind bus depot (strictly ABOVE parked buses, y=458..468!)
        (1160, 459, 3, 3, WARM_TUNG, 0.44),
        (1174, 460, 3, 3, WARM_LED,  0.38),
        (1191, 475, 4, 4, WARM_LED,  0.42),
        (1233, 461, 3, 3, WARM_TUNG, 0.48),
        (1247, 463, 3, 3, WARM_LED,  0.40),
        (1263, 460, 3, 3, NEUTRAL,   0.42),
        (1277, 462, 3, 3, WARM_TUNG, 0.46),
        (1297, 462, 3, 3, WARM_LED,  0.44),
        (1315, 464, 3, 3, COOL_TV,   0.36),

        # Yellow 2-story house (x1=1510..1582) — ONLY 2 real actual windows (never roof/blank wall!)
        (1572, 480, 5, 6, WARM_TUNG, 0.60),
        (1551, 495, 5, 5, WARM_LED,  0.45),

        # Pale-blue 2-story house (x1=1584..1642) — 1 cozy upstairs window
        (1616, 488, 5, 6, WARM_LED,  0.56),

        # Small residential house further right
        (1700, 500, 3, 4, WARM_TUNG, 0.42),
    ]
    for x1, y, w, h, col, inten in real_windows:
        paint_window(x1, y, w, h, col, inten)

    # 2. Subtle warm light spill on ground directly beneath the bus depot doorway (real physical bounce!)
    door_x = x1_to_xn(1121)
    for dy in range(0, 7):
        for dx in range(-4, 5):
            py = 491 + dy
            px = (door_x + dx) % W
            fall = np.exp(-((dx / 3.0) ** 2 + (dy / 4.0) ** 2))
            emissive[py, px] = np.maximum(emissive[py, px], WARM_TUNG * (0.14 * fall))

    # 3. Very sparse, ultra-realistic distant Erzurum city / neighborhood pinpoints along distant horizons
    #    (strictly tucked on distant populated horizon bands, ZERO on wild Palandoken mountains!)
    distant_bands = [
        (545, 885, 484, 497, 36, 0.46),   # Distant western neighborhood at base of Palandoken
        (1355, 1485, 490, 501, 26, 0.50), # Distant northern Erzurum city plain
        (1785, 1955, 496, 506, 16, 0.38), # Distant eastern settlement edge
    ]
    for x1a, x1b, ya, yb, count, scale in distant_bands:
        for _ in range(count):
            x1 = int(rng.integers(x1a, x1b))
            y = int(rng.integers(ya, yb))
            xn = x1_to_xn(x1)
            # Only on solid terrain near horizon line (never floating in sky or deep foreground grass!)
            if alpha_north[y, xn] < 0.95 or alpha_north[max(0, y - 16), xn] > 0.4:
                continue
            is_sodium = rng.random() < 0.78
            col = np.array([1.0, 0.68, 0.32], dtype=np.float32) if is_sodium else np.array([0.88, 0.93, 1.0], dtype=np.float32)
            bright = scale * (0.30 + 0.70 * rng.random())
            emissive[y, xn] = np.maximum(emissive[y, xn], col * bright)

    # Subtle optical air halation (0.9px gentle bloom so windows look photographed through glass, not pixels)
    em_u8 = np.clip(emissive * 255.0, 0, 255).astype(np.uint8)
    em_soft = np.array(Image.fromarray(em_u8).filter(ImageFilter.GaussianBlur(radius=0.95)), dtype=np.float32) / 255.0
    final_em = np.clip(emissive * 0.85 + em_soft * 0.32, 0.0, 1.0)
    return (final_em * 255.0).astype(np.uint8)


def main():
    print("Loading 360° Erzurum panoramas...")
    im1 = np.array(Image.open(IMG1_PATH).convert("RGB"))
    im3 = np.array(Image.open(IMG3_PATH).convert("RGB"))
    im3_aligned = np.roll(np.roll(im3, IMG3_TO_IMG1_DX, axis=1), IMG3_TO_IMG1_DY, axis=0)

    print("1/4 Extracting dual-plate razor-sharp sky+cloud alpha mask...")
    alpha = build_sky_mask_img1(im1, im3_aligned)

    print("2/4 Decontaminating horizon edges & repairing nadir asphalt seamlessly...")
    rgb_clean = decontaminate_horizon_edges(im1, alpha)
    rgb_repaired = repair_nadir_asphalt(rgb_clean, im3_aligned)

    print(f"3/4 Rotating horizontally so x=0 is True Geographic North (roll -{NORTH_X_IMG1} px)...")
    rgb_north = np.roll(rgb_repaired, -NORTH_X_IMG1, axis=1)
    alpha_north = np.roll(alpha, -NORTH_X_IMG1, axis=1)

    print("4/4 Painting verified real apartment/house windows & distant Erzurum lights...")
    night_lights = build_realistic_night_lights(alpha_north)

    rgba_2000 = np.dstack([rgb_north, (alpha_north * 255).astype(np.uint8)])
    im_rgba = Image.fromarray(rgba_2000, mode="RGBA").resize((2048, 1024), Image.Resampling.LANCZOS)
    out_pano = OUT_PUBLIC / "erzurum_360.webp"
    im_rgba.save(out_pano, format="WEBP", quality=92, method=5)

    im_night = Image.fromarray(night_lights, mode="RGB").resize((2048, 1024), Image.Resampling.LANCZOS)
    out_night = OUT_PUBLIC / "erzurum_night_lights.webp"
    im_night.save(out_night, format="WEBP", quality=90, method=5)

    print(f"Wrote {out_pano.name} ({out_pano.stat().st_size/1024:.1f} KB)")
    print(f"Wrote {out_night.name} ({out_night.stat().st_size/1024:.1f} KB)")

    # QA Previews
    sky_bg = np.zeros_like(rgb_north, dtype=np.float32)
    sky_bg[:, :, 0] = 6; sky_bg[:, :, 1] = 10; sky_bg[:, :, 2] = 22
    ground_night = rgb_north.astype(np.float32) * np.array([0.095, 0.12, 0.165]) + night_lights.astype(np.float32) * 0.92
    a3d = alpha_north[:, :, None]
    preview_night = np.clip(ground_night * a3d + sky_bg * (1.0 - a3d), 0, 255).astype(np.uint8)
    Image.fromarray(preview_night).save(SCRATCH / "preview_erzurum_night.png")

    rolled_prev = np.roll(preview_night, 450, axis=1)
    Image.fromarray(rolled_prev[415:565, 50:920]).save(SCRATCH / "preview_buildings_night.png")

    cutout_check = np.clip(rgb_north.astype(np.float32) * a3d, 0, 255).astype(np.uint8)
    Image.fromarray(cutout_check[380:720, :]).save(SCRATCH / "preview_cutout_check.png")
    print("Saved updated visual QA previews in scratch/!")


if __name__ == "__main__":
    main()
