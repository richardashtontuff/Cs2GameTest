import * as THREE from 'three';
import { getMaterial, plainMaterials } from './MaterialLibrary';
import { TILE_METRES } from './TextureLoader';
import { createTreeGroup } from './Forest';
import { createWaterSurfaceMaterial } from './WaterShader';
import { getTexturedNodeMaterial } from './SurfaceNodeMaterials';

/** Scale BoxGeometry / multi-face UVs in real world meters so planks, shingles, and stone never stretch. */
export function applyBoxWorldUVs(
  geo: THREE.BufferGeometry,
  tileMetres: number,
  scaleX = 1,
  scaleY = 1,
  scaleZ = 1
): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  const nor = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (!pos || !nor || !uv) return geo;
  const inv = 1 / Math.max(tileMetres, 0.1);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) * scaleX;
    const y = pos.getY(i) * scaleY;
    const z = pos.getZ(i) * scaleZ;
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    if (ny >= nx && ny >= nz) {
      uv.setXY(i, x * inv, z * inv);
    } else if (nx >= nz) {
      uv.setXY(i, z * inv, y * inv);
    } else {
      uv.setXY(i, x * inv, y * inv);
    }
  }
  uv.needsUpdate = true;
  geo.userData.uvScaled = true;
  return geo;
}

/** Scale Cylinder/Cone UVs in real world meters using integer seam-matched circumference tiling. */
export function applyCylinderWorldUVs(
  geo: THREE.BufferGeometry,
  radius: number,
  height: number,
  tileMetres: number
): THREE.BufferGeometry {
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv) return geo;
  const circ = Math.PI * 2 * Math.max(radius, 0.05);
  const uRepeat = Math.max(1, Math.round(circ / tileMetres));
  const vRepeat = Math.max(0.25, height / tileMetres);
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uRepeat, uv.getY(i) * vRepeat);
  }
  uv.needsUpdate = true;
  geo.userData.uvScaled = true;
  return geo;
}

/** Scale Plane / Circle / Ring UVs in real world meters across width × height. */
export function applyPlanarWorldUVs(
  geo: THREE.BufferGeometry,
  widthM: number,
  heightM: number,
  tileMetres: number
): THREE.BufferGeometry {
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv) return geo;
  const rx = Math.max(0.25, widthM / tileMetres);
  const ry = Math.max(0.25, heightM / tileMetres);
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
  }
  uv.needsUpdate = true;
  geo.userData.uvScaled = true;
  return geo;
}

/**
 * World prop kit.
 *
 * Modular factories that return a `THREE.Group` plus collision metadata. Everything is
 * built from shared geometry where possible and uses the shared material library, so a
 * camp of a few thousand meshes still batches down to a handful of materials.
 *
 * Art direction comes from the reference stills: a militia lumber camp in a fog-bound
 * pine forest. Weathered timber, rusted corrugated sheds, stacked sawlogs, olive military
 * trucks, palisade walls, a timber watchtower and sandbag barricades.
 */

export interface PropResult {
  root: THREE.Group;
  /** Axis-aligned collider hints for the gameplay layer. */
  colliders?: Array<{ minX: number; maxX: number; minZ: number; maxZ: number; height: number }>;
  /** Approximate triangle count, for the render budget panel. */
  triangles?: number;
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();

/**
 * Foliage material cache.
 *
 * Conifer crowns pick a colour from a small set of buckets rather than a continuous
 * random range. That keeps the variety while collapsing what was ~1500 unique materials
 * down to a handful — a very large win for draw-call state changes.
 */
const FOLIAGE_BUCKETS = 6;
const _foliageMats: THREE.MeshStandardMaterial[] = [];

function getFoliageMaterial(bucket: number): THREE.MeshStandardMaterial {
  const i = ((bucket % FOLIAGE_BUCKETS) + FOLIAGE_BUCKETS) % FOLIAGE_BUCKETS;
  if (_foliageMats[i]) return _foliageMats[i];
  const t = i / (FOLIAGE_BUCKETS - 1);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setHSL(0.28 + t * 0.04, 0.30 + t * 0.06, 0.12 + t * 0.07),
    roughness: 0.94,
    metalness: 0,
    flatShading: true,
  });
  _foliageMats[i] = mat;
  return mat;
}

const _undergrowthMats: THREE.MeshStandardMaterial[] = [];
function getUndergrowthMaterial(bucket: number): THREE.MeshStandardMaterial {
  const i = ((bucket % 4) + 4) % 4;
  if (_undergrowthMats[i]) return _undergrowthMats[i];
  const t = i / 3;
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setHSL(0.26 + t * 0.04, 0.35, 0.15 + t * 0.07),
    roughness: 0.95,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.96,
  });
  _undergrowthMats[i] = mat;
  return mat;
}

/** Deterministic pseudo-random so the camp lays out identically every load. */
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ------------------------------------------------------------------ *
 * Vegetation
 * ------------------------------------------------------------------ */

/**
 * Conifer (single-tree version).
 *
 * Delegates to the branch-based archetype in `Forest.ts`: long bare trunk, whorls of
 * drooping branches and painted needle cards, instead of the old flat cone layers. The
 * `lod` parameter is retained for call-site compatibility — the instanced forest in
 * `createForest` handles LOD selection; individual trees always get full detail.
 */
export function createConifer(opts: {
  height: number;
  radius?: number;
  lod?: 'near' | 'mid' | 'far';
  rng: () => number;
}): THREE.Group {
  const kind = opts.rng() > 0.45 ? 'pine' : 'spruce';
  const tree = createTreeGroup(kind, opts.height, opts.rng() * Math.PI * 2);
  if (opts.radius) {
    const w = opts.radius / (opts.height * 0.17);
    tree.scale.x *= w;
    tree.scale.z *= w;
  }
  return tree;
}

/** Irregular faceted boulder built from a perturbed icosahedron. */
export function createBoulder(opts: { size: number; rng: () => number }): THREE.Mesh {
  const { size, rng } = opts;
  const geo = new THREE.IcosahedronGeometry(size, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    // Squash vertically and rough up the silhouette
    const n = 0.72 + rng() * 0.52;
    _v.multiplyScalar(n);
    _v.y *= 0.62 + rng() * 0.2;
    pos.setXYZ(i, _v.x, _v.y, _v.z);
  }
  geo.computeVertexNormals();
  applyBoxWorldUVs(geo, TILE_METRES.rock_granite);
  geo.userData.colliderShape = 'convexHull';
  const mesh = new THREE.Mesh(geo, getMaterial('rock_granite'));
  mesh.name = 'rock-boulder';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.rotation.y = rng() * Math.PI * 2;
  return mesh;
}

/** Crossed alpha cards standing in for ferns / undergrowth clumps. */
export function createUndergrowthClump(opts: { size: number; rng: () => number }): THREE.Group {
  const { size, rng } = opts;
  const g = new THREE.Group();
  const cardGeo = new THREE.PlaneGeometry(size, size * 0.7);
  const mat = getUndergrowthMaterial((rng() * 4) | 0);
  const count = 3;
  for (let i = 0; i < count; i++) {
    const card = new THREE.Mesh(cardGeo, mat);
    card.position.y = size * 0.3;
    card.rotation.y = (i / count) * Math.PI * 2 + rng() * 0.5;
    card.castShadow = false;
    g.add(card);
  }
  return g;
}

/* ------------------------------------------------------------------ *
 * Timber
 * ------------------------------------------------------------------ */

/**
 * A single sawlog: cylinder with bark on the side and end-grain caps.
 *
 * Logs are the visual signature of the reference (huge stacked piles), so the ends need
 * their own material — a bark texture wrapped around the cap looks immediately wrong.
 */
export function createLog(opts: { length: number; radius: number; rng: () => number }): THREE.Group {
  const { length, radius } = opts;
  const g = new THREE.Group();

  const bodyGeo = applyCylinderWorldUVs(
    new THREE.CylinderGeometry(radius, radius * (0.9 + opts.rng() * 0.12), length, 10, 1, true),
    radius,
    length,
    TILE_METRES.bark_pine
  );
  const body = new THREE.Mesh(bodyGeo, getMaterial('bark_pine'));
  body.rotation.z = Math.PI / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // End-grain mapping.
  //
  // The authored log_endgrain is a photograph of a sawn face: bark rim, growth rings
  // centred, radial drying checks. CircleGeometry UVs are 0..1 across the inscribed
  // square, so the rim lands exactly on the circumference — but only if the texture is
  // clamped (no tiling). The loader handles that; the important part here is orienting
  // both caps so the rings are not mirrored on the far end.
  const capGeo = new THREE.CircleGeometry(radius, 16);
  const capMat = getMaterial('log_endgrain');
  for (const dir of [1, -1]) {
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.x = (dir * length) / 2;
    cap.rotation.y = (dir * Math.PI) / 2;
    // Reverse the winding on the far end so the normal faces outward and the grain reads
    // the same way round as the near end.
    if (dir < 0) cap.rotation.z = Math.PI;
    cap.castShadow = false;
    g.add(cap);
  }
  return g;
}

/**
 * Stacked log pile.
 *
 * Reference shows hexagonal-ish ricks of logs with the ends facing the road. Logs are
 * offset row to row so the pile interlocks instead of looking like a grid.
 *
 * Built as one `InstancedMesh` of a unit log (bark side + end-grain caps as geometry
 * groups), so a 26-log stack is two draw calls instead of 78 meshes.
 */
