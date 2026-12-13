import * as THREE from 'three';

/**
 * Google Earth-Style Spherical Planetary Camera Controller (Desktop + Full Mobile Touch).
 * - Desktop: Cursor-targeted wheel zoom, double-click fly-in, 1:1 weighted drag.
 * - Mobile Touch:
 *     - 1 finger: silky spherical orbit rotation (OrbitControls)
 *     - 2 fingers: native Google Earth pinch-to-zoom anchored to the two-finger midpoint!
 *     - Double-tap: smoothly zooms closer directly toward the tapped lunar crater!
 * - Auto-rotation is OFF permanently.
 * - Physically calibrated ultra-heavy close-up pan sensitivity down to ~700m altitude.
 */
export function createCameraController(camera, controls, domElement, moonRadius = 5) {
  const BASE_FOV = 44;
  let minAlt = 0.002; // Standard ~700m; unlocks to 0.00022 (~76m!) when LROC QuickMap Ultra HD is ON!
  const MAX_ALT = 185.0; // ~64,000 km deep-space pull-back distance

  let activeFlight = null;
  let zoomAnim = null; // { targetDir, targetRadius }

  // Prevent browser scroll/pinch/pull-to-refresh from stealing touch gestures!
  domElement.style.touchAction = 'none';

  // OrbitControls drives smooth desktop mouse rotation;
  // our dedicated native multi-touch engine owns 100% of mobile touch gestures
  // (zero OrbitControls pointer conflicts or finger-lift jumps!)
  controls.autoRotate = false;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.touches = {
    ONE: null,
    TWO: null,
  };

  const isTouchDevice = () =>
    window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  const _raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const _moonSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), moonRadius);
  const _hitBefore = new THREE.Vector3();
  const _hitAfter = new THREE.Vector3();
  const _tmpQuat = new THREE.Quaternion();
  const _tmpDir = new THREE.Vector3();
  const _simCam = new THREE.PerspectiveCamera();

  // --- 2D OPTICAL FRAMING / PAN MODE (PHOTO MODE) ---
  // Shifts & zooms the virtual camera sensor via camera.setViewOffset() with 0.000° 3D rotation
  // and 0.000 km distance change, preserving exact Moon, Earthrise & terminator alignments!
  let pan2dActive = false;
  let panZoom = 1.0;
  let targetPanZoom = 1.0;
  let panCenterX = 0.5;
  let panCenterY = 0.5;
  let targetPanCenterX = 0.5;
  let targetPanCenterY = 0.5;
  const MIN_PAN_ZOOM = 0.55;
  const MAX_PAN_ZOOM = 12.0;
  const MIN_PAN_CENTER = -1.25;
  const MAX_PAN_CENTER = 2.25;
  let panMouseDragging = false;
  let panLastMouse = { x: 0, y: 0 };
  let panTouchDragging = false;
  let panLastTouch = { x: 0, y: 0 };
  let panLastPinchMid = { x: 0, y: 0 };
  let panKeyVelX = 0;
  let panKeyVelY = 0;
  let on2DFrameChangeCb = null;

  function is2DShifted() {
    return (
      Math.abs(panZoom - 1.0) > 0.0008 ||
      Math.abs(panCenterX - 0.5) > 0.0004 ||
      Math.abs(panCenterY - 0.5) > 0.0004 ||
      Math.abs(targetPanZoom - 1.0) > 0.0008 ||
      Math.abs(targetPanCenterX - 0.5) > 0.0004 ||
      Math.abs(targetPanCenterY - 0.5) > 0.0004
    );
  }

  function get2DViewRect(fullW = window.innerWidth, fullH = window.innerHeight) {
    const viewW = fullW / panZoom;
    const viewH = fullH / panZoom;
    const viewX = panCenterX * fullW - viewW * 0.5;
    const viewY = panCenterY * fullH - viewH * 0.5;
    return {
      x: viewX,
      y: viewY,
      w: viewW,
      h: viewH,
      zoom: panZoom,
      centerX: panCenterX,
      centerY: panCenterY,
      isShifted: is2DShifted(),
    };
  }

  function notify2DFrameChange() {
    if (on2DFrameChangeCb) {
      on2DFrameChangeCb({
        active: pan2dActive,
        zoom: panZoom,
        targetZoom: targetPanZoom,
        isShifted: is2DShifted(),
      });
    }
  }

  function reapply2DFrame() {
    const fullW = Math.max(1, window.innerWidth);
    const fullH = Math.max(1, window.innerHeight);
    if (
      Math.abs(panZoom - 1.0) < 0.0005 &&
      Math.abs(panCenterX - 0.5) < 0.00025 &&
      Math.abs(panCenterY - 0.5) < 0.00025
    ) {
      if (camera.view && camera.view.enabled) {
        camera.clearViewOffset();
      }
      return;
    }
    const r = get2DViewRect(fullW, fullH);
    camera.setViewOffset(fullW, fullH, r.x, r.y, r.w, r.h);
  }

  function clamp2DTargets() {
    targetPanZoom = THREE.MathUtils.clamp(targetPanZoom, MIN_PAN_ZOOM, MAX_PAN_ZOOM);
    targetPanCenterX = THREE.MathUtils.clamp(targetPanCenterX, MIN_PAN_CENTER, MAX_PAN_CENTER);
    targetPanCenterY = THREE.MathUtils.clamp(targetPanCenterY, MIN_PAN_CENTER, MAX_PAN_CENTER);
  }

  function apply2DZoomAtPoint(clientX, clientY, zoomMultiplier, immediate = false) {
    const rect = domElement.getBoundingClientRect();
    const u = THREE.MathUtils.clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const v = THREE.MathUtils.clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1);

    const baseZoom = immediate ? panZoom : targetPanZoom;
    const baseCx = immediate ? panCenterX : targetPanCenterX;
    const baseCy = immediate ? panCenterY : targetPanCenterY;

    const anchorX = baseCx - 0.5 / baseZoom + u / baseZoom;
    const anchorY = baseCy - 0.5 / baseZoom + v / baseZoom;

    const nextZoom = THREE.MathUtils.clamp(baseZoom * zoomMultiplier, MIN_PAN_ZOOM, MAX_PAN_ZOOM);
    const nextCx = THREE.MathUtils.clamp(anchorX + (0.5 - u) / nextZoom, MIN_PAN_CENTER, MAX_PAN_CENTER);
    const nextCy = THREE.MathUtils.clamp(anchorY + (0.5 - v) / nextZoom, MIN_PAN_CENTER, MAX_PAN_CENTER);

    targetPanZoom = nextZoom;
    targetPanCenterX = nextCx;
    targetPanCenterY = nextCy;

    if (immediate) {
      panZoom = nextZoom;
      panCenterX = nextCx;
      panCenterY = nextCy;
      reapply2DFrame();
    }
    notify2DFrameChange();
  }

  function set2DPanMode(enabled) {
    const next = Boolean(enabled);
    if (pan2dActive === next) return;
    pan2dActive = next;
    activeFlight = null;
    zoomAnim = null;
    keyVelAz = 0;
    keyVelPol = 0;
    panKeyVelX = 0;
    panKeyVelY = 0;
    panMouseDragging = false;
    panTouchDragging = false;
    document.body.classList.toggle('pan-2d-active', pan2dActive);
    document.body.classList.remove('pan-2d-dragging');

    // Lock OrbitControls completely while in 2D Pan Mode so 0.000° rotation occurs!
    controls.enableRotate = !pan2dActive;
    controls.enabled = !pan2dActive;
    notify2DFrameChange();
  }

  function reset2DFrame(immediate = false) {
    targetPanZoom = 1.0;
    targetPanCenterX = 0.5;
    targetPanCenterY = 0.5;
    panKeyVelX = 0;
    panKeyVelY = 0;
    if (immediate) {
      panZoom = 1.0;
      panCenterX = 0.5;
      panCenterY = 0.5;
      camera.clearViewOffset();
    }
    notify2DFrameChange();
  }

  function onPanMouseDown(e) {
    if (!pan2dActive || e.button !== 0) return;
    e.preventDefault();
    panMouseDragging = true;
    panLastMouse = { x: e.clientX, y: e.clientY };
    document.body.classList.add('pan-2d-dragging');
  }

  function onPanMouseMove(e) {
    if (!panMouseDragging || !pan2dActive) return;
    const dx = e.clientX - panLastMouse.x;
    const dy = e.clientY - panLastMouse.y;
    panLastMouse = { x: e.clientX, y: e.clientY };

    const rect = domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const dcx = -dx / (w * panZoom);
    const dcy = -dy / (h * panZoom);

    panCenterX = THREE.MathUtils.clamp(panCenterX + dcx, MIN_PAN_CENTER, MAX_PAN_CENTER);
    panCenterY = THREE.MathUtils.clamp(panCenterY + dcy, MIN_PAN_CENTER, MAX_PAN_CENTER);
    targetPanCenterX = panCenterX;
    targetPanCenterY = panCenterY;
    reapply2DFrame();
    notify2DFrameChange();
  }

  function onPanMouseUp() {
    if (!panMouseDragging) return;
    panMouseDragging = false;
    document.body.classList.remove('pan-2d-dragging');
  }

  // --- NATIVE MULTI-TOUCH ORBIT, PINCH-ZOOM & INERTIA STATE ---
  let isPinching = false;
  let hadMultiTouch = false;
  let lastPinchDist = 0;
  let lastPinchMid = { x: 0, y: 0 };
  let touchOrbiting = false;
  let touchLastPos = { x: 0, y: 0 };
  let touchLastMoveMs = 0;
  let touchVelAz = 0;
  let touchVelPol = 0;
  let lastTapTime = 0;
  let lastTapPos = { x: 0, y: 0 };
  let touchStartPos = { x: 0, y: 0 };
  let touchMoved = false;

  // --- SMOOTH KEYBOARD ARROW-KEY ORBIT ANIMATION STATE ---
  const pressedArrows = { left: false, right: false, up: false, down: false };
  let arrowSpeedMultiplier = 1.0; // User-adjustable 0.2x .. 4.0x
  let keyVelAz = 0;
  let keyVelPol = 0;
  let lastUpdateMs = performance.now();
  const _spherical = new THREE.Spherical();
  const _offset = new THREE.Vector3();

  function isArrowKeyBlocked(e) {
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    const lb = document.getElementById('lroc-lightbox');
    if (lb && lb.classList.contains('open')) return true;
    return false;
  }

  function onKeyDown(e) {
    if (isArrowKeyBlocked(e)) return;
    if (e.key === 'ArrowLeft') { pressedArrows.left = true; e.preventDefault(); }
    else if (e.key === 'ArrowRight') { pressedArrows.right = true; e.preventDefault(); }
    else if (e.key === 'ArrowUp') { pressedArrows.up = true; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { pressedArrows.down = true; e.preventDefault(); }
    else return;

    activeFlight = null;
    zoomAnim = null;
    if (controls.target.lengthSq() > 1e-6) controls.target.set(0, 0, 0);
  }

  function onKeyUp(e) {
    if (e.key === 'ArrowLeft') pressedArrows.left = false;
    else if (e.key === 'ArrowRight') pressedArrows.right = false;
    else if (e.key === 'ArrowUp') pressedArrows.up = false;
    else if (e.key === 'ArrowDown') pressedArrows.down = false;
  }

  function clearArrows() {
    pressedArrows.left = false;
    pressedArrows.right = false;
    pressedArrows.up = false;
    pressedArrows.down = false;
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', clearArrows);

  controls.addEventListener('start', () => {
    if (isPinching) return;
    activeFlight = null;
    zoomAnim = null;
    if (Math.abs(camera.fov - BASE_FOV) > 0.01) {
      camera.fov = BASE_FOV;
      camera.updateProjectionMatrix();
    }
  });

  function easeInOutQuint(t) {
    return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
  }

  function easeOutQuart(t) {
    return 1 - Math.pow(1 - t, 4);
  }

  function raycastMoonSphere(cam, ndcX, ndcY, outPoint) {
    _ndc.set(ndcX, ndcY);
    _raycaster.setFromCamera(_ndc, cam);
    return _raycaster.ray.intersectSphere(_moonSphere, outPoint);
  }

  // Core Google Earth zoom-toward-screen-point helper (shared by Mouse Wheel + 2-Finger Pinch!)
  function applyAnchoredZoom(clientX, clientY, zoomFactor, immediate = false) {
    activeFlight = null;
    if (controls.target.lengthSq() > 1e-6) {
      controls.target.set(0, 0, 0);
    }

    const rect = domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    const curDir = !immediate && zoomAnim
      ? zoomAnim.targetDir.clone()
      : camera.position.clone().normalize();
    const curRadius = !immediate && zoomAnim ? zoomAnim.targetRadius : camera.position.length();
    const curAlt = Math.max(minAlt, curRadius - moonRadius);

    const newAlt = THREE.MathUtils.clamp(curAlt * zoomFactor, minAlt, MAX_ALT);
    const newRadius = moonRadius + newAlt;

    _simCam.copy(camera);
    _simCam.position.copy(curDir).multiplyScalar(curRadius);
    _simCam.lookAt(0, 0, 0);
    _simCam.updateMatrixWorld(true);

    const hit1 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitBefore);
    let nextDir = curDir.clone();

    if (hit1 && zoomFactor < 1.0) {
      const uBefore = _hitBefore.clone().normalize();
      _simCam.position.copy(curDir).multiplyScalar(newRadius);
      _simCam.lookAt(0, 0, 0);
      _simCam.updateMatrixWorld(true);

      const hit2 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitAfter);
      if (hit2) {
        const uAfter = _hitAfter.clone().normalize();
        _tmpQuat.setFromUnitVectors(uAfter, uBefore);
        nextDir.applyQuaternion(_tmpQuat).normalize();
      } else {
        nextDir.lerp(uBefore, 0.22).normalize();
      }
    }

    if (immediate) {
      zoomAnim = null;
      camera.position.copy(nextDir).multiplyScalar(newRadius);
    } else {
      zoomAnim = {
        targetDir: nextDir,
        targetRadius: newRadius,
      };
    }
  }

  // Desktop Mouse Wheel
  function onWheel(e) {
    e.preventDefault();
    const clampedDelta = THREE.MathUtils.clamp(e.deltaY, -180, 180);
    if (pan2dActive) {
      // Pure 2D optical zoom toward cursor (wheel up / negative deltaY => zoom IN!)
      const zoomMul = Math.exp(-clampedDelta * 0.0022);
      apply2DZoomAtPoint(e.clientX, e.clientY, zoomMul, false);
      return;
    }
    const zoomFactor = Math.exp(clampedDelta * 0.0022);
    applyAnchoredZoom(e.clientX, e.clientY, zoomFactor, false);
  }

  // Desktop Double-Click
  function onDoubleClick(e) {
    if (e.target !== domElement) return;
    if (pan2dActive) {
      apply2DZoomAtPoint(e.clientX, e.clientY, 1.6, false);
      return;
    }
    flyCloserAtScreenPoint(e.clientX, e.clientY);
  }

  function flyCloserAtScreenPoint(clientX, clientY) {
    const rect = domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    const hit = raycastMoonSphere(camera, ndcX, ndcY, _hitBefore);
    if (!hit) return;

    const curAlt = Math.max(minAlt, camera.position.length() - moonRadius);
    const targetAlt = Math.max(minAlt, curAlt * 0.36);
    flyToSurfacePoint(hit, {
      altitude: targetAlt,
      duration: 900,
    });
  }

  // --- NATIVE MOBILE TOUCH GESTURES (1-FINGER 1:1 ORBIT + INERTIA, 2-FINGER PINCH + MIDPOINT PAN, DOUBLE-TAP) ---
  function getTouchDist(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function applyTouchOrbitDelta(dxPx, dyPx, dtSec = 0) {
    if (Math.abs(dxPx) < 0.01 && Math.abs(dyPx) < 0.01) return;
    if (controls.target.lengthSq() > 1e-6) {
      controls.target.set(0, 0, 0);
    }
    const viewH = Math.max(240, domElement.clientHeight || window.innerHeight);
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const r = camera.position.length();
    const surfaceAlt = Math.max(minAlt, r - moonRadius);

    // Exact 1:1 screen-coupled surface tracking: close-up drags stay razor-precise;
    // far-out global drags feel effortless and balanced on phone screens!
    const visibleFrac = surfaceAlt / moonRadius;
    const baseRadPerPx = (2.0 * Math.tan(fovRad * 0.5)) / viewH;
    const radPerPx = THREE.MathUtils.clamp(baseRadPerPx * Math.min(visibleFrac * 0.92, 2.35), 0.000018, 0.0068);

    const dAz = -dxPx * radPerPx;
    const dPol = -dyPx * radPerPx;

    _offset.copy(camera.position).sub(controls.target);
    _spherical.setFromVector3(_offset);
    _spherical.theta += dAz;
    _spherical.phi = THREE.MathUtils.clamp(_spherical.phi + dPol, 0.06, Math.PI - 0.06);
    _offset.setFromSpherical(_spherical);
    camera.position.copy(controls.target).add(_offset);

    if (zoomAnim) {
      zoomAnim.targetDir.copy(camera.position).normalize();
    }

    // Track smooth inertial fling velocity (rad/s) for natural release glide
    if (dtSec > 0.002 && dtSec < 0.12) {
      const instAz = THREE.MathUtils.clamp(dAz / dtSec, -4.5, 4.5);
      const instPol = THREE.MathUtils.clamp(dPol / dtSec, -4.5, 4.5);
      touchVelAz = THREE.MathUtils.lerp(touchVelAz, instAz, 0.45);
      touchVelPol = THREE.MathUtils.lerp(touchVelPol, instPol, 0.45);
    }
  }

  function onTouchStart(e) {
    if (pan2dActive) {
      e.preventDefault();
      if (e.touches.length === 2) {
        isPinching = true;
        hadMultiTouch = true;
        panTouchDragging = false;
        lastPinchDist = Math.max(10, getTouchDist(e.touches[0], e.touches[1]));
        panLastPinchMid = {
          x: (e.touches[0].clientX + e.touches[1].clientX) * 0.5,
          y: (e.touches[0].clientY + e.touches[1].clientY) * 0.5,
        };
      } else if (e.touches.length === 1) {
        isPinching = false;
        hadMultiTouch = false;
        panTouchDragging = true;
        touchMoved = false;
        touchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        panLastTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
      return;
    }

    // Prevent browser gesture hijack on canvas
    e.preventDefault();
    activeFlight = null;
    touchVelAz = 0;
    touchVelPol = 0;

    if (e.touches.length >= 2) {
      isPinching = true;
      hadMultiTouch = true;
      touchOrbiting = false;
      zoomAnim = null;
      lastPinchDist = Math.max(12, getTouchDist(e.touches[0], e.touches[1]));
      lastPinchMid = {
        x: (e.touches[0].clientX + e.touches[1].clientX) * 0.5,
        y: (e.touches[0].clientY + e.touches[1].clientY) * 0.5,
      };
    } else if (e.touches.length === 1) {
      isPinching = false;
      hadMultiTouch = false;
      touchOrbiting = true;
      touchMoved = false;
      touchLastMoveMs = performance.now();
      touchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      touchLastPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }

  function onTouchMove(e) {
    if (pan2dActive) {
      e.preventDefault();
      const rect = domElement.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);

      if (e.touches.length === 2) {
        const dist = Math.max(10, getTouchDist(e.touches[0], e.touches[1]));
        const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;

        if (!isPinching) {
          isPinching = true;
          hadMultiTouch = true;
          panTouchDragging = false;
          lastPinchDist = dist;
          panLastPinchMid = { x: midX, y: midY };
          return;
        }

        // Simultaneous 2-finger pan + pinch-to-zoom in pure 2D!
        const mdx = midX - panLastPinchMid.x;
        const mdy = midY - panLastPinchMid.y;
        panLastPinchMid = { x: midX, y: midY };
        panCenterX = THREE.MathUtils.clamp(panCenterX - mdx / (w * panZoom), MIN_PAN_CENTER, MAX_PAN_CENTER);
        panCenterY = THREE.MathUtils.clamp(panCenterY - mdy / (h * panZoom), MIN_PAN_CENTER, MAX_PAN_CENTER);
        targetPanCenterX = panCenterX;
        targetPanCenterY = panCenterY;

        const zoomMul = THREE.MathUtils.clamp(dist / Math.max(10, lastPinchDist), 0.72, 1.38);
        lastPinchDist = dist;
        apply2DZoomAtPoint(midX, midY, zoomMul, true);
      } else if (e.touches.length === 1 && panTouchDragging) {
        const tx = e.touches[0].clientX;
        const ty = e.touches[0].clientY;
        const dx = tx - panLastTouch.x;
        const dy = ty - panLastTouch.y;
        panLastTouch = { x: tx, y: ty };
        if (Math.hypot(tx - touchStartPos.x, ty - touchStartPos.y) > 8) {
          touchMoved = true;
        }
        panCenterX = THREE.MathUtils.clamp(panCenterX - dx / (w * panZoom), MIN_PAN_CENTER, MAX_PAN_CENTER);
        panCenterY = THREE.MathUtils.clamp(panCenterY - dy / (h * panZoom), MIN_PAN_CENTER, MAX_PAN_CENTER);
        targetPanCenterX = panCenterX;
        targetPanCenterY = panCenterY;
        reapply2DFrame();
        notify2DFrameChange();
      }
      return;
    }

    e.preventDefault();
    const now = performance.now();

    if (e.touches.length >= 2) {
      const dist = Math.max(12, getTouchDist(e.touches[0], e.touches[1]));
      const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;

      if (!isPinching) {
        isPinching = true;
        hadMultiTouch = true;
        touchOrbiting = false;
        touchVelAz = 0;
        touchVelPol = 0;
        lastPinchDist = dist;
        lastPinchMid = { x: midX, y: midY };
        return;
      }

      // Gentle simultaneous 2-finger midpoint orbit + anchored pinch zoom!
      const mdx = midX - lastPinchMid.x;
      const mdy = midY - lastPinchMid.y;
      lastPinchMid = { x: midX, y: midY };
      if (Math.hypot(mdx, mdy) > 0.4) {
        applyTouchOrbitDelta(mdx * 0.85, mdy * 0.85, 0);
      }

      if (Math.abs(dist - lastPinchDist) > 0.6) {
        const ratio = lastPinchDist / dist;
        lastPinchDist = dist;
        const clampedRatio = THREE.MathUtils.clamp(Math.pow(ratio, 1.24), 0.72, 1.38);
        applyAnchoredZoom(midX, midY, clampedRatio, false);
      }
    } else if (e.touches.length === 1 && touchOrbiting) {
      const tx = e.touches[0].clientX;
      const ty = e.touches[0].clientY;
      const dx = tx - touchLastPos.x;
      const dy = ty - touchLastPos.y;
      const dtSec = (now - touchLastMoveMs) * 0.001;
      touchLastPos = { x: tx, y: ty };
      touchLastMoveMs = now;

      if (Math.hypot(tx - touchStartPos.x, ty - touchStartPos.y) > 8) {
        touchMoved = true;
      }
      applyTouchOrbitDelta(dx, dy, dtSec);
    }
  }

  function onTouchEnd(e) {
    if (pan2dActive) {
      if (e.touches.length < 2) {
        isPinching = false;
        lastPinchDist = 0;
      }
      if (e.touches.length === 1) {
        panTouchDragging = true;
        panLastTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        return;
      }
      panTouchDragging = false;
      if (e.touches.length === 0 && !touchMoved && !hadMultiTouch && e.changedTouches.length === 1) {
        const now = performance.now();
        const tx = e.changedTouches[0].clientX;
        const ty = e.changedTouches[0].clientY;
        const dt = now - lastTapTime;
        const dist = Math.hypot(tx - lastTapPos.x, ty - lastTapPos.y);
        if (dt > 40 && dt < 320 && dist < 38) {
          lastTapTime = 0;
          apply2DZoomAtPoint(tx, ty, 1.6, false);
        } else {
          lastTapTime = now;
          lastTapPos = { x: tx, y: ty };
        }
      }
      if (e.touches.length === 0) hadMultiTouch = false;
      return;
    }

    // Seamless 2-finger -> 1-finger handoff with ZERO camera jump!
    if (e.touches.length === 1) {
      isPinching = false;
      lastPinchDist = 0;
      touchOrbiting = true;
      touchVelAz = 0;
      touchVelPol = 0;
      touchLastMoveMs = performance.now();
      touchLastPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      return;
    }

    if (e.touches.length === 0) {
      const wasMulti = hadMultiTouch;
      isPinching = false;
      touchOrbiting = false;
      hadMultiTouch = false;
      lastPinchDist = 0;

      // Kill fling momentum if finger was held still right before release (> 90ms)
      if (performance.now() - touchLastMoveMs > 90) {
        touchVelAz = 0;
        touchVelPol = 0;
      }

      if (wasMulti) {
        lastTapTime = 0;
        return;
      }

      // Clean double-tap to zoom in directly on tapped lunar crater!
      if (!touchMoved && !activeFlight && e.changedTouches.length === 1) {
        const now = performance.now();
        const tx = e.changedTouches[0].clientX;
        const ty = e.changedTouches[0].clientY;
        const dt = now - lastTapTime;
        const dist = Math.hypot(tx - lastTapPos.x, ty - lastTapPos.y);

        if (dt > 40 && dt < 310 && dist < 40) {
          lastTapTime = 0;
          flyCloserAtScreenPoint(tx, ty);
        } else {
          lastTapTime = now;
          lastTapPos = { x: tx, y: ty };
        }
      }
    }
  }

  domElement.addEventListener('mousedown', onPanMouseDown);
  window.addEventListener('mousemove', onPanMouseMove);
  window.addEventListener('mouseup', onPanMouseUp);
  window.addEventListener('blur', onPanMouseUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('dblclick', onDoubleClick);
  domElement.addEventListener('touchstart', onTouchStart, { passive: false });
  domElement.addEventListener('touchmove', onTouchMove, { passive: false });
  domElement.addEventListener('touchend', onTouchEnd, { passive: true });
  domElement.addEventListener('touchcancel', onTouchEnd, { passive: true });

  // One-handed zoom step helper for mobile +/- buttons
  function zoomStep(factor) {
    const rect = domElement.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    if (pan2dActive) {
      apply2DZoomAtPoint(cx, cy, 1.0 / Math.max(0.1, factor), false);
      return;
    }
    applyAnchoredZoom(cx, cy, factor, false);
  }

  function flyToSurfacePoint(surfacePoint, options = {}) {
    const {
      altitude = 0.65,
      duration = 1500,
    } = options;

    zoomAnim = null;
    controls.autoRotate = false;

    const startPos = camera.position.clone();
    const startTarget = controls.target.clone();
    const startDir = startPos.clone().normalize();
    const startRadius = startPos.length();
    const endDir = surfacePoint.clone().normalize();
    const endRadius = moonRadius + Math.max(minAlt, altitude);

    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    const angularDist = Math.acos(dot);

    const baseMaxR = Math.max(startRadius, endRadius);
    const apexBoost = Math.min(4.2, angularDist * 1.75);
    const midApexRadius = Math.max(
      moonRadius + Math.min(2.0, Math.max(altitude * 2, angularDist * 2.5)),
      baseMaxR + apexBoost
    );

    let rotAxis = new THREE.Vector3().crossVectors(startDir, endDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: Math.max(850, duration + angularDist * 320),
      startDir,
      rotAxis,
      angularDist,
      startRadius,
      endRadius,
      midApexRadius,
      startTarget,
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function releaseTargetToCenter() {
    zoomAnim = null;
    const curAlt = camera.position.length() - moonRadius;
    if (curAlt < 1.2) {
      const dir = camera.position.clone().normalize();
      zoomAnim = {
        targetDir: dir,
        targetRadius: moonRadius + 2.4,
      };
    }
    controls.target.set(0, 0, 0);
  }

  function resetToGlobalOrbit(earthDir = null) {
    zoomAnim = null;
    controls.autoRotate = false;
    const curDir = camera.position.clone().normalize();
    const targetDir = earthDir && earthDir.lengthSq() > 0.01
      ? earthDir.clone().normalize()
      : new THREE.Vector3(0, 0, 1);
    const dot = THREE.MathUtils.clamp(curDir.dot(targetDir), -1, 1);
    const angularDist = Math.acos(dot);
    let rotAxis = new THREE.Vector3().crossVectors(curDir, targetDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    // Aspect-aware clean framing so the entire Moon sits centered with margin on both desktop & narrow portrait phones
    const aspect = Math.max(0.25, window.innerWidth / Math.max(1, window.innerHeight));
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const limTan = aspect < 1.0 ? tanHalfV * aspect : tanHalfV;
    const fillFrac = aspect < 1.0 ? 0.74 : 0.64;
    const targetR = moonRadius * Math.sqrt(1 + 1 / Math.pow(fillFrac * limTan, 2));

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: 1350,
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: targetR,
      midApexRadius: Math.max(camera.position.length(), targetR + 0.5),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function update(nowMs) {
    const dt = THREE.MathUtils.clamp((nowMs - lastUpdateMs) / 1000, 0.001, 0.05);
    lastUpdateMs = nowMs;

    // 1. Smooth 2D optical sensor-shift & zoom interpolation (active whenever shifted or in 2D Pan Mode!)
    if (pan2dActive) {
      const inX = (pressedArrows.right ? 1 : 0) - (pressedArrows.left ? 1 : 0);
      const inY = (pressedArrows.down ? 1 : 0) - (pressedArrows.up ? 1 : 0);
      const panSpeed = (0.42 * arrowSpeedMultiplier) / Math.max(0.5, panZoom);
      const accel2d = 1 - Math.exp(-dt * (inX || inY ? 10.0 : 7.5));
      panKeyVelX += (inX * panSpeed - panKeyVelX) * accel2d;
      panKeyVelY += (inY * panSpeed - panKeyVelY) * accel2d;

      if (Math.abs(panKeyVelX) > 1e-5 || Math.abs(panKeyVelY) > 1e-5) {
        targetPanCenterX = THREE.MathUtils.clamp(targetPanCenterX + panKeyVelX * dt, MIN_PAN_CENTER, MAX_PAN_CENTER);
        targetPanCenterY = THREE.MathUtils.clamp(targetPanCenterY + panKeyVelY * dt, MIN_PAN_CENTER, MAX_PAN_CENTER);
        panCenterX = targetPanCenterX;
        panCenterY = targetPanCenterY;
        notify2DFrameChange();
      }
    }

    const lerp2d = 1 - Math.exp(-dt * 15.0);
    const zoomDiff = Math.abs(targetPanZoom - panZoom);
    const cxDiff = Math.abs(targetPanCenterX - panCenterX);
    const cyDiff = Math.abs(targetPanCenterY - panCenterY);
    if (zoomDiff > 0.0002 || cxDiff > 0.00008 || cyDiff > 0.00008) {
      panZoom = zoomDiff < 0.0008 ? targetPanZoom : THREE.MathUtils.lerp(panZoom, targetPanZoom, lerp2d);
      panCenterX = cxDiff < 0.0003 ? targetPanCenterX : THREE.MathUtils.lerp(panCenterX, targetPanCenterX, lerp2d);
      panCenterY = cyDiff < 0.0003 ? targetPanCenterY : THREE.MathUtils.lerp(panCenterY, targetPanCenterY, lerp2d);
      reapply2DFrame();
      if (zoomDiff > 0.002) notify2DFrameChange();
    } else if (is2DShifted()) {
      reapply2DFrame();
    }

    // While in 2D Pan Mode, freeze 3D camera position & angle 100.000%!
    if (pan2dActive) {
      const camDistFromCenter = camera.position.length();
      const surfaceAltitude = Math.max(minAlt, camDistFromCenter - moonRadius);
      return {
        surfaceAltitude,
        altitudeKm: Math.max(0.05, (surfaceAltitude / moonRadius) * 1737.4),
        isFlying: false,
      };
    }

    if (activeFlight) {
      const f = activeFlight;
      const rawT = Math.min(1, (nowMs - f.startTime) / f.duration);
      const t = easeInOutQuint(rawT);

      _tmpQuat.setFromAxisAngle(f.rotAxis, f.angularDist * t);
      _tmpDir.copy(f.startDir).applyQuaternion(_tmpQuat).normalize();

      const linearR = THREE.MathUtils.lerp(f.startRadius, f.endRadius, easeOutQuart(rawT));
      const arcBump = Math.sin(rawT * Math.PI) * Math.max(0, f.midApexRadius - linearR);
      const currentR = Math.max(moonRadius + minAlt, linearR + arcBump * 0.55);

      camera.position.copy(_tmpDir).multiplyScalar(currentR);
      controls.target.lerpVectors(f.startTarget, f.endTarget, t);

      if (rawT >= 1) {
        activeFlight = null;
      }
    } else if (zoomAnim) {
      const curR = camera.position.length();
      const curDir = camera.position.clone().normalize();
      const zLerp = 1 - Math.exp(-dt * (isPinching ? 24.0 : 14.5));
      const nextR = THREE.MathUtils.lerp(curR, zoomAnim.targetRadius, zLerp);
      const nextDir = curDir.lerp(zoomAnim.targetDir, zLerp).normalize();

      camera.position.copy(nextDir).multiplyScalar(Math.max(moonRadius + minAlt, nextR));

      if (
        Math.abs(nextR - zoomAnim.targetRadius) < 0.000015 &&
        nextDir.distanceTo(zoomAnim.targetDir) < 0.000008
      ) {
        camera.position.copy(zoomAnim.targetDir).multiplyScalar(zoomAnim.targetRadius);
        zoomAnim = null;
      }
    }

    // Smooth native mobile touch fling inertia (glides & settles like iOS/Android Google Earth!)
    if (!activeFlight && !touchOrbiting && !isPinching && (Math.abs(touchVelAz) > 1e-4 || Math.abs(touchVelPol) > 1e-4)) {
      _offset.copy(camera.position).sub(controls.target);
      _spherical.setFromVector3(_offset);
      _spherical.theta += touchVelAz * dt;
      _spherical.phi = THREE.MathUtils.clamp(_spherical.phi + touchVelPol * dt, 0.06, Math.PI - 0.06);
      _offset.setFromSpherical(_spherical);
      camera.position.copy(controls.target).add(_offset);
      const decay = Math.exp(-dt * 5.8);
      touchVelAz *= decay;
      touchVelPol *= decay;
      if (Math.abs(touchVelAz) < 1e-4) touchVelAz = 0;
      if (Math.abs(touchVelPol) < 1e-4) touchVelPol = 0;
    }

    const camDistFromCenter = camera.position.length();
    const surfaceAltitude = Math.max(minAlt, camDistFromCenter - moonRadius);

    controls.minDistance = moonRadius + minAlt;
    controls.maxDistance = moonRadius + MAX_ALT;

    // Physically exact 1:1 screen-space angular pan calibration (weighted heavier all the way down to 76m altitude!)
    const closeBlend = THREE.MathUtils.clamp(surfaceAltitude / 1.5, 0, 1);
    const touchBoost = isTouchDevice() ? 1.35 : 1.0;
    const weightFactor = THREE.MathUtils.lerp(0.42, 0.95, closeBlend) * touchBoost;
    const exact1to1Speed = (0.1616 / (Math.PI * 2)) * surfaceAltitude;
    controls.rotateSpeed = THREE.MathUtils.clamp(exact1to1Speed * weightFactor, 0.0000025, 0.68);

    // Smooth inertial Arrow-Key spherical orbit animation (scaled by surface altitude & user speed setting!)
    const inAz = (pressedArrows.right ? 1 : 0) - (pressedArrows.left ? 1 : 0);
    const inPol = (pressedArrows.down ? 1 : 0) - (pressedArrows.up ? 1 : 0);
    const baseKeySpeed = THREE.MathUtils.clamp(surfaceAltitude * 0.145, 0.00012, 1.15);
    const maxKeySpeed = baseKeySpeed * arrowSpeedMultiplier;
    const targetAz = inAz * maxKeySpeed;
    const targetPol = inPol * maxKeySpeed * 0.85;
    const accel = 1 - Math.exp(-dt * (inAz || inPol ? 9.5 : 6.2));
    keyVelAz += (targetAz - keyVelAz) * accel;
    keyVelPol += (targetPol - keyVelPol) * accel;

    if (!activeFlight && (Math.abs(keyVelAz) > 1e-6 || Math.abs(keyVelPol) > 1e-6)) {
      _offset.copy(camera.position).sub(controls.target);
      _spherical.setFromVector3(_offset);
      _spherical.theta += keyVelAz * dt;
      _spherical.phi = THREE.MathUtils.clamp(_spherical.phi + keyVelPol * dt, 0.06, Math.PI - 0.06);
      _offset.setFromSpherical(_spherical);
      camera.position.copy(controls.target).add(_offset);
    }

    controls.dampingFactor = THREE.MathUtils.lerp(0.045, 0.068, closeBlend);

    controls.update();

    const afterLen = camera.position.length();
    const minFloor = moonRadius + minAlt;
    if (afterLen < minFloor) {
      camera.position.multiplyScalar(minFloor / afterLen);
    }

    return {
      surfaceAltitude,
      altitudeKm: Math.max(0.05, (surfaceAltitude / moonRadius) * 1737.4),
      isFlying: Boolean(activeFlight),
    };
  }

  function setArrowInput(dir, active) {
    if (!(dir in pressedArrows)) return;
    pressedArrows[dir] = Boolean(active);
    if (active) {
      activeFlight = null;
      zoomAnim = null;
      if (controls.target.lengthSq() > 1e-6) controls.target.set(0, 0, 0);
    }
  }

  function setArrowSpeedMultiplier(mult) {
    arrowSpeedMultiplier = THREE.MathUtils.clamp(Number(mult) || 1.0, 0.2, 4.0);
  }

  function setUltraZoomEnabled(enabled) {
    minAlt = enabled ? 0.00052 : 0.002; // ~180m altitude (exact 1:1 native LROC NAC sensor limit) vs ~700m standard
  }

  function setOn2DFrameChange(cb) {
    on2DFrameChangeCb = typeof cb === 'function' ? cb : null;
  }

  return {
    flyToSurfacePoint,
    releaseTargetToCenter,
    resetToGlobalOrbit,
    zoomStep,
    setArrowInput,
    setArrowSpeedMultiplier,
    setUltraZoomEnabled,
    set2DPanMode,
    is2DPanMode: () => pan2dActive,
    reset2DFrame,
    reapply2DFrame,
    get2DViewRect,
    is2DShifted,
    setOn2DFrameChange,
    getArrowSpeedMultiplier: () => arrowSpeedMultiplier,
    update,
    isFlying: () => Boolean(activeFlight),
  };
}
