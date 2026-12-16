import * as THREE from 'three';
import { getMaterial, plainMaterials, registerDerivedSlotMaterial } from './MaterialLibrary';
import {
  createFoliageClump,
  createVegetationField,
  getGroundLeafMaterial,
  LEAF_ATLAS_COLS,
  LEAF_ATLAS_ROWS,
  remapUVs,
  setVegetationInteractionCenter,
  VEG_CELL,
  FieldInstance,
} from './Vegetation';
import {
  DriftingLeafState,
  ReactiveGroundLeaf,
  stepDriftingLeaf,
  stepReactiveGroundLeaves,
} from './VegetationReactivity';
import { createForest, createTreeGroup, TreeInstance } from './Forest';
import { createDetailGroundMaterial } from './DetailNormal';
import { createWaterSurfaceMaterial } from './WaterShader';
import { createTextureMarkers, MarkerHandle, SurfaceSlot } from './TexturePlaceholders';
import { simplifyWorldObjects } from './PrimitiveWorld';
import type { PrimitiveWorldReport } from './PrimitiveWorld';
import type { StaticColliderSpec } from './PhysicsWorld';
import { TILE_METRES } from './TextureLoader';
import {
  applyBoxWorldUVs,
  applyCylinderWorldUVs,
  applyPlanarWorldUVs,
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

export type CampCollisionBounds = (
  | {
      shape?: 'cuboid';
    }
  | {
      shape: 'cylinder';
      halfHeight: number;
      radius: number;
    }
  | {
      shape: 'convexHull';
      points: Float32Array;
    }
) & {
  center: THREE.Vector3;
  halfExtents: THREE.Vector3;
  /** World-space orientation of the collider in Rapier's coordinate frame. */
  rotation: THREE.Quaternion;
  /** Scene-graph path plus instance index when this came from an InstancedMesh. */
  source: string;
  kind: string;
};

export interface CampResult {
  root: THREE.Group;
  markerHandle: MarkerHandle;
  /** Geometry-derived shape-matched colliders for solid props (terrain/foliage/decals/clutter excluded). */
  collisionBounds: CampCollisionBounds[];
  primitiveReport: PrimitiveWorldReport;
  stats: { meshes: number; triangles: number; materials: number };
  /** Named anchor points, useful for spawning players or bookmarks. */
  anchors: Record<string, THREE.Vector3>;
  /** Updates reactive foliage uniforms, ground leaf scatter, and wind-borne leaves. */
  update(elapsed: number, playerPosition: THREE.Vector3, playerVelocity?: THREE.Vector3, delta?: number): void;
}

const COLLISION_EXCLUDE_NAME = /ground|terrain|road|water|pond|lily|reed|vegetation|foliage|needle|leaf|grass|weed|litter|decal|shadow|marker|wire|rope|particle|spark|puddle|sawdust|debris|chip|backdrop|undergrowth|scattered-physical-stones/i;

const _axisZ90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
const _axisX90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

/** Check whether a mesh should participate in solid gameplay collision / raycast occlusion. */
function isSolidGameplayMesh(object: THREE.Mesh, root: THREE.Object3D): boolean {
  if (object.userData.collisionExclude === true || object.userData.kind === 'flora') return false;
  if (/^(PlaneGeometry|CircleGeometry|RingGeometry)$/.test(object.geometry.type)) return false;
  for (let parent: THREE.Object3D | null = object; parent && parent !== root; parent = parent.parent) {
    if (parent.userData.collisionExclude === true || COLLISION_EXCLUDE_NAME.test(parent.name)) return false;
  }
  const materialList = Array.isArray(object.material) ? object.material : [object.material];
  if (materialList.some((material) => material.userData.isWaterSurface === true)) return false;
  if (materialList.some((material) => 'opacity' in material && material.opacity < 0.65)) return false;
  return true;
}

/**
 * Derive shape-matched Rapier colliders (cylinder, convexHull, oriented cuboid) for solid camp meshes
 * and tagged instanced props. Group `physicsEnvelope` specs emit one smooth cuboid for stacked clutter
 * like sandbags or plank bundles while omitting decorative micro-debris and ground clutter.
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
  const tempVec = new THREE.Vector3();

  const buildPath = (node: THREE.Object3D, fallback: string) => {
    const path: string[] = [];
    for (let cur: THREE.Object3D | null = node; cur; cur = cur.parent) {
      if (cur.name) path.push(cur.name);
      if (cur === root) break;
    }
    return path.reverse().join('/') || fallback;
  };

  const addMeshBounds = (
    geometry: THREE.BufferGeometry,
    matrix: THREE.Matrix4,
    source: string,
    kind: string,
    meshName: string
  ) => {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const localBounds = geometry.boundingBox;
    if (!localBounds || localBounds.isEmpty()) return;
    localBounds.getCenter(localCenter);
    localBounds.getSize(localSize);
    if (![localCenter.x, localCenter.y, localCenter.z, localSize.x, localSize.y, localSize.z].every(Number.isFinite)) return;
    if (localSize.x < 0.025 && localSize.y < 0.025 && localSize.z < 0.025) return;

    matrix.decompose(worldCenter, worldRotation, worldScale);
    const sx = Math.abs(worldScale.x);
    const sy = Math.abs(worldScale.y);
    const sz = Math.abs(worldScale.z);

    // 1. Tree trunks: use tight chest-height cylindrical shaft collider centered on base axis
    const shaftFrac =
      typeof geometry.userData.shaftRadiusFraction === 'number'
        ? (geometry.userData.shaftRadiusFraction as number)
        : null;
    if (shaftFrac !== null) {
      const radius = Math.max(0.06, shaftFrac * Math.max(sx, sz));
      const halfHeight = Math.max(0.05, localSize.y * sy * 0.5);
      const trunkCenter = new THREE.Vector3(0, localBounds.min.y + localSize.y * 0.5, 0)
        .multiply(worldScale)
        .applyQuaternion(worldRotation)
        .add(worldCenter);
      bounds.push({
        shape: 'cylinder',
        center: trunkCenter,
        halfHeight,
        radius,
        halfExtents: new THREE.Vector3(radius, halfHeight, radius),
        rotation: worldRotation.clone(),
        source,
        kind,
      });
      return;
    }

    const offsetCenter = worldCenter.clone().add(
      localCenter.clone().multiply(worldScale).applyQuaternion(worldRotation)
    );
    const rawHalfExtents = new THREE.Vector3(
      localSize.x * sx * 0.5,
      localSize.y * sy * 0.5,
      localSize.z * sz * 0.5
    ).max(new THREE.Vector3(0.015, 0.015, 0.015));

    // 2. Convex-hull rocks / boulders so players glide cleanly around faceted rock faces
    if (geometry.userData.colliderShape === 'convexHull') {
      const posAttr = geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (posAttr && posAttr.count >= 4) {
        const pts = new Float32Array(posAttr.count * 3);
        for (let i = 0; i < posAttr.count; i++) {
          pts[i * 3] = (posAttr.getX(i) - localCenter.x) * worldScale.x;
          pts[i * 3 + 1] = (posAttr.getY(i) - localCenter.y) * worldScale.y;
          pts[i * 3 + 2] = (posAttr.getZ(i) - localCenter.z) * worldScale.z;
        }
        bounds.push({
          shape: 'convexHull',
          center: offsetCenter,
          points: pts,
          halfExtents: rawHalfExtents,
          rotation: worldRotation.clone(),
          source,
          kind,
        });
        return;
      }
    }

    // 3. Explicit cylinder colliders (sawlogs along local X, stumps along local Y) & CylinderGeometry props
    const isExplicitCyl = geometry.userData.colliderShape === 'cylinder';
    const isCylinderGeo = geometry.type === 'CylinderGeometry';
    if (isExplicitCyl || isCylinderGeo) {
      let axis: 'x' | 'y' | 'z' = 'y';
      if (geometry.userData.colliderAxis === 'x' || geometry.userData.colliderAxis === 'z') {
        axis = geometry.userData.colliderAxis;
      } else if (!isExplicitCyl && isCylinderGeo) {
        // Detect cylinders whose vertices were pre-rotated in-geometry (e.g. PrimitiveWorld logs)
        const params = (geometry as THREE.CylinderGeometry).parameters;
        const matchesYHeight = params && Math.abs(localSize.y - params.height) < 0.05;
        if (!matchesYHeight) {
          if (localSize.x > localSize.y * 1.4 && localSize.x > localSize.z * 1.4) axis = 'x';
          else if (localSize.z > localSize.x * 1.4 && localSize.z > localSize.y * 1.4) axis = 'z';
        }
      }

      const cylRot = worldRotation.clone();
      let halfHeight = rawHalfExtents.y;
      let radius = Math.max(rawHalfExtents.x, rawHalfExtents.z);
      if (axis === 'x') {
        halfHeight = rawHalfExtents.x;
        radius = Math.max(rawHalfExtents.y, rawHalfExtents.z);
        cylRot.multiply(_axisZ90);
      } else if (axis === 'z') {
        halfHeight = rawHalfExtents.z;
        radius = Math.max(rawHalfExtents.x, rawHalfExtents.y);
        cylRot.multiply(_axisX90);
      }

      // Preserve slim tree trunk bounding constraint if geometry wasn't tagged with shaftRadiusFraction
      if (/physical-tree-trunk/i.test(meshName) && radius > 0.04 * Math.max(sx, sz) * 0.5) {
        // Keep exact geometry-derived radius as computed above
      }

      bounds.push({
        shape: 'cylinder',
        center: offsetCenter,
        halfHeight: Math.max(0.02, halfHeight),
        radius: Math.max(0.02, radius),
        halfExtents: rawHalfExtents,
        rotation: cylRot,
        source,
        kind,
      });
      return;
    }

    // 4. Oriented cuboid (walls, cabins, sheds, trailers, bridge decks, posts)
    bounds.push({
      shape: 'cuboid',
      center: offsetCenter,
      halfExtents: rawHalfExtents,
      rotation: worldRotation.clone(),
      source,
      kind,
    });
  };

  const visit = (object: THREE.Object3D) => {
    if (
      object.userData.collisionExclude === true ||
      object.userData.kind === 'flora' ||
      (object !== root && COLLISION_EXCLUDE_NAME.test(object.name))
    ) {
      return;
    }

    // Group-level physics envelope (sandbag walls, plank bundles, empty pallets):
    // emit one smooth cuboid collider and skip individual child meshes for physics.
    const env = object.userData.physicsEnvelope as
      | { center: [number, number, number]; halfExtents: [number, number, number] }
      | undefined;
    if (env && object instanceof THREE.Group) {
      object.matrixWorld.decompose(worldCenter, worldRotation, worldScale);
      tempVec
        .set(env.center[0], env.center[1], env.center[2])
        .multiply(worldScale)
        .applyQuaternion(worldRotation)
        .add(worldCenter);
      const halfExtents = new THREE.Vector3(
        env.halfExtents[0] * Math.abs(worldScale.x),
        env.halfExtents[1] * Math.abs(worldScale.y),
        env.halfExtents[2] * Math.abs(worldScale.z)
      ).max(new THREE.Vector3(0.02, 0.02, 0.02));
      bounds.push({
        shape: 'cuboid',
        center: tempVec.clone(),
        halfExtents,
        rotation: worldRotation.clone(),
        source: buildPath(object, 'envelope-group'),
        kind: String(object.userData.kind ?? 'structure'),
      });
      return;
    }

    if (object instanceof THREE.Mesh) {
      if (!isSolidGameplayMesh(object, root)) return;
      const geometry = object.geometry;
      const sourcePath = buildPath(object, geometry?.type ?? 'Mesh');
      const kind = String(object.userData.kind ?? 'other');
      if (object instanceof THREE.InstancedMesh) {
        if (object.userData.collisionInstances !== true || !geometry) return;
        for (let i = 0; i < object.count; i++) {
          object.getMatrixAt(i, instanceMatrix);
          combinedMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
          addMeshBounds(geometry, combinedMatrix, `${sourcePath}#${i}`, kind, object.name);
        }
        return;
      }
      if (geometry) addMeshBounds(geometry, object.matrixWorld, sourcePath, kind, object.name);
    }

    for (const child of object.children) {
      visit(child);
    }
  };

  visit(root);
  return bounds;
}

/**
 * Collect all solid BVH-accelerated meshes in the lumber camp for camera collision
 * and firearm occlusion raycasts (excludes terrain planes, water, grass, and micro-debris).
 */
export function collectCampSolidRayMeshes(root: THREE.Group): THREE.Object3D[] {
  const meshes: THREE.Object3D[] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object instanceof THREE.InstancedMesh && object.userData.collisionInstances !== true) return;
    if (!isSolidGameplayMesh(object, root)) return;
    meshes.push(object);
  });
  return meshes;
}