export function createLogStack(opts: {
  count: number;
  length: number;
  radius: number;
  rng: () => number;
  rows?: number;
}): THREE.Group {
  const { count, length, radius, rng } = opts;
  const rows = opts.rows ?? Math.max(2, Math.round(Math.sqrt(count)));
  const g = new THREE.Group();
  const perRow = Math.ceil(count / rows);
  const mats: THREE.Matrix4[] = [];
  let placed = 0;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();

  for (let r = 0; r < rows && placed < count; r++) {
    const inRow = Math.min(perRow, count - placed);
    for (let i = 0; i < inRow; i++) {
      const jitter = (rng() - 0.5) * 0.06;
      v.set(
        (rng() - 0.5) * 0.12,
        radius + r * radius * 1.82,
        (i - (inRow - 1) / 2) * radius * 2.05 + (r % 2 ? radius : 0) + jitter
      );
      e.set(0, (rng() - 0.5) * 0.05, 0);
      q.setFromEuler(e);
      sc.set(length, radius, radius);
      m.compose(v, q, sc);
      mats.push(m.clone());
      placed++;
    }
  }

  const inst = new THREE.InstancedMesh(getUnitLogGeometry(), [getMaterial('bark_pine'), getMaterial('log_endgrain')], mats.length);
  inst.name = 'physical-log-stack';
  inst.userData.collisionInstances = true;
  for (let i = 0; i < mats.length; i++) inst.setMatrixAt(i, mats[i]);
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.castShadow = true;
  inst.receiveShadow = true;
  g.add(inst);
  return g;
}

/** Unit log (length 1, radius 1, along X) with bark side + end-grain cap groups. Cached. */
let _unitLogGeo: THREE.BufferGeometry | null = null;
function getUnitLogGeometry(): THREE.BufferGeometry {
  if (_unitLogGeo) return _unitLogGeo;
  const side = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  // Typical log stack log is ~5.5 m long × ~0.32 m radius: tile bark along log length cleanly
  const sideUv = side.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < sideUv.count; i++) {
    sideUv.setXY(i, sideUv.getX(i), sideUv.getY(i) * 2.75);
  }
  sideUv.needsUpdate = true;
  side.rotateZ(Math.PI / 2);
  const capA = new THREE.CircleGeometry(1, 16);
  capA.rotateY(Math.PI / 2);
  capA.translate(0.5, 0, 0);
  const capB = new THREE.CircleGeometry(1, 16);
  capB.rotateY(-Math.PI / 2);
  capB.translate(-0.5, 0, 0);
  _unitLogGeo = mergeWithGroups([
    { geo: side, mat: 0 },
    { geo: capA, mat: 1 },
    { geo: capB, mat: 1 },
  ]);
  _unitLogGeo.userData.colliderShape = 'cylinder';
  _unitLogGeo.userData.colliderAxis = 'x';
  return _unitLogGeo;
}

/**
 * Merges geometries while preserving per-part material groups (for multi-material
 * instanced meshes). Parts are concatenated in order; groups are emitted per part.
 */
function mergeWithGroups(parts: Array<{ geo: THREE.BufferGeometry; mat: number }>): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const part of parts) {
    totalVerts += part.geo.attributes.position.count;
    totalIdx += part.geo.index ? part.geo.index.count : part.geo.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);
  const groups: Array<{ start: number; count: number; mat: number }> = [];
  let vOff = 0;
  let iOff = 0;
  for (const part of parts) {
    const g = part.geo;
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const u = g.attributes.uv as THREE.BufferAttribute;
    pos.set(p.array as Float32Array, vOff * 3);
    if (n) nor.set(n.array as Float32Array, vOff * 3);
    if (u) uv.set(u.array as Float32Array, vOff * 2);
    const gi = g.index;
    const start = iOff;
    if (gi) {
      const arr = gi.array as Uint32Array | Uint16Array;
      for (let i = 0; i < arr.length; i++) idx[iOff + i] = arr[i] + vOff;
      iOff += arr.length;
    } else {
      for (let i = 0; i < p.count; i++) idx[iOff + i] = i + vOff;
      iOff += p.count;
    }
    groups.push({ start, count: iOff - start, mat: part.mat });
    vOff += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  for (const gr of groups) out.addGroup(gr.start, gr.count, gr.mat);
  return out;
}

/** Sawn timber / plank bundle. */
export function createPlankBundle(opts: { count: number; rng: () => number }): THREE.Group {
  const { count, rng } = opts;
  const g = new THREE.Group();
  const mat = getMaterial('wood_planks');
  const layers = Math.ceil(count / 5);
  const plankGeo = applyBoxWorldUVs(new THREE.BoxGeometry(2.4, 0.09, 0.22), TILE_METRES.wood_planks);
  for (let l = 0; l < layers; l++) {
    for (let i = 0; i < 5; i++) {
      const plank = new THREE.Mesh(plankGeo, mat);
      plank.position.set(
        (rng() - 0.5) * 0.1,
        0.05 + l * 0.1,
        (i - 2) * 0.24 + (l % 2 ? 0.06 : 0)
      );
      plank.rotation.y = (rng() - 0.5) * 0.02;
      plank.castShadow = true;
      plank.receiveShadow = true;
      g.add(plank);
    }
  }
  const totalH = Math.max(0.12, layers * 0.1);
  g.userData.physicsEnvelope = {
    center: [0, totalH * 0.5, 0],
    halfExtents: [1.24, totalH * 0.5, 0.62],
  };
  return g;
}

/** Logging crane / forwarder arm seen in the log yard. */
export function createLoggingCrane(): THREE.Group {
  const g = new THREE.Group();
  const metal = plainMaterials.rustyMetal();
  const dark = plainMaterials.darkMetal();

  // Cab
  const cab = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(2.4, 2.2, 3.4), TILE_METRES.truck_paint),
    getMaterial('truck_paint')
  );
  cab.position.set(0, 1.1, 0);
  cab.castShadow = true;
  cab.receiveShadow = true;
  g.add(cab);

  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x1a2126,
    roughness: 0.16,
    metalness: 0.7,
  });
  const win = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.9, 1.3), windowMat);
  win.position.set(1.21, 1.5, 0.4);
  g.add(win);

  // Turret + main boom
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.62, 0.5, 10), dark);
  turret.position.set(-0.2, 2.45, -0.6);
  g.add(turret);

  const boom = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.36, 5.6), metal);
  boom.position.set(-0.2, 4.0, -2.4);
  boom.rotation.x = -0.52;
  boom.castShadow = true;
  g.add(boom);

  const stick = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.28, 4.2), metal);
  stick.position.set(-0.2, 5.35, -5.0);
  stick.rotation.x = 0.34;
  stick.castShadow = true;
  g.add(stick);

  // Hydraulic ram
  const ram = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 2.4, 8), dark);
  ram.position.set(-0.2, 3.1, -1.9);
  ram.rotation.x = 0.9;
  g.add(ram);

  // Grapple + hanging logs
  const grapple = new THREE.Group();
  const jaw = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.085, 6, 12, Math.PI), metal);
  jaw.rotation.y = Math.PI / 2;
  grapple.add(jaw);
  grapple.position.set(-0.2, 3.25, -6.6);
  g.add(grapple);

  for (let i = 0; i < 3; i++) {
    const log = createLog({ length: 3.0, radius: 0.19, rng: () => 0.5 });
    log.position.set(-0.2, 3.0 - i * 0.04, -6.6 + (i - 1) * 0.4);
    log.rotation.y = Math.PI / 2 + (i - 1) * 0.06;
    g.add(log);
  }

  // Hydraulic hose along the boom (curved tube)
  const hoseCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.2, 2.6, -0.4),
    new THREE.Vector3(-0.2, 3.6, -2.2),
    new THREE.Vector3(-0.2, 4.6, -4.2),
    new THREE.Vector3(-0.2, 5.2, -5.8),
  ]);
  const hose = new THREE.Mesh(new THREE.TubeGeometry(hoseCurve, 12, 0.035, 5), dark);
  g.add(hose);

  // Hook block hanging from the cable
  const block = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.4, 0.14), metal);
  block.position.set(-0.2, 3.15, -6.6);
  block.castShadow = true;
  g.add(block);

  // Cables
  const cableMat = new THREE.LineBasicMaterial({ color: 0x1b1b1b });
  const pts = [
    new THREE.Vector3(-0.2, 5.9, -6.4),
    new THREE.Vector3(-0.2, 3.4, -6.6),
  ];
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cableMat));

  return g;
}

/* ------------------------------------------------------------------ *
 * Structures
 * ------------------------------------------------------------------ */

/**
 * Palisade wall segment: vertical posts of varying height with a pointed top.
 *
 * Reference walls are made of round timber driven into the ground, tightly packed and
 * weathered grey. Varying the height per post is what stops it reading as a fence.
 */
export function createPalisadeSegment(opts: {
  length: number;
  height: number;
  rng: () => number;
}): THREE.Group {
  const { length, height, rng } = opts;
  const g = new THREE.Group();
  const postR = 0.13;
  const step = postR * 1.95;
  const count = Math.max(2, Math.floor(length / step));

  for (let i = 0; i < count; i++) {
    const h = height * (0.9 + rng() * 0.22);
    const post = new THREE.Mesh(
      applyCylinderWorldUVs(new THREE.CylinderGeometry(postR, postR * 1.06, h, 8, 1), postR, h, TILE_METRES.bark_pine),
      getMaterial('bark_pine')
    );
    post.position.set((i - (count - 1) / 2) * step, h / 2, (rng() - 0.5) * 0.05);
    post.rotation.z = (rng() - 0.5) * 0.04;
    post.castShadow = true;
    post.receiveShadow = true;
    g.add(post);

    // Pointed cap (decorative tip above post height)
    const cap = new THREE.Mesh(
      new THREE.ConeGeometry(postR * 1.02, postR * 2.4, 8),
      getMaterial('bark_pine')
    );
    cap.position.copy(post.position);
    cap.position.y = h + postR * 1.0;
    cap.userData.collisionExclude = true;
    g.add(cap);
  }

  // Horizontal rail behind the posts
  const rail = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(length, 0.16, 0.16), TILE_METRES.wood_planks),
    getMaterial('wood_planks')
  );
  rail.position.set(0, height * 0.55, -postR * 1.1);
  rail.castShadow = true;
  g.add(rail);

  return g;
}

