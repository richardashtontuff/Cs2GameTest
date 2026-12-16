import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';
import { getMaterial } from './MaterialLibrary';
import { getTexturedNodeMaterial } from './SurfaceNodeMaterials';
import {
  ensureVegetationInteractionUniforms,
  getNeedleMaterial,
  mergeGeometries,
  remapUVs,
  WIND_VERT_SHADER,
} from './Vegetation';
import { waterSharedUniforms } from './WaterShader';

/**
 * Instanced conifer forest.
 *
 * The previous trees were stacked flat-coloured cones — cheap, but they read as plastic
 * spikes up close and cost ~8 meshes each, so a 340-tree forest was ~2,700 draw calls.
 * That is the "trees lag" problem: both visually (no needle detail) and in performance.
 *
 * This module builds three branch-based archetypes modelled on real conifer structure
 * (long bare trunk, whorls of drooping branches, needle tufts at the tips, dead twigs at
 * the crown base), merges each archetype into one trunk geometry + one foliage geometry,
 * and instances them. The whole forest is a dozen draw calls, and every tree carries
 * painted needle detail instead of a flat cone.
 *
 * Two LODs:
 * - **near**: full branch + needle-card construction (~1,300 tris);
 * - **far**: merged cone layers (~160 tris) for the tree wall beyond ~45 m.
 *
 * Archetypes are built at unit height (base at y=0, top at y=1) and scaled per instance,
 * so one geometry serves every tree in the forest.
 */

export type TreeKind = 'pine' | 'spruce' | 'young';
export type TreeLod = 'near' | 'far';

export interface TreeInstance {
  x: number;
  z: number;
  /** World-space height in metres. */
  height: number;
  kind: TreeKind;
  rot: number;
  /** Width multiplier (1 = archetype proportions). */
  width?: number;
  lod: TreeLod;
  /** Tint multiplier for foliage colour variation. */
  tint?: number;
}

/** Deterministic RNG (local copy so this module has no import cycle with WorldPropKit). */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface ArchetypeSpec {
  /** Height fraction where the crown starts (bare trunk below). */
  crownBase: number;
  /** Crown radius as a fraction of height. */
  maxR: number;
  whorls: number;
  branchesPerWhorl: [number, number];
  /** Branch droop amount (fraction of branch length). */
  droop: number;
  /** Tip rise amount (fraction of branch length). */
  rise: number;
  /** Needle atlas cells to draw from. */
  needleCells: number[];
  /** Trunk bend (fraction of height the top leans sideways). */
  bend: number;
  seed: number;
}

const SPECS: Record<TreeKind, ArchetypeSpec> = {
  // Tall Scots pine: long bare trunk, open crown in the top half, branches that droop
  // then lift at the tip. Matches the reference model trees.
  pine: {
    crownBase: 0.46,
    maxR: 0.155,
    whorls: 8,
    branchesPerWhorl: [5, 7],
    droop: 0.20,
    rise: 0.14,
    needleCells: [0, 1],
    bend: 0.05,
    seed: 101,
  },
  // Norway spruce: denser, conical, crown starts lower, branches hang more.
  spruce: {
    crownBase: 0.24,
    maxR: 0.20,
    whorls: 10,
    branchesPerWhorl: [6, 8],
    droop: 0.30,
    rise: 0.07,
    needleCells: [2, 3],
    bend: 0.03,
    seed: 202,
  },
  // Young pine / sapling: foliage almost to the ground.
  young: {
    crownBase: 0.06,
    maxR: 0.24,
    whorls: 6,
    branchesPerWhorl: [5, 6],
    droop: 0.16,
    rise: 0.10,
    needleCells: [0, 1],
    bend: 0.08,
    seed: 303,
  },
};

/* ------------------------------------------------------------------ */
/* Geometry builders                                                   */
/* ------------------------------------------------------------------ */

