import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  buildCampCollisionBounds,
  buildLumberCamp,
  collectCampSolidRayMeshes,
} from '../src/world/LumberCamp';
import { PhysicsWorld, PLAYER_RADIUS } from '../src/world/PhysicsWorld';
import { simplifyWorldObjects } from '../src/world/PrimitiveWorld';
import { createBoulder, createCompoundSupplyCrate, createLog, createSandbagBarricade, seeded } from '../src/world/WorldPropKit';
import { canStartMantle } from '../src/world/ClimbRules';
import {
  computePlantPlayerDisplacement,
  DriftingLeafState,
  ReactiveGroundLeaf,
  stepDriftingLeaf,
  stepReactiveGroundLeaves,
} from '../src/world/VegetationReactivity';

// Provide a lightweight offscreen canvas shim when running Three.js world builders in Node.
if (typeof document === 'undefined') {
  const noop = () => {};
  const gradStub = { addColorStop: noop };
  const ctxProxy = new Proxy(
    {
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
        width: w,
        height: h,
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
        width: w,
        height: h,
      }),
      createLinearGradient: () => gradStub,
      createRadialGradient: () => gradStub,
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return noop;
      },
      set(target, prop, value) {
        target[prop as string] = value;
        return true;
      },
    }
  );
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => ({ width: 256, height: 256, getContext: () => ctxProxy }),
  };
}

test('mantling is blocked in air and requires grounded support plus a usable climb animation', () => {
  const base = {
    grounded: true,
    jumping: false,
    hasReachableLedge: true,
    hasClimbAnimation: true,
    alreadyMantling: false,
  };
  assert.equal(canStartMantle(base), true);
  assert.equal(canStartMantle({ ...base, grounded: false }), false);
  assert.equal(canStartMantle({ ...base, jumping: true }), false);
  assert.equal(canStartMantle({ ...base, hasClimbAnimation: false }), false);
  assert.equal(canStartMantle({ ...base, alreadyMantling: true }), false);
});

test('simplifier preserves authored texture materials and UV layouts on houses and trees', () => {
  const root = new THREE.Group();
  const authored = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, map: new THREE.Texture() });
  authored.name = 'authored-bark';
  authored.userData.textureSlot = 'bark_pine';
  const trunkGeometry = new THREE.CylinderGeometry(0.3, 0.35, 3, 12);
  const trunk = new THREE.Mesh(trunkGeometry, authored);
  trunk.name = 'physical-tree-trunk';
  root.add(trunk);
  const report = simplifyWorldObjects(root, { buildBvh: false });
  assert.equal(report.simplifiedMeshes, 0, 'authored textured mesh is left intact');
  assert.equal(trunk.geometry, trunkGeometry, 'source UVs and geometry remain unchanged');
  assert.equal(trunk.material, authored, 'shared source material remains registered for texture loading');
  assert.equal((trunk.material as THREE.MeshStandardMaterial).userData.textureSlot, 'bark_pine');
});

test('foliage atlas cards retain their shader material and remain excluded from physical colliders', () => {
  const root = new THREE.Group();
  const leaves = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0x3f7d35 }));
  leaves.userData.kind = 'flora';
  root.add(leaves);
  const report = simplifyWorldObjects(root, { buildBvh: false });
  assert.equal(report.simplifiedMeshes, 0);
  assert.equal(leaves.geometry.type, 'BoxGeometry');
  assert.equal(buildCampCollisionBounds(root).length, 0);
});