/**
 * Timber watchtower — the centrepiece of the reference.
 *
 * Four splayed legs, cross-bracing, a railed platform and a pyramidal shingle roof, with
 * a ladder up one face. Kept intentionally chunky and hand-built looking.
 */
export function createWatchtower(opts: { height?: number } = {}): PropResult {
  const H = opts.height ?? 9.2;
  const g = new THREE.Group();
  const wood = getMaterial('wood_planks');
  const bark = getMaterial('bark_pine');
  const shingle = getMaterial('roof_shingle');

  const legSpread = 2.5;
  const legTop = 1.15;
  const legGeo = applyCylinderWorldUVs(
    new THREE.CylinderGeometry(0.19, 0.24, H, 10),
    0.22,
    H,
    TILE_METRES.bark_pine
  );

  // Splayed legs
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, bark);
      leg.position.set(sx * legSpread, H / 2, sz * legSpread);
      // Tilt inward toward the top
      leg.rotation.z = -sx * 0.055;
      leg.rotation.x = sz * 0.055;
      leg.castShadow = true;
      leg.receiveShadow = true;
      g.add(leg);
    }
  }

  // Cross bracing on all four faces, two bands
  for (const level of [0.32, 0.62]) {
    const y = H * level;
    const span = legSpread * 2;
    const braceGeo = applyBoxWorldUVs(new THREE.BoxGeometry(span * 1.02, 0.13, 0.13), TILE_METRES.wood_planks);
    for (let face = 0; face < 4; face++) {
      const a = face * (Math.PI / 2);
      const brace = new THREE.Mesh(braceGeo, wood);
      brace.position.set(Math.sin(a) * legSpread, y, Math.cos(a) * legSpread);
      brace.rotation.y = a;
      brace.rotation.z = (face % 2 ? 1 : -1) * 0.42;
      brace.castShadow = true;
      g.add(brace);
    }
  }

  // Platform
  const deckY = H * 0.78;
  const deck = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(legSpread * 2 + 1.0, 0.24, legSpread * 2 + 1.0), TILE_METRES.wood_planks),
    wood
  );
  deck.position.y = deckY;
  deck.castShadow = true;
  deck.receiveShadow = true;
  g.add(deck);

  // Railing
  const railTop = deckY + 1.05;
  const railW = legSpread * 2 + 1.0;
  const railGeo = applyBoxWorldUVs(new THREE.BoxGeometry(railW, 0.11, 0.11), TILE_METRES.wood_planks);
  const balGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.07, 1.0, 0.07), TILE_METRES.wood_planks);
  for (let face = 0; face < 4; face++) {
    const a = face * (Math.PI / 2);
    const rail = new THREE.Mesh(railGeo, wood);
    rail.position.set(Math.sin(a) * (railW / 2), railTop, Math.cos(a) * (railW / 2));
    rail.rotation.y = a;
    g.add(rail);

    // Balusters
    for (let i = 0; i < 7; i++) {
      const t = (i / 6 - 0.5) * railW;
      const b = new THREE.Mesh(balGeo, wood);
      b.position.set(
        Math.sin(a) * (railW / 2) + Math.cos(a) * t,
        deckY + 0.6,
        Math.cos(a) * (railW / 2) - Math.sin(a) * t
      );
      b.rotation.y = a;
      b.userData.collisionExclude = true;
      g.add(b);
    }
  }

  // Roof posts
  const roofPostGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.12, 1.5, 0.12), TILE_METRES.wood_planks);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(roofPostGeo, wood);
      p.position.set(sx * (railW / 2 - 0.1), railTop + 0.7, sz * (railW / 2 - 0.1));
      g.add(p);
    }
  }

  // Pyramidal shingle roof
  const roof = new THREE.Mesh(
    applyCylinderWorldUVs(new THREE.ConeGeometry(railW * 0.82, 1.35, 4), railW * 0.55, 2.5, TILE_METRES.roof_shingle),
    shingle
  );
  roof.position.y = railTop + 1.85;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  g.add(roof);

  // Knee braces under the deck corners
  const kneeGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.12, 1.1, 0.12), TILE_METRES.wood_planks);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const brace = new THREE.Mesh(kneeGeo, wood);
      brace.position.set(sx * (legTop + 0.55), deckY - 0.55, sz * (legTop + 0.55));
      brace.rotation.z = -sx * 0.7;
      brace.rotation.x = sz * 0.7;
      brace.castShadow = true;
      g.add(brace);
    }
  }

  // Rope coil + bucket on the deck
  const coil = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 6, 14), plainMaterials.rope());
  coil.position.set(railW * 0.3, deckY + 0.16, railW * 0.28);
  coil.rotation.x = Math.PI / 2;
  coil.userData.collisionExclude = true;
  g.add(coil);
  const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, 0.26, 10), plainMaterials.rustyMetal());
  bucket.position.set(-railW * 0.32, deckY + 0.25, -railW * 0.26);
  bucket.castShadow = true;
  bucket.userData.collisionExclude = true;
  g.add(bucket);

  // Ladder
  const ladder = new THREE.Group();
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, deckY, 0.09), wood);
    rail.position.set(sx * 0.34, deckY / 2, 0);
    ladder.add(rail);
  }
  for (let i = 1; i < 12; i++) {
    const rung = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.06, 0.06), wood);
    rung.position.set(0, (i / 12) * deckY, 0);
    ladder.add(rung);
  }
  ladder.position.set(0, 0, legSpread + 0.16);
  ladder.rotation.x = -0.06;
  g.add(ladder);

  return {
    root: g,
    colliders: [
      {
        minX: -legSpread - 0.3,
        maxX: legSpread + 0.3,
        minZ: -legSpread - 0.3,
        maxZ: legSpread + 0.3,
        height: 0.6,
      },
    ],
  };
}

