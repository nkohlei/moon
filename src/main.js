import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import { lunarSites } from './lunarSites.js';
import { translations } from './i18n.js';
import { createSunSystem } from './sunSystem.js';
import { createLensFlareSystem } from './lensFlare.js';
import { createSpaceEnvironment } from './spaceEnvironment.js';
import { createUltraZoomMapSystem } from './lrocSurfaceOverlay.js';
import { createCameraController } from './cameraController.js';
import './style.css';

// --- CONFIGURATION ---
const MOON_ALBEDO_URL = '/moon_8k_lroc.webp'; // 8K NASA LROC global equirectangular map
const MOON_RADIUS = 5;
const TILE_ROWS = 27;
const TILE_COLS = 54;

// --- ENGINE STATE ---
let scene, camera, renderer, labelRenderer, controls, moon;
let sunSystem, lensFlare, spaceEnv, ultraMaps, camController;
let shadedMaterial, atlasMaterial;
let atlasMode = false;
let hudVisible = true;
let markersVisible = true;
let activeFilter = 'all';
let searchQuery = '';
let currentLang = 'tr';

// --- SITES & 27K TILING ---
const siteEntries = []; // { site, labelObj, labelDiv, labelInner, worldPos, normal }
let activeSite = null;
const tiles = [];
let activeTileLoads = 0;
const MAX_CONCURRENT_TILES = 6;
const tileLoader = new THREE.TextureLoader();

const _sunPos = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _mouse = new THREE.Vector2();

// --- LIGHTBOX PAN/ZOOM STATE ---
const lbState = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };

const t = () => translations[currentLang];
const pickLang = (val) => (val && typeof val === 'object' ? val[currentLang] || val.en : val);

// --- LOADING FAILSAFE ---
const hideLoading = () => {
  const overlay = document.getElementById('loading-overlay');
  if (!overlay || overlay.dataset.hidden) return;
  overlay.dataset.hidden = '1';
  overlay.style.opacity = '0';
  setTimeout(() => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }, 750);
};
window.onerror = () => hideLoading();
setTimeout(hideLoading, 4500);

// --- SELENOGRAPHIC PROJECTION (IAU Mean Earth / Polar Axis) ---
function getVector3FromLatLng(lat, lng, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (90 - lng) * (Math.PI / 180);
  return new THREE.Vector3(
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

// --- LOAD 8K MOON + 27K TILES + GEOREFERENCED ULTRA-ZOOM SITE MAPS ---
function loadMoon() {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  loader.load(
    MOON_ALBEDO_URL,
    (albedoTex) => {
      albedoTex.colorSpace = THREE.SRGBColorSpace;
      albedoTex.anisotropy = maxAniso;
      albedoTex.generateMipmaps = true;
      albedoTex.minFilter = THREE.LinearMipmapLinearFilter;

      const geometry = new THREE.SphereGeometry(MOON_RADIUS, 256, 256);

      shadedMaterial = new THREE.MeshStandardMaterial({
        map: albedoTex,
        roughness: 0.96,
        metalness: 0.0,
      });

      atlasMaterial = new THREE.MeshBasicMaterial({ map: albedoTex });

      moon = new THREE.Mesh(geometry, atlasMode ? atlasMaterial : shadedMaterial);
      moon.rotation.y = -Math.PI / 2;
      scene.add(moon);

      // 1. 27K Global Tile Streaming Layer (identical matte shading as 8K base)
      createHighResTiles();

      // 2. Georeferenced Ultra-Zoom NASA LROC WAC (100 m/px) + NAC (0.5 m/px) Surface Maps for all 22 sites!
      ultraMaps = createUltraZoomMapSystem(moon, MOON_RADIUS, renderer);
      const sitesWithPositions = createLandingSiteLabels();
      ultraMaps.init(sitesWithPositions);

      hideLoading();
    },
    undefined,
    (err) => {
      console.error('Moon texture error:', err);
      hideLoading();
    }
  );
}

// --- 27K LROC DYNAMIC TILE STREAMING ---
function createHighResTiles() {
  const detailGroup = new THREE.Group();
  detailGroup.name = 'LROC_27K_Tiles';
  moon.add(detailGroup);

  const moonRotQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);

  for (let r = 0; r < TILE_ROWS; r++) {
    for (let c = 0; c < TILE_COLS; c++) {
      const uMin = c / TILE_COLS;
      const uMax = (c + 1) / TILE_COLS;
      const vMin = 1 - (r + 1) / TILE_ROWS;
      const vMax = 1 - r / TILE_ROWS;

      const phiStart = uMin * Math.PI * 2;
      const phiLen = (uMax - uMin) * Math.PI * 2;
      const thetaStart = (1 - vMax) * Math.PI;
      const thetaLen = (vMax - vMin) * Math.PI;

      const midPhi = phiStart + phiLen * 0.5;
      const midTheta = thetaStart + thetaLen * 0.5;
      const localNormal = new THREE.Vector3(
        -Math.cos(midPhi) * Math.sin(midTheta),
        Math.cos(midTheta),
        Math.sin(midPhi) * Math.sin(midTheta)
      ).normalize();
      const worldNormal = localNormal.clone().applyQuaternion(moonRotQuat).normalize();

      const geometry = new THREE.SphereGeometry(
        MOON_RADIUS + 0.0025,
        8,
        8,
        phiStart,
        phiLen,
        thetaStart,
        thetaLen
      );

      const shadedTileMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.96,
        metalness: 0.0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });

      const atlasTileMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });

      const tileMesh = new THREE.Mesh(geometry, atlasMode ? atlasTileMat : shadedTileMat);
      tileMesh.visible = false;
      tileMesh.userData = {
        r,
        c,
        worldNormal,
        loaded: false,
        loading: false,
        shadedTileMat,
        atlasTileMat,
      };
      detailGroup.add(tileMesh);
      tiles.push(tileMesh);
    }
  }
}