/** Trunk: tapered cylinder with a gentle bend and a root flare at the base. */
function buildTrunk(spec: ArchetypeSpec): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.006, 0.019, 1, 7, 5, false);
  geo.translate(0, 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    // Gentle S-bend: lean grows with height squared
    const bendX = spec.bend * y * y * 0.35;
    // Root flare: widen near the ground
    const flare = 1 + 0.85 * Math.exp(-y * 16);
    pos.setX(i, pos.getX(i) * flare + bendX);
    pos.setZ(i, pos.getZ(i) * flare);
  }
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    // Average conifer height is ~16–20 m with bark tiling every 2 m vertically
    uv.setXY(i, uv.getX(i), uv.getY(i) * 8);
  }
  uv.needsUpdate = true;
  geo.userData.shaftRadiusFraction = 0.0185;
  geo.computeVertexNormals();
  return geo;
}

/** Branch centre-line point at parameter t (branch points along +X, droop in Y). */
function branchPoint(t: number, len: number, spec: ArchetypeSpec): [number, number] {
  const x = t * len;
  const droopY = -Math.sin(t * 1.15) * spec.droop * len;
  const riseT = Math.max(0, (t - 0.55) / 0.45);
  const riseY = (riseT * riseT * (3 - 2 * riseT)) * spec.rise * len;
  return [x, droopY + riseY];
}

/** Tapered, drooping branch tube (4 radial segments, 4 length stations). */
function buildBranch(len: number, r0: number, spec: ArchetypeSpec): THREE.BufferGeometry {
  const stations = 4;
  const radial = 4;
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s <= stations; s++) {
    const t = s / stations;
    const [cx, cy] = branchPoint(t, len, spec);
    const r = Math.max(0.0012, r0 * Math.pow(1 - t, 0.65));
    for (let rI = 0; rI < radial; rI++) {
      const a = (rI / radial) * Math.PI * 2;
      verts.push(cx, cy + Math.cos(a) * r, Math.sin(a) * r);
      uvs.push(t * 2, rI / radial);
    }
  }
  for (let s = 0; s < stations; s++) {
    for (let rI = 0; rI < radial; rI++) {
      const a = s * radial + rI;
      const b = s * radial + ((rI + 1) % radial);
      const c = (s + 1) * radial + rI;
      const d = (s + 1) * radial + ((rI + 1) % radial);
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** One needle card at a branch tip, aligned to the branch direction. */
function buildNeedleCard(
  tip: THREE.Vector3,
  dir: THREE.Vector3,
  width: number,
  height: number,
  roll: number,
  cell: number
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height);
  // Align local +X with the branch direction, then roll around it
  const qAlign = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
  const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), roll);
  geo.applyQuaternion(qAlign.multiply(qRoll));
  geo.translate(tip.x + dir.x * width * 0.22, tip.y + dir.y * width * 0.22, tip.z + dir.z * width * 0.22);
  remapUVs(geo, cell, 2, 2);
  return geo;
}

interface ArchetypeGeometries {
  trunk: THREE.BufferGeometry;
  foliage: THREE.BufferGeometry;
  /** Far-LOD merged cone crown. */
  farCrown: THREE.BufferGeometry;
}

/** Builds (once, cached) the merged geometries for one archetype. */
const archetypeCache = new Map<TreeKind, ArchetypeGeometries>();