/** Simple gabled cabin with porch — the building from the third still. */
export function createCabin(opts: {
  width?: number;
  depth?: number;
  wallHeight?: number;
  ruin?: boolean;
}): PropResult {
  const w = opts.width ?? 7.5;
  const d = opts.depth ?? 5.5;
  const h = opts.wallHeight ?? 2.9;
  const g = new THREE.Group();
  const wood = getTexturedNodeMaterial('wood_planks', getMaterial('wood_planks'));
  const bark = getTexturedNodeMaterial('bark_pine', getMaterial('bark_pine'));
  const shingle = getTexturedNodeMaterial('roof_shingle', getMaterial('roof_shingle'));
  const metal = getMaterial('corrugated_metal');

  // Walls as thin boxes so the plank texture reads
  const wallThickness = 0.16;
  const walls: Array<[number, number, number, number, number, number]> = [
    [w, h, wallThickness, 0, h / 2, -d / 2],
    [w, h, wallThickness, 0, h / 2, d / 2],
    [wallThickness, h, d, -w / 2, h / 2, 0],
    [wallThickness, h, d, w / 2, h / 2, 0],
  ];
  for (const [bw, bh, bd, x, y, z] of walls) {
    const wall = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(bw, bh, bd), TILE_METRES.wood_planks), wood);
    wall.position.set(x, y, z);
    wall.castShadow = true;
    wall.receiveShadow = true;
    g.add(wall);
  }

  // Gable ends
  for (const sz of [-1, 1]) {
    const gable = new THREE.Mesh(
      applyCylinderWorldUVs(new THREE.ConeGeometry(w * 0.72, 1.5, 3), w * 0.36, 1.5, TILE_METRES.wood_planks),
      wood
    );
    gable.position.set(0, h + 0.75, (sz * d) / 2);
    gable.rotation.y = Math.PI / 2;
    gable.castShadow = true;
    g.add(gable);
  }

  // Roof: two pitched slabs
  const roofPitch = 0.42;
  for (const sz of [-1, 1]) {
    const slab = new THREE.Mesh(
      applyBoxWorldUVs(new THREE.BoxGeometry(w + 1.0, 0.12, d * 0.62), TILE_METRES.roof_shingle),
      shingle
    );
    slab.position.set(0, h + 0.95, (sz * d) / 4.2);
    slab.rotation.x = sz * roofPitch;
    slab.castShadow = true;
    slab.receiveShadow = true;
    g.add(slab);
  }

  // Rusted corrugated sheets pegged onto one roof pitch
  for (let i = 0; i < 3; i++) {
    const sheet = new THREE.Mesh(
      applyBoxWorldUVs(new THREE.BoxGeometry(1.5, 0.05, 1.9), TILE_METRES.corrugated_metal),
      metal
    );
    sheet.position.set(-w * 0.28 + i * 1.45, h + 1.16, -d * 0.22);
    sheet.rotation.x = -roofPitch;
    sheet.rotation.z = (i - 1) * 0.02;
    sheet.userData.collisionExclude = true;
    g.add(sheet);
  }

  // Door + window openings (dark insets rather than holes, to stay cheap)
  const dark = new THREE.MeshStandardMaterial({ color: 0x120e0a, roughness: 1 });
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.95, 2.0, 0.06), dark);
  door.position.set(0, 1.0, d / 2 + 0.02);
  door.userData.collisionExclude = true;
  g.add(door);

  // One window is lit from inside — the warm rectangle in the reference stills.
  const litGlass = new THREE.MeshStandardMaterial({
    color: 0x2a1c0c, emissive: 0xff9a3c, emissiveIntensity: 0.85, roughness: 0.4,
  });
  for (const [x, y, lit] of [[-w * 0.3, 1.75, false], [w * 0.3, 1.75, true]] as const) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.8, 0.06), lit ? litGlass : dark);
    win.position.set(x, y, d / 2 + 0.02);
    win.userData.collisionExclude = true;
    g.add(win);
    const frame = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(0.95, 0.9, 0.04), TILE_METRES.wood_planks), wood);
    frame.position.set(x, y, d / 2 + 0.01);
    frame.userData.collisionExclude = true;
    g.add(frame);
    // Mullions: cross bars dividing the pane
    const mullV = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.8, 0.03), wood);
    mullV.position.set(x, y, d / 2 + 0.055);
    mullV.userData.collisionExclude = true;
    g.add(mullV);
    const mullH = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.05, 0.03), wood);
    mullH.position.set(x, y, d / 2 + 0.055);
    mullH.userData.collisionExclude = true;
    g.add(mullH);
    // Sill
    const sill = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.07, 0.14), wood);
    sill.position.set(x, y - 0.48, d / 2 + 0.05);
    sill.userData.collisionExclude = true;
    g.add(sill);
  }

  // Door handle + porch steps
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 0.05), plainMaterials.darkMetal());
  handle.position.set(0.32, 1.05, d / 2 + 0.07);
  handle.userData.collisionExclude = true;
  g.add(handle);

  // Corner boards hiding the wall joints
  const cornerBoardGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.18, h, 0.18), TILE_METRES.wood_planks);
  for (const sx of [-1, 1]) {
    const board = new THREE.Mesh(cornerBoardGeo, wood);
    board.position.set(sx * (w / 2 - 0.02), h / 2, d / 2 - 0.02);
    board.castShadow = true;
    board.userData.collisionExclude = true;
    g.add(board);
  }

  // Textured granite stone foundation strip
  const found = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(w + 0.1, 0.22, d + 0.1), TILE_METRES.rock_granite),
    getMaterial('rock_granite')
  );
  found.position.y = 0.11;
  found.receiveShadow = true;
  g.add(found);

  // Firewood stack beside the porch
  const firewood = createLogStack({ count: 9, length: 1.1, radius: 0.11, rng: () => 0.5, rows: 3 });
  firewood.position.set(w * 0.42, 0.22, d / 2 + 1.0);
  firewood.rotation.y = Math.PI / 2;
  g.add(firewood);

  // Porch
  const porchDepth = 1.9;
  const porch = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(w * 0.9, 0.14, porchDepth), TILE_METRES.wood_planks),
    wood
  );
  porch.position.set(0, 0.42, d / 2 + porchDepth / 2);
  porch.receiveShadow = true;
  porch.castShadow = true;
  g.add(porch);

  // Accessible two-tier front stair leading onto the porch
  const step = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(1.4, 0.2, 0.45), TILE_METRES.wood_planks),
    wood
  );
  step.position.set(0, 0.1, d / 2 + porchDepth + 0.22);
  step.castShadow = true;
  step.receiveShadow = true;
  g.add(step);

  // Porch posts + roof
  const porchPostGeo = applyCylinderWorldUVs(new THREE.CylinderGeometry(0.075, 0.085, 2.3, 8), 0.08, 2.3, TILE_METRES.bark_pine);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(porchPostGeo, bark);
    post.position.set(sx * (w * 0.42), 1.55, d / 2 + porchDepth - 0.15);
    post.castShadow = true;
    g.add(post);
  }
  const porchRoof = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(w * 0.95, 0.1, porchDepth + 0.4), TILE_METRES.roof_shingle),
    shingle
  );
  porchRoof.position.set(0, 2.72, d / 2 + porchDepth / 2);
  porchRoof.rotation.x = 0.1;
  porchRoof.castShadow = true;
  g.add(porchRoof);

  // Railing balusters
  const porchBalGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.06, 0.8, 0.06), TILE_METRES.wood_planks);
  for (let i = 0; i < 6; i++) {
    const bal = new THREE.Mesh(porchBalGeo, wood);
    bal.position.set(-w * 0.42 + (i / 5) * w * 0.28, 0.92, d / 2 + porchDepth);
    bal.userData.collisionExclude = true;
    g.add(bal);
  }

  // Porch lantern (the warm glow in the reference)
  const lanternBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.26, 0.18),
    plainMaterials.lanternGlow()
  );
  lanternBody.position.set(-w * 0.3, 2.35, d / 2 + 0.12);
  lanternBody.userData.collisionExclude = true;
  g.add(lanternBody);

  const lantern = new THREE.PointLight(0xffb861, 2.6, 9, 1.8);
  lantern.position.copy(lanternBody.position);
  lantern.castShadow = false;
  g.add(lantern);

  // Chimney
  const chimney = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(0.55, 1.6, 0.55), TILE_METRES.corrugated_metal),
    getMaterial('corrugated_metal')
  );
  chimney.position.set(w * 0.3, h + 1.5, -d * 0.2);
  chimney.castShadow = true;
  g.add(chimney);

  // Ruin variant: strip the roof sheets, add broken wall gaps
  if (opts.ruin) {
    porchRoof.visible = false;
    porchRoof.userData.collisionExclude = true;
  }

  return {
    root: g,
    colliders: [{ minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2, height: h }],
  };
}

/** Corrugated tool shed / container seen around the compound. */
export function createShed(opts: { width?: number; depth?: number; height?: number } = {}): PropResult {
  const w = opts.width ?? 3.2;
  const d = opts.depth ?? 2.6;
  const h = opts.height ?? 2.3;
  const g = new THREE.Group();
  const metal = getMaterial('corrugated_metal');
  const wood = getMaterial('wood_planks');

  const body = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(w, h, d), TILE_METRES.corrugated_metal), metal);
  body.position.y = h / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const roof = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(w + 0.25, 0.09, d + 0.25), TILE_METRES.corrugated_metal), metal);
  roof.position.y = h + 0.03;
  roof.rotation.z = 0.03;
  roof.castShadow = true;
  g.add(roof);

  const door = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(w * 0.5, h * 0.82, 0.05), TILE_METRES.wood_planks), wood);
  door.position.set(0, h * 0.41, d / 2 + 0.03);
  door.userData.collisionExclude = true;
  g.add(door);

  // Door frame + hinges + padlock hasp
  const frameMat = plainMaterials.darkMetal();
  for (const sx of [-1, 1]) {
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.09, h * 0.86, 0.07), frameMat);
    jamb.position.set(sx * (w * 0.26), h * 0.43, d / 2 + 0.03);
    jamb.userData.collisionExclude = true;
    g.add(jamb);
  }
  for (const hy of [h * 0.62, h * 0.24]) {
    const hinge = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.03), frameMat);
    hinge.position.set(-w * 0.22, hy, d / 2 + 0.07);
    hinge.userData.collisionExclude = true;
    g.add(hinge);
  }
  const hasp = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.03), frameMat);
  hasp.position.set(w * 0.2, h * 0.45, d / 2 + 0.07);
  hasp.userData.collisionExclude = true;
  g.add(hasp);

  // Ridge cap along the roof
  const ridge = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(w + 0.3, 0.07, 0.22), TILE_METRES.corrugated_metal), metal);
  ridge.position.y = h + 0.08;
  ridge.userData.collisionExclude = true;
  g.add(ridge);

  // Rust streaks running down from the roofline
  const streakMat = new THREE.MeshStandardMaterial({
    color: 0x4a2c16, roughness: 1, transparent: true, opacity: 0.5,
    polygonOffset: true, polygonOffsetFactor: -1,
  });
  for (let i = 0; i < 4; i++) {
    const streak = new THREE.Mesh(new THREE.PlaneGeometry(0.09 + (i % 3) * 0.04, h * 0.55), streakMat);
    streak.position.set(-w * 0.36 + i * (w * 0.24), h * 0.45, d / 2 + 0.012);
    g.add(streak);
  }

  return {
    root: g,
    colliders: [{ minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2, height: h }],
  };
}

/**
 * Sandbag barricade with optional barbed-wire posts.
 *
 * Bags are squashed spheres laid in running-bond courses, which matches how the
 * reference barricades are stacked far better than boxes do.
 */