function loadTileTexture(tile) {
  if (tile.userData.loading || tile.userData.loaded || activeTileLoads >= MAX_CONCURRENT_TILES) return;
  tile.userData.loading = true;
  activeTileLoads++;

  const url = `/tiles/tile_${tile.userData.r}_${tile.userData.c}.webp`;
  tileLoader.load(
    url,
    (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      tile.userData.shadedTileMat.map = texture;
      tile.userData.shadedTileMat.needsUpdate = true;

      tile.userData.atlasTileMat.map = texture;
      tile.userData.atlasTileMat.needsUpdate = true;
      tile.userData.loaded = true;
      tile.userData.loading = false;
      activeTileLoads--;
    },
    undefined,
    () => {
      tile.userData.loading = false;
      activeTileLoads--;
    }
  );
}

function updateHighResTiles() {
  if (!moon || tiles.length === 0) return 0;

  const surfaceAlt = camera.position.length() - MOON_RADIUS;
  _camDir.copy(camera.position).normalize();

  const wantTiles = surfaceAlt < 4.5;
  const minDot = surfaceAlt < 1.2 ? 0.92 : surfaceAlt < 2.5 ? 0.82 : 0.72;
  let visibleLoadedTiles = 0;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const ud = tile.userData;
    const dot = _camDir.dot(ud.worldNormal);

    if (wantTiles && dot > minDot) {
      if (!ud.loaded) {
        loadTileTexture(tile);
      } else {
        tile.visible = true;
        tile.material.opacity = Math.min(tile.material.opacity + 0.08, 1.0);
        visibleLoadedTiles++;
      }
    } else if (tile.visible) {
      tile.material.opacity = Math.max(tile.material.opacity - 0.1, 0.0);
      if (tile.material.opacity <= 0.01) tile.visible = false;
    }
  }

  return visibleLoadedTiles;
}

