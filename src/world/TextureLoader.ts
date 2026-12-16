import * as THREE from 'three';
import { derivedTextureSlots, textureSlots } from './MaterialLibrary';
import type { SurfaceSlot } from './MaterialLibrary';
import { createGpuWoodRoughnessTile } from './GpuAlbedo';
import { applyVegetationRepoTextures } from './Vegetation';
import { applyGroundLushTextures } from './DetailNormal';

export interface SlotMaps {
  albedo: THREE.Texture;
  normal?: THREE.Texture;
  roughness?: THREE.Texture;
  ao?: THREE.Texture;
}

export type LoadReport = {
  slot: SurfaceSlot;
  loaded: string[];
  missing: string[];
};

export const TILE_METRES: Record<SurfaceSlot, number> = {
  mud_ground: 6,
  dirt_road: 4,
  bark_pine: 2,
  grass_forest: 4.5,
  rock_granite: 3,
  wood_planks: 2,
  log_endgrain: 1,
  corrugated_metal: 2,
  sandbag_burlap: 1,
  canvas_tarp: 2,
  truck_paint: 2,
  roof_shingle: 2.5,
  moss_overlay: 2,
};

const NON_TILING: Partial<Record<SurfaceSlot, boolean>> = {
  canvas_tarp: true,
  log_endgrain: true,
  moss_overlay: true,
};

const BASE = '/textures';

/**
 * Exact manifest of authored textures shipped under `public/textures/`.
 * Prevents probing nonexistent `.jpeg` / `_ao` / `_roughness` URLs so browser
 * consoles remain free of 404 errors.
 */
const AUTH_TEXTURE_MANIFEST: Record<
  SurfaceSlot,
  Partial<Record<'albedo' | 'normal' | 'roughness' | 'ao', string>>
> = {
  bark_pine: { albedo: 'bark_pine_albedo.jpg', normal: 'bark_pine_normal.jpg' },
  canvas_tarp: { albedo: 'canvas_tarp_albedo.jpg', normal: 'canvas_tarp_normal.jpg' },
  corrugated_metal: {
    albedo: 'corrugated_metal_albedo.jpg',
    normal: 'corrugated_metal_normal.jpg',
    roughness: 'corrugated_metal_roughness.jpg',
  },
  dirt_road: { albedo: 'dirt_road_albedo.jpg', normal: 'dirt_road_normal.jpg' },
  grass_forest: { albedo: 'grass_forest_albedo.jpg', normal: 'grass_forest_normal.jpg' },
  log_endgrain: { albedo: 'log_endgrain_albedo.jpg' },
  moss_overlay: { albedo: 'moss_overlay_albedo.png' },
  mud_ground: {
    albedo: 'mud_ground_albedo.jpg',
    normal: 'mud_ground_normal.jpg',
    roughness: 'mud_ground_roughness.jpg',
  },
  rock_granite: { albedo: 'rock_granite_albedo.jpg', normal: 'rock_granite_normal.jpg' },
  roof_shingle: { albedo: 'roof_shingle_albedo.jpg', normal: 'roof_shingle_normal.jpg' },
  sandbag_burlap: { albedo: 'sandbag_burlap_albedo.jpg', normal: 'sandbag_burlap_normal.jpg' },
  truck_paint: { albedo: 'truck_paint_albedo.jpg', roughness: 'truck_paint_roughness.jpg' },
  wood_planks: { albedo: 'wood_planks_albedo.jpg', normal: 'wood_planks_normal.jpg' },
};

function loadExact(url: string, srgb: boolean): Promise<THREE.Texture | null> {
  return new Promise((resolve) => {
    const loader = new THREE.TextureLoader();
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 8;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      () => resolve(null)
    );
  });
}

async function loadChannel(
  slot: SurfaceSlot,
  channel: 'albedo' | 'normal' | 'roughness' | 'ao',
  srgb: boolean
): Promise<THREE.Texture | null> {
  const filename = AUTH_TEXTURE_MANIFEST[slot]?.[channel];
  if (!filename) return null;
  return loadExact(`${BASE}/${filename}`, srgb);
}

