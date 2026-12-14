import * as THREE from 'three';

/**
 * Hand-authored overrides for geometry-derived collision bounding boxes.
 *
 * The collision system is intentionally simple: every collider is an oriented box
 * (center + half-extents + Y rotation) derived from mesh bounds in
 * `buildCampCollisionBounds`. This module lets a designer edit those boxes directly
 * in the 3D viewer (Studio mode) without touching the source geometry. Overrides are
 * keyed by the same stable `source` path that appears on generated bounds, so they
 * survive world rebuilds and persist across reloads via localStorage.
 */

export interface BoundsOverride {
  center: [number, number, number];
  halfExtents: [number, number, number];
  /** Yaw (radians) of the box orientation; matches the quaternion-free editor gizmo. */
  rotationY: number;
}

const STORAGE_KEY = 'polyverse.bounds-overrides.v1';

const parseRotationY = (rotation: THREE.Quaternion): number => {
  // Extract yaw from an arbitrary quaternion so auto-derived boxes round-trip cleanly.
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(rotation);
  return Math.atan2(forward.x, forward.z);
};

class BoundingBoxOverrideStore {
  private overrides = new Map<string, BoundsOverride>();
  private listeners = new Set<() => void>();
  private storageAvailable = false;

  constructor() {
    this.load();
  }

  private load(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      this.storageAvailable = true;
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, Partial<BoundsOverride>>;
      for (const [key, value] of Object.entries(parsed)) {
        const override = this.sanitize(value);
        if (override) this.overrides.set(key, override);
      }
    } catch {
      this.storageAvailable = false;
    }
  }

  private sanitize(value: Partial<BoundsOverride> | undefined): BoundsOverride | null {
    if (!value || !Array.isArray(value.center) || !Array.isArray(value.halfExtents)) return null;
    const [cx, cy, cz] = value.center;
    const [hx, hy, hz] = value.halfExtents;
    const numbers = [cx, cy, cz, hx, hy, hz, value.rotationY ?? 0];
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if (hx <= 0 || hy <= 0 || hz <= 0) return null;
    return {
      center: [cx, cy, cz],
      halfExtents: [hx, hy, hz],
      rotationY: value.rotationY ?? 0,
    };
  }

  private persist(): void {
    if (!this.storageAvailable) return;
    try {
      const record: Record<string, BoundsOverride> = {};
      for (const [key, value] of this.overrides) record[key] = value;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch {
      // Storage full/blocked — in-memory overrides still apply for this session.
    }
  }

  public get(source: string): BoundsOverride | undefined {
    return this.overrides.get(source);
  }

  public has(source: string): boolean {
    return this.overrides.has(source);
  }

  public set(source: string, override: BoundsOverride): void {
    const sanitized = this.sanitize(override);
    if (!sanitized) return;
    this.overrides.set(source, sanitized);
    this.persist();
    this.emit();
  }

  public setFromBox(
    source: string,
    center: THREE.Vector3,
    halfExtents: THREE.Vector3,
    rotation: THREE.Quaternion
  ): void {
    this.set(source, {
      center: [center.x, center.y, center.z],
      halfExtents: [Math.max(halfExtents.x, 1e-4), Math.max(halfExtents.y, 1e-4), Math.max(halfExtents.z, 1e-4)],
      rotationY: parseRotationY(rotation),
    });
  }

  public clear(source: string): void {
    if (!this.overrides.delete(source)) return;
    this.persist();
    this.emit();
  }

  public clearAll(): void {
    if (this.overrides.size === 0) return;
    this.overrides.clear();
    this.persist();
    this.emit();
  }

  public count(): number {
    return this.overrides.size;
  }

  public entries(): Array<[string, BoundsOverride]> {
    return [...this.overrides.entries()];
  }

  /**
   * Build a human-readable "save log" of every bounding box: one line per bound with
   * center, full dimensions (width × height × depth), yaw, and whether the box is a
   * hand-edited override or still geometry-derived. Also logs to the console and copies
   * the report to the clipboard when available. Returns the report text.
   */
  public writeSaveLog(
    bounds: ReadonlyArray<{ source: string; center: THREE.Vector3; halfExtents: THREE.Vector3; rotation: THREE.Quaternion }>
  ): string {
    const fmt = (n: number) => n.toFixed(3);
    const lines: string[] = [
      `[BoundingBoxes] save log — ${new Date().toISOString()} (${bounds.length} boxes, ${this.overrides.size} overridden)`,
    ];
    for (const bound of bounds) {
      const override = this.overrides.get(bound.source);
      const center = override ? override.center : [bound.center.x, bound.center.y, bound.center.z];
      const half = override ? override.halfExtents : [bound.halfExtents.x, bound.halfExtents.y, bound.halfExtents.z];
      const rotationY = override ? override.rotationY : parseRotationY(bound.rotation);
      const dims = `${fmt(half[0] * 2)} × ${fmt(half[1] * 2)} × ${fmt(half[2] * 2)} m`;
      lines.push(
        `  - ${bound.source}: center (${fmt(center[0])}, ${fmt(center[1])}, ${fmt(center[2])})` +
          ` | size ${dims} | yaw ${fmt(rotationY)} rad${override ? ' | OVERRIDDEN' : ''}`
      );
    }
    const report = lines.join('\n');
    console.log(report);
    try {
      void navigator.clipboard?.writeText(report);
    } catch {
      // Clipboard unavailable (permissions/insecure context) — console log still emitted.
    }
    return report;
  }

  /** Apply stored overrides to freshly derived bounds (mutates and returns the array). */
  public apply<T extends { source: string; center: THREE.Vector3; halfExtents: THREE.Vector3; rotation: THREE.Quaternion }>(
    bounds: T[]
  ): T[] {
    if (this.overrides.size === 0) return bounds;
    for (const bound of bounds) {
      const override = this.overrides.get(bound.source);
      if (!override) continue;
      bound.center.set(override.center[0], override.center[1], override.center[2]);
      bound.halfExtents.set(override.halfExtents[0], override.halfExtents[1], override.halfExtents[2]);
      bound.rotation.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, override.rotationY);
    }
    return bounds;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.unsubscribe(listener);
  }

  public unsubscribe(listener: () => void): void {
    this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Singleton shared by the physics pipeline and the Studio bounding-box editor. */
export const boundingBoxOverrides = new BoundingBoxOverrideStore();