function getArchetype(kind: TreeKind): ArchetypeGeometries {
  const cached = archetypeCache.get(kind);
  if (cached) return cached;

  const spec = SPECS[kind];
  const rng = seeded(spec.seed);

  const trunkGeos: THREE.BufferGeometry[] = [buildTrunk(spec)];
  const branchGeos: THREE.BufferGeometry[] = [];
  const foliageGeos: THREE.BufferGeometry[] = [];

  // Branch whorls from crown base to just below the top
  for (let w = 0; w < spec.whorls; w++) {
    const t = w / Math.max(1, spec.whorls - 1);
    const y = spec.crownBase + t * (1 - spec.crownBase) * 0.94;
    const branchCount = Math.round(spec.branchesPerWhorl[0] + rng() * (spec.branchesPerWhorl[1] - spec.branchesPerWhorl[0]));
    const lenBase = spec.maxR * Math.pow(1 - t, 0.72) * (0.8 + rng() * 0.35);

    for (let b = 0; b < branchCount; b++) {
      const az = (b / branchCount) * Math.PI * 2 + rng() * 0.7 + w * 0.35;
      const len = lenBase * (0.82 + rng() * 0.36);
      const r0 = 0.0055 * (1 - t * 0.75) + 0.0012;
      // Dead twigs at the bottom of the crown: thin, brown, no needles
      const dead = t < 0.28 && rng() > 0.62;

      const branch = buildBranch(len, dead ? r0 * 0.45 : r0, spec);
      branch.rotateY(az);
      branch.translate(0, y, 0);
      branchGeos.push(branch);

      if (dead) continue;

      // Needle cards at the tip (3 intersecting angles for fuller 3D silhouette)
      const [tipX, tipY] = branchPoint(1, len, spec);
      const tip = new THREE.Vector3(tipX, tipY + y, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), az);
      const dir = new THREE.Vector3(1, -spec.droop * 0.45, 0).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), az);
      const cell = spec.needleCells[(rng() * spec.needleCells.length) | 0];
      const cw = len * 1.28;
      const ch = len * 0.68;
      foliageGeos.push(buildNeedleCard(tip, dir, cw, ch, rng() * 0.5, cell));
      foliageGeos.push(buildNeedleCard(tip, dir, cw * 0.9, ch * 0.9, Math.PI / 3 + rng() * 0.5, cell));
      foliageGeos.push(buildNeedleCard(tip, dir, cw * 0.85, ch * 0.85, (Math.PI * 2) / 3 + rng() * 0.5, cell));
    }
  }

  // Leader shoot at the very top
  const leader = buildBranch(0.05, 0.004, spec);
  leader.translate(0, 0.97, 0);
  branchGeos.push(leader);

  // Far-LOD crown: merged cone layers with a linear taper (same silhouette rules as the
  // old per-tree cones — heavy overlap, gentle taper — but one geometry, instanced).
  const farGeos: THREE.BufferGeometry[] = [];
  const skirts = 5;
  const crownH = 1 - spec.crownBase;
  const layerH = crownH / (skirts * 0.62);
  for (let i = 0; i < skirts; i++) {
    const t = i / (skirts - 1);
    const r = spec.maxR * (1 - t * 0.88);
    const cone = new THREE.ConeGeometry(r, layerH, 9, 3);
    cone.translate(0, spec.crownBase + t * (crownH - layerH * 0.55) + layerH * 0.5, 0);
    farGeos.push(cone);
  }

  const out: ArchetypeGeometries = {
    trunk: mergeGeometries(trunkGeos)!,
    foliage: mergeGeometries([...branchGeos, ...foliageGeos])!,
    farCrown: mergeGeometries(farGeos)!,
  };
  archetypeCache.set(kind, out);
  return out;
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

let farFoliageMat: THREE.MeshStandardMaterial | null = null;

/** Far-LOD crown material: flat-shaded with synchronized canopy wind sway.
 *
 * The green is baked into the material colour and instanceColor is a greyscale multiplier,
 * so the crowns are green even if instance colours are unavailable — never white. */
function getFarFoliageMaterial(): THREE.MeshStandardMaterial {
  if (farFoliageMat) return farFoliageMat;
  const shared = ensureVegetationInteractionUniforms();
  farFoliageMat = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    color: 0x2c4a24,
    roughness: 0.95,
    metalness: 0,
    flatShading: true,
    vertexShader: WIND_VERT_SHADER,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uWindStrength: { value: 0.28 },
      uPlayerPosition: shared.uPlayerPosition,
      uPlayerVelocity: shared.uPlayerVelocity,
      uInteractionStrength: shared.uInteractionStrength,
      uIsTree: { value: 1.0 },
    },
    cacheKey: () => 'far-foliage-wind-csm-v1',
  }) as unknown as THREE.MeshStandardMaterial;
  return farFoliageMat;
}

/* ------------------------------------------------------------------ */
/* Forest assembly                                                     */
/* ------------------------------------------------------------------ */

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Builds the whole forest as instanced meshes: at most 3 archetypes × 2 LODs × 2 parts
 * (trunk + foliage) = 12 draw calls for hundreds of trees.
 */
