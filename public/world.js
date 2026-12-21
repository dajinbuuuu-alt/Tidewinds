// Tidewinds 3D world. A small Three.js scene with three islands (Forest Isle, Twinrock in the
// middle and Stonehaven), low-poly buildings that appear when they are built, villagers, trees,
// mountains, water and a free orbit/pan/zoom camera.
// The bundled Three.js build lives in ./vendor/three-bundle.js (MIT licence, see vendor/THREE-LICENSE.txt).

import { THREE, OrbitControls, CSS2DRenderer, CSS2DObject } from './vendor/three-bundle.js';

const ISLAND_RADIUS = 11.6;
const ISLAND_X = { qwen: -36, middle: 0, dolphin: 36 };
const PLAZA_Z = 3.3;

const BUILDING_SLOTS = [
  { x: -6.2, z: 5.7, rot: 0 },
  { x: -1.3, z: 5.7, rot: 0 },
  { x: 7.7, z: 1.6, rot: Math.PI / 2 },
  { x: 3.9, z: 5.7, rot: 0 },
  { x: -7.7, z: 1.6, rot: -Math.PI / 2 },
  { x: -3.9, z: 5.7, rot: 0 },
  { x: 1.3, z: 5.7, rot: 0 },
  { x: 4.3, z: 1.6, rot: 0 },
  { x: 7.7, z: 4.0, rot: Math.PI / 2 },
  { x: 6.3, z: 5.7, rot: 0 },
  { x: -7.7, z: 4.0, rot: -Math.PI / 2 },
  { x: -4.3, z: 1.6, rot: 0 },
  { x: 7.7, z: -0.9, rot: Math.PI / 2 },
  { x: -7.7, z: -0.9, rot: -Math.PI / 2 },
];

const VIEWS = {
  overview: { pos: [0, 35, 97], target: [0, 2.4, -2] },
  qwen: { pos: [-36, 13.5, 27], target: [-36, 3.4, 0] },
  middle: { pos: [0, 12.5, 26], target: [0, 2.8, 0] },
  dolphin: { pos: [36, 14.5, 28.5], target: [36, 4.2, -0.5] },
};

// ---------- Math helpers ----------

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smooth(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function gauss(x, z, cx, cz, amp, sigma) {
  const dx = x - cx;
  const dz = z - cz;
  return amp * Math.exp(-(dx * dx + dz * dz) / (2 * sigma * sigma));
}

function edgeWobble(id, theta) {
  const seed = id === 'qwen' ? 0.4 : id === 'middle' ? 4.4 : 2.1;
  return 1 + 0.055 * Math.sin(3 * theta + seed) + 0.03 * Math.sin(5 * theta + seed * 2.3);
}

// Height of the island ground at local (x, z), relative to the island group origin.
export function terrainHeight(id, x, z) {
  const r = Math.sqrt(x * x + z * z) / ISLAND_RADIUS;
  let base;
  if (r <= 0.82) base = 1.15 - 0.32 * r * r;
  else if (r <= 0.93) base = lerp(0.935, 0.22, smooth(0.82, 0.93, r));
  else base = lerp(0.22, -1.1, smooth(0.93, 1.0, clamp(r, 0, 1.08)));
  const mask = smooth(0.97, 0.70, r);
  let hills;
  if (id === 'qwen') {
    hills = gauss(x, z, -2.8, -4.3, 2.8, 3.4)
      + gauss(x, z, 3.1, -3.5, 2.0, 3.0)
      + gauss(x, z, 0.3, -5.6, 1.8, 2.6)
      + gauss(x, z, -5.6, -1.6, 1.0, 2.1);
  } else if (id === 'middle') {
    // A low, mixed island: enough hills for wood and open rock for stone.
    hills = gauss(x, z, -2.8, -3.6, 2.4, 3.0)
      + gauss(x, z, 2.9, -3.2, 2.1, 2.7)
      + gauss(x, z, 0.2, -5.4, 1.6, 2.2)
      + gauss(x, z, 5.6, -0.8, 1.4, 1.9)
      + gauss(x, z, -5.4, -0.4, 1.3, 1.8);
  } else {
    hills = gauss(x, z, -3.4, -4.0, 6.1, 1.75)
      + gauss(x, z, 2.3, -3.6, 5.2, 1.55)
      + gauss(x, z, 0.4, -6.0, 4.3, 1.35)
      + gauss(x, z, -1.4, -5.0, 2.9, 1.2)
      + gauss(x, z, 3.9, -4.7, 2.7, 1.25)
      + gauss(x, z, 5.7, -1.5, 2.3, 1.6)
      + gauss(x, z, -5.8, -1.0, 1.8, 1.6);
  }
  return base + hills * mask;
}

// Highest point of each island, used to float the labels above the hills.
function peakHeight(id) {
  let max = 0;
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 24; j++) {
      const x = -ISLAND_RADIUS + (i / 23) * ISLAND_RADIUS * 2;
      const z = -ISLAND_RADIUS + (j / 23) * ISLAND_RADIUS * 2;
      if (Math.sqrt(x * x + z * z) > ISLAND_RADIUS) continue;
      max = Math.max(max, terrainHeight(id, x, z));
    }
  }
  return max;
}

// ---------- Terrain mesh ----------

