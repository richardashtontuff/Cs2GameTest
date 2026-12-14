import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GAMEPLAY_WORLD_HALF_EXTENT } from './WorldBounds';

/**
 * Every static collider in the game is an oriented box — the geometry simplifier has
 * reduced the world to primitives, so collision only needs (center, half-extents, yaw).
 * Arena ledges and camp props share this one spec instead of two parallel pipelines.
 */
export interface StaticBoxColliderSpec {
  center: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number; w: number };
}

/** Axis-aligned footprint used by arena ledge/climb gameplay logic. */
export interface ArenaColliderSpec {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

/** Convert an axis-aligned arena footprint into the unified oriented-box collider spec. */
export function arenaSpecToBox(crate: ArenaColliderSpec): StaticBoxColliderSpec {
  const hx = Math.max((crate.maxX - crate.minX) * 0.5, 0.05);
  const hy = Math.max(crate.height * 0.5, 0.05);
  const hz = Math.max((crate.maxZ - crate.minZ) * 0.5, 0.05);
  return {
    center: { x: (crate.minX + crate.maxX) * 0.5, y: hy, z: (crate.minZ + crate.maxZ) * 0.5 },
    halfExtents: { x: hx, y: hy, z: hz },
  };
}

const PLAYER_HALF_HEIGHT = 0.55;
const PLAYER_RADIUS = 0.35;
const PLAYER_CENTER_OFFSET_Y = PLAYER_HALF_HEIGHT + PLAYER_RADIUS; // 0.90 m above feet

/**
 * WebAssembly Rapier3D physics world backing player kinematic capsule movement,
 * obstacle sliding, floor support detection, and solid-world raycasts.
 */
export class PhysicsWorld {
  private world: RAPIER.World;
  private controller: RAPIER.KinematicCharacterController;
  private playerBody: RAPIER.RigidBody;
  private playerCollider: RAPIER.Collider;
  private staticColliders: RAPIER.Collider[] = [];
  private disposed = false;

  private constructor(
    world: RAPIER.World,
    controller: RAPIER.KinematicCharacterController,
    playerBody: RAPIER.RigidBody,
    playerCollider: RAPIER.Collider
  ) {
    this.world = world;
    this.controller = controller;
    this.playerBody = playerBody;
    this.playerCollider = playerCollider;
  }

  public static async create(): Promise<PhysicsWorld> {
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -23, z: 0 });
    // Character movement is supplied as per-frame displacement; keep Rapier's query/world
    // update cadence fixed so collider propagation does not depend on monitor refresh rate.
    world.timestep = 1 / 60;

    // Continuous world-floor bound covers the entire authored 216 m camp ground plane.
    const groundDesc = RAPIER.ColliderDesc.cuboid(110, 0.2, 110)
      .setTranslation(0, -0.2, 0)
      .setFriction(0.9)
      .setRestitution(0);
    world.createCollider(groundDesc);

