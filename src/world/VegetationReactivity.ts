export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface PlantDisplacement {
  dx: number;
  dy: number;
  dz: number;
  bendFactor: number;
}

export interface ReactiveGroundLeaf {
  homeX: number;
  homeZ: number;
  baseY: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  vRotX: number;
  vRotY: number;
  vRotZ: number;
  restRotY: number;
  scale: number;
  phase: number;
  /** Non-zero when leaf has been kicked up or is settling back down. */
  settled: boolean;
}

export interface DriftingLeafState {
  x: number;
  z: number;
  /** Horizontal wake offset caused by player movement. */
  wakeX: number;
  wakeZ: number;
  wakeVx: number;
  wakeVz: number;
  phase: number;
  speed: number;
  scale: number;
  spin: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure mirror of the GLSL vertex interaction logic so plant bending math
 * can be verified deterministically in Node unit tests.
 */
export function computePlantPlayerDisplacement(params: {
  plantPos: Vec3Like;
  playerPos: Vec3Like;
  playerVel: Vec3Like;
  heightWeight: number;
  pushRadius?: number;
  pushStrength?: number;
}): PlantDisplacement {
  const pushRadius = params.pushRadius ?? 1.7;
  const pushStrength = params.pushStrength ?? 0.52;
  const h = Math.max(0, params.heightWeight);

  const dx = params.plantPos.x - params.playerPos.x;
  const dz = params.plantPos.z - params.playerPos.z;
  const distXZ = Math.hypot(dx, dz);

  const playerMidY = params.playerPos.y + 0.9;
  const vGap = Math.max(0, Math.min(1, 1 - Math.abs(params.plantPos.y - playerMidY) / 2.3));
  const radialMask = (1 - smoothstep(0.18, pushRadius, distXZ)) * vGap;

  if (radialMask <= 1e-5 || h <= 1e-5) {
    return { dx: 0, dy: 0, dz: 0, bendFactor: 0 };
  }

  const speedXZ = Math.hypot(params.playerVel.x, params.playerVel.z);
  const speedBoost = 1 + Math.min(speedXZ / 8.2, 1) * 0.45;

  const invDist = distXZ > 1e-4 ? 1 / distXZ : 0;
  let dirX = invDist > 0 ? dx * invDist : 0;
  let dirZ = invDist > 0 ? dz * invDist : 1;

  if (speedXZ > 0.25) {
    const vxN = params.playerVel.x / speedXZ;
    const vzN = params.playerVel.z / speedXZ;
    dirX = dirX * 0.72 + vxN * 0.28;
    dirZ = dirZ * 0.72 + vzN * 0.28;
    const dLen = Math.hypot(dirX, dirZ) || 1;
    dirX /= dLen;
    dirZ /= dLen;
  }

  const bendCurve = h * h;
  const bendMag = radialMask * pushStrength * speedBoost * bendCurve;

  return {
    dx: dirX * bendMag,
    dy: -bendMag * 0.28,
    dz: dirZ * bendMag,
    bendFactor: radialMask,
  };
}

/**
 * Steps ground-resting leaves in response to player movement and wake turbulence.
 * Leaves scatter radially, lift into the air with spin & flutter when stepped near
 * or passed at speed, then glide back to rest on the forest floor.
 */
export function stepReactiveGroundLeaves(
  leaves: ReactiveGroundLeaf[],
  dt: number,
  elapsed: number,
  playerPos: Vec3Like,
  playerVel: Vec3Like
): boolean {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  if (safeDt <= 0) return false;

  const speedXZ = Math.hypot(playerVel.x, playerVel.z);
  const wakeRadius = 1.15 + Math.min(speedXZ, 10) * 0.14;
  const wakeRadiusSq = wakeRadius * wakeRadius;
  const groundedPlayer = playerPos.y < 1.35;

  let anyActive = false;

  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    const dx = leaf.x - playerPos.x;
    const dz = leaf.z - playerPos.z;
    const distSq = dx * dx + dz * dz;

    // Kick up leaves when the player steps or runs through them
    if (groundedPlayer && distSq < wakeRadiusSq) {
      const dist = Math.sqrt(distSq);
      const proximity = 1 - dist / wakeRadius;
      const moveFactor = Math.max(0.18, Math.min(speedXZ / 4.5, 1.8));
      const force = proximity * moveFactor;

      if (force > 0.14 && (speedXZ > 0.25 || dist < 0.68)) {
        const nx = dist > 1e-3 ? dx / dist : Math.cos(leaf.phase);
        const nz = dist > 1e-3 ? dz / dist : Math.sin(leaf.phase);
        // Swirl tangent so leaves eddy around the player's footsteps
        const swirlSign = (i & 1) === 0 ? 1 : -1;
        const swirlX = -nz * swirlSign;
        const swirlZ = nx * swirlSign;

        const radialKick = (1.6 + 1.4 * proximity) * moveFactor;
        const wakeBoostX = playerVel.x * 0.32 * proximity;
        const wakeBoostZ = playerVel.z * 0.32 * proximity;

        leaf.vx += (nx * radialKick + swirlX * radialKick * 0.45 + wakeBoostX) * safeDt * 7.5;
        leaf.vz += (nz * radialKick + swirlZ * radialKick * 0.45 + wakeBoostZ) * safeDt * 7.5;
        const liftTarget = 1.2 + proximity * (1.8 + Math.min(speedXZ * 0.25, 1.5));
        if (leaf.vy < liftTarget) {
          leaf.vy += liftTarget * safeDt * 9.5;
        }
        leaf.vRotX += swirlSign * (3.5 + 4.5 * proximity) * safeDt * 5;
        leaf.vRotY += (2.5 + 4 * proximity) * safeDt * 5;
        leaf.vRotZ += -swirlSign * (3.0 + 4.0 * proximity) * safeDt * 5;
        leaf.settled = false;
      }
    }

    // Subtle ambient wind twitch on settled ground leaves
    if (leaf.settled) {
      const windWave = Math.sin(elapsed * 2.2 + leaf.x * 0.35 + leaf.z * 0.28 + leaf.phase);
      if (windWave > 0.92) {
        leaf.rotZ = Math.sin(elapsed * 5.2 + leaf.phase) * 0.06;
        anyActive = true;
      }
      continue;
    }

    anyActive = true;

    // Airborne leaf aerodynamics: gravity + flutter + drag
    const airborne = leaf.y > leaf.baseY + 0.002 || leaf.vy > 0.01;
    if (airborne) {
      const flutter = Math.sin(elapsed * 8.5 + leaf.phase) * 0.65;
      leaf.vx += Math.cos(elapsed * 6.2 + leaf.phase) * 0.55 * safeDt;
      leaf.vz += Math.sin(elapsed * 5.7 + leaf.phase) * 0.55 * safeDt;
      leaf.vy -= (4.8 - flutter * 0.9) * safeDt;
    }

    const drag = Math.exp((airborne ? -2.4 : -7.5) * safeDt);
    leaf.vx *= drag;
    leaf.vz *= drag;
    leaf.vRotX *= Math.exp(-2.8 * safeDt);
    leaf.vRotY *= Math.exp(-2.2 * safeDt);
    leaf.vRotZ *= Math.exp(-2.8 * safeDt);

    leaf.x += leaf.vx * safeDt;
    leaf.y += leaf.vy * safeDt;
    leaf.z += leaf.vz * safeDt;

    leaf.rotX += leaf.vRotX * safeDt;
    leaf.rotY += leaf.vRotY * safeDt;
    leaf.rotZ += leaf.vRotZ * safeDt;

    // Softly keep scattered leaves within 2.8m of their natural forest floor patch
    const offX = leaf.x - leaf.homeX;
    const offZ = leaf.z - leaf.homeZ;
    const offDist = Math.hypot(offX, offZ);
    if (offDist > 2.8) {
      const excess = offDist - 2.8;
      leaf.x -= (offX / offDist) * excess * 0.4;
      leaf.z -= (offZ / offDist) * excess * 0.4;
    }

    // Clamp onto ground plane & relax flat
    if (leaf.y <= leaf.baseY) {
      leaf.y = leaf.baseY;
      leaf.vy = 0;
      const flatLerp = 1 - Math.exp(-10 * safeDt);
      leaf.rotX += (0 - leaf.rotX) * flatLerp;
      leaf.rotZ += (0 - leaf.rotZ) * flatLerp;

      if (
        Math.hypot(leaf.vx, leaf.vz) < 0.04 &&
        Math.abs(leaf.rotX) < 0.025 &&
        Math.abs(leaf.rotZ) < 0.025
      ) {
        leaf.vx = 0;
        leaf.vz = 0;
        leaf.vRotX = 0;
        leaf.vRotY = 0;
        leaf.vRotZ = 0;
        leaf.rotX = 0;
        leaf.rotZ = 0;
        leaf.settled = true;
      }
    }
  }

