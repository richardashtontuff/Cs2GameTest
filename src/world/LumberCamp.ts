import * as THREE from 'three';
import { getMaterial, plainMaterials, registerDerivedSlotMaterial } from './MaterialLibrary';
import { createFoliageClump, createVegetationField, VEG_CELL, FieldInstance } from './Vegetation';
import { createForest, createTreeGroup, TreeInstance } from './Forest';
import { createDetailGroundMaterial } from './DetailNormal';
import { createWaterSurfaceMaterial } from './WaterShader';
import { createTextureMarkers, MarkerHandle, SurfaceSlot } from './TexturePlaceholders';
import { simplifyWorldObjects } from './PrimitiveWorld';
import type { PrimitiveWorldReport } from './PrimitiveWorld';
import { GAMEPLAY_WORLD_HALF_EXTENT } from './WorldBounds';
import { boundingBoxOverrides } from './BoundingBoxOverrides';
import {
  createBarrel,
  createBoulder,
  createCabin,
  createConifer,
  createDebrisScatter,
  createUtilityPole,
  createWireSpan,
  createFallenLog,
  createJerseyBarrier,
  createLog,
  createLogStack,
  createLoggingCrane,
  createPalisadeSegment,
  createPallet,
  createPlankBundle,
  createSandbagBarricade,
  createShed,
  createTarpedCrate,
  createTarpedStack,
  createTruck,
  createWatchtower,
  createContactShadow,
  createSawdustPile,
  createStumpField,
  createReedField,
  createPuddle,
  createDirtPatch,
  seeded,
} from './WorldPropKit';

/**
 * Lumber camp world builder.
 *
 * Layout is taken directly from the reference aerial: a central palisaded compound with
 * a timber watchtower at its heart, a log yard with a crane to the north-west, a ruined
 * cabin to the north-east, a truck convoy staged on the south approach, a murky pond with
 * plank bridges to the south-east, and a dense spruce wall closing every sightline.
 *
 * Design decisions:
 * - The playable area is deliberately kept clear of props. Decorative geometry is pushed
 *   outside the gameplay radius so it never fights the movement/collision system.
 * - Everything is registered with the texture-placeholder system so unfinished surfaces
 *   can be flagged in-world.
 */

export interface CampOptions {
  /** Radius of the playable clearing that props must stay out of. */
  playRadius?: number;
  /** Overall world radius for forest fringing. */
  worldRadius?: number;
  /** Show the texture place-marker overlay. */
  showTextureMarkers?: boolean;
  /** Draw Three.js BoxHelpers around simplified meshes for collision-bound inspection. */
  showBounds?: boolean;
}

export interface CampCollisionBounds {
  center: THREE.Vector3;
  halfExtents: THREE.Vector3;
  /** World-space orientation of the geometry-derived box. */
  rotation: THREE.Quaternion;
  /** Scene-graph path plus instance index when this came from an InstancedMesh. */
  source: string;
  kind: string;
}

export interface CampResult {
  root: THREE.Group;
  markerHandle: MarkerHandle;
  /** Geometry-derived oriented collision boxes for solid props (terrain/foliage/decals excluded). */
  collisionBounds: CampCollisionBounds[];
  primitiveReport: PrimitiveWorldReport;
  stats: { meshes: number; triangles: number; materials: number };
  /** Named anchor points, useful for spawning players or bookmarks. */
  anchors: Record<string, THREE.Vector3>;
  /** Updates lightweight camera-local wind-blown leaf particles. */
  update(elapsed: number, cameraPosition: THREE.Vector3): void;
}

const COLLISION_EXCLUDE_NAME = /ground|terrain|road|water|pond|lily|reed|vegetation|foliage|needle|leaf|grass|weed|litter|decal|shadow|marker|wire|rope|particle|spark|puddle|sawdust|debris|chip|backdrop|undergrowth/i;

/**
 * Derive one oriented box per solid authored mesh (and explicitly tagged physical
 * instance). Keeping parts independent avoids one broad box around a whole building;
 * world transforms, including rotation and per-instance transforms, are baked into each box.
 * Only explicitly non-solid scenery such as terrain, decals and foliage is omitted.
 * Boxes whose `source` has a hand-edited override in the 3D viewer return the edited
 * values, so designer tweaks flow straight into Rapier colliders on every rebuild.
 */
