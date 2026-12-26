import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve(process.cwd(), 'public');
const BASE = 'https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/';
const DEG2RAD = Math.PI / 180;

// --- Minimal Zero-Dependency Pure-Node RGBA PNG Encoder ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}
function encodeGrayscaleOrRgbaPng(width, height, data, channels = 4) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = channels === 4 ? 6 : channels === 3 ? 2 : 0;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    for (let x = 0; x < stride; x++) {
      raw[y * (stride + 1) + 1 + x] = data[y * stride + x];
    }
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- 1. Build 118,216-Star Real Hipparcos/Tycho-2 Binary Catalog (public/stars_hip14.bin) ---
function buildStarsBinary(starsGeo) {
  const entries = [];
  for (const f of starsGeo.features) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const decDeg = Number(coords[1]);
    const mag = Number(f.properties?.mag);
    if (!Number.isFinite(lon) || !Number.isFinite(decDeg) || !Number.isFinite(mag)) continue;
    if (Math.abs(decDeg) > 90) continue;

    let raDeg = lon < 0 ? lon + 360 : lon;
    raDeg = ((raDeg % 360) + 360) % 360;
    const bvRaw = parseFloat(f.properties?.bv);
    const bv = Number.isFinite(bvRaw) ? Math.max(-0.5, Math.min(2.5, bvRaw)) : 0.55;

    entries.push({
      id: f.id,
      raRad: raDeg * DEG2RAD,
      decRad: decDeg * DEG2RAD,
      mag,
      bv,
    });
  }

  // Sort strictly brightest-first so any slice `0..maxStars` is the complete brightest sky!
  entries.sort((a, b) => a.mag - b.mag);

  const count = entries.length;
  const buf = Buffer.alloc(8 + count * 12);
  buf.write('HP14', 0, 4, 'ascii');
  buf.writeUInt32LE(count, 4);

  for (let i = 0; i < count; i++) {
    const e = entries[i];
    const off = 8 + i * 12;
    buf.writeFloatLE(e.raRad, off);
    buf.writeFloatLE(e.decRad, off + 4);
    buf.writeInt16LE(Math.max(-32000, Math.min(32000, Math.round(e.mag * 1000))), off + 8);
    buf.writeInt16LE(Math.max(-32000, Math.min(32000, Math.round(e.bv * 1000))), off + 10);
  }

  const outPath = path.join(OUT_DIR, 'stars_hip14.bin');
  fs.writeFileSync(outPath, buf);

  // Verification of benchmark stars
  const top5 = entries.slice(0, 5).map(e => ({
    id: e.id,
    mag: e.mag.toFixed(2),
    raDeg: (e.raRad / DEG2RAD).toFixed(3),
    decDeg: (e.decRad / DEG2RAD).toFixed(3),
  }));
  console.log(`[stars_hip14.bin] Wrote ${count} real stars (${(buf.length / 1024).toFixed(1)} KB)`);
  console.log('  Top 5:', top5);
}

