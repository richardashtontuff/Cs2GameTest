import * as THREE from 'three';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { registerDerivedSlotMaterial, type SurfaceSlot } from './MaterialLibrary';

/** Semantic type tag written to every simplified mesh's `userData.kind`. */
export type WorldObjectKind =
  | 'terrain'
  | 'road'
  | 'water'
  | 'flora'
  | 'timber'
  | 'stone'
  | 'metal'
  | 'structure'
  | 'decal'
  | 'other';

/** Primitive-shape tag written to `userData.primitiveKind`. */
export type PrimitiveKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'circle';

export interface PrimitiveWorldOptions {
  /** Add Three.js BoxHelpers as a visual bounds overlay. Off by default to avoid clutter. */
  showBounds?: boolean;
  /** Build a three-mesh-bvh tree on each replacement geometry for accelerated ray queries. */
  buildBvh?: boolean;
  /** Dispose original geometry/material resources after replacement (only for non-shared objects). */
  disposeSourceResources?: boolean;
}

export interface PrimitiveWorldReport {
  simplifiedMeshes: number;
  primitiveCounts: Record<PrimitiveKind, number>;
  boundsHelpers: number;
}

const PALETTE: Record<WorldObjectKind, number> = {
  terrain: 0x766044,
  road: 0x92744a,
  water: 0x327c95,
  flora: 0x54734b,
  timber: 0x8b6237,
  stone: 0x77766f,
  metal: 0x69747f,
  structure: 0xd28b32,
  decal: 0xb6a47c,
  other: 0xd97706,
};

const MATERIAL_VARIANTS = new WeakMap<THREE.Material, THREE.Material>();
const TREE_TRUNK_VISUAL_SCALE = 0.4;

function getTexturedPrimitiveMaterial(sourceMaterial: THREE.Material): THREE.Material {
  let material = MATERIAL_VARIANTS.get(sourceMaterial);
  if (material) return material;

  material = sourceMaterial.clone();
  if ('flatShading' in material) {
    (material as THREE.MeshStandardMaterial).flatShading = true;
    material.needsUpdate = true;
  }
  material.name = `${sourceMaterial.name || sourceMaterial.type}:primitive-textured`;
  const slot = sourceMaterial.userData.textureSlot;
  if (typeof slot === 'string' && 'isMeshStandardMaterial' in material) {
    registerDerivedSlotMaterial(slot as SurfaceSlot, material as THREE.MeshStandardMaterial);
  }
  MATERIAL_VARIANTS.set(sourceMaterial, material);
  return material;
}

function choosePrimaryMaterial(materials: THREE.Material | THREE.Material[]): THREE.Material {
  const list = Array.isArray(materials) ? materials : [materials];
  return (
    list.find((material) => typeof material.userData.textureSlot === 'string') ??
    list.find((material) => 'map' in material && Boolean(material.map)) ??
    list[0]
  );
}

function describeSource(mesh: THREE.Mesh, root: THREE.Object3D): string {
  const names: string[] = [];
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    if (node.name) names.push(node.name);
    if (node === root) break;
  }
  return names.reverse().join('/') || mesh.geometry.type;
}

function classifyWorldKind(mesh: THREE.Mesh, source: string): WorldObjectKind {
  const declaredKind = mesh.userData.kind;
  if (
    declaredKind === 'terrain' || declaredKind === 'road' || declaredKind === 'water' ||
    declaredKind === 'flora' || declaredKind === 'timber' || declaredKind === 'stone' ||
    declaredKind === 'metal' || declaredKind === 'structure' || declaredKind === 'decal' ||
    declaredKind === 'other'
  ) return declaredKind;
  const materialList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const materialTags = materialList.flatMap((material) => [
    material.name,
    String(material.userData.textureSlot ?? ''),
    material.userData.isWaterSurface ? 'water-surface' : '',
  ]).join(' ');
  const labels = `${source} ${mesh.name} ${materialTags}`.toLowerCase();
  if (/water|pond|puddle|lily/.test(labels)) return 'water';
  if (/road|track|path/.test(labels)) return 'road';
  if (/ground|terrain|mud|soil/.test(labels)) return 'terrain';
  if (/trunk|stump|bark|log|timber|wood|plank|palisade/.test(labels)) return 'timber';
  if (/foliage|vegetation|undergrowth|grass|fern|tree|reed|leaf/.test(labels)) return 'flora';
  if (/rock|stone|granite|boulder/.test(labels)) return 'stone';
  if (/metal|steel|iron|barrel|truck|crane|wire|rope/.test(labels)) return 'metal';
  if (/decal|shadow|marker|litter|sawdust|chip/.test(labels)) return 'decal';
  if (/building|cabin|shed|tower|crate|barrier|sandbag/.test(labels)) return 'structure';
  return 'other';
}