// Re-export StaticColliderSpec check to ensure CampCollisionBounds stays assignable.
export type _CampColliderSpecCheck = CampCollisionBounds extends StaticColliderSpec ? true : never;

function createLeafDrift(count: number, rng: () => number) {
  const geometry = new THREE.PlaneGeometry(0.2, 0.24, 2, 2);
  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    posAttr.setZ(i, (x * x + y * y) * 0.65);
  }
  geometry.computeVertexNormals();
  remapUVs(geometry, 0, LEAF_ATLAS_COLS, LEAF_ATLAS_ROWS);

  const material = getGroundLeafMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'wind-borne-leaves';
  mesh.userData.kind = 'flora';
  mesh.userData.collisionExclude = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  const leaves: DriftingLeafState[] = [];
  const palette = [0xc86428, 0xd88832, 0x8e3d1e, 0xcfa148, 0xb89668, 0x6f7a38];
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    leaves.push({
      x: (rng() - 0.5) * 34,
      z: (rng() - 0.5) * 34,
      wakeX: 0,
      wakeZ: 0,
      wakeVx: 0,
      wakeVz: 0,
      phase: rng() * 7.5,
      speed: 0.42 + rng() * 0.65,
      scale: 0.65 + rng() * 0.75,
      spin: rng() * Math.PI * 2,
    });
    color.setHex(palette[(rng() * palette.length) | 0]);
    mesh.setColorAt(i, color);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  const position = new THREE.Vector3();
  const rotation = new THREE.Euler();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const zeroVel = { x: 0, y: 0, z: 0 };

  const update = (
    elapsed: number,
    playerPosition: THREE.Vector3,
    playerVelocity: THREE.Vector3 | undefined,
    dt: number
  ) => {
    const vel = playerVelocity ?? zeroVel;
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      const pose = stepDriftingLeaf(leaf, dt, elapsed, playerPosition, vel);
      position.set(pose.x, pose.y, pose.z);
      rotation.set(pose.rotX, pose.rotY, pose.rotZ);
      quaternion.setFromEuler(rotation);
      scale.set(leaf.scale, pose.scaleY, leaf.scale);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return { mesh, update };
}

