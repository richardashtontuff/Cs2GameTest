import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { buildCampCollisionBounds } from '../src/world/LumberCamp';
import { PhysicsWorld } from '../src/world/PhysicsWorld';
import { simplifyWorldObjects } from '../src/world/PrimitiveWorld';
import { canStartMantle } from '../src/world/ClimbRules';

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
  assert.equal(bounds.length, 2, 'the trunk and distant physical prop both receive a collision box');
  const trunkBound = bounds.find((bound) => /physical-tree-trunk/.test(bound.source));
  const remoteBound = bounds.find((bound) => /remote-prop-outside-playable-world/.test(bound.source));
  assert.ok(trunkBound, 'tree trunk keeps its own collider, separate from the crown');
  assert.ok(remoteBound, 'world-space location does not silently remove an object collider');
  assert.ok(Math.abs(remoteBound.center.x - 36) < 1e-5, 'remote collider remains at its authored world position');
  assert.ok(trunkBound.halfExtents.x < 0.3, 'tree trunk must remain a slim cylinder, not include crown branches');
  assert.ok(trunkBound.halfExtents.z < 0.3, 'tree trunk depth must remain narrow');
});

test('primitive collision boxes fit cylinders, spheres, and long props without oversized group bounds', () => {
  const root = new THREE.Group();
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 2.4, 8), new THREE.MeshStandardMaterial());
  barrel.name = 'physical-barrel';
  root.add(barrel);
  const boulder = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 1), new THREE.MeshStandardMaterial());
  boulder.name = 'rock-boulder';
  boulder.position.x = 4;
  root.add(boulder);
  const log = new THREE.Mesh(new THREE.BoxGeometry(3, 0.22, 0.22), new THREE.MeshStandardMaterial());
  log.name = 'physical-log';
  log.position.x = 9;
  root.add(log);

  simplifyWorldObjects(root, { buildBvh: false });
  const bounds = buildCampCollisionBounds(root);
  assert.equal(bounds.length, 3, 'every solid primitive object gets a separate collider');

  const barrelBound = bounds.find((bound) => /physical-barrel/.test(bound.source));
  const boulderBound = bounds.find((bound) => /rock-boulder/.test(bound.source));
  const logBound = bounds.find((bound) => /physical-log/.test(bound.source));
  assert.ok(barrelBound && boulderBound && logBound);
  assert.ok(barrelBound.halfExtents.x <= 0.32 && barrelBound.halfExtents.z <= 0.32);
  assert.ok(Math.abs(barrelBound.halfExtents.y - 1.2) < 0.02);
  assert.ok(boulderBound.halfExtents.x <= 1.25 && boulderBound.halfExtents.y <= 1.25);
  assert.ok(Math.abs(logBound.halfExtents.x - 1.5) < 0.02);
  assert.ok(logBound.halfExtents.y <= 0.13 && logBound.halfExtents.z <= 0.13);
});

test('simplifier tags meshes, replaces detailed shapes with low-poly primitives, and creates BoxHelpers', () => {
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

  const report = simplifyWorldObjects(root, { showBounds: true, buildBvh: true });
  assert.equal(report.simplifiedMeshes, 3);
  assert.equal(report.boundsHelpers, 4);
  assert.equal(boulder.geometry.type, 'SphereGeometry');
  assert.equal(boulder.userData.kind, 'stone');
  assert.equal(boulder.userData.primitiveKind, 'sphere');
  assert.equal(log.geometry.type, 'CylinderGeometry');
  assert.equal(log.userData.kind, 'timber');
  assert.equal(log.userData.primitiveKind, 'cylinder');
  assert.ok((boulder.geometry as THREE.BufferGeometry & { boundsTree?: unknown }).boundsTree);
  const helperLines = root.getObjectByName('box-helper-lines') as THREE.LineSegments;
  assert.ok(helperLines);
  assert.ok(helperLines.geometry.getAttribute('position').count > 0);
  assert.ok(root.getObjectByName('primitive-world-box-helpers'));
});

test('Rapier installs arena and oriented environment boxes at their expected world positions', async () => {
  const physics = await PhysicsWorld.create();
  try {
    physics.setStaticWorldColliders(
      [{ minX: 2, maxX: 4, minZ: -1, maxZ: 1, height: 2 }],
      [{
        center: { x: 7, y: 1, z: 0 },
        halfExtents: { x: 0.5, y: 1, z: 0.5 },
        rotation: { x: 0, y: Math.sin(Math.PI / 8), z: 0, w: Math.cos(Math.PI / 8) },
      }]
    );

    assert.equal(physics.getColliderCount(), 4, 'ground, player, arena box, and environment box');
    const arenaHit = physics.castRay(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), 5);
    assert.ok(arenaHit);
    assert.ok(Math.abs(arenaHit.distance - 2) < 0.05);

    const diagonal = new THREE.Vector3(Math.cos(Math.PI / 4), 0, -Math.sin(Math.PI / 4));
    const origin = new THREE.Vector3(7, 1, 0).addScaledVector(diagonal, -3);
    const orientedHit = physics.castRay(origin, diagonal, 5);
    assert.ok(orientedHit, 'rotated environment box is ray-queryable');
    assert.ok(Math.abs(orientedHit.distance - 2.5) < 0.05);

    const edgeRay = physics.castRay(new THREE.Vector3(35, 1, 10), new THREE.Vector3(1, 0, 0), 5);
    assert.equal(edgeRay, null, 'no invisible perimeter wall is installed at the old map edge');

    const unrestricted = physics.movePlayer(new THREE.Vector3(30, 0, 10), { x: 10, y: 0, z: 0 });
    assert.ok(unrestricted.x > 34, 'player movement has no artificial +/-34 map clamp');
    assert.ok(Math.abs(unrestricted.x - 40) < 0.05);
  } finally {
    physics.dispose();
  }
});