function terrainColor(id, x, z, h) {
  const r = Math.sqrt(x * x + z * z) / ISLAND_RADIUS;
  const grain = Math.sin(x * 2.17 + z * 1.31) * 0.5 + Math.sin(x * 0.73 - z * 1.79) * 0.5;
  const c = new THREE.Color();
  const sand = new THREE.Color().setHex(0xe7c98f);
  const wetSand = new THREE.Color().setHex(0xc7a572);
  if (r > 0.955 && h < 0.45) {
    c.copy(wetSand).lerp(sand, clamp((r - 0.955) / 0.04, 0, 1) * 0.4);
    return c;
  }
  if (r > 0.835 || h < 0.56) {
    c.copy(sand);
    c.offsetHSL(0, 0, grain * 0.025);
    return c;
  }
  if (id === 'qwen') {
    const low = new THREE.Color().setHex(0x6ea26b);
    const mid = new THREE.Color().setHex(0x5b9464);
    const high = new THREE.Color().setHex(0x88b977);
    const t = smooth(1.4, 4.8, h);
    c.copy(low).lerp(mid, smooth(0.9, 2.6, h)).lerp(high, t * 0.75);
    c.offsetHSL(0.008 * grain, 0, 0.035 * grain);
    return c;
  }
  if (id === 'middle') {
    const moss = new THREE.Color().setHex(0x6f9a6c);
    const mossDark = new THREE.Color().setHex(0x557f5c);
    const rockLow = new THREE.Color().setHex(0x7d8c8e);
    const rockHigh = new THREE.Color().setHex(0xa9b2ae);
    const rocky = smooth(1.4, 3.6, h + grain * 0.35);
    c.copy(moss).lerp(mossDark, smooth(0.8, 2.0, h)).lerp(rockLow, rocky * 0.85).lerp(rockHigh, smooth(3.2, 4.6, h) * 0.6);
    c.offsetHSL(0.006 * grain, 0, 0.03 * grain);
    return c;
  }
  const moss = new THREE.Color().setHex(0x709177);
  const rockLow = new THREE.Color().setHex(0x5e707b);
  const rockMid = new THREE.Color().setHex(0x7c8e98);
  const rockHigh = new THREE.Color().setHex(0xa3b0b7);
  const snow = new THREE.Color().setHex(0xf7f4ea);
  if (h > 6.3) {
    c.copy(snow).lerp(rockHigh, clamp((6.75 - h) / 0.6, 0, 0.5));
    c.offsetHSL(0, 0, grain * 0.015);
  } else if (h > 3.3) {
    c.copy(rockMid).lerp(rockHigh, smooth(3.3, 6.3, h));
    c.offsetHSL(0, 0, grain * 0.045);
  } else if (h > 1.4) {
    c.copy(rockLow).lerp(rockMid, smooth(1.4, 3.3, h));
    c.offsetHSL(0, 0, grain * 0.04);
  } else {
    c.copy(moss).lerp(rockLow, smooth(0.95, 1.45, h) * 0.55);
    c.offsetHSL(0.006 * grain, 0, 0.03 * grain);
  }
  return c;
}

function buildTerrain(id) {
  const rings = 22;
  const segments = 60;
  const positions = [];
  const colors = [];
  const indices = [];

  const pushVertex = (x, z, radiusMul) => {
    const h = terrainHeight(id, x, z);
    positions.push(x, h, z);
    const c = terrainColor(id, x, z, h);
    colors.push(c.r, c.g, c.b);
    return { x, z, h, r: radiusMul };
  };

  pushVertex(0, 0, 0);
  for (let i = 1; i <= rings; i++) {
    const t = Math.pow(i / rings, 0.92);
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2;
      const wob = edgeWobble(id, theta);
      const rr = ISLAND_RADIUS * t * wob;
      const x = Math.cos(theta) * rr;
      const z = Math.sin(theta) * rr;
      pushVertex(x, z, t);
    }
  }

  // Center fan.
  for (let j = 0; j < segments; j++) {
    const a = 1 + j;
    const b = 1 + ((j + 1) % segments);
    indices.push(0, b, a);
  }
  // Ring quads, split into triangles.
  for (let i = 1; i < rings; i++) {
    const startA = 1 + (i - 1) * segments;
    const startB = 1 + i * segments;
    for (let j = 0; j < segments; j++) {
      const jn = (j + 1) % segments;
      const a = startA + j;
      const b = startA + jn;
      const c = startB + j;
      const d = startB + jn;
      indices.push(a, d, c, a, b, d);
    }
  }

  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo = geo.toNonIndexed();
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0,
    flatShading: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- Shared materials ----------

function mat(hex, extra = {}) {
  return new THREE.MeshStandardMaterial({ color: hex, roughness: 0.82, metalness: 0, flatShading: true, ...extra });
}

const M = {
  cream: mat(0xf4e2bd),
  plaster: mat(0xf8efd9),
  coral: mat(0xd66a4d),
  roofBrown: mat(0x6b4a35),
  roofDark: mat(0x523829),
  roofTeal: mat(0x2f7c82),
  wood: mat(0x9a6a45),
  woodLight: mat(0xc08d5c),
  woodDark: mat(0x5f4230),
  timber: mat(0x7a5238),
  stone: mat(0x98a7ae),
  stoneLight: mat(0xc3ccd0),
  stoneDark: mat(0x6e808a),
  window: mat(0x35495a, { roughness: 0.4, metalness: 0.1 }),
  amber: mat(0xffd27a, { emissive: 0xffb24d, emissiveIntensity: 0.55, roughness: 0.5 }),
  crop: mat(0xd7b45a),
  cropGreen: mat(0x78a55f),
  soil: mat(0x8a6a4b),
  sand: mat(0xdcc18e),
  snow: mat(0xf3f1e8, { roughness: 0.95 }),
  metal: mat(0xb8c2c7, { roughness: 0.45, metalness: 0.35 }),
  rope: mat(0x4c3a2d),
  trunk: mat(0x6a4a33),
  pineDark: mat(0x2f6b52),
  pineMid: mat(0x3d7b5c),
  pineLight: mat(0x4d8c68),
  pineTeal: mat(0x356f66),
  rockA: mat(0x8b9ca4),
  rockB: mat(0x6f838e),
  rockC: mat(0xb1bdc1),
  flag: mat(0xd66a4d),
};

const GEO = {
  trunk: new THREE.CylinderGeometry(0.11, 0.17, 0.9, 5),
  pine1: new THREE.ConeGeometry(0.66, 1.2, 6),
  pine2: new THREE.ConeGeometry(0.5, 1.02, 6),
  pine3: new THREE.ConeGeometry(0.34, 0.86, 6),
  bush: new THREE.IcosahedronGeometry(0.5, 0),
  boulder: new THREE.DodecahedronGeometry(0.5, 0),
};

// ---------- Small mesh helpers ----------

function box(material, w, h, d, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  return m;
}

function cyl(material, rTop, rBottom, h, segments, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, segments), material);
  m.position.set(x, y, z);
  return m;
}

function roofPair(material, width, depth, rise, baseY) {
  const g = new THREE.Group();
  const half = width / 2;
  const slope = Math.hypot(half, rise);
  const angle = Math.atan2(rise, half);
  const slabGeo = new THREE.BoxGeometry(slope + 0.12, 0.11, depth);
  const left = new THREE.Mesh(slabGeo, material);
  left.position.set(-half / 2, baseY + rise / 2, 0);
  left.rotation.z = angle;
  const right = new THREE.Mesh(slabGeo, material);
  right.position.set(half / 2, baseY + rise / 2, 0);
  right.rotation.z = -angle;
  g.add(left, right);
  return g;
}

function gable(material, width, rise, depth, baseY) {
  const shape = new THREE.Shape();
  shape.moveTo(-width / 2, 0);
  shape.lineTo(width / 2, 0);
  shape.lineTo(0, rise);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  geo.translate(0, 0, -depth / 2);
  const m = new THREE.Mesh(geo, material);
  m.position.y = baseY;
  return m;
}

