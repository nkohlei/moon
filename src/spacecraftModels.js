import * as THREE from 'three';

// Shared high-fidelity PBR materials for lunar spacecraft hardware
function createSharedMaterials() {
  // Crinkled Gold Kapton MLI thermal foil (procedural normal/bump canvas for authentic foil glint)
  const foilCanvas = document.createElement('canvas');
  foilCanvas.width = 128;
  foilCanvas.height = 128;
  const fCtx = foilCanvas.getContext('2d');
  fCtx.fillStyle = '#c89228';
  fCtx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const s = 3 + Math.random() * 10;
    const b = 155 + Math.floor(Math.random() * 95);
    fCtx.fillStyle = `rgb(${b}, ${Math.floor(b * 0.72)}, ${Math.floor(b * 0.2)})`;
    fCtx.beginPath();
    fCtx.moveTo(x, y);
    fCtx.lineTo(x + s, y + (Math.random() - 0.5) * s);
    fCtx.lineTo(x + s * 0.4, y + s);
    fCtx.closePath();
    fCtx.fill();
  }
  const foilTex = new THREE.CanvasTexture(foilCanvas);
  foilTex.colorSpace = THREE.SRGBColorSpace;
  foilTex.wrapS = foilTex.wrapT = THREE.RepeatWrapping;

  // Photovoltaic solar cell grid texture
  const solarCanvas = document.createElement('canvas');
  solarCanvas.width = 128;
  solarCanvas.height = 128;
  const sCtx = solarCanvas.getContext('2d');
  sCtx.fillStyle = '#0d224a';
  sCtx.fillRect(0, 0, 128, 128);
  sCtx.strokeStyle = 'rgba(130, 185, 255, 0.45)';
  sCtx.lineWidth = 1.5;
  for (let i = 0; i <= 128; i += 16) {
    sCtx.beginPath();
    sCtx.moveTo(i, 0);
    sCtx.lineTo(i, 128);
    sCtx.stroke();
    sCtx.beginPath();
    sCtx.moveTo(0, i);
    sCtx.lineTo(128, i);
    sCtx.stroke();
  }
  const solarTex = new THREE.CanvasTexture(solarCanvas);
  solarTex.colorSpace = THREE.SRGBColorSpace;

  // Ground contact shadow texture
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 64;
  shadowCanvas.height = 64;
  const shCtx = shadowCanvas.getContext('2d');
  const shGrad = shCtx.createRadialGradient(32, 32, 2, 32, 32, 32);
  shGrad.addColorStop(0.0, 'rgba(0,0,0,0.85)');
  shGrad.addColorStop(0.5, 'rgba(0,0,0,0.45)');
  shGrad.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  shCtx.fillStyle = shGrad;
  shCtx.fillRect(0, 0, 64, 64);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);

  return {
    goldFoil: new THREE.MeshStandardMaterial({
      map: foilTex,
      color: 0xf4bd46,
      metalness: 0.88,
      roughness: 0.28,
      emissive: 0x3a2400,
      emissiveIntensity: 0.22,
    }),
    silverFoil: new THREE.MeshStandardMaterial({
      color: 0xdce2ea,
      metalness: 0.85,
      roughness: 0.25,
    }),
    titanium: new THREE.MeshStandardMaterial({
      color: 0x8e99a6,
      metalness: 0.78,
      roughness: 0.36,
    }),
    darkMetal: new THREE.MeshStandardMaterial({
      color: 0x262c34,
      metalness: 0.72,
      roughness: 0.45,
    }),
    whiteThermal: new THREE.MeshStandardMaterial({
      color: 0xeff2f6,
      metalness: 0.15,
      roughness: 0.55,
    }),
    solarPanel: new THREE.MeshStandardMaterial({
      map: solarTex,
      color: 0x26529c,
      metalness: 0.55,
      roughness: 0.18,
      emissive: 0x061530,
      emissiveIntensity: 0.35,
    }),
    accentRed: new THREE.MeshStandardMaterial({
      color: 0xd93025,
      metalness: 0.25,
      roughness: 0.5,
    }),
    accentBlue: new THREE.MeshStandardMaterial({
      color: 0x1d4ed8,
      metalness: 0.25,
      roughness: 0.5,
    }),
    contactShadow: new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  };
}

