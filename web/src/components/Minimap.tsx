import { useEffect, useRef } from 'react';
import type { ModeEncoding } from '../lib/colors';
import type { Engine } from '../three/engine';
import type { Mode } from '../types';

/** Top-down overview of the whole layout with the current view footprint. Click or drag to move the camera. */
export function Minimap({ engine, tick, mode, enc, matches }: { engine: Engine; tick: number; mode: Mode; enc: ModeEncoding | null; matches: Uint8Array | null }) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const scaleRef = useRef({ s: 1, cx: 0, cy: 0 });
  const SIZE = 188;

  // Static layer: platforms and files (redrawn when the layout, mode or filter changes).
  useEffect(() => {
    const t = setTimeout(() => {
      const c = baseRef.current;
      const data = engine.minimapData();
      if (!c || !data) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = SIZE * dpr;
      c.height = SIZE * dpr;
      const ctx = c.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SIZE, SIZE);
      const pad = 10;
      const s = (SIZE - pad * 2) / (data.extent * 2);
      scaleRef.current = { s, cx: SIZE / 2, cy: SIZE / 2 };
      const X = (x: number) => SIZE / 2 + x * s;
      const Z = (z: number) => SIZE / 2 + z * s;
      if (data.arch) {
        ctx.fillStyle = '#1b1e22';
        for (const b of data.layout.architecture.bands) ctx.fillRect(X(b.x0), Z(b.z0), (b.x1 - b.x0) * s, (b.z1 - b.z0) * s);
        ctx.strokeStyle = '#2b2f35';
        for (const g of data.layout.architecture.groups) {
          ctx.beginPath();
          ctx.arc(X(g.x), Z(g.z), Math.max(0.5, g.r * s), 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        const st = data.layout.structure;
        const order = Array.from(st.folderR.keys()).sort((a, b) => st.folderLevel[a] - st.folderLevel[b]);
        for (const i of order) {
          const r = st.folderR[i] * s;
          if (r < 0.8) continue;
          const shade = Math.min(44, 26 + st.folderLevel[i] * 4);
          ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 6})`;
          ctx.beginPath();
          ctx.arc(X(st.folderX[i]), Z(st.folderZ[i]), r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const colors = data.colors;
      if (colors) {
        const n = data.px.length;
        for (let i = 0; i < n; i++) {
          if (data.hidden[i]) continue;
          const dim = matches && !matches[i];
          const r = Math.max(0.7, data.pr[i] * s * 0.85);
          ctx.fillStyle = `rgba(${Math.round(colors[i * 3] * 255)},${Math.round(colors[i * 3 + 1] * 255)},${Math.round(colors[i * 3 + 2] * 255)},${dim ? 0.18 : 0.95})`;
          ctx.fillRect(X(data.px[i]) - r, Z(data.pz[i]) - r, r * 2, r * 2);
        }
      }
    }, 700); // after the layout transition finishes
    return () => clearTimeout(t);
  }, [engine, mode, enc, matches]);

  // Dynamic layer: view footprint.
  useEffect(() => {
    const c = viewRef.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== SIZE * dpr) {
      c.width = SIZE * dpr;
      c.height = SIZE * dpr;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const { s, cx, cy } = scaleRef.current;
    const fp = engine.viewFootprint();
    ctx.strokeStyle = 'rgba(106,171,241,0.9)';
    ctx.fillStyle = 'rgba(51,140,237,0.10)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    fp.corners.forEach(([x, z], i) => {
      const px = Math.max(-SIZE, Math.min(SIZE * 2, cx + x * s));
      const pz = Math.max(-SIZE, Math.min(SIZE * 2, cy + z * s));
      if (i === 0) ctx.moveTo(px, pz);
      else ctx.lineTo(px, pz);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e4e6e9';
    ctx.beginPath();
    ctx.arc(cx + fp.target[0] * s, cy + fp.target[1] * s, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }, [engine, tick]);

  const navigate = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { s, cx, cy } = scaleRef.current;
    const x = (e.clientX - rect.left - cx) / s;
    const z = (e.clientY - rect.top - cy) / s;
    engine.panTo(x, z);
  };

  return (
    <div className="overlay minimap" onPointerDown={navigate} title="Minimap: click to move the view" role="img" aria-label="Minimap of the repository layout">
      <canvas ref={baseRef} />
      <canvas ref={viewRef} />
      <span className="cap">Map</span>
    </div>
  );
}
