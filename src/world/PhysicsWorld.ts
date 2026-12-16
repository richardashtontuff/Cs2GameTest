import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

export interface StaticBoxColliderSpec {
  shape?: 'cuboid';
  center: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number; w: number };
}

export interface StaticCylinderColliderSpec {
  shape: 'cylinder';
  center: { x: number; y: number; z: number };
  halfHeight: number;
  radius: number;
  rotation?: { x: number; y: number; z: number; w: number };
  /** Optional fallback half-extents for inspection/tests. */
  halfExtents?: { x: number; y: number; z: number };
}

export interface StaticBallColliderSpec {
  shape: 'ball';
  center: { x: number; y: number; z: number };
  radius: number;
  halfExtents?: { x: number; y: number; z: number };
}

export interface StaticConvexHullColliderSpec {
  shape: 'convexHull';
  center: { x: number; y: number; z: number };
  points: Float32Array | number[];
  rotation?: { x: number; y: number; z: number; w: number };
  halfExtents?: { x: number; y: number; z: number };
}

export type StaticColliderSpec =
  | StaticBoxColliderSpec
  | StaticCylinderColliderSpec
  | StaticBallColliderSpec
  | StaticConvexHullColliderSpec;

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
    shape: 'cuboid',
    center: { x: (crate.minX + crate.maxX) * 0.5, y: hy, z: (crate.minZ + crate.maxZ) * 0.5 },
    halfExtents: { x: hx, y: hy, z: hz },
  };
}

/**
 * Tight capsule proportions matched directly to the normalized 2.4 m humanoid character:
 * - Standing capsule height: 2 * 0.86 + 2 * 0.28 = 2.28 m (encloses 1.92 m eyes & helmet)
 * - Crouched capsule height: 2 * 0.57 + 2 * 0.28 = 1.70 m (matches 1.48 m crouch eye height)
 * - Shoulder radius: 0.28 m (0.56 m body width for clean doorway & crate clearance)
 */
export const PLAYER_RADIUS = 0.28;
export const PLAYER_STANDING_HALF_HEIGHT = 0.86;
export const PLAYER_CROUCH_HALF_HEIGHT = 0.57;
export const PLAYER_STANDING_OFFSET_Y = PLAYER_STANDING_HALF_HEIGHT + PLAYER_RADIUS; // 1.14 m
export const PLAYER_CROUCH_OFFSET_Y = PLAYER_CROUCH_HALF_HEIGHT + PLAYER_RADIUS; // 0.85 m

function normalizeQuat(rotation?: { x: number; y: number; z: number; w: number }) {
  const r = rotation ?? { x: 0, y: 0, z: 0, w: 1 };
  const len = Math.hypot(r.x, r.y, r.z, r.w);
  if (!Number.isFinite(len) || len < 1e-6) return null;
  return { x: r.x / len, y: r.y / len, z: r.z / len, w: r.w / len };
}

/**
 * WebAssembly Rapier3D physics world backing player kinematic capsule movement,
 * shape-matched static obstacle colliders (cuboid, cylinder, ball, convexHull),
 * floor support detection, crouch clearance checks, and solid-world raycasts.
 */
