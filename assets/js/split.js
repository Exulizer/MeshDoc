/**
 * split.js – cut a closed solid into printable parts and add dowel joints (Manifold wasm).
 * Pure module: no three.js, no DOM. `W` is the initialised Manifold module (see csg.js loadManifold).
 * Space: MeshDoc's Y-up, millimetres.
 *
 * A cut is one of
 *   { axis, offset }                  plane normal to x / y / z (legacy form)
 *   { n:[x,y,z], d }                  any plane  n·p = d   (oblique cuts)
 *   { n, d, plug:{ u, v, hull, height } }  bounded cut: only the footprint `hull` (2D polygon in the plane's (u,v) basis),
 *                                     extruded `height` mm along n, is cut out (eye, chimney, handle ...)
 */
import { weldMesh } from './weld.js?v=2.0.0';

const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Right-handed orthonormal basis {u, v, n} for a unit normal (cyclic axes for axis-aligned normals). */
export function frameFor(nIn) {
  const n = norm3(nIn);
  const E = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], CYC = [[1, 2], [2, 0], [0, 1]];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(n[k]) > 0.999999) {
      const a = E[CYC[k][0]], b = E[CYC[k][1]];
      return n[k] > 0 ? { u: a, v: b, n: E[k] } : { u: b, v: a, n: E[k].map((x) => -x) };
    }
  }
  const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm3(cross3(n, a)); const v = cross3(n, u);
  return { u, v, n };
}

/** 4x4 column-major: world -> frame (u, v, h = n·p) */
function worldToFrame(B) {
  const m = new Array(16).fill(0); m[15] = 1;
  const rows = [B.u, B.v, B.n];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = rows[r][c];
  return m;
}
/** 4x4 column-major: frame -> world, optionally translated by t */
function frameToWorld(B, t = [0, 0, 0]) {
  const m = new Array(16).fill(0); m[15] = 1;
  const cols = [B.u, B.v, B.n];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = cols[c][r];
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2];
  return m;
}
/** frame (u, v, h) -> world point */
export function frameWorldPoint(B, u, v, h) {
  return [u * B.u[0] + v * B.v[0] + h * B.n[0], u * B.u[1] + v * B.v[1] + h * B.n[1], u * B.u[2] + v * B.v[2] + h * B.n[2]];
}

/** normalise any cut description to {n, d, basis, plug} */
export function planeOf(cut) {
  let n, d;
  if (cut.n) { n = norm3(cut.n); d = cut.d; } else { n = [0, 0, 0]; n[cut.axis] = 1; d = cut.offset; }
  const basis = frameFor(n);
  return { n: basis.n, d: dot3(n, basis.n) < 0 ? -d : d, basis, plug: cut.plug || null };
}

/** Chamfered dowel (solid of revolution), axis along n, centred on `pos`, in world coordinates. */
export function makeDowel(W, n, pos, length, radius, chamfer = 0.6) {
  const { Manifold, CrossSection } = W;
  const c = Math.min(chamfer, radius * 0.4, length * 0.2);
  const half = length / 2;
  const prof = CrossSection.ofPolygons([[[0, -half], [radius - c, -half], [radius, -half + c], [radius, half - c], [radius - c, half], [0, half]]]);
  // Manifold.revolve turns the profile's Y axis into the result's Z axis, which becomes the frame's n axis
  const rev = Manifold.revolve(prof, 40);
  const world = rev.transform(frameToWorld(frameFor(n), pos));
  rev.delete?.(); prof.delete?.();
  return world;
}

/** extra room of an INVERTED socket (socket in the upper piece, opening towards the bed when printed): radial play, entry chamfer, depth reserve */
export const INVERTED = Object.freeze({ clr: 0.1, chamfer: 0.4, deep: 0.2 });

/** a hand-placed connector is inverted when its peg sits on the lower piece (socket in the upper one); snap pegs keep their own geometry */
const isInverted = (q) => (q.fixed || 'low') === 'low' && q.type !== 'snap';

export const DEFAULT_CONNECTOR = Object.freeze({
  enabled: true,
  diameter: 5,      // mm, dowel diameter
  length: 16,       // mm, total dowel length (half goes into each part)
  clearance: 0.2,   // mm radial gap of the sockets
  zinkRelief: 0.25, zinkCount: 0, zinkWidth: 0, zinkDepth: 0, zinkAngle: 9.5, zinkDir: 'auto',   // 'zink' joint (Zinkung): count (0 = auto), width of a tail at its narrow end (0 = auto), depth (0 = auto), flank angle (0 = finger joint, ~9.5 = dovetail), slide direction 'auto' | 'cross'
  pegAir: 0.5,      // mm free room behind the end of a dowel / peg at the bottom of its socket
  wall: 1.2,        // mm minimum material around a socket
  count: 0,         // 0 = automatic (1..4 by section size)
  pegSide: 'high',  // fused pegs: 'high' = peg on the upper piece, socket in the lower (as before); 'low' = inverted (peg on the lower piece, socket in the upper); 'auto' = per connector the side with more wall room
  fused: false,     // true: the peg is part of one piece (peg on one side, socket on the other) instead of a loose dowel
  collar: true,     // thin hollow walls: print a separate inner collar ring that bridges the seam instead of a dowel
  minWall: 0,       // mm, mean wall thickness of a section below which no joint is made (glue instead); 0 = off
  minDiameter: 2,   // mm, smallest dowel the automatic reduction may use (thin walls)
  connectors: [],   // hand-placed connectors (see applyConnector)
  joint: 'dowel',   // 'none' | 'dowel' | 'lap' (Falz) | 'tongue' (Nut und Feder) | 'auto' (chosen by the wall thickness at every seam)
  lapDepth: 3,      // mm, how far a lap lip / tongue reaches into the other piece
  lapWidth: 0,      // mm, width of the lip (Falz) across the wall (0 = automatic); always kept clear of the outer wall
  tongueDepth: undefined, tongueWidth: undefined,   // same for the tongue; when undefined the lap values are used (older callers)
  separate: false,  // true: every disconnected island of a cut result becomes its own part
  // heat-set inserts (joint 'insert'); all sizes in mm
  insertD: 4.3,      // finished pocket diameter (outer diameter - undersize + printer compensation, or the value picked in the fit test)
  insertOd: 4.6,     // outer diameter of the insert (widest point of the knurl): the pocket must stay smaller, or the insert sits loose
  insertLen: 5.7,    // length of the insert
  insertAir: 1,      // mm of free room under the screw tip (between tip and pocket floor): the longest standard screw that keeps it is chosen
  insertGap: 1,      // free room between pocket floor and the insert (the melted plastic goes there)
  insertCham: 0.5,   // entry chamfer of the pocket (plastic that is pushed up by the insert finds room)
  insertThread: 3,   // M size of the insert / screw (nominal diameter)
  insertBuild: 'screw',   // 'screw' = insert in one piece, clearance hole for the screw in the other; 'stud' = an insert in both pieces, joined by a threaded stud
  insertSide: 'auto',     // piece that gets the insert in the 'screw' build: 'auto' (the thicker one) | 'high' | 'low'
  insertHead: true,  // older flag: false = no recess (same as insertHeadType 'none')
  insertHeadType: 'cyl',  // screw head recess: 'cyl' = counterbore for a socket head, 'csk' = 90 degree cone for a countersunk head, 'none'
  insertHeadPlay: 0.25,   // radial play around the head (mm)
  insertHeadSink: 0.4,    // how far the head top lies below the surface (mm)
});

/** Metric screws: clearance hole (ISO 273, medium), socket head ISO 4762 (head, headH) and countersunk head ISO 10642 (cskD = head diameter, 90 degrees) */
export const SCREWS = Object.freeze({
  2: { clear: 2.4, head: 3.8, headH: 2.0, cskD: 4.4 }, 2.5: { clear: 2.9, head: 4.5, headH: 2.5, cskD: 5.5 }, 3: { clear: 3.4, head: 5.5, headH: 3.0, cskD: 6.72 },
  4: { clear: 4.5, head: 7.0, headH: 4.0, cskD: 8.96 }, 5: { clear: 5.5, head: 8.5, headH: 5.0, cskD: 11.2 }, 6: { clear: 6.6, head: 10.0, headH: 6.0, cskD: 13.44 }, 8: { clear: 9.0, head: 13.0, headH: 8.0, cskD: 17.92 },
});
/** screw head recess in the piece with the clearance hole: radius at the surface and depth. 'cyl' = counterbore (head + play wide, head height + sink deep),
 *  'csk' = 90 degree cone (1 mm radius per 1 mm depth) whose head top lies `sink` below the surface, 'none' = head sits on the surface */
export function headRecess(thread, o) {
  const scr = SCREWS[thread] || SCREWS[3];
  const type = o.insertHead === false ? 'none' : (o.insertHeadType || 'cyl');
  const play = Math.max(0, o.insertHeadPlay ?? 0.25), sink = Math.max(0, o.insertHeadSink ?? 0.4);
  if (type === 'none') return { type, r: 0, depth: 0, sink: 0 };
  if (type === 'csk') { const r = scr.cskD / 2 + play + sink; return { type, r, depth: r - scr.clear / 2, sink }; }
  return { type: 'cyl', r: scr.head / 2 + play, depth: scr.headH + sink, sink };
}
/** Common screw lengths (mm) */
export const SCREW_LENGTHS = Object.freeze([4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 30, 35, 40, 45, 50, 60]);

/** Heat-set insert presets: typical outer diameter (widest point of the knurl) and length. No-name inserts differ: measure yours, the fit test decides. */
export const INSERT_PRESETS = Object.freeze({
  m2: { thread: 2, od: 3.8, len: 4 }, m25: { thread: 2.5, od: 4.2, len: 4.5 }, m3s: { thread: 3, od: 4.6, len: 4 }, m3: { thread: 3, od: 4.6, len: 5.7 },
  m4: { thread: 4, od: 6.2, len: 8.1 }, m5: { thread: 5, od: 7.0, len: 9.5 }, m6: { thread: 6, od: 8.6, len: 12.7 }, m8: { thread: 8, od: 10.6, len: 14.5 },
});
/** printed holes come out smaller than modelled: starting compensation by nozzle (mm) and by material (mm, small) */
export const NOZZLE_COMP = Object.freeze({ 0.2: 0.1, 0.4: 0.2, 0.6: 0.3 });
export const MATERIAL_COMP = Object.freeze({ pla: 0, petg: 0.03, abs: 0.06, nylon: 0.07 });

/** pocket diameter to model: outer diameter of the insert minus the undersize (the insert must press into the plastic), plus the printer compensation (printed holes come out smaller); rounded to 0.05; a picked value (custom > 0) wins */
export function insertPocketDiameter({ od, under = 0.5, nozzle = 0.4, material = 'pla', custom = 0 }) {
  if (custom > 0) return Math.round(custom * 100) / 100;
  const comp = (NOZZLE_COMP[nozzle] ?? 0.2) + (MATERIAL_COMP[material] ?? 0);
  return Math.round((od - under + comp) * 20) / 20;
}
/** wall that must stay around an insert pocket: grows with the insert (>= 1.6 mm = 3-4 perimeters) */
export const insertWallMin = (hole) => Math.round(Math.max(1.6, 0.35 * hole) * 10) / 10;
/** effective wall around a pocket: the wall setting, but never below what the insert size needs (the pocket is the datasheet hole + compensation, ~0.2 mm larger) */
export const insertWallFor = (o) => Math.max(o.wall, insertWallMin(o.insertD - 0.2));
/** pocket depth: insert length plus the free room below it */
export const insertDepth = (o) => Math.round((o.insertLen + o.insertGap) * 100) / 100;
/** threaded stud between two inserts: it must fit into both (2 x insert length) with a little play */
export function studLength(o) { let L = 0; for (const l of SCREW_LENGTHS) if (l <= 2 * o.insertLen - 0.6 + 1e-9) L = l; return L; }
/** largest standard screw that leaves `insertAir` (default 1 mm) of free room between its tip and the pocket floor: seam-to-head-floor `thick` + insert length + gap, minus that air */
export function screwLength(thick, o) {
  const max = thick + o.insertLen + o.insertGap - (o.insertAir ?? 1);
  let L = 0; for (const l of SCREW_LENGTHS) if (l <= max + 1e-9) L = l;
  return { L, engage: Math.round((L - thick) * 10) / 10 };
}

export function toArrays(m) {
  const mesh = m.getMesh();
  const np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { positions[i * 3] = vp[i * np]; positions[i * 3 + 1] = vp[i * np + 1]; positions[i * 3 + 2] = vp[i * np + 2]; }
  return { positions, indices: new Uint32Array(mesh.triVerts) };
}

/**
 * Build a Manifold solid from raw triangles. Vertices are welded first; inverted winding is corrected.
 * @returns {{solid?:object, status:string, volume?:number, flipped?:boolean}}
 */
export function buildSolid(W, positions, indices) {
  const { Manifold, Mesh } = W;
  const w = weldMesh(positions, indices, 1e-4);
  const make = (tri) => new Manifold(new Mesh({ numProp: 3, vertProperties: w.positions, triVerts: tri }));
  let m;
  try { m = make(w.indices); } catch (e) { return { status: 'Invalid' }; }
  let status = m.status();
  if (status === 'NoError' && m.volume() < 0) {
    m.delete();
    const flipped = new Uint32Array(w.indices.length);
    for (let i = 0; i < w.indices.length; i += 3) { flipped[i] = w.indices[i]; flipped[i + 1] = w.indices[i + 2]; flipped[i + 2] = w.indices[i + 1]; }
    m = make(flipped); status = m.status();
    return status === 'NoError' && !m.isEmpty() ? { solid: m, status, volume: m.volume(), flipped: true } : { status };
  }
  if (status !== 'NoError' || m.isEmpty()) { m.delete?.(); return { status: status === 'NoError' ? 'Empty' : status }; }
  return { solid: m, status, volume: m.volume() };
}