    // Player kinematic capsule resting at spawn (0, 0, 10)
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      0,
      PLAYER_CENTER_OFFSET_Y,
      10
    );
    const playerBody = world.createRigidBody(bodyDesc);
    const colliderDesc = RAPIER.ColliderDesc.capsule(PLAYER_HALF_HEIGHT, PLAYER_RADIUS)
      .setFriction(0)
      .setRestitution(0);
    const playerCollider = world.createCollider(colliderDesc, playerBody);

    const controller = world.createCharacterController(0.025);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setSlideEnabled(true);
    controller.setMaxSlopeClimbAngle((45 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((38 * Math.PI) / 180);
    controller.enableSnapToGround(0.2);
    // Step over small forest-floor clutter, but keep the deliberate mantle mechanic for crates.
    controller.enableAutostep(0.28, 0.18, false);

    return new PhysicsWorld(world, controller, playerBody, playerCollider);
  }

  /**
   * Rebuild every static obstacle collider from unified oriented-box specs. Arena ledges
   * are converted through `arenaSpecToBox` so both sources share one insertion path, and
   * invalid boxes (non-finite or non-positive extents) are skipped rather than corrupting
   * the Rapier broad phase.
   */
  public setStaticWorldColliders(
    crates: ArenaColliderSpec[] = [],
    environment: StaticBoxColliderSpec[] = []
  ): void {
    if (this.disposed) return;
    for (const collider of this.staticColliders) {
      this.world.removeCollider(collider, false);
    }
    this.staticColliders = [];

    const boxes: StaticBoxColliderSpec[] = [
      ...crates.map(arenaSpecToBox),
      ...environment,
    ];

    for (const box of boxes) {
      const { x: hx, y: hy, z: hz } = box.halfExtents;
      const { x: cx, y: cy, z: cz } = box.center;
      const rotation = box.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
      const rotationLength = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w);
      if (
        ![hx, hy, hz, cx, cy, cz, rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite) ||
        hx <= 0 || hy <= 0 || hz <= 0 || rotationLength < 1e-6
      ) continue;
      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(cx, cy, cz)
          .setRotation({
            x: rotation.x / rotationLength,
            y: rotation.y / rotationLength,
            z: rotation.z / rotationLength,
            w: rotation.w / rotationLength,
          })
          .setFriction(0.78)
          .setRestitution(0)
      );
      this.staticColliders.push(collider);
    }
    this.world.step();
  }

  public syncPlayerPosition(pos: THREE.Vector3): void {
    if (this.disposed) return;
    const cy = pos.y + PLAYER_CENTER_OFFSET_Y;
    this.playerBody.setTranslation({ x: pos.x, y: cy, z: pos.z }, true);
    this.playerBody.setNextKinematicTranslation({ x: pos.x, y: cy, z: pos.z });
  }

  public movePlayer(
    currentPos: THREE.Vector3,
    desiredDelta: { x: number; y: number; z: number }
  ): { x: number; y: number; z: number; grounded: boolean } {
    if (this.disposed) {
      return {
        x: currentPos.x + desiredDelta.x,
        y: Math.max(0, currentPos.y + desiredDelta.y),
        z: currentPos.z + desiredDelta.z,
        grounded: currentPos.y <= 0.001,
      };
    }

    // Ensure controller starts from the caller's exact foot position
    this.playerBody.setTranslation(
      {
        x: currentPos.x,
        y: currentPos.y + PLAYER_CENTER_OFFSET_Y,
        z: currentPos.z,
      },
      true
    );

    this.controller.computeColliderMovement(this.playerCollider, desiredDelta);
    const movement = this.controller.computedMovement();
    const grounded = this.controller.computedGrounded();

    const nextX = THREE.MathUtils.clamp(currentPos.x + movement.x, -GAMEPLAY_WORLD_HALF_EXTENT, GAMEPLAY_WORLD_HALF_EXTENT);
    const nextY = Math.max(0, currentPos.y + movement.y);
    const nextZ = THREE.MathUtils.clamp(currentPos.z + movement.z, -GAMEPLAY_WORLD_HALF_EXTENT, GAMEPLAY_WORLD_HALF_EXTENT);

    this.playerBody.setNextKinematicTranslation({
      x: nextX,
      y: nextY + PLAYER_CENTER_OFFSET_Y,
      z: nextZ,
    });
    this.world.step();

    return { x: nextX, y: nextY, z: nextZ, grounded };
  }

  public castRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): { distance: number; point: THREE.Vector3 } | null {
    if (this.disposed) return null;
    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z }
    );
    const hit = this.world.castRay(ray, maxDist, true, undefined, undefined, this.playerCollider);
    if (!hit) return null;
    const point = new THREE.Vector3(
      origin.x + dir.x * hit.timeOfImpact,
      origin.y + dir.y * hit.timeOfImpact,
      origin.z + dir.z * hit.timeOfImpact
    );
    return { distance: hit.timeOfImpact, point };
  }

  public getColliderCount(): number {
    // Static obstacle boxes plus the static ground and player capsule.
    return this.staticColliders.length + 2;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.removeCharacterController(this.controller);
    this.world.free();
  }
}