test('buildCampCollisionBounds preserves per-mesh world transforms and physical instances', () => {
  const root = new THREE.Group();
  const rotatedParent = new THREE.Group();
  rotatedParent.position.set(4, 0, -3);
  rotatedParent.rotation.y = Math.PI / 4;
  root.add(rotatedParent);

  const solidGeometry = new THREE.BoxGeometry(2, 1, 4);
  solidGeometry.translate(1, 0.5, -0.25);
  const solidMesh = new THREE.Mesh(solidGeometry);
  solidMesh.position.set(3, 0.5, -2);
  solidMesh.scale.set(1.5, 2, 0.5);
  rotatedParent.add(solidMesh);

  const instancedSolids = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 3), new THREE.MeshBasicMaterial(), 2);
  instancedSolids.userData.collisionInstances = true;
  const first = new THREE.Matrix4().makeTranslation(-5, 1, 2);
  const second = new THREE.Matrix4().compose(
    new THREE.Vector3(8, 2, 1),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.35),
    new THREE.Vector3(2, 1, 0.5)
  );
  instancedSolids.setMatrixAt(0, first);
  instancedSolids.setMatrixAt(1, second);
  root.add(instancedSolids);

  const foliage = new THREE.Group();
  foliage.name = 'vegetation-field';
  foliage.add(new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5)));
  root.add(foliage);
  root.add(new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.MeshBasicMaterial()));

  const bounds = buildCampCollisionBounds(root);
  assert.equal(bounds.length, 3, 'one solid mesh plus two tagged instances; foliage and plane excluded');

  const expectedLocalCenter = solidGeometry.boundingBox!.getCenter(new THREE.Vector3());
  const expectedMeshCenter = solidMesh.localToWorld(expectedLocalCenter);
  const actualMeshBound = bounds.find((bound) => bound.center.distanceTo(expectedMeshCenter) < 1e-5);
  assert.ok(actualMeshBound, 'solid mesh box is centered at its transformed mesh origin');
  assert.ok(Math.abs(actualMeshBound.halfExtents.x - 1.5) < 1e-5);
  assert.ok(Math.abs(actualMeshBound.halfExtents.y - 1) < 1e-5);
  assert.ok(Math.abs(actualMeshBound.halfExtents.z - 1) < 1e-5);
  assert.ok(Math.abs(actualMeshBound.rotation.length() - 1) < 1e-5, 'box rotation is normalized');

  assert.ok(bounds.some((bound) => bound.center.distanceTo(new THREE.Vector3(-5, 1, 2)) < 1e-5));
  assert.ok(bounds.some((bound) => bound.center.distanceTo(new THREE.Vector3(8, 2, 1)) < 1e-5));
});

test('tree trunks stay narrow and distant props keep local bounds without a map perimeter', () => {
  const root = new THREE.Group();
  const tree = new THREE.Group();
  tree.name = 'spruce-tree';
  tree.scale.setScalar(12);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.04, 1, 7), new THREE.MeshStandardMaterial());
  trunk.name = 'physical-tree-trunk';
  tree.add(trunk);
  const crown = new THREE.Group();
  crown.name = 'tree-foliage';
  crown.add(new THREE.Mesh(new THREE.ConeGeometry(0.8, 1, 6), new THREE.MeshStandardMaterial()));
  tree.add(crown);
  root.add(tree);
  const remoteProp = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
  remoteProp.position.set(36, 1, 0);
  remoteProp.name = 'remote-prop-outside-playable-world';
  root.add(remoteProp);

  simplifyWorldObjects(root, { buildBvh: false });
  const bounds = buildCampCollisionBounds(root);
  assert.equal(bounds.length, 2, 'the trunk and distant physical prop both receive a collider');
  const trunkBound = bounds.find((bound) => /physical-tree-trunk/.test(bound.source));
  const remoteBound = bounds.find((bound) => /remote-prop-outside-playable-world/.test(bound.source));
  assert.ok(trunkBound, 'tree trunk keeps its own collider, separate from the crown');
  assert.equal(trunkBound.shape, 'cylinder');
  assert.ok(remoteBound, 'world-space location does not silently remove an object collider');
  assert.ok(Math.abs(remoteBound.center.x - 36) < 1e-5, 'remote collider remains at its authored world position');
  assert.ok(trunkBound.halfExtents.x < 0.3, 'tree trunk must remain a slim cylinder, not include crown branches');
  assert.ok(trunkBound.halfExtents.z < 0.3, 'tree trunk depth must remain narrow');
});