/** ray parity point-in-mesh test (closed triangle mesh) */
export function pointInArrays(P, I, p) {
  const d = [0.99989, 0.01371, 0.00713]; let hits = 0;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2]; if (Math.abs(det) < 1e-12) continue;
    const f = 1 / det, sv = [p[0] - P[a], p[1] - P[a + 1], p[2] - P[a + 2]];
    const u = f * (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]); if (u < 0 || u > 1) continue;
    const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]];
    const v = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]); if (v < 0 || u + v > 1) continue;
    if (f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) > 1e-9) hits++;
  }
  return hits % 2 === 1;
}

/** volume centroid of a closed triangle mesh (used to recognise "the same part" after earlier cuts changed) */
export function centroidOfArrays(P, I) {
  let vol = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    const v = (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    vol += v; cx += v * (P[a] + P[b] + P[c]) / 4; cy += v * (P[a + 1] + P[b + 1] + P[c + 1]) / 4; cz += v * (P[a + 2] + P[b + 2] + P[c + 2]) / 4;
  }
  return Math.abs(vol) > 1e-9 ? [cx / vol, cy / vol, cz / vol] : [P[0], P[1], P[2]];
}

/** a point that surely lies inside a closed mesh: the volume centroid, else the middle of the first inside stretch of a line through it */
export function interiorPoint(P, I) {
  let vol = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    const v = (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    vol += v; cx += v * (P[a] + P[b] + P[c]) / 4; cy += v * (P[a + 1] + P[b + 1] + P[c + 1]) / 4; cz += v * (P[a + 2] + P[b + 2] + P[c + 2]) / 4;
  }
  const c = Math.abs(vol) > 1e-9 ? [cx / vol, cy / vol, cz / vol] : [P[0], P[1], P[2]];
  if (pointInArrays(P, I, c)) return c;
  // line along y through the centroid: crossings of the triangles
  const ys = [];
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, cc = I[i + 2] * 3;
    const x0 = P[a], z0 = P[a + 2], x1 = P[b], z1 = P[b + 2], x2 = P[cc], z2 = P[cc + 2];
    const den = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2); if (Math.abs(den) < 1e-12) continue;
    const l0 = ((z1 - z2) * (c[0] - x2) + (x2 - x1) * (c[2] - z2)) / den, l1 = ((z2 - z0) * (c[0] - x2) + (x0 - x2) * (c[2] - z2)) / den, l2 = 1 - l0 - l1;
    if (l0 < 0 || l1 < 0 || l2 < 0) continue;
    ys.push(l0 * P[a + 1] + l1 * P[b + 1] + l2 * P[cc + 1]);
  }
  ys.sort((x, y) => x - y);
  for (let k = 0; k + 1 < ys.length; k++) { const m = [c[0], (ys[k] + ys[k + 1]) / 2, c[2]]; if (ys[k + 1] - ys[k] > 1e-4 && pointInArrays(P, I, m)) return m; }
  return c;
}

/** Bounding-box range of a solid along a direction. */
export function extent(solid, n) {
  const b = solid.boundingBox();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]];
    const h = dot3(p, n); if (h < lo) lo = h; if (h > hi) hi = h;
  }
  return [lo, hi];
}

/** Cross-section (in the frame u,v) of `solid` at height h along the plane normal. Caller deletes the result. */
export function sectionAt(solid, plane, h = plane.d) {
  const f = solid.transform(worldToFrame(plane.basis));
  const s = f.slice(h);
  f.delete?.();
  return s;
}

const polyArea = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return a / 2; };
const inPoly = (poly, x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
/** point-in-region for polygons with holes (even-odd) */
const inRegion = (polys, x, y) => { let c = false; for (const p of polys) if (inPoly(p, x, y)) c = !c; return c; };

/**
 * Connector centres for one connected section component.
 * The centres must lie inside `section.offset(-(r + wall))` so a socket always keeps `wall` mm of material around it.
 * @returns {Array<[number, number]>} frame coordinates (u, v)
 */
export function planConnectors(section, { diameter, wall, count, clearance = 0 }) {
  const r = diameter / 2;
  const inner = section.offset(-(r + clearance + wall), 'Miter');
  if (inner.isEmpty()) { inner.delete?.(); return { centers: [], reason: 'tooSmall' }; }
  const polys = inner.toPolygons();
  const b = inner.bounds();
  const area = section.area();
  inner.delete?.();
  // grid of admissible points
  const step = Math.max(r * 0.5, 0.5);
  const pts = [];
  for (let x = b.min[0]; x <= b.max[0] + 1e-9; x += step) for (let y = b.min[1]; y <= b.max[1] + 1e-9; y += step) if (inRegion(polys, x, y)) pts.push([x, y]);
  if (!pts.length) {
    // thin sliver: fall back to the polygon vertices' centroid
    let cx = 0, cy = 0, n = 0; for (const p of polys) for (const q of p) { cx += q[0]; cy += q[1]; n++; }
    return n ? { centers: [[cx / n, cy / n]] } : { centers: [], reason: 'tooSmall' };
  }
  // how many joints: by section size relative to the dowel
  let n = count > 0 ? count : Math.max(1, Math.min(4, Math.round(area / (Math.PI * (4 * r) * (4 * r) * 0.6))));
  if (area < Math.PI * (3 * r) * (3 * r)) n = Math.min(n, 1);
  // first: the point deepest inside (largest distance to the boundary) ~ closest to the centroid of the admissible region
  let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  let first = pts[0], bd = Infinity;
  for (const p of pts) { const d = (p[0] - cx) ** 2 + (p[1] - cy) ** 2; if (d < bd) { bd = d; first = p; } }
  let centers = [first], sym = false;
  const minDist = diameter * 2.6;
  if (n >= 2) {
    // Symmetric layout in the principal frame of the admissible region: 2 on the long axis, 3 as a triangle, 4 as a rectangle.
    // (Farthest-point sampling alone gave "centre + three corners": irregular and lopsided.)
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of pts) { const dx = p[0] - cx, dy = p[1] - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), e1 = [Math.cos(ang), Math.sin(ang)], e2 = [-e1[1], e1[0]];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const poly of polys) for (const p of poly) { const a = p[0] * e1[0] + p[1] * e1[1], b2 = p[0] * e2[0] + p[1] * e2[1]; if (a < a0) a0 = a; if (a > a1) a1 = a; if (b2 < b0) b0 = b2; if (b2 > b1) b1 = b2; } // exact polygon extent (the sample grid is not symmetric)
    const ma = (a0 + a1) / 2, mb = (b0 + b1) / 2, ha = (a1 - a0) / 2, hb = (b1 - b0) / 2;
    const k = 0.62; // how far towards the edge of the admissible region (it already keeps the wall)
    const layouts = { 2: [[-1, 0], [1, 0]], 3: [[-1, -0.8], [1, -0.8], [0, 0.9]], 4: [[-1, -1], [1, -1], [1, 1], [-1, 1]] };
    // too many for the room: try fewer, always symmetric, before giving up on the layout
    for (let nn = Math.min(n, 4); nn >= 2 && !sym; nn--) {
      const T = layouts[nn], lay = [];
      for (const [ta, tb] of T) {
        const a = ma + ta * k * ha, b2 = mb + tb * k * hb, tx = a * e1[0] + b2 * e2[0], ty = a * e1[1] + b2 * e2[1];
        if (inRegion(polys, tx, ty)) { lay.push([tx, ty]); continue; } // exact, symmetric position
        let bp = null, bdist = Infinity; for (const p of pts) { const d = (p[0] - tx) ** 2 + (p[1] - ty) ** 2; if (d < bdist) { bdist = d; bp = p; } }
        if (bp) lay.push(bp);
      }
      let ok = lay.length === T.length;
      for (let i = 0; ok && i < lay.length; i++) for (let j = i + 1; j < lay.length; j++) if (Math.hypot(lay[i][0] - lay[j][0], lay[i][1] - lay[j][1]) < minDist) ok = false;
      if (ok) { centers = lay; sym = true; }
    }
  }
  // fallback / extra: farthest-point sampling, never closer than 2.6 d
  while (!sym && centers.length < n) {
    let best = null, bestD = -1;
    for (const p of pts) {
      let d = Infinity; for (const c of centers) d = Math.min(d, Math.hypot(p[0] - c[0], p[1] - c[1]));
      if (d > bestD) { bestD = d; best = p; }
    }
    if (!best || bestD < minDist) break;
    centers.push(best);
  }
  // with two joints use the farthest pair, centred on the section: spread symmetrically
  return { centers, pool: pts, centroid: [cx, cy], minDist };
}

/** Cylinder along the frame's h axis, from h0 to h1 at (u, v); returned in WORLD coordinates. */
function cylinderWorld(W, B, u, v, h0, h1, radius, segments = 40) {
  const { Manifold } = W;
  const c = Manifold.cylinder(h1 - h0, radius, radius, segments, false).translate([u, v, h0]);
  const w = c.transform(frameToWorld(B));
  c.delete?.();
  return w;
}

/** cone along the frame's h axis (root radius r0 at h0, tip radius r1 at h1) at (u, v); returned in WORLD coordinates */
function coneWorld(W, B, u, v, h0, h1, r0, r1, segments = 40) {
  const c = W.Manifold.cylinder(h1 - h0, r0, r1, segments, false).translate([u, v, h0]);
  const w = c.transform(frameToWorld(B));
  c.delete?.();
  return w;
}

/** The solid prism of a bounded cut: footprint polygon extruded along n from the plane. Caller deletes it. */
function makePrism(W, plane) {
  const { CrossSection } = W;
  const p = plane.plug;
  const cs = CrossSection.ofPolygons([p.hull]);
  const ex = cs.extrude(p.height + 0.5).translate([0, 0, plane.d - 0.0]);
  cs.delete?.();
  const B = { u: p.u, v: p.v, n: plane.n };
  let w = ex.transform(frameToWorld(B));
  ex.delete?.();
  // parts that sit on this one and are cut out by their own cut (a chimney on a cabin roof) are not taken along
  for (const e of p.exclude || []) {
    const sub = makePrism(W, planeOf(e));
    const rest = w.subtract(sub);
    sub.delete?.(); w.delete?.(); w = rest;
  }
  // the top follows a (sloped) surface, e.g. the roof under a chimney: only what lies below the cap plane is kept
  if (p.cap) {
    const [above, below] = w.splitByPlane(p.cap.n, p.cap.d);
    above.delete?.(); w.delete?.(); w = below;
  }
  return w;
}

/** how deep (mm) a socket may go on one side without breaking through the part, in steps; 0 if even the minimum doesn't fit */
function fitDepth(W, B, part, sideSign, u, v, h, radius, wall, wantDepth, minDepth = 4) {
  for (let d = wantDepth; d >= minDepth - 1e-9; d -= 1) {
    // test volume: socket plus the wall all around and below must lie inside the part (on that side of the plane)
    const h0 = sideSign > 0 ? h : h - d - wall;
    const h1 = sideSign > 0 ? h + d + wall : h;
    const test = cylinderWorld(W, B, u, v, h0, h1, radius + wall, 24);
    const outside = test.subtract(part);
    const vol = outside.volume();
    const testVol = test.volume();
    test.delete?.(); outside.delete?.();
    // the plane face itself is open (the neighbour part continues there), so only count what sticks out sideways/below
    if (vol < 0.0025 * testVol) return d;
  }
  return 0;
}

/**
 * Inner collar for a thin hollow wall: a ring that lies INSIDE the cavity against the inner wall and reaches `depth` mm over the seam to both sides.
 * The walls stay untouched (no groove), so it works with 1-2 mm walls. It is printed as a separate part and glued in.
 * Returns null when the section has no cavity or the ring would hit material (inner ribs, decks ...) even at 2 mm depth.
 */
function makeCollar(W, comp, plane, high, low, thick, opt) {
  const { CrossSection } = W;
  const polys = comp.toPolygons();
  const outer = polys.filter((p) => polyArea(p) > 0);
  if (!outer.length || outer.length === polys.length) return null; // no hole = no cavity
  const fill = CrossSection.ofPolygons(outer.map((p) => p));
  const cav = fill.subtract(comp); fill.delete?.();
  const clr = Math.max(0.1, opt.clearance / 2), tw = Math.max(1.2, Math.min(2, thick));
  const a = cav.offset(-clr), b = cav.offset(-clr - tw); cav.delete?.();
  const ring = a.subtract(b); a.delete?.(); b.delete?.();
  if (!(ring.area() > 1)) { ring.delete?.(); return null; }
  const B = plane.basis;
  let result = null;
  for (let d = Math.min(5, opt.length / 2); d >= 2 - 1e-9 && !result; d -= 1) {
    const ex = ring.extrude(2 * d).translate([0, 0, plane.d - d]);
    const solid = ex.transform(frameToWorld(B)); ex.delete?.();
    let hit = 0;
    for (const half of [high, low]) { const x = solid.intersect(half); hit += x.volume(); x.delete?.(); }
    if (hit < 0.02 * solid.volume()) result = { solid, depth: d };
    else solid.delete?.();
  }
  ring.delete?.();
  if (!result) return null;
  return { depth: result.depth, part: { solid: result.solid, insert: true, cutFaces: [{ n: plane.n.map((x) => -x), area: result.solid.volume() / (2 * result.depth) }] } };
}

