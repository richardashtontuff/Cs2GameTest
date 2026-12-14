import * as THREE from 'three';
import { getMaterial, textureSlots } from './MaterialLibrary';
import type { SurfaceSlot } from './MaterialLibrary';

export type { SurfaceSlot };

/**
 * Texture place-marker system.
 *
 * Surfaces that are meant to receive an authored texture are registered here with a
 * human-readable description, a suggested resolution, and the world-space bounds of the
 * geometry that uses them. Two things come out of this:
 *
 * 1. `TEXTURE_MANIFEST.md` can be generated from `getTextureManifest()` so you know
 *    exactly what to author and at what size/aspect.
 * 2. Each slot gets an optional in-world wireframe box that shows *where* the texture
 *    belongs, so the gap is obvious while playing rather than silently missing.
 *
 * The manifest is intentionally independent of the visible markers: you can turn the
 * boxes off and still get an accurate list of what needs filling in.
 */

export interface TextureSlotInfo {
  /** Surface id used by `getMaterial()`. */
  slot: SurfaceSlot;
  /** Display name. */
  label: string;
  /** What this surface covers and what the texture should depict. */
  description: string;
  /** Recommended authored resolution, e.g. "2048x2048". */
  resolution: string;
  /** Suggested tiling: how many world metres one tile covers. */
  tilesEveryMetres: number;
  /** Material style the authored map should replace. */
  material: string;
  /** Where in the world this surface appears. */
  locations: string[];
}

const SLOT_INFO: Record<SurfaceSlot, Omit<TextureSlotInfo, 'slot'>> = {
  mud_ground: {
    label: 'Mud / packed earth',
    description:
      'Dark damp earth with tyre ruts, scattered gravel and shallow puddles. This is the base layer of the whole camp floor.',
    resolution: '2048x2048',
    tilesEveryMetres: 6,
    material: 'MeshStandardMaterial, roughness ~0.96, metalness ~0',
    locations: ['Camp floor', 'Compound yard', 'Log yard apron'],
  },
  dirt_road: {
    label: 'Dirt track',
    description:
      'Compacted brown track with two deep wheel ruts and a gravel crown down the middle. Used as ribbons between the mud base.',
    resolution: '2048x2048',
    tilesEveryMetres: 4,
    material: 'MeshStandardMaterial, roughness ~0.94',
    locations: ['Camp roads', 'Courtyard loop', 'Approach track'],
  },
  bark_pine: {
    label: 'Pine bark',
    description:
      'Deeply fissured vertical pine bark, dark brown with greyish weathered ridges. Wraps every conifer trunk and the peeled log bodies.',
    resolution: '1024x2048 (tall)',
    tilesEveryMetres: 2,
    material: 'MeshStandardMaterial, roughness ~0.92',
    locations: ['All conifers', 'Standing dead trees', 'Watchtower posts'],
  },
  grass_forest: {
    label: 'Forest floor litter',
    description:
      'Dense pine-needle litter with moss patches, fern fronds and scattered twigs. Reads best with a strong normal map.',
    resolution: '2048x2048',
    tilesEveryMetres: 5,
    material: 'MeshStandardMaterial, roughness ~0.97',
    locations: ['Forest fringe', 'Understory', 'Compound perimeter'],
  },
  rock_granite: {
    label: 'Granite boulder',
    description:
      'Pale faceted granite with hard angular planes, grey-tan, with lichen and moss in the crevices.',
    resolution: '2048x2048',
    tilesEveryMetres: 3,
    material: 'MeshStandardMaterial, roughness ~0.88, metalness ~0.04',
    locations: ['Boulder fields', 'Roadside outcrops', 'Pond shore'],
  },
  wood_planks: {
    label: 'Weathered plank timber',
    description:
      'Greyed, sun-bleached pine boards with visible grain, knots and dark gaps between planks. Used for palisade, decks, crates and cabin siding.',
    resolution: '2048x2048',
    tilesEveryMetres: 2,
    material: 'MeshStandardMaterial, roughness ~0.86',
    locations: ['Palisade wall', 'Tower decking', 'Cabin walls', 'Crate siding'],
  },
  log_endgrain: {
    label: 'Log end grain',
    description:
      'Concentric growth rings on a cut log face with radial drying checks and a dark bark rim. Applied to the circular caps of stacked logs.',
    resolution: '1024x1024',
    tilesEveryMetres: 1,
    material: 'MeshStandardMaterial, roughness ~0.9',
    locations: ['Log stacks', 'Log yard piles', 'Sawbuck ends'],
  },
  corrugated_metal: {
    label: 'Corrugated metal',
    description:
      'Ribbed galvanised sheet with heavy orange rust blooms and vertical orange drip streaks. Sheds and roof sheets.',
    resolution: '2048x2048',
    tilesEveryMetres: 2,
    material: 'MeshStandardMaterial, roughness ~0.62, metalness ~0.42',
    locations: ['Tool sheds', 'Cabin roof sheets', 'Container walls'],
  },
  sandbag_burlap: {
    label: 'Sandbag burlap',
    description:
      'Coarse woven hessian with visible warp/weft threads and dirt staining. Each bag is a squashed capsule, so the weave should stay fine enough not to look noisy.',
    resolution: '1024x1024',
    tilesEveryMetres: 1,
    material: 'MeshStandardMaterial, roughness ~0.95',
    locations: ['Perimeter barricades', 'Defensive emplacements'],
  },
  canvas_tarp: {
    label: 'Canvas tarp',
    description:
      'Heavy olive canvas with stretched folds, water staining and a faint stencil. Draped over crates and equipment.',
    resolution: '1024x1024',
    tilesEveryMetres: 2,
    material: 'MeshStandardMaterial, roughness ~0.9, double-sided',
    locations: ['Tarped crates', 'Covered stacks', 'Tent roofs'],
  },
  truck_paint: {
    label: 'Military truck paint',
    description:
      'Faded olive-drab enamel, chipped to rust along panel edges, with a dirt film along the lower body.',
    resolution: '1024x1024',
    tilesEveryMetres: 2,
    material: 'MeshStandardMaterial, roughness ~0.68, metalness ~0.28',
    locations: ['Trucks', 'Trailer beds', 'Wreck shells'],
  },
  roof_shingle: {
    label: 'Roof shingles',
    description:
      'Overlapping dark shingle courses with moss growth in the laps and streaked weathering. Cabin and shed roofs.',
    resolution: '2048x2048',
    tilesEveryMetres: 3,
    material: 'MeshStandardMaterial, roughness ~0.88',
    locations: ['Cabin roof', 'Shed roofs', 'Ruined house'],
  },
  moss_overlay: {
    label: 'Moss decal overlay',
    description:
      'Sparse soft moss splotches on a transparent background, laid flat over rock and log surfaces to break up tiling.',
    resolution: '1024x1024',
    tilesEveryMetres: 2,
    material: 'Transparent MeshStandardMaterial, depthWrite off',
    locations: ['Boulders', 'Log stacking', 'Ground transitions'],
  },
};

