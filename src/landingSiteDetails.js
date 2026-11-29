import * as THREE from 'three';

/**
 * Progressive Zoom-In High-Resolution LROC-NAC Landing Site Patch System.
 * As the camera approaches any lunar landing site, generates and smoothly fades in
 * a curvature-conforming 1024x1024 high-resolution terrain + normal map patch
 * showing micro-craters, engine blast halos, and unmistakable rover/astronaut tracks!
 */

// Deterministic PRNG seeded by site id so every site has repeatable craters & terrain
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Draw a curved dashed/continuous twin track with subtle rut darkening + raised rim relief
function drawRoverTrack(albedoCtx, heightCtx, points, trackWidth, wheelWidth, darkness, rutDepth, dash = false) {
  const drawSingleWheel = (ctx, offset, strokeStyle, lineW) => {
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (dash) ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const tx = next[0] - prev[0];
      const ty = next[1] - prev[1];
      const len = Math.hypot(tx, ty) || 1;
      const nx = -ty / len;
      const ny = tx / len;
      const px = p[0] + nx * offset;
      const py = p[1] + ny * offset;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  };

  const half = trackWidth * 0.5;
  // Soft disturbed dust apron around the twin tracks
  drawSingleWheel(albedoCtx, 0, `rgba(22, 21, 20, ${darkness * 0.25})`, trackWidth + wheelWidth * 2.5);
  // Crisp individual darkened regolith wheel ruts (disturbed lunar soil is darker in LROC NAC!)
  drawSingleWheel(albedoCtx, -half, `rgba(18, 17, 16, ${darkness})`, wheelWidth);
  drawSingleWheel(albedoCtx, half, `rgba(18, 17, 16, ${darkness})`, wheelWidth);

  // Heightmap: slightly raised displaced regolith shoulders + sunken tire trenches
  drawSingleWheel(heightCtx, -half, `rgba(210, 210, 210, ${rutDepth * 0.45})`, wheelWidth * 2.2);
  drawSingleWheel(heightCtx, half, `rgba(210, 210, 210, ${rutDepth * 0.45})`, wheelWidth * 2.2);
  drawSingleWheel(heightCtx, -half, `rgba(30, 30, 30, ${rutDepth})`, wheelWidth * 0.95);
  drawSingleWheel(heightCtx, half, `rgba(30, 30, 30, ${rutDepth})`, wheelWidth * 0.95);
}

// Draw astronaut bootprint footpaths (slightly irregular dark trails)
function drawFootpath(albedoCtx, heightCtx, points, width = 5.5, darkness = 0.72) {
  albedoCtx.save();
  albedoCtx.strokeStyle = `rgba(16, 15, 14, ${darkness * 0.45})`;
  albedoCtx.lineWidth = width * 1.9;
  albedoCtx.lineCap = 'round';
  albedoCtx.lineJoin = 'round';
  albedoCtx.beginPath();
  points.forEach(([x, y], idx) => (idx === 0 ? albedoCtx.moveTo(x, y) : albedoCtx.lineTo(x, y)));
  albedoCtx.stroke();

  albedoCtx.strokeStyle = `rgba(14, 13, 12, ${darkness})`;
  albedoCtx.lineWidth = width;
  albedoCtx.setLineDash([3, 3.5]);
  albedoCtx.beginPath();
  points.forEach(([x, y], idx) => (idx === 0 ? albedoCtx.moveTo(x, y) : albedoCtx.lineTo(x, y)));
  albedoCtx.stroke();
  albedoCtx.restore();

  heightCtx.save();
  heightCtx.strokeStyle = 'rgba(40, 40, 40, 0.75)';
  heightCtx.lineWidth = width;
  heightCtx.setLineDash([3, 3.5]);
  heightCtx.beginPath();
  points.forEach(([x, y], idx) => (idx === 0 ? heightCtx.moveTo(x, y) : heightCtx.lineTo(x, y)));
  heightCtx.stroke();
  heightCtx.restore();
}