function shadowAll(group) {
  group.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return group;
}

// ---------- Building models ----------

function makeFarm() {
  const g = new THREE.Group();
  g.add(box(M.woodDark, 2.12, 0.2, 1.72, 0, 0.1, 0));
  g.add(box(M.plaster, 1.62, 1.0, 1.32, 0, 0.7, 0));
  g.add(gable(M.plaster, 1.62, 0.52, 1.32, 1.2));
  g.add(roofPair(M.coral, 1.98, 1.62, 0.6, 1.2));

  // Door and windows on the front wall.
  g.add(box(M.woodDark, 0.36, 0.56, 0.06, 0, 0.58, 0.69));
  g.add(box(M.timber, 0.42, 0.07, 0.08, 0, 0.9, 0.69));
  g.add(box(M.window, 0.24, 0.24, 0.06, -0.52, 0.95, 0.685));
  g.add(box(M.window, 0.24, 0.24, 0.06, 0.52, 0.95, 0.685));
  g.add(box(M.amber, 0.15, 0.15, 0.035, -0.52, 0.95, 0.72));
  g.add(box(M.amber, 0.15, 0.15, 0.035, 0.52, 0.95, 0.72));

  // Silo on the right.
  g.add(cyl(M.cream, 0.25, 0.27, 1.12, 10, 0.94, 0.76, -0.42));
  const siloRoof = new THREE.Mesh(new THREE.ConeGeometry(0.33, 0.34, 10), M.roofBrown);
  siloRoof.position.set(0.94, 1.49, -0.42);
  g.add(siloRoof);

  // A small crop field in front.
  g.add(box(M.soil, 1.66, 0.09, 0.52, 0, 0.075, 1.08));
  for (let i = 0; i < 3; i++) {
    g.add(box(i % 2 ? M.crop : M.cropGreen, 1.42, 0.09, 0.09, 0, 0.14, 0.93 + i * 0.15));
  }
  return shadowAll(g);
}

function makeLumber() {
  const g = new THREE.Group();
  g.add(box(M.soil, 2.12, 0.15, 1.75, 0, 0.075, 0));

  // Log cabin.
  g.add(box(M.wood, 1.34, 0.86, 1.24, -0.36, 0.58, 0));
  g.add(gable(M.woodLight, 1.34, 0.42, 1.24, 1.01));
  g.add(roofPair(M.roofDark, 1.66, 1.52, 0.5, 1.01));
  // Log lines across the cabin front.
  for (let i = 0; i < 3; i++) g.add(box(M.timber, 1.36, 0.055, 0.03, -0.36, 0.38 + i * 0.23, 0.625));
  g.add(box(M.woodDark, 0.33, 0.5, 0.06, -0.42, 0.54, 0.635));
  g.add(box(M.amber, 0.2, 0.2, 0.05, 0.05, 0.86, 0.635));

  // Stacked logs with pale cut ends.
  const logGeo = new THREE.CylinderGeometry(0.135, 0.135, 0.92, 8);
  const endGeo = new THREE.CircleGeometry(0.1, 8);
  const logPositions = [
    [0.46, 0.3, 0.2], [0.76, 0.3, 0.2], [0.61, 0.56, 0.2],
  ];
  for (let i = 0; i < logPositions.length; i++) {
    const [x, y, z] = logPositions[i];
    const log = new THREE.Mesh(logGeo, i === 1 ? M.woodLight : M.wood);
    log.rotation.x = Math.PI / 2;
    log.position.set(x, y, z);
    g.add(log);
    const end = new THREE.Mesh(endGeo, M.cream);
    end.position.set(x, y, z + 0.465);
    g.add(end);
  }

  // A small saw blade on a stand.
  g.add(box(M.woodDark, 0.44, 0.2, 0.4, 0.45, 0.32, 0.84));
  const blade = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.045, 18), M.metal);
  blade.rotation.x = Math.PI / 2;
  blade.position.set(0.45, 0.72, 0.86);
  g.add(blade);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.075, 10), M.woodDark);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(0.45, 0.72, 0.88);
  g.add(hub);
  return shadowAll(g);
}

function makeQuarry() {
  const g = new THREE.Group();
  g.add(box(M.stoneDark, 2.12, 0.16, 1.75, 0, 0.08, 0));
  g.add(box(M.stone, 1.9, 0.08, 1.52, 0, 0.2, 0));

  // Cut and broken stone blocks.
  const boulderGeo = new THREE.DodecahedronGeometry(0.5, 0);
  const rocks = [
    { p: [-0.56, 0.64, -0.24], s: [1.08, 0.95, 1.0], m: M.stoneLight, r: 0.3 },
    { p: [-0.28, 0.48, 0.34], s: [0.95, 0.8, 0.9], m: M.stone, r: 1.1 },
    { p: [0.08, 0.42, -0.38], s: [0.74, 0.7, 0.7], m: M.stoneDark, r: 2.0 },
  ];
  for (const rock of rocks) {
    const m = new THREE.Mesh(boulderGeo, rock.m);
    m.position.set(...rock.p);
    m.scale.set(...rock.s);
    m.rotation.set(rock.r, rock.r * 1.7, rock.r * 0.5);
    g.add(m);
  }
  const cut = box(M.stoneLight, 0.48, 0.68, 0.48, -0.78, 0.56, 0.32);
  cut.rotation.y = 0.22;
  g.add(cut);
  g.add(box(M.stone, 0.42, 0.42, 0.42, -0.82, 1.02, 0.32));

  // Wooden hoist with a hanging stone.
  g.add(box(M.woodDark, 0.44, 0.22, 0.44, 0.58, 0.3, -0.18));
  g.add(box(M.woodDark, 0.14, 2.05, 0.14, 0.58, 1.25, -0.18));
  const brace = box(M.wood, 0.1, 1.28, 0.1, 0.34, 0.93, -0.18);
  brace.rotation.z = 0.42;
  g.add(brace);
  const beam = box(M.wood, 1.32, 0.11, 0.11, 0.18, 2.26, -0.18);
  beam.rotation.z = 0.2;
  g.add(beam);
  g.add(box(M.rope, 0.035, 0.66, 0.035, 0.74, 1.95, -0.18));
  g.add(box(M.stoneLight, 0.36, 0.34, 0.36, 0.74, 1.52, -0.18));
  g.add(box(M.timber, 0.52, 0.07, 0.72, 0.58, 2.33, -0.18));
  const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.08, 10), M.woodLight);
  wheel.rotation.x = Math.PI / 2;
  wheel.position.set(1.0, 2.17, -0.18);
  g.add(wheel);

  // A small pile of stone chippings.
  const chips = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.26, 7), M.stone);
  chips.position.set(0.85, 0.32, 0.55);
  g.add(chips);
  return shadowAll(g);
}