/** extrude a 2D section (plane frame) between heights h0..h1 (plane-frame h = n·p) into world space; null when empty */
function bandSolid(W, plane, cs, h0, h1) {
  if (!(cs.area() > 1e-3)) return null;
  const ex = cs.extrude(h1 - h0).translate([0, 0, h0]);
  const w = ex.transform(frameToWorld(plane.basis));
  ex.delete?.();
  return w;
}

/** the part of a section component whose distance from the OUTER outline lies between a and b (mm; a < 0 reaches a bit outside) */
function wallBand(W, comp, fill, a, b) {
  const A = fill.offset(-a, 'Round'), B = fill.offset(-b, 'Round');
  const ring = A.subtract(B), band = ring.intersect(comp);
  A.delete?.(); B.delete?.(); ring.delete?.();
  return band;
}

/** width of the lip (Falz) or tongue across the wall: automatic (req = 0) or the wanted value, kept clear of the outer wall (>= 0.8 mm stays) */
function seamWidth(kind, thick, c, req) {
  const hw = thick / 2;
  if (kind === 'lap') {   // lip = inner part of the wall: its width is limited so the outer part of the wall keeps 0.8 mm
    if (!(req > 0)) return { w: hw, limited: false };
    const w = Math.min(Math.max(req, Math.min(hw, 0.8)), Math.max(hw, thick - 0.8));
    return { w, limited: req > w + 0.05 };
  }
  const auto = Math.min(2.5, Math.max(0.8, (thick - 2 * c) / 3));   // tongue: both walls beside the groove keep 0.8 mm
  if (!(req > 0)) return { w: auto, limited: false };
  const w = Math.min(Math.max(req, 0.8), Math.max(auto, thick - 2 * c - 1.6));
  return { w, limited: req > w + 0.05 };
}

/**
 * Thin walls: the seam gets a lip (Falz / half lap) or a tongue-and-groove along the wall instead of a dowel.
 *   lap:    the outer half of the wall is taken off the upper piece (rabbet) and stands up as a lip on the lower piece
 *   tongue: a thin tongue (middle third of the wall) stands up from the lower piece, the upper piece gets the groove (tongue + clearance)
 * The lip/tongue belongs to the lower piece, so nothing is loose. Returns {high, low} (new solids; the old ones are deleted) or null.
 */
function makeSeamJoint(W, kind, comp, plane, high, low, thick, opt, depth) {
  const { CrossSection } = W;
  const polys = comp.toPolygons();
  const outer = polys.filter((p) => polyArea(p) > 0);
  if (!outer.length) return null;
  const fill = CrossSection.ofPolygons(outer);
  const c = opt.clearance, hw = thick / 2, L = depth;
  let cutBand, addBand, addTop, cutBottom, usedW, limited = false;
  if (kind === 'lap') {
    // the lip is the INNER part of the wall: the outer edge of the seam then runs exactly on the cut plane (colour change = cut plane)
    const sw = seamWidth('lap', thick, c, opt.lapWidth); usedW = sw.w; limited = sw.limited;
    cutBand = wallBand(W, comp, fill, thick - sw.w, 1e4);
    addBand = wallBand(W, comp, fill, thick - sw.w + c, 1e4);
    addTop = L - c; cutBottom = L;
  } else {
    const sw = seamWidth('tongue', thick, c, opt.tongueWidth ?? opt.lapWidth), tw = sw.w; limited = sw.limited;
    usedW = tw;
    cutBand = wallBand(W, comp, fill, hw - tw / 2 - c, hw + tw / 2 + c);
    addBand = wallBand(W, comp, fill, hw - tw / 2, hw + tw / 2);
    addTop = L; cutBottom = L + c + 0.15;
  }
  fill.delete?.();
  const cutSolid = bandSolid(W, plane, cutBand, plane.d - 0.01, plane.d + cutBottom);
  const addSolid = bandSolid(W, plane, addBand, plane.d - 0.02, plane.d + addTop);
  cutBand.delete?.(); addBand.delete?.();
  if (!cutSolid || !addSolid) { cutSolid?.delete?.(); addSolid?.delete?.(); return null; }
  const h2 = high.subtract(cutSolid), l2 = low.add(addSolid);
  cutSolid.delete?.(); addSolid.delete?.(); high.delete?.(); low.delete?.();
  return { high: h2, low: l2, width: usedW, limited };
}

/**
 * Zinkung: finger joint (angle 0) or dovetail (angle > 0) across the cut. The pieces interlock like a comb; the tails belong to the LOWER piece
 * (taken out of the upper one), the upper piece gets matching pockets (tail + clearance). Tails and pockets run in a straight line over the whole face
 * (the slide axis), so the pieces always slide together. Returns {high, low, ...info} (old solids deleted) or null.
 * spec: {axis:'u'|'v' (slide axis), n, tail, depth, angle, center (hand-placed: one tail at this position across the slide axis)}
 */
function makeZink(W, plane, high, low, opt, spec = {}) {
  const { CrossSection } = W, B = plane.basis, d = plane.d;
  const toF = worldToFrame(B);
  const bb = (sol) => { const f = sol.transform(toF), b = f.boundingBox(); f.delete?.(); return b; };
  const bh = bb(high), bl = bb(low);
  const ext = [0, 1].map((k) => [Math.min(bh.min[k], bl.min[k]), Math.max(bh.max[k], bl.max[k])]);
  let sAx = spec.axis === 'u' ? 0 : spec.axis === 'v' ? 1 : (ext[0][1] - ext[0][0] <= ext[1][1] - ext[1][0] ? 0 : 1);   // auto: slide along the SHORTER side, so the teeth sit across the longer one
  if (!spec.axis && opt.zinkDir === 'cross') sAx = 1 - sAx;
  const wAx = 1 - sAx, [w0, w1] = ext[wAx], [s0, s1] = ext[sAx], Wd = w1 - w0;
  const c = Math.max(0, opt.clearance || 0), single = Number.isFinite(spec.center);
  let tn = Math.tan((Math.min(20, Math.max(0, Number(spec.angle ?? opt.zinkAngle ?? 9.5))) * Math.PI) / 180);
  const n = single ? 1 : Math.max(1, Math.min(15, Math.round(spec.n > 0 ? spec.n : (opt.zinkCount > 0 ? opt.zinkCount : Math.max(1, Math.min(9, Math.round(Wd / 18)))))));
  const P = single ? Infinity : Wd / n;
  let depth = spec.depth > 0 ? spec.depth : (opt.zinkDepth > 0 ? opt.zinkDepth : single ? Math.min(10, Math.max(5, (spec.tail || 8))) : Math.min(12, Math.max(5, 0.8 * P)));
  const room = 0.45 * Math.min(bh.max[2] - d, d - bl.min[2]);
  let limited = false, adjusted = false;
  if (depth > room) { depth = room; limited = spec.depth > 0 || opt.zinkDepth > 0; }   // only a depth the user asked for is reported as limited
  if (depth < 2) return null;
  let wb = spec.tail > 0 ? spec.tail : (opt.zinkWidth > 0 ? opt.zinkWidth : single ? 8 : Math.max(2, P * 0.5 - depth * tn));
  if (!single) {   // the wide end of a tail must leave a pin of >= 1.2 mm (plus clearance) to the next tail
    const free = P - 1.2 - 2 * c;
    if (wb + 2 * depth * tn > free) {
      adjusted = true;
      wb = Math.max(2, Math.min(wb, free - 2 * depth * tn));
      if (wb + 2 * depth * tn > free) tn = Math.max(0, (free - wb) / (2 * depth));
    }
  }
  const ww = wb + 2 * depth * tn;
  const polys = [], cis = [];
  for (let i = 0; i < n; i++) {
    const ci = single ? spec.center : w0 + (i + 0.5) * P;
    cis.push(ci);
    polys.push([[ci - wb / 2, d - 0.5], [ci + wb / 2, d - 0.5], [ci + ww / 2, d + depth], [ci - ww / 2, d + depth]]);
  }
  const csT = CrossSection.ofPolygons(polys), csP = csT.offset(c, 'Miter'), csE = c > 0 ? csT.offset(Math.max(c * 3, 0.7), 'Miter') : null;   // csE: the gap drawn larger in the 3D view (a real 0.2 mm is invisible there)
  const len = s1 - s0 + 4, sMid = (s0 + s1) / 2;
  // profile (w, h) extruded along the slide axis; the matrices map extrusion (x, y, z) to frame (u, v, h) without mirroring
  const M = sAx === 1 ? [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, sMid, 0, 1] : [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, sMid, 0, 0, 1];
  const mk = (cs) => { const e = cs.extrude(len).translate([0, 0, -len / 2]), f = e.transform(M), w = f.transform(frameToWorld(B)); e.delete?.(); f.delete?.(); return w; };
  // relief notch: a tiny triangular undercut (base on the tail flank, apex pointing to the tail centre, floor = the seam plane, nothing below the seam) at both sides of every tail root, so the sharp edge of the pocket does not press into the (print-rounded) inside corner
  const rel = Math.max(0, Math.min(0.8, Number(spec.relief ?? opt.zinkRelief ?? 0.25) || 0));
  const sl = depth * tn / (depth + 0.5), xf = (y) => sl * (y - d + 0.5);   // the tail flank runs at the dovetail angle: the outer edge of the notch follows it, so no thin wall is left beside the notch (only the depth r of the notch changes, never the angle)
  const notchCS = (r) => { const e = Math.min(0.15, r * 0.3); return CrossSection.ofPolygons(cis.flatMap((ci) => [[[ci - wb / 2 - xf(d) - e, d], [ci - wb / 2 - xf(d) + r, d], [ci - wb / 2 - xf(d + r / 2) - e, d + r / 2]], [[ci + wb / 2 + xf(d + r / 2) + e, d + r / 2], [ci + wb / 2 + xf(d) - r, d], [ci + wb / 2 + xf(d) + e, d]]])); };
  const tail = mk(csT), pocket = mk(csP), pocketE = csE ? mk(csE) : null;
  let notch = null, notchE = null;
  if (rel > 0) { const a = notchCS(rel), b = notchCS(Math.max(rel * 3, 0.7)); notch = mk(a); notchE = mk(b); a.delete?.(); b.delete?.(); }
  csT.delete?.(); csP.delete?.(); csE?.delete?.();
  const moved = high.intersect(tail);
  if (!(moved.volume() > 0.5)) { moved.delete?.(); tail.delete?.(); pocket.delete?.(); pocketE?.delete?.(); notch?.delete?.(); notchE?.delete?.(); return null; }
  // the free room (clearance) around every tail, for the 3D view: what the pocket takes out of the upper piece beyond the tail
  let gap = null, notchMesh = null;
  const sv0 = sAx === 0 ? B.u : B.v;
  const meshOf = (sol) => {
    const gm = sol.getMesh(), np = gm.numProp, vp = gm.vertProperties, nv = vp.length / np, gp = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) { gp[i * 3] = vp[i * np]; gp[i * 3 + 1] = vp[i * np + 1]; gp[i * 3 + 2] = vp[i * np + 2]; }
    // the two end caps (faces across the slide direction) are left out: seen through the translucent walls they would show up as a second, smaller triangle
    const tv = gm.triVerts, keep = [], hOf = (k) => gp[k] * B.n[0] + gp[k + 1] * B.n[1] + gp[k + 2] * B.n[2];
    let hMin = Infinity; for (let i = 0; i < nv; i++) hMin = Math.min(hMin, hOf(i * 3));   // the floor of the free room lies in the seam plane: left open, so nothing closes the gap below the notch
    for (let t = 0; t < tv.length; t += 3) {
      const a = tv[t] * 3, b = tv[t + 1] * 3, c = tv[t + 2] * 3;
      const e1 = [gp[b] - gp[a], gp[b + 1] - gp[a + 1], gp[b + 2] - gp[a + 2]], e2 = [gp[c] - gp[a], gp[c + 1] - gp[a + 1], gp[c + 2] - gp[a + 2]];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], ln = Math.hypot(...n) || 1;
      const floor = Math.abs((n[0] * B.n[0] + n[1] * B.n[1] + n[2] * B.n[2]) / ln) > 0.99 && hOf(a) < hMin + 1e-3 && hOf(b) < hMin + 1e-3 && hOf(c) < hMin + 1e-3;
      if (!floor && Math.abs((n[0] * sv0[0] + n[1] * sv0[1] + n[2] * sv0[2]) / ln) < 0.99) keep.push(tv[t], tv[t + 1], tv[t + 2]);
    }
    return nv > 0 && nv < 60000 && keep.length ? { p: gp, i: new Uint32Array(keep) } : null;
  };
  try {
    // the free room is measured against the tail WITH its notch (true size, so it lies exactly on the real notch and does not show up as a second, smaller triangle): the wall of the tail therefore ends above the notch, and the notch is part of the free room
    const g0 = high.intersect(pocketE || pocket), tN = notch ? tail.subtract(notch) : null, g1 = g0.subtract(tN || tail);
    gap = meshOf(g1); g0.delete?.(); g1.delete?.(); tN?.delete?.();
  } catch (_) { gap = null; notchMesh = null; }
  const h2 = high.subtract(pocket);
  let l2 = low.add(moved);
  if (notch) { const l3 = l2.subtract(notch); l2.delete?.(); l2 = l3; }
  pocketE?.delete?.(); notch?.delete?.(); notchE?.delete?.();
  moved.delete?.(); tail.delete?.(); pocket.delete?.(); high.delete?.(); low.delete?.();
  const sv = sAx === 0 ? B.u : B.v;
  return { high: h2, low: l2, n, tail: Math.round(wb * 10) / 10, tailEnd: Math.round(ww * 10) / 10, depth: Math.round(depth * 10) / 10, angle: Math.round(Math.atan(tn) * 1800 / Math.PI) / 10, axis: sAx === 0 ? 'u' : 'v', dir: sv.slice(), limited, adjusted, span: Math.round(Wd * 10) / 10, relief: rel, gap, notchMesh };
}