export function buildCampCollisionBounds(root: THREE.Group): CampCollisionBounds[] {
  root.updateWorldMatrix(true, true);
  const bounds: CampCollisionBounds[] = [];
  const localCenter = new THREE.Vector3();
  const localSize = new THREE.Vector3();
  const worldCenter = new THREE.Vector3();
  const worldScale = new THREE.Vector3();
  const worldRotation = new THREE.Quaternion();
  const instanceMatrix = new THREE.Matrix4();
  const combinedMatrix = new THREE.Matrix4();
  const addBounds = (geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, source: string, kind: string) => {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const localBounds = geometry.boundingBox;
    if (!localBounds || localBounds.isEmpty()) return;
    localBounds.getCenter(localCenter);
    localBounds.getSize(localSize);
    if (![localCenter.x, localCenter.y, localCenter.z, localSize.x, localSize.y, localSize.z].every(Number.isFinite)) return;
    if (localSize.x < 0.025 && localSize.y < 0.025 && localSize.z < 0.025) return;

    // Decompose the complete world transform so rotated walls, bridge boards, props, and
    // instances get oriented boxes instead of oversized world-axis-aligned blockers.
    matrix.decompose(worldCenter, worldRotation, worldScale);
    worldCenter.add(localCenter.clone().multiply(worldScale).applyQuaternion(worldRotation));
    const halfExtents = new THREE.Vector3(
      localSize.x * Math.abs(worldScale.x) * 0.5,
      localSize.y * Math.abs(worldScale.y) * 0.5,
      localSize.z * Math.abs(worldScale.z) * 0.5
    ).max(new THREE.Vector3(0.035, 0.04, 0.035));
    // The authored forest and scenery extend well past the playable square. Keeping those
    // remote props in Rapier creates irrelevant, map-spanning collision clutter; the world
    // edge itself remains controlled by the shared player clamp at +/- this extent.
    if (
      Math.abs(worldCenter.x) > GAMEPLAY_WORLD_HALF_EXTENT ||
      Math.abs(worldCenter.z) > GAMEPLAY_WORLD_HALF_EXTENT
    ) return;
    bounds.push({ center: worldCenter.clone(), halfExtents, rotation: worldRotation.clone(), source, kind });
  };

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.userData.collisionExclude === true) return;
    if (/^(PlaneGeometry|CircleGeometry|RingGeometry)$/.test(object.geometry.type)) return;
    for (let parent: THREE.Object3D | null = object; parent && parent !== root; parent = parent.parent) {
      if (COLLISION_EXCLUDE_NAME.test(parent.name)) return;
    }
    const materialList = Array.isArray(object.material) ? object.material : [object.material];
    if (materialList.some((material) => material.userData.isWaterSurface === true)) return;
    if (materialList.some((material) => 'opacity' in material && material.opacity < 0.65)) return;
    const geometry = object.geometry;
    const path: string[] = [];
    for (let node: THREE.Object3D | null = object; node; node = node.parent) {
      if (node.name) path.push(node.name);
      if (node === root) break;
    }
    const sourcePath = path.reverse().join('/') || geometry.type;
    const kind = String(object.userData.kind ?? 'other');
    if (object instanceof THREE.InstancedMesh) {
      if (object.userData.collisionInstances !== true || !geometry) return;
      for (let i = 0; i < object.count; i++) {
        object.getMatrixAt(i, instanceMatrix);
        combinedMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
        addBounds(geometry, combinedMatrix, `${sourcePath}#${i}`, kind);
      }
      return;
    }
    if (geometry) addBounds(geometry, object.matrixWorld, sourcePath, kind);
  });
  return boundingBoxOverrides.apply(bounds);
}

interface DriftingLeaf {
  x: number;
  z: number;
  phase: number;
  speed: number;
  scale: number;
  spin: number;
}

function createLeafDrift(count: number, rng: () => number) {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.5);
  shape.bezierCurveTo(0.34, -0.24, 0.31, 0.28, 0, 0.5);
  shape.bezierCurveTo(-0.31, 0.28, -0.34, -0.24, 0, -0.5);
  const geometry = new THREE.ShapeGeometry(shape, 8);
  geometry.translate(0, 0, -0.006);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.86,
    metalness: 0,
    emissive: 0x160c03,
    emissiveIntensity: 0.12,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'wind-borne-leaves';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  const leaves: DriftingLeaf[] = [];
  const palette = [0x9c6637, 0xb27a3d, 0x87734a, 0x63734a, 0x9d4e32];
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    leaves.push({
      x: (rng() - 0.5) * 30,
      z: (rng() - 0.5) * 30,
      phase: rng() * 7,
      speed: 0.45 + rng() * 0.6,
      scale: 0.09 + rng() * 0.13,
      spin: rng() * Math.PI * 2,
    });
    color.setHex(palette[(rng() * palette.length) | 0]);
    mesh.setColorAt(i, color);
  }

  const position = new THREE.Vector3();
  const rotation = new THREE.Euler();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const update = (elapsed: number, cameraPosition: THREE.Vector3) => {
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      const fall = ((leaf.phase - elapsed * leaf.speed) % 7 + 7) % 7;
      position.set(
        cameraPosition.x + leaf.x + Math.sin(elapsed * 0.7 + leaf.phase) * 0.9,
        cameraPosition.y - 1 + fall,
        cameraPosition.z + leaf.z + Math.cos(elapsed * 0.53 + leaf.phase) * 0.65
      );
      rotation.set(
        Math.sin(elapsed * 1.8 + leaf.phase) * 0.42,
        leaf.spin + elapsed * 0.32,
        Math.cos(elapsed * 1.25 + leaf.phase) * 0.65
      );
      quaternion.setFromEuler(rotation);
      scale.set(leaf.scale, leaf.scale * (1.5 + Math.sin(elapsed + leaf.phase) * 0.2), leaf.scale);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return { mesh, update };
}

const MARKER_BOXES: Array<{ slot: SurfaceSlot; box: THREE.Box3; note: string }> = [];

function registerMarker(slot: SurfaceSlot, box: THREE.Box3, note: string) {
  MARKER_BOXES.push({ slot, box, note });
}