function makeShipyard() {
  const g = new THREE.Group();
  // Quay and timber pier.
  g.add(box(M.stoneDark, 2.16, 0.18, 1.78, 0, 0.09, 0));
  g.add(box(M.wood, 1.96, 0.12, 0.66, 0, 0.24, 0.5));
  for (const x of [-0.82, 0.82]) {
    g.add(box(M.woodDark, 0.14, 0.5, 0.14, x, 0.35, 0.8));
    g.add(box(M.woodDark, 0.14, 0.5, 0.14, x, 0.35, 0.22));
  }
  // Boat shed with a teal roof.
  g.add(box(M.plaster, 1.14, 0.8, 1.0, -0.44, 0.62, -0.32));
  g.add(gable(M.plaster, 1.14, 0.36, 1.0, 1.02));
  g.add(roofPair(M.roofTeal, 1.46, 1.26, 0.44, 1.02));
  g.add(box(M.woodDark, 0.32, 0.46, 0.06, -0.44, 0.44, 0.19));
  g.add(box(M.amber, 0.18, 0.18, 0.05, -0.02, 0.84, 0.19));
  // Mast and pennant.
  g.add(cyl(M.woodDark, 0.05, 0.065, 1.9, 6, 0.84, 1.2, -0.52));
  g.add(box(M.flag, 0.4, 0.26, 0.035, 1.02, 1.94, -0.52));
  // Planks and a hull on stocks, ready for the next boat.
  for (let i = 0; i < 3; i++) g.add(box(M.woodLight, 0.88, 0.05, 0.15, 0.52, 0.3, 0.26 + i * 0.2));
  const hull = box(M.woodDark, 0.98, 0.26, 0.48, 0.48, 0.52, -0.34);
  hull.rotation.z = 0.08;
  g.add(hull);
  g.add(box(M.woodLight, 0.7, 0.24, 0.14, 0.48, 0.6, -0.34));
  return shadowAll(g);
}

const BUILDING_MAKERS = { farm: makeFarm, lumber: makeLumber, quarry: makeQuarry, shipyard: makeShipyard };

// ---------- Trees and rocks ----------

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function addPine(parent, x, y, z, scale, material, rotation = 0) {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(GEO.trunk, M.trunk);
  trunk.position.y = 0.42;
  const c1 = new THREE.Mesh(GEO.pine1, material);
  c1.position.y = 1.2;
  const c2 = new THREE.Mesh(GEO.pine2, material);
  c2.position.y = 1.9;
  const c3 = new THREE.Mesh(GEO.pine3, material);
  c3.position.y = 2.5;
  tree.add(trunk, c1, c2, c3);
  tree.scale.setScalar(scale);
  tree.position.set(x, y, z);
  tree.rotation.y = rotation;
  tree.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  parent.add(tree);
  return tree;
}

function blockedByVillage(x, z, margin = 1.55) {
  if (Math.hypot(x, z - PLAZA_Z) < 2.65) return true;
  for (const slot of BUILDING_SLOTS) {
    if (Math.hypot(x - slot.x, z - slot.z) < margin) return true;
  }
  return false;
}

function placeTrees(id, group) {
  const rand = seededRandom(id === 'qwen' ? 1337 : id === 'middle' ? 777 : 4242);
  const palette = id === 'qwen'
    ? [M.pineDark, M.pineMid, M.pineLight]
    : id === 'middle' ? [M.pineDark, M.pineTeal, M.pineMid] : [M.pineTeal, M.pineDark, M.pineMid];
  const spots = [];
  const maxTrees = id === 'qwen' ? 56 : id === 'middle' ? 28 : 8;
  for (let attempt = 0; attempt < 700 && spots.length < maxTrees; attempt++) {
    const theta = rand() * Math.PI * 2;
    const frac = 0.34 + rand() * 0.58;
    const rr = ISLAND_RADIUS * frac * edgeWobble(id, theta);
    const x = Math.cos(theta) * rr;
    const z = Math.sin(theta) * rr;
    const h = terrainHeight(id, x, z);
    if (h < 0.62) continue;
    // Keep the village and the camera-facing front mostly clear.
    if (z > 0.2 && Math.abs(x) < 7.2) continue;
    if (z > 4.7 && Math.abs(x) < 9.3) continue;
    if (Math.hypot(x, z - PLAZA_Z) < 3.1) continue;
    if (id === 'middle') {
      // Leave the flag clearing open.
      if (Math.hypot(x, z) < 3.2) continue;
    } else if (blockedByVillage(x, z, id === 'qwen' ? 1.85 : 2.1)) continue;
    if (spots.some((p) => Math.hypot(p.x - x, p.z - z) < (id === 'qwen' ? 1.18 : id === 'middle' ? 1.7 : 2.4))) continue;
    spots.push({ x, z, h });
  }
  for (const spot of spots) {
    const s = 0.72 + rand() * 0.62;
    const material = palette[Math.floor(rand() * palette.length)];
    addPine(group, spot.x, spot.h - 0.05, spot.z, s, material, rand() * 6.28);
    if (id === 'qwen' && rand() < 0.22) {
      const bush = new THREE.Mesh(GEO.bush, palette[Math.floor(rand() * palette.length)]);
      bush.position.set(spot.x + 0.7, spot.h + 0.22, spot.z + 0.35);
      bush.scale.set(0.8 + rand() * 0.4, 0.55, 0.8 + rand() * 0.4);
      bush.castShadow = true;
      group.add(bush);
    }
  }
}

function placeRocks(id, group) {
  const rand = seededRandom(id === 'dolphin' ? 909 : id === 'middle' ? 505 : 707);
  const palette = [M.rockA, M.rockB, M.rockC];
  const target = id === 'dolphin' ? 38 : id === 'middle' ? 24 : 6;
  let placed = 0;
  for (let attempt = 0; attempt < 600 && placed < target; attempt++) {
    const theta = rand() * Math.PI * 2;
    const frac = 0.3 + rand() * 0.64;
    const rr = ISLAND_RADIUS * frac * edgeWobble(id, theta);
    const x = Math.cos(theta) * rr;
    const z = Math.sin(theta) * rr;
    const h = terrainHeight(id, x, z);
    if (h < 0.35) continue;
    if (Math.hypot(x, z - PLAZA_Z) < 2.9) continue;
    if (id === 'middle') {
      if (Math.hypot(x, z) < 2.9) continue;
    } else if (blockedByVillage(x, z, 1.75)) continue;
    if (z > 0.4 && Math.abs(x) < 6.8 && rand() > 0.25) continue;
    const rock = new THREE.Mesh(GEO.boulder, palette[Math.floor(rand() * palette.length)]);
    const s = 0.45 + rand() * (id === 'dolphin' ? 1.65 : id === 'middle' ? 1.1 : 0.8);
    rock.scale.set(s, s * (0.55 + rand() * 0.45), s * (0.8 + rand() * 0.3));
    rock.rotation.set(rand() * 3, rand() * 3, rand() * 3);
    rock.position.set(x, h + s * 0.12, z);
    rock.castShadow = true;
    rock.receiveShadow = true;
    group.add(rock);
    placed += 1;
  }
}