/**
 * Corner joint (Eckverbindung): two walls meet at 90 degrees and the cut is the miter plane between them. In the corner block (the square where the walls overlap) the pieces
 * alternate along the corner edge like a box joint: the lower piece owns the tails (finger joint, or dovetail with angle > 0), the upper piece owns the pins between them.
 * Everything is built along the three world axes: e = corner edge (lies in the plane), a = lower wall direction towards the corner, b = upper wall direction. Returns {high, low, n, ...} or null.
 */
const dotV = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const kwFree = (b) => b?.kw?.delete?.();
function makeEcke(W, plane, high, low, opt) {
  const { CrossSection, Manifold } = W, n = plane.n, d = plane.d, B = plane.basis;
  const unit = (k, sgn) => { const v = [0, 0, 0]; v[k] = sgn; return v; }, cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const c = Math.max(0, opt.clearance || 0);
  const mat = (cols) => { const m = new Array(16).fill(0); m[15] = 1; for (let cI = 0; cI < 3; cI++) for (let r = 0; r < 3; r++) m[cI * 4 + r] = cols[cI][r]; return m; };
  const inv = (cols) => { const m = new Array(16).fill(0); m[15] = 1; for (let r = 0; r < 3; r++) for (let cI = 0; cI < 3; cI++) m[cI * 4 + r] = cols[r][cI]; return m; };
  const U = high.add(low);
  // the seam face: a thin slab of the model at the plane. It must be one straight wall (a rectangle), otherwise there is no corner to join
  const secL = sectionAt(low, plane, d - 0.01), secH = sectionAt(high, plane, d + 0.01), seam = secL.intersect(secH);   // only what both pieces share: the real seam face
  secL.delete?.(); secH.delete?.();
  const slab = seam.area() > 1e-3 ? bandSolid(W, plane, seam, d - 0.02, d + 0.02) : null;
  const seamArea = seam.area(); seam.delete?.();
  if (!slab) { U.delete?.(); return { error: 'shape' }; }
  const area = seamArea;
  const bbIn = (sol, cols) => { const f = sol.transform(inv(cols)), g = f.getMesh(), np = g.numProp, vp = g.vertProperties, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < g.triVerts.length; i++) { const o = g.triVerts[i] * np; for (let k = 0; k < 3; k++) { const v = vp[o + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } } f.delete?.(); return { min: mn, max: mx }; };   // exact bounds of the used vertices
  const flat = Math.max(...n.map(Math.abs)) > 0.999;
  const cands = [];
  if (flat) {
    const ia = n.findIndex((x) => Math.abs(x) > 0.999), others = [0, 1, 2].filter((k) => k !== ia);
    for (const [ie, ib] of [[others[0], others[1]], [others[1], others[0]]]) { const e = unit(ie, 1), a = unit(ia, n[ia] > 0 ? 1 : -1), b0 = unit(ib, 1), det = dotV(e, cross3(a, b0)); cands.push({ e, a, b: det < 0 ? b0.map((x) => -x) : b0 }); }   // right-handed frame
  } else {
    let ei = 0; for (let k = 1; k < 3; k++) if (Math.abs(n[k]) < Math.abs(n[ei])) ei = k;
    if (Math.abs(n[ei]) <= 0.2) {
      const rest = [0, 1, 2].filter((k) => k !== ei);
      for (const [ia, ib] of [[rest[0], rest[1]], [rest[1], rest[0]]]) if (Math.abs(n[ia]) >= 0.2 && Math.abs(n[ib]) >= 0.2) cands.push({ e: unit(ei, 1), a: unit(ia, n[ia] > 0 ? 1 : -1), b: unit(ib, n[ib] > 0 ? -1 : 1) });
    }
  }
  let best = null;
  for (const cd of cands) {
    const cols = [cd.e, cd.a, cd.b], bs = bbIn(slab, cols);
    const K = { e0: bs.min[0], e1: bs.max[0], b0: bs.min[2], b1: bs.max[2], a0: bs.min[1], a1: bs.max[1] };
    if (flat) {
      // the corner block reaches from the plane through the thickness of the other piece, over the footprint of the wall end
      const a0 = dotV(cd.a, n) * d, probe = Manifold.cube([K.e1 - K.e0, 500, K.b1 - K.b0], false).translate([K.e0, a0 + 0.01, K.b0]), pw = probe.transform(mat(cols)); probe.delete?.();
      const hit = high.intersect(pw); pw.delete?.();
      const hb = hit.volume() > 1e-3 ? bbIn(hit, cols) : null; hit.delete?.();
      if (!hb) continue;
      K.a0 = a0; K.a1 = hb.max[1];
      // the pins of the upper piece hang on its own body: that body must continue beyond the block in b, so the stripes alternate across the other direction
      { const cb = (z0) => { const q = Manifold.cube([K.e1 - K.e0, Math.max(0.2, K.a1 - K.a0 - 0.2), 1], false).translate([K.e0, a0 + 0.1, z0]), qw = q.transform(mat(cols)); q.delete?.(); const h = high.intersect(qw); qw.delete?.(); const v = h.volume() > 1e-3; h.delete?.(); return v; };
        K.cont = cb(K.b1 + 0.2) || cb(K.b0 - 1.2); }
      // the finger block lies in the thinner piece (the "plate"): when that is the lower one, the roles are swapped and the joint is built the other way round
      if (!opt._swapped) {
        const pl = Manifold.cube([K.e1 - K.e0, 500, K.b1 - K.b0], false).translate([K.e0, -500 - 0.01, K.b0]).translate([0, a0, 0]), plw = pl.transform(mat(cols)); pl.delete?.();
        const lh = low.intersect(plw); plw.delete?.();
        const lb = lh.volume() > 1e-3 ? bbIn(lh, cols) : null; lh.delete?.();
        if (lb && a0 - lb.min[1] < K.a1 - K.a0 - 0.5) {
          kwFree(best); slab.delete?.(); U.delete?.();
          const fl = planeOf({ n: n.map((x) => -x), d: -d }), r = makeEcke(W, fl, low, high, { ...opt, _swapped: true });
          return r && !r.error ? { ...r, high: r.low, low: r.high, faceHigh: r.faceLow, faceLow: r.faceHigh } : r;
        }
      }
    }
    if (!(K.a1 - K.a0 > 1 && K.b1 - K.b0 > 1 && K.e1 - K.e0 > 2)) continue;
    // straight wall check: the face must fill its own bounding rectangle (in the plane)
    const w = cross3(n, cd.e), wl = Math.hypot(...w) || 1, ws = bbIn(slab, [cd.e, w.map((x) => x / wl), n]);
    if (area < 0.9 * (ws.max[0] - ws.min[0]) * (ws.max[1] - ws.min[1])) continue;
    const box = Manifold.cube([K.e1 - K.e0, K.a1 - K.a0, K.b1 - K.b0], false).translate([K.e0, K.a0, K.b0]), kw = box.transform(mat(cols)); box.delete?.();
    const kv = U.intersect(kw), vol = kv.volume(); kv.delete?.();
    const score = flat ? (K.cont ? 0 : 1e6) - (K.e1 - K.e0) : vol;   // flat: the stripes run along the longer side of the wall end; miter: the smaller block is the real corner
    if (!best || score < best.score) { best?.kw.delete?.(); best = { cols, K, kw, vol, score }; } else kw.delete?.();
  }
  slab.delete?.();
  if (!best || !(best.vol > 0.5)) { best?.kw.delete?.(); U.delete?.(); return { error: 'shape' }; }
  const { cols, K, kw } = best, M = mat(cols), len = K.a1 - K.a0, E = K.e1 - K.e0;
  const tn = Math.tan((Math.min(20, Math.max(0, Number(opt.zinkAngle ?? 9.5))) * Math.PI) / 180);
  const pins = opt.zinkCount > 0 ? Math.max(1, Math.min(14, Math.round(opt.zinkCount))) : opt.zinkWidth > 0 ? Math.max(1, Math.min(14, Math.round((E / opt.zinkWidth - 1) / 2))) : Math.max(1, Math.min(7, Math.round(E / (2 * (tn > 0 ? Math.max(4, len) : Math.max(2.5, len / 4))))));
  const nf = 2 * pins + 1, sw = E / nf;   // nf stripes: tails on the even ones, pins on the odd ones
  let wb = Math.min(sw, nf > 1 ? 2 * sw - 1.2 - 2 * c - 2 * len * tn : sw), tnE = tn;
  if (wb < 1.5) { wb = Math.max(1.5, sw * 0.6); tnE = Math.max(0, (2 * sw - 1.2 - 2 * c - wb) / (2 * len)); }
  const polys = [];
  for (let i = 0; i <= pins; i++) {
    const ci = K.e0 + (2 * i + 0.5) * sw, m = 1, h0 = wb / 2 - m * tnE, h1 = wb / 2 + (len + m) * tnE;
    polys.push([[ci - h0, K.a0 - m], [ci + h0, K.a0 - m], [ci + h1, K.a1 + m], [ci - h1, K.a1 + m]]);
  }
  const cs = CrossSection.ofPolygons(polys), csC = c > 0 ? cs.offset(c, 'Miter') : cs;
  const prism = (sec) => { const ex = sec.extrude(K.b1 - K.b0 + 4).translate([0, 0, K.b0 - 2]), w = ex.transform(M); ex.delete?.(); return w; };
  // relief notch: a tiny triangle at both sides of every tail root (floor = the shoulder of the wall, apex towards the tail centre), so the sharp edge of the pin does not press into the rounded inside corner
  const rel = Math.max(0, Math.min(0.8, Number(opt.zinkRelief ?? 0.25) || 0)), hw = (al) => wb / 2 + tnE * (al - K.a0);
  const notchCS = (r) => { const e = Math.min(0.15, r * 0.3), ys = K.a0, yt = K.a0 + r / 2, ci = (i) => K.e0 + (2 * i + 0.5) * sw; const t = []; for (let i = 0; i <= pins; i++) t.push([[ci(i) - hw(ys) - e, ys], [ci(i) - hw(ys) + r, ys], [ci(i) - hw(yt) - e, yt]], [[ci(i) + hw(yt) + e, yt], [ci(i) + hw(ys) - r, ys], [ci(i) + hw(ys) + e, ys]]); return CrossSection.ofPolygons(t); };
  const withNotch = (sec, r) => { if (!(r > 0)) return sec; const nc = notchCS(r), o = sec.subtract(nc); nc.delete?.(); return o; };
  const csT = withNotch(cs, rel);
  const tp = prism(csT), tpC = c > 0 ? prism(csC) : prism(cs);
  // free room for the 3D view, drawn larger (a real 0.2 mm is invisible there): the larger tail outline minus the real tail with its notch
  const cE = Math.max(c * 3, 0.7), csE = c > 0 ? cs.offset(cE, 'Miter') : null;
  let gap = null;
  try {
    if (csE) {
      const pe = prism(csE), g0 = U.intersect(kw).intersect(pe), tl = U.intersect(kw).intersect(tp), g1 = g0.subtract(tl);
      gap = gapMesh(g1, cols[2]); pe.delete?.(); g0.delete?.(); tl.delete?.(); g1.delete?.();
    }
  } catch (_) { gap = null; }
  csE?.delete?.();
  cs.delete?.(); if (c > 0) csC.delete?.(); if (csT !== cs) csT.delete?.();
  const lessK = (sol) => sol.subtract(kw);
  const tails = U.intersect(kw).intersect(tp);
  const pinsPart = U.intersect(kw).subtract(tpC);
  // contact faces on the seam can leave sheets without any volume (a bare face in the cut plane): keep only the real bodies
  const solidOnly = (sol) => { const cs2 = sol.decompose(); if (cs2.length < 2) { cs2.forEach((q) => q.delete?.()); return sol; } let out = null; for (const q of cs2) { if (q.volume() > 0.01) { const nx = out ? out.add(q) : q; if (out) out.delete?.(); out = nx; } if (q !== out) q.delete?.(); } sol.delete?.(); return out || Manifold.cube([0.001, 0.001, 0.001]); };
  const lowNew = solidOnly(lessK(low).add(tails)), highNew = solidOnly(lessK(high).add(pinsPart));
  tp.delete?.(); tpC.delete?.(); kw.delete?.(); U.delete?.(); tails.delete?.(); pinsPart.delete?.(); high.delete?.(); low.delete?.();
  if (!(lowNew.volume() > 1) || !(highNew.volume() > 1)) { lowNew.delete?.(); highNew.delete?.(); return null; }
  // each piece must stay one body: loose fingers (the cut is not on a wall face) cannot be printed or plugged together
  const bodies = (sol) => { const q = sol.decompose(), n = q.length; q.forEach((x) => x.delete?.()); return n; };
  if (bodies(lowNew) > 1 || bodies(highNew) > 1) { lowNew.delete?.(); highNew.delete?.(); return { error: 'shape' }; }
  // printing: every wall lies flat on its outer face (the tails then stand straight up, nothing hangs in the air), never on the 45 degree miter
  return { high: highNew, low: lowNew, n: pins, tail: wb, depth: len, angle: Math.round(Math.atan(tnE) * 1800 / Math.PI) / 10, relief: rel, pitch: 2 * sw, gap, dir: cols[2], faceHigh: cols[1], faceLow: cols[2] };
}