// --- COMPACT PASS-THROUGH SITE LABELS (ZERO CIRCLE ICONS, 100% DRAG/ZOOM FRIENDLY) ---
function createLandingSiteLabels() {
  const container = new THREE.Group();
  container.name = 'SiteLabels';
  const result = [];

  lunarSites.forEach((site) => {
    const worldPos = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
    const normal = worldPos.clone().normalize();

    const anchor = new THREE.Group();
    anchor.position.copy(worldPos);
    anchor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

    // Labels have pointer-events: none in CSS so OrbitControls drag & scroll-zoom work
    // 100% natively right over every label! Clicks are hit-tested cleanly on pointerup!
    const labelDiv = document.createElement('div');
    labelDiv.className = 'lunar-label';
    const labelInner = document.createElement('div');
    labelInner.className = 'lunar-label-inner';
    labelInner.innerHTML = `<div class="label-text">${site.mission}</div><div class="label-dot"></div>`;
    labelDiv.appendChild(labelInner);

    const labelObj = new CSS2DObject(labelDiv);
    labelObj.position.set(0, 0.018, 0);
    anchor.add(labelObj);

    container.add(anchor);
    const entry = { site, labelObj, labelDiv, labelInner, worldPos, normal };
    siteEntries.push(entry);
    result.push({ site, worldPos });
  });

  scene.add(container);
  return result;
}

// Scale compact labels cleanly in proportion to the Moon's apparent screen size
function updateSiteLabels() {
  const camPos = camera.position;
  const camDistFromCenter = camPos.length();
  const camDir = camPos.clone().normalize();

  // Proportional to Moon size, compact range so labels stay sleek and never clutter craters
  const proportionalScale = THREE.MathUtils.clamp(12.2 / camDistFromCenter, 0.48, 1.15);

  for (let i = 0; i < siteEntries.length; i++) {
    const entry = siteEntries[i];
    const facingDot = entry.normal.dot(camDir);
    const visible = markersVisible && hudVisible && facingDot > 0.08;

    entry.labelDiv.style.display = visible ? 'flex' : 'none';
    if (visible) {
      const distToSite = camPos.distanceTo(entry.worldPos);
      const limbAlpha = THREE.MathUtils.smoothstep(facingDot, 0.08, 0.26);
      // Softly fade out label when ultra-zoomed right into the 0.5m/px NAC craters so view stays pure
      const ultraCloseAlpha = THREE.MathUtils.clamp((distToSite - 0.06) / 0.14, 0.15, 1.0);
      entry.labelDiv.style.opacity = String(limbAlpha * ultraCloseAlpha);
      entry.labelInner.style.transform = `scale(${proportionalScale.toFixed(3)})`;
    }
  }
}

// --- SITE TOGGLE / SELECTION / DESELECTION ---
function toggleOrSelectSite(site) {
  if (activeSite && activeSite.id === site.id) {
    deselectSite();
  } else {
    selectSite(site, true);
  }
}

function selectSite(site, fly = true) {
  activeSite = site;
  populateDossier(site);

  document.getElementById('info-panel').classList.add('active');
  document.querySelectorAll('.catalog-row').forEach((el) => {
    el.classList.toggle('active', el.dataset.siteId === site.id);
  });
  siteEntries.forEach((e) => {
    e.labelDiv.classList.toggle('active', e.site.id === site.id);
  });
  updateFlightStatusText();

  if (fly) {
    flyToSite(site, 'orbital');
  }
}

function deselectSite() {
  document.getElementById('info-panel').classList.remove('active');
  activeSite = null;
  document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
  siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
  updateFlightStatusText();
  camController.releaseTargetToCenter();
}