test('shape-matched colliders fit cylinders, boulders, horizontal logs, and sandbag envelopes tightly', async () => {
  const root = new THREE.Group();
  const rng = seeded(123);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.86, 12), new THREE.MeshStandardMaterial());
  barrel.name = 'physical-barrel';
  barrel.position.set(0, 0.43, 0);
  root.add(barrel);

  const boulder = createBoulder({ size: 1.5, rng });
  boulder.position.set(6, 0.7, 0);
  root.add(boulder);

  const log = createLog({ length: 4.0, radius: 0.3, rng });
  log.position.set(0, 0.3, 6);
  root.add(log);

  const barricade = createSandbagBarricade({ length: 6, rng, wire: true });
  barricade.root.position.set(-8, 0, 0);
  root.add(barricade.root);

  const bounds = buildCampCollisionBounds(root);
  const barrelBound = bounds.find((b) => /physical-barrel/.test(b.source));
  const boulderBound = bounds.find((b) => b.shape === 'convexHull');
  const logBound = bounds.find((b) => b.shape === 'cylinder' && b.center.z > 5);
  const barricadeBounds = bounds.filter((b) => b.center.x < -4);

  assert.equal(barrelBound?.shape, 'cylinder');
  assert.ok(barrelBound && Math.abs(barrelBound.radius - 0.29) < 0.02);
  assert.ok(boulderBound && boulderBound.shape === 'convexHull' && boulderBound.points.length >= 12);
  assert.equal(logBound?.shape, 'cylinder');
  assert.ok(logBound && Math.abs(logBound.halfHeight - 2.0) < 0.05 && Math.abs(logBound.radius - 0.3) < 0.05);
  assert.equal(barricadeBounds.length, 1, 'sandbag barricade emits one smooth envelope collider');

  // Install into Rapier and verify tight curved raycasts (no phantom AABB corners on cylindrical barrel)
  const physics = await PhysicsWorld.create();
  try {
    physics.setStaticWorldColliders([], bounds);
    // Diagonal ray passing at distance 0.48 / sqrt(2) = 0.339 m from center (misses 0.29 m
    // cylinder, whereas a 0.58 m AABB spanning [-0.29, 0.29]^2 would have blocked it!)
    const diagDir = new THREE.Vector3(1, 0, -1).normalize();
    const cornerMiss = physics.castRay(new THREE.Vector3(0, 0.43, 0.48), diagDir, 2);
    assert.equal(cornerMiss, null, 'cylinder barrel collider must not block air at box corner');
    const centerHit = physics.castRay(new THREE.Vector3(0, 0.43, -2), new THREE.Vector3(0, 0, 1), 4);
    assert.ok(centerHit && Math.abs(centerHit.distance - (2 - 0.29)) < 0.03);
  } finally {
    physics.dispose();
  }
});

test('simplifier tags meshes, replaces detailed shapes with low-poly primitives when requested, and preserves them with preserveGeometry', () => {
  const root = new THREE.Group();
  const boulder = new THREE.Mesh(new THREE.IcosahedronGeometry(2, 2), new THREE.MeshStandardMaterial());
  boulder.name = 'rock-boulder';
  root.add(boulder);
  const log = new THREE.Mesh(new THREE.BoxGeometry(2, 0.4, 0.4), new THREE.MeshStandardMaterial());
  log.name = 'physical-log';
  root.add(log);
  const instances = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 2);
  instances.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-3, 0, 0));
  instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0));
  root.add(instances);

  const preservedReport = simplifyWorldObjects(root, { preserveGeometry: true, buildBvh: true });
  assert.equal(preservedReport.simplifiedMeshes, 0, 'preserveGeometry keeps full detail intact');
  assert.equal(boulder.geometry.type, 'IcosahedronGeometry');
  assert.ok((boulder.geometry as THREE.BufferGeometry & { boundsTree?: unknown }).boundsTree);

  const report = simplifyWorldObjects(root, { showBounds: true, buildBvh: true });
  assert.equal(report.simplifiedMeshes, 3);
  assert.equal(report.boundsHelpers, 4);
  assert.equal(boulder.geometry.type, 'SphereGeometry');
  assert.equal(boulder.userData.kind, 'stone');
  assert.equal(boulder.userData.primitiveKind, 'sphere');
  assert.equal(log.geometry.type, 'CylinderGeometry');
  assert.equal(log.userData.kind, 'timber');
  assert.equal(log.userData.primitiveKind, 'cylinder');
  const helperLines = root.getObjectByName('box-helper-lines') as THREE.LineSegments;
  assert.ok(helperLines);
  assert.ok(helperLines.geometry.getAttribute('position').count > 0);
  assert.ok(root.getObjectByName('primitive-world-box-helpers'));
});

