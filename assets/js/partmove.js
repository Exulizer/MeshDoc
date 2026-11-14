/**
 * Rigid moves for single parts (shells) of a multi-part model.
 * All functions work in place on a flat position array (x,y,z per vertex, Y up) plus the optional normal array,
 * and use vertexShell[v] = part index of vertex v. Pure functions, no three.js needed.
 */

/** Bounding box of the listed parts: { min:[x,y,z], max:[x,y,z] } or null when no vertex matches. */
export function partBounds(positions, vertexShell, parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (let v = 0; v < vertexShell.length; v++) {
    if (!parts.has(vertexShell[v])) continue;
    any = true;
    for (let k = 0; k < 3; k++) {
      const c = positions[3 * v + k];
      if (c < min[k]) min[k] = c;
      if (c > max[k]) max[k] = c;
    }
  }
  return any ? { min, max } : null;
}

/** Shifts the listed parts by (dx,dy,dz). */
export function movePartsBy(positions, vertexShell, parts, dx, dy, dz) {
  for (let v = 0; v < vertexShell.length; v++) {
    if (!parts.has(vertexShell[v])) continue;
    positions[3 * v] += dx; positions[3 * v + 1] += dy; positions[3 * v + 2] += dz;
  }
}

/** Rotates the listed parts together as one group around the centre of their bounding box. axis 'x'|'y'|'z', angle in degrees. */
export function rotateParts(positions, normals, vertexShell, parts, axis, degrees) {
  const b = partBounds(positions, vertexShell, parts);
  if (!b) return;
  const c = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
  const a = (degrees * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  // pick the two axes that spin, right-handed: x: y->z, y: z->x, z: x->y
  const [i, j] = axis === 'x' ? [1, 2] : axis === 'y' ? [2, 0] : [0, 1];
  for (let v = 0; v < vertexShell.length; v++) {
    if (!parts.has(vertexShell[v])) continue;
    const p = 3 * v;
    const u = positions[p + i] - c[i], w = positions[p + j] - c[j];
    positions[p + i] = c[i] + u * cos - w * sin;
    positions[p + j] = c[j] + u * sin + w * cos;
    if (normals) {
      const nu = normals[p + i], nw = normals[p + j];
      normals[p + i] = nu * cos - nw * sin;
      normals[p + j] = nu * sin + nw * cos;
    }
  }
}

/**
 * Keeps the listed parts on the print bed: pushes the group back inside X/Z (bed centred on 0, half sizes hx/hz) and above Y = 0.
 * An axis is left alone when the group is larger than the bed on it. Returns the applied shift [dx,dy,dz] or null.
 */
export function keepInBed(positions, vertexShell, parts, hx, hz) {
  const b = partBounds(positions, vertexShell, parts);
  if (!b) return null;
  const fix = (min, max, lo, hi) => {
    if (max - min > hi - lo + 1e-6) return 0;      // does not fit: leave this axis
    if (min < lo) return lo - min;
    if (max > hi) return hi - max;
    return 0;
  };
  const dx = fix(b.min[0], b.max[0], -hx, hx);
  const dz = fix(b.min[2], b.max[2], -hz, hz);
  const dy = b.min[1] < 0 ? -b.min[1] : 0;
  if (!dx && !dy && !dz) return null;
  movePartsBy(positions, vertexShell, parts, dx, dy, dz);
  return [dx, dy, dz];
}

/** Puts every listed part on its own onto the bed (its lowest point at Y = 0). */
export function dropPartsToBed(positions, vertexShell, parts) {
  for (const s of parts) {
    const b = partBounds(positions, vertexShell, new Set([s]));
    if (b) movePartsBy(positions, vertexShell, new Set([s]), 0, -b.min[1], 0);
  }
}

/** Centres the group of listed parts horizontally on the bed (X = 0, Z = 0); Y stays. */
export function centerPartsOnBed(positions, vertexShell, parts) {
  const b = partBounds(positions, vertexShell, parts);
  if (b) movePartsBy(positions, vertexShell, parts, -(b.min[0] + b.max[0]) / 2, 0, -(b.min[2] + b.max[2]) / 2);
}

/**
 * Lays all parts out side by side on the bed (along X, gap in mm), each flat on Y = 0, the row centred on X = Z = 0.
 * Order follows the part index. Returns the number of parts moved.
 */
export function arrangeParts(positions, vertexShell, shellCount, gap = 5) {
  const items = [];
  for (let s = 0; s < shellCount; s++) {
    const b = partBounds(positions, vertexShell, new Set([s]));
    if (b) items.push({ s, b });
  }
  if (!items.length) return 0;
  const total = items.reduce((sum, it) => sum + (it.b.max[0] - it.b.min[0]), 0) + gap * (items.length - 1);
  let x = -total / 2;
  for (const { s, b } of items) {
    const w = b.max[0] - b.min[0];
    movePartsBy(positions, vertexShell, new Set([s]), x - b.min[0], -b.min[1], -(b.min[2] + b.max[2]) / 2);
    x += w + gap;
  }
  return items.length;
}

/**
 * Gives every part its own copy of the vertices it uses. Needed when parts share vertex indices (touching parts that were
 * welded on import): moving a shared vertex would stretch triangles of the other part.
 * index: Uint32Array|Uint16Array (triangle corners), triangleShell[t] = part of triangle t.
 * Returns { positions, normals, index, added } where added = number of duplicated vertices (0 = nothing shared, inputs returned as is).
 */
export function splitVerticesByPart(positions, normals, index, triangleShell) {
  const V = positions.length / 3;
  const owner = new Int32Array(V).fill(-2);   // part that keeps the original vertex
  const extra = new Map();                    // "vertex:part" -> new vertex index
  const dupSrc = [];                          // source vertex of every appended copy
  const out = Uint32Array.from(index);
  for (let t = 0; t < triangleShell.length; t++) {
    const s = triangleShell[t];
    for (let k = 0; k < 3; k++) {
      const v = out[3 * t + k];
      if (owner[v] === -2) { owner[v] = s; continue; }
      if (owner[v] === s) continue;
      const key = v * 65536 + s; // parts are far below 65536; vertices stay below 2^37, exact in a double
      let nv = extra.get(key);
      if (nv === undefined) { nv = V + dupSrc.length; extra.set(key, nv); dupSrc.push(v); }
      out[3 * t + k] = nv;
    }
  }
  if (!dupSrc.length) return { positions, normals, index, added: 0 };
  const P = new Float32Array((V + dupSrc.length) * 3); P.set(positions);
  const N = normals ? new Float32Array((V + dupSrc.length) * 3) : null; if (N) N.set(normals);
  dupSrc.forEach((src, i) => {
    const d = 3 * (V + i);
    P[d] = positions[3 * src]; P[d + 1] = positions[3 * src + 1]; P[d + 2] = positions[3 * src + 2];
    if (N) { N[d] = normals[3 * src]; N[d + 1] = normals[3 * src + 1]; N[d + 2] = normals[3 * src + 2]; }
  });
  return { positions: P, normals: N, index: out, added: dupSrc.length };
}

/**
 * Gives every triangle and every vertex a part, also the ones the analysis left at -1 (collapsed / sliver triangles).
 * An unassigned triangle joins the part of one of its assigned corners, otherwise the part with the nearest centre.
 * centers[i] = [x,y,z] of part i. Returns { triangleShell, vertexShell } as new arrays; inputs stay untouched.
 */
export function resolveParts(positions, index, triangleShell, vertexShell, centers) {
  const T = triangleShell.length;
  const tri = Int32Array.from(triangleShell), vs = Int32Array.from(vertexShell);
  const corner = (t, k) => (index ? index[3 * t + k] : 3 * t + k);
  for (let t = 0; t < T; t++) {
    if (tri[t] >= 0) continue;
    let p = -1;
    for (let k = 0; k < 3 && p < 0; k++) p = vs[corner(t, k)];
    if (p < 0 && centers.length) {
      let cx = 0, cy = 0, cz = 0;
      for (let k = 0; k < 3; k++) { const c = corner(t, k); cx += positions[3 * c] / 3; cy += positions[3 * c + 1] / 3; cz += positions[3 * c + 2] / 3; }
      let best = Infinity;
      centers.forEach((c, i) => { const d = (c[0] - cx) ** 2 + (c[1] - cy) ** 2 + (c[2] - cz) ** 2; if (d < best) { best = d; p = i; } });
    }
    tri[t] = p;
    if (p >= 0) for (let k = 0; k < 3; k++) { const c = corner(t, k); if (vs[c] < 0) vs[c] = p; }
  }
  return { triangleShell: tri, vertexShell: vs };
}

/**
 * Removes triangles the analysis assigned to no part (triangleShell < 0): collapsed slivers with two coinciding corners.
 * They carry no surface, but when the parts move they show up as thin lines between a part and its old neighbour.
 * Works for indexed (index given) and non-indexed (index null) data. Returns { positions, normals, index, removed }.
 */
export function dropUnassignedTriangles(positions, normals, index, triangleShell) {
  let removed = 0;
  for (let t = 0; t < triangleShell.length; t++) if (triangleShell[t] < 0) removed++;
  if (!removed) return { positions, normals, index, removed: 0 };
  const keep = triangleShell.length - removed;
  if (index) {
    const out = new Uint32Array(keep * 3);
    let o = 0;
    for (let t = 0; t < triangleShell.length; t++) if (triangleShell[t] >= 0) { out[o++] = index[3 * t]; out[o++] = index[3 * t + 1]; out[o++] = index[3 * t + 2]; }
    return { positions, normals, index: out, removed };
  }
  const P = new Float32Array(keep * 9), N = normals ? new Float32Array(keep * 9) : null;
  let o = 0;
  for (let t = 0; t < triangleShell.length; t++) {
    if (triangleShell[t] < 0) continue;
    P.set(positions.subarray(9 * t, 9 * t + 9), o);
    if (N) N.set(normals.subarray(9 * t, 9 * t + 9), o);
    o += 9;
  }
  return { positions: P, normals: N, index: null, removed };
}