let cachedMats = null;
function getMats() {
  if (!cachedMats) cachedMats = createSharedMaterials();
  return cachedMats;
}

function addContactShadow(group, radius = 0.75) {
  const m = getMats();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2.2, radius * 2.2), m.contactShadow);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.008;
  group.add(plane);
}

// 1. APOLLO LUNAR MODULE (Descent Stage + Splayed Legs + ALSEP + Flag + optional LRV Rover)
function buildApolloLM(includeLRV = false, isApollo12 = false) {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.95);

  // Octagonal Gold-Kapton Descent Stage Body
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.48, 0.34, 8), m.goldFoil);
  body.position.y = 0.42;
  g.add(body);

  // Upper Equipment Deck Plate + Blast Deflector (since ascent stage lifted off!)
  const topDeck = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.46, 0.04, 8), m.darkMetal);
  topDeck.position.y = 0.60;
  g.add(topDeck);

  // Central Ascent Engine Interstage Ring
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.08, 12), m.silverFoil);
  ring.position.y = 0.64;
  g.add(ring);

  // Descent Engine Bell underneath
  const nozzle = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.22, 12, 1, true), m.darkMetal);
  nozzle.position.y = 0.17;
  g.add(nozzle);

  // 4 Splayed Landing Legs + Circular Footpads + Diagonal Struts
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const legGroup = new THREE.Group();
    legGroup.rotation.y = ang;

    // Primary telescoping strut
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.02, 0.68, 6), m.goldFoil);
    strut.position.set(0.56, 0.27, 0);
    strut.rotation.z = 0.56;
    legGroup.add(strut);

    // Secondary horizontal brace
    const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 6), m.titanium);
    brace.position.set(0.44, 0.24, 0);
    brace.rotation.z = Math.PI / 2 - 0.12;
    legGroup.add(brace);

    // Circular dish footpad resting on lunar regolith
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.03, 12), m.goldFoil);
    pad.position.set(0.74, 0.015, 0);
    legGroup.add(pad);

    // Egress ladder on forward leg
    if (i === 0) {
      const ladder = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.48, 0.10), m.silverFoil);
      ladder.position.set(0.58, 0.27, 0);
      ladder.rotation.z = 0.56;
      legGroup.add(ladder);
    }

    g.add(legGroup);
  }

  // Deployed US Flag on telescoping rod nearby
  const flagGroup = new THREE.Group();
  flagGroup.position.set(-1.05, 0, 0.55);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.55, 6), m.silverFoil);
  pole.position.y = 0.275;
  flagGroup.add(pole);
  const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.30, 6), m.silverFoil);
  crossbar.rotation.z = Math.PI / 2;
  crossbar.position.set(0.15, 0.53, 0);
  flagGroup.add(crossbar);
  const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.012), m.accentRed);
  cloth.position.set(0.15, 0.45, 0);
  flagGroup.add(cloth);
  const canton = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.016), m.accentBlue);
  canton.position.set(0.07, 0.49, 0);
  flagGroup.add(canton);
  g.add(flagGroup);

  // ALSEP Scientific Station nearby
  const alsep = new THREE.Group();
  alsep.position.set(1.15, 0, -0.75);
  const alsepBase = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.20), m.goldFoil);
  alsepBase.position.y = 0.06;
  alsep.add(alsepBase);
  const alsepMast = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.34, 6), m.silverFoil);
  alsepMast.position.y = 0.24;
  alsep.add(alsepMast);
  g.add(alsep);

  // Apollo 15, 16, 17: Parked Lunar Roving Vehicle (LRV)
  if (includeLRV) {
    const lrv = new THREE.Group();
    lrv.position.set(1.55, 0, 0.95);
    lrv.rotation.y = -0.6;
    addContactShadow(lrv, 0.45);

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.08, 0.34), m.goldFoil);
    chassis.position.y = 0.14;
    lrv.add(chassis);

    // 4 wire-mesh wheels
    const wheelGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.06, 10);
    wheelGeo.rotateX(Math.PI / 2);
    const wheelOffsets = [
      [-0.20, 0.09, 0.19],
      [0.20, 0.09, 0.19],
      [-0.20, 0.09, -0.19],
      [0.20, 0.09, -0.19],
    ];
    wheelOffsets.forEach(([wx, wy, wz]) => {
      const w = new THREE.Mesh(wheelGeo, m.titanium);
      w.position.set(wx, wy, wz);
      lrv.add(w);
    });

    // Twin folded seats
    const seat1 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 0.11), m.whiteThermal);
    seat1.position.set(-0.02, 0.24, 0.08);
    lrv.add(seat1);
    const seat2 = seat1.clone();
    seat2.position.z = -0.08;
    lrv.add(seat2);

    // Iconic umbrella High-Gain Dish Antenna
    const dishPole = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.26, 6), m.silverFoil);
    dishPole.position.set(0.18, 0.28, 0.06);
    lrv.add(dishPole);
    const dish = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.08, 12, 1, true), m.silverFoil);
    dish.position.set(0.18, 0.42, 0.06);
    dish.rotation.x = Math.PI + 0.35;
    lrv.add(dish);

    g.add(lrv);
  }

  // Apollo 12 bonus: Miniature Surveyor 3 Probe nearby!
  if (isApollo12) {
    const surv = new THREE.Group();
    surv.position.set(1.65, 0, 1.15);
    const sCore = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.22, 6), m.whiteThermal);
    sCore.position.y = 0.22;
    surv.add(sCore);
    const sMast = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.42, 6), m.titanium);
    sMast.position.y = 0.42;
    surv.add(sMast);
    const sPanel = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.02, 0.18), m.solarPanel);
    sPanel.position.set(0, 0.62, 0);
    sPanel.rotation.z = 0.3;
    surv.add(sPanel);
    g.add(surv);
  }

  return g;
}