// ---------- Villagers ----------

const CLOTHES = [0xe0714f, 0x2b7f86, 0xd9a441, 0xf1e3c8, 0x385b78, 0xb85c4b].map((hex) => mat(hex, { roughness: 0.85 }));
const SKIN = [0xf2c9a0, 0xd9a377, 0xa86d4b, 0xf6d7b5].map((hex) => mat(hex, { roughness: 0.9 }));
const PERSON_BODY = new THREE.ConeGeometry(0.17, 0.46, 7);
const PERSON_HEAD = new THREE.SphereGeometry(0.115, 8, 6);

function addVillager(island, index, animateBirth) {
  const person = new THREE.Group();
  const colors = [0xe0714f, 0x2b7f86, 0xd9a441, 0xf1e3c8, 0x385b78, 0xb85c4b];
  const bodyMat = CLOTHES[(index * 3 + (island.id === 'dolphin' ? 1 : 0)) % CLOTHES.length];
  const headMat = SKIN[(index * 5 + (island.id === 'qwen' ? 2 : 0)) % SKIN.length];
  const body = new THREE.Mesh(PERSON_BODY, bodyMat);
  body.position.y = 0.28;
  const head = new THREE.Mesh(PERSON_HEAD, headMat);
  head.position.y = 0.6;
  person.add(body, head);
  if (index % 5 === 0) {
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.16, 7), M.cream);
    hat.position.y = 0.74;
    person.add(hat);
  }
  person.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  const angle = index * 2.39996 + (island.id === 'qwen' ? 0.4 : 2.0);
  const radius = Math.min(2.15, 0.62 + Math.sqrt(index) * 0.36);
  const x = Math.cos(angle) * radius;
  const z = PLAZA_Z + Math.sin(angle) * radius * 0.86;
  const y = terrainHeight(island.id, x, z);
  person.position.set(x, y + 0.02, z);
  person.rotation.y = angle + Math.PI;
  person.userData.phase = index * 1.7 + (island.id === 'qwen' ? 0 : 2.4);
  person.userData.baseY = y + 0.02;
  person.userData.cloth = colors[(index * 3 + (island.id === 'dolphin' ? 1 : 0)) % colors.length];
  if (animateBirth) {
    person.userData.bornAt = performance.now();
    person.scale.setScalar(0.001);
  }
  island.group.add(person);
  return person;
}

function setVillagerCount(island, count, instant) {
  const want = Math.max(0, Math.min(26, count));
  while (island.villagers.length > want) {
    const p = island.villagers.pop();
    island.group.remove(p);
  }
  while (island.villagers.length < want) {
    const idx = island.villagers.length;
    island.villagers.push(addVillager(island, idx, !instant));
  }
}

// ---------- Small scene extras ----------

function makeBoat() {
  const g = new THREE.Group();
  const hull = box(M.woodDark, 1.55, 0.34, 0.64, 0, 0.18, 0);
  const deck = box(M.woodLight, 1.25, 0.08, 0.5, 0, 0.38, 0);
  const bow = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.66, 4), M.woodDark);
  bow.rotation.z = -Math.PI / 2;
  bow.rotation.y = Math.PI / 4;
  bow.position.set(0.98, 0.19, 0);
  const mast = cyl(M.woodDark, 0.045, 0.055, 1.55, 6, 0, 1.15, 0);
  const sailShape = new THREE.Shape();
  sailShape.moveTo(0, 0);
  sailShape.lineTo(0, 1.2);
  sailShape.lineTo(0.82, 0.16);
  sailShape.closePath();
  const sail = new THREE.Mesh(new THREE.ShapeGeometry(sailShape), mat(0xf7ebd3, { side: THREE.DoubleSide, roughness: 0.9 }));
  sail.position.set(0.06, 0.62, 0.02);
  sail.rotation.y = -0.25;
  const stripe = box(M.flag, 0.06, 0.32, 0.02, 0.03, 1.88, 0);
  g.add(hull, deck, bow, mast, sail, stripe);
  g.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  g.scale.setScalar(1.25);
  return g;
}

function makeCloud(rand) {
  const g = new THREE.Group();
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xfff5e6, transparent: true, opacity: 0.62, fog: true });
  const geo = new THREE.SphereGeometry(1, 7, 5);
  const puffs = 3 + Math.floor(rand() * 3);
  for (let i = 0; i < puffs; i++) {
    const m = new THREE.Mesh(geo, cloudMat);
    const s = 1.7 + rand() * 1.7;
    m.scale.set(s * 1.25, s * 0.52, s * 0.8);
    m.position.set((i - (puffs - 1) / 2) * 1.7, rand() * 0.5, (rand() - 0.5) * 1.2);
    g.add(m);
  }
  return g;
}

// ---------- Main world ----------

