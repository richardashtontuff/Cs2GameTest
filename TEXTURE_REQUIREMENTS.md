# Texture Requirements — Lumber Camp

The loader (`src/world/TextureLoader.ts`) now consumes full **PBR sets**, not just colour.
Albedo alone cannot make a surface look real: it carries colour but no relief, no specular
breakup and no contact darkening. Normal + roughness maps are what make mud read as mud
instead of a flat brown picture.

Every slot below currently renders with a procedurally generated placeholder, so the map
is playable and never untextured while you work through these.

---

## 1. File naming — this is all the format I need

Drop files into `public/textures/` named exactly:

```
<slot>_albedo.jpg      base colour
<slot>_normal.jpg      tangent-space normal
<slot>_roughness.jpg   roughness, greyscale
<slot>_ao.jpg          ambient occlusion, greyscale   (optional)
```

Example:

```
public/textures/mud_ground_albedo.jpg
public/textures/mud_ground_normal.jpg
public/textures/mud_ground_roughness.jpg
```

**Each file is independently optional.** If you only give me albedo for one slot, it works.
Add the normal map next week and it is picked up with no code change. A normal map without
an albedo is ignored (a normal map alone has no colour to modulate).

Accepted extensions: `.jpg`, `.jpeg`, `.png`. Use **PNG only where transparency matters**
(`moss_overlay`). JPG at quality ~90 is fine everywhere else and keeps files small.

---

## 2. Technical requirements

| Property | Requirement |
| --- | --- |
| **Seamless / tileable** | Required for the 8 tiling surfaces (marked ● below). Left edge must match right edge, top must match bottom, with no visible seam. |
| **Power-of-two dims** | Required. 512, 1024, 2048, 4096. Non-power-of-two breaks mipmapping. |
| **Normal maps** | Tangent-space, OpenGL convention (+Y up, the standard for Blender/Substance/three.js). If you author in a DirectX-convention tool, tell me and I'll flip the green channel. |
| **Roughness maps** | **Greyscale**, not packed ORM. White = rough, black = smooth. |
| **Albedo** | **No baked lighting or shadows.** No AO, no highlights, no vignetting. Flat, evenly lit albedo only. |
| **Colour space** | Albedo is sRGB. Normal/roughness/AO are linear — I handle this in the loader, just don't colour-grade them. |
| **Aspect** | Square, except `bark_pine` which is **1024×2048 (tall)**. |

### One thing to avoid

Do **not** send packed ORM/ARM maps (AO in red, roughness in green, metalness in blue).
They are a different format and I would need to unpack them. Three separate greyscale files
per slot is what the loader expects.

---

## 3. The slots — what to provide, in priority order

● = must be seamless. Tile size = how many world metres one tile covers.

### Tier 1 — these carry the whole look. Start here.

| Slot | Files needed | Resolution | Tile | Notes |
| --- | --- | --- | --- | --- |
| ● `mud_ground` | albedo + normal + roughness | 2048² | 6 m | **Highest impact — largest screen area.** Dark damp earth, tyre ruts, scattered gravel, shallow puddle sheen. |
| ● `bark_pine` | albedo + normal | 1024×2048 vertical | 2 m | Deep vertical fissures, dark brown to grey weathered ridges. Grain must run **along the V axis** (vertical). |
| ● `wood_planks` | albedo + normal + roughness | 2048² | 2 m | Greyed sun-bleached boards, visible grain, knots, dark gaps between planks. Planks run **horizontally** across the U axis. |
| ● `grass_forest` | albedo + normal | 2048² | 5 m | Pine-needle litter, moss patches, scattered twigs. The normal map is doing more work here than the albedo. |

### Tier 2 — major silhouette elements.

| Slot | Files needed | Resolution | Tile | Notes |
| --- | --- | --- | --- | --- |
| ● `rock_granite` | albedo + normal | 2048² | 3 m | Pale faceted granite, hard angular planes, grey-tan, lichen and moss in crevices. |
| `log_endgrain` | albedo | 1024² | 1 m | **Mapped to a circle — centre the growth rings in the image.** Radial drying checks, dark bark rim at the edge. Non-tiling. |
| ● `dirt_road` | albedo + normal | 2048² | 4 m | Compacted brown track with **two wheel ruts running vertically**. Gravel crown down the middle. |
| `roof_shingle` | albedo + normal | 2048² | 3 m | Overlapping dark shingle courses, moss in the laps, streaked weathering. |

### Tier 3 — props and accents.

| Slot | Files needed | Resolution | Tile | Notes |
| --- | --- | --- | --- | --- |
| `corrugated_metal` | albedo + normal + roughness | 2048² | 2 m | Ribbed galvanised sheet, heavy orange rust blooms, vertical orange drip streaks. Ribs run **vertically**. Metals need the roughness map most — that's what makes rust read as rough against smooth metal. |
| `truck_paint` | albedo + roughness | 1024² | 2 m | Faded olive-drab enamel, chipped to rust on panel edges, dirt film along the lower body. |
| `sandbag_burlap` | albedo + normal | 1024² | 1 m | Coarse woven hessian, visible warp/weft, dirt staining. Keep the weave fine — bags are small and a chunky weave looks noisy. |
| `canvas_tarp` | albedo + normal | 1024² | 2 m | Heavy olive canvas, stretched folds, water staining. |
| `moss_overlay` | **albedo PNG only** | 1024² | 2 m | **Transparent PNG.** Sparse soft moss splotches on a fully transparent background — this is an overlay decal, not a surface. |

---

## 4. Where to get them

I'm not going to source these for you — quality and licensing are your call — but so you
know what maps to what:

- **Poly Haven** (polyhaven.com) — CC0, free, excellent PBR sets with albedo/normal/roughness
  already separated and correctly named. Their `dirt`, `mud`, `bark`, `forest_floor`,
  `rock` and `corrugated_iron` collections cover most of Tier 1 and 2 directly.
- **ambientCG** (ambientcg.com) — CC0, similar coverage. Some sets ship as packed ORM, which
  would need unpacking — filter for the 1K/2K variants that give separate maps.
- **Textures.com** — free tier has a daily download limit, higher quality ceiling, requires
  attribution on the free tier.

If you use Poly Haven or ambientCG you may well find all Tier 1 in an afternoon.

---

## 5. Optional extras, if you want to go further

Say the word on any of these and I'll wire them in — none are required for the base pass:

- **Detail normal maps** — a high-frequency normal tiled at 10× the base tile, blended in a
  shader. This is the single biggest "why does this look real" upgrade after the base maps,
  because it stops large ground planes from looking soft up close.
- **Displacement / height maps** — for the ground, so puddles sit in actual dips rather than
  being painted on. I'd use `displacementMap` on a subdivided ground mesh.
- **Puddle mask** — a roughness mask specifically for the pond margin, so wet areas go
  mirror-smooth while dry mud stays matte.
- **Vegetation atlases** — a PNG alpha atlas for ferns/grass cards would let me replace the
  flat-coloured undergrowth planes with real cutout foliage. Currently those are the
  weakest-looking element in the scene.
- **Decal sets** — tyre tracks, oil stains, blood/scorch, warning stencils. These add a lot of
  "lived-in" believability cheaply.

---

## 6. What happens when you drop files in

1. Files land in `public/textures/` with the names above.
2. The loader scans on scene start, applies each set to its shared slot material.
3. Every prop using that slot updates at once — there is no per-mesh wiring.
4. The console prints `[textures] N/13 slots using authored textures` plus a list of what's
   still missing.

Tell me when files are in and I'll verify they load, check tiling seams, and tune each
slot's repeat to its real-world scale rather than the current estimates.
