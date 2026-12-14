# PolyVerse 3D — FPS/TPS Arena & 3D Studio

A browser FPS/TPS arena and 3D model inspector built with **React 19**, **TypeScript**, and **three.js r187**.

Click the viewport to lock the cursor, then run, strafe, jump, mantle onto crates, and shoot patrol drones while collecting energy gems. Switch to **3D Studio** to inspect any rigged model, scrub its animation clips, tune materials, and try lighting presets.

---

## Quick start

```bash
npm ci          # install exactly what package-lock.json pins
npm run dev     # http://localhost:3000
```

| Script              | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `npm run dev`       | Vite dev server on `0.0.0.0:3000` (works behind a proxy/preview host) |
| `npm run build`     | Production build into `dist/`                                         |
| `npm run preview`   | Serve the built app on `0.0.0.0:3000`                                 |
| `npm run typecheck` | `tsc --noEmit` with `strict` enabled                                  |
| `npm test`          | Vitest suite (no browser or WebGL needed)                             |
| `npm run verify`    | typecheck + tests + build — use this before committing                |

**Requirements:** Node **20.19+**. Only `npm` is supported; there is no Bun/`bun.lock` setup.

If you clone with Git LFS, run `git lfs install` first — the binary assets in `public/models/` are tracked by LFS (see `.gitattributes`).

---

## Controls

| Input                               | Action                                             |
| ----------------------------------- | -------------------------------------------------- |
| Click viewport                      | Lock cursor (both FPS and TPS) · `Esc` to release  |
| `W` `A` `S` `D`                     | Move / strafe                                      |
| `Space`                             | Jump, or mantle when a climbable ledge is in reach |
| `W` / `C` at an amber-trimmed ledge | Climb (`ClimbLoop` → `ClimbMantle`)                |
| Left click / `F`                    | Fire (full-auto while held)                        |
| `R`                                 | Reload                                             |
| Right click / `Shift`               | Aim down sights                                    |
| `Ctrl`                              | Crouch                                             |
| `V`                                 | Toggle first-person / third-person                 |

---

## Architecture

```
src/
├── game/                  # Pure, unit-tested game logic (no WebGL)
│   ├── animationState.ts   # clip sets, clip decision, grip/IK weights, fade policy
│   ├── arena.ts            # crate/gem/drone layout, ledge search, collision
│   ├── gameStateTransitions.ts  # score/health/victory rules
│   └── weaponRig.ts        # AK47 viewmodel + TPS attachment geometry
├── components/
│   └── ThreeCanvas.tsx     # scene graph, render loop, input, IK solving
├── utils/
│   ├── modelLoader.ts      # FBX/GLB loading, clip normalization, disposal
│   ├── proceduralModels.ts # built-in robot/fighter models
│   └── audio.ts            # Web Audio synthesizer
└── types.ts                # shared types + initial game state
```

`ThreeCanvas` owns the scene and the animation loop; every decision that can be reasoned
about without a renderer lives in `src/game/` and is covered by tests.

### Why the animation code looks the way it does

The character rig and the rifle are two independent pieces that must agree every frame.
Three rules keep them from intersecting:

1. **One clip classifier.** `GRIPPING_CLIPS`, `UNARMED_CLIPS` and `WEAPON_MOUNTED_CLIPS` in
   `src/game/animationState.ts` are the only place a clip is classified. They are _measured_
   against the shipped clip JSON (finger pose vs. `Rifle Idle`) by
   `src/game/__tests__/fingerPose.test.ts`, so a re-exported animation set fails the build
   instead of clipping through the handguard in the browser.
2. **Clip yaw is normalized at load.** Mixamo clips start up to 59° apart in hip yaw.
   `retargetHipsYaw()` removes that difference once, so crossfades cannot sweep the torso and
   the hand-parented rifle through each other.
3. **The finger curl is idempotent and opt-in.** The rest pose is captured on load and restored
   before every curl, and the curl only runs for clips whose hands are authored open.

---

## Assets

The app fetches only these files at runtime:

| Runtime asset                       | Purpose                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `public/models/Running_part0-2.bin` | Rigged character mesh, materials, skeleton, `Running` clip                   |
| `public/models/AK47_part0-3.bin`    | AK-47 prop (measured 0.8995 × 0.2946 × 0.1102; the rig scales it to ~0.98 m) |
| `public/models/animations/*.json`   | 18 shared-skeleton clips (`AnimationClip.parse` format)                      |

Chunked `.bin` files are byte ranges of a single FBX, reassembled in
`src/utils/modelLoader.ts`. The upstream FBX sources are **not** committed — they are the
same data as the `.bin` chunks and only inflate clone size.

Node/camera/IK constants assume a character normalized to **2.4 m**; `TARGET_MODEL_HEIGHT`
in `modelLoader.ts` is the single knob for that.

### Adding an animation

1. Export the clip from Mixamo on the same skeleton.
2. Convert it to a `THREE.AnimationClip` JSON (the existing files show the shape).
3. Drop it in `public/models/animations/` and register it in `ANIMATION_CLIPS` (`src/App.tsx`).
4. If it carries a rifle, run `npm test` — the finger-pose classifier will tell you whether it
   needs to be added to `GRIPPING_CLIPS`.

---

## Testing

```bash
npm test            # 101 tests
npm run test:watch
```

No browser required: the suite reads the real clip JSON from `public/models/animations` and
covers the clip decision tree, grip/IK weights, one-shot restart policy, ledge search,
collision, support height, and every game-state transition (including the victory latch).

---

## Known limitations

- The `public/models/*.bin` chunks are raw FBX. Converting them to Draco-compressed GLB would
  cut the first load from ~88 MB to single-digit MB; the AK-47 alone is 1.39 M vertices.
- The arena is a fixed set of boxes; there is no physics engine and no navigation mesh.
- Mobile/touch input is not implemented.