// 2. LUNA 2 IMPACTOR (Fresh Impact Rim + Metallic Soviet Sphere Pennant)
function buildLunaImpactor() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.7);

  // Small crater rim torus
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.42, 0.065, 8, 20),
    new THREE.MeshStandardMaterial({ color: 0x6f6e6b, roughness: 0.96, metalness: 0.02 })
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.03;
  g.add(rim);

  // Iconic Soviet metallic sphere fragment & protruding rod antennas
  const sphere = new THREE.Mesh(new THREE.IcosahedronGeometry(0.20, 1), m.silverFoil);
  sphere.position.set(0.05, 0.15, 0);
  g.add(sphere);

  for (let i = 0; i < 4; i++) {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.006, 0.55, 5), m.titanium);
    rod.position.set(0.05, 0.28, 0);
    rod.rotation.z = 0.45 + i * 0.2;
    rod.rotation.y = (i * Math.PI) / 2;
    g.add(rod);
  }
  return g;
}

// 3. LUNA 9 PETAL LANDER (Spherical Capsule + 4 Opened Stabilizing Petals + Whip Antennas)
function buildLunaPetal() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.65);

  const core = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 14), m.silverFoil);
  core.position.y = 0.24;
  g.add(core);

  const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 0.10, 12), m.darkMetal);
  topCap.position.y = 0.46;
  g.add(topCap);

  // 4 opened flower petals
  for (let i = 0; i < 4; i++) {
    const pGroup = new THREE.Group();
    pGroup.rotation.y = (i * Math.PI) / 2;
    const petal = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.025, 0.18), m.whiteThermal);
    petal.position.set(0.32, 0.12, 0);
    petal.rotation.z = -0.35;
    pGroup.add(petal);

    const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.52, 5), m.titanium);
    whip.position.set(0.16, 0.58, 0);
    whip.rotation.z = -0.25;
    pGroup.add(whip);

    g.add(pGroup);
  }
  return g;
}

