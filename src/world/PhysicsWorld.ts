import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

export interface ArenaColliderSpec {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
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
  private arenaColliders: RAPIER.Collider[] = [];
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

    // Ground slab from y = -0.4 to y = 0.0
    const groundDesc = RAPIER.ColliderDesc.cuboid(64, 0.2, 64).setTranslation(0, -0.2, 0);
    world.createCollider(groundDesc);

    // Player kinematic capsule resting at spawn (0, 0, 10)
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      0,
      PLAYER_CENTER_OFFSET_Y,
      10
    );
    const playerBody = world.createRigidBody(bodyDesc);
    const colliderDesc = RAPIER.ColliderDesc.capsule(PLAYER_HALF_HEIGHT, PLAYER_RADIUS);
    const playerCollider = world.createCollider(colliderDesc, playerBody);

    const controller = world.createCharacterController(0.02);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setMaxSlopeClimbAngle((45 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((30 * Math.PI) / 180);
    controller.enableSnapToGround(0.18);

    return new PhysicsWorld(world, controller, playerBody, playerCollider);
  }

  public setArenaColliders(crates: ArenaColliderSpec[]): void {
    if (this.disposed) return;
    for (const c of this.arenaColliders) {
      this.world.removeCollider(c, false);
    }
    this.arenaColliders = [];

    for (const crate of crates) {
      const hx = Math.max((crate.maxX - crate.minX) * 0.5, 0.05);
      const hy = Math.max(crate.height * 0.5, 0.05);
      const hz = Math.max((crate.maxZ - crate.minZ) * 0.5, 0.05);
      const cx = (crate.minX + crate.maxX) * 0.5;
      const cy = hy;
      const cz = (crate.minZ + crate.maxZ) * 0.5;
      const col = this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz)
      );
      this.arenaColliders.push(col);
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

    const nextX = THREE.MathUtils.clamp(currentPos.x + movement.x, -34, 34);
    const nextY = Math.max(0, currentPos.y + movement.y);
    const nextZ = THREE.MathUtils.clamp(currentPos.z + movement.z, -34, 34);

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
    return this.arenaColliders.length + 1;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.removeCharacterController(this.controller);
    this.world.free();
  }
}