// --- 2. Build Real Deep-Sky Objects Catalog (public/dsos_real.json) ---
// Type codes:
//   0 = galaxy (spiral/elliptical/lenticular)
//   1 = emission / HII bright nebula
//   2 = reflection / star-forming nebula
//   3 = globular cluster
//   4 = open cluster
//   5 = planetary nebula
//   6 = supernova remnant
//   7 = Magellanic / irregular dwarf galaxy
const FAMOUS_OVERRIDES = {
  'M31':  { maj: 178, min: 63,  pa: 35,  mag: 3.44, type: 0 },
  'M33':  { maj: 71,  min: 42,  pa: 23,  mag: 5.72, type: 0 },
  'M42':  { maj: 85,  min: 60,  pa: 135, mag: 4.0,  type: 1 },
  'M43':  { maj: 20,  min: 15,  pa: 0,   mag: 9.0,  type: 1 },
  'M45':  { maj: 110, min: 110, pa: 0,   mag: 1.6,  type: 2 },
  'M8':   { maj: 90,  min: 40,  pa: 105, mag: 4.6,  type: 1 },
  'M20':  { maj: 28,  min: 28,  pa: 0,   mag: 6.3,  type: 1 },
  'M16':  { maj: 35,  min: 28,  pa: 0,   mag: 6.0,  type: 1 },
  'M17':  { maj: 46,  min: 37,  pa: 120, mag: 6.0,  type: 1 },
  'M27':  { maj: 8.0, min: 5.7, pa: 125, mag: 7.4,  type: 5 },
  'M57':  { maj: 2.5, min: 2.0, pa: 60,  mag: 8.8,  type: 5 },
  'M1':   { maj: 6.0, min: 4.0, pa: 135, mag: 8.4,  type: 6 },
  'M13':  { maj: 20,  min: 20,  pa: 0,   mag: 5.8,  type: 3 },
  'M22':  { maj: 32,  min: 32,  pa: 0,   mag: 5.1,  type: 3 },
  'M51':  { maj: 11,  min: 7,   pa: 172, mag: 8.4,  type: 0 },
  'M81':  { maj: 27,  min: 14,  pa: 157, mag: 6.9,  type: 0 },
  'M82':  { maj: 11,  min: 4.3, pa: 65,  mag: 8.4,  type: 0 },
  'M101': { maj: 29,  min: 27,  pa: 0,   mag: 7.9,  type: 0 },
  'M104': { maj: 8.7, min: 3.5, pa: 89,  mag: 8.0,  type: 0 },
  'M44':  { maj: 95,  min: 95,  pa: 0,   mag: 3.1,  type: 4 },
  'LMC':  { maj: 645, min: 550, pa: 170, mag: 0.9,  type: 7 },
  'SMC':  { maj: 309, min: 204, pa: 45,  mag: 2.2,  type: 7 },
  'NGC3372': { maj: 120, min: 120, pa: 0, mag: 1.0, type: 1 },
  'NGC5139': { maj: 55,  min: 55,  pa: 0, mag: 3.7, type: 3 },
  'NGC104':  { maj: 31,  min: 31,  pa: 0, mag: 4.0, type: 3 },
  'NGC7000': { maj: 120, min: 100, pa: 20, mag: 4.0, type: 1 },
  'NGC253':  { maj: 27,  min: 7,   pa: 52, mag: 7.1, type: 0 },
  'NGC5128': { maj: 25,  min: 20,  pa: 35, mag: 6.8, type: 0 },
  'NGC7293': { maj: 16,  min: 12,  pa: 115, mag: 7.6, type: 5 },
  'NGC869':  { maj: 30,  min: 30,  pa: 0, mag: 3.7, type: 4 },
  'NGC884':  { maj: 30,  min: 30,  pa: 0, mag: 3.8, type: 4 },
  'NGC2237': { maj: 80,  min: 60,  pa: 0, mag: 5.5, type: 1 },
  'NGC1499': { maj: 145, min: 40,  pa: 135, mag: 6.0, type: 1 },
  'NGC2070': { maj: 40,  min: 25,  pa: 0, mag: 5.0, type: 1 },
};

function mapDsoType(t) {
  const s = String(t || '').toLowerCase();
  if (s === 'g' || s === 's' || s === 'e' || s === 'gg') return 0;
  if (s === 'i') return 7;
  if (s === 'bn' || s === 'en' || s === 'neb') return 1;
  if (s === 'rn' || s === 'sfr') return 2;
  if (s === 'gc') return 3;
  if (s === 'oc') return 4;
  if (s === 'pn') return 5;
  if (s === 'snr') return 6;
  return -1;
}

function parseDim(dimStr) {
  const s = String(dimStr || '').trim();
  if (!s) return [10, 10];
  const parts = s.split(/[x×]/i).map(v => parseFloat(v)).filter(v => Number.isFinite(v) && v > 0);
  if (!parts.length) return [10, 10];
  const maj = Math.min(700, Math.max(1.0, parts[0]));
  const min = parts.length >= 2 ? Math.min(maj, Math.max(0.8, parts[1])) : maj;
  return [maj, min];
}

function angSepDeg(ra1, dec1, ra2, dec2) {
  const a1 = ra1 * DEG2RAD, d1 = dec1 * DEG2RAD;
  const a2 = ra2 * DEG2RAD, d2 = dec2 * DEG2RAD;
  const cosD = Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2);
  return Math.acos(Math.max(-1, Math.min(1, cosD))) / DEG2RAD;
}