// 4. LUNA 17 + LUNOKHOD 1 (Descent Stage + Ramp + Iconic 8-Wheeled Bathtub Rover)
function buildLunokhod() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.9);

  // Luna 17 Descent Stage Platform
  const stage = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.24, 12), m.silverFoil);
  stage.position.set(-0.65, 0.22, 0);
  g.add(stage);

  // Fuel tanks around descent stage
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const tank = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 10), m.goldFoil);
    tank.position.set(-0.65 + Math.cos(a) * 0.45, 0.18, Math.sin(a) * 0.45);
    g.add(tank);
  }

  // Deployed rover ramp
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.025, 0.34), m.titanium);
  ramp.position.set(-0.08, 0.12, 0);
  ramp.rotation.z = -0.36;
  g.add(ramp);

  // Iconic Lunokhod 1 8-Wheeled Rover rolled off the ramp
  const rover = new THREE.Group();
  rover.position.set(0.85, 0, 0.25);
  rover.rotation.y = 0.25;
  addContactShadow(rover, 0.55);

  // Pressurized circular bathtub hull
  const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.26, 0.26, 16), m.silverFoil);
  tub.position.y = 0.26;
  rover.add(tub);

  // Open circular lid lined with solar cells
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.30, 0.03, 16), m.solarPanel);
  lid.position.set(-0.22, 0.52, 0);
  lid.rotation.z = 1.05;
  rover.add(lid);

  // Conical high-gain spiral antenna
  const coneAnt = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.26, 10), m.goldFoil);
  coneAnt.position.set(0.16, 0.52, 0.12);
  coneAnt.rotation.z = -0.4;
  rover.add(coneAnt);

  // 8 iconic spoked wheels (4 per side)
  const wGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.055, 10);
  wGeo.rotateX(Math.PI / 2);
  for (let side of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      const w = new THREE.Mesh(wGeo, m.titanium);
      w.position.set(-0.27 + k * 0.18, 0.095, side * 0.28);
      rover.add(w);
    }
  }
  g.add(rover);
  return g;
}

// 5. CHANG'E 4 + YUTU-2 ROVER
function buildChangeLander() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.85);

  // Boxy gold-foil lander bus
  const bus = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.44, 0.56), m.goldFoil);
  bus.position.y = 0.42;
  g.add(bus);

  // 2 wide blue solar wings
  for (let s of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.02, 0.28), m.solarPanel);
    wing.position.set(s * 0.58, 0.48, 0);
    wing.rotation.z = s * 0.12;
    g.add(wing);
  }

  // 4 landing legs
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.018, 0.44, 6), m.titanium);
    leg.position.set(Math.cos(a) * 0.42, 0.2, Math.sin(a) * 0.42);
    leg.rotation.z = -Math.cos(a) * 0.42;
    leg.rotation.x = Math.sin(a) * 0.42;
    g.add(leg);
  }

  // High-gain Queqiao relay dish
  const dish = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.07, 14, 1, true), m.whiteThermal);
  dish.position.set(0, 0.72, 0);
  dish.rotation.x = Math.PI + 0.25;
  g.add(dish);

  // Yutu-2 6-Wheeled Rover deployed nearby
  const yutu = new THREE.Group();
  yutu.position.set(1.15, 0, -0.55);
  yutu.rotation.y = 0.7;
  addContactShadow(yutu, 0.42);

  const yBody = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.20, 0.26), m.goldFoil);
  yBody.position.y = 0.20;
  yutu.add(yBody);

  for (let s of [-1, 1]) {
    const yWing = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.015, 0.18), m.solarPanel);
    yWing.position.set(0, 0.28, s * 0.24);
    yWing.rotation.x = s * 0.2;
    yutu.add(yWing);
  }

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.28, 6), m.whiteThermal);
  mast.position.set(0.08, 0.42, 0);
  yutu.add(mast);
  const camHead = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.14), m.silverFoil);
  camHead.position.set(0.08, 0.56, 0);
  yutu.add(camHead);

  const yWheel = new THREE.CylinderGeometry(0.06, 0.06, 0.04, 8);
  yWheel.rotateX(Math.PI / 2);
  for (let s of [-1, 1]) {
    for (let k = -1; k <= 1; k++) {
      const w = new THREE.Mesh(yWheel, m.titanium);
      w.position.set(k * 0.14, 0.06, s * 0.16);
      yutu.add(w);
    }
  }
  g.add(yutu);
  return g;
}

