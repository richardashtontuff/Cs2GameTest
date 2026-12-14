import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CampCollisionBounds } from './LumberCamp';
import { boundingBoxOverrides } from './BoundingBoxOverrides';

/**
 * In-viewer bounding-box editor used by Studio mode (the 3D viewer) only — it is never
 * active during gameplay. Every collision box reported by `buildCampCollisionBounds`
 * gets a matching wireframe proxy that can be selected and manipulated with a transform
 * gizmo; edits are written to the shared `boundingBoxOverrides` store, which feeds both
 * the Rapier collider rebuild and the visual overlay.
 */

// Keep proxies on Three.js' default camera layer so their wireframes render without
// changing the shared camera mask. The raycaster only tests the proxy list below.
const SELECTABLE_LAYERS = 0;
const COLOR_DEFAULT = 0x22d3ee;
const COLOR_SELECTED = 0xf59e0b;
const COLOR_OVERRIDDEN = 0xa3e635;

export class BoundingBoxEditor {
  public readonly group = new THREE.Group();
  private readonly proxies = new Map<string, THREE.Mesh>();
  private readonly materials: Record<number, THREE.MeshBasicMaterial> = {};
  private readonly transformControls: TransformControls;
  private selected: CampCollisionBounds | null = null;
  private bounds: CampCollisionBounds[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly camera: THREE.Camera;
  private dragging = false;
  private readonly onOverrideChanged = () => this.refreshProxies();

  public get isDragging(): boolean {
    return this.dragging;
  }

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    domElement: HTMLElement,
    private readonly orbitControls: OrbitControls,
    private readonly onBoundsEdited: () => void
  ) {
    this.camera = camera;
    this.group.name = 'bounds-editor';
    this.group.userData.collisionExclude = true;
    scene.add(this.group);

    for (const color of [COLOR_DEFAULT, COLOR_SELECTED, COLOR_OVERRIDDEN]) {
      this.materials[color] = new THREE.MeshBasicMaterial({
        color,
        wireframe: true,
        transparent: true,
        opacity: color === COLOR_DEFAULT ? 0.82 : 1,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
    }

    this.transformControls = new TransformControls(camera, domElement);
    this.transformControls.setTranslationSnap(0.1);
    this.transformControls.setScaleSnap(0.1);
    this.transformControls.setSize(0.75);
    // In current three versions TransformControls is a Controls subclass; its visual
    // gizmo is a separate Object3D exposed via getHelper().
    const helper = this.transformControls.getHelper();
    helper.userData.collisionExclude = true;
    scene.add(helper);
    this.transformControls.addEventListener('dragging-changed', (event) => {
      this.dragging = Boolean(event.value);
      this.orbitControls.enabled = !this.dragging;
    });
    this.transformControls.addEventListener('objectChange', () => this.commitSelection());

    domElement.addEventListener('pointerdown', this.handlePointerDown);
    boundingBoxOverrides.subscribe(this.onOverrideChanged);
  }

  /** Replace the set of editable boxes (called after each world/collision rebuild). */
  public setBounds(bounds: CampCollisionBounds[]): void {
    this.bounds = bounds;
    this.refreshProxies();
    if (this.selected && !bounds.some((b) => b.source === this.selected?.source)) {
      this.select(null);
    }
  }

  public getSelectedSource(): string | null {
    return this.selected?.source ?? null;
  }

  public select(source: string | null): void {
    const next = source ? this.bounds.find((b) => b.source === source) ?? null : null;
    this.selected = next;
    if (next) {
      const proxy = this.proxies.get(next.source);
      if (proxy) this.transformControls.attach(proxy);
    } else {
      this.transformControls.detach();
    }
    this.paintProxies();
  }

  public setMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.transformControls.setMode(mode);
  }

  /** Reset the selected box (or every box when no selection) to geometry-derived values. */
  public resetSelection(): void {
    if (this.selected) {
      boundingBoxOverrides.clear(this.selected.source);
    } else {
      boundingBoxOverrides.clearAll();
    }
  }

  /**
   * Emit the "save log": console output (and clipboard copy) listing the dimensions of
   * every bounding box currently under edit, with overrides reflected in the numbers.
   */
  public writeSaveLog(): string {
    return boundingBoxOverrides.writeSaveLog(this.bounds);
  }

  public dispose(): void {
    this.dragging = false;
    this.orbitControls.enabled = true;
    boundingBoxOverrides.unsubscribe(this.onOverrideChanged);
    this.transformControls.detach();
    const helper = this.transformControls.getHelper();
    if (helper.parent) helper.parent.remove(helper);
    this.transformControls.dispose();
    for (const mesh of this.proxies.values()) this.group.remove(mesh);
    this.proxies.clear();
    Object.values(this.materials).forEach((material) => material.dispose());
  }

  private refreshProxies(): void {
    // Keep one wireframe proxy per bound; reuse meshes so the gizmo stays attached.
    const seen = new Set<string>();
    for (const bound of this.bounds) {
      seen.add(bound.source);
      const override = boundingBoxOverrides.get(bound.source);
      const size = new THREE.Vector3(
        Math.max(bound.halfExtents.x, 1e-4) * 2,
        Math.max(bound.halfExtents.y, 1e-4) * 2,
        Math.max(bound.halfExtents.z, 1e-4) * 2
      );
      let proxy = this.proxies.get(bound.source);
      if (!proxy) {
        proxy = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.materials[COLOR_DEFAULT]);
        proxy.name = `bounds-proxy:${bound.source}`;
        proxy.layers.set(SELECTABLE_LAYERS);
        proxy.renderOrder = 999;
        proxy.userData.collisionExclude = true;
        this.group.add(proxy);
        this.proxies.set(bound.source, proxy);
      }
      proxy.scale.copy(size);
      proxy.position.copy(bound.center);
      proxy.quaternion.copy(bound.rotation);
      if (override) {
        proxy.position.set(...override.center);
        proxy.scale.set(override.halfExtents[0] * 2, override.halfExtents[1] * 2, override.halfExtents[2] * 2);
        proxy.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, override.rotationY);
      }
    }
    for (const [source, proxy] of this.proxies) {
      if (seen.has(source)) continue;
      if (this.selected?.source === source) this.select(null);
      this.group.remove(proxy);
      proxy.geometry.dispose();
      this.proxies.delete(source);
    }
    this.paintProxies();
  }

  private paintProxies(): void {
    for (const [source, proxy] of this.proxies) {
      const color =
        this.selected?.source === source
          ? COLOR_SELECTED
          : boundingBoxOverrides.has(source)
            ? COLOR_OVERRIDDEN
            : COLOR_DEFAULT;
      proxy.material = this.materials[color];
    }
  }

  private commitSelection(): void {
    const selected = this.selected;
    const proxy = selected ? this.proxies.get(selected.source) : undefined;
    if (!selected || !proxy) return;
    const half = new THREE.Vector3(proxy.scale.x * 0.5, proxy.scale.y * 0.5, proxy.scale.z * 0.5);
    boundingBoxOverrides.setFromBox(selected.source, proxy.position, half, proxy.quaternion);
    this.paintProxies();
    this.onBoundsEdited();
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.layers.set(SELECTABLE_LAYERS);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects([...this.proxies.values()], false);
    const hit = hits[0]?.object;
    if (!hit) return;
    const source = hit.name.replace(/^bounds-proxy:/, '');
    this.select(source);
  };
}