function buildDsosJson(messierGeo, dsosGeo) {
  const items = [];

  const addEntry = (idRaw, raDeg, decDeg, mag, maj, min, pa, typeCode, priority) => {
    if (!Number.isFinite(raDeg) || !Number.isFinite(decDeg) || Math.abs(decDeg) > 90) return;
    if (typeCode < 0 || !Number.isFinite(mag) || mag > 12.5) return;
    const key = String(idRaw || '').replace(/\s+/g, '').toUpperCase();
    const ov = FAMOUS_OVERRIDES[key];
    const finalItem = {
      id: key,
      ra: Number((((raDeg % 360) + 360) % 360).toFixed(4)),
      dec: Number(decDeg.toFixed(4)),
      mag: Number((ov ? ov.mag : mag).toFixed(2)),
      maj: Number((ov ? ov.maj : maj).toFixed(1)),
      min: Number((ov ? ov.min : min).toFixed(1)),
      pa: ov ? ov.pa : Math.round(pa || 0),
      type: ov ? ov.type : typeCode,
      priority,
    };

    // Deduplicate overlapping catalog entries (< 0.16 deg)
    for (let i = 0; i < items.length; i++) {
      if (angSepDeg(items[i].ra, items[i].dec, finalItem.ra, finalItem.dec) < 0.16) {
        if (finalItem.priority > items[i].priority) {
          items[i] = finalItem;
        }
        return;
      }
    }
    items.push(finalItem);
  };

  // 1. Add ALL 110 Messier objects first (highest priority!)
  for (const f of messierGeo.features) {
    const [lon, dec] = f.geometry.coordinates;
    const ra = lon < 0 ? lon + 360 : lon;
    const id = f.properties.name || f.id;
    const typeCode = mapDsoType(f.properties.type);
    const [maj, min] = parseDim(f.properties.dim);
    addEntry(id, ra, dec, Number(f.properties.mag), maj, min, 0, typeCode >= 0 ? typeCode : 0, 10);
  }

  // 2. Add curated bright non-Messier NGC / IC / Magellanic / Caldwell objects
  for (const f of dsosGeo.features) {
    const p = f.properties || {};
    const t = String(p.type || '').toLowerCase();
    if (t === 'dn') continue; // skip dark nebulae (handled smoothly in Milky Way Great Rift!)
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const [lon, dec] = coords;
    if (!Number.isFinite(lon) || !Number.isFinite(dec) || Math.abs(dec) > 90) continue;
    const ra = lon < 0 ? lon + 360 : lon;
    const desig = String(p.desig || f.id || '').trim();
    const key = desig.replace(/\s+/g, '').toUpperCase();
    const mag = parseFloat(p.mag);
    const [maj, min] = parseDim(p.dim);
    const typeCode = mapDsoType(t);
    if (typeCode < 0) continue;

    const isFamous = Boolean(FAMOUS_OVERRIDES[key]);
    if (!isFamous) {
      if (!Number.isFinite(mag) || mag > 8.2) continue;
      // Avoid tiny unnotable faint open clusters with huge diffuse bogus boxes
      if (typeCode === 4 && (mag > 6.2 || maj > 160)) continue;
      if (maj > 240 && !isFamous) continue;
    }

    addEntry(desig, ra, dec, isFamous ? FAMOUS_OVERRIDES[key].mag : mag, maj, min, 0, typeCode, isFamous ? 9 : 5);
  }

  // Ensure iconic Southern/Northern showpieces are guaranteed present if missing from dsos.6
  const guaranteed = [
    ['NGC253', 11.888, -25.288, 7.1, 27, 7, 52, 0],
    ['NGC5128', 201.365, -43.019, 6.8, 25, 20, 35, 0],
    ['NGC7293', 337.411, -20.837, 7.6, 16, 12, 115, 5],
    ['NGC869', 34.742, 57.133, 3.7, 30, 30, 0, 4],
    ['NGC884', 35.608, 57.150, 3.8, 30, 30, 0, 4],
    ['NGC2237', 98.0, 4.95, 5.5, 80, 60, 0, 1],
    ['NGC1499', 60.825, 36.422, 6.0, 145, 40, 135, 1],
    ['NGC2070', 84.677, -69.101, 5.0, 40, 25, 0, 1],
  ];
  for (const g of guaranteed) {
    addEntry(g[0], g[1], g[2], g[3], g[4], g[5], g[6], g[7], 8);
  }

  // Sort brightest-first, pack compact tuples: [ra, dec, mag, maj, min, pa, type, id]
  items.sort((a, b) => a.mag - b.mag);
  const packed = items.map(o => [o.ra, o.dec, o.mag, o.maj, o.min, o.pa, o.type, o.id]);
  const outPath = path.join(OUT_DIR, 'dsos_real.json');
  const jsonStr = JSON.stringify(packed);
  fs.writeFileSync(outPath, jsonStr);
  console.log(`[dsos_real.json] Wrote ${packed.length} real DSOs (${(jsonStr.length / 1024).toFixed(1)} KB)`);
  console.log('  Sample iconic DSOs:', packed.filter(d => ['M31', 'M42', 'M45', 'M13', 'LMC', 'SMC', 'NGC3372', 'NGC5139'].includes(d[7])));
}