export function createSandbagBarricade(opts: {
  length: number;
  rng: () => number;
  wire?: boolean;
}): PropResult {
  const { length, rng } = opts;
  const g = new THREE.Group();
  const bagMat = getMaterial('sandbag_burlap');
  const bagGeo = new THREE.SphereGeometry(0.26, 8, 6);
  const bagUv = bagGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < bagUv.count; i++) {
    bagUv.setXY(i, bagUv.getX(i) * 1.4, bagUv.getY(i) * 1.4);
  }
  bagUv.needsUpdate = true;

  const bagW = 0.52;
  const perCourse = Math.max(1, Math.floor(length / bagW));
  const courses = 3;

  for (let c = 0; c < courses; c++) {
    for (let i = 0; i < perCourse; i++) {
      // Two rows deep so the wall has real thickness from the side
      for (const rowZ of [-0.14, 0.14]) {
        const bag = new THREE.Mesh(bagGeo, bagMat);
        bag.scale.set(1.0, 0.52, 0.72);
        bag.position.set(
          (i - (perCourse - 1) / 2) * bagW + (c % 2 ? bagW * 0.5 : 0),
          0.19 + c * 0.2,
          rowZ + (rng() - 0.5) * 0.04
        );
        bag.rotation.y = (rng() - 0.5) * 0.22;
        bag.rotation.z = (rng() - 0.5) * 0.1;
        bag.castShadow = true;
        bag.receiveShadow = true;
        g.add(bag);
      }
    }
  }

  // A few loose bags dropped on top and beside the wall
  for (let i = 0; i < 4; i++) {
    const bag = new THREE.Mesh(bagGeo, bagMat);
    bag.scale.set(1.0, 0.52, 0.72);
    bag.position.set((rng() - 0.5) * length * 0.7, 0.72 + rng() * 0.08, (rng() - 0.5) * 0.2);
    bag.rotation.set((rng() - 0.5) * 0.3, rng() * Math.PI, (rng() - 0.5) * 0.3);
    bag.castShadow = true;
    g.add(bag);
  }

  if (opts.wire) {
    const postMat = getMaterial('bark_pine');
    const postGeo = applyCylinderWorldUVs(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 6), 0.055, 1.1, TILE_METRES.bark_pine);
    for (let i = 0; i <= 2; i++) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set((i - 1) * (length / 2.4), 0.75, 0.18);
      post.rotation.z = (rng() - 0.5) * 0.12;
      g.add(post);
    }
    // Barbed wire: thin twisted lines between posts
    const wireMat = new THREE.LineBasicMaterial({ color: 0x2c2c2c });
    for (let band = 0; band < 2; band++) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        pts.push(
          new THREE.Vector3((t - 0.5) * (length * 0.86), 0.95 - band * 0.16 + Math.sin(t * 40) * 0.012, 0.18)
        );
      }
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat));
    }
  }

  // Smooth tight envelope collider for Rapier (prevents bumpy 100-sphere snags while keeping visual mesh BVH raycastable)
  g.userData.physicsEnvelope = {
    center: [0, 0.37, 0],
    halfExtents: [length * 0.5 + 0.15, 0.37, 0.34],
  };

  return {
    root: g,
    colliders: [{ minX: -length / 2, maxX: length / 2, minZ: -0.3, maxZ: 0.3, height: 0.7 }],
  };
}

/* ------------------------------------------------------------------ *
 * Vehicles
 * ------------------------------------------------------------------ */

/**
 * Olive military truck / flatbed (the convoy of wrecked trucks bottom-left of the reference).
 * Deliberately blocky — read at gameplay distance, the silhouette and colour do the work.
 */
export function createTruck(opts: { variant?: 'flatbed' | 'wreck'; rng: () => number }): PropResult {
  const wreck = opts.variant === 'wreck';
  const rng = opts.rng;
  const g = new THREE.Group();
  const paint = getMaterial('truck_paint');
  const dark = plainMaterials.darkMetal();
  const glass = new THREE.MeshStandardMaterial({
    color: 0x141a1c,
    roughness: 0.2,
    metalness: 0.6,
    transparent: true,
    opacity: wreck ? 0.35 : 0.9,
  });

  const chassisY = 0.78;

  // Cab
  const cab = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(2.1, 1.5, 2.0), TILE_METRES.truck_paint), paint);
  cab.position.set(0, chassisY + 0.82, 1.5);
  cab.castShadow = true;
  cab.receiveShadow = true;
  g.add(cab);

  const hood = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(2.0, 0.85, 1.3), TILE_METRES.truck_paint), paint);
  hood.position.set(0, chassisY + 0.45, 2.85);
  hood.castShadow = true;
  g.add(hood);

  // Windscreen
  const screen = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.62, 0.06), glass);
  screen.position.set(0, chassisY + 1.24, 2.5);
  screen.rotation.x = -0.16;
  screen.userData.collisionExclude = true;
  g.add(screen);

  // Grille + bumper
  const grille = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.5, 0.1), dark);
  grille.position.set(0, chassisY + 0.42, 3.52);
  grille.userData.collisionExclude = true;
  g.add(grille);
  const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.18, 0.16), dark);
  bumper.position.set(0, chassisY + 0.06, 3.56);
  g.add(bumper);

  // Bed
  const bedLength = wreck ? 3.4 : 3.9;
  const bed = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(2.2, 0.22, bedLength), TILE_METRES.truck_paint), paint);
  bed.position.set(0, chassisY + 0.42, -1.6);
  bed.castShadow = true;
  bed.receiveShadow = true;
  g.add(bed);

  // Bed side walls
  const bedSideGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.09, 0.55, bedLength), TILE_METRES.truck_paint);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(bedSideGeo, paint);
    side.position.set(sx * 1.06, chassisY + 0.7, -1.6);
    side.castShadow = true;
    g.add(side);
  }
  const tail = new THREE.Mesh(applyBoxWorldUVs(new THREE.BoxGeometry(2.2, 0.55, 0.09), TILE_METRES.truck_paint), paint);
  tail.position.set(0, chassisY + 0.7, -1.6 - bedLength / 2);
  g.add(tail);

  // Wheels
  const wheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.32, 12);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x161514, roughness: 0.95 });
  const wheelPositions: Array<[number, number]> = [
    [-1.0, 2.3], [1.0, 2.3], [-1.0, -1.3], [1.0, -1.3], [-1.0, -2.4], [1.0, -2.4],
  ];
  for (const [x, z] of wheelPositions) {
    const wheel = new THREE.Mesh(wheelGeo, wheelMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x, 0.46, z);
    wheel.castShadow = true;
    g.add(wheel);
  }

  // Wheel hubs
  const hubGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.34, 8);
  for (const [x, z] of wheelPositions) {
    const hub = new THREE.Mesh(hubGeo, dark);
    hub.rotation.z = Math.PI / 2;
    hub.position.set(x, 0.46, z);
    hub.userData.collisionExclude = true;
    g.add(hub);
  }

  // Side mirrors on stalks
  for (const sx of [-1, 1]) {
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 5), dark);
    stalk.position.set(sx * 1.12, chassisY + 1.35, 2.35);
    stalk.rotation.z = sx * 0.5;
    stalk.userData.collisionExclude = true;
    g.add(stalk);
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.18), dark);
    mirror.position.set(sx * 1.22, chassisY + 1.5, 2.35);
    mirror.userData.collisionExclude = true;
    g.add(mirror);
  }

  // Vertical exhaust stack behind the cab
  const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.9, 8), dark);
  exhaust.position.set(0.95, chassisY + 1.3, 0.35);
  exhaust.castShadow = true;
  g.add(exhaust);

  // Fuel tank under the bed
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 1.4, 10), dark);
  tank.rotation.x = Math.PI / 2;
  tank.position.set(-0.7, 0.42, 0.2);
  g.add(tank);

  // Spare wheel on the bed side
  const spare = new THREE.Mesh(wheelGeo, wheelMat);
  spare.position.set(1.08, chassisY + 0.75, -2.6);
  spare.userData.collisionExclude = true;
  g.add(spare);

  // Headlights (pale lenses; wrecks have one smashed)
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xd8d2b8, roughness: 0.25, metalness: 0.3,
    emissive: wreck ? 0x000000 : 0xfff2c0, emissiveIntensity: wreck ? 0 : 0.25,
  });
  for (const sx of [-1, 1]) {
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 10), lensMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(sx * 0.72, chassisY + 0.5, 3.53);
    lens.userData.collisionExclude = true;
    g.add(lens);
  }

  // Cargo in the bed
  if (!wreck) {
    const bundle = createPlankBundle({ count: 10, rng });
    bundle.position.set(0, chassisY + 0.55, -1.6);
    g.add(bundle);
  }

  // Wrecks lean and sag
  if (wreck) {
    g.rotation.z = (rng() - 0.5) * 0.16;
    g.rotation.x = (rng() - 0.5) * 0.08;
    g.position.y = -0.1;
  }

  return {
    root: g,
    colliders: [{ minX: -1.2, maxX: 1.2, minZ: -3.6, maxZ: 3.6, height: 1.6 }],
  };
}

/** Wooden pallet. */
export function createPallet(opts: { rng: () => number }): THREE.Group {
  const g = new THREE.Group();
  const wood = getMaterial('wood_planks');
  const slatGeo = applyBoxWorldUVs(new THREE.BoxGeometry(1.15, 0.05, 0.16), TILE_METRES.wood_planks);
  const bearerGeo = applyBoxWorldUVs(new THREE.BoxGeometry(1.15, 0.14, 0.12), TILE_METRES.wood_planks);
  for (let i = 0; i < 5; i++) {
    const slat = new THREE.Mesh(slatGeo, wood);
    slat.position.set(0, 0.16, (i - 2) * 0.22);
    slat.castShadow = true;
    g.add(slat);
  }
  for (const sx of [-1, 0, 1]) {
    const bearer = new THREE.Mesh(bearerGeo, wood);
    bearer.position.set(0, 0.07, sx * 0.42);
    g.add(bearer);
  }

  let hasCrate = false;
  // Half the pallets carry a crate — stacked supply staging
  if (opts.rng() > 0.5) {
    hasCrate = true;
    const crate = new THREE.Mesh(
      applyBoxWorldUVs(new THREE.BoxGeometry(0.85, 0.55, 0.7), TILE_METRES.wood_planks),
      wood
    );
    crate.position.set((opts.rng() - 0.5) * 0.1, 0.46, (opts.rng() - 0.5) * 0.08);
    crate.rotation.y = (opts.rng() - 0.5) * 0.15;
    crate.castShadow = true;
    crate.receiveShadow = true;
    g.add(crate);
    const stencil = createStencil(opts.rng() > 0.5 ? 'SUPPLY' : 'RATIONS', 0.5);
    stencil.position.copy(crate.position);
    stencil.position.z += 0.36;
    stencil.position.y -= 0.02;
    stencil.userData.collisionExclude = true;
    g.add(stencil);
  }
  if (!hasCrate) {
    g.userData.physicsEnvelope = {
      center: [0, 0.095, 0],
      halfExtents: [0.58, 0.095, 0.52],
    };
  }
  return g;
}