test('buildLumberCamp preserves full prop detail, excludes small clutter from collisions, and collects solid ray meshes', () => {
  const camp = buildLumberCamp({ playRadius: 22, worldRadius: 90, showBounds: false });
  assert.equal(camp.primitiveReport.simplifiedMeshes, 0, 'lumber camp preserves full authored geometry');
  assert.ok(camp.collisionBounds.some((b) => b.shape === 'cylinder'), 'camp builds cylinder colliders for logs/trunks/stumps');
  assert.ok(camp.collisionBounds.some((b) => b.shape === 'convexHull'), 'camp builds convexHull colliders for boulders');
  assert.equal(
    camp.collisionBounds.some((b) => /scattered-physical-stones|debris-scatter|wood-chips-clutter|sawdust/i.test(b.source)),
    false,
    'tiny pebbles, wood chips, sawdust, and debris scatter never emit foot blockers'
  );

  const rayMeshes = collectCampSolidRayMeshes(camp.root);
  assert.ok(rayMeshes.length > 40, 'camp exposes solid walls, trunks, boulders, and vehicles for camera & bullet raycasts');
  assert.equal(
    rayMeshes.some((m) => /ground-mud|road-|scattered-physical-stones|debris-scatter/i.test(m.name)),
    false,
    'terrain, roads, and ground clutter do not block bullet/camera occlusion raycasts'
  );

  const compoundCrate = createCompoundSupplyCrate({ w: 2.8, h: 2.4, d: 2.8, seed: 42 });
  const crateBox = new THREE.Box3().setFromObject(compoundCrate);
  assert.ok(Math.abs(crateBox.min.y) < 0.01 && Math.abs(crateBox.max.y - 2.4) < 0.03, 'supply crate matches requested top surface height');
});

test('Rapier tight player capsule supports crouch headroom check, ceiling stop, and shape-matched environment colliders', async () => {
  const physics = await PhysicsWorld.create();
  try {
    const dims = physics.getPlayerDimensions();
    assert.ok(Math.abs(dims.radius - PLAYER_RADIUS) < 1e-6);
    assert.ok(dims.standingHeight >= 2.2 && dims.standingHeight <= 2.35, 'tight standing capsule');
    assert.ok(dims.crouchHeight >= 1.65 && dims.crouchHeight <= 1.78, 'tight crouched capsule');

    physics.setStaticWorldColliders(
      [{ minX: 2, maxX: 4, minZ: -1, maxZ: 1, height: 2 }],
      [
        {
          center: { x: 7, y: 1, z: 0 },
          halfExtents: { x: 0.5, y: 1, z: 0.5 },
          rotation: { x: 0, y: Math.sin(Math.PI / 8), z: 0, w: Math.cos(Math.PI / 8) },
        },
        // Low overhead slab from y = 1.9 to y = 2.5 at x = -6 (walkable when crouched, blocked when standing)
        {
          center: { x: -6, y: 2.2, z: 10 },
          halfExtents: { x: 1.5, y: 0.3, z: 1.5 },
        },
        // Higher ceiling slab from y = 2.4 to y = 3.0 at x = -12 (fits standing player, hits on jump)
        {
          center: { x: -12, y: 2.7, z: 10 },
          halfExtents: { x: 1.5, y: 0.3, z: 1.5 },
        },
      ]
    );

    assert.equal(physics.getColliderCount(), 6, 'ground, player, arena box, oriented wall, and two overhang slabs');
    const arenaHit = physics.castRay(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), 5);
    assert.ok(arenaHit);
    assert.ok(Math.abs(arenaHit.distance - 2) < 0.05);

    const diagonal = new THREE.Vector3(Math.cos(Math.PI / 4), 0, -Math.sin(Math.PI / 4));
    const origin = new THREE.Vector3(7, 1, 0).addScaledVector(diagonal, -3);
    const orientedHit = physics.castRay(origin, diagonal, 5);
    assert.ok(orientedHit, 'rotated environment box is ray-queryable');
    assert.ok(Math.abs(orientedHit.distance - 2.5) < 0.05);

    // Jumping upward underneath a 2.4m ceiling hits ceiling cleanly
    const headBump = physics.movePlayer(new THREE.Vector3(-12, 0, 10), { x: 0, y: 0.3, z: 0 });
    assert.equal(headBump.ceilingHit, true, 'upward jump beneath 2.4m ceiling reports ceilingHit');

    // Crouch allows walking under the 1.9m overhang and blocks uncrouching until clear
    const pos = new THREE.Vector3(-3.5, 0, 10);
    assert.equal(physics.setCrouching(true, pos), true);
    const walkedUnder = physics.movePlayer(pos, { x: -2.5, y: 0, z: 0 });
    assert.ok(walkedUnder.x < -5.8, 'crouched player walks cleanly under 1.9m overhang');
    const underPos = new THREE.Vector3(walkedUnder.x, walkedUnder.y, walkedUnder.z);
    assert.equal(physics.canStandUp(underPos), false, 'cannot stand up inside low overhang');
    assert.equal(physics.setCrouching(false, underPos), true, 'stays crouched while blocked overhead');

    const edgeRay = physics.castRay(new THREE.Vector3(35, 1, 10), new THREE.Vector3(1, 0, 0), 5);
    assert.equal(edgeRay, null, 'no invisible perimeter wall is installed at the old map edge');

    const unrestricted = physics.movePlayer(new THREE.Vector3(30, 0, 10), { x: 10, y: 0, z: 0 });
    assert.ok(unrestricted.x > 34, 'player movement has no artificial +/-34 map clamp');
    assert.ok(Math.abs(unrestricted.x - 40) < 0.05);
  } finally {
    physics.dispose();
  }
});