// --- 3. Rasterize Real Astronomical Milky Way Isophotes (mw.json) -> public/milkyway_eqj.png ---
// Ultra-fast exact scanline polygon rasterizer on the 5 real astronomical isophote MultiPolygons (ol1..ol5),
// handling ±180° antimeridian wrapping and Great Rift interior holes in < 0.5 seconds!
function rasterizeMultiPolygonScanline(multiPoly, W, H) {
  const mask = new Uint8Array(W * H);

  // Pre-build unwrapped edges for every ring (shifted into RA in [0, 360] with copies at ±360 for wrap!)
  const ringEdges = [];
  for (let p = 0; p < multiPoly.length; p++) {
    const rings = multiPoly[p];
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      const edges = [];
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        let lon1 = ring[i][0];
        let lat1 = ring[i][1];
        let lon2 = ring[j][0];
        let lat2 = ring[j][1];
        if (lat1 === lat2) continue;

        let ra1 = lon1 < 0 ? lon1 + 360 : lon1;
        let ra2 = lon2 < 0 ? lon2 + 360 : lon2;
        const dRa = ra2 - ra1;
        if (dRa > 180) ra2 -= 360;
        else if (dRa < -180) ra2 += 360;

        const minY = Math.min(lat1, lat2);
        const maxY = Math.max(lat1, lat2);
        edges.push([ra1, lat1, ra2, lat2, minY, maxY]);
      }
      ringEdges.push({ polyIdx: p, edges });
    }
  }

  // Group rings by polygon so each polygon's even-odd parity (exterior + interior holes) is evaluated cleanly
  const polyGroups = [];
  for (let p = 0; p < multiPoly.length; p++) polyGroups.push([]);
  for (const re of ringEdges) polyGroups[re.polyIdx].push(re.edges);

  const xs = [];
  for (let y = 0; y < H; y++) {
    const lat = 90 - ((y + 0.5) / H) * 180;
    const rowOff = y * W;

    for (let p = 0; p < polyGroups.length; p++) {
      xs.length = 0;
      let startInside = false;
      const rings = polyGroups[p];
      for (let r = 0; r < rings.length; r++) {
        const edges = rings[r];
        for (let e = 0; e < edges.length; e++) {
          const [ra1, lat1, ra2, lat2, minY, maxY] = edges[e];

          // Exact Jordan ray from (RA=0°, lat) straight North to NCP (Dec=+90°, outside all MW polygons):
          // check if this unwrapped edge crosses meridian RA=0° (or RA=360°) at a latitude strictly > lat!
          for (const seam of [0, 360]) {
            if ((ra1 <= seam && ra2 > seam) || (ra2 <= seam && ra1 > seam)) {
              const tSeam = (seam - ra1) / (ra2 - ra1);
              const latAtSeam = lat1 + tSeam * (lat2 - lat1);
              if (latAtSeam > lat) startInside = !startInside;
            }
          }

          if (lat < minY || lat >= maxY) continue;
          const t = (lat - lat1) / (lat2 - lat1);
          let xRa = ra1 + t * (ra2 - ra1);
          xRa = ((xRa % 360) + 360) % 360;
          xs.push(xRa);
        }
      }
      xs.sort((a, b) => a - b);
      if (startInside) {
        xs.unshift(0);
        xs.push(360);
      }
      if (xs.length < 2) continue;

      // Pairwise even-odd spans along RA ∈ [0, 360)
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xStart = Math.max(0, Math.floor((xs[k] / 360) * W));
        const xEnd = Math.min(W, Math.ceil((xs[k + 1] / 360) * W));
        for (let x = xStart; x < xEnd; x++) {
          mask[rowOff + x] = 1;
        }
      }
    }
  }
  return mask;
}