/** Tarped crate — the covered boxes beside the road in the second still. */
export function createTarpedCrate(opts: { size: number; rng: () => number }): THREE.Group {
  const { size, rng } = opts;
  const g = new THREE.Group();

  const crate = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(size, size * 0.8, size * 0.9), TILE_METRES.wood_planks),
    getMaterial('wood_planks')
  );
  crate.position.y = (size * 0.8) / 2;
  crate.castShadow = true;
  crate.receiveShadow = true;
  g.add(crate);

  // Corner battens + top/bottom rails: what makes a crate read as a crate
  const battenMat = getMaterial('wood_planks');
  const bw = size * 0.09;
  const battenGeo = applyBoxWorldUVs(new THREE.BoxGeometry(bw, size * 0.8, bw), TILE_METRES.wood_planks);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const batten = new THREE.Mesh(battenGeo, battenMat);
      batten.position.set(sx * (size / 2 - bw / 2), (size * 0.8) / 2, sz * (size * 0.45 - bw / 2));
      batten.castShadow = true;
      batten.userData.collisionExclude = true;
      g.add(batten);
    }
  }
  const railGeo = applyBoxWorldUVs(new THREE.BoxGeometry(size + 0.02, bw, size * 0.9 + 0.02), TILE_METRES.wood_planks);
  for (const ry of [size * 0.06, size * 0.74]) {
    const rail = new THREE.Mesh(railGeo, battenMat);
    rail.position.y = ry;
    rail.userData.collisionExclude = true;
    g.add(rail);
  }

  // Stencilled supply marking on the front face
  const stencil = createStencil(rng() > 0.5 ? 'SUPPLY' : 'AMMO 7.62', size * 0.62);
  stencil.position.set(0, size * 0.42, size * 0.45 + 0.012);
  stencil.userData.collisionExclude = true;
  g.add(stencil);

  // Tarp: draped over the top of the crate.
  const panelGeo = new THREE.PlaneGeometry(size * 1.12, size * 1.02, 6, 6);
  {
    const pos = panelGeo.attributes.position as THREE.BufferAttribute;
    const foldFreq = 2.2 + rng() * 1.6;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i) / (size * 1.12);
      const py = pos.getY(i) / (size * 1.02);
      const sag = -0.055 * size * (1 - px * px) * (1 - py * py);
      const fold = 0.012 * size * Math.sin(px * foldFreq * Math.PI) * Math.cos(py * foldFreq * 0.8 * Math.PI);
      pos.setZ(i, sag + fold);
    }
    pos.needsUpdate = true;
    panelGeo.computeVertexNormals();
  }
  const tarp = new THREE.Mesh(panelGeo, getMaterial('canvas_tarp'));
  tarp.rotation.x = -Math.PI / 2;
  tarp.position.y = size * 0.8 + 0.01;
  tarp.rotation.z = (rng() - 0.5) * 0.06;
  tarp.castShadow = true;
  tarp.receiveShadow = true;
  tarp.userData.collisionExclude = true;
  g.add(tarp);

  const skirt = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 1.12, size * 0.42),
    getMaterial('canvas_tarp')
  );
  skirt.position.set(0, size * 0.62, size * 0.5);
  skirt.rotation.x = 0.16;
  skirt.rotation.z = (rng() - 0.5) * 0.05;
  skirt.castShadow = true;
  skirt.userData.collisionExclude = true;
  g.add(skirt);

  // Rope tie
  const rope = new THREE.Mesh(
    new THREE.TorusGeometry(size * 0.42, 0.022, 5, 12),
    plainMaterials.rope()
  );
  rope.position.y = size * 0.52;
  rope.rotation.x = Math.PI / 2;
  rope.userData.collisionExclude = true;
  g.add(rope);

  return g;
}

/** Oil drum. */
export function createBarrel(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    applyCylinderWorldUVs(new THREE.CylinderGeometry(0.29, 0.29, 0.86, 14), 0.29, 0.86, TILE_METRES.corrugated_metal),
    getMaterial('corrugated_metal')
  );
  body.position.y = 0.43;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  for (const y of [0.18, 0.43, 0.68]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.022, 5, 14), plainMaterials.rustyMetal());
    ring.position.y = y;
    ring.rotation.x = Math.PI / 2;
    ring.userData.collisionExclude = true;
    g.add(ring);
  }

  // Lid + bung hole
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.29, 0.05, 12), plainMaterials.rustyMetal());
  lid.position.y = 0.885;
  lid.castShadow = true;
  lid.userData.collisionExclude = true;
  g.add(lid);
  const bung = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 8), plainMaterials.darkMetal());
  bung.position.set(0.12, 0.915, 0.05);
  bung.userData.collisionExclude = true;
  g.add(bung);

  return g;
}

/** Concrete jersey barrier using weathered granite-aggregate PBR texture. */
export function createJerseyBarrier(): THREE.Group {
  const g = new THREE.Group();
  const concrete = getMaterial('rock_granite');
  const m = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(2.0, 0.85, 0.55), TILE_METRES.rock_granite),
    concrete
  );
  m.position.y = 0.425;
  m.castShadow = true;
  m.receiveShadow = true;
  g.add(m);

  // Lifting slots (dark insets) + a couple of exposed rebar stubs
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3a3833, roughness: 1 });
  for (const sx of [-0.55, 0.55]) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.07, 0.1), darkMat);
    slot.position.set(sx, 0.72, 0.24);
    slot.userData.collisionExclude = true;
    g.add(slot);
  }
  const rebarMat = plainMaterials.rustyMetal();
  for (const sx of [-0.8, 0.3]) {
    const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 5), rebarMat);
    stub.position.set(sx, 0.88, 0.05);
    stub.rotation.z = (sx > 0 ? 1 : -1) * 0.25;
    stub.userData.collisionExclude = true;
    g.add(stub);
  }
  return g;
}

/** Fallen mossy log lying across the ground. */
export function createFallenLog(opts: { length: number; radius: number; rng: () => number }): THREE.Group {
  const { length, radius, rng } = opts;
  const g = new THREE.Group();
  const log = createLog({ length, radius, rng });
  log.position.y = radius * 0.8;
  log.rotation.y = rng() * 0.3;
  g.add(log);

  // Uprooted root plate
  const root = new THREE.Mesh(
    applyCylinderWorldUVs(new THREE.CylinderGeometry(radius * 3.2, radius * 2.4, 0.18, 9), radius * 2.8, 0.18, TILE_METRES.bark_pine),
    getMaterial('bark_pine')
  );
  root.rotation.z = Math.PI / 2;
  root.position.set(-length / 2, radius * 1.6, 0);
  root.castShadow = true;
  g.add(root);

  return g;
}

/* ------------------------------------------------------------------ *
 * Site debris and infrastructure
 * ------------------------------------------------------------------ */

/**
 * Scattered ground debris — offcut boards, bark chunks and rocks.
 * Excluded from physics colliders so tiny wood chips never snag footsteps.
 */
export function createDebrisScatter(opts: {
  count: number;
  radius: number;
  center: [number, number];
  rng: () => number;
}): THREE.Group {
  const { count, radius, center, rng } = opts;
  const g = new THREE.Group();
  g.name = 'debris-scatter';
  g.userData.collisionExclude = true;

  const boardGeo = applyBoxWorldUVs(new THREE.BoxGeometry(1, 0.045, 0.16), TILE_METRES.wood_planks);
  const chunkGeo = applyBoxWorldUVs(new THREE.DodecahedronGeometry(0.16, 0), TILE_METRES.bark_pine);
  const plankMat = getMaterial('wood_planks');
  const barkMat = getMaterial('bark_pine');

  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.pow(rng(), 0.6) * radius;
    const x = center[0] + Math.cos(a) * d;
    const z = center[1] + Math.sin(a) * d;

    if (rng() > 0.45) {
      // Offcut board
      const len = 0.4 + rng() * 1.6;
      const m = new THREE.Mesh(boardGeo, plankMat);
      m.scale.set(len, 1, 0.7 + rng() * 0.9);
      m.position.set(x, 0.03 + rng() * 0.02, z);
      m.rotation.y = rng() * Math.PI * 2;
      m.rotation.z = (rng() - 0.5) * 0.06;
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    } else {
      // Bark chunk / stone
      const m = new THREE.Mesh(chunkGeo, barkMat);
      const sc = 0.4 + rng() * 1.5;
      m.scale.set(sc, sc * (0.4 + rng() * 0.4), sc * (0.7 + rng() * 0.6));
      m.position.set(x, 0.06 * sc, z);
      m.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
  }
  return g;
}

/**
 * Timber utility pole with crossarm and sagging wires.
 */
export function createUtilityPole(opts: { height: number; rng: () => number }): THREE.Group {
  const { height } = opts;
  const g = new THREE.Group();
  const wood = getMaterial('bark_pine');
  const metal = plainMaterials.darkMetal();

  const pole = new THREE.Mesh(
    applyCylinderWorldUVs(new THREE.CylinderGeometry(0.13, 0.19, height, 8), 0.16, height, TILE_METRES.bark_pine),
    wood
  );
  pole.position.y = height / 2;
  pole.castShadow = true;
  g.add(pole);

  // Crossarm
  const arm = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(1.9, 0.11, 0.11), TILE_METRES.bark_pine),
    wood
  );
  arm.position.y = height - 0.55;
  arm.castShadow = true;
  g.add(arm);

  // Insulators
  for (const sx of [-0.8, 0, 0.8]) {
    const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.14, 6), metal);
    ins.position.set(sx, height - 0.44, 0);
    ins.userData.collisionExclude = true;
    g.add(ins);
  }

  // Second, lower crossarm
  const arm2 = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(1.4, 0.09, 0.09), TILE_METRES.bark_pine),
    wood
  );
  arm2.position.y = height - 1.5;
  arm2.castShadow = true;
  g.add(arm2);

  // Guy wire to a ground anchor
  const guyMat = new THREE.LineBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.8 });
  const guyPts = [
    new THREE.Vector3(0, height - 1.2, 0),
    new THREE.Vector3(1.6, 0.05, 1.6),
  ];
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(guyPts), guyMat));
  const anchor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.25, 0.3), plainMaterials.darkMetal());
  anchor.position.set(1.6, 0.08, 1.6);
  g.add(anchor);

  // Transformer can on some poles
  if (opts.rng() > 0.55) {
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.7, 10), metal);
    can.position.set(0.28, height - 1.35, 0);
    can.castShadow = true;
    g.add(can);
  }

  return g;
}