// Convert a greyscale height canvas to a tangent-space normal map texture
function heightCanvasToNormalTexture(heightCanvas) {
  const size = heightCanvas.width;
  const hCtx = heightCanvas.getContext('2d');
  const hData = hCtx.getImageData(0, 0, size, size).data;

  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d');
  const nImg = nCtx.createImageData(size, size);
  const nData = nImg.data;

  const strength = 3.6;
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);

      const hl = hData[(y * size + xm) * 4] / 255;
      const hr = hData[(y * size + xp) * 4] / 255;
      const ht = hData[(ym * size + x) * 4] / 255;
      const hb = hData[(yp * size + x) * 4] / 255;

      const dx = (hr - hl) * strength;
      const dy = (hb - ht) * strength;
      let nx = -dx;
      let ny = dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      nData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nData[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const tex = new THREE.CanvasTexture(normCanvas);
  tex.anisotropy = 8;
  return tex;
}

// Generate 1024x1024 high-resolution LROC-NAC surface + tracks textures for a specific mission
function generateSiteTextures(site) {
  const SIZE = 1024;
  const MID = SIZE / 2;
  const rng = mulberry32(hashStr(site.id));

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = SIZE;
  albedoCanvas.height = SIZE;
  const ctx = albedoCanvas.getContext('2d');

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = SIZE;
  heightCanvas.height = SIZE;
  const hCtx = heightCanvas.getContext('2d');

  // Base regolith tone matched to Mare (darker basalt) vs Highlands (brighter anorthosite)
  const isHighland =
    site.id === 'apollo-16' ||
    site.id === 'chandrayaan-3' ||
    site.id === 'odysseus' ||
    site.id === 'change-4';

  const baseLum = isHighland ? 136 : 96;
  ctx.fillStyle = `rgb(${baseLum + 4}, ${baseLum + 2}, ${baseLum - 2})`;
  ctx.fillRect(0, 0, SIZE, SIZE);

  hCtx.fillStyle = 'rgb(128, 128, 128)';
  hCtx.fillRect(0, 0, SIZE, SIZE);

  // 1. Multi-scale lunar regolith mottling & micro-grain
  for (let i = 0; i < 1600; i++) {
    const x = rng() * SIZE;
    const y = rng() * SIZE;
    const r = 4 + rng() * 28;
    const delta = Math.floor((rng() - 0.5) * 34);
    const l = Math.max(35, Math.min(210, baseLum + delta));
    ctx.fillStyle = `rgba(${l + 2}, ${l}, ${l - 2}, 0.16)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    const hl = Math.max(90, Math.min(165, 128 + delta));
    hCtx.fillStyle = `rgba(${hl}, ${hl}, ${hl}, 0.18)`;
    hCtx.beginPath();
    hCtx.arc(x, y, r * 0.85, 0, Math.PI * 2);
    hCtx.fill();
  }

  // Fine granular soil speckle
  for (let i = 0; i < 6500; i++) {
    const x = rng() * SIZE;
    const y = rng() * SIZE;
    const s = 1 + rng() * 2.2;
    const bright = rng() > 0.5;
    ctx.fillStyle = bright ? 'rgba(225,220,210,0.16)' : 'rgba(20,20,22,0.18)';
    ctx.fillRect(x, y, s, s);
  }

  // 2. High-Resolution Micro-Craters (authentic bowl depressions + raised ejecta rims)
  const craterCount = 72;
  for (let i = 0; i < craterCount; i++) {
    const x = 60 + rng() * (SIZE - 120);
    const y = 60 + rng() * (SIZE - 120);
    // Keep immediate center touchdown pad clear of huge craters (except Luna 2 impactor!)
    const distFromCenter = Math.hypot(x - MID, y - MID);
    if (distFromCenter < 68 && site.trackType !== 'impact-scar') continue;

    const r = 5 + Math.pow(rng(), 2.6) * 58;

    // Subtle bright ejecta halo
    const ejecta = ctx.createRadialGradient(x, y, r * 0.7, x, y, r * 1.9);
    ejecta.addColorStop(0, `rgba(${Math.min(235, baseLum + 38)}, ${Math.min(232, baseLum + 35)}, ${Math.min(228, baseLum + 30)}, 0.35)`);
    ejecta.addColorStop(0.55, `rgba(${Math.min(220, baseLum + 18)}, ${Math.min(220, baseLum + 16)}, ${Math.min(215, baseLum + 12)}, 0.14)`);
    ejecta.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = ejecta;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
    ctx.fill();

    // Dark crater bowl shadow interior
    const bowl = ctx.createRadialGradient(x - r * 0.22, y - r * 0.18, r * 0.08, x, y, r);
    bowl.addColorStop(0, `rgba(${Math.max(20, baseLum - 42)}, ${Math.max(20, baseLum - 42)}, ${Math.max(22, baseLum - 40)}, 0.65)`);
    bowl.addColorStop(0.75, `rgba(${Math.max(28, baseLum - 26)}, ${Math.max(28, baseLum - 26)}, ${Math.max(30, baseLum - 25)}, 0.45)`);
    bowl.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bowl;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    // Matching heightmap bowl + raised rim
    const hRim = hCtx.createRadialGradient(x, y, r * 0.4, x, y, r * 1.45);
    hRim.addColorStop(0, 'rgba(35,35,35,0.85)');
    hRim.addColorStop(0.68, 'rgba(225,225,225,0.85)');
    hRim.addColorStop(1, 'rgba(128,128,128,0)');
    hCtx.fillStyle = hRim;
    hCtx.beginPath();
    hCtx.arc(x, y, r * 1.45, 0, Math.PI * 2);
    hCtx.fill();
  }

  // 3. Engine Exhaust Blast Zone Halo (authentic LROC reflectance brightening around touchdown)
  if (site.trackType !== 'impact-scar') {
    const blast = ctx.createRadialGradient(MID, MID, 10, MID, MID, 118);
    blast.addColorStop(0.0, 'rgba(235, 232, 224, 0.56)');
    blast.addColorStop(0.32, 'rgba(205, 200, 192, 0.34)');
    blast.addColorStop(0.62, 'rgba(42, 40, 38, 0.26)');
    blast.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = blast;
    ctx.beginPath();
    ctx.arc(MID, MID, 118, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Mission-Specific Authentic Lunar Tracks & Surface Scars!
  switch (site.trackType) {
    case 'eva-footprints': {
      // Apollo 11: Little West Crater to the East + ALSEP South + Flag/TV NW
      const lwX = MID + 215, lwY = MID + 12;
      // Draw Little West Crater
      const lw = ctx.createRadialGradient(lwX, lwY, 8, lwX, lwY, 52);
      lw.addColorStop(0, 'rgba(35,34,32,0.8)');
      lw.addColorStop(0.7, 'rgba(72,70,66,0.5)');
      lw.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = lw;
      ctx.beginPath();
      ctx.arc(lwX, lwY, 52, 0, Math.PI * 2);
      ctx.fill();

      // Footpaths radiating out from Eagle
      drawFootpath(ctx, hCtx, [[MID, MID], [MID + 55, MID - 8], [MID + 120, MID + 14], [MID + 172, MID + 10], [lwX - 42, lwY - 4]], 6.5, 0.85);
      drawFootpath(ctx, hCtx, [[MID, MID], [MID - 24, MID + 62], [MID - 12, MID + 135], [MID + 18, MID + 178]], 6.0, 0.82);
      drawFootpath(ctx, hCtx, [[MID, MID], [MID - 75, MID - 48], [MID - 128, MID - 88]], 5.5, 0.78);
      drawFootpath(ctx, hCtx, [[MID - 18, MID + 10], [MID + 42, MID - 52], [MID + 88, MID - 95]], 5.0, 0.72);
      break;
    }

    case 'eva-surveyor-loop': {
      // Apollo 12: Dramatic EVA footpath loop around Head Crater & into Surveyor Crater!
      const sX = MID + 175, sY = MID + 125;
      const survCrater = ctx.createRadialGradient(sX, sY, 15, sX, sY, 95);
      survCrater.addColorStop(0, 'rgba(30,30,28,0.72)');
      survCrater.addColorStop(0.78, 'rgba(65,64,60,0.38)');
      survCrater.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = survCrater;
      ctx.beginPath();
      ctx.arc(sX, sY, 95, 0, Math.PI * 2);
      ctx.fill();

      // ALSEP path NW
      drawFootpath(ctx, hCtx, [[MID, MID], [MID - 65, MID - 40], [MID - 150, MID - 72], [MID - 220, MID - 95]], 6.2, 0.85);
      // Famous loop south around Head & Bench Craters to Surveyor 3
      drawFootpath(ctx, hCtx, [
        [MID, MID], [MID - 40, MID + 80], [MID - 78, MID + 165],
        [MID - 10, MID + 245], [MID + 92, MID + 235], [MID + 165, MID + 175],
        [sX - 18, sY - 10], [MID + 105, MID + 55], [MID, MID],
      ], 6.5, 0.88);
      break;
    }

    case 'met-cart-tracks': {
      // Apollo 14: Unmistakable twin MET rickshaw tracks heading NE toward Cone Crater
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID + 60, MID - 38], [MID + 135, MID - 85],
        [MID + 215, MID - 142], [MID + 288, MID - 208], [MID + 345, MID - 260],
      ], 10, 3.6, 0.86, 0.82, false);
      // Return track slightly offset
      drawRoverTrack(ctx, hCtx, [
        [MID + 345, MID - 260], [MID + 265, MID - 218], [MID + 175, MID - 155],
        [MID + 95, MID - 98], [MID + 18, MID - 18], [MID, MID],
      ], 10, 3.2, 0.76, 0.74, false);
      // ALSEP footpath west
      drawFootpath(ctx, hCtx, [[MID, MID], [MID - 95, MID + 14], [MID - 195, MID + 28]], 6.0, 0.82);
      break;
    }

    case 'lrv-rover-tracks': {
      // Apollo 15, 16, 17: Crisp sweeping twin LRV rover tracks radiating across multiple EVA loops!
      // Primary long northern/eastern traverse loop
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID + 58, MID + 38], [MID + 142, MID + 58],
        [MID + 235, MID + 18], [MID + 305, MID - 65], [MID + 340, MID - 172],
        [MID + 295, MID - 268], [MID + 205, MID - 315],
      ], 16, 4.4, 0.90, 0.90, false);

      // Secondary western/southern traverse loop (Hadley Rille / Descartes / Taurus-Littrow)
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID - 55, MID + 62], [MID - 140, MID + 128],
        [MID - 242, MID + 165], [MID - 315, MID + 95], [MID - 295, MID - 18],
        [MID - 205, MID - 95], [MID - 108, MID - 68], [MID, MID],
      ], 16, 4.2, 0.88, 0.86, false);

      // Final LRV parking spur
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID + 45, MID + 24], [MID + 95, MID + 56],
      ], 16, 4.6, 0.92, 0.92, false);

      // Footpaths to ALSEP
      drawFootpath(ctx, hCtx, [[MID, MID], [MID + 42, MID - 54], [MID + 88, MID - 112]], 5.5, 0.78);
      break;
    }

    case 'impact-scar': {
      // Luna 2: Dramatic hypervelocity impact crater with bright & dark ejecta rays
      for (let i = 0; i < 24; i++) {
        const ang = (i / 24) * Math.PI * 2 + (rng() - 0.5) * 0.2;
        const len = 140 + rng() * 240;
        const rayGrad = ctx.createLinearGradient(MID, MID, MID + Math.cos(ang) * len, MID + Math.sin(ang) * len);
        const isDark = i % 3 === 0;
        rayGrad.addColorStop(0, isDark ? 'rgba(20,20,22,0.75)' : 'rgba(225,222,216,0.62)');
        rayGrad.addColorStop(0.5, isDark ? 'rgba(30,30,32,0.32)' : 'rgba(210,208,202,0.24)');
        rayGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.strokeStyle = rayGrad;
        ctx.lineWidth = 6 + rng() * 14;
        ctx.beginPath();
        ctx.moveTo(MID, MID);
        ctx.lineTo(MID + Math.cos(ang) * len, MID + Math.sin(ang) * len);
        ctx.stroke();
      }
      const ic = ctx.createRadialGradient(MID, MID, 12, MID, MID, 78);
      ic.addColorStop(0, 'rgba(12,12,14,0.92)');
      ic.addColorStop(0.58, 'rgba(42,40,38,0.72)');
      ic.addColorStop(0.85, 'rgba(220,218,212,0.52)');
      ic.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = ic;
      ctx.beginPath();
      ctx.arc(MID, MID, 78, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'bounce-halo': {
      // Luna 9: Airbag touchdown bounce trail leading to resting petal capsule
      const bounces = [[MID - 170, MID - 85], [MID - 105, MID - 52], [MID - 48, MID - 22], [MID, MID]];
      drawFootpath(ctx, hCtx, bounces, 9.0, 0.72);
      bounces.forEach(([bx, by], idx) => {
        const r = 14 + idx * 5;
        ctx.fillStyle = 'rgba(24,23,22,0.55)';
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
      });
      break;
    }

    case 'lunokhod-tracks': {
      // Luna 17 / Lunokhod 1: Wide, bold, iconic 8-wheel sinusoidal rover tracks!
      drawRoverTrack(ctx, hCtx, [
        [MID - 40, MID], [MID + 20, MID + 10], [MID + 115, MID + 45],
        [MID + 215, MID + 110], [MID + 295, MID + 65], [MID + 340, MID - 35],
        [MID + 275, MID - 145], [MID + 165, MID - 210], [MID + 35, MID - 255],
        [MID - 125, MID - 225], [MID - 245, MID - 155], [MID - 310, MID - 35],
      ], 22, 6.2, 0.92, 0.95, false);
      break;
    }

    case 'yutu-tracks': {
      // Chang'e 4 / Yutu-2: Twin 6-wheel tracks rolling off lander & curving northwest
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID + 62, MID - 25], [MID + 125, MID - 75],
        [MID + 165, MID - 155], [MID + 112, MID - 235], [MID + 12, MID - 280],
        [MID - 115, MID - 292], [MID - 235, MID - 248], [MID - 315, MID - 175],
      ], 14, 4.2, 0.88, 0.88, false);
      break;
    }

    case 'pragyan-tracks': {
      // Chandrayaan-3 / Pragyan: Clear ramp exit + crater avoidance zig-zag + hop-test scour
      drawRoverTrack(ctx, hCtx, [
        [MID, MID], [MID + 75, MID + 12], [MID + 148, MID + 52],
        [MID + 195, MID + 128], [MID + 152, MID + 195], [MID + 68, MID + 228],
        [MID - 38, MID + 215], [MID - 132, MID + 168], [MID - 215, MID + 95],
      ], 12, 3.8, 0.90, 0.88, false);

      // Secondary Vikram hop-test exhaust halo nearby
      const hopX = MID - 62, hopY = MID - 48;
      const hopGrad = ctx.createRadialGradient(hopX, hopY, 4, hopX, hopY, 55);
      hopGrad.addColorStop(0, 'rgba(235,232,225,0.52)');
      hopGrad.addColorStop(0.6, 'rgba(180,178,172,0.22)');
      hopGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = hopGrad;
      ctx.beginPath();
      ctx.arc(hopX, hopY, 55, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'slim-scour': {
      // SLIM: Pinpoint directional engine scour + twin LEV-1/LEV-2 mini-rover tracks
      drawFootpath(ctx, hCtx, [[MID, MID], [MID + 58, MID + 24], [MID + 118, MID + 62]], 4.5, 0.78);
      drawFootpath(ctx, hCtx, [[MID, MID], [MID - 42, MID + 65], [MID - 95, MID + 132]], 4.2, 0.74);
      break;
    }

    case 'skid-trail': {
      // Odysseus IM-1: Distinct lateral touchdown drag/skid marks leading into lander
      drawRoverTrack(ctx, hCtx, [
        [MID - 245, MID - 110], [MID - 165, MID - 74], [MID - 82, MID - 36], [MID, MID],
      ], 18, 6.5, 0.88, 0.92, false);
      break;
    }
  }

  // 5. Smooth radial alpha feather mask so the 1024x1024 patch blends seamlessly into the Moon!
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  const maskGrad = ctx.createRadialGradient(MID, MID, SIZE * 0.28, MID, MID, SIZE * 0.495);
  maskGrad.addColorStop(0.0, 'rgba(255,255,255,1)');
  maskGrad.addColorStop(0.68, 'rgba(255,255,255,0.96)');
  maskGrad.addColorStop(0.88, 'rgba(255,255,255,0.45)');
  maskGrad.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = maskGrad;
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.restore();

  const albedoTex = new THREE.CanvasTexture(albedoCanvas);
  albedoTex.colorSpace = THREE.SRGBColorSpace;
  albedoTex.anisotropy = 8;

  const normalTex = heightCanvasToNormalTexture(heightCanvas);

  return { albedoTex, normalTex };
}

// Create a small curvature-matched spherical cap geometry tangent at local +Y (0, 0, 0)
function createCurvedSurfacePatchGeometry(patchWidth, moonRadius, segments = 24) {
  const geo = new THREE.PlaneGeometry(patchWidth, patchWidth, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r2 = x * x + z * z;
    // Curve downward along the Moon's sphere so edges hug the globe seamlessly
    const yDrop = Math.sqrt(Math.max(0.001, moonRadius * moonRadius - r2)) - moonRadius;
    pos.setY(i, yDrop + 0.0028);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createLandingSiteDetailSystem(moonRadius = 5) {
  const patches = new Map(); // siteId -> { mesh, site, worldPos, loaded, shadedMat, atlasMat }
  const patchGeo = createCurvedSurfacePatchGeometry(0.36, moonRadius, 24);
  let isAtlasMode = false;

  function registerSitePatch(site, siteGroup, worldPos) {
    const shadedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const atlasMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const mesh = new THREE.Mesh(patchGeo, isAtlasMode ? atlasMat : shadedMat);
    mesh.visible = false;
    mesh.renderOrder = 2;
    siteGroup.add(mesh);

    patches.set(site.id, {
      mesh,
      site,
      worldPos: worldPos.clone(),
      loaded: false,
      shadedMat,
      atlasMat,
    });
  }

  function setAtlasMode(atlas) {
    isAtlasMode = Boolean(atlas);
    patches.forEach((entry) => {
      const currentOp = entry.mesh.material.opacity;
      entry.mesh.material = isAtlasMode ? entry.atlasMat : entry.shadedMat;
      entry.mesh.material.opacity = currentOp;
    });
  }

  // Called every frame: progressively loads & fades in LROC NAC close-up patch & tracks on zoom!
  // Returns { closestSite, closestDist, detailOpacity } for live HUD recon tier display.
  function update(cameraPosition) {
    let closestSite = null;
    let closestDist = Infinity;
    let maxDetailOpacity = 0;

    patches.forEach((entry) => {
      const d = cameraPosition.distanceTo(entry.worldPos);
      if (d < closestDist) {
        closestDist = d;
        closestSite = entry.site;
      }

      // Start loading high-res NAC texture + tracks when camera gets within 1.9 units
      if (d < 1.9 && !entry.loaded) {
        const { albedoTex, normalTex } = generateSiteTextures(entry.site);
        entry.shadedMat.map = albedoTex;
        entry.shadedMat.normalMap = normalTex;
        entry.shadedMat.normalScale = new THREE.Vector2(1.45, 1.45);
        entry.shadedMat.needsUpdate = true;

        entry.atlasMat.map = albedoTex;
        entry.atlasMat.needsUpdate = true;
        entry.loaded = true;
      }

      // Smooth progressive reveal: fades in cleanly from dist 1.55 down to 0.55
      const targetOpacity = entry.loaded
        ? THREE.MathUtils.clamp((1.55 - d) / (1.55 - 0.52), 0, 1)
        : 0;

      const mat = entry.mesh.material;
      mat.opacity += (targetOpacity - mat.opacity) * 0.14;
      entry.mesh.visible = mat.opacity > 0.01;

      if (mat.opacity > maxDetailOpacity) {
        maxDetailOpacity = mat.opacity;
      }
    });

    return {
      closestSite,
      closestDist,
      maxDetailOpacity,
    };
  }

  return {
    registerSitePatch,
    setAtlasMode,
    update,
  };
}