function classifyPrimitive(mesh: THREE.Mesh, root: THREE.Object3D, source: string, size: THREE.Vector3): PrimitiveKind {
  const type = mesh.geometry.type.toLowerCase();
  const labels = `${source} ${mesh.name}`.toLowerCase();
  if (/water|pond|road|ground|terrain|dirt|shadow|decal|marker/.test(labels)) return 'plane';
  if (/tree-foliage|tree-canopy|vegetation-field|undergrowth|bush|shrub|reed/.test(labels)) return 'cone';
  if (/stump|barrel|trunk/.test(labels)) return 'cylinder';
  if (/log/.test(labels)) return 'cylinder';
  if (/sphere|icosahedron|dodecahedron|octahedron/.test(type)) return 'sphere';
  if (type.includes('circle') || type.includes('ring')) return 'circle';
  if (type.includes('plane')) return 'plane';
  if (type.includes('cone')) return 'cone';
  if (type.includes('cylinder')) return 'cylinder';
  if (type.includes('box')) return 'box';

  const materialList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (materialList.some((material) => material.userData.isWaterSurface)) return 'plane';
  const dimensions = [size.x, size.y, size.z].sort((a, b) => a - b);
  if (dimensions[0] < 0.02 * Math.max(dimensions[2], 0.001)) return 'plane';
  if (dimensions[2] > dimensions[1] * 1.45 && dimensions[1] > dimensions[0] * 1.35) return 'cylinder';
  if (root.name === 'vegetation-field' || /undergrowth/.test(source)) return 'cone';
  return 'box';
}

function makePrimitiveGeometry(
  kind: PrimitiveKind,
  center: THREE.Vector3,
  size: THREE.Vector3,
  source: string
): THREE.BufferGeometry {
  const isTreeTrunk = /tree-trunk/i.test(source);
  const sx = Math.max(size.x * (isTreeTrunk ? TREE_TRUNK_VISUAL_SCALE : 1), 0.015);
  const sy = Math.max(size.y, 0.015);
  const sz = Math.max(size.z * (isTreeTrunk ? TREE_TRUNK_VISUAL_SCALE : 1), 0.015);
  let geometry: THREE.BufferGeometry;

  if (kind === 'sphere') {
    geometry = new THREE.SphereGeometry(0.5, 6, 4);
    geometry.scale(sx, sy, sz);
  } else if (kind === 'cylinder' || kind === 'cone') {
    const dimensions = [sx, sy, sz];
    const axis = dimensions.indexOf(Math.max(...dimensions));
    const primitive = kind === 'cone'
      ? new THREE.ConeGeometry(0.5, 1, 6, 1)
      : new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1);
    if (axis === 1) {
      primitive.scale(sx, sy, sz);
    } else if (axis === 0) {
      primitive.scale(sy, sx, sz).rotateZ(-Math.PI / 2);
    } else {
      primitive.scale(sx, sz, sy).rotateX(Math.PI / 2);
    }
    geometry = primitive;
  } else if (kind === 'plane') {
    geometry = new THREE.PlaneGeometry(1, 1);
    const dimensions = [sx, sy, sz];
    const thinAxis = dimensions.indexOf(Math.min(...dimensions));
    if (thinAxis === 1) geometry.rotateX(-Math.PI / 2);
    else if (thinAxis === 0) geometry.rotateY(Math.PI / 2);
    geometry.scale(sx, sy, sz);
  } else if (kind === 'circle') {
    geometry = new THREE.CircleGeometry(0.5, 12);
    geometry.scale(sx, sy, sz);
  } else {
    geometry = new THREE.BoxGeometry(sx, sy, sz);
  }

  geometry.translate(center.x, center.y, center.z);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function installBvhRaycast(): void {
  const geometryPrototype = THREE.BufferGeometry.prototype as unknown as {
    computeBoundsTree?: typeof computeBoundsTree;
  };
  geometryPrototype.computeBoundsTree ??= computeBoundsTree;
  THREE.Mesh.prototype.raycast = acceleratedRaycast;
}

/**
 * Replace untextured solid meshes with low-poly, tagged primitive equivalents while
 * preserving UV-authored meshes and natural foliage. Imported character/weapon models are
 * outside the world roots passed here and are therefore left untouched.
 */