/** triangle mesh of a solid for the 3D overlay; the two end faces across `dir` are left out */
function gapMesh(sol, dir) {
  const gm = sol.getMesh(), np = gm.numProp, vp = gm.vertProperties, nv = vp.length / np, gp = new Float32Array(nv * 3), tv = gm.triVerts, keep = [];
  for (let i = 0; i < nv; i++) { gp[i * 3] = vp[i * np]; gp[i * 3 + 1] = vp[i * np + 1]; gp[i * 3 + 2] = vp[i * np + 2]; }
  for (let t = 0; t < tv.length; t += 3) {
    const a = tv[t] * 3, b = tv[t + 1] * 3, c = tv[t + 2] * 3;
    const e1 = [gp[b] - gp[a], gp[b + 1] - gp[a + 1], gp[b + 2] - gp[a + 2]], e2 = [gp[c] - gp[a], gp[c + 1] - gp[a + 1], gp[c + 2] - gp[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], ln = Math.hypot(...n) || 1;
    if (Math.abs((n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2]) / ln) < 0.99) keep.push(tv[t], tv[t + 1], tv[t + 2]);
  }
  return nv > 0 && nv < 60000 && keep.length ? { p: gp, i: new Uint32Array(keep) } : null;
}

/**
 * Minimum wall for a hand-placed connector: the socket (footprint + clearance) grown by `wall` must lie inside the section of the seam.
 * Returns {ok:true}, or {ok:false, move:[du,dv]} with the smallest nudge (≤ 10 mm) that satisfies it, or {ok:false} when nothing fits.
 */
function checkConnectorWall(W, secCS, q, u, v, opt) {
  const { CrossSection } = W;
  const wall = Math.max(0, opt.wall ?? 1.6), c = Math.max(0, opt.clearance || 0);
  const bad = (du, dv) => {
    const g = c + wall;
    const cs0 = q.type === 'rect' ? CrossSection.square([q.w + 2 * g, (q.l || q.w) + 2 * g], true).rotate(q.rot || 0) : CrossSection.circle(q.w / 2 + g, 48);
    const cs = cs0.translate([u + du, v + dv]); cs0.delete?.();
    const out = cs.subtract(secCS); const a = out.area(); out.delete?.(); cs.delete?.();
    return a > 0.02;
  };
  if (!bad(0, 0)) return { ok: true };
  for (let rad = 0.4; rad <= 10; rad += 0.4) {
    const n = Math.max(12, Math.round(rad * 6));
    for (let k = 0; k < n; k++) { const an = (2 * Math.PI * k) / n, du = rad * Math.cos(an), dv = rad * Math.sin(an); if (!bad(du, dv)) return { ok: false, move: [du, dv] }; }
  }
  return { ok: false };
}

/**
 * How deep may the socket of a hand-placed connector go? The socket grown by `wall` must stay inside the material on every side
 * (the seam face itself is open). Returns the depth in mm (≤ want), 0 when not even `minDepth` fits.
 */
function connectorDepthFit(W, plane, q, u, v, opt, want, minDepth = 3) {
  const { CrossSection } = W;
  const c = Math.max(0, opt.clearance || 0), wall = Math.max(0, opt.wall ?? 1.6), g = c + wall;
  const mk = () => {
    const cs0 = q.type === 'rect' ? CrossSection.square([q.w + 2 * g, (q.l || q.w) + 2 * g], true).rotate(q.rot || 0) : CrossSection.circle(q.w / 2 + g, 40);
    const cs = cs0.translate([u, v]); cs0.delete?.(); return cs;
  };
  // sockets: peg on 'low' → socket in 'high' (up), peg on 'high' → socket in 'low' (down), loose → both
  const sides = q.fixed === 'loose' ? [[q.__high, 1], [q.__low, -1]] : (q.fixed === 'high' ? [[q.__low, -1]] : [[q.__high, 1]]);
  let best = want;
  for (const [half, sign] of sides) {
    let ok = 0;
    for (let d = want; d >= minDepth - 1e-9; d -= 0.5) {
      const cs = mk();
      const a = plane.d + sign * 0.01, b = plane.d + sign * (d + wall);
      const test = bandSolid(W, plane, cs, Math.min(a, b), Math.max(a, b)); cs.delete?.();
      if (!test) break;
      const outside = test.subtract(half); const vol = outside.volume(), tv = test.volume(); test.delete?.(); outside.delete?.();
      if (vol < 0.0025 * tv) { ok = d; break; }
    }
    best = Math.min(best, ok);
    if (best <= 0) return 0;
  }
  return best;
}

/**
 * Hand-placed connector (type 'round' | 'rect' | 'snap') on the seam of one cut.
 *   k = { cut, p:[x,y,z] a point on the plane, type, w (diameter / width), l (length of a rect), rot (deg), h (height, how far it reaches into the
 *         other piece), t (socket depth in the other piece), fixed:'low'|'high'|'loose' }
 * 'low' / 'high': the peg belongs to that piece and reaches into the other one; 'loose': sockets on both sides and a separate insert.
 * Returns {high, low, insert?, warn?} (new solids; the old ones are deleted).
 */
function applyConnector(W, plane, high, low, k, opt) {
  const { CrossSection, Manifold } = W;
  const B = plane.basis, c = Math.max(0, opt.clearance);
  const u = dot3(B.u, k.p), v = dot3(B.v, k.p);
  const shape = (grow) => {
    const cs = k.type === 'rect' ? CrossSection.square([k.w + 2 * grow, (k.l || k.w) + 2 * grow], true).rotate(k.rot || 0) : CrossSection.circle(k.w / 2 + grow, 48);
    const t = cs.translate([u, v]); cs.delete?.(); return t;
  };
  const prismOf = (cs, h0, h1) => { const s = bandSolid(W, plane, cs, h0, h1); cs.delete?.(); return s; };
  const world = (m) => { const w = m.transform(frameToWorld(B)); m.delete?.(); return w; };
  const h = Math.max(1, k.h), t = Math.max(h * 0.5, k.t || h + 0.4);
  let fixed = k.fixed || 'low', type = k.type;
  if (type === 'snap' && fixed === 'loose') fixed = 'low';
  const out = { high, low, warn: [] };
  const swap = (key, m) => { const old = out[key]; out[key] = m; old.delete?.(); };
  const checkInside = (sock, half) => { const o = sock.subtract(half); const bad = o.volume() > 0.2 * sock.volume(); o.delete?.(); if (bad) out.warn.push('connectorPierces'); };

  if (fixed === 'loose') {
    const sockSolid = prismOf(shape(c), plane.d - t, plane.d + t);
    if (!sockSolid) return out;
    { const both = out.high.add(out.low); checkInside(sockSolid, both); both.delete?.(); }   // the hole spans both halves: test it against their union
    swap('high', out.high.subtract(sockSolid)); swap('low', out.low.subtract(sockSolid)); sockSolid.delete?.();
    const ins = prismOf(shape(0), plane.d - (t - 0.2), plane.d + (t - 0.2));
    out.insert = { solid: ins, insert: true, cutFaces: [{ n: plane.n.map((x) => -x), area: ins.volume() / (2 * (t - 0.2)) }] };
    return out;
  }
  const up = fixed === 'low' ? 1 : -1;               // direction the peg points along n
  const pegHalf = fixed === 'low' ? 'low' : 'high', sockHalf = fixed === 'low' ? 'high' : 'low';
  let peg, sock;
  if (type === 'snap') {
    const r = k.w / 2, b = 0.35, hh = Math.max(3, h);
    const prof = (rad, top, depth) => [[0, -0.3], [rad, -0.3], [rad, hh - 1.6], [rad + b, hh - 1.0], [rad + b, hh - 0.6], [rad, hh - 0.2], [Math.max(0.2, rad - 0.4), top], [0, top]].map((q) => (depth ? q : q));
    const pegCS = CrossSection.ofPolygons([prof(r, hh)]);
    const sockCS = CrossSection.ofPolygons([[[0, -0.01], [r + c, -0.01], [r + c, hh - 1.6], [r + c + b, hh - 1.0], [r + c + b, hh - 0.6], [r + c, hh - 0.2], [r + c, t], [0, t]]]);
    const rev = (cs) => { const m = Manifold.revolve(cs, 40); cs.delete?.(); let w = m; if (up < 0) { w = m.mirror([0, 0, 1]); m.delete?.(); } const tr = w.translate([u, v, plane.d]); w.delete?.(); return world(tr); };
    peg = rev(pegCS); sock = rev(sockCS);
    // two slits make the peg springy (a rigid ridge would not snap in)
    const slitCS = CrossSection.square([0.8, 2 * (r + b) + 1.5], true).rotate(k.rot || 0).translate([u, v]);
    const z0 = up > 0 ? plane.d + 0.3 * hh : plane.d - hh - 0.1, z1 = up > 0 ? plane.d + hh + 0.1 : plane.d - 0.3 * hh;
    const slit = prismOf(slitCS, z0, z1);
    if (slit) { const p2 = peg.subtract(slit); peg.delete?.(); slit.delete?.(); peg = p2; }
  } else {
    const z0 = up > 0 ? plane.d - 0.3 : plane.d - h, z1 = up > 0 ? plane.d + h : plane.d + 0.3;
    peg = prismOf(shape(0), z0, z1);
    const inv = isInverted(k), cc = inv ? c + INVERTED.clr : c, td = inv ? t + INVERTED.deep : t;   // inverted: socket in the upper piece with a little more room
    const s0 = up > 0 ? plane.d - 0.01 : plane.d - t, s1 = up > 0 ? plane.d + td : plane.d + 0.01;
    sock = prismOf(shape(cc), s0, s1);
    if (k.type !== 'rect') {   // entry chamfer on every round socket (opening at the seam, widening towards it)
      const rr = k.w / 2 + cc, ch = INVERTED.chamfer, cone = (up > 0 ? Manifold.cylinder(ch + 0.01, rr + ch + 0.01, rr, 40).translate([u, v, plane.d - 0.01]) : Manifold.cylinder(ch + 0.01, rr, rr + ch + 0.01, 40).translate([u, v, plane.d - ch]));
      const cw = world(cone), merged = sock.add(cw); sock.delete?.(); cw.delete?.(); sock = merged;
    }
  }
  if (!peg || !sock) { peg?.delete?.(); sock?.delete?.(); return out; }
  checkInside(sock, out[sockHalf]);
  swap(pegHalf, out[pegHalf].add(peg)); swap(sockHalf, out[sockHalf].subtract(sock));
  peg.delete?.(); sock.delete?.();
  out.fixed = fixed;
  return out;
}

/**
 * Cut `solid` with the cuts (applied in order to every part a cut crosses) and join with dowels.
 * @param {Array<object>} cuts see the header comment
 * @returns {{parts:Array<{solid:object, cutFaces:Array<{n:number[], area:number}>}>, dowels:Array<{n:number[], pos:number[], length:number, radius:number, cut:number}>, warnings:Array<{code:string, cut:number}>}}
 */
export const MIN_WALL = 1.2;   // mm: no connector, socket or dowel ever gets closer than this to an outer wall

