import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { SymbolInfo } from '../../../shared/types';
import type { Model } from '../lib/model';
import type { ModeEncoding } from '../lib/colors';
import { CYCLE, INCOMING, OUTGOING, STATUS, hexToRgb, layerColor } from '../lib/colors';
import type { Mode, Selection, ViewSettings } from '../types';
import type { LayoutOutput } from './layout.worker';

export type Hit =
  | { kind: 'file'; id: number }
  | { kind: 'folder'; id: number }
  | { kind: 'group'; index: number }
  | { kind: 'symbol'; index: number }
  | { kind: 'edge'; source: number; target: number };

export interface EngineEvents {
  hover: (hit: Hit | null, x: number, y: number) => void;
  click: (hit: Hit | null, e: { shift: boolean; meta: boolean }) => void;
  dblclick: (hit: Hit | null) => void;
  camera: () => void;
  lod: (clustered: boolean) => void;
}

const BG = '#141619';
const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const linRgb = (hex: string): [number, number, number] => hexToRgb(hex).map(toLin) as [number, number, number];
const BG_LIN = linRgb(BG);
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const CLUSTER_MIN_FILES = 6000;
const MAX_BULK_EDGES = 40000;
/** Above this many imports the architecture view draws one arc per (layer, module) pair instead of one per file pair. */
const ARCH_FILE_EDGES = 2500;

/** Whether bulk import arcs are drawn per group pair rather than per file pair. */
export function edgesAggregated(mode: Mode, edgeCount: number): boolean {
  return edgeCount > MAX_BULK_EDGES || (mode === 'architecture' && edgeCount > ARCH_FILE_EDGES);
}

interface Anim {
  start: number;
  dur: number;
  step: (t: number) => void;
  done?: () => void;
}