/** Sagging catenary wire between two world-space points. */
export function createWireSpan(
  a: THREE.Vector3,
  b: THREE.Vector3,
  sag = 0.5
): THREE.Line {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    // Parabolic sag
    p.y -= Math.sin(t * Math.PI) * sag;
    pts.push(p);
  }
  const mat = new THREE.LineBasicMaterial({ color: 0x1e1e1e, transparent: true, opacity: 0.85 });
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
}

/**
 * Large utility tarpaulin draped over stacked timber.
 *
 * The authored canvas_tarp is a full tarpaulin (stitched hem + brass grommets at roughly
 * 5% of the panel). At that ratio the physical grommet diameter equals `0.049 * span`, so
 * a 1.2 m crate cover would show 6 cm grommets — far too large. Used at 4-6 m span instead
 * the hardware lands at 2 cm, which is correct, so the tarp goes on bulk timber stacks
 * where it also matches the references (covered plank piles in the log yard).
 */
export function createTarpedStack(opts: { rng: () => number }): THREE.Group {
  const { rng } = opts;
  const g = new THREE.Group();
  const span = 4.6 + rng() * 1.2;

  // Stacked bundle underneath
  const bundle = createPlankBundle({ count: 16, rng });
  bundle.scale.set(1.7, 1, 3.4);
  g.add(bundle);

  // Draped tarp: subdivided plane sagging over the stack
  const geo = new THREE.PlaneGeometry(span, span * 0.78, 10, 10);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i) / span;
    const py = pos.getY(i) / (span * 0.78);
    // Ridge along the middle so it drapes over the stack rather than lying flat
    const ridge = 0.42 * (1 - Math.abs(px) * 2) * (1 - py * py);
    const sag = -0.10 * (1 - px * px);
    const fold = 0.03 * Math.sin(px * 7.3) * Math.cos(py * 5.1);
    pos.setZ(i, ridge + sag + fold);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();

  const tarp = new THREE.Mesh(geo, getMaterial('canvas_tarp'));
  tarp.rotation.x = -Math.PI / 2;
  tarp.position.y = 0.62;
  tarp.castShadow = true;
  tarp.receiveShadow = true;
  g.add(tarp);

  // Two hem flaps hanging over the long edges
  for (const sz of [-1, 1]) {
    const flap = new THREE.Mesh(new THREE.PlaneGeometry(span, 0.42), getMaterial('canvas_tarp'));
    flap.position.set(0, 0.42, sz * (span * 0.78) / 2);
    flap.rotation.x = sz * 0.2;
    flap.castShadow = true;
    g.add(flap);
  }

  // Tie-down rope from grommet to a ground stake
  const ropeMat = plainMaterials.rope();
  for (const sx of [-1, 1]) {
    const rope = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 1.4, 5),
      ropeMat
    );
    rope.position.set(sx * span * 0.46, 0.45, span * 0.44);
    rope.rotation.z = sx * 0.35;
    rope.rotation.x = -0.4;
    g.add(rope);
  }

  return g;
}

/* ------------------------------------------------------------------ */
/* Detail helpers: contact shadows, sawdust, stumps, reeds, puddles    */
/* ------------------------------------------------------------------ */

let _contactTex: THREE.Texture | null = null;

/** Soft radial-gradient blob used as a fake ambient-occlusion contact shadow. */
function getContactTexture(): THREE.Texture {
  if (_contactTex) return _contactTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.62)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.34)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  _contactTex = new THREE.CanvasTexture(c);
  return _contactTex;
}

/**
 * Fake contact shadow: a dark gradient quad laid on the ground under a prop.
 *
 * The shadow map is a tight 52 m box around the player, so props outside it get no
 * grounding at all and float. A soft blob under every hero prop anchors it cheaply —
 * the standard trick for overcast scenes where real shadows are weak anyway.
 */
const _contactMats = new Map<number, THREE.MeshBasicMaterial>();
export function createContactShadow(size: number, opacity = 0.5): THREE.Mesh {
  let mat = _contactMats.get(opacity);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({
      map: getContactTexture(),
      transparent: true,
      opacity,
      depthWrite: false,
      color: 0x000000,
    });
    _contactMats.set(opacity, mat);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.006;
  m.renderOrder = 1;
  return m;
}

let _sawdustMat: THREE.MeshStandardMaterial | null = null;
function getSawdustMaterial(): THREE.MeshStandardMaterial {
  if (!_sawdustMat) _sawdustMat = new THREE.MeshStandardMaterial({ color: 0xb39b6e, roughness: 1 });
  return _sawdustMat;
}

/** Pale sawdust pile under a log stack — the tell-tale sign of a worked yard. */
export function createSawdustPile(radius: number): THREE.Mesh {
  const geo = new THREE.ConeGeometry(radius, radius * 0.32, 12, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const n = 1 + (Math.sin(x * 9.1) + Math.cos(z * 7.3)) * 0.05;
    pos.setX(i, x * n);
    pos.setZ(i, z * n);
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, getSawdustMaterial());
  m.name = 'decorative-sawdust-pile';
  m.userData.collisionExclude = true;
  m.position.y = radius * 0.14;
  m.receiveShadow = true;
  return m;
}

/** Unit stump (radius 1, height 1) with bark side + end-grain top. Cached. */
let _stumpGeo: THREE.BufferGeometry | null = null;
function getStumpGeometry(): THREE.BufferGeometry {
  if (_stumpGeo) return _stumpGeo;
  const side = new THREE.CylinderGeometry(1, 1.12, 1, 10, 1, true);
  const sideUv = side.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < sideUv.count; i++) {
    sideUv.setXY(i, sideUv.getX(i), sideUv.getY(i) * 0.45);
  }
  sideUv.needsUpdate = true;
  side.translate(0, 0.5, 0);
  const top = new THREE.CircleGeometry(1, 14);
  top.rotateX(-Math.PI / 2);
  top.translate(0, 1, 0);
  _stumpGeo = mergeWithGroups([
    { geo: side, mat: 0 },
    { geo: top, mat: 1 },
  ]);
  _stumpGeo.userData.colliderShape = 'cylinder';
  _stumpGeo.userData.colliderAxis = 'y';
  return _stumpGeo;
}

/**
 * Instanced field of tree stumps — a logging camp is littered with them, and they are
 * the strongest single cue that the forest was worked rather than planted.
 */
export function createStumpField(opts: {
  spots: Array<{ x: number; z: number; r: number; h: number; rot: number }>;
}): THREE.InstancedMesh | null {
  if (opts.spots.length === 0) return null;
  const inst = new THREE.InstancedMesh(
    getStumpGeometry(),
    [getMaterial('bark_pine'), getMaterial('log_endgrain')],
    opts.spots.length
  );
  inst.name = 'physical-tree-stumps';
  inst.userData.collisionInstances = true;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  opts.spots.forEach((sp, i) => {
    e.set(0, sp.rot, 0);
    q.setFromEuler(e);
    v.set(sp.x, 0, sp.z);
    sc.set(sp.r, sp.h, sp.r);
    m.compose(v, q, sc);
    inst.setMatrixAt(i, m);
  });
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.castShadow = true;
  inst.receiveShadow = true;
  return inst;
}

/**
 * Instanced pond reeds / cattails: thin stems with brown heads, ringing the bank.
 * Two instanced meshes (stems + heads) share the same matrices.
 */
export function createReedField(opts: {
  spots: Array<{ x: number; z: number; h: number; rot: number }>;
}): THREE.Group | null {
  if (opts.spots.length === 0) return null;
  const g = new THREE.Group();

  const stemGeo = new THREE.CylinderGeometry(0.008, 0.014, 1, 5, 3);
  stemGeo.translate(0, 0.5, 0);
  const headGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.14, 6);
  headGeo.translate(0, 0.93, 0);

  const stemMat = new THREE.MeshStandardMaterial({ color: 0x4a5a34, roughness: 0.9 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0x4a3018, roughness: 1 });

  const stems = new THREE.InstancedMesh(stemGeo, stemMat, opts.spots.length);
  const heads = new THREE.InstancedMesh(headGeo, headMat, opts.spots.length);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  opts.spots.forEach((sp, i) => {
    // Slight lean away from vertical, as real reeds do
    e.set(Math.sin(sp.rot) * 0.12, sp.rot, Math.cos(sp.rot) * 0.12);
    q.setFromEuler(e);
    v.set(sp.x, -0.05, sp.z);
    sc.set(1, sp.h, 1);
    m.compose(v, q, sc);
    stems.setMatrixAt(i, m);
    heads.setMatrixAt(i, m);
  });
  stems.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
  stems.computeBoundingSphere();
  heads.computeBoundingSphere();
  stems.castShadow = true;
  heads.castShadow = true;
  g.add(stems, heads);
  return g;
}