/** a plane that is within `tol` mm of a wall face of the mesh (same facing, the face with the most area) is put exactly on it: a cut a hair beside a wall leaves a sliver step on the printed parts */
function snapPlaneToFace(solid, n0, d, tol = 0.15) {
  const me = solid.getMesh(), np = me.numProp, vp = me.vertProperties, tv = me.triVerts, nl = Math.hypot(n0[0], n0[1], n0[2]) || 1, n = [n0[0] / nl, n0[1] / nl, n0[2] / nl], bins = new Map(), dn = d / nl;
  for (let t = 0; t < tv.length; t += 3) {
    const a = tv[t] * np, b = tv[t + 1] * np, c = tv[t + 2] * np;
    const ax = vp[b] - vp[a], ay = vp[b + 1] - vp[a + 1], az = vp[b + 2] - vp[a + 2], bx = vp[c] - vp[a], by = vp[c + 1] - vp[a + 1], bz = vp[c + 2] - vp[a + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, ar = Math.hypot(cx, cy, cz); if (!(ar > 1e-12)) continue;
    if (Math.abs((cx * n[0] + cy * n[1] + cz * n[2]) / ar) < 0.9995) continue;
    const dd = n[0] * (vp[a] + vp[b] + vp[c]) / 3 + n[1] * (vp[a + 1] + vp[b + 1] + vp[c + 1]) / 3 + n[2] * (vp[a + 2] + vp[b + 2] + vp[c + 2]) / 3; if (Math.abs(dd - dn) > tol) continue;
    const key = Math.round(dd * 1000), o = bins.get(key) || bins.set(key, { s: 0, w: 0 }).get(key); o.s += dd * ar; o.w += ar;
  }
  let top = 0; for (const o of bins.values()) top = Math.max(top, o.w);
  let best = null; for (const o of bins.values()) { if (o.w < 0.25 * top) continue; const v = o.s / o.w; if (best === null || Math.abs(v - dn) < Math.abs(best - dn)) best = v; }
  return best === null ? d : best * nl;
}

export function cutSolid(W, solid, cuts, connector = DEFAULT_CONNECTOR) {
  const opt = { ...DEFAULT_CONNECTOR, ...connector };
  cuts = cuts.map((c) => {
    if (c.plug || c.target || c.targetC) return c;
    const n0 = c.n || [0, 0, 0].map((_, i) => (i === c.axis ? 1 : 0)), d0 = c.n ? c.d : c.offset, d1 = snapPlaneToFace(solid, n0, d0);
    return Math.abs(d1 - d0) < 1e-9 ? c : (c.n ? { ...c, d: d1 } : { ...c, offset: d1 });
  });
  opt.wall = Math.max(MIN_WALL, Number(opt.wall) || DEFAULT_CONNECTOR.wall);
  let parts = [{ solid: solid.translate([0, 0, 0]), cutFaces: [] }];
  const dowels = [], warnings = [], inserts = [], joints = [];
  const eps = 1e-3;
  const minPiece = Math.min(Math.max(0.002 * solid.volume(), 1), 3); // mm3: only real dust is dropped (never a small but real part: a 10 mm knob on a 100 mm block is ~1000 mm3)
  let dropped = 0;
  const effects = cuts.map(() => 0);   // how many parts each cut really cut
  // ---- connectors of different seams must not meet: every placed socket/peg is remembered as a body, later ones keep MIN_WALL away from it,
  // and a body must not reach into a LATER cut plane (that cut would slice through it)
  const planesAll = cuts.map(planeOf), sites = [];
  const siteBody = (S, g) => {
    if (S.type === 'rect') {
      const c0 = W.CrossSection.square([S.w + 2 * g, (S.l || S.w) + 2 * g], true).rotate(S.rot || 0), cs = c0.translate([S.u, S.v]); c0.delete?.();
      const m = bandSolid(W, S.plane, cs, S.h0 - g, S.h1 + g); cs.delete?.(); return m;
    }
    return cylinderWorld(W, S.plane.basis, S.u, S.v, S.h0 - g, S.h1 + g, S.w / 2 + g, 24);
  };
  const extentOf = (m, n) => { const me = m.getMesh(), np = me.numProp, vp = me.vertProperties; let lo = Infinity, hi = -Infinity; for (let i = 0; i < vp.length; i += np) { const h = vp[i] * n[0] + vp[i + 1] * n[1] + vp[i + 2] * n[2]; if (h < lo) lo = h; if (h > hi) hi = h; } return [lo, hi]; };
  /** false = free; 'cross' = a later cut plane lies within `wall` of the body; 'clash' = it meets a connector of another seam */
  const siteClash = (S, wall) => {
    let bad = false;
    const bw = siteBody(S, Math.max(wall, MIN_WALL));
    if (bw) {
      for (let j = S.cut + 1; j < cuts.length && !bad; j++) {
        const pj = planesAll[j]; if (pj.plug || cuts[j].target || cuts[j].targetC) continue;
        const [lo, hi] = extentOf(bw, pj.n); if (!(hi < pj.d || lo > pj.d)) bad = 'cross';
      }
      bw.delete?.();
    }
    if (!bad && sites.some((o) => o.cut !== S.cut)) {
      const b = siteBody(S, MIN_WALL / 2);
      if (b) { for (const o of sites) { if (o.cut === S.cut) continue; const x = b.intersect(o.body), v = x.volume(); x.delete?.(); if (v > 0.3) { bad = 'clash'; break; } } b.delete?.(); }
    }
    return bad;
  };
  const addSite = (S) => { const body = siteBody(S, MIN_WALL / 2); if (body) sites.push({ cut: S.cut, body }); };

  cuts.forEach((cut, ci) => {
    const plane = planeOf(cut);
    const B = plane.basis, normal = plane.n;
    const next = [];
    const prism = plane.plug ? makePrism(W, plane) : null;
    // "only this part": the part is recognised by where its centre lies (what the user clicked), so it survives changes of earlier cuts
    let chosen = -1;
    if (cut.targetC) {
      let best = Infinity;
      parts.forEach((pt, k) => { const ta = toArrays(pt.solid), c = centroidOfArrays(ta.positions, ta.indices), dd = Math.hypot(c[0] - cut.targetC[0], c[1] - cut.targetC[1], c[2] - cut.targetC[2]); if (dd < best) { best = dd; chosen = k; } });
    }
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      if (cut.targetC) { if (pi !== chosen) { next.push(part); continue; } }
      else if (cut.target) { const ta = toArrays(part.solid); if (!pointInArrays(ta.positions, ta.indices, cut.target)) { next.push(part); continue; } }   // "only this part": the cut passes the others
      const [lo, hi] = extent(part.solid, normal);
      if (!(plane.d > lo + eps && plane.d < hi - eps)) { next.push(part); continue; }
      let high, low;
      if (prism) {
        // the part is made island by island (loose pieces above the plane): an island that lies mostly in the footprint is taken WHOLE, so slivers of
        // a roof edge or a thin chimney wall that stick out of the simplified footprint are not left behind; other islands only where they are inside
        // (split() instead of subtract() keeps both sides on the same vertices, so no zero-thickness sheets are left on the boundary)
        const [above, below] = part.solid.splitByPlane(normal, plane.d);
        const toHigh = [], toLow = [below];
        for (const isl of above.decompose()) {
          const inside = isl.intersect(prism);
          const whole = inside.volume() > 0.9 * isl.volume();
          inside.delete?.();
          if (whole) { toHigh.push(isl); continue; }
          const [ins, outs] = isl.split(prism);
          isl.delete?.();
          const insEmpty = ins.isEmpty();
          if (insEmpty) ins.delete?.(); else toHigh.push(ins);
          if (outs.isEmpty()) outs.delete?.();
          else if (insEmpty) toLow.push(outs);
          else { // dust that sticks out of the footprint by a hair (a rounded roof corner) stays with the part instead of floating on the rest
            const lim = 0.0004 * part.solid.volume();
            for (const piece of outs.decompose()) { if (piece.volume() < lim) toHigh.push(piece); else toLow.push(piece); }
            outs.delete?.();
          }
        }
        above.delete?.();
        high = toHigh.length ? W.Manifold.union(toHigh) : W.Manifold.cube([0, 0, 0]);
        low = W.Manifold.union(toLow);
        [...toHigh, ...toLow].forEach((t) => t.delete?.());
        if (high.isEmpty() || high.volume() < 0.002 * part.solid.volume() || low.isEmpty()) { high.delete?.(); low.delete?.(); next.push(part); continue; }
      } else {
        [high, low] = part.solid.splitByPlane(normal, plane.d);
        if (high.isEmpty() || low.isEmpty()) { high.delete?.(); low.delete?.(); next.push(part); continue; }
      }

      effects[ci]++;
      // joints
      let placed = 0, pegged = false, lipOnLow = false;
      // every seam has its own way of joining: 'auto' (dowels by the section), 'manual' (hand-placed connectors only) or 'none' (glue)
      const jm = cut.join || (opt.enabled ? 'auto' : 'manual');
      const manual = jm === 'manual' ? (opt.connectors || []).filter((q) => q.cut === ci) : [];
      /** heat-set inserts on this seam: a blind pocket (chamfered mouth, free room below the insert) and either a screw channel in the other piece or a second pocket.
       *  `plan.centers` are (u, v) points (automatic: from the planner, hand-placed: the clicked points); `plan.pool` lets the automatic mode look for a spare point */
      const insertSeam = (plan) => {
        const D = opt.insertD, rr = D / 2, cham = Math.max(0, opt.insertCham), depth = insertDepth(opt), wallI = insertWallFor(opt);
        const rg = rr + cham;
        const scr = SCREWS[opt.insertThread] || SCREWS[3];
        const stud = opt.insertBuild === 'stud';
        if (!plan.centers.length) { warnings.push({ code: 'insertTooSmall', cut: ci, value: Math.round(2 * (rg + wallI) * 10) / 10 }); return; }
          const [loH, hiH] = extent(high, normal), [loL, hiL] = extent(low, normal);
          const pocketAt = (u, v, sign) => fitDepth(W, B, sign > 0 ? high : low, sign, u, v, plane.d, rg, wallI, depth, depth) >= depth - 1e-9;
          /** along the axis through (u, v): where does the piece end, and does a channel with `wallI` around it stay inside the material? */
          const channelAt = (u, v, sign) => {
            const part = sign > 0 ? high : low, [lo, hi] = sign > 0 ? [plane.d, hiH] : [loL, plane.d];
            const probe = cylinderWorld(W, B, u, v, lo - 0.5, hi + 0.5, 0.15, 8), hit = probe.intersect(part);
            probe.delete?.();
            if (hit.isEmpty()) { hit.delete?.(); return null; }
            const [a, b2] = extentOf(hit, normal); hit.delete?.();
            const exit = sign > 0 ? b2 : a, len = Math.abs(exit - plane.d);
            if (len < 1.5) return null;
            const t0 = sign > 0 ? plane.d + 0.01 : exit + 0.01, t1 = sign > 0 ? exit - 0.01 : plane.d - 0.01;
            const test = cylinderWorld(W, B, u, v, t0, t1, scr.clear / 2 + wallI, 24), out = test.subtract(part), bad = out.volume() > 0.0025 * test.volume();
            test.delete?.(); out.delete?.();
            const hrec = headRecess(opt.insertThread, opt);
            let head = hrec.type !== 'none';
            if (head) {   // the recess needs material all around it (its top ends at the surface)
              const hr = hrec.r, hd = hrec.depth, f0 = sign > 0 ? exit - hd - 0.8 : exit + 0.01, f1 = sign > 0 ? exit - 0.01 : exit + hd + 0.8;
              if (len < hd + 1.2) head = false;
              else { const hv = cylinderWorld(W, B, u, v, f0, f1, hr + 0.8, 24), ho = hv.subtract(part), hb = ho.volume() > 0.0025 * hv.volume(); hv.delete?.(); ho.delete?.(); if (hb) head = false; }
            }
            return { exit, len, hollow: bad, head, hrec };
          };
          const siteOfI = (u, v, sign, d, r) => ({ cut: ci, plane, u, v, type: 'round', w: 2 * r, h0: sign > 0 ? plane.d - 0.4 : plane.d - d, h1: sign > 0 ? plane.d + d : plane.d + 0.4 });
          const carve = (u, v, sign) => {
            const h0 = sign > 0 ? plane.d - 0.01 : plane.d - depth, h1 = sign > 0 ? plane.d + depth : plane.d + 0.01;
            const sock = cylinderWorld(W, B, u, v, h0, h1, rr);
            const cone = sign > 0 ? coneWorld(W, B, u, v, plane.d - 0.01, plane.d + cham, rg + 0.01, rr) : coneWorld(W, B, u, v, plane.d - cham, plane.d + 0.01, rr, rg + 0.01);
            const part = sign > 0 ? high : low, a1 = part.subtract(sock), a2 = cone ? a1.subtract(cone) : a1;
            if (a2 !== a1) a1.delete?.();
            part.delete?.(); sock.delete?.(); cone?.delete?.();
            if (sign > 0) high = a2; else low = a2;
          };
          let placedHere = 0, headSkip = 0, shortHere = 0, longHere = 0, lastScrew = 0, lastEngage = 0;
          if (opt.insertOd > 0 && D > opt.insertOd - 0.1 && plan.centers.length) warnings.push({ code: 'insertLoose', cut: ci, value: Math.round(opt.insertOd * 100) / 100 });
          const placeAt = [];
          const tryPlace = (u, v) => {
            let sides;   // [pocket side, channel side or 0]
            if (stud) sides = [[+1, -1]];
            else {
              const hs = opt.insertSide === 'high' ? [+1] : opt.insertSide === 'low' ? [-1] : ((hiH - loH) >= (hiL - loL) ? [+1, -1] : [-1, +1]);
              sides = hs.map((sg) => [sg, -sg]);
            }
            let hollow = false, clash = false;
            for (const [sp, sc] of sides) {
              if (!pocketAt(u, v, sp)) continue;
              if (stud) { if (!pocketAt(u, v, sc)) continue; }
              let ch = null;
              if (!stud) { ch = channelAt(u, v, sc); if (!ch) continue; if (ch.hollow) { hollow = true; continue; } }
              const sa = siteOfI(u, v, sp, depth, rg), sb = stud ? siteOfI(u, v, sc, depth, rg) : { cut: ci, plane, u, v, type: 'round', w: 2 * Math.max(scr.clear / 2, ch.head ? ch.hrec.r : 0), h0: sc > 0 ? plane.d - 0.01 : ch.exit, h1: sc > 0 ? ch.exit : plane.d + 0.01 };
              if (cuts.length > 1 && (siteClash(sa, wallI) || siteClash(sb, wallI))) { clash = true; continue; }
              carve(u, v, sp);
              if (stud) carve(u, v, sc);
              else {
                const part = sc > 0 ? high : low, e = ch.exit, ex = sc > 0 ? e + 1 : e - 1;
                const hole = cylinderWorld(W, B, u, v, Math.min(plane.d - 0.01 * sc, ex), Math.max(plane.d - 0.01 * sc, ex), scr.clear / 2);
                let r2 = part.subtract(hole); part.delete?.(); hole.delete?.();
                if (ch.head) {
                  const hr = ch.hrec.r, hd = ch.hrec.depth, cr = scr.clear / 2 - 0.1;
                  const cb = ch.hrec.type === 'csk'
                    ? (sc > 0 ? coneWorld(W, B, u, v, e - hd - 0.1, e + 1, cr, hr + 1) : coneWorld(W, B, u, v, e - 1, e + hd + 0.1, hr + 1, cr))
                    : cylinderWorld(W, B, u, v, sc > 0 ? e - hd : e - 1, sc > 0 ? e + 1 : e + hd, hr);
                  const r3 = r2.subtract(cb); r2.delete?.(); cb.delete?.(); r2 = r3;
                } else if (ch.hrec.type !== 'none') headSkip++;
                if (sc > 0) high = r2; else low = r2;
                /* length is measured from the head top (countersunk) or from under the head (socket head) */ const sl = screwLength(ch.len - (ch.head ? (ch.hrec.type === 'csk' ? ch.hrec.sink : ch.hrec.depth) : 0), opt); lastScrew = sl.L; lastEngage = sl.engage;
                if (sl.engage < 0) longHere = Math.max(longHere, Math.round(ch.len)); else if (sl.L === 0 || sl.engage < 0.6 * opt.insertLen) shortHere++;
                joints.push({ kind: 'insertScrew', cut: ci, n: normal.slice(), pos: frameWorldPoint(B, u, v, plane.d + sc * ch.len / 2), radius: scr.clear / 2, length: ch.len });
              }
              const sl2 = stud ? { L: studLength(opt) } : { L: lastScrew };
              joints.push({ kind: 'insert', cut: ci, n: normal.slice(), pos: frameWorldPoint(B, u, v, plane.d + sp * depth / 2), radius: rr, length: depth, build: stud ? 'stud' : 'screw', thread: opt.insertThread, screw: sl2.L, gap: opt.insertGap, engage: stud ? 0 : lastEngage, side: sp > 0 ? 'high' : 'low' });
              if (stud) joints.push({ kind: 'insertPocket', cut: ci, n: normal.slice(), pos: frameWorldPoint(B, u, v, plane.d + sc * depth / 2), radius: rr, length: depth });
              addSite(sa); if (stud) addSite(sb);
              placeAt.push([u, v]); placedHere++; placed++;
              return true;
            }
            return hollow ? 'hollow' : clash ? 'clash' : 'room';   // why this point failed
          };
          const lost = [];
          for (const [u, v] of plan.centers) { const why = tryPlace(u, v); if (why !== true) lost.push(why); }
          // a point without room (tapering body, rib below): look for another admissible point nearer the middle
          if (lost.length && plan.pool) {
            const [cx, cy] = plan.centroid;
            const order = plan.pool.slice().sort((a, b2) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b2[0] - cx, b2[1] - cy));
            const stride = Math.max(1, Math.floor(order.length / 40));
            let tries = 0;
            for (let k = 0; k < order.length && lost.length && tries < 25; k += stride) {
              const [u, v] = order[k];
              if (placeAt.some(([pu, pv]) => Math.hypot(pu - u, pv - v) < plan.minDist)) continue;
              tries++;
              if (tryPlace(u, v) === true) lost.shift();
            }
          }
          for (const why of lost) warnings.push(why === 'hollow' ? { code: 'insertHollow', cut: ci } : why === 'clash' ? { code: 'jointClashSkip', cut: ci } : { code: 'insertNoRoom', cut: ci, value: Math.round(depth * 10) / 10 });
          if (headSkip) warnings.push({ code: 'insertHeadSkip', cut: ci });
          if (shortHere) warnings.push({ code: 'insertScrewShort', cut: ci, value: lastScrew });
          if (longHere) warnings.push({ code: 'insertScrewLong', cut: ci, value: longHere });
      };
      if (manual.length) {
        // connectors placed by hand: only where the point lies in this piece's section of the seam
        const secM = sectionAt(prism ? high : part.solid, plane, prism ? plane.d + 0.02 : plane.d);
        const polysM = secM.toPolygons(); secM.delete?.();
        const secCS = W.CrossSection.ofPolygons(polysM);
        for (let q of manual) {
          if (!inRegion(polysM, dot3(B.u, q.p), dot3(B.v, q.p))) continue;
          if (q.type === 'zink') {   // one tail at a clicked point, running over the whole face
            const sAxM = (((q.rot || 0) % 180) + 180) % 180;
            const r = makeZink(W, plane, high, low, opt, { axis: sAxM > 45 && sAxM < 135 ? 'v' : 'u', center: ((sAxM > 45 && sAxM < 135) ? dot3(B.u, q.p) : dot3(B.v, q.p)), tail: q.w, depth: q.h > 0 ? q.h : 0 });
            if (r) { high = r.high; low = r.low; lipOnLow = true; placed++; joints.push({ kind: 'zink', cut: ci, count: 1, tail: r.tail, tailEnd: r.tailEnd, depth: r.depth, angle: r.angle, axis: r.axis, dir: r.dir, span: r.span, relief: r.relief, gap: r.gap, notchMesh: r.notchMesh }); if (r.limited) warnings.push({ code: 'jointDepthLimited', cut: ci, value: r.depth }); }
            else warnings.push({ code: 'zinkFail', cut: ci, id: q.id });
            continue;
          }
          if (q.type === 'insert') { insertSeam({ centers: [[dot3(B.u, q.p), dot3(B.v, q.p)]] }); continue; }   // heat-set insert at a clicked point: same build as the automatic one, with the settings of the insert panel
          // every connector has its OWN clearance and wall (q.c / q.wall); the dowel settings are only the fallback
          const qopt = { ...opt, clearance: Number.isFinite(q.c) ? Math.max(0, q.c) : opt.clearance, wall: Math.max(MIN_WALL, Number.isFinite(q.wall) ? q.wall : opt.wall) };
          // every connector keeps `wall` mm of material around its socket: too close → nudged inwards, or skipped with a warning
          const inv = isInverted(q);
          const qoptW = q.type === 'rect' || q.type === 'snap' ? (inv ? { ...qopt, clearance: qopt.clearance + INVERTED.clr } : qopt) : { ...qopt, clearance: qopt.clearance + INVERTED.chamfer + (inv ? INVERTED.clr : 0) };   // the wall criteria stay: the extra room is measured, not taken from the wall
          const fit = checkConnectorWall(W, secCS, q, dot3(B.u, q.p), dot3(B.v, q.p), qoptW);
          if (!fit.ok) {
            if (fit.move) { q = { ...q, p: [q.p[0] + B.u[0] * fit.move[0] + B.v[0] * fit.move[1], q.p[1] + B.u[1] * fit.move[0] + B.v[1] * fit.move[1], q.p[2] + B.u[2] * fit.move[0] + B.v[2] * fit.move[1]] }; warnings.push({ code: 'connWallMoved', cut: ci, id: q.id, to: q.p, value: Math.round(Math.hypot(...fit.move) * 10) / 10 }); }
            else { warnings.push({ code: 'connWallSkip', cut: ci, id: q.id, value: Math.round(qopt.wall * 10) / 10 }); continue; }
          }
          // the socket (and the peg that fills it) must not reach through the outer wall: shortened to what the material allows, or skipped
          const hq = Math.max(1, q.h), tWant = Math.max(hq * 0.5, q.t || hq + 0.4);
          const tFit = connectorDepthFit(W, plane, { ...q, __high: high, __low: low }, dot3(B.u, q.p), dot3(B.v, q.p), inv ? { ...qoptW, wall: qopt.wall + INVERTED.deep } : qoptW, tWant);
          if (tFit <= 0) { warnings.push({ code: 'connNoDepth', cut: ci, id: q.id, value: Math.round(tWant * 10) / 10 }); continue; }
          if (tFit < tWant - 0.01) {
            const nh = Math.max(1, Math.round((tFit - 0.4) * 10) / 10);
            q = { ...q, h: nh, t: tFit };
            warnings.push({ code: 'connShortened', cut: ci, id: q.id, value: nh, fit: { h: nh, t: tFit } });
          }
          // another seam in the way (its connectors, or its cut plane): shorten until it is clear, else leave this connector out
          const mkSite = (tt) => {
            const reach = tt + (isInverted(q) ? INVERTED.deep : 0), fx = q.fixed || 'low', snap = q.type === 'snap';   // the connector is shortened together with its socket: height follows depth
            return { cut: ci, plane, u: dot3(B.u, q.p), v: dot3(B.v, q.p), type: q.type === 'rect' ? 'rect' : 'round', w: q.w + (snap ? 1 : 0), l: q.l, rot: q.rot,
              h0: plane.d - (fx === 'low' ? 0.3 : reach), h1: plane.d + (fx === 'high' ? 0.3 : reach) };
          };
          {
            let tt = q.t || hq + 0.4, why = siteClash(mkSite(tt), qopt.wall);
            const t0 = tt;
            while (why && tt > 3) { tt = Math.max(3, tt - 0.5); why = siteClash(mkSite(tt), qopt.wall); }
            if (why) { warnings.push({ code: 'connClashSkip', cut: ci, id: q.id, value: Math.round(t0 * 10) / 10 }); continue; }
            if (tt < t0 - 0.01) { const nh = Math.max(1, Math.round((tt - 0.4) * 10) / 10); q = { ...q, h: nh, t: tt }; warnings.push({ code: 'connClash', cut: ci, id: q.id, value: nh, fit: { h: nh, t: tt } }); }
          }
          const r = applyConnector(W, plane, high, low, q, qopt);
          high = r.high; low = r.low;
          { const reach = Math.max(q.t || 0, q.h) + (isInverted(q) ? INVERTED.deep : 0), fx = q.fixed || 'low'; addSite({ cut: ci, plane, u: dot3(B.u, q.p), v: dot3(B.v, q.p), type: q.type === 'rect' ? 'rect' : 'round', w: q.w + (q.type === 'snap' ? 1 : 0), l: q.l, rot: q.rot, h0: plane.d - (fx === 'low' ? 0.3 : reach), h1: plane.d + (fx === 'high' ? 0.3 : reach) }); }
          if (r.insert) inserts.push(r.insert);
          for (const w of r.warn) warnings.push({ code: w, cut: ci, id: q.id });
          if (r.fixed === 'low') lipOnLow = true; else if (r.fixed === 'high') pegged = true;
          placed++;
        }
        secCS.delete?.();
      }
      if (jm === 'auto' && opt.enabled && opt.joint === 'zink' && !prism) {
        const r = makeZink(W, plane, high, low, opt, {});
        if (r) {
          high = r.high; low = r.low; lipOnLow = true; placed++;
          joints.push({ kind: 'zink', cut: ci, count: r.n, tail: r.tail, tailEnd: r.tailEnd, depth: r.depth, angle: r.angle, axis: r.axis, dir: r.dir, span: r.span, relief: r.relief, gap: r.gap, notchMesh: r.notchMesh });
          if (r.limited) warnings.push({ code: 'jointDepthLimited', cut: ci, value: r.depth });
          if (r.adjusted) warnings.push({ code: 'zinkAdjusted', cut: ci, value: r.tail });
        } else warnings.push({ code: 'zinkFail', cut: ci });
      }
      let eckeFaces = null;
      if (jm === 'auto' && opt.enabled && opt.joint === 'ecke' && !prism) {
        const r = makeEcke(W, plane, high, low, opt);
        if (r && r.error) warnings.push({ code: 'eckeShape', cut: ci });
        else if (r) { high = r.high; low = r.low; lipOnLow = true; placed++; eckeFaces = { high: r.faceHigh, low: r.faceLow }; joints.push({ kind: 'ecke', cut: ci, count: r.n, tail: r.tail, depth: r.depth, angle: r.angle, relief: r.relief, pitch: r.pitch, gap: r.gap, dir: r.dir }); }
        else warnings.push({ code: 'eckeFail', cut: ci });
      }
      if (jm === 'auto' && opt.enabled && opt.joint !== 'none' && opt.joint !== 'zink' && opt.joint !== 'ecke') {
        const sec = sectionAt(prism ? high : part.solid, plane, prism ? plane.d + 0.02 : plane.d);
        const comps = sec.decompose();
        sec.delete?.();
        for (const comp of comps) {
          if (opt.joint && opt.joint !== 'dowel') {
            // seam joint chosen by the wall thickness: dowel (thick), tongue and groove (medium), lap (thin), glue only (too thin)
            let per = 0;
            for (const ring of comp.toPolygons()) for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; per += Math.hypot(a[0] - b[0], a[1] - b[1]); }
            const thick = per > 0 ? 2 * comp.area() / per : 0, c = opt.clearance;
            const tongueMin = 2.4 + 2 * c, lapMin = 0.8 + 2 * c;
            let use = opt.joint;
            if (use === 'auto') use = thick >= 4 ? 'dowel' : thick >= tongueMin ? 'tongue' : thick >= lapMin ? 'lap' : 'glue';
            if (use === 'tongue' && thick < tongueMin) use = thick >= lapMin ? 'lap' : 'glue';
            if (use === 'lap' && thick < lapMin) use = 'glue';
            if (use === 'tongue' || use === 'lap') {
              const [lo0, hi0] = extent(prism ? high : part.solid, normal);
              const dReq = use === 'tongue' ? (opt.tongueDepth ?? opt.lapDepth) : opt.lapDepth;
              const depth = Math.max(1, Math.min(dReq, 0.4 * (hi0 - plane.d), prism ? Infinity : 0.4 * (plane.d - lo0)));
              const rings = comp.toPolygons().map((rg) => rg.map(([u, v]) => frameWorldPoint(B, u, v, plane.d)));
              const r = makeSeamJoint(W, use, comp, plane, high, low, thick, opt, depth);
              if (depth < dReq - 0.05) warnings.push({ code: 'jointDepthLimited', cut: ci, value: Math.round(depth * 10) / 10 });
              comp.delete?.();
              if (r && r.limited) warnings.push({ code: 'jointWidthLimited', cut: ci, kind: use, value: Math.round(r.width * 10) / 10 });
              if (r) { high = r.high; low = r.low; lipOnLow = true; placed++; joints.push({ kind: use, cut: ci, thick: Math.round(thick * 10) / 10, depth: Math.round(depth * 10) / 10, width: Math.round(r.width * 10) / 10, rings }); warnings.push({ code: use === 'lap' ? 'lapUsed' : 'tongueUsed', cut: ci, value: Math.round(thick * 10) / 10 }); }
              else warnings.push({ code: 'wallTooThin', cut: ci, value: Math.round(thick * 10) / 10 });
              continue;
            }
            if (use === 'glue') { comp.delete?.(); warnings.push({ code: 'wallTooThin', cut: ci, value: Math.round(thick * 10) / 10 }); continue; }
          }
          if (opt.minWall > 0) {
            // mean wall thickness of the section = 2 * area / perimeter (a full disc gives its radius, a thin ring its wall)
            let per = 0;
            for (const ring of comp.toPolygons()) for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; per += Math.hypot(a[0] - b[0], a[1] - b[1]); }
            const thick = per > 0 ? 2 * comp.area() / per : 0;
            if (thick < opt.minWall) {
              const col = opt.collar ? makeCollar(W, comp, plane, high, low, thick, opt) : null;
              comp.delete?.();
              if (col) { inserts.push(col.part); placed++; joints.push({ kind: 'collar', cut: ci }); warnings.push({ code: 'collarUsed', cut: ci, value: Math.round(col.depth * 10) / 10 }); }
              else warnings.push({ code: 'wallTooThin', cut: ci, value: Math.round(thick * 10) / 10 });
              continue;
            }
          }
          if (opt.joint === 'insert') {
            // ---- heat-set inserts: points come from the planner, the build itself is shared with hand-placed ones
            const rgA = opt.insertD / 2 + Math.max(0, opt.insertCham), wallA = insertWallFor(opt);
            let plan = { centers: [] };
            if (comp.area() >= Math.PI * rgA * rgA * 2) plan = planConnectors(comp, { diameter: opt.insertD, wall: wallA, count: opt.count, clearance: Math.max(0, opt.insertCham) });
            comp.delete?.();
            insertSeam(plan);
            continue;
          }
          // largest dowel (down to 3 mm) whose socket still keeps `wall` mm of material around it
          // a dowel does not have to be fat: shrink it (and its wall) step by step down to minDiameter
          const wallFor = (dd) => Math.min(opt.wall, Math.max(MIN_WALL, dd * 0.4));
          const dMin = Math.min(opt.diameter, opt.minDiameter);
          let dia = opt.diameter, plan = { centers: [] };
          for (;;) {
            if (comp.area() >= Math.PI * (dia / 2) ** 2 * 2) plan = planConnectors(comp, { diameter: dia, wall: dia < opt.diameter ? wallFor(dia) : opt.wall, count: opt.count, clearance: opt.clearance + INVERTED.chamfer + (opt.fused && opt.pegSide && opt.pegSide !== 'high' ? INVERTED.clr : 0) });
            if (plan.centers.length || dia <= dMin) break;
            dia = Math.max(dMin, dia - 0.5);
          }
          const wallUse = dia < opt.diameter ? wallFor(dia) : opt.wall;
          comp.delete?.();
          if (!plan.centers.length) { warnings.push({ code: 'jointTooSmall', cut: ci }); continue; }
          let placedHere = 0;
          const r = dia / 2, rs = r + opt.clearance;
          const want = opt.length / 2;
          const side = opt.fused ? (opt.pegSide || 'high') : 'high';
          const A = Math.max(0, opt.pegAir ?? 0.5);   // free room behind the peg / dowel end
          const rsI = rs + INVERTED.clr;   // inverted socket: a little more play (plus an entry chamfer inside the wall budget, see fit())
          const siteOf = (u, v, dd, inv) => (inv
            ? { cut: ci, plane, u, v, type: 'round', w: 2 * rsI, h0: plane.d - 0.4, h1: plane.d + (dd + A + INVERTED.deep) }
            : { cut: ci, plane, u, v, type: 'round', w: 2 * rs, h0: plane.d - (dd + (opt.fused ? A : 0.4)), h1: plane.d + (opt.fused ? 0.4 : dd + 0.4) });
          // how deep a socket fits on one side; the inverted one is tested with its chamfer radius and the deeper bottom, so the wall criteria stay exactly the same
          const fit = (u, v, inv) => (inv
            ? fitDepth(W, B, high, +1, u, v, plane.d, rsI + INVERTED.chamfer, wallUse + INVERTED.deep, want)
            : fitDepth(W, B, low, -1, u, v, plane.d, rs + INVERTED.chamfer, wallUse, want));
          const depthAt = (u, v) => {
            let inv = false, dd;
            if (opt.fused) {
              if (side === 'low') inv = true;
              else if (side === 'auto') { const a = fit(u, v, false), b = fit(u, v, true); inv = b >= a + 1; }   // swap only when the other side is clearly roomier
              dd = fit(u, v, inv);
            } else dd = Math.min(fitDepth(W, B, high, +1, u, v, plane.d, rs + INVERTED.chamfer, wallUse, want), fitDepth(W, B, low, -1, u, v, plane.d, rs + INVERTED.chamfer, wallUse, want));
            // another seam in the way: shorter, or none
            if (dd >= 4 && cuts.length > 1 && siteClash(siteOf(u, v, dd, inv), wallUse)) {
              const d0 = dd; while (dd >= 4 && siteClash(siteOf(u, v, dd, inv), wallUse)) dd -= 1;
              if (dd >= 4) warnings.push({ code: 'jointClash', cut: ci, value: dd }); else { if (d0 >= 4) warnings.push({ code: 'jointClashSkip', cut: ci }); return { d: 0, inv }; }
            }
            return { d: dd, inv };
          };
          const placeAt = [];
          const place = (u, v, d, inv) => {
            if (opt.fused && inv) {
              // INVERTED: peg fixed to the LOWER piece (it grows upwards, printed seam up), socket in the upper one with more play and an entry chamfer
              const dsock = d + A + INVERTED.deep;
              const sock = cylinderWorld(W, B, u, v, plane.d - 0.4, plane.d + dsock, rsI);
              const cham = coneWorld(W, B, u, v, plane.d - 0.01, plane.d + INVERTED.chamfer, rsI + INVERTED.chamfer + 0.01, rsI);
              const peg = coneWorld(W, B, u, v, plane.d - 0.4, plane.d + d, r, Math.max(0.5, r - 0.45));
              const hs = high.subtract(sock), h2 = hs.subtract(cham), l2 = low.add(peg);
              low.delete?.(); high.delete?.(); hs.delete?.(); sock.delete?.(); cham.delete?.(); peg.delete?.();
              high = h2; low = l2; lipOnLow = true;
              const mid = frameWorldPoint(B, u, v, plane.d + (d - 0.4) / 2);
              joints.push({ kind: 'peg', cut: ci, n: normal.slice(), pos: mid, radius: r, length: d + 0.4, inverted: true, air: A + INVERTED.deep, airDir: 1, sockR: rsI });
            } else if (opt.fused) {
              // peg fixed to the upper piece, socket in the lower one: nothing loose to lose or to print separately
              const sock = cylinderWorld(W, B, u, v, plane.d - (d + A), plane.d + 0.4, rs);
              const peg = coneWorld(W, B, u, v, plane.d - d, plane.d + 0.4, Math.max(0.5, r - 0.45), r);
              const chm = coneWorld(W, B, u, v, plane.d - INVERTED.chamfer, plane.d + 0.01, rs, rs + INVERTED.chamfer + 0.01);
              const ls = low.subtract(sock), l2 = ls.subtract(chm), h2 = high.add(peg);
              low.delete?.(); high.delete?.(); ls.delete?.(); chm.delete?.(); sock.delete?.(); peg.delete?.();
              high = h2; low = l2; pegged = true;
              // the peg only reaches into the LOWER piece (d deep) and 0.4 mm into the upper one: the mark spans exactly that, not d to both sides
              const mid = frameWorldPoint(B, u, v, plane.d - (d - 0.4) / 2);
              joints.push({ kind: 'peg', cut: ci, n: normal.slice(), pos: mid, radius: r, length: d + 0.4, air: A, airDir: -1, sockR: rs });
            } else {
              const sock = cylinderWorld(W, B, u, v, plane.d - (d + 0.4), plane.d + (d + 0.4), rs);
              const cl = coneWorld(W, B, u, v, plane.d - INVERTED.chamfer, plane.d + 0.01, rs, rs + INVERTED.chamfer + 0.01);
              const ch2 = coneWorld(W, B, u, v, plane.d - 0.01, plane.d + INVERTED.chamfer, rs + INVERTED.chamfer + 0.01, rs);
              const hs = high.subtract(sock), ls = low.subtract(sock), h2 = hs.subtract(ch2), l2 = ls.subtract(cl);
              high.delete?.(); low.delete?.(); hs.delete?.(); ls.delete?.(); cl.delete?.(); ch2.delete?.(); sock.delete?.();
              high = h2; low = l2;
              dowels.push({ n: normal.slice(), pos: frameWorldPoint(B, u, v, plane.d), length: 2 * (d + 0.4 - A), radius: r, cut: ci });
              joints.push({ kind: 'dowel', cut: ci, n: normal.slice(), pos: frameWorldPoint(B, u, v, plane.d), radius: r, length: 2 * (d + 0.4 - A), air: A, airDir: 0, sockR: rs });
            }
            addSite(siteOf(u, v, d, inv));
            placeAt.push([u, v]); placedHere++; placed++;
          };
          let failed = 0;
          for (const [u, v] of plan.centers) {
            const { d, inv } = depthAt(u, v);
            if (d >= 4) place(u, v, d, inv); else failed++;
          }
          // a planned point that has no room below it (tapering body): look for another admissible point nearer the middle
          if (failed && plan.pool) {
            const [cx, cy] = plan.centroid;
            const order = plan.pool.slice().sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
            const stride = Math.max(1, Math.floor(order.length / 40));
            let tries = 0;
            for (let k = 0; k < order.length && failed > 0 && tries < 25; k += stride) {
              const [u, v] = order[k];
              if (placeAt.some(([pu, pv]) => Math.hypot(pu - u, pv - v) < plan.minDist)) continue;
              tries++;
              const { d, inv } = depthAt(u, v);
              if (d >= 4) { place(u, v, d, inv); failed--; }
            }
          }
          for (let k = 0; k < failed; k++) warnings.push({ code: 'jointNoRoom', cut: ci });
          if (placedHere && dia < opt.diameter) warnings.push({ code: 'diameterReduced', cut: ci, value: dia });
        }
        if (comps.length === 0) warnings.push({ code: 'noSection', cut: ci });
      }

      // face areas for printing orientation, then separate disconnected pieces
      for (const [half, sign] of [[high, -1], [low, +1]]) {
        const pieces = opt.separate ? half.decompose() : [half];
        if (opt.separate) half.delete?.();
        for (const piece of pieces) {
          if (opt.separate && piece.volume() < minPiece) { piece.delete?.(); dropped++; continue; }
          const faces = part.cutFaces.slice();
          // the piece with a fixed peg must not lie on that face while printing
          const skipFace = pegged && sign < 0;
          // a bounded cut leaves a pocket in the rest: only the plug has a flat face to lie on
          if (!(prism && sign > 0) && !skipFace) {
            const secP = sectionAt(piece, plane, plane.d + (prism ? 0.02 : sign < 0 ? 0.01 : -0.01));
            const a = secP.area(); secP.delete?.();
            // the piece with a lip / tongue is printed with its seam facing UP (the lip grows upwards), the other one seam down
            if (eckeFaces) faces.push({ n: (sign < 0 ? eckeFaces.high : eckeFaces.low).slice(), area: a });
            else if (a > 0) faces.push({ n: normal.map((x) => x * sign * (lipOnLow && sign > 0 ? -1 : 1)), area: a });
          }
          next.push({ solid: piece, cutFaces: faces });
        }
      }
      part.solid.delete?.();
    }
    prism?.delete?.();
    parts = next;
    if (!effects[ci]) warnings.push({ code: 'cutNoEffect', cut: ci });
  });
  parts.push(...inserts);
  sites.forEach((o) => o.body.delete?.());
  if (dropped) warnings.push({ code: 'shardsDropped', cut: -1, value: dropped });
  return { parts, dowels, warnings, joints, effects };
}