export function getTextureManifest(): TextureSlotInfo[] {
  return (Object.keys(SLOT_INFO) as SurfaceSlot[]).map((slot) => ({ slot, ...SLOT_INFO[slot] }));
}

/** Total count of surfaces still using a placeholder material. */
export function getPlaceholderCount(): number {
  return textureSlots.size;
}

/* ------------------------------------------------------------------ *
 * In-world markers
 * ------------------------------------------------------------------ */

export interface MarkerHandle {
  /** Root group containing every marker box. Toggle `.visible` to hide them. */
  group: THREE.Group;
  /** Add a marker covering a world-space region for a given slot. */
  add: (slot: SurfaceSlot, box: THREE.Box3, note?: string) => void;
  /** Free all geometries/materials created by the markers. */
  dispose: () => void;
}

const MARKER_COLOR: Record<string, number> = {
  mud_ground: 0x8b6b3a,
  dirt_road: 0xc9a05a,
  bark_pine: 0x8a5a2b,
  grass_forest: 0x4e7a35,
  rock_granite: 0x9aa0a6,
  wood_planks: 0xd9b46a,
  log_endgrain: 0xc98d4a,
  corrugated_metal: 0xd9603a,
  sandbag_burlap: 0xb4a06a,
  canvas_tarp: 0x8f8a55,
  truck_paint: 0x6f7a52,
  roof_shingle: 0x7a6a5a,
  moss_overlay: 0x5f9a3f,
};

/**
 * Builds the visible place-marker overlay.
 *
 * Markers are cheap wireframe boxes with an emissive corner tick, not textured ghosts —
 * the point is to be unmistakable rather than pretty. They are added to their own group
 * so the whole overlay can be hidden with one flag once real textures are in.
 */
export function createTextureMarkers(opts: { visible?: boolean } = {}): MarkerHandle {
  const group = new THREE.Group();
  group.name = 'texture-place-markers';
  group.visible = opts.visible ?? false;

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const add: MarkerHandle['add'] = (slot, box, note) => {
    const color = MARKER_COLOR[slot] ?? 0xff00ff;
    const size = new THREE.Vector3();
    box.getSize(size);
    const center = new THREE.Vector3();
    box.getCenter(center);

    const geo = new THREE.BoxGeometry(
      Math.max(size.x, 0.2),
      Math.max(size.y, 0.2),
      Math.max(size.z, 0.2)
    );
    geos.push(geo);

    const mat = new THREE.MeshBasicMaterial({
      color,
      wireframe: true,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    mats.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(center);
    mesh.renderOrder = 999;
    mesh.userData.textureSlot = slot;
    mesh.userData.note = note ?? SLOT_INFO[slot].label;
    group.add(mesh);

    // Corner tick so the marker stays visible even when the box edges are off-screen
    const tickGeo = new THREE.SphereGeometry(0.09, 6, 5);
    geos.push(tickGeo);
    const tickMat = new THREE.MeshBasicMaterial({ color, depthTest: false });
    mats.push(tickMat);
    const tick = new THREE.Mesh(tickGeo, tickMat);
    tick.position.set(center.x, box.max.y + 0.12, center.z);
    tick.renderOrder = 1000;
    group.add(tick);
  };

  return {
    group,
    add,
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
      group.clear();
    },
  };
}

/**
 * Applies an authored texture to a registered slot at runtime.
 *
 * Call this after the user drops real textures in — it swaps the map on the shared
 * material, so every mesh using that slot updates at once.
 */
export function applyAuthoredTexture(slot: SurfaceSlot, texture: THREE.Texture) {
  const mat = textureSlots.get(slot);
  if (!mat) return false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  const previous = mat.map;
  mat.map = texture;
  mat.needsUpdate = true;
  // Keep the original generated texture alive if it is shared elsewhere.
  if (previous && previous !== texture) previous.dispose?.();
  return true;
}

/** Convenience for the studio UI: list only the slots that still need work. */
export function getOutstandingSlots(): SurfaceSlot[] {
  return Array.from(textureSlots.keys()).filter((s) => {
    const mat = textureSlots.get(s);
    return !mat?.userData.authoredTexture;
  }) as SurfaceSlot[];
}

/** Re-export so callers building geometry can pick a surface by name. */
export function materialFor(slot: SurfaceSlot) {
  return getMaterial(slot);
}