export function simplifyWorldObjects(
  root: THREE.Object3D,
  options: PrimitiveWorldOptions = {}
): PrimitiveWorldReport {
  const report: PrimitiveWorldReport = {
    simplifiedMeshes: 0,
    primitiveCounts: { box: 0, sphere: 0, cylinder: 0, cone: 0, plane: 0, circle: 0 },
    boundsHelpers: 0,
  };
  const helpers: THREE.Group | null = options.showBounds ? new THREE.Group() : null;
  const sourceGeometries = new Set<THREE.BufferGeometry>();
  const sourceMaterials = new Set<THREE.Material>();
  const helperPositions: number[] = [];
  const helperColors: number[] = [];
  const appendBoxHelper = (object: THREE.Object3D, colorHex: number, label: string) => {
    if (!helpers) return;
    const helper = new THREE.BoxHelper(object, colorHex);
    helper.name = `bounds:${label}`;
    const position = helper.geometry.getAttribute('position');
    const color = new THREE.Color(colorHex);
    for (let i = 0; i < position.count; i++) {
      helperPositions.push(position.getX(i), position.getY(i), position.getZ(i));
      helperColors.push(color.r, color.g, color.b);
    }
    helper.geometry.dispose();
    const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
    materials.forEach((material) => material.dispose());
    report.boundsHelpers++;
  };
  const appendObjectHelpers = (object: THREE.Mesh, colorHex: number, source: string) => {
    if (!helpers) return;
    if (object instanceof THREE.InstancedMesh) {
      const proxy = new THREE.Mesh(object.geometry);
      proxy.matrixAutoUpdate = false;
      const instanceMatrix = new THREE.Matrix4();
      const worldMatrix = new THREE.Matrix4();
      for (let i = 0; i < object.count; i++) {
        object.getMatrixAt(i, instanceMatrix);
        worldMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
        proxy.matrix.copy(worldMatrix);
        proxy.matrixWorld.copy(worldMatrix);
        appendBoxHelper(proxy, colorHex, `${source}#${i}`);
      }
    } else {
      appendBoxHelper(object, colorHex, source);
    }
  };

  if (helpers) {
    helpers.name = 'primitive-world-box-helpers';
    helpers.userData.collisionExclude = true;
    helpers.userData.kind = 'decal' satisfies WorldObjectKind;
  }

  root.updateWorldMatrix(true, true);
  if (options.buildBvh !== false) installBvhRaycast();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object instanceof THREE.SkinnedMesh) return;
    if ((object as THREE.Mesh & { isBatchedMesh?: boolean }).isBatchedMesh) {
      object.userData.kind = 'structure' satisfies WorldObjectKind;
      object.userData.primitiveKind = 'box' satisfies PrimitiveKind;
      if (helpers) appendBoxHelper(object, PALETTE.structure, describeSource(object, root));
      return;
    }

    const geometry = object.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    if (!bounds || bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const source = describeSource(object, root);
    const kind = classifyWorldKind(object, source);
    const primitiveKind = classifyPrimitive(object, root, source, size);

    object.userData.sourceGeometryType = geometry.type;
    object.userData.kind = kind satisfies WorldObjectKind;
    object.userData.primitiveKind = primitiveKind satisfies PrimitiveKind;

    const sourceMaterialList = Array.isArray(object.material) ? object.material : [object.material];

    // Preserve vegetation cards and every already-textured source mesh. Their UV layouts
    // are authored for the original geometry; replacing these with generic primitives
    // discards the carefully scaled UVs (especially on ground, roads, roofs, and trees).
    // Keeping the original meshes also retains tree branch detail and alpha-cutout leaves.
    if (kind === 'flora' || sourceMaterialList.some((material) =>
      typeof material.userData.textureSlot === 'string' || ('map' in material && Boolean(material.map))
    )) {
      if (options.buildBvh !== false) {
        const bvhGeometry = geometry as THREE.BufferGeometry & { boundsTree?: unknown; computeBoundsTree?: (options?: unknown) => unknown };
        if (!bvhGeometry.boundsTree) bvhGeometry.computeBoundsTree?.();
      }
      appendObjectHelpers(object, PALETTE[kind], source);
      return;
    }

    const primaryMaterial = choosePrimaryMaterial(object.material);
    if (options.disposeSourceResources) {
      sourceGeometries.add(geometry);
      sourceMaterialList.forEach((material) => sourceMaterials.add(material));
    }

    object.geometry = makePrimitiveGeometry(primitiveKind, center, size, source);
    object.material = getTexturedPrimitiveMaterial(primaryMaterial);
    if (options.buildBvh !== false) {
      const bvhGeometry = object.geometry as THREE.BufferGeometry & { computeBoundsTree?: (options?: unknown) => unknown };
      bvhGeometry.computeBoundsTree?.();
    }

    report.simplifiedMeshes++;
    report.primitiveCounts[primitiveKind]++;
    appendObjectHelpers(object, PALETTE[kind], source);
  });

  if (options.disposeSourceResources) {
    for (const geometry of sourceGeometries) {
      if ((geometry as THREE.BufferGeometry & { boundsTree?: unknown }).boundsTree) {
        disposeBoundsTree.call(geometry);
      }
      geometry.dispose();
    }
    for (const material of sourceMaterials) material.dispose();
  }

  if (helpers && helperPositions.length > 0) {
    const helperGeometry = new THREE.BufferGeometry();
    helperGeometry.setAttribute('position', new THREE.Float32BufferAttribute(helperPositions, 3));
    helperGeometry.setAttribute('color', new THREE.Float32BufferAttribute(helperColors, 3));
    helperGeometry.computeBoundingSphere();
    const helperLines = new THREE.LineSegments(
      helperGeometry,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 })
    );
    helperLines.name = 'box-helper-lines';
    helperLines.frustumCulled = false;
    helperLines.userData.kind = 'decal' satisfies WorldObjectKind;
    helperLines.userData.primitiveKind = 'box' satisfies PrimitiveKind;
    helpers.add(helperLines);
    root.add(helpers);
  }
  return report;
}