/** Rotation (3x3, row-major) that turns unit vector `f` onto unit vector `t` (shortest way). */
export function rotationBetween(fIn, tIn) {
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const f = norm3(fIn), t = norm3(tIn);
  const c = dot3(f, t);
  if (c > 0.999999) return I;
  if (c < -0.999999) { // opposite: half turn about any axis perpendicular to f
    const a = Math.abs(f[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const ax = norm3(cross3(f, a));
    return [2 * ax[0] * ax[0] - 1, 2 * ax[0] * ax[1], 2 * ax[0] * ax[2], 2 * ax[1] * ax[0], 2 * ax[1] * ax[1] - 1, 2 * ax[1] * ax[2], 2 * ax[2] * ax[0], 2 * ax[2] * ax[1], 2 * ax[2] * ax[2] - 1];
  }
  const v = cross3(f, t), k = 1 / (1 + c);
  const vx = [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0];
  const vx2 = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let l = 0; l < 3; l++) vx2[i * 3 + j] += vx[i * 3 + l] * vx[l * 3 + j];
  return I.map((x, i) => x + vx[i] + vx2[i] * k);
}

/** Rotation (3x3, row-major) that turns the largest cut face of a part to face down (-Y); identity if none. */
export function printRotation(cutFaces) {
  if (!cutFaces || !cutFaces.length) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return rotationBetween(cutFaces.reduce((a, b) => (b.area > a.area ? b : a)).n, [0, -1, 0]);
}

/** Apply a 3x3 rotation, then stand the part on the bed (min y = 0, centred in x/z). Returns new Float32Array. */
export function orientForPrint(positions, rot, center = true) {
  const out = new Float32Array(positions.length);
  let minY = Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    const nx = rot[0] * x + rot[1] * y + rot[2] * z, ny = rot[3] * x + rot[4] * y + rot[5] * z, nz = rot[6] * x + rot[7] * y + rot[8] * z;
    out[i] = nx; out[i + 1] = ny; out[i + 2] = nz;
    if (ny < minY) minY = ny; if (nx < minX) minX = nx; if (nx > maxX) maxX = nx; if (nz < minZ) minZ = nz; if (nz > maxZ) maxZ = nz;
  }
  const cx = center ? (minX + maxX) / 2 : 0, cz = center ? (minZ + maxZ) / 2 : 0;
  for (let i = 0; i < out.length; i += 3) { out[i] -= cx; out[i + 1] -= minY; out[i + 2] -= cz; }
  return out;
}