let _puddleMat: THREE.MeshStandardMaterial | null = null;
function getPuddleMaterial(): THREE.MeshStandardMaterial {
  if (!_puddleMat) {
    _puddleMat = createWaterSurfaceMaterial({
      color: 0x232b26,
      roughness: 0.05,
      metalness: 0.62,
      isPond: false,
      rippleStrength: 0.024,
    });
  }
  return _puddleMat;
}

/** Still puddle: dark, near-mirror disc that catches the sky. */
export function createPuddle(size: number): THREE.Mesh {
  const geo = new THREE.CircleGeometry(size, 18);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const n = 1 + Math.sin(x * 3.1 + y * 2.3) * 0.12;
    pos.setX(i, x * n);
    pos.setY(i, y * n);
  }
  const m = new THREE.Mesh(geo, getPuddleMaterial());
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.014;
  m.receiveShadow = true;
  return m;
}

/** Stencilled crate marking ("SUPPLY", "AMMO 7.62", ...). Cached per text. */
const _stencilCache = new Map<string, THREE.Texture>();
export function getStencilTexture(text: string): THREE.Texture {
  const hit = _stencilCache.get(text);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 128);
  ctx.fillStyle = 'rgba(232,226,210,0.85)';
  ctx.font = 'bold 44px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 52);
  ctx.font = 'bold 22px monospace';
  ctx.fillStyle = 'rgba(232,226,210,0.6)';
  ctx.fillText('LOT 44-B', 128, 96);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  _stencilCache.set(text, tex);
  return tex;
}

const _stencilMats = new Map<string, THREE.MeshStandardMaterial>();
/** A stencil decal plane for crate sides. */
export function createStencil(text: string, width: number): THREE.Mesh {
  let mat = _stencilMats.get(text);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      map: getStencilTexture(text),
      transparent: true,
      alphaTest: 0.25,
      roughness: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    _stencilMats.set(text, mat);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(width, width * 0.5), mat);
  return m;
}

let _dirtTex: THREE.CanvasTexture | null = null;
function getDirtTexture(): THREE.CanvasTexture {
  if (_dirtTex) return _dirtTex;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  // A cluster of soft blobs with ragged edges — reads as a patch of bare soil.
  const rng = seeded(0xd1);
  for (let i = 0; i < 26; i++) {
    const cx = size / 2 + (rng() - 0.5) * size * 0.62;
    const cy = size / 2 + (rng() - 0.5) * size * 0.62;
    const r = size * (0.07 + rng() * 0.16);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const a = 0.28 + rng() * 0.4;
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(0.6, `rgba(255,255,255,${a * 0.55})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  _dirtTex = new THREE.CanvasTexture(c);
  return _dirtTex;
}

const _dirtMats = new Map<number, THREE.MeshStandardMaterial>();
/** Bare-soil / mud decal: dark irregular patch that breaks up uniform ground. */
export function createDirtPatch(size: number, tone: 0 | 1 = 0): THREE.Mesh {
  let mat = _dirtMats.get(tone);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      map: getDirtTexture(),
      color: tone === 0 ? 0x6b5638 : 0x54462f,
      transparent: true,
      opacity: tone === 0 ? 0.42 : 0.5,
      roughness: 1,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    _dirtMats.set(tone, mat);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  m.rotation.x = -Math.PI / 2;
  return m;
}

/**
 * Realistic climbable supply crate complex for the central compound arena.
 * Preserves the exact outer footprint [w × h × d] resting at y = 0..h so ledge mantling
 * and Rapier collisions stay pixel-tight while replacing glowing slate blocks with
 * weathered lumber-yard timber crates, battens, metal corner bands, and stencils.
 */
export function createCompoundSupplyCrate(opts: {
  w: number;
  h: number;
  d: number;
  seed?: number;
}): THREE.Group {
  const { w, h, d, seed = 42 } = opts;
  const rng = seeded(seed);
  const g = new THREE.Group();
  g.name = 'compound-supply-crate';

  const wood = getMaterial('wood_planks');
  const bark = getMaterial('bark_pine');
  const metal = getMaterial('corrugated_metal');
  const darkMetal = plainMaterials.darkMetal();

  const battenThick = 0.11;
  const inset = 0.04;

  // Build either a tall double-stacked timber supply tower (h >= 3.4 m) or a single heavy crate
  const tiers: Array<{ bw: number; bh: number; bd: number; baseY: number }> =
    h >= 3.4
      ? [
          { bw: w, bh: 2.2, bd: d, baseY: 0 },
          { bw: w - 0.16, bh: h - 2.2, bd: d - 0.16, baseY: 2.2 },
        ]
      : [{ bw: w, bh: h, bd: d, baseY: 0 }];

  for (let tIdx = 0; tIdx < tiers.length; tIdx++) {
    const tier = tiers[tIdx];
    const bodyW = Math.max(0.4, tier.bw - inset * 2);
    const bodyH = Math.max(0.4, tier.bh - inset);
    const bodyD = Math.max(0.4, tier.bd - inset * 2);

    const body = new THREE.Mesh(
      applyBoxWorldUVs(new THREE.BoxGeometry(bodyW, bodyH, bodyD), TILE_METRES.wood_planks),
      wood
    );
    body.position.y = tier.baseY + bodyH * 0.5;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // Top deck plank cap flush at tier top (for the top tier, sits exact at y = h)
    const capH = 0.08;
    const cap = new THREE.Mesh(
      applyBoxWorldUVs(new THREE.BoxGeometry(tier.bw, capH, tier.bd), TILE_METRES.wood_planks),
      wood
    );
    cap.position.y = tier.baseY + tier.bh - capH * 0.5;
    cap.castShadow = true;
    cap.receiveShadow = true;
    g.add(cap);

    // Timber corner posts
    const postGeo = applyBoxWorldUVs(
      new THREE.BoxGeometry(battenThick, tier.bh, battenThick),
      TILE_METRES.bark_pine
    );
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, bark);
        post.position.set(
          sx * (tier.bw * 0.5 - battenThick * 0.5),
          tier.baseY + tier.bh * 0.5,
          sz * (tier.bd * 0.5 - battenThick * 0.5)
        );
        post.castShadow = true;
        post.receiveShadow = true;
        g.add(post);
      }
    }

    // Horizontal top & bottom frame rails + iron strapping band
    for (const railY of [tier.baseY + battenThick * 0.5, tier.baseY + tier.bh - capH - battenThick * 0.5]) {
      for (const sz of [-1, 1]) {
        const railFB = new THREE.Mesh(
          applyBoxWorldUVs(new THREE.BoxGeometry(tier.bw, battenThick, 0.06), TILE_METRES.wood_planks),
          wood
        );
        railFB.position.set(0, railY, sz * (tier.bd * 0.5 - 0.03));
        railFB.castShadow = true;
        g.add(railFB);
      }
      for (const sx of [-1, 1]) {
        const railLR = new THREE.Mesh(
          applyBoxWorldUVs(new THREE.BoxGeometry(0.06, battenThick, tier.bd), TILE_METRES.wood_planks),
          wood
        );
        railLR.position.set(sx * (tier.bw * 0.5 - 0.03), railY, 0);
        railLR.castShadow = true;
        g.add(railLR);
      }
    }

    // Steel strapping band around the waist of each crate tier
    const strap = new THREE.Mesh(
      new THREE.BoxGeometry(tier.bw + 0.01, 0.06, tier.bd + 0.01),
      tIdx % 2 === 0 ? darkMetal : metal
    );
    strap.position.y = tier.baseY + tier.bh * 0.5;
    strap.userData.collisionExclude = true;
    g.add(strap);

    // Subtle timber diagonal brace on front & back faces
    const diagLen = Math.hypot(bodyW * 0.85, bodyH * 0.78);
    const diagAngle = Math.atan2(bodyH * 0.78, bodyW * 0.85);
    const diagGeo = applyBoxWorldUVs(new THREE.BoxGeometry(diagLen, 0.09, 0.045), TILE_METRES.wood_planks);
    for (const sz of [-1, 1]) {
      const brace = new THREE.Mesh(diagGeo, wood);
      brace.position.set(0, tier.baseY + tier.bh * 0.5, sz * (bodyD * 0.5 + 0.01));
      brace.rotation.z = sz > 0 ? diagAngle : -diagAngle;
      brace.userData.collisionExclude = true;
      g.add(brace);
    }

    // Stencil cargo markings on front & back
    if (tIdx === 0) {
      const label = rng() > 0.5 ? 'SUPPLY' : 'AMMO 7.62';
      for (const sz of [-1, 1]) {
        const stencil = createStencil(label, Math.min(1.4, bodyW * 0.45));
        stencil.position.set(0, tier.baseY + tier.bh * 0.54, sz * (bodyD * 0.5 + 0.04));
        if (sz < 0) stencil.rotation.y = Math.PI;
        stencil.userData.collisionExclude = true;
        g.add(stencil);
      }
    }
  }

  // Draped canvas tarp strip on one top corner of wider crates (below top y = h plane)
  if (w >= 3.2 && rng() > 0.35) {
    const tarpW = Math.min(1.5, w * 0.42);
    const tarpD = Math.min(1.4, d * 0.48);
    const tarp = new THREE.Mesh(new THREE.PlaneGeometry(tarpW, tarpD), getMaterial('canvas_tarp'));
    tarp.rotation.x = -Math.PI / 2;
    tarp.rotation.z = (rng() - 0.5) * 0.25;
    tarp.position.set((rng() > 0.5 ? 1 : -1) * (w * 0.22), h + 0.006, 0);
    tarp.receiveShadow = true;
    tarp.userData.collisionExclude = true;
    g.add(tarp);
  }

  return g;
}