// 6. CHANDRAYAAN-3 (Vikram Lander + Pragyan Rover)
function buildVikramLander() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.85);

  // Vikram tapered gold-foil & solar-paneled hull
  const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.48, 0.46, 6), m.goldFoil);
  hull.position.y = 0.42;
  g.add(hull);

  // Side solar panel arrays wrapped around Vikram
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.34, 0.025), m.solarPanel);
    sp.position.set(Math.sin(a) * 0.43, 0.42, Math.cos(a) * 0.43);
    sp.rotation.y = a;
    g.add(sp);
  }

  // 4 sturdy splayed legs + pads
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.018, 0.46, 6), m.silverFoil);
    leg.position.set(Math.cos(a) * 0.44, 0.2, Math.sin(a) * 0.44);
    leg.rotation.z = -Math.cos(a) * 0.48;
    leg.rotation.x = Math.sin(a) * 0.48;
    g.add(leg);
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.025, 10), m.darkMetal);
    pad.position.set(Math.cos(a) * 0.56, 0.015, Math.sin(a) * 0.56);
    g.add(pad);
  }

  // Deployed ramp + Pragyan 6-wheeled rover
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.02, 0.24), m.silverFoil);
  ramp.position.set(0.55, 0.14, 0);
  ramp.rotation.z = -0.52;
  g.add(ramp);

  const pragyan = new THREE.Group();
  pragyan.position.set(1.22, 0, 0.18);
  pragyan.rotation.y = -0.3;
  addContactShadow(pragyan, 0.34);

  const pBody = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.22), m.goldFoil);
  pBody.position.y = 0.14;
  pragyan.add(pBody);

  // Signature tilted solar panel on Pragyan
  const pSolar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.02), m.solarPanel);
  pSolar.position.set(0, 0.28, -0.06);
  pSolar.rotation.x = -0.45;
  pragyan.add(pSolar);

  const pwGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.032, 8);
  pwGeo.rotateX(Math.PI / 2);
  for (let s of [-1, 1]) {
    for (let k = -1; k <= 1; k++) {
      const w = new THREE.Mesh(pwGeo, m.titanium);
      w.position.set(k * 0.11, 0.048, s * 0.13);
      pragyan.add(w);
    }
  }
  g.add(pragyan);
  return g;
}

// 7. JAXA SLIM ("Moon Sniper" — authentically tilted nose-down as photographed by LEV-2!)
function buildSlimLander() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.72);

  const bodyGroup = new THREE.Group();
  // SLIM famously rested pitched nose-down at ~115 degrees with thrusters angled skyward!
  bodyGroup.position.set(0, 0.30, 0);
  bodyGroup.rotation.z = -1.78;

  const hull = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.62, 0.42), m.goldFoil);
  bodyGroup.add(hull);

  // Curved thin-film solar panel sheet on the top face
  const solar = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.025), m.solarPanel);
  solar.position.set(0, 0, 0.22);
  bodyGroup.add(solar);

  // Dual ceramic main engine nozzles (visible pointing upward after nose-down tip!)
  for (let s of [-0.11, 0.11]) {
    const bell = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 10, 1, true), m.darkMetal);
    bell.position.set(s, -0.38, 0);
    bell.rotation.x = Math.PI;
    bodyGroup.add(bell);
  }
  g.add(bodyGroup);

  // Tiny baseball-sized SORA-Q (LEV-2) rover nearby!
  const sora = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 10), m.silverFoil);
  sora.position.set(0.85, 0.06, 0.35);
  g.add(sora);

  return g;
}