test('reactive vegetation math bends radially away from player, flattens height, and ignores high tree tops', () => {
  const player = { x: 0, y: 0, z: 0 };
  const vel = { x: 0, y: 0, z: 6.5 };

  // Plant ahead & slightly right of player should push outward (+X, +Z) and dip (-Y)
  const nearDisp = computePlantPlayerDisplacement({
    plantPos: { x: 0.4, y: 0.5, z: 0.6 },
    playerPos: player,
    playerVel: vel,
    heightWeight: 1.0,
  });
  assert.ok(nearDisp.dx > 0.05, 'pushes radially in +X');
  assert.ok(nearDisp.dz > 0.15, 'pushes outward and forward in player wake');
  assert.ok(nearDisp.dy < -0.05, 'flattens slightly downward under contact');

  // Soil root (heightWeight = 0) stays anchored
  const rootDisp = computePlantPlayerDisplacement({
    plantPos: { x: 0.3, y: 0.0, z: 0.3 },
    playerPos: player,
    playerVel: vel,
    heightWeight: 0,
  });
  assert.equal(rootDisp.dx, 0);
  assert.equal(rootDisp.dy, 0);
  assert.equal(rootDisp.dz, 0);

  // Distant grass and 15m-tall tree canopy tops stay unaffected by feet
  const farDisp = computePlantPlayerDisplacement({
    plantPos: { x: 4.5, y: 0.5, z: 0 },
    playerPos: player,
    playerVel: vel,
    heightWeight: 1.0,
  });
  assert.equal(farDisp.bendFactor, 0);

  const highCrownDisp = computePlantPlayerDisplacement({
    plantPos: { x: 0.5, y: 14, z: 0.5 },
    playerPos: player,
    playerVel: vel,
    heightWeight: 1.0,
  });
  assert.equal(highCrownDisp.bendFactor, 0);
});