function formatCoords(lat, lng) {
  const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
  const ew = currentLang === 'tr' ? (lng >= 0 ? 'D' : 'B') : (lng >= 0 ? 'E' : 'W');
  return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lng).toFixed(4)}°${ew}`;
}

function formatShortCoords(lat, lng) {
  const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
  const ew = currentLang === 'tr' ? (lng >= 0 ? 'D' : 'B') : (lng >= 0 ? 'E' : 'W');
  return `${Math.abs(lat).toFixed(2)}°${ns} ${Math.abs(lng).toFixed(2)}°${ew}`;
}

function populateDossier(site) {
  document.getElementById('info-vehicle-top').textContent = site.vehicle;
  document.getElementById('info-title').textContent = site.mission;
  document.getElementById('info-region').textContent = site.region;
  document.getElementById('info-lroc-frame').textContent = site.lrocFrame;
  document.getElementById('info-lroc-res').textContent = site.lrocResolution;
  document.getElementById('info-verification').textContent = `${t().lrocStatusPrefix}${pickLang(site.verification)}`;
  document.getElementById('info-coords').textContent = formatCoords(site.coordinates.lat, site.coordinates.lng);
  document.getElementById('info-elevation').textContent = `${site.elevationM >= 0 ? '+' : ''}${site.elevationM.toLocaleString()} m`;
  document.getElementById('info-date').textContent = site.dateUtc;
  document.getElementById('info-operator').textContent = `${site.operator} (${site.country})`;
  document.getElementById('info-stay').textContent = pickLang(site.stayDuration);
  document.getElementById('info-samples').textContent = site.sampleMassKg;
  document.getElementById('info-traverse').textContent = pickLang(site.traverseDist);
  document.getElementById('info-geology').textContent = pickLang(site.geology);
  document.getElementById('info-description').textContent = pickLang(site.description);
  document.getElementById('info-instruments').textContent = pickLang(site.instruments);
  document.getElementById('info-details').textContent = pickLang(site.details);
  document.getElementById('source-link').href = site.source;
  document.getElementById('quickmap-link').href = site.quickmapUrl;

  const imgEl = document.getElementById('info-image');
  imgEl.src = site.lrocImage;
  imgEl.alt = `${site.mission} — ${site.lrocFrame}`;
}

function flyToSite(site, mode = 'orbital') {
  const surfacePt = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
  const isApolloNac = site.category === 'apollo';

  if (mode === 'closeup') {
    // Ultra-close nadir pass: drops right down into the 0.5 m/px NAC orthomosaic (Apollo) or 100 m/px WAC map!
    camController.flyToSurfacePoint(surfacePt, {
      altitude: isApolloNac ? 0.085 : 0.24,
      obliqueAngle: 0.05,
      duration: 1650,
      lookAtSurface: true,
    });
  } else {
    // Regional recon orbit: immediately resolves the georeferenced 100 m/px LRO WAC map of the landing area!
    camController.flyToSurfacePoint(surfacePt, {
      altitude: 0.72,
      obliqueAngle: 0.1,
      duration: 1700,
      lookAtSurface: true,
    });
  }
}

function updateFlightStatusText() {
  const el = document.getElementById('flight-mode-text');
  if (!el) return;
  el.textContent = activeSite ? t().modeFocus(activeSite.mission) : t().modeGlobal;
}

// --- BILINGUAL LANGUAGE APPLICATION (TR / EN) ---
function applyLanguage() {
  const dict = t();
  document.documentElement.lang = currentLang;
  document.title = currentLang === 'tr'
    ? 'SELENO · LROC — Ay Yüzey Telemetri & Uydu Harita İstasyonu'
    : 'SELENO · LROC — Lunar Surface Telemetry & Orbital Map Workstation';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof dict[key] === 'string') {
      el.textContent = dict[key];
    }
  });

  document.getElementById('site-search').placeholder = dict.searchPlaceholder;
  document.getElementById('lang-toggle').textContent = currentLang === 'tr' ? 'TR · EN' : 'EN · TR';

  if (sunSystem && sunSystem.phaseInfo) {
    const p = sunSystem.phaseInfo;
    const pct = Math.round(p.illumination * 100);
    const name = dict.phases[p.phaseKey] || '';
    document.getElementById('phase-display').textContent =
      currentLang === 'tr' ? `${name} · %${pct}` : `${name} · ${pct}%`;
  }

  updateFlightStatusText();
  renderCatalog();
  if (activeSite) populateDossier(activeSite);
}

// --- CATALOG RENDERING & SEARCH ---
function renderCatalog() {
  const list = document.getElementById('sites-list');
  list.innerHTML = '';

  const q = searchQuery.trim().toLowerCase();
  const filtered = lunarSites.filter((s) => {
    const matchesCat = activeFilter === 'all' || s.category === activeFilter;
    if (!matchesCat) return false;
    if (!q) return true;
    return (
      s.mission.toLowerCase().includes(q) ||
      s.region.toLowerCase().includes(q) ||
      s.operator.toLowerCase().includes(q) ||
      pickLang(s.geology).toLowerCase().includes(q) ||
      String(s.year).includes(q)
    );
  });

  filtered.forEach((site) => {
    const row = document.createElement('div');
    row.className = 'catalog-row';
    if (activeSite && activeSite.id === site.id) row.classList.add('active');
    row.dataset.siteId = site.id;
    row.innerHTML = `
      <div class="row-top">
        <span class="row-name">${site.mission}</span>
        <span class="row-year">${site.year}</span>
      </div>
      <div class="row-mid">
        <span class="row-region">${site.region}</span>
        <span>${site.operator}</span>
      </div>
      <div class="row-coords">
        <span>${formatShortCoords(site.coordinates.lat, site.coordinates.lng)}</span>
        <span>${site.lrocResolution}</span>
      </div>
    `;
    row.addEventListener('click', () => {
      toggleOrSelectSite(site);
      if (window.innerWidth <= 768) {
        document.getElementById('catalog-drawer').classList.remove('open');
      }
    });
    list.appendChild(row);
  });
}

// --- FULLSCREEN ZOOMABLE LROC SATELLITE PLATE INSPECTOR ---
function applyLightboxTransform() {
  const img = document.getElementById('lb-image');
  img.style.transform = `translate(${lbState.x}px, ${lbState.y}px) scale(${lbState.scale})`;
  document.getElementById('lb-zoom-val').textContent = `${Math.round(lbState.scale * 100)}%`;
}

function openLightbox() {
  if (!activeSite) return;
  lbState.scale = 1;
  lbState.x = 0;
  lbState.y = 0;
  document.getElementById('lb-title').textContent = `${activeSite.mission} — ${activeSite.region}`;
  document.getElementById('lb-frame').textContent = `${activeSite.lrocFrame} (${activeSite.lrocResolution})`;
  document.getElementById('lb-coords').textContent = formatCoords(activeSite.coordinates.lat, activeSite.coordinates.lng);
  document.getElementById('lb-image').src = activeSite.lrocImage;
  applyLightboxTransform();
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.add('open');
  lb.setAttribute('aria-hidden', 'false');
}

function closeLightbox() {
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.remove('open');
  lb.setAttribute('aria-hidden', 'true');
}

function setupLightbox() {
  document.getElementById('open-lightbox-trigger').addEventListener('click', openLightbox);
  document.getElementById('lb-close').addEventListener('click', closeLightbox);

  document.getElementById('lb-zoom-in').addEventListener('click', () => {
    lbState.scale = Math.min(5, lbState.scale * 1.35);
    applyLightboxTransform();
  });
  document.getElementById('lb-zoom-out').addEventListener('click', () => {
    lbState.scale = Math.max(1, lbState.scale / 1.35);
    if (lbState.scale === 1) { lbState.x = 0; lbState.y = 0; }
    applyLightboxTransform();
  });
  document.getElementById('lb-zoom-reset').addEventListener('click', () => {
    lbState.scale = 1; lbState.x = 0; lbState.y = 0;
    applyLightboxTransform();
  });

  const stage = document.getElementById('lb-stage');
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      lbState.scale = THREE.MathUtils.clamp(lbState.scale * factor, 1, 5);
      if (lbState.scale === 1) { lbState.x = 0; lbState.y = 0; }
      applyLightboxTransform();
    },
    { passive: false }
  );

  stage.addEventListener('pointerdown', (e) => {
    lbState.dragging = true;
    lbState.startX = e.clientX - lbState.x;
    lbState.startY = e.clientY - lbState.y;
  });
  window.addEventListener('pointermove', (e) => {
    if (!lbState.dragging) return;
    lbState.x = e.clientX - lbState.startX;
    lbState.y = e.clientY - lbState.startY;
    applyLightboxTransform();
  });
  window.addEventListener('pointerup', () => {
    lbState.dragging = false;
  });
}

// --- UI EVENTS ---
function setupUI() {
  setupLightbox();

  const catalogBtn = document.getElementById('catalog-toggle');
  const catalogDrawer = document.getElementById('catalog-drawer');
  catalogBtn.addEventListener('click', () => {
    const isOpen = catalogDrawer.classList.toggle('open');
    catalogBtn.classList.toggle('active', isOpen);
  });

  document.getElementById('site-search').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderCatalog();
  });

  document.getElementById('filter-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-chip');
    if (!btn) return;
    activeFilter = btn.dataset.filter;
    document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderCatalog();
  });

  document.getElementById('lang-toggle').addEventListener('click', () => {
    currentLang = currentLang === 'tr' ? 'en' : 'tr';
    applyLanguage();
  });

  // Ultra-Zoom Georeferenced Surface Maps toggle
  const ultraBtn = document.getElementById('ultramap-toggle');
  ultraBtn.addEventListener('click', () => {
    if (!ultraMaps) return;
    const next = !ultraMaps.isEnabled();
    ultraMaps.setEnabled(next);
    ultraBtn.classList.toggle('active', next);
  });

  // Atlas (unshaded albedo) toggle
  const atlasBtn = document.getElementById('atlas-toggle');
  atlasBtn.addEventListener('click', () => {
    atlasMode = !atlasMode;
    atlasBtn.classList.toggle('active', atlasMode);
    if (moon && shadedMaterial && atlasMaterial) {
      moon.material = atlasMode ? atlasMaterial : shadedMaterial;
    }
    tiles.forEach((tile) => {
      const op = tile.material.opacity;
      tile.material = atlasMode ? tile.userData.atlasTileMat : tile.userData.shadedTileMat;
      tile.material.opacity = op;
    });
    if (ultraMaps) ultraMaps.setAtlasMode(atlasMode);
  });

  document.getElementById('markers-toggle').addEventListener('click', toggleMarkers);
  document.getElementById('hud-toggle').addEventListener('click', toggleHUD);
  document.getElementById('hud-restore-btn').addEventListener('click', toggleHUD);

  document.getElementById('orbit-reset-btn').addEventListener('click', () => {
    document.getElementById('info-panel').classList.remove('active');
    activeSite = null;
    document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
    siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
    updateFlightStatusText();
    camController.resetToGlobalOrbit();
  });

  document.getElementById('close-info').addEventListener('click', deselectSite);
  document.getElementById('release-focus-btn').addEventListener('click', deselectSite);
  document.getElementById('closeup-btn').addEventListener('click', () => {
    if (activeSite) flyToSite(activeSite, 'closeup');
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (document.getElementById('lroc-lightbox').classList.contains('open')) closeLightbox();
      else if (activeSite) deselectSite();
    } else if (k === 'h') toggleHUD();
    else if (k === 'm') toggleMarkers();
    else if (k === 'a') atlasBtn.click();
    else if (k === 'c') catalogBtn.click();
    else if (k === 'r') document.getElementById('orbit-reset-btn').click();
  });

  applyLanguage();
}

function toggleHUD() {
  hudVisible = !hudVisible;
  document.body.classList.toggle('hud-hidden', !hudVisible);
}

function toggleMarkers() {
  markersVisible = !markersVisible;
  document.getElementById('markers-toggle').classList.toggle('active', markersVisible);
  document.body.classList.toggle('labels-hidden', !markersVisible);
}

// --- CANVAS POINTER HANDLING (100% NATIVE DRAG/ZOOM OVER LABELS + CLEAN CLICK HIT-TEST) ---
let downPos = { x: 0, y: 0 };

function onPointerDown(e) {
  downPos = { x: e.clientX, y: e.clientY };
}

function onPointerUp(e) {
  // Ignore drags — user was orbiting the Moon!
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) return;
  if (e.target !== renderer.domElement) return;
  if (!markersVisible || !hudVisible) return;

  // Check if the clean click landed on any visible site label's bounding box (with 4px tolerance)
  const pad = 4;
  for (let i = 0; i < siteEntries.length; i++) {
    const entry = siteEntries[i];
    if (entry.labelDiv.style.display === 'none') continue;
    const rect = entry.labelInner.getBoundingClientRect();
    if (
      e.clientX >= rect.left - pad &&
      e.clientX <= rect.right + pad &&
      e.clientY >= rect.top - pad &&
      e.clientY <= rect.bottom + pad
    ) {
      toggleOrSelectSite(entry.site);
      return;
    }
  }
}

function onMouseMove(e) {
  if (!moon) return;
  _mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  _mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

  _raycaster.setFromCamera(_mouse, camera);
  const intersects = _raycaster.intersectObject(moon);
  if (intersects.length > 0) {
    const p = intersects[0].point;
    const lat = Math.asin(THREE.MathUtils.clamp(p.y / MOON_RADIUS, -1, 1)) * (180 / Math.PI);
    const lng = 90 - Math.atan2(p.z, p.x) * (180 / Math.PI);
    let normLng = (lng + 180) % 360;
    if (normLng < 0) normLng += 360;
    normLng -= 180;

    const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
    const ew = currentLang === 'tr' ? (normLng >= 0 ? 'D' : 'B') : (normLng >= 0 ? 'E' : 'W');
    document.getElementById('lat-display').textContent = `${Math.abs(lat).toFixed(3)}°${ns}`;
    document.getElementById('lng-display').textContent = `${Math.abs(normLng).toFixed(3)}°${ew}`;
  }
}

function updateReadouts(visibleTiles, ultraStatus, altitudeKm) {
  const altEl = document.getElementById('alt-display');
  if (altEl) {
    altEl.textContent =
      altitudeKm >= 100
        ? `${Math.round(altitudeKm).toLocaleString()} km`
        : `${altitudeKm.toFixed(1)} km`;
  }

  const tierEl = document.getElementById('res-tier-text');
  if (!tierEl) return;
  if (ultraStatus && ultraStatus.activeTier === 'nac') {
    tierEl.textContent = t().tierNac(ultraStatus.activeSite.mission);
  } else if (ultraStatus && ultraStatus.activeTier === 'wac') {
    tierEl.textContent = t().tierWac(ultraStatus.activeSite.mission);
  } else if (visibleTiles > 0) {
    tierEl.textContent = t().tierMosaic(visibleTiles);
  } else {
    tierEl.textContent = t().tierGlobal;
  }
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  lensFlare.resize();
}

// --- MAIN LOOP ---
function animate() {
  requestAnimationFrame(animate);

  const camState = camController.update(performance.now());
  sunSystem.getSunWorldPosition(_sunPos);
  spaceEnv.update();

  const visibleTiles = updateHighResTiles();
  const ultraStatus = ultraMaps
    ? ultraMaps.update(camera.position, activeSite ? activeSite.id : null)
    : null;

  updateSiteLabels();
  updateReadouts(visibleTiles, ultraStatus, camState.altitudeKm);

  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  lensFlare.update(camera, _sunPos);
}

// --- INITIALIZATION ---
function init() {
  try {
    scene = new THREE.Scene();

    // Ultra-close near plane (0.0015) prevents any surface clipping during 0.5m/px LROC NAC zoom!
    camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.0015, 42000);
    camera.position.set(1.8, 0.9, 14.5);

    renderer = new THREE.WebGLRenderer({
      canvas: document.getElementById('lunar-canvas'),
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;

    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    labelRenderer.domElement.style.pointerEvents = 'none';
    labelRenderer.domElement.style.zIndex = '20';
    document.getElementById('app').appendChild(labelRenderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.055;
    controls.enablePan = false;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.05;

    camController = createCameraController(camera, controls, MOON_RADIUS);
    sunSystem = createSunSystem(scene);
    lensFlare = createLensFlareSystem(document.getElementById('lens-flare-canvas'), MOON_RADIUS);
    spaceEnv = createSpaceEnvironment(scene);

    setupUI();
    loadMoon();

    window.addEventListener('resize', onWindowResize);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);

    animate();
  } catch (err) {
    console.error('Initialization Error:', err);
    hideLoading();
  }
}

init();
