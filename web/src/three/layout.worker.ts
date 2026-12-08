/// <reference lib="webworker" />
/**
 * Computes the deterministic 3D layouts off the main thread.
 *
 * Structure layout: nested circle packing of the folder tree. A folder is a circular platform, its sub-folders and files
 * are packed inside it; a file's footprint area is proportional to its size in lines, so placement is meaningful and the
 * same repository always produces the same city.
 *
 * Architecture layout: one band per inferred layer (UI at the back, data and infrastructure towards the front); inside a
 * band, files are packed per module.
 */
import { hierarchy, pack } from 'd3-hierarchy';

export interface LayoutInput {
  folders: { id: number; parent: number | null; children: number[]; files: number[]; name: string }[];
  files: { id: number; value: number; name: string; layer: string; module: string }[];
  layerOrder: string[];
  layerLabels: Record<string, string>;
}

export interface GroupDisc {
  x: number;
  z: number;
  r: number;
  label: string;
  layer: string;
  files: number;
}

export interface LayoutOutput {
  structure: {
    fileX: Float32Array;
    fileZ: Float32Array;
    fileR: Float32Array;
    fileLevel: Uint16Array;
    folderX: Float32Array;
    folderZ: Float32Array;
    folderR: Float32Array;
    folderLevel: Uint16Array;
    extent: number;
  };
  architecture: {
    fileX: Float32Array;
    fileZ: Float32Array;
    fileR: Float32Array;
    groups: GroupDisc[];
    bands: { layer: string; label: string; x0: number; z0: number; x1: number; z1: number; files: number }[];
    extent: number;
  };
  /** Median radius of non-trivial files: the scene's unit of scale. */
  unit: number;
  ms: number;
}

type PNode = { kind: 'folder'; id: number; name: string } | { kind: 'file'; id: number; name: string; value: number };

function structureLayout(input: LayoutInput) {
  const { folders, files } = input;
  const nf = files.length;
  const fileX = new Float32Array(nf);
  const fileZ = new Float32Array(nf);
  const fileR = new Float32Array(nf);
  const fileLevel = new Uint16Array(nf);
  const folderX = new Float32Array(folders.length);
  const folderZ = new Float32Array(folders.length);
  const folderR = new Float32Array(folders.length);
  const folderLevel = new Uint16Array(folders.length);
  if (!folders.length) return { fileX, fileZ, fileR, fileLevel, folderX, folderZ, folderR, folderLevel, extent: 1 };

  const root = hierarchy<PNode>({ kind: 'folder', id: 0, name: folders[0].name }, (n) => {
    if (n.kind !== 'folder') return null;
    const f = folders[n.id];
    const kids: PNode[] = f.children.map((c) => ({ kind: 'folder' as const, id: c, name: folders[c].name }));
    for (const id of f.files) kids.push({ kind: 'file', id, name: files[id].name, value: files[id].value });
    return kids;
  })
    .sum((n) => (n.kind === 'file' ? n.value : 0))
    // Largest first, then by name: deterministic and puts big items in the middle of each platform.
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || (a.data.name < b.data.name ? -1 : 1));

  pack<PNode>()
    .radius((d) => Math.sqrt(Math.max(1, d.value ?? 1)))
    .padding((d) => (d.depth === 0 ? 6 : 3))(root);

  const cx = (root as unknown as { x: number }).x;
  const cy = (root as unknown as { y: number }).y;
  root.each((node) => {
    const p = node as unknown as { x: number; y: number; r: number };
    const d = node.data;
    if (d.kind === 'folder') {
      folderX[d.id] = p.x - cx;
      folderZ[d.id] = p.y - cy;
      folderR[d.id] = p.r;
      folderLevel[d.id] = node.depth;
    } else {
      fileX[d.id] = p.x - cx;
      fileZ[d.id] = p.y - cy;
      fileR[d.id] = p.r;
      fileLevel[d.id] = node.depth - 1;
    }
  });
  // Folders without any file content get a radius of 0 from the packer; give them a tiny footprint so they stay pickable.
  for (let i = 0; i < folders.length; i++) if (!(folderR[i] > 0)) folderR[i] = 0.5;
  return { fileX, fileZ, fileR, fileLevel, folderX, folderZ, folderR, folderLevel, extent: (root as unknown as { r: number }).r };
}