test('reactive ground leaves lift, scatter, and settle back onto the forest floor', () => {
  const leaves: ReactiveGroundLeaf[] = [
    {
      homeX: 0.45,
      homeZ: 0.25,
      baseY: 0.025,
      x: 0.45,
      y: 0.025,
      z: 0.25,
      vx: 0,
      vy: 0,
      vz: 0,
      rotX: 0,
      rotY: 0.5,
      rotZ: 0,
      vRotX: 0,
      vRotY: 0,
      vRotZ: 0,
      restRotY: 0.5,
      scale: 1,
      phase: 1.1,
      settled: true,
    },
    {
      homeX: 12,
      homeZ: 12,
      baseY: 0.025,
      x: 12,
      y: 0.025,
      z: 12,
      vx: 0,
      vy: 0,
      vz: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      vRotX: 0,
      vRotY: 0,
      vRotZ: 0,
      restRotY: 0,
      scale: 1,
      phase: 2.2,
      settled: true,
    },
  ];

  // Player runs past leaf 0
  for (let s = 0; s < 10; s++) {
    stepReactiveGroundLeaves(leaves, 0.03, s * 0.03, { x: 0, y: 0, z: 0 }, { x: 5.5, y: 0, z: 2.0 });
  }
  assert.equal(leaves[0].settled, false, 'nearby leaf becomes disturbed when player runs through');
  assert.ok(leaves[0].y > leaves[0].baseY, 'disturbed ground leaf lifts into the air');
  assert.ok(Math.hypot(leaves[0].vx, leaves[0].vz) > 0.2, 'disturbed leaf gains scatter velocity');
  assert.equal(leaves[1].settled, true, 'far leaf remains completely untouched');

  // Move player away and let physics settle
  for (let s = 0; s < 160; s++) {
    stepReactiveGroundLeaves(leaves, 0.03, 1 + s * 0.03, { x: -20, y: 0, z: -20 }, { x: 0, y: 0, z: 0 });
  }
  assert.ok(leaves[0].y >= leaves[0].baseY, 'settled leaf never clips below terrain');
  assert.equal(leaves[0].settled, true, 'airborne leaf settles smoothly back to ground rest');

  // Drifting canopy leaves deflect in player wake
  const drifting: DriftingLeafState = {
    x: 0.5,
    z: 0.5,
    wakeX: 0,
    wakeZ: 0,
    wakeVx: 0,
    wakeVz: 0,
    phase: 1.5,
    speed: 0.5,
    scale: 0.8,
    spin: 0.4,
  };
  for (let s = 0; s < 15; s++) {
    stepDriftingLeaf(drifting, 0.03, s * 0.03, { x: 0, y: 0, z: 0 }, { x: 7, y: 0, z: 0 });
  }
  assert.ok(Math.hypot(drifting.wakeX, drifting.wakeZ) > 0.05, 'falling leaf deflects in player air wake');
});

test('dense vegetation, reactive ground leaves, twigs, and young saplings never emit solid foot colliders', () => {
  const camp = buildLumberCamp({ playRadius: 22, worldRadius: 90, showBounds: false });
  const groundLeaves = camp.root.getObjectByName('reactive-ground-leaves') as THREE.InstancedMesh;
  const oakGroundLeaves = camp.root.getObjectByName('reactive-ground-leaves-oak') as THREE.InstancedMesh;
  const twigsCarpet = camp.root.getObjectByName('woodland-twigs-carpet') as THREE.InstancedMesh;
  const driftingLeaves = camp.root.getObjectByName('wind-borne-leaves') as THREE.InstancedMesh;
  assert.ok(groundLeaves && groundLeaves.count >= 1500, 'dense reactive maple ground leaves are spawned');
  assert.ok(oakGroundLeaves && oakGroundLeaves.count >= 1200, 'dense reactive oak ground leaves are spawned');
  assert.ok(twigsCarpet && twigsCarpet.count >= 800, 'dense fallen woodland twigs carpet is spawned');
  assert.ok(driftingLeaves && driftingLeaves.count >= 200, 'dense falling tree leaves are spawned');

  let vegInstances = 0;
  camp.root.traverse((obj) => {
    const inst = obj as THREE.InstancedMesh;
    if (inst.isInstancedMesh && obj.name === 'vegetation-field') {
      vegInstances += inst.count;
    }
  });
  assert.ok(vegInstances > 25000, 'lush high-density instanced foliage carpet is present');

  assert.equal(
    camp.collisionBounds.some((b) =>
      /reactive-ground-leaves|woodland-twigs-carpet|wind-borne-leaves|vegetation-field|physical-tree-trunks-young/i.test(b.source)
    ),
    false,
    'grass, ground leaves, twigs, and flexible young saplings stay excluded from solid Rapier colliders'
  );

  const rayMeshes = collectCampSolidRayMeshes(camp.root);
  assert.equal(
    rayMeshes.some((m) => /reactive-ground-leaves|woodland-twigs-carpet|wind-borne-leaves|vegetation-field/i.test(m.name)),
    false,
    'ground leaves, twigs, and grass never block bullet or camera rays'
  );
});