export function createForest(trees: TreeInstance[]): THREE.Group {
  const g = new THREE.Group();
  g.name = 'forest';

  const byKey = new Map<string, TreeInstance[]>();
  for (const t of trees) {
    const key = `${t.kind}:${t.lod}`;
    const arr = byKey.get(key);
    if (arr) arr.push(t);
    else byKey.set(key, [t]);
  }

  const barkMat = getTexturedNodeMaterial('bark_pine', getMaterial('bark_pine'));
  const needleMat = getNeedleMaterial();
  const farMat = getFarFoliageMaterial();

  for (const [key, list] of byKey) {
    const [kind, lod] = key.split(':') as [TreeKind, TreeLod];
    const arch = getArchetype(kind);

    const trunkMesh = new THREE.InstancedMesh(arch.trunk, barkMat, list.length);
    trunkMesh.name = `physical-tree-trunks-${kind}-${lod}`;
    if (kind !== 'young') {
      trunkMesh.userData.collisionInstances = true;
    } else {
      trunkMesh.userData.collisionExclude = true;
    }
    // Far-LOD silhouettes are numerous and contribute very little visible shadow detail.
    // Keep crisp tree shadows in the near field while avoiding thousands of unnecessary
    // shadow-map triangles at the forest boundary.
    trunkMesh.castShadow = lod === 'near';
    trunkMesh.receiveShadow = lod === 'near';
    const foliageMesh = new THREE.InstancedMesh(
      lod === 'near' ? arch.foliage : arch.farCrown,
      lod === 'near' ? needleMat : farMat,
      list.length
    );
    foliageMesh.name = `tree-canopy-${kind}-${lod}`;
    foliageMesh.userData.kind = 'flora';
    foliageMesh.castShadow = lod === 'near';
    foliageMesh.receiveShadow = lod === 'near';

    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const w = t.width ?? 1;
      _e.set((Math.sin(i * 12.9898) * 0.5) * 0.05, t.rot, (Math.cos(i * 7.233) * 0.5) * 0.05);
      _q.setFromEuler(_e);
      _v.set(t.x, 0, t.z);
      _s.set(t.height * w, t.height, t.height * w);
      _m4.compose(_v, _q, _s);
      trunkMesh.setMatrixAt(i, _m4);
      foliageMesh.setMatrixAt(i, _m4);

      // Foliage tint variation: greyscale multiplier over the baked green
      const tint = t.tint ?? 1;
      if (lod === 'far') {
        const v = (0.72 + (i % 5) * 0.09) * tint;
        _c.setRGB(v, v, v);
        foliageMesh.setColorAt(i, _c);
      }
    }
    trunkMesh.instanceMatrix.needsUpdate = true;
    foliageMesh.instanceMatrix.needsUpdate = true;
    if (foliageMesh.instanceColor) foliageMesh.instanceColor.needsUpdate = true;
    trunkMesh.computeBoundingSphere();
    foliageMesh.computeBoundingSphere();

    g.add(trunkMesh);
    g.add(foliageMesh);
  }

  return g;
}

/**
 * Single-tree group version (for callers that need an individual tree, e.g. a hero tree
 * near the compound). Shares the archetype geometries with the instanced forest.
 */
export function createTreeGroup(kind: TreeKind, height: number, rot = 0): THREE.Group {
  const arch = getArchetype(kind);
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(arch.trunk, getTexturedNodeMaterial('bark_pine', getMaterial('bark_pine')));
  trunk.name = 'physical-tree-trunk';
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  const foliage = new THREE.Mesh(arch.foliage, getNeedleMaterial());
  foliage.name = 'tree-foliage';
  foliage.castShadow = true;
  foliage.receiveShadow = true;
  g.add(trunk, foliage);
  g.scale.setScalar(height);
  g.rotation.y = rot;
  return g;
}

export function disposeForest() {
  archetypeCache.forEach((a) => {
    a.trunk.dispose();
    a.foliage.dispose();
    a.farCrown.dispose();
  });
  archetypeCache.clear();
  farFoliageMat?.dispose();
  farFoliageMat = null;
}