  return anyActive;
}

/**
 * Updates canopy-drifting leaves so falling tree leaves react to player air wake.
 */
export function stepDriftingLeaf(
  leaf: DriftingLeafState,
  dt: number,
  elapsed: number,
  playerPos: Vec3Like,
  playerVel: Vec3Like
): { x: number; y: number; z: number; rotX: number; rotY: number; rotZ: number; scaleY: number } {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  const fall = ((leaf.phase - elapsed * leaf.speed) % 7.5 + 7.5) % 7.5;
  const baseX = playerPos.x + leaf.x + Math.sin(elapsed * 0.72 + leaf.phase) * 1.1;
  const baseY = Math.max(0.14, playerPos.y - 0.8 + fall);
  const baseZ = playerPos.z + leaf.z + Math.cos(elapsed * 0.56 + leaf.phase) * 0.85;

  const wx = baseX + leaf.wakeX;
  const wz = baseZ + leaf.wakeZ;
  const dx = wx - playerPos.x;
  const dz = wz - playerPos.z;
  const dy = baseY - (playerPos.y + 1.0);
  const distSq = dx * dx + dy * dy + dz * dz;
  const speedXZ = Math.hypot(playerVel.x, playerVel.z);

  if (distSq < 9.0 && (speedXZ > 0.2 || distSq < 2.2)) {
    const dist = Math.sqrt(distSq) || 0.1;
    const push = (1 - dist / 3.0) * (0.8 + Math.min(speedXZ * 0.35, 2.2));
    leaf.wakeVx += ((dx / dist) * push + playerVel.x * 0.25) * safeDt * 4.5;
    leaf.wakeVz += ((dz / dist) * push + playerVel.z * 0.25) * safeDt * 4.5;
  }

  const damp = Math.exp(-1.8 * safeDt);
  leaf.wakeVx *= damp;
  leaf.wakeVz *= damp;
  leaf.wakeX = Math.max(-4, Math.min(4, leaf.wakeX * Math.exp(-0.9 * safeDt) + leaf.wakeVx * safeDt));
  leaf.wakeZ = Math.max(-4, Math.min(4, leaf.wakeZ * Math.exp(-0.9 * safeDt) + leaf.wakeVz * safeDt));

  const wakeSpeed = Math.hypot(leaf.wakeVx, leaf.wakeVz);

  return {
    x: baseX + leaf.wakeX,
    y: baseY,
    z: baseZ + leaf.wakeZ,
    rotX: Math.sin(elapsed * 1.9 + leaf.phase) * (0.45 + Math.min(wakeSpeed * 0.25, 0.9)),
    rotY: leaf.spin + elapsed * (0.4 + Math.min(wakeSpeed * 0.4, 2.0)),
    rotZ: Math.cos(elapsed * 1.35 + leaf.phase) * (0.68 + Math.min(wakeSpeed * 0.25, 0.9)),
    scaleY: leaf.scale * (1.5 + Math.sin(elapsed + leaf.phase) * 0.22),
  };
}