function applyMapsToMaterial(mat: THREE.MeshStandardMaterial, slot: SurfaceSlot, maps: SlotMaps) {
  if (NON_TILING[slot]) {
    mat.userData.tilesOnce = true;
  }
  const prevMap = mat.map;
  mat.map = maps.albedo;
  if (maps.normal) {
    mat.normalMap = maps.normal;
    if (!mat.normalScale) mat.normalScale = new THREE.Vector2(1, 1);
  }
  if (maps.roughness) {
    mat.roughnessMap = maps.roughness;
    mat.roughness = 1;
  }
  if (maps.ao) {
    mat.aoMap = maps.ao;
    mat.aoMapIntensity = 1;
  }
  mat.userData.authoredTexture = true;
  mat.needsUpdate = true;
  if (prevMap && prevMap !== maps.albedo) prevMap.dispose?.();
}

function applySet(slot: SurfaceSlot, maps: SlotMaps) {
  const mat = textureSlots.get(slot);
  if (!mat) return;

  // Keep texture repeat at (1, 1) so per-mesh world-meter UV coordinates determine
  // real-world physical scale cleanly without double-dividing large terrain/road UVs.
  const tiling = !NON_TILING[slot];
  for (const tex of [maps.albedo, maps.normal, maps.roughness, maps.ao]) {
    if (tex) {
      tex.wrapS = tiling ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = tiling ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.anisotropy = 8;
      tex.repeat.set(1, 1);
    }
  }

  applyMapsToMaterial(mat, slot, maps);
  const derived = derivedTextureSlots.get(slot);
  if (derived) {
    for (const dMat of derived) {
      applyMapsToMaterial(dMat, slot, maps);
    }
  }
}

export async function loadAuthoredTextures(): Promise<LoadReport[]> {
  const slots = Array.from(textureSlots.keys()) as SurfaceSlot[];
  const report: LoadReport[] = [];
  let grassAlbedo: THREE.Texture | undefined;
  let grassNormal: THREE.Texture | undefined;
  let mossAlbedo: THREE.Texture | undefined;

  await Promise.all(
    slots.map(async (slot) => {
      const [albedo, normal, roughness, ao] = await Promise.all([
        loadChannel(slot, 'albedo', true),
        loadChannel(slot, 'normal', false),
        loadChannel(slot, 'roughness', false),
        loadChannel(slot, 'ao', false),
      ]);

      const loaded: string[] = [];
      const missing: string[] = [];
      (['albedo', 'normal', 'roughness', 'ao'] as const).forEach((ch, i) => {
        (([albedo, normal, roughness, ao] as const)[i] ? loaded : missing).push(ch);
      });

      if (!albedo) {
        report.push({ slot, loaded: [], missing });
        return;
      }

      if (slot === 'grass_forest') {
        grassAlbedo = albedo;
        if (normal) grassNormal = normal;
      } else if (slot === 'moss_overlay') {
        mossAlbedo = albedo;
      }

      applySet(slot, { albedo, normal: normal ?? undefined, roughness: roughness ?? undefined, ao: ao ?? undefined });
      report.push({ slot, loaded, missing });
    })
  );

  applyVegetationRepoTextures({ grassAlbedo, grassNormal, mossAlbedo });
  applyGroundLushTextures({ grassAlbedo, mossAlbedo });

  const done = report.filter((r) => r.loaded.includes('albedo')).length;
  // eslint-disable-next-line no-console
  console.info(
    `[textures] ${done}/${report.length} slots using authored textures. ` +
      `Missing: ${report.filter((r) => !r.loaded.includes('albedo')).map((r) => r.slot).join(', ') || 'none'}`
  );

  // The real albedo + normal assets remain authoritative. When WebGPU is available,
  // compute a small supplemental wood roughness tile once and reuse it in the material
  // slots that ship without an authored roughness map. The bake is asynchronous and does
  // not stall the render loop or create per-frame CPU/GPU traffic.
  void createGpuWoodRoughnessTile().then((tile) => {
    if (!tile) return;
    for (const slot of ['bark_pine', 'wood_planks'] as const) {
      const tileScale = 1 / (TILE_METRES[slot] ?? 2);
      tile.repeat.set(tileScale, tileScale);
      const materials = [textureSlots.get(slot), ...(derivedTextureSlots.get(slot) ?? [])];
      for (const material of materials) {
        if (!material || material.roughnessMap) continue;
        material.roughnessMap = tile;
        material.roughness = 1;
        material.needsUpdate = true;
      }
    }
  }).catch((error) => console.info('[webgpu] roughness tile skipped; using authored material maps.', error));

  return report;
}

/** Human-readable summary of what is still needed, for the UI. */
export function outstandingTextures(report: LoadReport[]): string[] {
  return report.filter((r) => !r.loaded.includes('albedo')).map((r) => r.slot);
}
