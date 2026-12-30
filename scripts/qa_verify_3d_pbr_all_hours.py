"""
STEP 6 — Exact 1:1 WebGL Shader + ACESFilmic(0.62) 9-Phase Photometric & 3D Shadow QA Simulator!
Reproduces the EXACT GLSL equations of src/horizonDome.js (including Octahedral 3D Normal decoding,
4-direction 3D Cast Shadows, Beer-Lambert Metric Aerial Perspective, 3D Moonlight, 3D Ray-Traced
Streetlamps, and Dynamic Solar-Hour Window Schedule) across ALL 9 times of day:

  1. Şafak (Dawn, Sun Az 78°, Alt -4°)
  2. Sabah (Sunrise/Morning, Sun Az 94°, Alt +9°)
  3. Kuşluk (Mid-Morning, Sun Az 118°, Alt +26°)
  4. Öğle (High Noon, Sun Az 180°, Alt +54°)
  5. İkindi (Afternoon, Sun Az 246°, Alt +20°)
  6. Gün Batımı (Sunset, Sun Az 278°, Alt +2.5°)
  7. Mavi Saat (Blue Hour, Sun Az 292°, Alt -6°)
  8. Akşam Gece (Evening Night 20:30, Sun Az 315°, Alt -22°, New Moon -> ~72% windows lit!)
  9. Derin Gece + Dolunay (Deep Night 03:00, Sun Az 42°, Alt -24°, Full Moon Az 185° Alt +38° -> ~25% windows + 3D Moonlight!)

Saves:
  - scratch/qa_step6_9phases_360.png     (Full 360° strip across all 9 times of day!)
  - scratch/qa_step6_daylight_detail.png (High-res comparison of Morning vs Midday vs Afternoon vs Sunset on Buildings & Palandoken!)
  - scratch/qa_step6_night_detail.png    (High-res Evening vs Deep Moonlit Night on Bus-Cleared NW, East Road, Palandoken 200°, West Mosque!)
"""

import json
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

REPO = Path(r"c:/Users/hp/OneDrive/Masaüstü/PRJCTV/moon-main/moon-main")
PUB = REPO / "public"
CACHE_DIR = REPO / "scripts" / "cache"
SCRATCH = Path(r"C:/Users/hp/.gemini/antigravity/brain/f24b3871-05ac-4801-8f84-6b3ecada898d/scratch")

# Exact Three.js ACESFilmicToneMapping(exposure = 0.62)
ACES_IN = np.array([
    [0.59719, 0.35458, 0.04823],
    [0.07600, 0.90834, 0.01566],
    [0.02840, 0.13383, 0.83777],
], dtype=np.float32)

ACES_OUT = np.array([
    [ 1.60475, -0.53108, -0.07367],
    [-0.10208,  1.10813, -0.00605],
    [-0.00327, -0.07276,  1.07602],
], dtype=np.float32)


def aces_filmic_062(lin_rgb: np.ndarray) -> np.ndarray:
    c = np.maximum(0.0, lin_rgb) * (0.62 / 0.6)
    v = np.einsum("ij,...j->...i", ACES_IN, c)
    a = v * (v + 0.0245786) - 0.000090537
    b = v * (0.983729 * v + 0.4329510) + 0.238081
    r = np.einsum("ij,...j->...i", ACES_OUT, a / np.maximum(1e-6, b))
    return np.clip(r, 0.0, 1.0)


