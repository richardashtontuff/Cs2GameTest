# PolyVerse 3D — Game Arena & Model Studio

A browser-based Three.js game and model inspector built with React, TypeScript, and Vite. The game combines an FPS/over-the-shoulder arena with a detailed, procedurally assembled forest lumber camp; Studio mode previews imported models, animation clips, materials, and lighting.

## Quick start

Requires Node.js 20.19+ and npm.

```bash
npm ci
npm run dev
```

Vite serves the app on `http://localhost:3000` (bound to `0.0.0.0`, including for hosted previews).

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Create the production build in `dist/` |
| `npm run preview` | Preview the production build |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm run lint` | Alias for the current TypeScript check |
| `npm run test:collision` | Run geometry-bound and Rapier collision tests |
| `npm run verify` | Run typecheck, collision tests, and production build |
| `npm run clean` | Remove generated build output |

The committed `package-lock.json` is the npm install lockfile. `bun.lock` is also present but is not used by the documented npm workflow. Automated checks currently cover collision-bound generation and Rapier collider ray queries; browser-level visual tests are not configured.

## Features

- FPS and third-person camera perspectives, pointer-lock controls, combat, reloads, climbing, targets, pickups, and game-state HUD.
- Low-poly lumber-camp blockout: primitive trees, vegetation, rocks, stumps, logs, roads, buildings, vehicles, and gameplay props.
- Studio mode with procedural sample models, model upload/import, animation playback, material overrides, lighting presets, and render diagnostics.
- Weather/time-of-day atmosphere, drifting leaf effects, and custom hybrid lighting/post-processing.

## Rendering and performance

`src/components/ThreeCanvas.tsx` owns the Three.js renderer, scene, game loop, model animation, input, and scene lifecycle. This project currently uses Three.js directly rather than React Three Fiber: the existing game loop and scene are tightly coupled to imperative animation, IK, input, and rendering code, so replacing the renderer wholesale would be a risky architectural rewrite.

The rendering stack already includes:

- **Rapier WASM** via `@dimforge/rapier3d-compat` for character movement and collision.
- **pmndrs `postprocessing`** and **N8AO** for a merged HDR effects chain, ambient occlusion, bloom, SMAA, tone mapping, and subtle vignette.
- **Custom GLSL** for screen-space GI/reflections, volumetric light, temporal denoising, and progressive path-style lighting.
- **Instanced meshes**, `three-mesh-bvh`, and `three-custom-shader-material` for batched foliage, accelerated spatial queries, and animated PBR materials.
- Quality tiers that reduce render scale and sample counts on constrained hardware.

Hybrid lighting is the default because it gives the most consistent image and performance. “Path Traced” remains an optional lightweight progressive approximation: it combines screen-space scene data with nearby geometry-derived box proxies for bounce and shadow rays. It is **not** a full triangle-accurate path tracer and may look worse on some scenes.

## Collision bounds

Static lumber-camp solids receive an oriented box collider derived from each mesh's local geometry bounds and complete world transform. Tagged instanced solids (tree trunks, logs, stumps, and scattered stones) receive one box per instance. This avoids giant group-level blockers and keeps rotated parts aligned to their visuals. The continuous Rapier floor covers the rendered ground plane; ground decals, roads, water, foliage, and other non-solid visual layers are excluded. The gameplay crates retain bounds derived from the same dimensions used to build their meshes. Run `npm run test:collision` for transform/instance and Rapier ray-query checks.

## Primitive blockout

Camp and gameplay meshes are reduced to low-poly boxes, spheres, cylinders, cones, planes, and circles. Each mesh gets typed `userData.kind` and `userData.primitiveKind` tags, a flat category color, and a three-mesh-bvh tree for accelerated ray queries. Physics boxes are derived after simplification, so they bound the rendered primitives. The imported character and AK models are deliberately left as-is. Append `?bounds=1` to show Three.js `BoxHelper` overlays while inspecting the world.

In the app, open **3D Studio** from the top navigation to use the in-scene collision editor. It opens by default and displays a selectable wireframe for every solid camp collision bound; terrain, foliage, and other non-colliding decoration are intentionally omitted. Click a box, then use Translate / Rotate / Scale to edit it; changes persist in local storage and update Rapier colliders. The **Collision Editor** button toggles the overlays. Add `?editBounds=0` to start with the editor hidden.

## Project layout

```text
src/
├── App.tsx
├── components/       # HUD, navigation, model inspector, and Three.js game canvas
├── store/            # Zustand engine settings and diagnostics
├── utils/            # Model loading, procedural demo models, and audio
└── world/            # Lumber camp, forest, vegetation, physics, materials, atmosphere,
                      # water, textures, and custom lighting pipeline
public/
├── models/           # Chunked character/AK-47 FBX data and animation JSON
├── textures/         # PBR texture maps for camp surfaces
└── decoders/         # Draco and Basis transcoder assets
```

The character rig and weapon assets are loaded from `public/models/`; the camp world is generated in code. See [`TEXTURE_REQUIREMENTS.md`](TEXTURE_REQUIREMENTS.md) for the naming, format, and resolution conventions for adding authored surface textures.

## Known limitations

- The character and AK-47 are shipped as chunked raw FBX data and make the initial download large; optimized GLB/KTX2 assets would substantially reduce load and GPU-memory costs.
- The custom path-style mode traces simplified proxy geometry, not the complete rendered scene.
- Physics and gameplay collision are intentionally simpler than a full rigid-body simulation/navigation system.
- Mobile/touch controls are not implemented.