function architectureLayout(input: LayoutInput) {
  const { files, layerOrder, layerLabels } = input;
  const nf = files.length;
  const fileX = new Float32Array(nf);
  const fileZ = new Float32Array(nf);
  const fileR = new Float32Array(nf);
  const byLayer = new Map<string, Map<string, number[]>>();
  for (const f of files) {
    let m = byLayer.get(f.layer);
    if (!m) byLayer.set(f.layer, (m = new Map()));
    const arr = m.get(f.module);
    if (arr) arr.push(f.id);
    else m.set(f.module, [f.id]);
  }
  const layers = [...byLayer.keys()].sort((a, b) => {
    const ia = layerOrder.indexOf(a);
    const ib = layerOrder.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : 1);
  });

  // Pack each (layer, module) group into a circle, in local coordinates.
  type Group = { layer: string; module: string; ids: number[]; lx: Float32Array; lz: Float32Array; lr: Float32Array; r: number; x: number; z: number };
  const groupsByLayer = new Map<string, Group[]>();
  let totalArea = 0;
  for (const layer of layers) {
    const groups: Group[] = [];
    for (const [module, ids] of [...byLayer.get(layer)!.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))) {
      const root = hierarchy<{ id: number; value: number; name: string } | { id: -1; value: 0; name: string }>({ id: -1, value: 0, name: module }, (n) =>
        n.id === -1 ? ids.map((id) => ({ id, value: files[id].value, name: files[id].name })) : null,
      )
        .sum((n) => n.value)
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || (a.data.name < b.data.name ? -1 : 1));
      pack<{ id: number; value: number; name: string }>()
        .radius((d) => Math.sqrt(Math.max(1, d.value ?? 1)))
        .padding(2.5)(root as never);
      const lx = new Float32Array(ids.length);
      const lz = new Float32Array(ids.length);
      const lr = new Float32Array(ids.length);
      const r0 = root as unknown as { x: number; y: number; r: number };
      (root.children ?? []).forEach((c, i) => {
        const p = c as unknown as { x: number; y: number; r: number };
        lx[i] = p.x - r0.x;
        lz[i] = p.y - r0.y;
        lr[i] = p.r;
      });
      const g: Group = { layer, module, ids: (root.children ?? []).map((c) => c.data.id), lx, lz, lr, r: Math.max(r0.r + 3, 4), x: 0, z: 0 };
      totalArea += Math.PI * g.r * g.r;
      groups.push(g);
    }
    groupsByLayer.set(layer, groups);
  }

  // Shelf-pack the groups of each band into rows of a common width, then stack the bands front to back.
  const width = Math.max(60, Math.sqrt(totalArea) * 1.5);
  const gap = Math.max(6, width * 0.012);
  const bandGap = gap * 4;
  let z = 0;
  const bands: LayoutOutput['architecture']['bands'] = [];
  const discs: GroupDisc[] = [];
  for (const layer of layers) {
    const groups = groupsByLayer.get(layer)!;
    const z0 = z;
    let rowX = 0;
    let rowZ = z + gap;
    let rowH = 0;
    let maxX = 0;
    const rows: Group[][] = [[]];
    for (const g of groups) {
      const d = g.r * 2;
      if (rowX > 0 && rowX + d > width) {
        rowZ += rowH + gap;
        rowX = 0;
        rowH = 0;
        rows.push([]);
      }
      g.x = rowX + g.r;
      g.z = rowZ + g.r;
      rowX += d + gap;
      rowH = Math.max(rowH, d);
      maxX = Math.max(maxX, rowX - gap);
      rows[rows.length - 1].push(g);
    }
    // Centre each row horizontally.
    for (const row of rows) {
      if (!row.length) continue;
      const right = row[row.length - 1].x + row[row.length - 1].r;
      const shift = (width - right) / 2;
      for (const g of row) g.x += shift;
    }
    z = rowZ + rowH + gap;
    let count = 0;
    for (const g of groups) {
      g.ids.forEach((id, i) => {
        fileX[id] = g.x + g.lx[i];
        fileZ[id] = g.z + g.lz[i];
        fileR[id] = g.lr[i];
      });
      count += g.ids.length;
      discs.push({ x: g.x, z: g.z, r: g.r, label: g.module, layer, files: g.ids.length });
    }
    bands.push({ layer, label: layerLabels[layer] ?? layer, x0: -gap, z0, x1: width + gap, z1: z, files: count });
    z += bandGap;
  }
  // Centre the whole layout on the origin.
  const ox = width / 2;
  const oz = (z - bandGap) / 2;
  for (let i = 0; i < nf; i++) {
    fileX[i] -= ox;
    fileZ[i] -= oz;
  }
  for (const d of discs) {
    d.x -= ox;
    d.z -= oz;
  }
  for (const b of bands) {
    b.x0 -= ox;
    b.x1 -= ox;
    b.z0 -= oz;
    b.z1 -= oz;
  }
  const extent = Math.hypot(width / 2 + gap, (z - bandGap) / 2);
  return { fileX, fileZ, fileR, groups: discs, bands, extent };
}

self.onmessage = (ev: MessageEvent<LayoutInput>) => {
  const t0 = performance.now();
  const input = ev.data;
  const structure = structureLayout(input);
  const architecture = architectureLayout(input);
  const radii = input.files.filter((f) => f.value > 4).map((f) => Math.sqrt(f.value)).sort((a, b) => a - b);
  const unit = radii.length ? radii[Math.floor(radii.length / 2)] : 4;
  const out: LayoutOutput = { structure, architecture, unit, ms: performance.now() - t0 };
  (self as unknown as Worker).postMessage(out, [
    structure.fileX.buffer,
    structure.fileZ.buffer,
    structure.fileR.buffer,
    structure.fileLevel.buffer,
    structure.folderX.buffer,
    structure.folderZ.buffer,
    structure.folderR.buffer,
    structure.folderLevel.buffer,
    architecture.fileX.buffer,
    architecture.fileZ.buffer,
    architecture.fileR.buffer,
  ]);
};