export class PhysicsWorld {
  private world: RAPIER.World;
  private controller: RAPIER.KinematicCharacterController;
  private playerBody: RAPIER.RigidBody;
  private playerCollider: RAPIER.Collider;
  private standingCheckShape: RAPIER.Capsule;
  private staticColliders: RAPIER.Collider[] = [];
  private crouching = false;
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
    this.standingCheckShape = new RAPIER.Capsule(
      PLAYER_STANDING_HALF_HEIGHT - 0.04,
      PLAYER_RADIUS - 0.01
    );
  }

  public static async create(): Promise<PhysicsWorld> {
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -23, z: 0 });
    world.timestep = 1 / 60;

    // Continuous world-floor bound aligned flush at y = 0.
    const groundDesc = RAPIER.ColliderDesc.cuboid(120, 0.2, 120)
      .setTranslation(0, -0.2, 0)
      .setFriction(0.9)
      .setRestitution(0);
    world.createCollider(groundDesc);

    // Player kinematic capsule resting at spawn (0, 0, 10)
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      0,
      PLAYER_STANDING_OFFSET_Y,
      10
    );
    const playerBody = world.createRigidBody(bodyDesc);
    const colliderDesc = RAPIER.ColliderDesc.capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_RADIUS)
      .setFriction(0)
      .setRestitution(0);
    const playerCollider = world.createCollider(colliderDesc, playerBody);

    const controller = world.createCharacterController(0.02);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setSlideEnabled(true);
    controller.setMaxSlopeClimbAngle((46 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((38 * Math.PI) / 180);
    controller.enableSnapToGround(0.18);
    // Step cleanly onto cabin porch steps (0.12 m) and footbridge planks (0.18 m) without vaulting crates.
    controller.enableAutostep(0.24, 0.16, false);

    return new PhysicsWorld(world, controller, playerBody, playerCollider);
  }

  private getCurrentCenterOffsetY(): number {
    return this.crouching ? PLAYER_CROUCH_OFFSET_Y : PLAYER_STANDING_OFFSET_Y;
  }

  public isCrouching(): boolean {
    return this.crouching;
  }

  public getPlayerDimensions(): {
    radius: number;
    standingHeight: number;
    crouchHeight: number;
    currentHeight: number;
    isCrouching: boolean;
  } {
    const standingHeight = (PLAYER_STANDING_HALF_HEIGHT + PLAYER_RADIUS) * 2;
    const crouchHeight = (PLAYER_CROUCH_HALF_HEIGHT + PLAYER_RADIUS) * 2;
    return {
      radius: PLAYER_RADIUS,
      standingHeight,
      crouchHeight,
      currentHeight: this.crouching ? crouchHeight : standingHeight,
      isCrouching: this.crouching,
    };
  }

  /** Returns true when standing upright at `footPos` would not intersect any static obstacle. */
  public canStandUp(footPos: THREE.Vector3): boolean {
    if (this.disposed) return true;
    const hit = this.world.intersectionWithShape(
      { x: footPos.x, y: footPos.y + PLAYER_STANDING_OFFSET_Y + 0.04, z: footPos.z },
      { x: 0, y: 0, z: 0, w: 1 },
      this.standingCheckShape,
      undefined,
      undefined,
      this.playerCollider
    );
    return !hit;
  }

  /**
   * Toggle crouch capsule height smoothly while preventing standing up inside low overhangs.
   * Returns the resulting active crouch state.
   */
  public setCrouching(wantsCrouch: boolean, footPos: THREE.Vector3): boolean {
    if (this.disposed) {
      this.crouching = wantsCrouch;
      return this.crouching;
    }
    if (wantsCrouch === this.crouching) return this.crouching;
    if (!wantsCrouch && !this.canStandUp(footPos)) {
      return this.crouching;
    }
    this.crouching = wantsCrouch;
    this.playerCollider.setHalfHeight(
      this.crouching ? PLAYER_CROUCH_HALF_HEIGHT : PLAYER_STANDING_HALF_HEIGHT
    );
    this.syncPlayerPosition(footPos);
    return this.crouching;
  }

  /**
   * Rebuild every static obstacle collider from shape-matched specs (cuboid, cylinder,
   * ball, convexHull). Invalid specs are skipped safely rather than corrupting Rapier.
   */
  public setStaticWorldColliders(
    crates: ArenaColliderSpec[] = [],
    environment: StaticColliderSpec[] = []
  ): void {
    if (this.disposed) return;
    for (const collider of this.staticColliders) {
      this.world.removeCollider(collider, false);
    }
    this.staticColliders = [];

    const specs: StaticColliderSpec[] = [
      ...crates.map(arenaSpecToBox),
      ...environment,
    ];

    for (const spec of specs) {
      const { x: cx, y: cy, z: cz } = spec.center;
      if (![cx, cy, cz].every(Number.isFinite)) continue;

      let desc: RAPIER.ColliderDesc | null = null;

      if (spec.shape === 'cylinder') {
        const q = normalizeQuat(spec.rotation);
        if (
          !q ||
          !Number.isFinite(spec.halfHeight) ||
          !Number.isFinite(spec.radius) ||
          spec.halfHeight <= 0 ||
          spec.radius <= 0
        ) {
          continue;
        }
        desc = RAPIER.ColliderDesc.cylinder(spec.halfHeight, spec.radius)
          .setTranslation(cx, cy, cz)
          .setRotation(q);
      } else if (spec.shape === 'ball') {
        if (!Number.isFinite(spec.radius) || spec.radius <= 0) continue;
        desc = RAPIER.ColliderDesc.ball(spec.radius).setTranslation(cx, cy, cz);
      } else if (spec.shape === 'convexHull') {
        const q = normalizeQuat(spec.rotation);
        const pts = spec.points instanceof Float32Array ? spec.points : new Float32Array(spec.points);
        if (!q || pts.length < 12) continue;
        let allFinite = true;
        for (let i = 0; i < pts.length; i++) {
          if (!Number.isFinite(pts[i])) {
            allFinite = false;
            break;
          }
        }
        if (!allFinite) continue;
        const hullDesc = RAPIER.ColliderDesc.convexHull(pts);
        if (hullDesc) {
          desc = hullDesc.setTranslation(cx, cy, cz).setRotation(q);
        } else if (spec.halfExtents) {
          const { x: hx, y: hy, z: hz } = spec.halfExtents;
          if ([hx, hy, hz].every(Number.isFinite) && hx > 0 && hy > 0 && hz > 0) {
            desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
              .setTranslation(cx, cy, cz)
              .setRotation(q);
          }
        }
      } else {
        const q = normalizeQuat(spec.rotation);
        const { x: hx, y: hy, z: hz } = spec.halfExtents;
        if (!q || ![hx, hy, hz].every(Number.isFinite) || hx <= 0 || hy <= 0 || hz <= 0) {
          continue;
        }
        desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(cx, cy, cz)
          .setRotation(q);
      }

      if (!desc) continue;
      desc.setFriction(0.78).setRestitution(0);
      const collider = this.world.createCollider(desc);
      this.staticColliders.push(collider);
    }

    this.world.step();
  }

  public syncPlayerPosition(pos: THREE.Vector3): void {
    if (this.disposed) return;
    const cy = pos.y + this.getCurrentCenterOffsetY();
    this.playerBody.setTranslation({ x: pos.x, y: cy, z: pos.z }, true);
    this.playerBody.setNextKinematicTranslation({ x: pos.x, y: cy, z: pos.z });
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  public movePlayer(
    currentPos: THREE.Vector3,
    desiredDelta: { x: number; y: number; z: number }
  ): { x: number; y: number; z: number; grounded: boolean; ceilingHit: boolean } {
    if (this.disposed) {
      return {
        x: currentPos.x + desiredDelta.x,
        y: Math.max(0, currentPos.y + desiredDelta.y),
        z: currentPos.z + desiredDelta.z,
        grounded: currentPos.y <= 0.001,
        ceilingHit: false,
      };
    }

    const offsetY = this.getCurrentCenterOffsetY();

    // Ensure controller starts from the caller's exact foot position
    this.playerBody.setTranslation(
      {
        x: currentPos.x,
        y: currentPos.y + offsetY,
        z: currentPos.z,
      },
      true
    );
    this.world.propagateModifiedBodyPositionsToColliders();

    this.controller.computeColliderMovement(this.playerCollider, desiredDelta);
    const movement = this.controller.computedMovement();
    const grounded = this.controller.computedGrounded();
    const ceilingHit = desiredDelta.y > 1e-4 && movement.y < desiredDelta.y * 0.45;

    const nextX = currentPos.x + movement.x;
    const nextY = Math.max(0, currentPos.y + movement.y);
    const nextZ = currentPos.z + movement.z;

    this.playerBody.setNextKinematicTranslation({
      x: nextX,
      y: nextY + offsetY,
      z: nextZ,
    });
    this.world.step();

    return { x: nextX, y: nextY, z: nextZ, grounded, ceilingHit };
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
    // Static obstacle colliders plus the static ground and player capsule.
    return this.staticColliders.length + 2;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.removeCharacterController(this.controller);
    this.world.free();
  }
}