function buildCurledGroundLeafGeometry(atlasCell: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(0.26, 0.28, 2, 2);
  geometry.rotateX(-Math.PI / 2);
  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    // Natural curled autumn leaf camber so light catches edges
    posAttr.setY(i, 0.012 - (x * x + z * z) * 0.35);
  }
  geometry.computeVertexNormals();
  return remapUVs(geometry, atlasCell, LEAF_ATLAS_COLS, LEAF_ATLAS_ROWS);
}

function createReactiveGroundLeafField(
  spots: Array<{ x: number; z: number; scale: number; rotY: number; phase: number }>,
  rng: () => number
) {
  const splitIdx = Math.ceil(spots.length * 0.54);
  const mapleSpots = spots.slice(0, splitIdx);
  const oakSpots = spots.slice(splitIdx);

  const material = getGroundLeafMaterial();
  const group = new THREE.Group();
  group.name = 'reactive-ground-leaves-group';

  const mapleMesh = new THREE.InstancedMesh(buildCurledGroundLeafGeometry(0), material, mapleSpots.length);
  mapleMesh.name = 'reactive-ground-leaves';
  mapleMesh.userData.kind = 'flora';
  mapleMesh.userData.collisionExclude = true;
  mapleMesh.castShadow = false;
  mapleMesh.receiveShadow = true;
  mapleMesh.frustumCulled = false;

  const oakMesh = new THREE.InstancedMesh(buildCurledGroundLeafGeometry(1), material, Math.max(1, oakSpots.length));
  oakMesh.name = 'reactive-ground-leaves-oak';
  oakMesh.userData.kind = 'flora';
  oakMesh.userData.collisionExclude = true;
  oakMesh.castShadow = false;
  oakMesh.receiveShadow = true;
  oakMesh.frustumCulled = false;

  const palette = [0xc86428, 0xd88832, 0x8e3d1e, 0xcfa148, 0xb89668, 0x6f4324, 0x9b5426];
  const color = new THREE.Color();
  const leaves: ReactiveGroundLeaf[] = [];
  const meshLookup: Array<{ mesh: THREE.InstancedMesh; idx: number }> = [];
  const position = new THREE.Vector3();
  const rotation = new THREE.Euler();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();

  const addBatch = (batch: typeof spots, mesh: THREE.InstancedMesh) => {
    for (let i = 0; i < batch.length; i++) {
      const sp = batch[i];
      const baseY = 0.022 + (leaves.length % 9) * 0.0025;
      const leaf: ReactiveGroundLeaf = {
        homeX: sp.x,
        homeZ: sp.z,
        baseY,
        x: sp.x,
        y: baseY,
        z: sp.z,
        vx: 0,
        vy: 0,
        vz: 0,
        rotX: 0,
        rotY: sp.rotY,
        rotZ: 0,
        vRotX: 0,
        vRotY: 0,
        vRotZ: 0,
        restRotY: sp.rotY,
        scale: sp.scale,
        phase: sp.phase,
        settled: true,
      };
      leaves.push(leaf);
      meshLookup.push({ mesh, idx: i });

      color.setHex(palette[(rng() * palette.length) | 0]);
      mesh.setColorAt(i, color);

      position.set(leaf.x, leaf.y, leaf.z);
      rotation.set(0, leaf.rotY, 0);
      quaternion.setFromEuler(rotation);
      scale.setScalar(leaf.scale);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  addBatch(mapleSpots, mapleMesh);
  if (oakSpots.length > 0) addBatch(oakSpots, oakMesh);
  group.add(mapleMesh);
  if (oakSpots.length > 0) group.add(oakMesh);

  const zeroVel = { x: 0, y: 0, z: 0 };
  const wasActive = new Uint8Array(leaves.length);

  const update = (
    dt: number,
    elapsed: number,
    playerPosition: THREE.Vector3,
    playerVelocity: THREE.Vector3 | undefined
  ) => {
    const anyActive = stepReactiveGroundLeaves(
      leaves,
      dt,
      elapsed,
      playerPosition,
      playerVelocity ?? zeroVel
    );
    if (!anyActive) return;

    let mapleDirty = false;
    let oakDirty = false;
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (!leaf.settled || leaf.rotZ !== 0 || wasActive[i] === 1) {
        const target = meshLookup[i];
        position.set(leaf.x, leaf.y, leaf.z);
        rotation.set(leaf.rotX, leaf.rotY, leaf.rotZ);
        quaternion.setFromEuler(rotation);
        scale.setScalar(leaf.scale);
        matrix.compose(position, quaternion, scale);
        target.mesh.setMatrixAt(target.idx, matrix);
        wasActive[i] = leaf.settled && leaf.rotZ === 0 ? 0 : 1;
        if (target.mesh === mapleMesh) mapleDirty = true;
        else oakDirty = true;
      }
    }
    if (mapleDirty) mapleMesh.instanceMatrix.needsUpdate = true;
    if (oakDirty) oakMesh.instanceMatrix.needsUpdate = true;
  };

  return { group, update };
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
  ground.position.y = 0;
  ground.receiveShadow = true;
  ground.name = 'ground-mud';
  ground.userData.collisionExclude = true;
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
    const prevP = new THREE.Vector3();
    const left = new THREE.Vector3();
    let arcDist = 0;

    for (let i = 0; i <= divisions; i++) {
      const t = i / divisions;
      curve.getPoint(t, p);
      if (i > 0) arcDist += p.distanceTo(prevP);
      prevP.copy(p);
      // In the XZ plane the "normal" for a ground ribbon is simply perpendicular to the
      // tangent, so derive it directly rather than trusting Frenet normals (which flip).
      const tangent = frames.tangents[Math.min(i, divisions - 1)];
      left.set(-tangent.z, 0, tangent.x).normalize();

      verts.push(p.x + left.x * half, roadY, p.z + left.z * half);
      verts.push(p.x - left.x * half, roadY, p.z - left.z * half);
      const vCoord = arcDist / TILE_METRES.dirt_road;
      const uSpan = width / TILE_METRES.dirt_road;
      uvs.push(0, vCoord, uSpan, vCoord);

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
    const patch = new THREE.Mesh(
      applyPlanarWorldUVs(new THREE.CircleGeometry(r, 20), r * 2, r * 2, TILE_METRES.grass_forest),
      grassMat
    );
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
  const bank = new THREE.Mesh(
    applyPlanarWorldUVs(new THREE.RingGeometry(10.6, 13.4, 24), 26.8, 26.8, TILE_METRES.mud_ground),
    getMaterial('mud_ground')
  );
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
  const bridgePlankGeo = applyBoxWorldUVs(new THREE.BoxGeometry(1.5, 0.07, 0.32), TILE_METRES.wood_planks);
  const bridgePostGeo = applyCylinderWorldUVs(new THREE.CylinderGeometry(0.035, 0.045, 0.85, 6), 0.04, 0.85, TILE_METRES.bark_pine);
  for (const [bx, bz, rot] of [[30, 20, 0.5], [38, 29, 0.42]] as const) {
    const bridge = new THREE.Group();
    for (let i = 0; i < 9; i++) {
      const plank = new THREE.Mesh(bridgePlankGeo, getMaterial('wood_planks'));
      plank.position.set(0, 0.18 + Math.sin(i * 0.5) * 0.015, (i - 4) * 0.36);
      plank.rotation.y = (rng() - 0.5) * 0.05;
      plank.castShadow = true;
      bridge.add(plank);
    }
    // Rope handrails on posts
    const railMat = plainMaterials.rope();
    for (const sx of [-0.7, 0.7]) {
      for (let i = 0; i < 3; i++) {
        const post = new THREE.Mesh(bridgePostGeo, getMaterial('bark_pine'));
        post.position.set(sx, 0.55, (i - 1) * 1.4);
        post.castShadow = true;
        bridge.add(post);
      }
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 3.0, 5), railMat);
      rope.rotation.x = Math.PI / 2;
      rope.position.set(sx, 0.95, 0);
      rope.userData.collisionExclude = true;
      bridge.add(rope);
    }
    bridge.position.set(bx, 0, bz);
    bridge.rotation.y = rot;
    root.add(bridge);
  }

  /* ---------------- Central compound ---------------- */

  const compoundRadius = 9.5;
  const compoundCenter = new THREE.Vector3(0, 0, 0);

  // Palisade ring with a gate gap facing the south road (a = 0 deg -> +Z)
  const segments = 12;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const deg = (a * 180) / Math.PI;
    if (deg < 20 || deg > 340) continue;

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
  const gatePostGeo = applyCylinderWorldUVs(
    new THREE.CylinderGeometry(0.19, 0.22, 3.0, 8),
    0.205,
    3.0,
    TILE_METRES.bark_pine
  );
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(gatePostGeo, getMaterial('bark_pine'));
    post.position.set(sx * 2.6, 1.5, compoundRadius * 0.92);
    post.castShadow = true;
    root.add(post);
  }
  const lintel = new THREE.Mesh(
    applyBoxWorldUVs(new THREE.BoxGeometry(5.6, 0.28, 0.3), TILE_METRES.wood_planks),
    getMaterial('wood_planks')
  );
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
    [-12.5, 7.5, 7], [13.5, -5.5, 7], [-7.5, -13.5, 7.5], [15, 11, 7],
    [-16, 12, 6.5], [17, 14, 6.5], [-13, -14, 6], [24, 18, 7.5],
    [42, 32, 8.5], [-9, 9.5, 5.5], [9, 9.5, 5.5], [-10, -8, 6],
    [10, -8, 6], [26, -12, 7.5], [-32, -8, 8], [18, 30, 7.5],
    [-5.5, 13, 6], [5.5, 13, 6], [-11, 16, 7], [11, 16, 7],
    [-18, 22, 8], [18, 22, 8], [0, 20, 6.5], [-8, -19, 7],
    [8, -19, 7], [-20, 0, 8], [20, 0, 8], [0, -24, 9],
    [-25, 12, 9], [25, -14, 9], [-16, -24, 8.5], [16, 28, 8.5],
    [-6, 6, 4.5], [6, 6, 4.5], [-6, -7, 4.5], [6, -7, 4.5],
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
  for (let i = 0; i < 155; i++) {
    const a = rng() * Math.PI * 2;
    const isBorder = i < 32;
    const dist = isBorder ? 13.5 + rng() * 11 : playRadius + 1.0 + rng() * 32;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (Math.abs(x) < 5 && z > 8 && z < 50) continue;
    if (Math.hypot(x - 34, z - 24) < 13) continue;
    if (Math.hypot(x + 26, z + 20) < 16) continue;
    if (Math.hypot(x - 24, z + 24) < 12) continue;
    if (Math.hypot(x + 30, z - 26) < 11) continue;
    if (Math.abs(Math.hypot(x, z) - 24) < 3.8) continue;
    treeList.push({
      x,
      z,
      height: 1.5 + rng() * 2.7,
      kind: 'young',
      rot: rng() * Math.PI * 2,
      width: 0.85 + rng() * 0.4,
      lod: 'near',
      tint: 0.88 + rng() * 0.28,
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

  const vegAvoid = (x: number, z: number) =>
    onRoad(x, z) || inPond(x, z) || inYard(x, z) || inCabin(x, z) || inRuin(x, z);

  const fields: Array<{ cell: number; flat?: boolean; inst: FieldInstance[] }> = [
    // Dense splaying sedge/grass carpet across the forest floor & clearing perimeter
    { cell: VEG_CELL.GRASS, inst: scatter(9200, playRadius - 2.0, worldRadius * 0.92, () => 0.44 + rng() * 0.58, vegAvoid) },
    { cell: VEG_CELL.DRY_GRASS, inst: scatter(2500, playRadius - 1.5, worldRadius * 0.88, () => 0.44 + rng() * 0.56, vegAvoid) },
    // Dense ferns & broadleaf undergrowth across shaded ground
    { cell: VEG_CELL.FERN, inst: scatter(2000, playRadius + 0.2, worldRadius * 0.85, () => 0.58 + rng() * 0.68, vegAvoid) },
    { cell: VEG_CELL.FERN_ALT, inst: scatter(1200, playRadius + 0.4, worldRadius * 0.84, () => 0.5 + rng() * 0.6, vegAvoid) },
    { cell: VEG_CELL.DEAD_FERN, inst: scatter(780, playRadius + 0.6, worldRadius * 0.8, () => 0.48 + rng() * 0.56, vegAvoid) },
    { cell: VEG_CELL.BROADLEAF, inst: scatter(1650, playRadius - 1.0, worldRadius * 0.85, () => 0.46 + rng() * 0.58, vegAvoid) },
    { cell: VEG_CELL.BUSH, inst: scatter(660, playRadius + 0.8, worldRadius * 0.78, () => 0.88 + rng() * 0.95, vegAvoid) },
    // Overlapping lobed oak & maple leaf-litter carpets covering the forest floor
    { cell: VEG_CELL.LITTER, flat: true, inst: scatter(2600, playRadius - 2.0, worldRadius * 0.86, () => 1.3 + rng() * 1.5, vegAvoid) },
  ];

  const vegGroup = new THREE.Group();
  vegGroup.name = 'vegetation-field';
  for (const f of fields) {
    const mesh = createVegetationField({ instances: f.inst, cell: f.cell, flat: f.flat });
    if (mesh) vegGroup.add(mesh);
  }
  root.add(vegGroup);

  // Camera/player-local layer of falling broadleaf tree litter reactive to player wake
  const leafDrift = createLeafDrift(260, seeded(0x1ea5));
  root.add(leafDrift.mesh);
  leafDrift.update(0, new THREE.Vector3(0, 2, 10), undefined, 0.016);

  // Physically reactive 3D maple & oak ground leaves carpeting the forest floor, gate, & borders
  const groundLeafSpots: Array<{ x: number; z: number; scale: number; rotY: number; phase: number }> = [];
  {
    let guard = 36000;
    while (groundLeafSpots.length < 4400 && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      // Concentrate heavily in the playable clearing, gate, and treeline (4..28 m), extending out to 42 m
      const dist = guard % 3 === 0 ? 14 + rng() * 28 : 4.0 + Math.pow(rng(), 0.72) * 23;
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (inPond(x, z) || inCabin(x, z) || inRuin(x, z)) continue;
      if (Math.hypot(x, z) < 3.0) continue; // watchtower interior base
      groundLeafSpots.push({
        x,
        z,
        scale: 1.05 + rng() * 1.05,
        rotY: rng() * Math.PI * 2,
        phase: rng() * Math.PI * 2,
      });
    }
  }
  const reactiveGroundLeaves = createReactiveGroundLeafField(groundLeafSpots, seeded(0x91ef));
  root.add(reactiveGroundLeaves.group);

  // Ground clutter inside the clearing: wood chips around the yard, scattered stones and
  // sparse weeds between the buildings. All instanced — a few draw calls for thousands of
  // pieces. This is the micro-detail that keeps the open ground from reading as bare mud.
  {
    const chipGeo = applyBoxWorldUVs(new THREE.BoxGeometry(0.14, 0.03, 0.07), TILE_METRES.wood_planks);
    const chipMat = getMaterial('wood_planks');
    const chips = new THREE.InstancedMesh(chipGeo, chipMat, 850);
    chips.name = 'wood-chips-clutter';
    chips.userData.collisionExclude = true;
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

    // Stones: small granite pebbles textured with rock_granite and excluded from foot collisions
    const stoneGeo = applyBoxWorldUVs(new THREE.DodecahedronGeometry(0.12, 0), TILE_METRES.rock_granite);
    const stoneMat = getMaterial('rock_granite');
    const stones = new THREE.InstancedMesh(stoneGeo, stoneMat, 700);
    stones.name = 'scattered-physical-stones';
    stones.userData.collisionExclude = true;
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

    // Fallen woodland twigs & small sticks woven into the leaf & moss carpet
    const twigGeo = applyCylinderWorldUVs(
      new THREE.CylinderGeometry(0.015, 0.023, 1, 5, 2),
      0.019,
      1,
      TILE_METRES.bark_pine
    );
    twigGeo.rotateZ(Math.PI / 2);
    const twigPos = twigGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < twigPos.count; i++) {
      const tx = twigPos.getX(i);
      twigPos.setZ(i, twigPos.getZ(i) + Math.sin(tx * 4.5) * 0.042);
    }
    twigGeo.computeVertexNormals();
    const twigs = new THREE.InstancedMesh(twigGeo, getMaterial('bark_pine'), 1300);
    twigs.name = 'woodland-twigs-carpet';
    twigs.userData.kind = 'flora';
    twigs.userData.collisionExclude = true;
    placed = 0;
    guard = 13000;
    while (placed < 1300 && guard-- > 0) {
      const a = rng() * Math.PI * 2;
      const dist = 3.8 + Math.pow(rng(), 0.78) * 34;
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;
      if (inPond(x, z) || inCabin(x, z) || inRuin(x, z)) continue;
      pos.set(x, 0.022 + rng() * 0.014, z);
      eul.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      quat.setFromEuler(eul);
      const len = 0.36 + rng() * 0.62;
      scl.set(len, 0.85 + rng() * 0.5, 0.85 + rng() * 0.5);
      mtx.compose(pos, quat, scl);
      twigs.setMatrixAt(placed++, mtx);
    }
    twigs.count = placed;
    twigs.instanceMatrix.needsUpdate = true;
    twigs.computeBoundingSphere();
    twigs.castShadow = false;
    twigs.receiveShadow = true;
    root.add(twigs);

    // Lush ground-hugging grass, ferns, shrubs & leaf-litter carpet inside the compound & borders
    const inGateCorridor = (x: number, z: number) => Math.abs(x) < 1.15 && z > 7.2 && z < 14.5;
    const inShedsOrTower = (x: number, z: number) =>
      Math.hypot(x, z) < 3.1 ||
      Math.hypot(x + 5.2, z + 4.2) < 2.4 ||
      Math.hypot(x - 5.4, z + 5.0) < 2.8;
    const weedAvoid = (x: number, z: number) =>
      inPond(x, z) || inYard(x, z) || inCabin(x, z) || inRuin(x, z) ||
      inGateCorridor(x, z) || inShedsOrTower(x, z) ||
      Math.hypot(x, z) > playRadius;
    const litterAvoid = (x: number, z: number) =>
      inPond(x, z) || inYard(x, z) || inCabin(x, z) || inRuin(x, z) ||
      inShedsOrTower(x, z) || Math.hypot(x, z) > playRadius + 4;
    const clearingVegSpecs: Array<{ cell: number; count: number; minR: number; maxR?: number; sizeFn: () => number; flat?: boolean; avoid?: (x: number, z: number) => boolean }> = [
      { cell: VEG_CELL.GRASS, count: 4400, minR: 3.3, sizeFn: () => 0.42 + rng() * 0.54 },
      { cell: VEG_CELL.DRY_GRASS, count: 1450, minR: 4.0, sizeFn: () => 0.4 + rng() * 0.5 },
      { cell: VEG_CELL.BROADLEAF, count: 1150, minR: 4.2, sizeFn: () => 0.44 + rng() * 0.54 },
      { cell: VEG_CELL.FERN, count: 1050, minR: 6.0, sizeFn: () => 0.52 + rng() * 0.62 },
      { cell: VEG_CELL.BUSH, count: 250, minR: 9.8, sizeFn: () => 0.8 + rng() * 0.82 },
      { cell: VEG_CELL.LITTER, count: 2400, minR: 3.5, maxR: playRadius + 3.8, sizeFn: () => 1.25 + rng() * 1.35, flat: true, avoid: litterAvoid },
    ];
    for (const spec of clearingVegSpecs) {
      const clearingMesh = createVegetationField({
        instances: scatter(spec.count, spec.minR, spec.maxR ?? playRadius - 0.1, spec.sizeFn, spec.avoid ?? weedAvoid),
        cell: spec.cell,
        flat: spec.flat,
      });
      if (clearingMesh) root.add(clearingMesh);
    }
  }

  // Individual clumps near the play area for close-up variety (random atlas cells)
  const undergrowth = new THREE.Group();
  undergrowth.name = 'undergrowth';
  for (let i = 0; i < 240; i++) {
    const a = rng() * Math.PI * 2;
    const dist = playRadius - 6.0 + rng() * 21;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (onRoad(x, z) || inPond(x, z) || (Math.abs(x) < 1.8 && z > 6.5 && z < 16)) continue;
    const clump = createFoliageClump({ size: 0.52 + rng() * 0.78, rng });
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

  // Bare-soil decals: kept compact inside the inner compound & yard so the outer forest floor stays lush.
  for (let i = 0; i < 14; i++) {
    const a = rng() * Math.PI * 2;
    const dist = rng() * 8.2;
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (inPond(x, z)) continue;
    const patch = createDirtPatch(1.6 + rng() * 1.8, rng() > 0.6 ? 1 : 0);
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

  // Preserve full detailed authored geometry and world-meter UVs while building BVH trees
  // and optional BoxHelpers; build shape-matched Rapier colliders from the final meshes.
  const primitiveReport = simplifyWorldObjects(root, {
    preserveGeometry: true,
    showBounds: opts.showBounds,
    buildBvh: true,
  });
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

  let lastElapsed = 0;
  const update = (
    elapsed: number,
    playerPosition: THREE.Vector3,
    playerVelocity?: THREE.Vector3,
    delta?: number
  ) => {
    const dt = delta ?? Math.min(Math.max(elapsed - lastElapsed, 0.001), 0.05);
    lastElapsed = elapsed;
    leafDrift.update(elapsed, playerPosition, playerVelocity, dt);
    reactiveGroundLeaves.update(dt, elapsed, playerPosition, playerVelocity);
    setVegetationInteractionCenter(playerPosition, playerVelocity);
  };

  return {
    root,
    markerHandle,
    collisionBounds,
    primitiveReport,
    stats: { meshes, triangles: Math.round(triangles), materials: matSet.size },
    update,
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