interface LabelCandidate {
  x: number;
  y: number;
  z: number;
  r: number;
  text: string;
  sub?: string;
  kind: 'folder' | 'band' | 'group' | 'file';
  priority: number;
}

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private container: HTMLElement;
  private labelLayer: HTMLElement;
  private events: EngineEvents;
  private model: Model | null = null;
  private layout: LayoutOutput | null = null;
  private mode: Mode = 'structure';
  private enc: ModeEncoding | null = null;
  private settings: ViewSettings;
  private selection: Selection = null;
  private hover: Hit | null = null;
  private matches: Uint8Array | null = null;
  private hideNonMatching = false;
  private related: Uint8Array | null = null;
  private needsRender = true;
  private raf = 0;
  private anims: Anim[] = [];
  private disposed = false;
  private resizeObs: ResizeObserver;
  private unit = 4;
  private level = 1.8;
  private extent = 100;

  // Per-file geometry state (current, animated) and targets.
  private n = 0;
  private px = new Float32Array(0);
  private pz = new Float32Array(0);
  private pr = new Float32Array(0);
  private pb = new Float32Array(0);
  private ph = new Float32Array(0);
  private hidden = new Uint8Array(0);
  private baseColors = new Float32Array(0);

  private fileMesh: THREE.InstancedMesh | null = null;
  private folderMesh: THREE.InstancedMesh | null = null;
  private groupMesh: THREE.InstancedMesh | null = null;
  private bandMesh: THREE.InstancedMesh | null = null;
  private clusterMesh: THREE.InstancedMesh | null = null;
  private clusterFolders: number[] = [];
  private clusterIds: number[][] = [];
  private clustered = false;
  private edgeLines: THREE.LineSegments | null = null;
  private highlightLines: LineSegments2 | null = null;
  private highlightEdges: { source: number; target: number; pts: THREE.Vector3[] }[] = [];
  private moduleLines: THREE.LineSegments | null = null;
  private hotspotRings: THREE.LineSegments | null = null;
  private selOutline: THREE.LineSegments;
  private hoverOutline: THREE.LineSegments;
  private folderRing: THREE.LineLoop;
  private glassBox: THREE.Mesh;
  private symbolMesh: THREE.InstancedMesh | null = null;
  private symbolFile: number | null = null;
  private symbols: SymbolInfo[] = [];
  private ground: THREE.Mesh;
  private grid: THREE.GridHelper | null = null;
  private keyLight: THREE.DirectionalLight;
  private labelEls: HTMLDivElement[] = [];
  private labelCandidates: LabelCandidate[] = [];
  private lastLabelUpdate = 0;
  private pointer = { x: 0, y: 0, down: false, downX: 0, downY: 0, downT: 0, moved: false, inside: false };
  private pickPending = false;
  private edgeMaterial: THREE.LineBasicMaterial;
  private lineMaterials: LineMaterial[] = [];
  /** Shadow casters changed (matrices, visibility): refresh the shadow map on the next frame. */
  private shadowDirty = true;
  /** Adaptive quality: render at reduced resolution while the camera moves if frames are slow. */
  private basePixelRatio = 1;
  private lowRes = false;
  private slowFrames = 0;
  private lastFrameT = 0;

  constructor(container: HTMLElement, labelLayer: HTMLElement, events: EngineEvents, settings: ViewSettings) {
    this.container = container;
    this.labelLayer = labelLayer;
    this.events = events;
    this.settings = settings;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.basePixelRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.renderer.setClearColor(BG);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // The light and the buildings are static while the camera moves: re-render the shadow map only when geometry changes.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.domElement.className = 'scene-canvas';
    this.renderer.domElement.tabIndex = 0;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 10000);
    this.camera.position.set(0, 120, 140);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.screenSpacePanning = false;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.zoomToCursor = true;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.keys = { LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' };
    this.controls.listenToKeyEvents(this.renderer.domElement);
    this.controls.addEventListener('change', () => {
      this.requestRender();
      this.events.camera();
    });

    this.scene.fog = new THREE.Fog(BG, 1000, 5000);
    const hemi = new THREE.HemisphereLight('#dfe7f2', '#1b1d21', 1.15);
    this.scene.add(hemi);
    this.scene.add(new THREE.AmbientLight('#ffffff', 0.25));
    this.keyLight = new THREE.DirectionalLight('#ffffff', 1.55);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.6;
    this.scene.add(this.keyLight, this.keyLight.target);
    const fill = new THREE.DirectionalLight('#9fb4d0', 0.35);
    fill.position.set(-1, 0.6, -1);
    this.scene.add(fill);

    this.ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshStandardMaterial({ color: '#17191d', roughness: 1, metalness: 0 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    const boxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
    this.selOutline = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false }));
    this.selOutline.renderOrder = 10;
    this.selOutline.visible = false;
    this.hoverOutline = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: '#cfd6df', transparent: true, opacity: 0.6, depthTest: false }));
    this.hoverOutline.renderOrder = 9;
    this.hoverOutline.visible = false;
    const ring = new THREE.BufferGeometry().setFromPoints(Array.from({ length: 129 }, (_, i) => new THREE.Vector3(Math.cos((i / 128) * Math.PI * 2), 0, Math.sin((i / 128) * Math.PI * 2))));
    this.folderRing = new THREE.LineLoop(ring, new THREE.LineBasicMaterial({ color: '#6aabf1', transparent: true, opacity: 0.95, depthTest: false }));
    this.folderRing.renderOrder = 10;
    this.folderRing.visible = false;
    this.glassBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: '#cfd6df', transparent: true, opacity: 0.16, depthWrite: false, roughness: 0.3 }));
    this.glassBox.visible = false;
    this.glassBox.renderOrder = 5;
    this.scene.add(this.selOutline, this.hoverOutline, this.folderRing, this.glassBox);

    this.edgeMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('dblclick', this.onDblClick);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.requestRender();
  }

  /* ------------------------------------------------------------------ data ------------------------------------------------------------------ */

  setData(model: Model, layout: LayoutOutput, mode: Mode, enc: ModeEncoding) {
    this.shadowDirty = true;
    this.clearData();
    this.model = model;
    this.layout = layout;
    this.mode = mode;
    this.enc = enc;
    this.n = model.files.length;
    this.unit = Math.max(1, layout.unit);
    this.level = this.unit * 0.42;
    this.extent = Math.max(layout.structure.extent, layout.architecture.extent, this.unit * 4);
    const n = this.n;
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.pr = new Float32Array(n);
    this.pb = new Float32Array(n);
    this.ph = new Float32Array(n);
    this.hidden = new Uint8Array(n);

    this.buildFileMesh();
    this.buildFolderMesh();
    this.buildArchitectureMeshes();
    this.buildCluster();
    this.applyTargets(false);
    this.updateColors();
    this.updateEnvironment();
    this.rebuildEdges();
    this.updateSelectionVisuals();
    this.buildLabelCandidates();
    this.resetCamera(false);
    this.requestRender();
  }

  private clearData() {
    const drop = (o: THREE.Object3D | null) => {
      if (!o) return;
      this.scene.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat && mat !== this.edgeMaterial) mat.dispose();
    };
    for (const o of [this.fileMesh, this.folderMesh, this.groupMesh, this.bandMesh, this.clusterMesh, this.edgeLines, this.highlightLines, this.moduleLines, this.hotspotRings, this.symbolMesh]) drop(o);
    this.fileMesh = this.folderMesh = this.groupMesh = this.bandMesh = this.clusterMesh = null;
    this.edgeLines = this.moduleLines = this.hotspotRings = null;
    this.highlightLines = null;
    this.symbolMesh = null;
    this.symbolFile = null;
    this.lineMaterials = [];
    this.anims = [];
  }

  private buildFileMesh() {
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.02 });
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, this.n));
    mesh.count = this.n;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, this.n) * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.fileMesh = mesh;
    this.scene.add(mesh);
  }

  private buildFolderMesh() {
    const { structure } = this.layout!;
    const folders = this.model!.scene.folders;
    const geo = new THREE.CylinderGeometry(1, 1, 1, 72, 1).translate(0, -0.5, 0);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 }), Math.max(1, folders.length));
    mesh.count = folders.length;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, folders.length) * 3), 3);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4();
    const thick = this.level * 0.92;
    for (let i = 0; i < folders.length; i++) {
      const top = structure.folderLevel[i] * this.level;
      const r = structure.folderR[i];
      m.makeScale(r, thick, r).setPosition(structure.folderX[i], top, structure.folderZ[i]);
      mesh.setMatrixAt(i, m);
    }
    this.folderMesh = mesh;
    this.scene.add(mesh);
    this.updateFolderColors();
  }

  private folderBase(depth: number): [number, number, number] {
    const v = Math.min(0.2, 0.115 + depth * 0.018);
    return [toLin(v), toLin(v + 0.006), toLin(v + 0.016)];
  }

  private updateFolderColors() {
    if (!this.folderMesh || !this.model) return;
    const folders = this.model.scene.folders;
    const arr = this.folderMesh.instanceColor!.array as Float32Array;
    const sel = this.selection?.kind === 'folder' ? this.selection.id : null;
    const hov = this.hover?.kind === 'folder' ? this.hover.id : null;
    const accent = linRgb('#21406a');
    for (let i = 0; i < folders.length; i++) {
      let c = this.folderBase(folders[i].depth);
      if (i === sel) c = accent;
      else if (i === hov) c = c.map((x) => x * 1.5) as [number, number, number];
      arr[i * 3] = c[0];
      arr[i * 3 + 1] = c[1];
      arr[i * 3 + 2] = c[2];
    }
    this.folderMesh.instanceColor!.needsUpdate = true;
  }

  private buildArchitectureMeshes() {
    const a = this.layout!.architecture;
    const discGeo = new THREE.CylinderGeometry(1, 1, 1, 64, 1).translate(0, -0.5, 0);
    const groups = new THREE.InstancedMesh(discGeo, new THREE.MeshStandardMaterial({ roughness: 0.95 }), Math.max(1, a.groups.length));
    groups.count = a.groups.length;
    groups.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, a.groups.length) * 3), 3);
    groups.receiveShadow = true;
    groups.frustumCulled = false;
    const m = new THREE.Matrix4();
    a.groups.forEach((g, i) => {
      m.makeScale(g.r, this.level, g.r).setPosition(g.x, this.level, g.z);
      groups.setMatrixAt(i, m);
      const base = this.folderBase(2);
      groups.setColorAt(i, new THREE.Color(base[0], base[1], base[2]));
    });
    const bandGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, -0.5, 0);
    const bands = new THREE.InstancedMesh(bandGeo, new THREE.MeshStandardMaterial({ roughness: 1 }), Math.max(1, a.bands.length));
    bands.count = a.bands.length;
    bands.receiveShadow = true;
    bands.frustumCulled = false;
    a.bands.forEach((b, i) => {
      m.makeScale(b.x1 - b.x0, this.level * 0.6, b.z1 - b.z0).setPosition((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
      bands.setMatrixAt(i, m);
      // A faint tint of the layer's identity colour so bands stay distinguishable without labels.
      const lc = linRgb(layerColor(b.layer));
      const base = this.folderBase(0);
      bands.setColorAt(i, new THREE.Color(base[0] * 0.85 + lc[0] * 0.05, base[1] * 0.85 + lc[1] * 0.05, base[2] * 0.85 + lc[2] * 0.05));
    });
    groups.visible = bands.visible = false;
    this.groupMesh = groups;
    this.bandMesh = bands;
    this.scene.add(groups, bands);
  }

  /** Level-of-detail: when the whole of a large repository is in view, each folder area is drawn as one block. */
  private buildCluster() {
    this.clusterFolders = [];
    this.clusterIds = [];
    if (this.n < CLUSTER_MIN_FILES) return;
    const folders = this.model!.scene.folders;
    // Choose the deepest folder level that keeps the number of blocks manageable.
    const pick = (d: number) => folders.filter((f) => f.depth === d || (f.depth < d && f.files.length > 0));
    let depth = 1;
    for (let d = 1; d < 14; d++) {
      if (pick(d).length > 2500) break;
      depth = d;
    }
    for (const f of pick(depth)) {
      this.clusterFolders.push(f.id);
      // Folders at the cluster depth represent their whole subtree; shallower folders only their direct files.
      this.clusterIds.push(f.depth === depth ? this.model!.subtreeFiles(f.id) : f.files);
    }
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.8 }), Math.max(1, this.clusterFolders.length));
    mesh.count = this.clusterFolders.length;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, this.clusterFolders.length) * 3), 3);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.clusterMesh = mesh;
    this.scene.add(mesh);
  }

  private updateCluster() {
    const mesh = this.clusterMesh;
    if (!mesh || !this.model || !this.enc) return;
    const m = new THREE.Matrix4();
    const colors = mesh.instanceColor!.array as Float32Array;
    const files = this.model.files;
    const weight = new Map<number, number>();
    for (let ci = 0; ci < this.clusterIds.length; ci++) {
      const ids = this.clusterIds[ci];
      let maxH = 0;
      let best = -1;
      let bestScore = -Infinity;
      let cx = 0;
      let cz = 0;
      let area = 0;
      let base = Infinity;
      weight.clear();
      for (const id of ids) {
        if (this.hidden[id]) continue;
        const a = this.pr[id] * this.pr[id];
        cx += this.px[id] * a;
        cz += this.pz[id] * a;
        area += a;
        base = Math.min(base, this.pb[id]);
        maxH = Math.max(maxH, this.ph[id]);
        const p = this.enc.priority?.[id];
        let score: number;
        if (p != null) score = p;
        else {
          // Majority colour by lines (identity modes): key on the quantised colour.
          const key = Math.round(this.baseColors[id * 3] * 255) * 65536 + Math.round(this.baseColors[id * 3 + 1] * 255) * 256 + Math.round(this.baseColors[id * 3 + 2] * 255);
          score = (weight.get(key) ?? 0) + Math.max(1, files[id].lines.total);
          weight.set(key, score);
        }
        if (score > bestScore) {
          bestScore = score;
          best = id;
        }
      }
      if (best < 0 || area === 0) m.makeScale(0, 0, 0);
      else {
        const side = Math.sqrt(area) * 1.25;
        m.makeScale(side, Math.max(this.level, maxH), side).setPosition(cx / area, base, cz / area);
      }
      mesh.setMatrixAt(ci, m);
      const src = Math.max(0, best);
      const dim = !!this.matches && best >= 0 && !this.matches[best];
      for (let k = 0; k < 3; k++) colors[ci * 3 + k] = dim ? this.baseColors[src * 3 + k] * 0.25 + BG_LIN[k] * 0.75 : this.baseColors[src * 3 + k];
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
    this.shadowDirty = true;
  }

  private setClustered(on: boolean) {
    this.shadowDirty = true;
    if (!this.clusterMesh || this.mode === 'architecture') on = false;
    if (on === this.clustered) return;
    this.clustered = on;
    if (on) this.updateCluster();
    if (this.clusterMesh) this.clusterMesh.visible = on;
    if (this.fileMesh) this.fileMesh.visible = !on;
    this.updateEdgeVisibility();
    this.events.lod(on);
  }

  /* --------------------------------------------------------------- modes & state --------------------------------------------------------------- */

  setMode(mode: Mode, enc: ModeEncoding, animate = true) {
    this.shadowDirty = true;
    const layoutChanged = (mode === 'architecture') !== (this.mode === 'architecture');
    this.mode = mode;
    this.enc = enc;
    this.updateColors();
    this.applyTargets(animate && this.settings.animate, () => {
      this.rebuildEdges();
      this.updateSelectionVisuals();
      this.buildLabelCandidates();
      if (layoutChanged) this.resetCamera(true);
    });
    this.updateEnvironment();
    this.buildHotspotRings();
    if (layoutChanged) {
      this.setClustered(false);
      this.buildLabelCandidates();
    } else if (this.clustered) this.updateCluster();
    this.requestRender();
  }

  setSettings(s: ViewSettings) {
    this.shadowDirty = true;
    const prev = this.settings;
    this.settings = s;
    this.renderer.shadowMap.enabled = s.shadows && this.n < 30000;
    this.keyLight.castShadow = this.renderer.shadowMap.enabled;
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m && 'needsUpdate' in m) m.needsUpdate = true;
    });
    if (!s.labels) this.labelEls.forEach((e) => (e.style.display = 'none'));
    if (prev.edges !== s.edges || prev.edgeOpacity !== s.edgeOpacity) this.rebuildEdges();
    if (prev.symbols !== s.symbols) this.updateSymbols();
    this.lastLabelUpdate = 0;
    this.requestRender();
  }

  setMatches(mask: Uint8Array | null, hide: boolean) {
    this.shadowDirty = true;
    this.matches = mask;
    this.hideNonMatching = hide && !!mask;
    const changedHidden = this.refreshHidden();
    this.updateColors();
    if (changedHidden) this.writeMatrices();
    this.rebuildEdges();
    if (this.clustered) this.updateCluster();
    this.requestRender();
  }

  private refreshHidden(): boolean {
    let changed = false;
    for (let i = 0; i < this.n; i++) {
      const h = this.hideNonMatching && this.matches && !this.matches[i] ? 1 : 0;
      if (this.hidden[i] !== h) {
        this.hidden[i] = h;
        changed = true;
      }
    }
    return changed;
  }

  setSelection(sel: Selection) {
    this.shadowDirty = true;
    this.selection = sel;
    this.related = null;
    if (sel && this.model) {
      const rel = new Uint8Array(this.n);
      if (sel.kind === 'file') {
        rel[sel.id] = 1;
        for (const ei of this.model.incoming[sel.id]) rel[this.model.scene.edges[ei].source] = 1;
        for (const ei of this.model.outgoing[sel.id]) rel[this.model.scene.edges[ei].target] = 1;
      } else if (sel.kind === 'folder') {
        for (const id of this.model.subtreeFiles(sel.id)) rel[id] = 1;
      } else if (sel.kind === 'edge') {
        rel[sel.source] = rel[sel.target] = 1;
      }
      this.related = rel;
    }
    if (!sel || sel.kind !== 'file' || sel.id !== this.symbolFile) this.setSymbols(null, []);
    this.updateColors();
    this.updateFolderColors();
    this.rebuildEdges();
    this.updateSelectionVisuals();
    this.requestRender();
  }

  setSymbols(file: number | null, symbols: SymbolInfo[]) {
    this.shadowDirty = true;
    this.symbolFile = file;
    this.symbols = symbols;
    this.updateSymbols();
  }

  /* ----------------------------------------------------------------- geometry ----------------------------------------------------------------- */

  private heightOf(h: number) {
    return this.unit * (0.35 + 5.6 * h);
  }

  private applyTargets(animate: boolean, done?: () => void) {
    if (!this.layout || !this.enc || !this.model) return;
    const n = this.n;
    const arch = this.mode === 'architecture';
    const L = arch ? this.layout.architecture : this.layout.structure;
    const tx = L.fileX;
    const tz = L.fileZ;
    const tr = L.fileR;
    const tb = new Float32Array(n);
    const th = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      tb[i] = arch ? this.level : this.layout.structure.fileLevel[i] * this.level;
      th[i] = this.heightOf(this.enc.heights[i]);
    }
    if (this.folderMesh) this.folderMesh.visible = !arch;
    if (this.groupMesh) this.groupMesh.visible = arch;
    if (this.bandMesh) this.bandMesh.visible = arch;
    if (!animate) {
      this.px.set(tx);
      this.pz.set(tz);
      this.pr.set(tr);
      this.pb.set(tb);
      this.ph.set(th);
      this.writeMatrices();
      done?.();
      return;
    }
    const sx = this.px.slice();
    const sz = this.pz.slice();
    const sr = this.pr.slice();
    const sb = this.pb.slice();
    const sh = this.ph.slice();
    if (this.edgeLines) this.edgeLines.visible = false;
    if (this.highlightLines) this.highlightLines.visible = false;
    if (this.moduleLines) this.moduleLines.visible = false;
    this.selOutline.visible = this.hoverOutline.visible = this.glassBox.visible = false;
    if (this.symbolMesh) this.symbolMesh.visible = false;
    this.animate(650, (t) => {
      const k = ease(t);
      for (let i = 0; i < n; i++) {
        this.px[i] = sx[i] + (tx[i] - sx[i]) * k;
        this.pz[i] = sz[i] + (tz[i] - sz[i]) * k;
        this.pr[i] = sr[i] + (tr[i] - sr[i]) * k;
        this.pb[i] = sb[i] + (tb[i] - sb[i]) * k;
        this.ph[i] = sh[i] + (th[i] - sh[i]) * k;
      }
      this.writeMatrices();
    }, done);
  }

  private writeMatrices() {
    const mesh = this.fileMesh;
    if (!mesh) return;
    const a = mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < this.n; i++) {
      const o = i * 16;
      const hide = this.hidden[i] || (this.symbolMesh && this.symbolFile === i);
      const s = hide ? 0 : this.pr[i] * 1.22;
      const h = hide ? 0 : this.ph[i];
      a[o] = s;
      a[o + 1] = 0;
      a[o + 2] = 0;
      a[o + 3] = 0;
      a[o + 4] = 0;
      a[o + 5] = h;
      a[o + 6] = 0;
      a[o + 7] = 0;
      a[o + 8] = 0;
      a[o + 9] = 0;
      a[o + 10] = s;
      a[o + 11] = 0;
      a[o + 12] = this.px[i];
      a[o + 13] = this.pb[i];
      a[o + 14] = this.pz[i];
      a[o + 15] = 1;
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.shadowDirty = true;
    this.requestRender();
  }

  private updateColors() {
    if (!this.enc || !this.fileMesh) return;
    const n = this.n;
    const src = this.enc.colors;
    if (this.baseColors.length !== n * 3) this.baseColors = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) this.baseColors[i] = toLin(src[i]);
    const out = this.fileMesh.instanceColor!.array as Float32Array;
    const rel = this.related;
    const hov = this.hover?.kind === 'file' ? this.hover.id : -1;
    for (let i = 0; i < n; i++) {
      let r = this.baseColors[i * 3];
      let g = this.baseColors[i * 3 + 1];
      let b = this.baseColors[i * 3 + 2];
      let dim = 0;
      if (this.matches && !this.matches[i]) dim = 0.82;
      if (rel && !rel[i]) dim = Math.max(dim, 0.72);
      if (dim) {
        r = r * (1 - dim) + BG_LIN[0] * dim;
        g = g * (1 - dim) + BG_LIN[1] * dim;
        b = b * (1 - dim) + BG_LIN[2] * dim;
      }
      if (i === hov) {
        r = r + (1 - r) * 0.3;
        g = g + (1 - g) * 0.3;
        b = b + (1 - b) * 0.3;
      }
      out[i * 3] = r;
      out[i * 3 + 1] = g;
      out[i * 3 + 2] = b;
    }
    this.fileMesh.instanceColor!.needsUpdate = true;
    if (this.clustered) this.updateCluster();
    this.requestRender();
  }

  private updateEnvironment() {
    const e = this.extent;
    this.ground.scale.setScalar(e * 3);
    this.ground.position.y = -this.level * 1.05;
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
    }
    const size = e * 6;
    this.grid = new THREE.GridHelper(size, 60, '#262a30', '#1d2025');
    this.grid.position.y = -this.level * 1.04;
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.55;
    this.scene.add(this.grid);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = e * 3.2;
    fog.far = e * 9;
    this.camera.near = Math.max(0.05, this.unit * 0.02);
    this.camera.far = e * 20;
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = this.unit * 0.8;
    this.controls.maxDistance = e * 7;
    const sh = this.keyLight.shadow.camera as THREE.OrthographicCamera;
    this.keyLight.position.set(e * 0.7, e * 1.6, e * 0.9);
    this.keyLight.target.position.set(0, 0, 0);
    sh.left = sh.bottom = -e * 1.15;
    sh.right = sh.top = e * 1.15;
    sh.near = e * 0.2;
    sh.far = e * 4.5;
    sh.updateProjectionMatrix();
    this.keyLight.shadow.normalBias = this.unit * 0.05;
    this.renderer.shadowMap.enabled = this.settings.shadows && this.n < 30000;
    this.keyLight.castShadow = this.renderer.shadowMap.enabled;
    this.shadowDirty = true;
  }

  private topOf(i: number) {
    return new THREE.Vector3(this.px[i], this.pb[i] + (this.hidden[i] ? 0 : this.ph[i]), this.pz[i]);
  }

  private arcPoints(a: THREE.Vector3, b: THREE.Vector3, segs: number): THREE.Vector3[] {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const d = a.distanceTo(b);
    mid.y = Math.max(a.y, b.y) + d * 0.28 + this.unit * 0.6;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    return curve.getPoints(segs);
  }

  private edgesVisibleInBulk(): boolean {
    const s = this.settings.edges;
    if (s === 'none' || s === 'selection') return false;
    if (s === 'all') return true;
    return this.mode === 'dependency' || this.mode === 'architecture';
  }

  private rebuildEdges() {
    if (!this.model) return;
    for (const o of [this.edgeLines, this.highlightLines, this.moduleLines]) {
      if (!o) continue;
      this.scene.remove(o);
      o.geometry.dispose();
      if (o !== this.edgeLines && o !== this.moduleLines) (o.material as THREE.Material).dispose();
    }
    this.edgeLines = this.moduleLines = null;
    this.highlightLines = null;
    this.highlightEdges = [];
    this.lineMaterials = [];
    const edges = this.model.scene.edges;
    const sel = this.selection;
    const opacity = this.settings.edgeOpacity;

    // Bulk edges (all file-level imports), coloured with a gradient from the importer (dim) to the imported file (bright).
    if (this.edgesVisibleInBulk() && edges.length) {
      if (!edgesAggregated(this.mode, edges.length)) {
        const segs = edges.length > 12000 ? 5 : edges.length > 3000 ? 8 : 14;
        const pos = new Float32Array(edges.length * segs * 6);
        const col = new Float32Array(edges.length * segs * 8);
        const base = linRgb('#9fb3cc');
        const cyc = linRgb(CYCLE);
        let k = 0;
        const dimAll = sel ? 0.35 : 1;
        for (const e of edges) {
          if (this.hidden[e.source] || this.hidden[e.target]) continue;
          const matched = !this.matches || (this.matches[e.source] && this.matches[e.target]);
          const pts = this.arcPoints(this.topOf(e.source), this.topOf(e.target), segs);
          const c = e.inCycle ? cyc : base;
          const alphaBase = (e.inCycle ? Math.min(1, opacity * 2.2) : opacity) * (e.typeOnly ? 0.5 : 1) * dimAll * (matched ? 1 : 0.12);
          for (let s = 0; s < segs; s++) {
            const p0 = pts[s];
            const p1 = pts[s + 1];
            pos.set([p0.x, p0.y, p0.z, p1.x, p1.y, p1.z], k * 6);
            const a0 = alphaBase * (0.25 + 0.75 * (s / segs));
            const a1 = alphaBase * (0.25 + 0.75 * ((s + 1) / segs));
            col.set([c[0], c[1], c[2], a0, c[0], c[1], c[2], a1], k * 8);
            k++;
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, k * 6), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, k * 8), 4));
        this.edgeLines = new THREE.LineSegments(geo, this.edgeMaterial);
        this.edgeLines.renderOrder = 2;
        this.edgeLines.frustumCulled = false;
        this.scene.add(this.edgeLines);
      } else {
        this.buildGroupEdges();
      }
    }

    // Highlighted edges for the current selection: incoming (blue) and outgoing (orange); cycles in red.
    const list: { e: (typeof edges)[number]; dir: 'in' | 'out' }[] = [];
    if (sel?.kind === 'file') {
      for (const ei of this.model.incoming[sel.id]) list.push({ e: edges[ei], dir: 'in' });
      for (const ei of this.model.outgoing[sel.id]) list.push({ e: edges[ei], dir: 'out' });
    } else if (sel?.kind === 'folder') {
      const inside = new Uint8Array(this.n);
      for (const id of this.model.subtreeFiles(sel.id)) inside[id] = 1;
      for (const e of edges) {
        if (inside[e.source] && !inside[e.target]) list.push({ e, dir: 'out' });
        else if (!inside[e.source] && inside[e.target]) list.push({ e, dir: 'in' });
      }
    } else if (sel?.kind === 'edge') {
      const ei = this.model.edgeIndex.get(`${sel.source}:${sel.target}`);
      if (ei != null) list.push({ e: edges[ei], dir: 'out' });
    }
    if (list.length && this.settings.edges !== 'none') {
      const capped = list.slice(0, 4000);
      const segs = capped.length > 1500 ? 8 : 16;
      const pos: number[] = [];
      const col: number[] = [];
      const cin = linRgb(INCOMING);
      const cout = linRgb(OUTGOING);
      const ccy = linRgb(CYCLE);
      for (const { e, dir } of capped) {
        const pts = this.arcPoints(this.topOf(e.source), this.topOf(e.target), segs);
        const c = e.inCycle ? ccy : dir === 'in' ? cin : cout;
        for (let s = 0; s < segs; s++) {
          pos.push(pts[s].x, pts[s].y, pts[s].z, pts[s + 1].x, pts[s + 1].y, pts[s + 1].z);
          const f0 = 0.45 + 0.55 * (s / segs);
          const f1 = 0.45 + 0.55 * ((s + 1) / segs);
          col.push(c[0] * f0, c[1] * f0, c[2] * f0, c[0] * f1, c[1] * f1, c[2] * f1);
        }
        if (this.highlightEdges.length < 800) this.highlightEdges.push({ source: e.source, target: e.target, pts });
      }
      const geo = new LineSegmentsGeometry();
      geo.setPositions(pos);
      geo.setColors(col);
      const mat = new LineMaterial({ vertexColors: true, linewidth: 2, transparent: true, opacity: 0.95, depthTest: true, worldUnits: false });
      mat.resolution.set(this.container.clientWidth, this.container.clientHeight);
      this.lineMaterials.push(mat);
      this.highlightLines = new LineSegments2(geo, mat);
      this.highlightLines.renderOrder = 6;
      this.highlightLines.frustumCulled = false;
      this.scene.add(this.highlightLines);
    }
    this.updateEdgeVisibility();
    this.requestRender();
  }

  /**
   * For large graphs: one arc per group pair instead of one per file pair. Groups are modules, or (layer, module)
   * pairs in the architecture view so that arcs run between layer floors. Opacity grows with the number of imports.
   */
  private buildGroupEdges() {
    if (!this.model) return;
    const arch = this.mode === 'architecture';
    const files = this.model.files;
    const keyOf = (i: number) => (arch ? `${files[i].layer}\u0000${files[i].module}` : files[i].module);
    const groups = new Map<string, { x: number; z: number; y: number; n: number }>();
    for (let i = 0; i < this.n; i++) {
      if (this.hidden[i]) continue;
      const k = keyOf(i);
      const g = groups.get(k) ?? { x: 0, z: 0, y: 0, n: 0 };
      g.x += this.px[i];
      g.z += this.pz[i];
      g.y = Math.max(g.y, this.pb[i] + this.ph[i]);
      g.n++;
      groups.set(k, g);
    }
    const pairs = new Map<string, { a: string; b: string; w: number; cycle: boolean }>();
    for (const e of this.model.scene.edges) {
      if (this.hidden[e.source] || this.hidden[e.target]) continue;
      const a = keyOf(e.source);
      const b = keyOf(e.target);
      if (a === b) continue;
      const k = `${a}\u0001${b}`;
      const p = pairs.get(k);
      if (p) {
        p.w++;
        p.cycle ||= !!e.inCycle;
      } else pairs.set(k, { a, b, w: 1, cycle: !!e.inCycle });
    }
    const list = [...pairs.values()].sort((x, y) => y.w - x.w).slice(0, 3000);
    const pos: number[] = [];
    const col: number[] = [];
    const base = linRgb('#9fb3cc');
    const cyc = linRgb(CYCLE);
    const maxW = Math.max(1, ...list.map((p) => p.w));
    const dimAll = this.selection ? 0.35 : 1;
    for (const p of list) {
      const a = groups.get(p.a)!;
      const b = groups.get(p.b)!;
      const pa = new THREE.Vector3(a.x / a.n, a.y, a.z / a.n);
      const pb = new THREE.Vector3(b.x / b.n, b.y, b.z / b.n);
      const pts = this.arcPoints(pa, pb, 16);
      const c = p.cycle ? cyc : base;
      const alpha = dimAll * Math.min(1, this.settings.edgeOpacity * (0.4 + (1.6 * Math.log1p(p.w)) / Math.log1p(maxW)));
      for (let s = 0; s < 16; s++) {
        pos.push(pts[s].x, pts[s].y, pts[s].z, pts[s + 1].x, pts[s + 1].y, pts[s + 1].z);
        col.push(c[0], c[1], c[2], alpha * (0.3 + 0.7 * (s / 16)), c[0], c[1], c[2], alpha * (0.3 + 0.7 * ((s + 1) / 16)));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    this.moduleLines = new THREE.LineSegments(geo, this.edgeMaterial);
    this.moduleLines.frustumCulled = false;
    this.moduleLines.renderOrder = 2;
    this.scene.add(this.moduleLines);
  }

  private updateEdgeVisibility() {
    const bulk = this.edgesVisibleInBulk();
    if (this.edgeLines) this.edgeLines.visible = bulk && !this.clustered;
    if (this.moduleLines) this.moduleLines.visible = bulk;
    if (this.highlightLines) this.highlightLines.visible = this.settings.edges !== 'none';
  }

  private buildHotspotRings() {
    if (this.hotspotRings) {
      this.scene.remove(this.hotspotRings);
      this.hotspotRings.geometry.dispose();
      (this.hotspotRings.material as THREE.Material).dispose();
      this.hotspotRings = null;
    }
    if (this.mode !== 'git' || !this.model) return;
    const hs = this.model.overview.git.hotspots.slice(0, 15);
    const pos: number[] = [];
    for (const h of hs) {
      const r = this.pr[h.file] * 1.15;
      const y = this.pb[h.file] + 0.02;
      for (let s = 0; s < 48; s++) {
        const a0 = (s / 48) * Math.PI * 2;
        const a1 = ((s + 1) / 48) * Math.PI * 2;
        pos.push(this.px[h.file] + Math.cos(a0) * r, y, this.pz[h.file] + Math.sin(a0) * r, this.px[h.file] + Math.cos(a1) * r, y, this.pz[h.file] + Math.sin(a1) * r);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.hotspotRings = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: STATUS.serious }));
    this.scene.add(this.hotspotRings);
  }

  private updateSelectionVisuals() {
    const sel = this.selection;
    this.selOutline.visible = false;
    this.folderRing.visible = false;
    if (sel?.kind === 'file' && sel.id < this.n && !this.hidden[sel.id]) {
      const s = this.pr[sel.id] * 1.22 * 1.04;
      this.selOutline.scale.set(s, this.ph[sel.id] * 1.01 + 0.01, s);
      this.selOutline.position.set(this.px[sel.id], this.pb[sel.id], this.pz[sel.id]);
      this.selOutline.visible = !this.clustered;
    } else if (sel?.kind === 'folder' && this.layout && this.mode !== 'architecture') {
      const s = this.layout.structure;
      const r = s.folderR[sel.id] * 1.01;
      this.folderRing.scale.set(r, 1, r);
      this.folderRing.position.set(s.folderX[sel.id], s.folderLevel[sel.id] * this.level + 0.02, s.folderZ[sel.id]);
      this.folderRing.visible = true;
    }
    this.updateHoverVisual();
    this.updateSymbols();
  }

  private updateHoverVisual() {
    const h = this.hover;
    this.hoverOutline.visible = false;
    if (h?.kind === 'file' && !this.clustered && !(this.selection?.kind === 'file' && this.selection.id === h.id)) {
      const s = this.pr[h.id] * 1.22 * 1.03;
      this.hoverOutline.scale.set(s, this.ph[h.id] * 1.01 + 0.01, s);
      this.hoverOutline.position.set(this.px[h.id], this.pb[h.id], this.pz[h.id]);
      this.hoverOutline.visible = true;
    }
  }

  /** Functions and classes of the selected file, drawn as floors at the line ranges they occupy (line 1 at the top). */
  private updateSymbols() {
    if (this.symbolMesh) {
      this.scene.remove(this.symbolMesh);
      this.symbolMesh.geometry.dispose();
      (this.symbolMesh.material as THREE.Material).dispose();
      this.symbolMesh = null;
    }
    this.glassBox.visible = false;
    const id = this.symbolFile;
    const show = id != null && this.settings.symbols && this.symbols.length > 0 && this.selection?.kind === 'file' && this.selection.id === id && !this.clustered && !this.hidden[id];
    if (!show || id == null || !this.model) {
      this.writeMatrices();
      return;
    }
    const total = Math.max(1, this.model.files[id].lines.total);
    const side = this.pr[id] * 1.22;
    const h = Math.max(this.ph[id], this.unit * 1.2);
    const base = this.pb[id];
    const syms = this.symbols.slice(0, 800);
    const depthOf = (s: SymbolInfo) => (s.parent ? 1 : 0);
    const maxCC = Math.max(1, ...syms.map((s) => s.complexity ?? 1));
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.6 }), syms.length);
    const m = new THREE.Matrix4();
    const minThick = h * 0.008 + 0.02;
    syms.forEach((s, i) => {
      const y0 = base + h * (1 - Math.min(total, s.endLine) / total);
      const y1 = base + h * (1 - (Math.max(1, s.startLine) - 1) / total);
      const thick = Math.max(minThick, (y1 - y0) * 0.92);
      const isClass = ['class', 'interface', 'struct', 'enum', 'trait', 'object', 'module'].includes(s.kind);
      const w = side * (isClass ? 1.2 : 1.08 + 0.06 * (1 - depthOf(s)));
      m.makeScale(w, thick, w * (isClass ? 1.0 : 0.92)).setPosition(this.px[id], (y0 + y1) / 2, this.pz[id]);
      mesh.setMatrixAt(i, m);
      let hex: string;
      if (isClass) hex = '#8a95a5';
      else {
        const t = Math.log1p(s.complexity ?? 1) / Math.log1p(Math.max(maxCC, 10));
        hex = '#' + [0, 1, 2].map((k) => Math.round(([15, 74, 150][k] + ([204, 227, 253][k] - [15, 74, 150][k]) * t)).toString(16).padStart(2, '0')).join('');
      }
      mesh.setColorAt(i, new THREE.Color(hex));
    });
    mesh.castShadow = true;
    this.symbolMesh = mesh;
    this.scene.add(mesh);
    const fileColor = new THREE.Color().fromArray([this.baseColors[id * 3], this.baseColors[id * 3 + 1], this.baseColors[id * 3 + 2]]);
    (this.glassBox.material as THREE.MeshStandardMaterial).color.copy(fileColor);
    this.glassBox.scale.set(side, h, side);
    this.glassBox.position.set(this.px[id], base, this.pz[id]);
    this.glassBox.visible = true;
    this.selOutline.scale.set(side * 1.04, h * 1.01, side * 1.04);
    this.writeMatrices();
  }

  getSymbol(index: number): SymbolInfo | null {
    return this.symbols[index] ?? null;
  }

  /* ----------------------------------------------------------------- labels ----------------------------------------------------------------- */

  private buildLabelCandidates() {
    const out: LabelCandidate[] = [];
    if (!this.model || !this.layout) return;
    if (this.mode === 'architecture') {
      const a = this.layout.architecture;
      for (const b of a.bands) out.push({ x: b.x0 + (b.x1 - b.x0) * 0.02, y: 0, z: (b.z0 + b.z1) / 2, r: (b.z1 - b.z0) / 2, text: b.label, sub: `${b.files} files`, kind: 'band', priority: 1e9 + b.files });
      for (const g of a.groups) out.push({ x: g.x, y: this.level, z: g.z, r: g.r, text: g.label, sub: `${g.files} files`, kind: 'group', priority: g.r });
      out.sort((x, y) => y.priority - x.priority);
    } else {
      const s = this.layout.structure;
      const folders = this.model.scene.folders;
      const idx = folders.map((_, i) => i).filter((i) => i !== 0 || folders.length === 1);
      idx.sort((a, b) => s.folderR[b] - s.folderR[a]);
      for (const i of idx.slice(0, 3000)) out.push({ x: s.folderX[i], y: s.folderLevel[i] * this.level, z: s.folderZ[i] - s.folderR[i] * 0.86, r: s.folderR[i], text: folders[i].name + '/', sub: `${folders[i].totalFiles} files`, kind: 'folder', priority: s.folderR[i] });
      // Large files get labels too when zoomed in close.
      const files = this.model.files.map((_, i) => i).sort((a, b) => this.pr[b] - this.pr[a]).slice(0, 1500);
      for (const i of files) out.push({ x: this.px[i], y: this.pb[i] + this.ph[i], z: this.pz[i], r: this.pr[i] * 0.9, text: this.model.files[i].name, kind: 'file', priority: this.pr[i] * 0.5 });
    }
    this.labelCandidates = out;
    this.lastLabelUpdate = 0;
    this.requestRender();
  }

  private updateLabels(force = false) {
    const now = performance.now();
    if (!force && now - this.lastLabelUpdate < 90) return;
    this.lastLabelUpdate = now;
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    const used: DOMRect[] = [];
    let count = 0;
    const max = 34;
    const v = new THREE.Vector3();
    const focal = H / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    if (this.settings.labels && !(this.anims.length > 0)) {
      for (const c of this.labelCandidates) {
        if (count >= max) break;
        v.set(c.x, c.y, c.z);
        const dist = v.distanceTo(this.camera.position);
        const pr = (c.r * focal) / Math.max(1e-6, dist);
        const need = c.kind === 'file' ? 46 : c.kind === 'band' ? 0 : 34;
        if (pr < need) continue;
        v.project(this.camera);
        if (v.z > 1 || v.x < -1.05 || v.x > 1.05 || v.y < -1.05 || v.y > 1.05) continue;
        const sx = (v.x * 0.5 + 0.5) * W;
        const sy = (-v.y * 0.5 + 0.5) * H;
        // Approximate the rendered box (labels sit above their anchor): band titles are larger, uppercase and letter-spaced.
        const w = c.kind === 'band' ? c.text.length * 9.4 + 12 : Math.min(220, c.text.length * 7 + 24);
        const h = c.sub && c.kind !== 'file' ? 34 : 24;
        const rect = new DOMRect(sx - w / 2, sy - h, w, h);
        if (used.some((u) => !(rect.right < u.left || rect.left > u.right || rect.bottom < u.top || rect.top > u.bottom))) continue;
        used.push(rect);
        let el = this.labelEls[count];
        if (!el) {
          el = document.createElement('div');
          el.className = 'scene-label';
          this.labelLayer.appendChild(el);
          this.labelEls.push(el);
        }
        el.dataset.kind = c.kind;
        if (el.dataset.text !== c.text + (c.sub ?? '')) {
          el.dataset.text = c.text + (c.sub ?? '');
          el.innerHTML = '';
          const t = document.createElement('span');
          t.textContent = c.text;
          el.appendChild(t);
          if (c.sub && c.kind !== 'file') {
            const s = document.createElement('small');
            s.textContent = c.sub;
            el.appendChild(s);
          }
        }
        el.style.display = '';
        el.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -100%)`;
        count++;
      }
    }
    for (let i = count; i < this.labelEls.length; i++) this.labelEls[i].style.display = 'none';
  }

  /* ----------------------------------------------------------------- picking ----------------------------------------------------------------- */

  private ray(clientX: number, clientY: number): THREE.Ray {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc.ray;
  }

  pick(clientX: number, clientY: number): Hit | null {
    if (!this.model || !this.layout) return null;
    const ray = this.ray(clientX, clientY);
    const o = ray.origin;
    const d = ray.direction;
    const ix = 1 / d.x;
    const iy = 1 / d.y;
    const iz = 1 / d.z;
    let best: Hit | null = null;
    let bestT = Infinity;

    // Edges near the cursor (only the highlighted ones), in screen space.
    if (this.highlightLines?.visible && this.highlightEdges.length) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const v = new THREE.Vector3();
      let bestD = 6;
      let hitEdge: Hit | null = null;
      for (const e of this.highlightEdges) {
        let prevX = 0;
        let prevY = 0;
        e.pts.forEach((p, k) => {
          v.copy(p).project(this.camera);
          const sx = (v.x * 0.5 + 0.5) * rect.width;
          const sy = (-v.y * 0.5 + 0.5) * rect.height;
          if (k > 0 && v.z < 1) {
            const dd = distToSeg(mx, my, prevX, prevY, sx, sy);
            if (dd < bestD) {
              bestD = dd;
              hitEdge = { kind: 'edge', source: e.source, target: e.target };
            }
          }
          prevX = sx;
          prevY = sy;
        });
      }
      if (hitEdge) return hitEdge;
    }

    if (this.symbolMesh) {
      const rc = new THREE.Raycaster(o.clone(), d.clone());
      const hits = rc.intersectObject(this.symbolMesh);
      if (hits.length && hits[0].instanceId != null) return { kind: 'symbol', index: hits[0].instanceId };
    }

    if (!this.clustered && this.fileMesh?.visible !== false) {
      for (let i = 0; i < this.n; i++) {
        if (this.hidden[i]) continue;
        const s = this.pr[i] * 0.61;
        const x0 = this.px[i] - s;
        const x1 = this.px[i] + s;
        const y0 = this.pb[i];
        const y1 = this.pb[i] + this.ph[i];
        const z0 = this.pz[i] - s;
        const z1 = this.pz[i] + s;
        let t1 = (x0 - o.x) * ix;
        let t2 = (x1 - o.x) * ix;
        let tmin = Math.min(t1, t2);
        let tmax = Math.max(t1, t2);
        t1 = (y0 - o.y) * iy;
        t2 = (y1 - o.y) * iy;
        tmin = Math.max(tmin, Math.min(t1, t2));
        tmax = Math.min(tmax, Math.max(t1, t2));
        t1 = (z0 - o.z) * iz;
        t2 = (z1 - o.z) * iz;
        tmin = Math.max(tmin, Math.min(t1, t2));
        tmax = Math.min(tmax, Math.max(t1, t2));
        if (tmax >= Math.max(tmin, 0) && tmin < bestT) {
          bestT = tmin;
          best = { kind: 'file', id: i };
        }
      }
    }

    if (this.mode === 'architecture') {
      const groups = this.layout.architecture.groups;
      if (Math.abs(d.y) > 1e-6) {
        const t = (this.level - o.y) / d.y;
        if (t > 0 && t < bestT) {
          const hx = o.x + d.x * t;
          const hz = o.z + d.z * t;
          for (let i = 0; i < groups.length; i++) {
            const g = groups[i];
            if ((hx - g.x) ** 2 + (hz - g.z) ** 2 <= g.r * g.r) {
              bestT = t;
              best = { kind: 'group', index: i };
              break;
            }
          }
        }
      }
    } else if (Math.abs(d.y) > 1e-6) {
      const s = this.layout.structure;
      const folders = this.model.scene.folders;
      for (let i = 0; i < folders.length; i++) {
        const t = (s.folderLevel[i] * this.level - o.y) / d.y;
        if (t <= 0 || t >= bestT) continue;
        const hx = o.x + d.x * t - s.folderX[i];
        const hz = o.z + d.z * t - s.folderZ[i];
        if (hx * hx + hz * hz <= s.folderR[i] * s.folderR[i]) {
          bestT = t;
          best = { kind: 'folder', id: i };
        }
      }
    }
    return best;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.pointer.down = true;
    this.pointer.downX = e.clientX;
    this.pointer.downY = e.clientY;
    this.pointer.downT = performance.now();
    this.pointer.moved = false;
  };

  private onPointerMove = (e: PointerEvent) => {
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    this.pointer.inside = true;
    if (this.pointer.down && Math.hypot(e.clientX - this.pointer.downX, e.clientY - this.pointer.downY) > 4) this.pointer.moved = true;
    if (this.pointer.down) return;
    if (!this.pickPending) {
      this.pickPending = true;
      requestAnimationFrame(() => {
        this.pickPending = false;
        if (!this.pointer.inside) return;
        const hit = this.pick(this.pointer.x, this.pointer.y);
        this.setHover(hit);
        this.events.hover(hit, this.pointer.x, this.pointer.y);
      });
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const wasDown = this.pointer.down;
    this.pointer.down = false;
    if (!wasDown || this.pointer.moved || e.button !== 0) return;
    const hit = this.pick(e.clientX, e.clientY);
    this.events.click(hit, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey });
  };

  private onPointerLeave = () => {
    this.pointer.inside = false;
    this.pointer.down = false;
    this.setHover(null);
    this.events.hover(null, 0, 0);
  };

  private onDblClick = (e: MouseEvent) => {
    this.events.dblclick(this.pick(e.clientX, e.clientY));
  };

  private setHover(hit: Hit | null) {
    const prev = this.hover;
    const same = prev?.kind === hit?.kind && JSON.stringify(prev) === JSON.stringify(hit);
    if (same) return;
    this.hover = hit;
    if (prev?.kind === 'file' || hit?.kind === 'file') this.updateColors();
    if (prev?.kind === 'folder' || hit?.kind === 'folder') this.updateFolderColors();
    this.updateHoverVisual();
    this.renderer.domElement.style.cursor = hit ? 'pointer' : '';
    this.requestRender();
  }

  /* ----------------------------------------------------------------- camera ----------------------------------------------------------------- */

  private flyTo(target: THREE.Vector3, radius: number, animate = true, dir?: THREE.Vector3) {
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(0.5, this.camera.aspect);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * aspect));
    const dist = Math.max(this.controls.minDistance * 1.2, (radius / Math.sin(fit / 2)) * 1.05);
    let direction = dir?.clone() ?? this.camera.position.clone().sub(this.controls.target).normalize();
    if (!Number.isFinite(direction.y) || direction.lengthSq() < 0.5) direction = new THREE.Vector3(0, 0.75, 0.66).normalize();
    // Keep a pleasant elevation: between 28 and 72 degrees above the ground.
    const elev = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    const clamped = THREE.MathUtils.clamp(elev, THREE.MathUtils.degToRad(28), THREE.MathUtils.degToRad(72));
    const horiz = new THREE.Vector3(direction.x, 0, direction.z);
    if (horiz.lengthSq() < 1e-6) horiz.set(0, 0, 1);
    horiz.normalize().multiplyScalar(Math.cos(clamped));
    direction = new THREE.Vector3(horiz.x, Math.sin(clamped), horiz.z).normalize();
    const endPos = target.clone().add(direction.multiplyScalar(dist));
    if (!animate || !this.settings.animate) {
      this.controls.target.copy(target);
      this.camera.position.copy(endPos);
      this.controls.update();
      this.requestRender();
      this.events.camera();
      return;
    }
    const startPos = this.camera.position.clone();
    const startTarget = this.controls.target.clone();
    const travel = startTarget.distanceTo(target) + Math.abs(startPos.distanceTo(startTarget) - dist);
    const dur = THREE.MathUtils.clamp(450 + (travel / Math.max(1, this.extent)) * 500, 450, 1100);
    this.animate(dur, (t) => {
      const k = ease(t);
      this.controls.target.lerpVectors(startTarget, target, k);
      this.camera.position.lerpVectors(startPos, endPos, k);
      this.camera.lookAt(this.controls.target);
      this.events.camera();
    }, () => {
      this.controls.update();
      this.lastLabelUpdate = 0;
    });
  }

  resetCamera(animate = true) {
    if (!this.layout) return;
    const ext = this.mode === 'architecture' ? this.layout.architecture.extent : this.layout.structure.extent;
    this.flyTo(new THREE.Vector3(0, 0, 0), ext * 0.92, animate, new THREE.Vector3(0.0, 0.8, 0.6).normalize());
  }

  flyToFile(id: number) {
    if (id < 0 || id >= this.n) return;
    const h = this.ph[id];
    // Frame the building with some of its neighbourhood so the dependency arcs stay readable.
    const r = Math.max(this.pr[id] * 3.4, h * 1.15, this.unit * 6);
    this.flyTo(new THREE.Vector3(this.px[id], this.pb[id] + h * 0.45, this.pz[id]), r);
  }

  flyToFolder(id: number) {
    if (!this.layout || !this.model) return;
    if (this.mode === 'architecture') {
      const files = this.model.subtreeFiles(id);
      return this.flyToFiles(files);
    }
    const s = this.layout.structure;
    this.flyTo(new THREE.Vector3(s.folderX[id], s.folderLevel[id] * this.level, s.folderZ[id]), s.folderR[id] * 1.05 + this.unit);
  }

  flyToGroup(index: number) {
    const g = this.layout?.architecture.groups[index];
    if (g) this.flyTo(new THREE.Vector3(g.x, this.level, g.z), g.r * 1.1);
  }

  flyToFiles(ids: number[]) {
    if (!ids.length) return;
    if (ids.length === 1) return this.flyToFile(ids[0]);
    const box = new THREE.Box3();
    for (const id of ids) {
      if (id < 0 || id >= this.n) continue;
      box.expandByPoint(new THREE.Vector3(this.px[id] - this.pr[id], this.pb[id], this.pz[id] - this.pr[id]));
      box.expandByPoint(new THREE.Vector3(this.px[id] + this.pr[id], this.pb[id] + this.ph[id], this.pz[id] + this.pr[id]));
    }
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.flyTo(sphere.center, Math.max(sphere.radius, this.unit * 3));
  }

  /** Moves the view to a ground point, keeping the current distance and angle (minimap navigation). */
  panTo(x: number, z: number) {
    const delta = new THREE.Vector3(x - this.controls.target.x, 0, z - this.controls.target.z);
    const startT = this.controls.target.clone();
    const startP = this.camera.position.clone();
    this.animate(380, (t) => {
      const k = ease(t);
      this.controls.target.copy(startT).addScaledVector(delta, k);
      this.camera.position.copy(startP).addScaledVector(delta, k);
      this.camera.lookAt(this.controls.target);
      this.events.camera();
    }, () => this.controls.update());
  }

  zoomBy(factor: number) {
    const dir = this.camera.position.clone().sub(this.controls.target);
    const len = THREE.MathUtils.clamp(dir.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    const endP = this.controls.target.clone().add(dir.setLength(len));
    const startP = this.camera.position.clone();
    this.animate(260, (t) => {
      this.camera.position.lerpVectors(startP, endP, ease(t));
      this.events.camera();
    }, () => this.controls.update());
  }

  /** Ground-plane footprint of the view and the target, for the minimap. */
  viewFootprint(): { target: [number, number]; corners: [number, number][] } {
    const corners: [number, number][] = [];
    const rc = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = new THREE.Vector3();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      rc.setFromCamera(new THREE.Vector2(x, y), this.camera);
      if (rc.ray.intersectPlane(plane, p) && p.distanceTo(this.camera.position) < this.extent * 6) corners.push([p.x, p.z]);
      else {
        const far = rc.ray.at(this.extent * 4, new THREE.Vector3());
        corners.push([far.x, far.z]);
      }
    }
    return { target: [this.controls.target.x, this.controls.target.z], corners };
  }

  minimapData() {
    if (!this.layout || !this.model) return null;
    const arch = this.mode === 'architecture';
    return {
      extent: arch ? this.layout.architecture.extent : this.layout.structure.extent,
      arch,
      layout: this.layout,
      px: this.px,
      pz: this.pz,
      pr: this.pr,
      colors: this.enc?.colors ?? null,
      hidden: this.hidden,
      matches: this.matches,
    };
  }

  /* ----------------------------------------------------------------- loop ----------------------------------------------------------------- */

  private animate(dur: number, step: (t: number) => void, done?: () => void) {
    this.anims.push({ start: performance.now(), dur, step, done });
    this.requestRender();
  }

  requestRender() {
    this.needsRender = true;
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.frame);
  }

  private frame = () => {
    this.raf = 0;
    if (this.disposed) return;
    const now = performance.now();
    let active = false;
    if (this.anims.length) {
      const list = this.anims;
      this.anims = [];
      const keep: Anim[] = [];
      for (const a of list) {
        const t = Math.min(1, (now - a.start) / a.dur);
        a.step(t);
        if (t < 1) keep.push(a);
        else a.done?.();
      }
      this.anims.push(...keep);
      active = this.anims.length > 0;
    }
    const moving = this.controls.update();
    if (this.clusterMesh && this.mode !== 'architecture') {
      const dist = this.camera.position.distanceTo(this.controls.target);
      const ext = this.layout?.structure.extent ?? 1;
      if (!this.clustered && dist > ext * 1.25) this.setClustered(true);
      else if (this.clustered && dist < ext * 1.05) this.setClustered(false);
    }
    const motion = moving || active;
    if (motion) {
      const dt = this.lastFrameT ? now - this.lastFrameT : 0;
      if (dt > 45) this.slowFrames++;
      else if (dt > 0 && dt < 25) this.slowFrames = Math.max(0, this.slowFrames - 1);
      if (!this.lowRes && this.slowFrames >= 4) {
        this.lowRes = true;
        this.renderer.setPixelRatio(this.basePixelRatio * 0.5);
      }
    } else if (this.lowRes) {
      // Back to full resolution as soon as the view is still.
      this.lowRes = false;
      this.slowFrames = 0;
      this.renderer.setPixelRatio(this.basePixelRatio);
      this.needsRender = true;
    }
    this.lastFrameT = motion ? now : 0;
    if (this.needsRender || motion) {
      this.needsRender = false;
      if (this.shadowDirty) {
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowDirty = false;
      }
      this.renderer.render(this.scene, this.camera);
      this.updateLabels(!motion);
    }
    if (motion) this.requestRender();
  };

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const m of this.lineMaterials) m.resolution.set(w, h);
    if (this.highlightLines) (this.highlightLines.material as LineMaterial).resolution.set(w, h);
    this.lastLabelUpdate = 0;
    this.requestRender();
  }

  focusCanvas() {
    this.renderer.domElement.focus({ preventScroll: true });
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    this.clearData();
    this.labelEls.forEach((e) => e.remove());
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