// 8. ODYSSEUS (Intuitive Machines IM-1 Nova-C — tall hexagonal lander leaning ~30° on a snapped leg)
function buildNovaCLander() {
  const m = getMats();
  const g = new THREE.Group();
  addContactShadow(g, 0.85);

  const lander = new THREE.Group();
  lander.position.set(0, 0.32, 0);
  // Real IM-1 Odysseus leaned sharply onto its side after skidding on touchdown
  lander.rotation.z = -0.95;

  const hexBody = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.30, 0.88, 6), m.whiteThermal);
  lander.add(hexBody);

  // Gold foil engine bay skirt
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.33, 0.22, 6), m.goldFoil);
  skirt.position.y = -0.36;
  lander.add(skirt);

  // Body-mounted side solar panels
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.56, 0.02), m.solarPanel);
    panel.position.set(Math.sin(a) * 0.28, 0.08, Math.cos(a) * 0.28);
    panel.rotation.y = a;
    lander.add(panel);
  }

  // 6 carbon-composite landing legs
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.014, 0.42, 6), m.darkMetal);
    leg.position.set(Math.cos(a) * 0.34, -0.52, Math.sin(a) * 0.34);
    leg.rotation.z = -Math.cos(a) * 0.35;
    leg.rotation.x = Math.sin(a) * 0.35;
    lander.add(leg);
  }

  g.add(lander);
  return g;
}

// Create a razor-sharp tactical orbital reticle ring on the lunar surface around the spacecraft
function buildTacticalReticle(category) {
  const ringGroup = new THREE.Group();

  const accentHex =
    category === 'apollo' ? 0xff5500 :
    category === 'soviet' ? 0xff2a3c :
    0x00e5ff;

  // Outer dashed/segmented tactical ring
  const innerR = 0.055;
  const outerR = 0.068;
  const segCount = 4;
  const ringMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });

  for (let i = 0; i < segCount; i++) {
    const startA = (i * Math.PI) / 2 + 0.16;
    const lenA = Math.PI / 2 - 0.32;
    const arc = new THREE.Mesh(new THREE.RingGeometry(innerR, outerR, 14, 1, startA, lenA), ringMat);
    arc.rotation.x = -Math.PI / 2;
    arc.position.y = 0.004;
    ringGroup.add(arc);
  }

  // 4 cardinal micro-ticks pointing inward toward the spacecraft
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.018, 0.006), ringMat);
    tick.rotation.x = -Math.PI / 2;
    tick.rotation.z = -a;
    tick.position.set(Math.cos(a) * (outerR + 0.014), 0.004, Math.sin(a) * (outerR + 0.014));
    ringGroup.add(tick);
  }

  // Subtle vertical telemetry laser hair (ultra-thin, fades out on close zoom)
  const hairMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const hair = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.14, 5), hairMat);
  hair.position.y = 0.07;
  ringGroup.add(hair);

  ringGroup.userData = { ringMat, hairMat, accentHex };
  return ringGroup;
}

export function createSpacecraftForSite(site) {
  let craft;
  switch (site.craftClass) {
    case 'apollo-lm':
      craft = buildApolloLM(false, site.id === 'apollo-12');
      break;
    case 'apollo-lrv':
      craft = buildApolloLM(true, false);
      break;
    case 'luna-impactor':
      craft = buildLunaImpactor();
      break;
    case 'luna-petal':
      craft = buildLunaPetal();
      break;
    case 'lunokhod':
      craft = buildLunokhod();
      break;
    case 'change-lander':
      craft = buildChangeLander();
      break;
    case 'vikram-lander':
      craft = buildVikramLander();
      break;
    case 'slim-lander':
      craft = buildSlimLander();
      break;
    case 'novac-lander':
      craft = buildNovaCLander();
      break;
    default:
      craft = buildApolloLM(false, false);
  }

  // Base hero scale at close inspection (~0.018 world units)
  craft.scale.setScalar(0.018);
  craft.userData.isSpacecraft = true;

  // Tag all child meshes for raycast clicking
  craft.traverse((child) => {
    if (child.isMesh) {
      child.userData.site = site;
    }
  });

  const reticle = buildTacticalReticle(site.category);

  // Invisible hit-sphere for easy clicking from orbit
  const hitSphere = new THREE.Mesh(
    new THREE.SphereGeometry(0.095, 10, 10),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitSphere.userData.site = site;

  const wrapper = new THREE.Group();
  wrapper.add(craft);
  wrapper.add(reticle);
  wrapper.add(hitSphere);
  wrapper.userData = {
    site,
    craft,
    reticle,
    hitSphere,
  };

  return wrapper;
}