export function buildLumberCamp(opts: CampOptions = {}): CampResult {
  const playRadius = opts.playRadius ?? 22;
  const worldRadius = opts.worldRadius ?? 90;
  const rng = seeded(20240613);

  const root = new THREE.Group();
  root.name = 'lumber-camp';

  /* ---------------- Terrain shell ---------------- */

  // Base mud plane. Slightly dished in the centre would be nicer, but a flat plane keeps
  // the character controller and collision predictable — detail comes from the texture.
  const groundGeo = new THREE.PlaneGeometry(worldRadius * 2.4, worldRadius * 2.4, 1, 1);
  // The shared mud texture tiles every ~6 m. This plane is ~430 m across, so scale the
  // geometry's UVs rather than the material's repeat: cloning the material to change the
  // repeat lost the generated canvas and rendered the ground white.
  const groundRepeat = (worldRadius * 2.4) / 6;
  {
    const uv = groundGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * groundRepeat, uv.getY(i) * groundRepeat);
    }
    uv.needsUpdate = true;
  }
  // The ground is the one surface the player stands on and looks at hard, so it gets its
  // own material instance with a detail normal blended in. Sharing the slot material here
  // would impose the same extra sampler on every mud surface in the scene.
  const groundMat = createDetailGroundMaterial(getMaterial('mud_ground'), 0.45, 0.62);
  registerDerivedSlotMaterial('mud_ground', groundMat);
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  ground.name = 'ground-mud';
  root.add(ground);

  registerMarker('mud_ground', new THREE.Box3(
    new THREE.Vector3(-worldRadius, -0.1, -worldRadius),
    new THREE.Vector3(worldRadius, 0.05, worldRadius)
  ), 'Whole camp floor');

  // Main roads: a ring around the compound plus spurs out to each quadrant.
  const roadMat = getMaterial('dirt_road');
  const roadY = 0.008;

  /**
   * Builds a flat road ribbon that follows a curve.
   *
   * A TubeGeometry squashed on Y was the first attempt and it looked wrong in preview:
   * squashing a tube does not flatten its cross-section into a plane, it just produces a
   * long dark wedge with near-horizontal faces that catch light badly. This samples the
   * curve and extrudes a proper flat strip with a width perpendicular to the tangent.
   */
  const addRoad = (points: Array<[number, number]>, width: number, name: string) => {
    const curve = new THREE.CatmullRomCurve3(
      points.map(([x, z]) => new THREE.Vector3(x, 0, z))
    );
    const divisions = Math.max(24, points.length * 8);
    const frames = curve.computeFrenetFrames(divisions, false);

    const half = width / 2;
    const verts: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const p = new THREE.Vector3();
    const left = new THREE.Vector3();

    for (let i = 0; i <= divisions; i++) {
      const t = i / divisions;
      curve.getPoint(t, p);
      // In the XZ plane the "normal" for a ground ribbon is simply perpendicular to the
      // tangent, so derive it directly rather than trusting Frenet normals (which flip).
      const tangent = frames.tangents[Math.min(i, divisions - 1)];
      left.set(-tangent.z, 0, tangent.x).normalize();

      verts.push(p.x + left.x * half, roadY, p.z + left.z * half);
      verts.push(p.x - left.x * half, roadY, p.z - left.z * half);
      uvs.push(0, t * 6, 1, t * 6);

      if (i < divisions) {
        const a = i * 2;
        indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, roadMat);
    mesh.receiveShadow = true;
    mesh.name = name;
    root.add(mesh);
  };

  // Ring road around the compound
  addRoad(
    [
      [-26, 6], [-16, 20], [0, 24], [16, 20], [26, 6], [24, -10],
      [8, -20], [-8, -20], [-24, -10], [-26, 6],
    ],
    6.4,
    'road-ring'
  );
  // North spur through the log yard
  addRoad([[-16, 20], [-24, 30], [-30, 40]], 5.2, 'road-nw');
  // South approach (where the convoy is staged)
  addRoad([[0, 24], [-2, 34], [-6, 46]], 6.0, 'road-south');
  // East spur toward the pond
  addRoad([[26, 6], [36, 12], [46, 18]], 4.6, 'road-east');

  registerMarker('dirt_road', new THREE.Box3(
    new THREE.Vector3(-30, 0, -22),
    new THREE.Vector3(46, 0.06, 46)
  ), 'Ring road + spurs');

  /* ---------------- Textured detail patches ---------------- */

  // Forest floor aprons outside the clearing, so the mud does not tile to the horizon.
  const grassMat = getMaterial('grass_forest');
  for (const [cx, cz, r] of [[0, -58, 46], [-56, -20, 40], [58, -6, 42], [0, 60, 40]] as const) {
    const patch = new THREE.Mesh(new THREE.CircleGeometry(r, 20), grassMat);
    patch.rotation.x = -Math.PI / 2;
    patch.position.set(cx, 0.004, cz);
    patch.receiveShadow = true;
    patch.name = 'decorative-grass-floor-patch';
    patch.userData.collisionExclude = true;
    root.add(patch);
  }

  /* ---------------- Pond (south-east) ---------------- */

  const pondGroup = new THREE.Group();
  const pondMat = createWaterSurfaceMaterial({
    color: 0x26352e,
    roughness: 0.05,
    metalness: 0.78,
    transparent: true,
    opacity: 0.92,
    isPond: true,
    rippleStrength: 0.042,
  });
  const pond = new THREE.Mesh(new THREE.CircleGeometry(11, 24), pondMat);
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(34, 0.02, 24);
  pond.receiveShadow = true;
  pondGroup.add(pond);
  // Muddy bank ring
  const bank = new THREE.Mesh(new THREE.RingGeometry(10.6, 13.4, 24), getMaterial('mud_ground'));
  bank.rotation.x = -Math.PI / 2;
  bank.position.set(34, 0.015, 24);
  bank.receiveShadow = true;
  pondGroup.add(bank);
  root.add(pondGroup);

  // Lily pads scattered on the surface
  const lilyMat = new THREE.MeshStandardMaterial({ color: 0x3d5a2e, roughness: 0.8, side: THREE.DoubleSide });
  for (let i = 0; i < 16; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * 8.5;
    const pad = new THREE.Mesh(new THREE.CircleGeometry(0.14 + rng() * 0.16, 7), lilyMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(34 + Math.cos(a) * d, 0.032, 24 + Math.sin(a) * d);
    pad.rotation.z = rng() * Math.PI * 2;
    pondGroup.add(pad);
  }

  // Half-sunk log at the pond edge
  const sunkLog = createLog({ length: 5.2, radius: 0.24, rng });
  sunkLog.position.set(29, 0.02, 28);
  sunkLog.rotation.y = 0.7;
  pondGroup.add(sunkLog);

  // Reed ring around the bank
  const reedSpots: Array<{ x: number; z: number; h: number; rot: number }> = [];
  for (let i = 0; i < 110; i++) {
    const a = rng() * Math.PI * 2;
    const d = 10.4 + rng() * 2.4;
    reedSpots.push({
      x: 34 + Math.cos(a) * d,
      z: 24 + Math.sin(a) * d,
      h: 1.0 + rng() * 0.9,
      rot: rng() * Math.PI * 2,
    });
  }
  const reeds = createReedField({ spots: reedSpots });
  if (reeds) pondGroup.add(reeds);

  // Plank footbridges over the pond (two, as in the reference)
  for (const [bx, bz, rot] of [[30, 20, 0.5], [38, 29, 0.42]] as const) {
    const bridge = new THREE.Group();
    for (let i = 0; i < 9; i++) {
      const plank = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.07, 0.32), getMaterial('wood_planks'));
      plank.position.set(0, 0.18 + Math.sin(i * 0.5) * 0.015, (i - 4) * 0.36);
      plank.rotation.y = (rng() - 0.5) * 0.05;
      plank.castShadow = true;
      bridge.add(plank);
    }
    // Rope handrails on posts
    const railMat = plainMaterials.rope();
    for (const sx of [-0.7, 0.7]) {
      for (let i = 0; i < 3; i++) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.85, 6), getMaterial('bark_pine'));
        post.position.set(sx, 0.55, (i - 1) * 1.4);
        post.castShadow = true;
        bridge.add(post);
      }
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 3.0, 5), railMat);
      rope.rotation.x = Math.PI / 2;
      rope.position.set(sx, 0.95, 0);
      bridge.add(rope);
    }
    bridge.position.set(bx, 0, bz);
    bridge.rotation.y = rot;
    root.add(bridge);
  }

  /* ---------------- Central compound ---------------- */

  const compoundRadius = 9.5;
  const compoundCenter = new THREE.Vector3(0, 0, 0);

  // Palisade ring with a gate gap facing the south road
  const segments = 12;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    // Leave a gap for the gate (south-east quadrant)
    const deg = (a * 180) / Math.PI;
    if (deg > 60 && deg < 100) continue;

    const seg = createPalisadeSegment({ length: 5.2, height: 2.35, rng });
    seg.position.set(
      compoundCenter.x + Math.sin(a) * compoundRadius,
      0,
      compoundCenter.z + Math.cos(a) * compoundRadius
    );
    seg.rotation.y = a;
    root.add(seg);
  }

  // Watchtower at the heart of the compound
  const tower = createWatchtower({ height: 9.2 });
  tower.root.position.set(0, 0, 0);
  root.add(tower.root);

  // Gate posts + lintel
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.22, 3.0, 8),
      getMaterial('bark_pine')
    );
    post.position.set(sx * 2.6, 1.5, compoundRadius * 0.92);
    post.castShadow = true;
    root.add(post);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.28, 0.3), getMaterial('wood_planks'));
  lintel.position.set(0, 3.05, compoundRadius * 0.92);
  lintel.castShadow = true;
  root.add(lintel);

  // Sheds inside/near the compound
  const shedA = createShed({ width: 3.2, depth: 2.6, height: 2.3 });
  shedA.root.position.set(-5.2, 0, -4.2);
  shedA.root.rotation.y = 0.4;
  root.add(shedA.root);

  const shedB = createShed({ width: 4.4, depth: 3.0, height: 2.6 });
  shedB.root.position.set(5.4, 0, -5.0);
  shedB.root.rotation.y = -0.28;
  root.add(shedB.root);

  /* ---------------- Log yard (north-west) ---------------- */

  const logYard = new THREE.Group();
  logYard.position.set(-26, 0, -20);
  logYard.rotation.y = 0.36;

  const yardSpecs = [
    { x: -6, z: 2, count: 22, length: 6.0, radius: 0.34, rows: 4 },
    { x: -1.5, z: 5, count: 18, length: 5.4, radius: 0.30, rows: 3 },
    { x: 2.5, z: 0, count: 26, length: 7.0, radius: 0.36, rows: 5 },
    { x: 6.0, z: 6, count: 14, length: 4.8, radius: 0.28, rows: 3 },
    { x: 1.0, z: 10, count: 20, length: 6.4, radius: 0.32, rows: 4 },
  ];
  for (const spec of yardSpecs) {
    const stack = createLogStack({
      count: spec.count,
      length: spec.length,
      radius: spec.radius,
      rng,
      rows: spec.rows,
    });
    stack.position.set(spec.x, 0, spec.z);
    stack.rotation.y = (rng() - 0.5) * 0.18;
    logYard.add(stack);
    const dust = createSawdustPile(spec.length * 0.42);
    dust.position.set(spec.x, 0, spec.z);
    logYard.add(dust);
  }

  registerMarker('log_endgrain', new THREE.Box3(
    new THREE.Vector3(-26 - 12, 0, -20 - 8),
    new THREE.Vector3(-26 + 12, 3.2, -20 + 14)
  ), 'Log stack ends');

  const crane = createLoggingCrane();
  crane.position.set(-2, 0, -4);
  crane.rotation.y = 0.8;
  logYard.add(crane);

  // Sawn plank bundles
  for (let i = 0; i < 6; i++) {
    const bundle = createPlankBundle({ count: 12, rng });
    bundle.position.set(-9 + rng() * 3, 0, 6 + i * 2.1);
    bundle.rotation.y = (rng() - 0.5) * 0.3;
    logYard.add(bundle);
  }

  root.add(logYard);

  /* ---------------- Ruined cabin (north-east) ---------------- */

  const ruin = createCabin({ width: 8.0, depth: 6.0, wallHeight: 3.0, ruin: true });
  ruin.root.position.set(24, 0, -24);
  ruin.root.rotation.y = -0.72;
  root.add(ruin.root);

  // Fallen timbers around the ruin
  for (let i = 0; i < 5; i++) {
    const f = createFallenLog({ length: 4 + rng() * 3, radius: 0.3 + rng() * 0.12, rng });
    f.position.set(18 + rng() * 12, 0, -30 + rng() * 8);
    f.rotation.y = rng() * Math.PI;
    root.add(f);
  }

  /* ---------------- Cabin with porch light (south-west) ---------------- */

  const cabin = createCabin({ width: 7.5, depth: 5.5, wallHeight: 2.9 });
  cabin.root.position.set(-30, 0, 26);
  cabin.root.rotation.y = 0.62;
  root.add(cabin.root);

  // Log stacks around that cabin, per the third reference
  for (let i = 0; i < 4; i++) {
    const stack = createLogStack({ count: 12, length: 4.6, radius: 0.28, rng, rows: 3 });
    stack.position.set(-24 + i * 2.6, 0, 34 - i * 0.6);
    stack.rotation.y = 0.2 + rng() * 0.2;
    root.add(stack);
  }
  for (let i = 0; i < 3; i++) {
    const bundle = createPlankBundle({ count: 10, rng });
    bundle.position.set(-21 + i * 2.2, 0, 30 + rng());
    bundle.rotation.y = (rng() - 0.5) * 0.4;
    root.add(bundle);
  }
  for (let i = 0; i < 3; i++) {
    const b = createJerseyBarrier();
    b.position.set(-18 + i * 3.4, 0, 28 + rng() * 2);
    b.rotation.y = (rng() - 0.5) * 0.3;
    root.add(b);
  }
  for (let i = 0; i < 4; i++) {
    const barrel = createBarrel();
    barrel.position.set(-26 + rng() * 3, 0, 29 + rng() * 3);
    root.add(barrel);
  }

  /* ---------------- Truck convoy (south approach) ---------------- */

  const convoy = new THREE.Group();
  const truckSpecs: Array<{ x: number; z: number; rot: number; wreck?: boolean }> = [
    { x: -6, z: 40, rot: 0.2, wreck: true },
    { x: -2.5, z: 44, rot: 0.34, wreck: true },
    { x: -9, z: 36, rot: -0.2, wreck: true },
    { x: 2, z: 38, rot: 0.9 },
  ];
  for (const spec of truckSpecs) {
    const truck = createTruck({ variant: spec.wreck ? 'wreck' : 'flatbed', rng });
    truck.root.position.set(spec.x, 0, spec.z);
    truck.root.rotation.y = spec.rot;
    convoy.add(truck.root);
  }
  root.add(convoy);

  // Tarped crates + pallets staged beside the road
  for (let i = 0; i < 7; i++) {
    const crate = createTarpedCrate({ size: 1.1 + rng() * 0.4, rng });
    crate.position.set(-14 + rng() * 4, 0, 34 + rng() * 8);
    crate.rotation.y = (rng() - 0.5) * 0.6;
    root.add(crate);
  }
  for (let i = 0; i < 6; i++) {
    const pallet = createPallet({ rng });
    pallet.position.set(-11 + rng() * 6, 0, 30 + rng() * 6);
    pallet.rotation.y = (rng() - 0.5) * 1.2;
    root.add(pallet);
  }

  // Covered bulk timber stacks — the tarp artwork at its correct physical scale.
  for (const [tx, tz, rot] of [[-14, -14, 0.4], [4.5, -13, -0.3], [-20, -27, 1.1]] as const) {
    const stack = createTarpedStack({ rng });
    stack.position.set(tx, 0, tz);
    stack.rotation.y = rot;
    root.add(stack);
  }

  /* ---------------- Barricades ---------------- */

  // Sandbag + barbed wire line flanking the south approach
  const barricadeA = createSandbagBarricade({ length: 9, rng, wire: true });
  barricadeA.root.position.set(8, 0, 33);
  barricadeA.root.rotation.y = 0.32;
  root.add(barricadeA.root);

  const barricadeB = createSandbagBarricade({ length: 6, rng, wire: true });
  barricadeB.root.position.set(-4, 0, 30.5);
  barricadeB.root.rotation.y = -0.2;
  root.add(barricadeB.root);

  registerMarker('sandbag_burlap', new THREE.Box3(
    new THREE.Vector3(2, 0, 29),
    new THREE.Vector3(13, 0.9, 37)
  ), 'Sandbag barricades');

  /* ---------------- Moss decals ---------------- */

  // Moss overlay patches.
  //
  // The authored moss atlas is a scatter of irregular patches, so it is used the way it
  // was drawn: a handful of large quads laid flat just above the ground, positioned where
  // damp shade would actually collect — under the tree line, along the pond bank, and in
  // the lee of the boulders. `polygonOffset` on the material keeps them from z-fighting
  // with the ground plane.
  const mossMat = getMaterial('moss_overlay');
  const mossSpots: Array<[number, number, number]> = [
    // [x, z, size]
    [-18, -30, 11], [12, -32, 9], [30, 6, 10], [-34, 4, 9],
    [40, 26, 13], [-14, 44, 8], [20, 40, 9], [-2, -16, 7],
    [34, -18, 8], [-40, -12, 10], [8, 52, 9], [-26, 20, 7],
  ];
  for (const [mx, mz, ms] of mossSpots) {
    const patch = new THREE.Mesh(new THREE.PlaneGeometry(ms, ms), mossMat);
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = rng() * Math.PI * 2;
    patch.position.set(mx, 0.012 + rng() * 0.004, mz);
    patch.renderOrder = 1;
    patch.receiveShadow = true;
    root.add(patch);
  }

  /* ---------------- Site detail ---------------- */

  // Debris scatters: heaviest in the log yard, lighter around the compound and road.
  root.add(createDebrisScatter({ count: 120, radius: 14, center: [-26, -20], rng }));
  root.add(createDebrisScatter({ count: 60, radius: 10, center: [0, 0], rng }));
  root.add(createDebrisScatter({ count: 45, radius: 9, center: [-6, 40], rng }));
  root.add(createDebrisScatter({ count: 35, radius: 8, center: [22, -22], rng }));

  // Utility poles marching down the approach road, wired together.
  const polePts: THREE.Vector3[] = [];
  const polePath: Array<[number, number]> = [[-2, 12], [-3, 22], [-5, 32], [-7, 42], [-9, 52]];
  for (const [px, pz] of polePath) {
    const h = 7.5 + rng() * 1.2;
    const pole = createUtilityPole({ height: h, rng });
    pole.position.set(px, 0, pz);
    pole.rotation.y = (rng() - 0.5) * 0.2;
    root.add(pole);
    polePts.push(new THREE.Vector3(px, h - 0.45, pz));
  }
  for (let i = 0; i < polePts.length - 1; i++) {
    for (const off of [-0.8, 0, 0.8]) {
      const a = polePts[i].clone(); a.x += off;
      const b = polePts[i + 1].clone(); b.x += off;
      root.add(createWireSpan(a, b, 0.55 + rng() * 0.2));
    }
  }

  /* ---------------- Forest fringe ---------------- */

  // Instanced conifer forest: branch-based archetypes (pine / spruce) with painted
  // needle cards, built once and instanced — the whole wall of trees is a dozen draw
  // calls instead of thousands of meshes. Near trees get full branch detail, far trees
  // get merged cone layers.
  const treeList: TreeInstance[] = [];
  const treeCount = 520;
  for (let i = 0; i < treeCount; i++) {
    const a = rng() * Math.PI * 2;
    const dist = playRadius + 4 + Math.pow(rng(), 0.6) * (worldRadius - playRadius);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;

    // Keep the roads and the pond readable
    if (Math.abs(x) < 7 && z > 20 && z < 50) continue;
    if (Math.hypot(x - 34, z - 24) < 15) continue;
    if (Math.hypot(x + 26, z + 20) < 18) continue;
    if (Math.hypot(x - 24, z + 24) < 14) continue;
    if (Math.hypot(x + 30, z - 26) < 13) continue;

    treeList.push({
      x,
      z,
      height: 12 + rng() * 13,
      kind: rng() > 0.45 ? 'pine' : 'spruce',
      rot: rng() * Math.PI * 2,
      width: 0.85 + rng() * 0.3,
      lod: dist < playRadius + 22 ? 'near' : 'far',
      tint: 0.85 + rng() * 0.3,
    });
  }

  // Saplings filling the understorey — young pines at a fraction of full height
  for (let i = 0; i < 90; i++) {
    const a = rng() * Math.PI * 2;
    const dist = playRadius + 1.5 + rng() * 30;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (Math.abs(x) < 5 && z > 20 && z < 50) continue;
    if (Math.hypot(x - 34, z - 24) < 13) continue;
    if (Math.hypot(x + 26, z + 20) < 16) continue;
    if (Math.hypot(x - 24, z + 24) < 12) continue;
    if (Math.hypot(x + 30, z - 26) < 11) continue;
    treeList.push({
      x,
      z,
      height: 1.6 + rng() * 2.6,
      kind: 'young',
      rot: rng() * Math.PI * 2,
      width: 0.8 + rng() * 0.4,
      lod: 'near',
      tint: 0.9 + rng() * 0.25,
    });
  }

  root.add(createForest(treeList));

  // Hero pines framing the compound — full detail, individually placed
  for (const [hx, hz, hh] of [[-12.5, 7.5, 22], [13.5, -5.5, 20], [-7.5, -13.5, 24], [15, 11, 19]] as const) {
    const hero = createTreeGroup('pine', hh, rng() * Math.PI * 2);
    hero.position.set(hx, 0, hz);
    root.add(hero);
    const cs = createContactShadow(hh * 0.32, 0.4);
    cs.position.set(hx, 0.006, hz);
    root.add(cs);
  }

  // Boulder outcrops
  const rocks = new THREE.Group();
  for (let i = 0; i < 62; i++) {
    const a = rng() * Math.PI * 2;
    const dist = playRadius + rng() * 34;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (Math.hypot(x, z) < playRadius) continue;
    const b = createBoulder({ size: 0.9 + rng() * 2.6, rng });
    b.position.set(x, (0.2 + rng() * 0.3) * 2, z);
    rocks.add(b);
  }
  // A couple of hero boulders inside the visible middle distance
  for (const [x, z, s] of [[-16, 12, 2.4], [17, 14, 2.0], [-13, -14, 1.8]] as const) {
    const b = createBoulder({ size: s, rng });
    b.position.set(x, s * 0.42, z);
    rocks.add(b);
  }
  root.add(rocks);

  registerMarker('rock_granite', new THREE.Box3(
    new THREE.Vector3(-22, 0, -22),
    new THREE.Vector3(22, 3, 22)
  ), 'Boulders / outcrops');

  // Ground vegetation: instanced fields of alpha-cutout plants. Thousands of tufts cost
  // one draw call per species — this is what makes the forest floor read as a living
  // surface instead of bare mud. Placement keeps clear of the ring road, spurs and pond.
  const onRoad = (x: number, z: number) => {
    const d = Math.hypot(x, z);
    if (Math.abs(d - 24) < 4.2) return true; // ring road
    if (Math.abs(x) < 4 && z > 16 && z < 52) return true; // south spur
    if (Math.abs(z - 12) < 3.4 && x > 22 && x < 50) return true; // east spur
    if (Math.abs(x + 24) < 3.6 && z > 14 && z < 44) return true; // north-west spur
    return false;
  };
  const inPond = (x: number, z: number) => Math.hypot(x - 34, z - 24) < 13;
  const inYard = (x: number, z: number) => Math.hypot(x + 26, z + 20) < 15;
  const inCabin = (x: number, z: number) => Math.hypot(x + 30, z - 26) < 10;
  const inRuin = (x: number, z: number) => Math.hypot(x - 24, z + 24) < 11;

  const scatter = (
    count: number,
    minDist: number,
    maxDist: number,
    sizeFn: () => number,
    avoid: (x: number, z: number) => boolean
  ): FieldInstance[] => {
    const out: FieldInstance[] = [];
    let guard = count * 12;
    while (out.length < count && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      const dist = minDist + rng() * (maxDist - minDist);
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (avoid(x, z)) continue;
      out.push({ x, z, size: sizeFn(), rot: rng() * Math.PI * 2, tint: 0.8 + rng() * 0.35 });
    }
    return out;
  };

  const vegAvoid = (x: number, z: number) => onRoad(x, z) || inPond(x, z) || inYard(x, z) || inCabin(x, z) || inRuin(x, z);

  const fields: Array<{ cell: number; flat?: boolean; inst: FieldInstance[] }> = [
    // Grass everywhere, densest near the clearing edge
    { cell: VEG_CELL.GRASS, inst: scatter(2400, playRadius + 0.3, worldRadius * 0.92, () => 0.35 + rng() * 0.5, vegAvoid) },
    { cell: VEG_CELL.DRY_GRASS, inst: scatter(520, playRadius + 1, worldRadius * 0.85, () => 0.4 + rng() * 0.5, vegAvoid) },
    // Ferns on the shaded forest floor
    { cell: VEG_CELL.FERN, inst: scatter(560, playRadius + 2, worldRadius * 0.8, () => 0.5 + rng() * 0.6, vegAvoid) },
    { cell: VEG_CELL.FERN_ALT, inst: scatter(300, playRadius + 2, worldRadius * 0.8, () => 0.45 + rng() * 0.5, vegAvoid) },
    { cell: VEG_CELL.DEAD_FERN, inst: scatter(220, playRadius + 2, worldRadius * 0.75, () => 0.45 + rng() * 0.5, vegAvoid) },
    { cell: VEG_CELL.BROADLEAF, inst: scatter(320, playRadius + 0.5, worldRadius * 0.8, () => 0.4 + rng() * 0.5, vegAvoid) },
    { cell: VEG_CELL.BUSH, inst: scatter(150, playRadius + 3, worldRadius * 0.75, () => 0.8 + rng() * 0.9, vegAvoid) },
    // Leaf litter under the trees (flat decals)
    { cell: VEG_CELL.LITTER, flat: true, inst: scatter(380, playRadius + 1, worldRadius * 0.8, () => 1.0 + rng() * 1.3, vegAvoid) },
  ];

  const vegGroup = new THREE.Group();
  vegGroup.name = 'vegetation-field';
  for (const f of fields) {
    const mesh = createVegetationField({ instances: f.inst, cell: f.cell, flat: f.flat });
    if (mesh) vegGroup.add(mesh);
  }
  root.add(vegGroup);

  // A small camera-local layer of drifting broadleaf litter gives the forest a little
  // motion without simulating thousands of CPU-side foliage vertices. It stays out of
  // the shadow map and is instanced into one draw call.
  const leafDrift = createLeafDrift(140, seeded(0x1ea5));
  root.add(leafDrift.mesh);
  leafDrift.update(0, new THREE.Vector3(0, 2, 10));

  // Ground clutter inside the clearing: wood chips around the yard, scattered stones and
  // sparse weeds between the buildings. All instanced — a few draw calls for thousands of
  // pieces. This is the micro-detail that keeps the open ground from reading as bare mud.
  {
    const chipGeo = new THREE.BoxGeometry(0.14, 0.03, 0.07);
    const chipMat = new THREE.MeshStandardMaterial({ color: 0x9a7a52, roughness: 1 });
    const chips = new THREE.InstancedMesh(chipGeo, chipMat, 850);
    const mtx = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const eul = new THREE.Euler();
    let placed = 0;
    let guard = 8500;
    while (placed < 850 && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      const dist = rng() * 30;
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (inPond(x, z) || inCabin(x, z) || inRuin(x, z)) continue;
      // Densest around the log yard and sawmill, thinning outward
      const yardBias = Math.hypot(x + 26, z + 20) < 18 ? 0.55 : 1;
      if (rng() > yardBias) continue;
      pos.set(x, 0.02, z);
      eul.set((rng() - 0.5) * 0.4, rng() * Math.PI * 2, (rng() - 0.5) * 0.4);
      quat.setFromEuler(eul);
      const sc = 0.5 + rng() * 1.1;
      scl.set(sc, 1, sc);
      mtx.compose(pos, quat, scl);
      chips.setMatrixAt(placed++, mtx);
    }
    chips.count = placed;
    chips.instanceMatrix.needsUpdate = true;
    chips.computeBoundingSphere();
    chips.receiveShadow = true;
    root.add(chips);

    // Stones: small rocks flattened into the ground
    const stoneGeo = new THREE.DodecahedronGeometry(0.12, 0);
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x76736a, roughness: 1, flatShading: true });
    const stones = new THREE.InstancedMesh(stoneGeo, stoneMat, 700);
    stones.name = 'scattered-physical-stones';
    stones.userData.collisionInstances = true;
    placed = 0;
    guard = 7000;
    while (placed < 700 && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      const dist = 3 + rng() * (worldRadius * 0.9);
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (inPond(x, z)) continue;
      pos.set(x, 0.02 + rng() * 0.03, z);
      eul.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      quat.setFromEuler(eul);
      const sc = 0.35 + rng() * 1.3;
      scl.set(sc, sc * (0.5 + rng() * 0.4), sc);
      mtx.compose(pos, quat, scl);
      stones.setMatrixAt(placed++, mtx);
    }
    stones.count = placed;
    stones.instanceMatrix.needsUpdate = true;
    stones.computeBoundingSphere();
    stones.castShadow = true;
    stones.receiveShadow = true;
    root.add(stones);

    // Sparse weeds between the buildings — the clearing is worked ground, not a lawn
    const weedAvoid = (x: number, z: number) =>
      onRoad(x, z) || inPond(x, z) || inYard(x, z) || inCabin(x, z) || inRuin(x, z) ||
      Math.hypot(x, z) > playRadius - 0.5; // only inside the clearing
    const weeds = createVegetationField({
      instances: scatter(650, 2, playRadius - 0.5, () => 0.22 + rng() * 0.3, weedAvoid),
      cell: VEG_CELL.GRASS,
    });
    if (weeds) root.add(weeds);
  }

  // Individual clumps near the play area for close-up variety (random atlas cells)
  const undergrowth = new THREE.Group();
  undergrowth.name = 'undergrowth';
  for (let i = 0; i < 70; i++) {
    const a = rng() * Math.PI * 2;
    const dist = playRadius + 0.5 + rng() * 13;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (onRoad(x, z) || inPond(x, z)) continue;
    const clump = createFoliageClump({ size: 0.45 + rng() * 0.65, rng });
    clump.position.set(x, 0, z);
    clump.rotation.y = rng() * Math.PI * 2;
    undergrowth.add(clump);
  }
  root.add(undergrowth);

  // Tree stumps: the signature of a worked forest
  const stumpSpots: Array<{ x: number; z: number; r: number; h: number; rot: number }> = [];
  {
    let guard = 600;
    while (stumpSpots.length < 46 && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      const dist = playRadius + 1 + rng() * 38;
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (vegAvoid(x, z)) continue;
      stumpSpots.push({ x, z, r: 0.22 + rng() * 0.3, h: 0.28 + rng() * 0.45, rot: rng() * Math.PI * 2 });
    }
  }
  const stumps = createStumpField({ spots: stumpSpots });
  if (stumps) root.add(stumps);

  // Puddles on the roads and in the yard — still water catching the sky
  for (const [px, pz, ps] of [
    [-8, 21, 1.4], [10, 22, 1.1], [22, 2, 1.6], [-22, -6, 1.2], [-3, 36, 1.3],
    [-24, -16, 1.8], [4, -18, 1.0], [30, 12, 1.2], [-14, 44, 1.5], [16, -20, 0.9],
  ] as const) {
    const puddle = createPuddle(ps);
    puddle.position.set(px, 0.014, pz);
    puddle.rotation.z = rng() * Math.PI * 2;
    root.add(puddle);
  }

  // Bare-soil decals: worn ground around the yard, the camp clearing and the road
  // shoulders. Two tones — general soil and darker churned mud.
  for (let i = 0; i < 34; i++) {
    const a = rng() * Math.PI * 2;
    const dist = rng() * (playRadius + 8);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (inPond(x, z)) continue;
    const patch = createDirtPatch(2.4 + rng() * 3.4, rng() > 0.7 ? 1 : 0);
    patch.position.set(x, 0.011 + i * 0.00004, z);
    patch.rotation.z = rng() * Math.PI * 2;
    root.add(patch);
  }
  // Churned mud along the log-yard approach and the pond landing
  for (const [mx, mz] of [[-26, -20], [-20, -14], [30, 27], [8, 33]] as const) {
    for (let i = 0; i < 3; i++) {
      const patch = createDirtPatch(2.6 + rng() * 2.6, 1);
      patch.position.set(mx + (rng() - 0.5) * 6, 0.012 + i * 0.00004, mz + (rng() - 0.5) * 6);
      patch.rotation.z = rng() * Math.PI * 2;
      root.add(patch);
    }
  }

  // Contact shadows under the hero props — grounds them where the shadow map cannot reach
  const contactSpots: Array<[number, number, number, number]> = [
    // [x, z, size, opacity]
    [0, 0, 8, 0.5], [-30, 26, 10, 0.5], [24, -24, 10, 0.45], [-5.2, -4.2, 5, 0.45],
    [5.4, -5.0, 6, 0.45], [-6, 40, 6, 0.45], [-2.5, 44, 6, 0.45], [-9, 36, 6, 0.45],
    [2, 38, 6, 0.45], [-26, -20, 7, 0.4], [8, 33, 11, 0.4], [-4, 30.5, 8, 0.4],
    [-14, -14, 7, 0.4], [4.5, -13, 7, 0.4], [-20, -27, 7, 0.4],
  ];
  for (const [cx, cz, cs, co] of contactSpots) {
    const shadow = createContactShadow(cs, co);
    shadow.position.set(cx, 0.006, cz);
    root.add(shadow);
  }

  /* ---------------- Distance haze / backdrop ridge ---------------- */

  // Layered silhouette ridges so the horizon is not empty beyond the fog.
  for (let layer = 0; layer < 3; layer++) {
    const r = worldRadius * 2 + 120 + layer * 90;
    const ridgeH = 16 + layer * 8;
    const ridge = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, ridgeH, 28, 1, true),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x1b2a24).lerp(new THREE.Color(0x33413a), layer * 0.4),
        side: THREE.BackSide,
        fog: true,
      })
    );
    ridge.position.y = ridgeH / 2 - 3;
    ridge.name = `backdrop-ridge-${layer}`;
    root.add(ridge);
  }

  /* ---------------- Place markers ---------------- */

  const markerHandle = createTextureMarkers({ visible: opts.showTextureMarkers ?? false });
  for (const m of MARKER_BOXES) markerHandle.add(m.slot, m.box, m.note);
  root.add(markerHandle.group);

  /* ---------------- Primitive blockout + bounds ---------------- */

  // Convert every camp mesh to a tagged low-poly primitive before deriving colliders.
  // The OBB generator therefore operates on the exact basic geometry now being rendered.
  const primitiveReport = simplifyWorldObjects(root, { showBounds: opts.showBounds, buildBvh: true });
  const collisionBounds = buildCampCollisionBounds(root);

  /* ---------------- Stats ---------------- */

  let meshes = 0;
  let triangles = 0;
  const matSet = new Set<THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
    meshes++;
    const geo = mesh.geometry as THREE.BufferGeometry;
    const idx = geo.index;
    triangles += idx ? idx.count / 3 : (geo.attributes.position?.count ?? 0) / 3;
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((mm) => matSet.add(mm));
    }
  });

  return {
    root,
    markerHandle,
    collisionBounds,
    primitiveReport,
    stats: { meshes, triangles: Math.round(triangles), materials: matSet.size },
    update: leafDrift.update,
    anchors: {
      spawn: new THREE.Vector3(0, 0, 16),
      tower: new THREE.Vector3(0, 0, 0),
      logYard: new THREE.Vector3(-26, 0, -20),
      pond: new THREE.Vector3(34, 0, 24),
      cabin: new THREE.Vector3(-30, 0, 26),
      ruin: new THREE.Vector3(24, 0, -24),
      convoy: new THREE.Vector3(-6, 0, 42),
    },
  };
}