export function initWorld({ viewport, host }) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9dfcd);
  scene.fog = new THREE.Fog(0xe7dcc9, 78, 185);

  const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 600);
  camera.position.set(...VIEWS.overview.pos);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch (err) {
    throw new Error('WebGL is not available in this browser.');
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'world-webgl';
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'world-labels';
  labelRenderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(labelRenderer.domElement);

  // ----- Sky dome -----
  const skyGeo = new THREE.SphereGeometry(380, 32, 18);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x3a88b4) },
      uMid: { value: new THREE.Color(0x9ccdd9) },
      uHorizon: { value: new THREE.Color(0xe7dcc9) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      varying vec3 vDir;
      void main() {
        float h = normalize(vDir).y;
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
        col = mix(col, uTop, smoothstep(0.16, 0.78, h));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  // ----- Lights -----
  scene.add(new THREE.HemisphereLight(0xe9f6ff, 0x7d7c60, 1.05));
  const sun = new THREE.DirectionalLight(0xffe8c8, 2.6);
  sun.position.set(-38, 62, 36);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -58;
  sun.shadow.camera.right = 58;
  sun.shadow.camera.top = 48;
  sun.shadow.camera.bottom = -48;
  sun.shadow.camera.near = 4;
  sun.shadow.camera.far = 150;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);
  const fill = new THREE.DirectionalLight(0x9ed1e2, 0.38);
  fill.position.set(30, 22, -24);
  scene.add(fill);

  // ----- Ocean shader plane -----
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color(0x2e86a0) },
      uMid: { value: new THREE.Color(0x45afb8) },
      uShallow: { value: new THREE.Color(0x9adfd6) },
      uFoam: { value: new THREE.Color(0xfcf8ee) },
      uWarm: { value: new THREE.Color(0xffd9a3) },
      uFog: { value: new THREE.Color(0xe7dcc9) },
      uFogNear: { value: 78 },
      uFogFar: { value: 185 },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorld;
      varying float vWave;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w = sin(wp.x * 0.17 + uTime * 0.62) * 0.34
                + sin(wp.z * 0.21 - uTime * 0.48) * 0.26
                + sin((wp.x + wp.z) * 0.085 + uTime * 0.3) * 0.2;
        wp.y += w;
        vWave = w;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uMid;
      uniform vec3 uShallow;
      uniform vec3 uFoam;
      uniform vec3 uWarm;
      uniform vec3 uFog;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec3 vWorld;
      varying float vWave;
      void main() {
        float ripple = sin(vWorld.x * 0.46 + uTime * 0.8) * 0.5 + 0.5;
        float ripple2 = sin(vWorld.z * 0.6 - uTime * 0.55 + vWorld.x * 0.18) * 0.5 + 0.5;
        float depthMix = smoothstep(-0.4, 0.5, vWave) * 0.38 + 0.2 * ripple;
        vec3 col = mix(uDeep, uMid, clamp(depthMix + 0.22, 0.0, 1.0));
        col = mix(col, uShallow, smoothstep(0.35, 0.98, ripple * 0.6 + ripple2 * 0.4) * 0.34);
        float sheen = pow(max(0.0, sin(vWorld.x * 0.2 + vWorld.z * 0.15 + uTime * 0.22) * 0.5 + 0.5), 6.0);
        col = mix(col, uWarm, sheen * 0.16);
        float glint = pow(max(0.0, ripple * ripple2), 16.0);
        col += vec3(1.0, 0.94, 0.8) * glint * 0.16;
        float d1 = distance(vWorld.xz, vec2(-36.0, 0.0));
        float d2 = distance(vWorld.xz, vec2(36.0, 0.0));
        float d3 = distance(vWorld.xz, vec2(0.0, 0.0));
        float f1 = smoothstep(12.3, 10.5, d1) * smoothstep(9.4, 10.7, d1);
        float f2 = smoothstep(12.3, 10.5, d2) * smoothstep(9.4, 10.7, d2);
        float f3 = smoothstep(12.3, 10.5, d3) * smoothstep(9.4, 10.7, d3);
        float b1 = smoothstep(0.7, 0.95, sin(d1 * 2.35 - uTime * 1.12) * 0.5 + 0.5) * smoothstep(14.7, 12.0, d1) * smoothstep(10.4, 12.0, d1);
        float b2 = smoothstep(0.7, 0.95, sin(d2 * 2.35 - uTime * 1.12 + 1.4) * 0.5 + 0.5) * smoothstep(14.7, 12.0, d2) * smoothstep(10.4, 12.0, d2);
        float b3 = smoothstep(0.7, 0.95, sin(d3 * 2.35 - uTime * 1.12 + 2.8) * 0.5 + 0.5) * smoothstep(14.7, 12.0, d3) * smoothstep(10.4, 12.0, d3);
        float foam = clamp(f1 + f2 + f3 + (b1 + b2 + b3) * 0.62, 0.0, 1.0);
        col = mix(col, uFoam, foam * 0.9);
        float fogAmount = smoothstep(uFogNear, uFogFar, length(vWorld - cameraPosition));
        col = mix(col, uFog, fogAmount);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(470, 430, 150, 120), oceanMat);
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.set(0, 0, -45);
  scene.add(ocean);

  // ----- Clouds -----
  const cloudRand = seededRandom(20261220);
  const clouds = [];
  const cloudSpots = [
    [-56, 21, -36], [-22, 20.5, -58], [18, 20, -62], [56, 21, -40], [78, 25, -8], [-78, 24, -10], [-8, 24, -88], [38, 23, -96],
  ];
  for (const [x, y, z] of cloudSpots) {
    const cloud = makeCloud(cloudRand);
    cloud.position.set(x, y, z);
    cloud.userData.baseX = x;
    cloud.userData.speed = 0.5 + cloudRand() * 0.7;
    cloud.userData.phase = cloudRand() * 6.28;
    clouds.push(cloud);
    scene.add(cloud);
  }

  // ----- Islands -----
  const islands = {};

  const makeIsland = (id) => {
    const group = new THREE.Group();
    group.position.set(ISLAND_X[id], 0, 0);
    scene.add(group);

    const terrain = buildTerrain(id);
    group.add(terrain);
    placeTrees(id, group);
    placeRocks(id, group);

    // Twinrock has no village. A flag at its center shows who holds the middle island.
    let flagMat = null;
    if (id === 'middle') {
      const mast = new THREE.Group();
      mast.add(cyl(M.stoneDark, 0.42, 0.5, 0.22, 8, 0, 0.11, 0));
      mast.add(cyl(M.woodDark, 0.07, 0.1, 2.6, 6, 0, 1.42, 0));
      flagMat = mat(0xd8c8a6);
      mast.add(box(flagMat, 1.05, 0.62, 0.05, 0.56, 2.42, 0));
      mast.position.set(0, terrainHeight('middle', 0, 0) - 0.02, 0);
      shadowAll(mast);
      group.add(mast);
    }

    const titles = { qwen: "Qwen's Forest Isle", middle: 'Twinrock', dolphin: "Dolphin's Stonehaven" };
    const tag = document.createElement('div');
    tag.className = `island-tag island-tag-${id}`;
    tag.innerHTML = id === 'middle'
      ? `<span class="tag-dot" aria-hidden="true"></span><span class="tag-text"><strong>${titles.middle}</strong><span class="tag-sub"><b data-tag-owner>Unclaimed</b> · <span class="tag-booty">+2 wood +2 stone</span></span></span>`
      : `<span class="tag-dot" aria-hidden="true"></span><span class="tag-text"><strong>${titles[id]}</strong><span class="tag-sub"><b data-tag-pop>8</b> villagers · <b data-tag-buildings>2</b> buildings</span><span class="tag-status" data-tag-status hidden></span></span>`;
    const label = new CSS2DObject(tag);
    const peak = peakHeight(id);
    label.position.set(0, Math.max(peak + 2.6, id === 'qwen' ? 7.0 : id === 'middle' ? 6.4 : 10.0), -1.2);
    group.add(label);

    return {
      id,
      group,
      tag,
      label,
      flagMat,
      buildings: [],
      villagers: [],
      pop: -1,
    };
  };

  islands.qwen = makeIsland('qwen');
  islands.middle = makeIsland('middle');
  islands.dolphin = makeIsland('dolphin');

  // A tiny ferry in the strait.
  const boat = makeBoat();
  scene.add(boat);

  // ----- Camera controls -----
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.55;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.9;
  controls.screenSpacePanning = false;
  controls.minDistance = 10;
  controls.maxDistance = 125;
  controls.minPolarAngle = 0.22;
  controls.maxPolarAngle = Math.PI / 2 - 0.065;
  controls.target.set(...VIEWS.overview.target);
  controls.update();

  let fly = null;
  const camButtons = [...viewport.querySelectorAll('[data-cam]')];
  const markCam = (name) => {
    for (const btn of camButtons) btn.classList.toggle('is-active', btn.dataset.cam === name);
  };
  const cancelFly = () => {
    fly = null;
  };
  controls.addEventListener('start', () => {
    cancelFly();
    markCam(null);
  });
  renderer.domElement.addEventListener('pointerdown', () => {
    viewport.focus({ preventScroll: true });
  });
  renderer.domElement.addEventListener('wheel', () => {
    if (fly) cancelFly();
  }, { passive: true });

  function setCamera(name) {
    const view = VIEWS[name];
    if (!view) return;
    markCam(name);
    if (reduceMotion) {
      camera.position.set(...view.pos);
      controls.target.set(...view.target);
      controls.update();
      return;
    }
    fly = {
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      toPos: new THREE.Vector3(...view.pos),
      toTarget: new THREE.Vector3(...view.target),
      t: 0,
      dur: 1.15,
    };
  }

  // Keyboard fly-over: W/S forward and back, A/D left and right, arrow keys too.
  const keys = new Set();
  const KEY_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  viewport.addEventListener('keydown', (event) => {
    if (!KEY_CODES.has(event.code) || event.ctrlKey || event.metaKey || event.altKey) return;
    keys.add(event.code);
    cancelFly();
    markCam(null);
    event.preventDefault();
  });
  viewport.addEventListener('keyup', (event) => keys.delete(event.code));
  viewport.addEventListener('blur', () => keys.clear());
  window.addEventListener('blur', () => keys.clear());

  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const move = new THREE.Vector3();
  function updateKeyboard(dt) {
    if (!keys.size) return;
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();
    right.crossVectors(forward, up).normalize();
    let f = 0;
    let s = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
    if (!f && !s) return;
    move.set(0, 0, 0).addScaledVector(forward, f).addScaledVector(right, s);
    if (move.lengthSq() > 0) move.normalize();
    const dist = camera.position.distanceTo(controls.target);
    const speed = clamp(dist * 0.55, 8, 30);
    move.multiplyScalar(speed * dt);
    camera.position.add(move);
    controls.target.add(move);
    controls.target.x = clamp(controls.target.x, -64, 64);
    controls.target.z = clamp(controls.target.z, -34, 30);
    controls.target.y = clamp(controls.target.y, 0.5, 12);
  }

  // ----- Flow effects for newly built structures -----
  const effects = [];

  function spawnRing(island, x, y, z, colorHex) {
    const ringMat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.08, 28), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, y + 0.15, z);
    island.group.add(ring);
    effects.push({ mesh: ring, mat: ringMat, age: 0, life: 0.9 });
  }

  // ----- Sync scene with game state -----
  const BUILDING_ORDER = ['farm', 'lumber', 'quarry', 'shipyard'];

  function syncIsland(id, state, instant) {
    const island = islands[id];
    const gameIsland = state.islands[id];
    const wantTypes = [];
    for (const type of BUILDING_ORDER) {
      for (let i = 0; i < (gameIsland.buildings[type] || 0); i++) wantTypes.push(type);
    }

    // Slots follow this order, so rebuild the island's buildings when the mix changes.
    const same = island.buildings.length === wantTypes.length && island.buildings.every((b, i) => b.type === wantTypes[i]);
    if (!same) {
      while (island.buildings.length) {
        const old = island.buildings.pop();
        island.group.remove(old.group);
      }
    }

    // Add new buildings, with a small pop-in when the game is running.
    while (island.buildings.length < wantTypes.length) {
      const index = island.buildings.length;
      const type = wantTypes[index];
      const slot = BUILDING_SLOTS[index];
      const group = BUILDING_MAKERS[type]();
      const baseScale = 0.92;
      const centerY = terrainHeight(id, slot.x, slot.z);
      // Sample the ground under the front field so buildings on slight slopes do not float.
      const frontX = slot.x + Math.sin(slot.rot) * 1.05;
      const frontZ = slot.z + Math.cos(slot.rot) * 1.05;
      const groundY = Math.min(centerY, terrainHeight(id, frontX, frontZ)) - 0.03;
      group.position.set(slot.x, groundY, slot.z);
      group.rotation.y = slot.rot;
      if (instant) {
        group.userData.popAge = 0;
        group.scale.setScalar(baseScale);
      } else {
        group.userData.popBase = baseScale;
        group.userData.popAge = 0.0001;
        group.scale.setScalar(0.001);
      }
      island.group.add(group);
      island.buildings.push({ type, group, baseScale });
      if (!instant) {
        spawnRing(island, slot.x, groundY + 0.03, slot.z, id === 'qwen' ? 0xf2a07e : 0x77cdd0);
      }
    }
    for (const b of island.buildings) {
      if (instant || !b.group.userData.popAge) b.group.scale.setScalar(b.baseScale);
    }

    setVillagerCount(island, gameIsland.pop, instant);

    // Floating label above the island.
    const popEl = island.tag.querySelector('[data-tag-pop]');
    const bldEl = island.tag.querySelector('[data-tag-buildings]');
    popEl.textContent = String(gameIsland.pop);
    const total = wantTypes.length;
    bldEl.textContent = String(total);
    const b = gameIsland.buildings;
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    island.tag.title = `${plural(gameIsland.pop, 'villager', 'villagers')} · ${plural(b.farm, 'farm', 'farms')}, ${plural(b.lumber, 'lumber camp', 'lumber camps')}, ${plural(b.quarry, 'quarry', 'quarries')}, ${plural(b.shipyard || 0, 'shipyard', 'shipyards')}`;
  }

  // Twinrock's flag takes the color of the island that holds it.
  function syncMiddle(state) {
    const middle = islands.middle;
    const info = state.middle || { owner: null, lastBattle: null };
    const flagColors = { qwen: 0xe0714f, dolphin: 0x3aa1a5 };
    if (middle.flagMat) middle.flagMat.color.setHex(flagColors[info.owner] || 0xd8c8a6);
    middle.tag.dataset.owner = info.owner || 'none';
    const ownerEl = middle.tag.querySelector('[data-tag-owner]');
    if (ownerEl) ownerEl.textContent = info.owner ? `Held by ${state.islands[info.owner].ruler}` : 'Unclaimed';
    const holder = info.owner ? `${state.islands[info.owner].ruler} holds Twinrock` : 'Twinrock is unclaimed';
    middle.tag.title = `${holder} · +2 wood and +2 stone each turn to its holder${info.lastBattle?.text ? ` · ${info.lastBattle.text}` : ''}`;
  }

  function sync(state, { instant = false } = {}) {
    syncIsland('qwen', state, instant);
    syncIsland('dolphin', state, instant);
    syncMiddle(state);
  }

  function setActivity(role, label) {
    for (const id of ['qwen', 'dolphin']) {
      const island = islands[id];
      const active = role === id;
      island.tag.classList.toggle('is-thinking', active);
      const status = island.tag.querySelector('[data-tag-status]');
      if (status) {
        status.hidden = !active;
        status.textContent = active ? (label || 'thinking…') : '';
      }
    }
  }

  // ----- Resize -----
  let width = 1;
  let height = 1;
  function resize() {
    const rect = viewport.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === width && h === height) return;
    width = w;
    height = h;
    renderer.setSize(w, h, false);
    labelRenderer.setSize(w, h);
    const aspect = w / h;
    camera.aspect = aspect;
    // Keep both islands in view on tall or narrow panels by widening the lens a little.
    const fit = Math.atan(Math.tan((44 * Math.PI) / 360) * (1.78 / aspect));
    camera.fov = Math.min(86, Math.max(36, (fit * 360) / Math.PI));
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewport);
  resize();

  // ----- Animation loop -----
  let rafId = 0;
  let last = performance.now();
  const started = last;
  const tmpVec = new THREE.Vector3();

  function animate(now) {
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    const t = (now - started) / 1000;
    oceanMat.uniforms.uTime.value = reduceMotion ? t * 0.25 : t;

    // Camera fly-to preset.
    if (fly) {
      fly.t = Math.min(1, fly.t + dt / fly.dur);
      const e = fly.t < 0.5 ? 4 * fly.t * fly.t * fly.t : 1 - Math.pow(-2 * fly.t + 2, 3) / 2;
      camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
      controls.target.lerpVectors(fly.fromTarget, fly.toTarget, e);
      if (fly.t >= 1) fly = null;
    }
    updateKeyboard(dt);
    controls.update();

    // Ocean ferry crossing the strait.
    const ferryT = t * 0.085 + 0.7;
    const bx = reduceMotion ? 0 : Math.sin(ferryT) * 20;
    const dir = reduceMotion ? 0 : Math.cos(ferryT);
    boat.position.set(bx, 0.28 + Math.sin(t * 1.3) * (reduceMotion ? 0.03 : 0.11), 20 + Math.sin(t * 0.33) * 1.4);
    boat.rotation.y = dir >= 0 ? 0.12 : Math.PI - 0.12;
    boat.rotation.z = Math.sin(t * 1.05) * (reduceMotion ? 0.015 : 0.055);
    boat.rotation.x = Math.sin(t * 0.85 + 1) * (reduceMotion ? 0.01 : 0.035);

    // New buildings pop into place.
    for (const id of ['qwen', 'dolphin']) {
      for (const b of islands[id].buildings) {
        const age = b.group.userData.popAge;
        if (age === 0 || age === undefined) continue;
        b.group.userData.popAge = Math.min(1, age + dt / 0.65);
        const p = b.group.userData.popAge;
        const overshoot = 1 + 0.13 * Math.sin(p * Math.PI) * (1 - p);
        const s = p < 1 ? Math.max(0.001, p * p * (3 - 2 * p)) * overshoot : 1;
        b.group.scale.setScalar(b.baseScale * s);
        if (p >= 1) b.group.userData.popAge = 0;
      }
    }

    // Expanding rings for fresh buildings.
    for (let i = effects.length - 1; i >= 0; i--) {
      const fx = effects[i];
      fx.age += dt;
      const p = fx.age / fx.life;
      fx.mesh.scale.setScalar(1 + p * 2.4);
      fx.mat.opacity = Math.max(0, 0.85 * (1 - p));
      if (p >= 1) {
        fx.mesh.parent?.remove(fx.mesh);
        fx.mesh.geometry.dispose();
        fx.mat.dispose();
        effects.splice(i, 1);
      }
    }

    // Villagers bob gently, and new arrivals grow in.
    for (const id of ['qwen', 'dolphin']) {
      for (const person of islands[id].villagers) {
        const born = person.userData.bornAt;
        if (born) {
          const p = Math.min(1, (now - born) / 480);
          person.scale.setScalar(p < 1 ? Math.max(0.001, 1 - Math.pow(1 - p, 3)) : 1);
          if (p >= 1) person.userData.bornAt = 0;
        }
        if (!reduceMotion) {
          const ph = person.userData.phase;
          person.position.y = person.userData.baseY + Math.max(0, Math.sin(t * 2.1 + ph)) * 0.035;
          person.rotation.y += Math.sin(t * 0.5 + ph) * dt * 0.25;
        }
      }
    }

    // Soft cloud drift.
    if (!reduceMotion) {
      for (const cloud of clouds) {
        cloud.position.x = cloud.userData.baseX + Math.sin(t * 0.026 * cloud.userData.speed + cloud.userData.phase) * 6;
      }
    }

    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
  }

  // Make sure the canvas has focusable context and the camera is framed after first layout.
  resize();
  rafId = requestAnimationFrame(animate);

  const camClick = (event) => {
    const btn = event.target.closest('[data-cam]');
    if (btn) setCamera(btn.dataset.cam);
  };
  viewport.addEventListener('click', camClick);

  return {
    sync,
    setActivity,
    setCamera,
    resize,
    dispose() {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      viewport.removeEventListener('click', camClick);
      controls.dispose();
      renderer.dispose();
      host.innerHTML = '';
    },
  };
}