def srgb_to_lin(u8_or_f: np.ndarray) -> np.ndarray:
    x = np.clip(u8_or_f, 0.0, 1.0)
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def lin_to_srgb(lin: np.ndarray) -> np.ndarray:
    x = np.clip(lin, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def decode_oct_normal(rg: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    ex = rg[:, :, 0] * 2.0 - 1.0
    ez = rg[:, :, 1] * 2.0 - 1.0
    ny = 1.0 - np.abs(ex) - np.abs(ez)
    neg = ny < 0.0
    fx = (1.0 - np.abs(ez)) * np.where(ex >= 0.0, 1.0, -1.0)
    fz = (1.0 - np.abs(ex)) * np.where(ez >= 0.0, 1.0, -1.0)
    nx = np.where(neg, fx, ex)
    nz = np.where(neg, fz, ez)
    inv_l = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    return nx * inv_l, ny * inv_l, nz * inv_l


def sample_sky_lin(dE, dU, dS, sun_dir, sun_alt_deg, moon_dir, moon_illum, moon_above):
    """Exact mirror of SKY_FRAG in src/horizonDome.js."""
    alt_pos = np.maximum(0.0, dU)
    one_m = np.maximum(0.0001, 1.0 - alt_pos)
    horiz_band = np.power(one_m, 6.2)
    low_mist = np.power(one_m, 15.0)

    w_night = 1.0 - smoothstep(-14.0, -5.0, sun_alt_deg)
    w_twi   = smoothstep(-14.0, -5.0, sun_alt_deg) * (1.0 - smoothstep(-1.5, 4.5, sun_alt_deg))
    w_gold  = smoothstep(-1.5, 3.5, sun_alt_deg) * (1.0 - smoothstep(8.0, 18.0, sun_alt_deg))
    w_day   = smoothstep(8.0, 18.0, sun_alt_deg)
    w_sum   = max(0.0001, w_night + w_twi + w_gold + w_day)

    cos_sun = np.maximum(0.0001, dE * sun_dir[0] + dU * sun_dir[1] + dS * sun_dir[2])
    dh_l = np.hypot(dE, dS) + 1e-5
    sh_l = math.hypot(sun_dir[0], sun_dir[2]) + 1e-5
    az_match = np.maximum(0.0001, (dE * sun_dir[0] + dS * sun_dir[2]) / (dh_l * sh_l))
    city_align = np.power(np.maximum(0.0001, (dE * -0.18 + dS * -0.98) / dh_l), 2.0)

    moon_lift = moon_illum * moon_above * (1.0 - w_day) * 0.0068
    n_zen = np.array([0.0032, 0.0054, 0.0115]) + np.array([0.0016, 0.0026, 0.0048]) * moon_illum * moon_above
    n_hor = np.array([0.0145, 0.0215, 0.0385]) + np.array([moon_lift * 1.1, moon_lift * 1.5, moon_lift * 2.2])
    night_col = (
        n_zen * (1.0 - horiz_band[:, :, None]) + n_hor * horiz_band[:, :, None]
        + np.array([0.0046, 0.0074, 0.0132]) * low_mist[:, :, None]
        + np.array([0.014, 0.0092, 0.0050]) * (city_align * low_mist)[:, :, None]
    )

    twi_col = (
        np.array([0.018, 0.044, 0.145]) * (1.0 - horiz_band[:, :, None])
        + np.array([0.088, 0.105, 0.195]) * horiz_band[:, :, None]
        + np.array([0.46, 0.18, 0.065]) * (np.power(az_match, 2.6) * np.power(one_m, 5.2))[:, :, None]
        + np.array([0.76, 0.30, 0.085]) * (np.power(az_match, 6.2) * low_mist)[:, :, None]
    )

    gold_col = (
        np.array([0.085, 0.205, 0.56]) * (1.0 - np.power(one_m, 3.2)[:, :, None])
        + np.array([0.26, 0.36, 0.62]) * np.power(one_m, 3.2)[:, :, None]
        + np.array([0.72, 0.36, 0.14]) * (np.power(az_match, 2.8) * np.power(one_m, 5.2))[:, :, None]
        + np.array([0.85, 0.58, 0.30]) * (np.power(cos_sun, 28.0) * 0.42)[:, :, None]
    )

    t_lm = smoothstep(0.03, 0.32, alt_pos)[:, :, None]
    t_mt = smoothstep(0.28, 0.82, alt_pos)[:, :, None]
    day_g = (np.array([0.34, 0.76, 1.88]) * (1.0 - t_lm) + np.array([0.18, 0.49, 1.68]) * t_lm)
    day_g = day_g * (1.0 - t_mt) + np.array([0.15, 0.32, 0.90]) * t_mt
    day_col = (
        day_g
        + np.array([0.95, 0.90, 0.78]) * (np.power(cos_sun, 36.0) * 0.42)[:, :, None]
        + np.array([0.22, 0.26, 0.32]) * (np.power(cos_sun, 5.0) * 0.12)[:, :, None]
    )

    return (night_col * w_night + twi_col * w_twi + gold_col * w_gold + day_col * w_day) / w_sum


def shade_3d_pbr(pano_rgba, nd_rgba, shA_rgba, shB_rgba, lgt_rgba, str_rgb, dE, dU, dS, sun_az_deg, sun_alt_deg, moon_az_deg, moon_alt_deg, moon_illum):
    """Exact mirror of the new 8-Azimuth 3D PBR QUAD_FRAG shader in src/horizonDome.js!"""
    s_az = math.radians(sun_az_deg); s_alt = math.radians(sun_alt_deg)
    sun_dir = np.array([math.sin(s_az) * math.cos(s_alt), math.sin(s_alt), -math.cos(s_az) * math.cos(s_alt)], dtype=np.float32)

    m_az = math.radians(moon_az_deg); m_alt = math.radians(moon_alt_deg)
    moon_dir = np.array([math.sin(m_az) * math.cos(m_alt), math.sin(m_alt), -math.cos(m_az) * math.cos(m_alt)], dtype=np.float32)
    moon_above = float(smoothstep(-2.5, 5.0, moon_alt_deg))

    sky_lin = sample_sky_lin(dE, dU, dS, sun_dir, sun_alt_deg, moon_dir, moon_illum, moon_above)

    # Decode textures exactly as GPU does
    albedo = srgb_to_lin(pano_rgba[:, :, :3].astype(np.float32) / 255.0)
    alpha = pano_rgba[:, :, 3].astype(np.float32) / 255.0

    nd = nd_rgba.astype(np.float32) / 255.0
    nE, nU, nS = decode_oct_normal(nd[:, :, :2])
    dist_m = 2.0 * np.exp(nd[:, :, 2] * 9.392662)
    ao = np.clip(0.35 + ((nd[:, :, 3] - 140.0 / 255.0) / (115.0 / 255.0)) * 0.65, 0.35, 1.0)

    # 8-Azimuth 3D Directional Cast-Shadow Horizon Lookup ([65°, 95°, 125°, 155°, 185°, 218°, 252°, 288°])
    shA = np.clip((shA_rgba.astype(np.float32) - 32.0) / 223.0, 0.0, 1.0) * 48.0
    shB = np.clip((shB_rgba.astype(np.float32) - 32.0) / 223.0, 0.0, 1.0) * 48.0
    s_az_w = ((sun_az_deg % 360.0) + 360.0) % 360.0
    if s_az_w <= 95.0:
        t = np.clip((s_az_w - 65.0) / 30.0, 0.0, 1.0); h_block = shA[:, :, 0] * (1 - t) + shA[:, :, 1] * t
    elif s_az_w <= 125.0:
        t = (s_az_w - 95.0) / 30.0; h_block = shA[:, :, 1] * (1 - t) + shA[:, :, 2] * t
    elif s_az_w <= 155.0:
        t = (s_az_w - 125.0) / 30.0; h_block = shA[:, :, 2] * (1 - t) + shA[:, :, 3] * t
    elif s_az_w <= 185.0:
        t = (s_az_w - 155.0) / 30.0; h_block = shA[:, :, 3] * (1 - t) + shB[:, :, 0] * t
    elif s_az_w <= 218.0:
        t = (s_az_w - 185.0) / 33.0; h_block = shB[:, :, 0] * (1 - t) + shB[:, :, 1] * t
    elif s_az_w <= 252.0:
        t = (s_az_w - 218.0) / 34.0; h_block = shB[:, :, 1] * (1 - t) + shB[:, :, 2] * t
    else:
        t = np.clip((s_az_w - 252.0) / 36.0, 0.0, 1.0); h_block = shB[:, :, 2] * (1 - t) + shB[:, :, 3] * t
    shadow_vis = smoothstep(h_block - 3.6, h_block + 5.8, sun_alt_deg)

    gold_fac = float(smoothstep(-1.5, 4.0, sun_alt_deg) * (1.0 - smoothstep(10.0, 24.0, sun_alt_deg)))
    day_fac = float(smoothstep(10.0, 26.0, sun_alt_deg))
    twi_fac = float(smoothstep(-13.5, -4.5, sun_alt_deg) * (1.0 - smoothstep(-1.0, 5.0, sun_alt_deg)))
    night_fac = float(1.0 - smoothstep(-13.5, -4.5, sun_alt_deg))

    t_warm = float(smoothstep(0.0, 18.0, sun_alt_deg))
    sun_col = np.array([1.48, 0.72, 0.30]) * (1.0 - t_warm) + np.array([1.06, 1.02, 0.96]) * t_warm
    sun_intensity = (0.54 + 0.72 * float(smoothstep(0.0, 42.0, sun_alt_deg))) * float(smoothstep(-1.2, 4.5, sun_alt_deg))

    ndl = nE * sun_dir[0] + nU * sun_dir[1] + nS * sun_dir[2]
    ndl_soft = np.clip((ndl + 0.14) / 1.14, 0.0, 1.0) * smoothstep(-0.14, 0.06, ndl)
    direct_sun = sun_col * (sun_intensity * (ndl_soft * (0.28 + 0.72 * shadow_vis))[:, :, None])

    sky_up = 0.5 + 0.5 * nU
    day_sky_amb = np.array([0.22, 0.33, 0.54]) * (0.55 + 0.45 * sky_up[:, :, None]) + np.array([0.15, 0.12, 0.09]) * (1.0 - sky_up[:, :, None])
    gold_sky_amb = np.array([0.20, 0.26, 0.44]) * sky_up[:, :, None] + np.array([0.20, 0.13, 0.08]) * (1.0 - sky_up[:, :, None])
    twi_sky_amb = np.array([0.036, 0.060, 0.135]) * (0.55 + 0.45 * sky_up[:, :, None])
    night_sky_amb = np.array([0.0052, 0.0074, 0.0124]) * (0.60 + 0.40 * sky_up[:, :, None])

    amb_day_g = day_sky_amb * day_fac + gold_sky_amb * gold_fac * 1.18
    ambient_lin = (amb_day_g + twi_sky_amb * twi_fac + night_sky_amb * night_fac) * ao[:, :, None]

    moon_ndl = np.maximum(0.0, nE * moon_dir[0] + nU * moon_dir[1] + nS * moon_dir[2])
    moon_strength = moon_illum * moon_above * (1.0 - day_fac * 0.92)
    moon_lin = np.array([0.020, 0.026, 0.040]) * (moon_strength * (0.30 + 0.95 * moon_ndl) * ao)[:, :, None]

    # Subtle scotopic desaturation strictly in deep twilight/night (human rod vision)
    luma = 0.2126 * albedo[:, :, 0] + 0.7152 * albedo[:, :, 1] + 0.0722 * albedo[:, :, 2]
    desat = night_fac * 0.46 + twi_fac * 0.22
    eff_albedo = albedo * (1.0 - desat) + luma[:, :, None] * desat

    lit_lin = eff_albedo * (direct_sun + ambient_lin + moon_lin)

    # Physical Metric-Distance Beer-Lambert Aerial Perspective (2040m crystal-clear Erzurum air!)
    # Near buildings (< 200m): < 0.8% haze (100% razor sharp!). Far Palandoken (3.5-10km): natural 12-26% depth haze!
    beta_km = 0.036 * day_fac + 0.052 * gold_fac + 0.042 * twi_fac + 0.028 * night_fac
    haze_t = (1.0 - np.exp(-beta_km * (dist_m / 1000.0))) * 0.65
    # Inscatter fog color = local horizon sky tint (never bright white fog!)
    fog_col = (
        np.array([0.36, 0.54, 0.88]) * day_fac
        + np.array([0.42, 0.28, 0.22]) * gold_fac
        + np.array([0.055, 0.078, 0.145]) * twi_fac
        + np.array([0.0065, 0.0098, 0.0175]) * night_fac
    )
    lit_lin = lit_lin * (1.0 - haze_t[:, :, None]) + fog_col * haze_t[:, :, None]

    # 3D Ray-Traced Streetlamps + 16K Real Windows with Dynamic Solar-Hour Schedule!
    lights_on = float(smoothstep(1.0, -5.5, sun_alt_deg))
    if lights_on > 0.004:
        # 3D Streetlamp irradiance (HDR sqrt-decoded)
        s_f = str_rgb.astype(np.float32) / 255.0
        irrad = (s_f * s_f) * 2.5
        lit_lin += albedo * irrad * (lights_on * 0.52)

        # 16K Windows + Lamp Heads with Dynamic Solar-Hour Night Rhythm!
        l_rgb = srgb_to_lin(lgt_rgba[:, :, :3].astype(np.float32) / 255.0)
        l_a = lgt_rgba[:, :, 3].astype(np.float32) / 255.0
        pers = np.where(l_a < 0.05, 0.0, np.clip((l_a - 0.30) / 0.70, 0.0, 1.0))
        # Automatic solar clock from sub-horizon Sun X (+X=East pre-dawn -> -X=West evening!)
        late_night = float(smoothstep(-0.72, 0.68, sun_dir[0])) * float(smoothstep(-4.0, -14.0, sun_alt_deg))
        win_thresh = 0.18 + 0.56 * late_night  # Evening: ~80% windows lit -> Pre-dawn 03:30: ~26% + ALL streetlamps/hotels/mosque!
        win_vis = smoothstep(win_thresh - 0.06, win_thresh + 0.06, pers)
        lit_lin += l_rgb * (lights_on * 2.35 * win_vis[:, :, None])

    # Composite over live sky and run exact Three.js ACESFilmic(0.62) -> sRGB!
    comp_lin = lit_lin * alpha[:, :, None] + sky_lin * (1.0 - alpha[:, :, None])
    srgb = lin_to_srgb(aces_filmic_062(comp_lin))
    return np.clip(srgb * 255.0, 0, 255).astype(np.uint8)


def main():
    calib = json.loads((CACHE_DIR / "camera_calibration.json").read_text())
    # Stitch all 4 quadrants cleanly at 4096x1024 for fast full-360° 9-phase QA!
    W_q, H_q = 1024, 1024  # per quadrant -> 4096 x 1024 total
    pano_4 = np.hstack([np.asarray(Image.open(PUB / f"erzurum_16k_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])
    nd_4   = np.hstack([np.asarray(Image.open(PUB / f"erzurum_gbuf_norm_depth_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])
    shA_4  = np.hstack([np.asarray(Image.open(PUB / f"erzurum_gbuf_shadowA_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])
    shB_4  = np.hstack([np.asarray(Image.open(PUB / f"erzurum_gbuf_shadowB_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])
    lgt_4  = np.hstack([np.asarray(Image.open(PUB / f"erzurum_lights_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])
    str_4  = np.hstack([np.asarray(Image.open(PUB / f"erzurum_street_q{q}.webp").resize((W_q, H_q), Image.Resampling.BILINEAR)) for q in range(4)])

    # Crop horizon band rows 0..340 (covers +14° down to -16°)
    H_c = 340
    pano_c, nd_c, shA_c, shB_c, lgt_c, str_c = pano_4[:H_c], nd_4[:H_c], shA_4[:H_c], shB_4[:H_c], lgt_4[:H_c], str_4[:H_c]

    # Exact leveled geographic ray directions for those rows
    from build_3d_gbuffer import build_geo_rays
    dE_full, dU_full, dS_full = build_geo_rays(H_q, W_q * 4, calib)
    dE, dU, dS = dE_full[:H_c], dU_full[:H_c], dS_full[:H_c]

    phases = [
        ("1. SAFAK (Dawn -4°)",           78.0,  -4.0, 220.0, -30.0, 0.0),
        ("2. SABAH (Sunrise +9°)",        94.0,  +9.0, 220.0, -30.0, 0.0),
        ("3. KUSLUK (Morning +26°)",     118.0, +26.0, 220.0, -30.0, 0.0),
        ("4. OGLE (Midday +54°)",        180.0, +54.0, 220.0, -30.0, 0.0),
        ("5. IKINDI (Afternoon +20°)",   246.0, +20.0, 120.0, -30.0, 0.0),
        ("6. GUN BATIMI (Sunset +2.5°)", 278.0,  +2.5, 110.0, -10.0, 0.0),
        ("7. MAVI SAAT (Blue Hr -6°)",   292.0,  -6.0, 140.0, +10.0, 0.3),
        ("8. AKSAM 20:30 (New Moon)",    315.0, -22.0, 200.0, -30.0, 0.0),
        ("9. GECE 03:00 (Full Moon)",     42.0, -24.0, 185.0, +38.0, 1.0),
    ]

    strips = []
    rendered = {}
    for name, s_az, s_alt, m_az, m_alt, m_il in phases:
        img = shade_3d_pbr(pano_c, nd_c, shA_c, shB_c, lgt_c, str_c, dE, dU, dS, s_az, s_alt, m_az, m_alt, m_il)
        rendered[name] = img
        # Resize to 1800x150 with crisp phase label
        im_s = Image.fromarray(img).resize((1800, 150), Image.Resampling.LANCZOS)
        dr = ImageDraw.Draw(im_s)
        dr.rectangle([4, 4, 240, 24], fill=(0, 0, 0))
        dr.text((10, 8), name, fill=(255, 245, 180))
        strips.append(np.asarray(im_s))
        # Print telemetry (sky vs unlit mountain luminance!)
        sky_l = float(img[:25, 1800:2200].mean())
        mtn_l = float(img[130:175, 1800:2200].mean())
        bldg_l = float(img[100:180, 3250:3600].mean())
        print(f"  {name:30s} | sky={sky_l:5.1f} | Palandoken={mtn_l:5.1f} | NW_Apts={bldg_l:5.1f}")

    Image.fromarray(np.vstack(strips)).save(SCRATCH / "qa_step6_9phases_360.png")

    # High-res Daylight Comparison on Palandoken + NW/W Apartments (Morning vs Midday vs Afternoon vs Sunset!)
    day_rows = []
    for key in ["2. SABAH (Sunrise +9°)", "4. OGLE (Midday +54°)", "5. IKINDI (Afternoon +20°)", "6. GUN BATIMI (Sunset +2.5°)"]:
        im = rendered[key]
        # Side-by-side: Palandoken (145°..225°) + NW/W Apts (275°..358°)
        p_pal = im[40:300, int(145 / 360 * 4096):int(225 / 360 * 4096)]
        p_apt = im[40:300, int(275 / 360 * 4096):int(358 / 360 * 4096)]
        row_im = Image.fromarray(np.hstack([p_pal, p_apt]))
        ImageDraw.Draw(row_im).rectangle([4, 4, 240, 24], fill=(0, 0, 0))
        ImageDraw.Draw(row_im).text((10, 8), key, fill=(255, 245, 180))
        day_rows.append(np.asarray(row_im))
    Image.fromarray(np.vstack(day_rows)).save(SCRATCH / "qa_step6_daylight_detail.png")

    # High-res Night Comparison (Evening 20:30 vs Deep Moonlit Night 03:00!)
    ngt_rows = []
    for key in ["8. AKSAM 20:30 (New Moon)", "9. GECE 03:00 (Full Moon)"]:
        im = rendered[key]
        p_pal = im[40:300, int(185 / 360 * 4096):int(275 / 360 * 4096)]
        p_nw  = im[40:300, int(275 / 360 * 4096):int(359 / 360 * 4096)]
        row_im = Image.fromarray(np.hstack([p_pal, p_nw]))
        ImageDraw.Draw(row_im).rectangle([4, 4, 240, 24], fill=(0, 0, 0))
        ImageDraw.Draw(row_im).text((10, 8), key, fill=(255, 245, 180))
        ngt_rows.append(np.asarray(row_im))
    Image.fromarray(np.vstack(ngt_rows)).save(SCRATCH / "qa_step6_night_detail.png")
    print("[QA SAVED] qa_step6_9phases_360.png, qa_step6_daylight_detail.png, qa_step6_night_detail.png")


if __name__ == "__main__":
    main()