function blurSeparable(grid, w, h, radius) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const inv = 1 / (2 * radius + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      sum += grid[row + ((k + w) % w)];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      const addX = (x + radius + 1) % w;
      const subX = (x - radius + w) % w;
      sum += grid[row + addX] - grid[row + subX];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const yy = Math.max(0, Math.min(h - 1, k));
      sum += tmp[yy * w + x];
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * inv;
      const addY = Math.min(h - 1, y + radius + 1);
      const subY = Math.max(0, y - radius);
      sum += tmp[addY * w + x] - tmp[subY * w + x];
    }
  }
  return out;
}

function buildMilkyWayTexture(mwGeo) {
  const W = 1024;
  const H = 512;
  const outer = new Float32Array(W * H);
  const core = new Float32Array(W * H);

  const weightsOuter = { ol1: 0.22, ol2: 0.24, ol3: 0.22, ol4: 0.18, ol5: 0.14 };
  const weightsCore  = { ol1: 0.0,  ol2: 0.06, ol3: 0.22, ol4: 0.34, ol5: 0.38 };

  for (const f of mwGeo.features) {
    const wOut = weightsOuter[f.id] ?? 0.2;
    const wCore = weightsCore[f.id] ?? 0.1;
    const mask = rasterizeMultiPolygonScanline(f.geometry.coordinates, W, H);
    for (let i = 0; i < W * H; i++) {
      if (mask[i]) {
        outer[i] += wOut;
        core[i] += wCore;
      }
    }
  }

  let sOut = blurSeparable(blurSeparable(blurSeparable(outer, W, H, 9), W, H, 7), W, H, 5);
  let sCore = blurSeparable(blurSeparable(core, W, H, 5), W, H, 4);

  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    rgb[i * 3 + 0] = Math.max(0, Math.min(255, Math.round(sOut[i] * 255)));
    rgb[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(sCore[i] * 255)));
    rgb[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(outer[i] * 255)));
  }

  const png = encodeGrayscaleOrRgbaPng(W, H, rgb, 3);
  const outPath = path.join(OUT_DIR, 'milkyway_eqj.png');
  fs.writeFileSync(outPath, png);

  const sampleAt = (raDeg, decDeg) => {
    const x = Math.floor((((raDeg % 360) + 360) % 360) / 360 * W) % W;
    const y = Math.max(0, Math.min(H - 1, Math.floor((90 - decDeg) / 180 * H)));
    return { outer: sOut[y * W + x].toFixed(3), core: sCore[y * W + x].toFixed(3) };
  };
  console.log(`[milkyway_eqj.png] Wrote ${W}x${H} real Milky Way isophote map (${(png.length / 1024).toFixed(1)} KB)`);
  console.log('  Galactic Center (Sagittarius, RA 266.4, Dec -28.9):', sampleAt(266.4, -28.9));
  console.log('  Cygnus (RA 305.0, Dec +40.0):', sampleAt(305.0, 40.0));
  console.log('  North Galactic Pole (RA 192.9, Dec +27.1):', sampleAt(192.9, 27.1));
}

async function main() {
  console.log('Fetching official astronomical catalogs (ESA Hipparcos/Tycho-2 + Messier/NGC + Milky Way)...');
  const [starsGeo, messierGeo, dsosGeo, mwGeo] = await Promise.all([
    fetch(BASE + 'stars.14.json').then(r => r.json()),
    fetch(BASE + 'messier.json').then(r => r.json()),
    fetch(BASE + 'dsos.6.json').then(r => r.json()),
    fetch(BASE + 'mw.json').then(r => r.json()),
  ]);

  buildStarsBinary(starsGeo);
  buildDsosJson(messierGeo, dsosGeo);
  buildMilkyWayTexture(mwGeo);
  console.log('All real astronomical sky assets generated successfully!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
