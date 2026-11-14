/**
 * bore.js - cuts bores (screw holes, slots, any contour) back out of a closed solid with Manifold booleans.
 * Pure data in/out: the Manifold wasm module is passed in by the caller (see csg.js loadManifold), so this file
 * has no imports of its own and also runs in node tests.
 */
import { weldMesh } from './weld.js?v=2.0.0';

/** Newell normal of a polygon given as flat xyz (not normalised length is irrelevant). */
export function loopNormal(loop) {
  const n = loop.length / 3;
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < n; i++) {
    const a = 3 * i, b = 3 * ((i + 1) % n);
    x += (loop[a + 1] - loop[b + 1]) * (loop[a + 2] + loop[b + 2]);
    y += (loop[a + 2] - loop[b + 2]) * (loop[a] + loop[b]);
    z += (loop[a] - loop[b]) * (loop[a + 1] + loop[b + 1]);
  }
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/**
 * @param {Float32Array} positions
 * @param {Uint32Array|null} indices
 * @param {Array<{id:number, loop:Float32Array, normal:number[], depth:number}>} bores
 *        normal = outward direction of the surface at the hole; depth 0 = all the way through
 * @param {{wasm:any}} ctx  Manifold module (already set up)
 * @returns {{positions?:Float32Array, indices?:Uint32Array, failed:number[], error?:string}}
 */
export function carveBores(positions, indices, bores, { wasm }) {
  const { Manifold, Mesh, CrossSection } = wasm;
  const w = weldMesh(positions, indices, 1e-4);
  const created = [];
  const track = (m) => { created.push(m); return m; };
  try {
    let solid;
    try {
      solid = track(new Manifold(new Mesh({ numProp: 3, vertProperties: w.positions, triVerts: w.indices })));
    } catch (err) {
      return { failed: bores.map((x) => x.id), error: 'notClosed' }; // Manifold refuses meshes that are not watertight
    }
    if (solid.status() !== 'NoError' || solid.isEmpty()) return { failed: bores.map((x) => x.id), error: 'notClosed' };

    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < w.positions.length; i += 3) for (let c = 0; c < 3; c++) { const x = w.positions[i + c]; if (x < mn[c]) mn[c] = x; if (x > mx[c]) mx[c] = x; }
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);

    const failed = [];
    for (const b of bores) {
      try {
        const nl = Math.hypot(...b.normal) || 1;
        const nrm = b.normal.map((x) => x / nl);
        // Right-handed frame (u, v, n)
        const a = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const dot = a[0] * nrm[0] + a[1] * nrm[1] + a[2] * nrm[2];
        let u = [a[0] - nrm[0] * dot, a[1] - nrm[1] * dot, a[2] - nrm[2] * dot];
        const ul = Math.hypot(...u); u = u.map((x) => x / ul);
        const v = [nrm[1] * u[2] - nrm[2] * u[1], nrm[2] * u[0] - nrm[0] * u[2], nrm[0] * u[1] - nrm[1] * u[0]];

        const cnt = b.loop.length / 3;
        const c = [0, 0, 0];
        for (let i = 0; i < cnt; i++) for (let k = 0; k < 3; k++) c[k] += b.loop[3 * i + k] / cnt;
        let pts = [];
        for (let i = 0; i < cnt; i++) {
          const rx = b.loop[3 * i] - c[0], ry = b.loop[3 * i + 1] - c[1], rz = b.loop[3 * i + 2] - c[2];
          const p = [rx * u[0] + ry * u[1] + rz * u[2], rx * v[0] + ry * v[1] + rz * v[2]];
          const last = pts[pts.length - 1];
          if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-6) pts.push(p);
        }
        let area = 0;
        for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
        if (area < 0) pts = pts.reverse();
        if (pts.length < 3 || Math.abs(area) < 1e-9) throw new Error('degenerate contour');

        const depth = b.depth > 0 ? b.depth : diag;
        // Outside the surface the cutter only needs to clear the rim; keep it short so it cannot touch other parts
        const out = Math.max(0.5, 0.25 * Math.sqrt(Math.abs(area)));
        const cs = track(CrossSection.ofPolygons([pts], 'NonZero'));
        if (cs.isEmpty()) throw new Error('empty contour');
        const prism = track(track(cs.extrude(depth + out)).translate([0, 0, -depth]));
        const placed = track(prism.transform([u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, nrm[0], nrm[1], nrm[2], 0, c[0], c[1], c[2], 1]));
        const next = track(Manifold.difference(solid, placed));
        if (next.status() !== 'NoError' || next.isEmpty()) throw new Error('boolean failed');
        solid = next;
      } catch (err) {
        failed.push(b.id);
      }
    }
    const mesh = solid.getMesh();
    const np = mesh.numProp, vp = mesh.vertProperties;
    const outPos = new Float32Array((vp.length / np) * 3);
    for (let i = 0, nn = vp.length / np; i < nn; i++) { outPos[3 * i] = vp[i * np]; outPos[3 * i + 1] = vp[i * np + 1]; outPos[3 * i + 2] = vp[i * np + 2]; }
    return { positions: outPos, indices: Uint32Array.from(mesh.triVerts), failed };
  } finally {
    for (const m of created) { try { m.delete?.(); } catch (e) { /* already freed */ } }
  }
}
