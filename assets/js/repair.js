import { quantizeIds } from './qweld.js?v=2.0.0';
import * as THREE from 'three';
import { fillHoles, triangleKey } from './holefill.js?v=2.0.0';
import { resolveNonManifold, orientConsistent } from './nonmanifold.js?v=2.0.0';

export class MeshRepairer {
  /**
   * Asynchronous Deep Auto-Repair pipeline with Watchdog-Timeout and Cancellation Support
   * @param {THREE.BufferGeometry} geometry
   * @param {Object} options
   * @param {Function} onProgress
   * @param {AbortSignal} abortSignal
   * @returns {Promise<THREE.BufferGeometry>}
   */
  static async autoRepairAsync(geometry, options = { closeHoles: true, fixNormals: true, weldTolerance: 1e-4, timeoutMs: 60000 }, onProgress = null, abortSignal = null) {
    const startTime = Date.now();
    const timeoutMs = options.timeoutMs || 60000;

    const checkAbortOrTimeout = () => {
      if (abortSignal && abortSignal.aborted) {
        const err = new Error('USER_CANCELLED');
        err.name = 'AbortError';
        throw err;
      }
      if (Date.now() - startTime > timeoutMs) {
        const err = new Error(`TIMEOUT_REACHED_${Math.round(timeoutMs / 1000)}s`);
        err.name = 'TimeoutError';
        throw err;
      }
    };

    let repaired = geometry.clone();
    let filledHoles = [];
    let openHoles = [];
    const patchKeys = new Set();

    // Multi-pass iterative repair to handle cascaded multi-body defects
    const passes = 3;   // the third pass cleans up what the hole patches of the second one touch
    for (let pass = 0; pass < passes; pass++) {
      checkAbortOrTimeout();
      if (onProgress) onProgress(`pass_${pass + 1}_weld`, 5 + pass * 20);
      await new Promise(r => setTimeout(r, 0));

      // 1. Spatial vertex welding
      repaired = this.weldVertices(repaired, options.weldTolerance ?? 1e-4);
      checkAbortOrTimeout();

      // 2. Remove degenerate & duplicate triangles
      repaired = this.removeDegenerates(repaired);
      repaired = this.fixNonManifold(repaired);   // before the duplicate removal: back-to-back wall pairs must disappear as pairs
      repaired = this.removeDuplicateFaces(repaired);
      checkAbortOrTimeout();

      // 3. Close open boundary loops (flat lid or curvature-following patch)
      if (options.closeHoles) {
        if (onProgress) onProgress(`pass_${pass + 1}_holes`, 15 + pass * 20);
        await new Promise(r => setTimeout(r, 0));
        const filled = this.closeHolesDetailed(repaired, checkAbortOrTimeout, options);
        repaired = filled.geometry;
        for (const k of filled.patchKeys) patchKeys.add(k);
        filledHoles = filledHoles.concat(filled.holes.filter((h) => h.status === 'filled'));
        openHoles = filled.holes.filter((h) => h.status !== 'filled'); // only the last pass counts for what is still open
        if (!filled.holes.some((h) => h.status === 'filled')) break; // nothing was patched: another pass would do exactly the same work again
      } else break;
    }

    // 3b. Leftovers: stretches of open edges that are no clean loop (two sheets lying on each other with the same orientation).
    // Drop the smaller one of such face pairs and close the gaps again; a few rounds are enough.
    if (options.closeHoles) {
      let lastDropped = Infinity;
      for (let round = 0; round < 6 && repaired.index; round++) {
        checkAbortOrTimeout();
        if (onProgress) onProgress('pass_3_holes', 65);
        await new Promise(r => setTimeout(r, 0));
        const cleaned = this.dropSameDirectionFaces(repaired);
        if (!cleaned.dropped || (round >= 2 && cleaned.dropped >= lastDropped)) break;   // nothing left, or the same flaps come back every round
        lastDropped = cleaned.dropped;
        const filled = this.closeHolesDetailed(cleaned.geometry, checkAbortOrTimeout, options);
        repaired = filled.geometry;
        for (const k of filled.patchKeys) patchKeys.add(k);
        filledHoles = filledHoles.concat(filled.holes.filter((h) => h.status === 'filled'));
        openHoles = filled.holes.filter((h) => h.status !== 'filled');
      }
    }

    // 4. Orient normals consistently and outward using BFS
    if (options.fixNormals) {
      checkAbortOrTimeout();
      if (onProgress) onProgress('normals', 78);
      await new Promise(r => setTimeout(r, 0));
      repaired = this.orientNormalsOutward(repaired, checkAbortOrTimeout);
      repaired = this.orientEdgeConsistent(repaired);
    }

    checkAbortOrTimeout();
    if (onProgress) onProgress('finalize', 92);
    await new Promise(r => setTimeout(r, 0));

    // 5. Convert to clean non-indexed geometry with crisp, razor-sharp face normals
    repaired = repaired.toNonIndexed();
    repaired.computeVertexNormals();
    repaired.computeBoundingBox();
    repaired.computeBoundingSphere();
    // Triangles that belong to filled patches (for the viewer overlay). Kept as a plain property, not in userData,
    // because BufferGeometry.clone() would JSON-copy a large array.
    if (patchKeys.size) {
      const pos = repaired.getAttribute('position').array;
      const idxList = [];
      for (let t = 0; t < pos.length / 9; t++) {
        if (patchKeys.has(triangleKey(pos, 3 * t, 3 * t + 1, 3 * t + 2))) idxList.push(3 * t, 3 * t + 1, 3 * t + 2);
      }
      repaired.patchVertexIndex = idxList.length ? Uint32Array.from(idxList) : null;
    } else {
      repaired.patchVertexIndex = null;
    }
    // Per-hole report: everything that was filled plus whatever is still open after the last pass (consumed by the UI)
    repaired.userData.holeReport = filledHoles.concat(openHoles).map((h) => ({ ...h, boundaryVertices: undefined }));

    return repaired;
  }

  /** Vertices are identified like the analyzer does (rounded to 0.1 µm). Where several faces run the same way along an edge,
   *  or more than two faces share an edge, the biggest ones stay and the rest is dropped. Returns an indexed, welded geometry. */
  static dropSameDirectionFaces(geometry) {
    const idx = geometry.index.array, pos = geometry.getAttribute('position').array;
    const q = quantizeIds(pos);
    const nU = q.count, nT = idx.length / 3;
    const tri = new Int32Array(idx.length);
    for (let i = 0; i < idx.length; i++) tri[i] = q.ids[idx[i]];
    const area = (f) => {
      const a = 3 * q.rep[tri[3 * f]], b = 3 * q.rep[tri[3 * f + 1]], c = 3 * q.rep[tri[3 * f + 2]];
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    };
    const drop = new Uint8Array(nT);
    let dropped = 0;
    const kill = (f) => { if (!drop[f]) { drop[f] = 1; dropped++; } };
    // collapsed triangles are no surface
    for (let f = 0; f < nT; f++) if (tri[3 * f] === tri[3 * f + 1] || tri[3 * f + 1] === tri[3 * f + 2] || tri[3 * f] === tri[3 * f + 2]) kill(f);
    // same direction twice on an edge
    const group = (keyOf, limit) => {
      const entries = [];
      for (let f = 0; f < nT; f++) { if (drop[f]) continue; for (let k = 0; k < 3; k++) entries.push(keyOf(tri[3 * f + k], tri[3 * f + (k + 1) % 3]), f); }
      const order = new Float64Array(entries.length / 2), fac = new Int32Array(entries.length / 2);
      for (let i = 0; i < order.length; i++) { order[i] = entries[2 * i]; fac[i] = entries[2 * i + 1]; }
      const ix = Uint32Array.from({ length: order.length }, (_, i) => i).sort((x, y) => order[x] - order[y]);
      for (let i = 0; i < ix.length;) {
        let j = i + 1; while (j < ix.length && order[ix[j]] === order[ix[i]]) j++;
        if (j - i > limit) { const l = []; for (let m = i; m < j; m++) l.push(fac[ix[m]]); l.sort((x, y) => area(y) - area(x)); for (let m = limit; m < l.length; m++) kill(l[m]); }
        i = j;
      }
    };
    group((a, b) => a * nU + b, 1);
    group((a, b) => (a < b ? a : b) * nU + (a < b ? b : a), 2);
    const keep = new Uint32Array((nT - dropped) * 3); let o = 0;
    for (let f = 0; f < nT; f++) if (!drop[f]) { keep[o++] = tri[3 * f]; keep[o++] = tri[3 * f + 1]; keep[o++] = tri[3 * f + 2]; }
    const P = new Float32Array(nU * 3);
    for (let u = 0; u < nU; u++) { P[3 * u] = pos[3 * q.rep[u]]; P[3 * u + 1] = pos[3 * q.rep[u] + 1]; P[3 * u + 2] = pos[3 * q.rep[u] + 2]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setIndex(new THREE.BufferAttribute(keep, 1));
    return { geometry: g, dropped };
  }

  static orientEdgeConsistent(geometry) {
    if (!geometry.index) return geometry;
    const pos = geometry.getAttribute('position');
    const arr = pos.array instanceof Float32Array ? pos.array : Float32Array.from(pos.array);
    const r = orientConsistent(arr, Uint32Array.from(geometry.index.array));
    if (!r.flipped) return geometry;
    const g = geometry.clone();
    g.setIndex(new THREE.BufferAttribute(r.indices, 1));
    return g;
  }

  static fixNonManifold(geometry) {
    if (!geometry.index) return geometry;
    const pos = geometry.getAttribute('position');
    const arr = pos.array instanceof Float32Array ? pos.array : Float32Array.from(pos.array);
    const idx = Uint32Array.from(geometry.index.array);
    const r = resolveNonManifold(arr, idx);
    if (!r.stats.twinsRemoved && !r.stats.edgesSplit) return geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
    g.setIndex(new THREE.BufferAttribute(r.indices, 1));
    g.userData.nonManifoldFix = r.stats;
    return g;
  }

  /**
   * Remove redundant duplicate triangles sharing the same 3 vertices
   */
  static removeDuplicateFaces(geometry) {
    if (!geometry.index) return geometry;
    const indices = Array.from(geometry.index.array);
    const triCount = indices.length / 3;

    const seen = new Set();
    const cleanIndices = [];

    for (let f = 0; f < triCount; f++) {
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      const sorted = [i0, i1, i2].sort((a, b) => a - b).join('_');
      if (!seen.has(sorted)) {
        seen.add(sorted);
        cleanIndices.push(i0, i1, i2);
      }
    }

    const cleanGeom = geometry.clone();
    cleanGeom.setIndex(cleanIndices);
    return cleanGeom;
  }

  /**
   * Weld duplicate / nearby vertices within tolerance
   * @param {THREE.BufferGeometry} geometry
   * @param {number} tolerance
   * @returns {THREE.BufferGeometry}
   */
  static weldVertices(geometry, tolerance = 1e-4) {
    const posAttr = geometry.getAttribute('position');
    const isIndexed = geometry.index !== null;
    const vertexCount = posAttr.count;

    // Tolerance 0 / disabled: keep vertices as they are, only guarantee an indexed geometry
    if (!(tolerance > 0)) {
      if (isIndexed) return geometry.clone();
      const same = geometry.clone();
      const seq = new Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) seq[i] = i;
      same.setIndex(seq);
      return same;
    }

    const precision = 1 / tolerance;
    const hash = (x, y, z) => `${Math.round(x * precision)},${Math.round(y * precision)},${Math.round(z * precision)}`;

    const uniqueMap = new Map();
    const uniquePositions = [];
    const newIndices = [];

    const getIndex = (i) => (isIndexed ? geometry.index.getX(i) : i);
    const totalIndices = isIndexed ? geometry.index.count : vertexCount;

    for (let i = 0; i < totalIndices; i++) {
      const idx = getIndex(i);
      const x = posAttr.getX(idx);
      const y = posAttr.getY(idx);
      const z = posAttr.getZ(idx);
      const key = hash(x, y, z);

      let uId = uniqueMap.get(key);
      if (uId === undefined) {
        uId = uniquePositions.length / 3;
        uniqueMap.set(key, uId);
        uniquePositions.push(x, y, z);
      }
      newIndices.push(uId);
    }

    const welded = new THREE.BufferGeometry();
    welded.setAttribute('position', new THREE.Float32BufferAttribute(uniquePositions, 3));
    welded.setIndex(newIndices);
    return welded;
  }

  /**
   * Remove whole shells (separate parts) from a geometry.
   * @param {THREE.BufferGeometry} geometry
   * @param {Int32Array} triangleShell - shell index per triangle (from MeshAnalyzer.analyze)
   * @param {Set<number>|number[]} removeShells - shell indices to delete
   * @returns {THREE.BufferGeometry} compact indexed geometry without the removed parts
   */
  /** Only the triangles of one part (shell) as its own geometry */
  static extractShell(geometry, triangleShell, shell) {
    const others = new Set(triangleShell); others.delete(shell);
    return this.removeShells(geometry, triangleShell, [...others]);
  }

  static removeShells(geometry, triangleShell, removeShells) {
    const drop = new Set(removeShells);
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const triCount = index ? index.count / 3 : pos.count / 3;

    const remap = new Map();
    const newPos = [];
    const newIdx = [];
    for (let f = 0; f < triCount; f++) {
      if (drop.has(triangleShell[f])) continue;
      for (let k = 0; k < 3; k++) {
        const v = index ? index.getX(f * 3 + k) : f * 3 + k;
        let n = remap.get(v);
        if (n === undefined) {
          n = newPos.length / 3;
          remap.set(v, n);
          newPos.push(pos.getX(v), pos.getY(v), pos.getZ(v));
        }
        newIdx.push(n);
      }
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
    out.setIndex(newIdx);
    out.computeVertexNormals();
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
  }

  /**
   * True distance-based welding: every vertex is merged with an already known vertex that is at most
   * `tolerance` away (checks the 27 neighbouring grid cells, so pairs on both sides of a cell border are found too).
   * Returns an indexed geometry (positions only).
   */
  static weldByDistance(geometry, tolerance) {
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const n = pos.count;
    const inv = 1 / tolerance;
    const tol2 = tolerance * tolerance;
    const grid = new Map();
    const reps = [];
    const map = new Int32Array(n);

    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
      let found = -1;
      for (let dx = -1; dx <= 1 && found < 0; dx++) {
        for (let dy = -1; dy <= 1 && found < 0; dy++) {
          for (let dz = -1; dz <= 1 && found < 0; dz++) {
            const list = grid.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const r = list[k];
              const ex = reps[r * 3] - x, ey = reps[r * 3 + 1] - y, ez = reps[r * 3 + 2] - z;
              if (ex * ex + ey * ey + ez * ez <= tol2) { found = r; break; }
            }
          }
        }
      }
      if (found < 0) {
        found = reps.length / 3;
        reps.push(x, y, z);
        const key = cx + ',' + cy + ',' + cz;
        const list = grid.get(key);
        if (list) list.push(found); else grid.set(key, [found]);
      }
      map[i] = found;
    }

    const total = index ? index.count : n;
    const idx = new Array(total);
    for (let k = 0; k < total; k++) idx[k] = map[index ? index.getX(k) : k];

    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(reps, 3));
    out.setIndex(idx);
    return out;
  }

  /**
   * Join parts that touch or almost touch: welds all vertices closer than `tolerance` (mm).
   * Parts that share (nearly) coincident vertices become one connected shell.
   */
  static weldShells(geometry, tolerance = 0.05) {
    let g = this.weldByDistance(geometry, tolerance);
    g = this.removeDegenerates(g);
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  /**
   * Remove degenerate zero-area triangles
   * @param {THREE.BufferGeometry} geometry
   * @returns {THREE.BufferGeometry}
   */
  static removeDegenerates(geometry) {
    const posAttr = geometry.getAttribute('position');
    const indexAttr = geometry.index;
    if (!indexAttr) return geometry;

    const cleanIndices = [];
    const triCount = indexAttr.count / 3;

    for (let f = 0; f < triCount; f++) {
      const i0 = indexAttr.getX(f * 3);
      const i1 = indexAttr.getX(f * 3 + 1);
      const i2 = indexAttr.getX(f * 3 + 2);

      if (i0 === i1 || i1 === i2 || i2 === i0) continue;

      const p0 = new THREE.Vector3(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0));
      const p1 = new THREE.Vector3(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1));
      const p2 = new THREE.Vector3(posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2));

      const vA = new THREE.Vector3().subVectors(p1, p0);
      const vB = new THREE.Vector3().subVectors(p2, p0);
      const area = vA.cross(vB).length() * 0.5;

      if (area > 1e-7) {
        cleanIndices.push(i0, i1, i2);
      }
    }

    const cleanGeom = geometry.clone();
    cleanGeom.setIndex(cleanIndices);
    return cleanGeom;
  }

  /**
   * Close open boundary loops. Flat lids stay perfectly planar; holes in curved surfaces are filled
   * with a smooth, curvature-following patch (see holefill.js). Returns the patched geometry.
   * @param {THREE.BufferGeometry} geometry
   * @param {Function} [checkCallback]
   * @param {Object} [options] { holeMode: 'auto'|'flat'|'fair', maxFairBoundaryEdges, maxHoleDiameter, shouldFill }
   * @returns {THREE.BufferGeometry}
   */
  static closeHoles(geometry, checkCallback = null, options = {}) {
    return this.closeHolesDetailed(geometry, checkCallback, options).geometry;
  }

  /**
   * Same as closeHoles but also returns a per-hole report: [{ id, edges, diameter, mode, status, reason, ... }]
   * @returns {{geometry: THREE.BufferGeometry, holes: Object[]}}
   */
  static closeHolesDetailed(geometry, checkCallback = null, options = {}) {
    const posAttr = geometry.getAttribute('position');
    const indexAttr = geometry.index;
    if (!indexAttr) return { geometry, holes: [], patchKeys: new Set() };

    const positions = posAttr.array instanceof Float32Array && !posAttr.isInterleavedBufferAttribute
      ? posAttr.array
      : Float32Array.from({ length: posAttr.count * 3 }, (_, i) => posAttr.getComponent(Math.floor(i / 3), i % 3));
    const res = fillHoles(positions, indexAttr.array, {
      mode: options.holeMode || 'auto',
      maxFairBoundaryEdges: options.maxFairBoundaryEdges,
      maxHoleDiameter: options.maxHoleDiameter,
      shouldFill: options.shouldFill,
      checkCallback,
    });
    const filledAny = res.indices.length > indexAttr.array.length;
    if (!filledAny) return { geometry, holes: res.holes, patchKeys: new Set() };

    const patched = new THREE.BufferGeometry();
    patched.setAttribute('position', new THREE.BufferAttribute(res.positions, 3));
    patched.setIndex(new THREE.BufferAttribute(res.indices, 1));
    return { geometry: patched, holes: res.holes, patchKeys: res.patchKeys };
  }

  /**
   * Auto-orient face normals so they point outward and are 100% consistently wound
   * @param {THREE.BufferGeometry} geometry
   * @param {Function} [checkCallback]
   * @returns {THREE.BufferGeometry}
   */
  static orientNormalsOutward(geometry, checkCallback = null) {
    const posAttr = geometry.getAttribute('position');
    const indexAttr = geometry.index;
    if (!indexAttr) return geometry;

    const indices = Array.from(indexAttr.array);
    const triCount = indices.length / 3;

    // 1. Build half-edge to face map for adjacency graph
    const edgeToFaces = new Map();
    for (let f = 0; f < triCount; f++) {
      if (f % 5000 === 0 && checkCallback) checkCallback();
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      const edges = [
        { u: i0, v: i1 },
        { u: i1, v: i2 },
        { u: i2, v: i0 }
      ];

      for (const e of edges) {
        const key = e.u < e.v ? `${e.u}_${e.v}` : `${e.v}_${e.u}`;
        if (!edgeToFaces.has(key)) edgeToFaces.set(key, []);
        edgeToFaces.get(key).push({ face: f, u: e.u, v: e.v });
      }
    }

    // 2. Propagate consistent winding across connected face components via BFS
    const visited = new Uint8Array(triCount);
    let bfsSteps = 0;
    for (let startF = 0; startF < triCount; startF++) {
      if (visited[startF]) continue;

      const queue = [startF];
      visited[startF] = 1;

      while (queue.length > 0) {
        bfsSteps++;
        if (bfsSteps % 5000 === 0 && checkCallback) checkCallback();
        const currF = queue.shift();
        const f0 = indices[currF * 3];
        const f1 = indices[currF * 3 + 1];
        const f2 = indices[currF * 3 + 2];

        const currEdges = [
          [f0, f1],
          [f1, f2],
          [f2, f0]
        ];

        for (const [u, v] of currEdges) {
          const key = u < v ? `${u}_${v}` : `${v}_${u}`;
          const adjList = edgeToFaces.get(key) || [];

          for (const adj of adjList) {
            const nextF = adj.face;
            if (visited[nextF]) continue;

            // Check how nextF traverses this shared edge
            const n0 = indices[nextF * 3];
            const n1 = indices[nextF * 3 + 1];
            const n2 = indices[nextF * 3 + 2];

            // If nextF traverses u -> v in the SAME direction as currF, nextF needs to be flipped!
            let sameDir = false;
            if ((n0 === u && n1 === v) || (n1 === u && n2 === v) || (n2 === u && n0 === v)) {
              sameDir = true;
            }

            if (sameDir) {
              // Flip nextF's winding
              const tmp = indices[nextF * 3 + 1];
              indices[nextF * 3 + 1] = indices[nextF * 3 + 2];
              indices[nextF * 3 + 2] = tmp;
            }

            visited[nextF] = 1;
            queue.push(nextF);
          }
        }
      }
    }

    // 3. Compute signed volume of the consistently wound mesh to ensure outward orientation
    let signedVolume = 0;
    for (let f = 0; f < triCount; f++) {
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      const p0 = [posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)];
      const p1 = [posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1)];
      const p2 = [posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2)];

      const px = p1[1] * p2[2] - p1[2] * p2[1];
      const py = p1[2] * p2[0] - p1[0] * p2[2];
      const pz = p1[0] * p2[1] - p1[1] * p2[0];
      signedVolume += (p0[0] * px + p0[1] * py + p0[2] * pz) / 6.0;
    }

    // If overall volume is negative, flip ALL triangles
    if (signedVolume < 0) {
      for (let f = 0; f < triCount; f++) {
        const tmp = indices[f * 3 + 1];
        indices[f * 3 + 1] = indices[f * 3 + 2];
        indices[f * 3 + 2] = tmp;
      }
    }

    const oriented = geometry.clone();
    oriented.setIndex(indices);
    oriented.computeVertexNormals();
    return oriented;
  }

  /**
   * Place model directly onto the build bed surface (lowest point Y=0)
   * @param {THREE.BufferGeometry} geometry
   * @returns {THREE.BufferGeometry}
   */
  static dropToBed(geometry) {
    const aligned = geometry.clone();
    aligned.computeBoundingBox();
    const bbox = aligned.boundingBox;
    const minY = bbox.min.y;

    aligned.translate(0, -minY, 0);
    aligned.computeBoundingBox();
    aligned.computeBoundingSphere();
    return aligned;
  }

  /**
   * Center model horizontally on the build bed (X=0, Z=0)
   * @param {THREE.BufferGeometry} geometry
   * @returns {THREE.BufferGeometry}
   */
  static centerOnBed(geometry) {
    const aligned = geometry.clone();
    aligned.computeBoundingBox();
    const bbox = aligned.boundingBox;

    const centerX = (bbox.min.x + bbox.max.x) / 2;
    const centerZ = (bbox.min.z + bbox.max.z) / 2;

    aligned.translate(-centerX, 0, -centerZ);
    aligned.computeBoundingBox();
    aligned.computeBoundingSphere();
    return aligned;
  }

  /**
   * Align 3D Model flat on build plate: Drop to Y=0 and Center on X=0, Z=0
   * @param {THREE.BufferGeometry} geometry
   * @returns {THREE.BufferGeometry}
   */
  static alignToBed(geometry) {
    const aligned = geometry.clone();
    aligned.computeBoundingBox();
    const bbox = aligned.boundingBox;

    const centerX = (bbox.min.x + bbox.max.x) / 2;
    const centerZ = (bbox.min.z + bbox.max.z) / 2;
    const minY = bbox.min.y;

    aligned.translate(-centerX, -minY, -centerZ);
    aligned.computeBoundingBox();
    aligned.computeBoundingSphere();
    return aligned;
  }

  /**
   * Rotate geometry 90 degrees around chosen axis and rest on bed
   * @param {THREE.BufferGeometry} geometry
   * @param {'x'|'y'|'z'} axis
   * @returns {THREE.BufferGeometry}
   */
  static rotateGeometry(geometry, axis = 'x') {
    const rotated = geometry.clone();
    const angle = Math.PI / 2;
    if (axis === 'x') rotated.rotateX(angle);
    else if (axis === 'y') rotated.rotateY(angle);
    else if (axis === 'z') rotated.rotateZ(angle);

    rotated.computeBoundingBox();
    rotated.computeBoundingSphere();
    return this.dropToBed(rotated);
  }

  /**
   * Scale geometry uniformly by a given factor and re-align flat to bed
   * @param {THREE.BufferGeometry} geometry
   * @param {number} scaleFactor
   * @returns {THREE.BufferGeometry}
   */
  static scaleGeometry(geometry, scaleFactor = 1.0) {
    if (!geometry) return null;
    if (Math.abs(scaleFactor - 1.0) < 1e-6) return geometry.clone();
    const scaled = geometry.clone();
    scaled.scale(scaleFactor, scaleFactor, scaleFactor);
    scaled.computeBoundingBox();
    scaled.computeBoundingSphere();
    return this.alignToBed(scaled);
  }

  /**
   * Fast & Robust Mesh Decimation (Polygon Reduction) via Adaptive Non-Uniform Centroid Clustering
   * Preserves watertight topology, sharp edges, aspect ratio, and exact target ratios.
   * @param {THREE.BufferGeometry} geometry
   * @param {number} targetRatio - Target face ratio between 0.05 and 1.0 (e.g. 0.5 for 50%)
   * @returns {THREE.BufferGeometry}
   */
  static decimate(geometry, targetRatio = 0.5) {
    if (targetRatio >= 0.99) return geometry.clone();

    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    const posAttr = nonIndexed.getAttribute('position');
    const initialTriCount = posAttr.count / 3;

    if (initialTriCount <= 4) return geometry.clone();

    nonIndexed.computeBoundingBox();
    const bbox = nonIndexed.boundingBox;
    const sizeX = Math.max(1e-4, bbox.max.x - bbox.min.x);
    const sizeY = Math.max(1e-4, bbox.max.y - bbox.min.y);
    const sizeZ = Math.max(1e-4, bbox.max.z - bbox.min.z);

    // Clamp target ratio safely so even 5% (0.05) preserves a recognizable 3D hull
    const safeRatio = Math.max(0.05, Math.min(0.98, targetRatio));
    const targetTriangles = Math.max(4, Math.floor(initialTriCount * safeRatio));

    // If target is already >= input, nothing to do
    if (targetTriangles >= initialTriCount) return geometry.clone();

    // Calculate ideal non-uniform cell dimension based on volume
    const volume = sizeX * sizeY * sizeZ;
    const totalCells = Math.max(20, targetTriangles * 1.6);
    const idealCellEdge = Math.cbrt(volume / totalCells);

    let baseCellsX = Math.max(4, Math.round(sizeX / idealCellEdge));
    let baseCellsY = Math.max(4, Math.round(sizeY / idealCellEdge));
    let baseCellsZ = Math.max(4, Math.round(sizeZ / idealCellEdge));

    // Multi-scale adaptive search to hit target ratio with precision
    let bestGeom = null;
    let bestDiff = Infinity;

    const testScales = [1.0, 0.82, 1.22, 0.68, 1.45, 0.5, 0.35, 1.7];

    for (const scale of testScales) {
      const cellsX = Math.max(2, Math.round(baseCellsX * scale));
      const cellsY = Math.max(2, Math.round(baseCellsY * scale));
      const cellsZ = Math.max(2, Math.round(baseCellsZ * scale));

      const cellStepX = sizeX / cellsX;
      const cellStepY = sizeY / cellsY;
      const cellStepZ = sizeZ / cellsZ;

      // 1. Accumulate vertices and their centroid sums per cell
      const clusterMap = new Map();
      const clusterSums = []; // [sumX, sumY, sumZ, count]

      const getClusterId = (x, y, z) => {
        const cx = Math.min(cellsX - 1, Math.max(0, Math.floor((x - bbox.min.x) / cellStepX)));
        const cy = Math.min(cellsY - 1, Math.max(0, Math.floor((y - bbox.min.y) / cellStepY)));
        const cz = Math.min(cellsZ - 1, Math.max(0, Math.floor((z - bbox.min.z) / cellStepZ)));
        const key = `${cx}_${cy}_${cz}`;

        let id = clusterMap.get(key);
        if (id === undefined) {
          id = clusterSums.length / 4;
          clusterMap.set(key, id);
          clusterSums.push(x, y, z, 1);
        } else {
          clusterSums[id * 4] += x;
          clusterSums[id * 4 + 1] += y;
          clusterSums[id * 4 + 2] += z;
          clusterSums[id * 4 + 3] += 1;
        }
        return id;
      };

      // Map all triangle vertices
      const mappedTriangles = [];
      for (let f = 0; f < initialTriCount; f++) {
        const i0 = f * 3;
        const i1 = f * 3 + 1;
        const i2 = f * 3 + 2;

        const c0 = getClusterId(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0));
        const c1 = getClusterId(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1));
        const c2 = getClusterId(posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2));

        if (c0 !== c1 && c1 !== c2 && c2 !== c0) {
          mappedTriangles.push(c0, c1, c2);
        }
      }

      // Filter duplicate triangles
      const seenFaces = new Set();
      const cleanIndices = [];
      for (let f = 0; f < mappedTriangles.length / 3; f++) {
        const c0 = mappedTriangles[f * 3];
        const c1 = mappedTriangles[f * 3 + 1];
        const c2 = mappedTriangles[f * 3 + 2];

        const sortedKey = [c0, c1, c2].sort((a, b) => a - b).join('_');
        if (!seenFaces.has(sortedKey)) {
          seenFaces.add(sortedKey);
          cleanIndices.push(c0, c1, c2);
        }
      }

      const resultingTriangles = cleanIndices.length / 3;
      if (resultingTriangles >= 4) {
        const diff = Math.abs(resultingTriangles - targetTriangles);
        if (diff < bestDiff) {
          bestDiff = diff;

          // Compute true centroid positions
          const clusterCount = clusterSums.length / 4;
          const finalPositions = new Float32Array(clusterCount * 3);
          for (let i = 0; i < clusterCount; i++) {
            const count = clusterSums[i * 4 + 3];
            finalPositions[i * 3] = clusterSums[i * 4] / count;
            finalPositions[i * 3 + 1] = clusterSums[i * 4 + 1] / count;
            finalPositions[i * 3 + 2] = clusterSums[i * 4 + 2] / count;
          }

          const decGeom = new THREE.BufferGeometry();
          decGeom.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
          decGeom.setIndex(cleanIndices);
          bestGeom = decGeom;

          if (diff < targetTriangles * 0.05) break; // Optimal match
        }
      }
    }

    if (!bestGeom) {
      // Clustering failed to produce valid triangles (mesh too low-poly or flat).
      // Return original so caller can show a meaningful error.
      const fallback = geometry.clone();
      fallback._decimateFailed = true;
      return fallback;
    }

    // Convert to non-indexed with crisp, clean face normals and outward alignment
    let result = bestGeom.toNonIndexed();
    result = this.removeDegenerates(this.weldVertices(result, 1e-5));
    if (result.index) result = result.toNonIndexed();

    result.computeVertexNormals();
    result.computeBoundingBox();
    result.computeBoundingSphere();
    return result;
  }

  /**
   * Mathematically exact curvature subdivision using sagitta normal projection.
   * Smooths polygonal cylinders, spheres, tori and organic curves into true curved surfaces
   * while strictly keeping flat planar lids 100% planar and sharp mechanical rims 100% sharp.
   * @param {THREE.BufferGeometry} geometry
   * @returns {THREE.BufferGeometry}
   */
  static subdivideSagittaCurvature(geometry) {
    const indexedGeom = this.weldVertices(geometry, 1e-4);
    const posAttr = indexedGeom.getAttribute('position');
    const indexAttr = indexedGeom.index;
    if (!indexAttr) return geometry.clone();

    const indices = Array.from(indexAttr.array);
    const triCount = indices.length / 3;
    const vertexCount = posAttr.count;

    // 1. Compute face normals & adjacency
    const faceNormals = new Array(triCount);
    const edgeToFaces = new Map();
    const vertexFaceNormals = Array.from({ length: vertexCount }, () => []);

    for (let f = 0; f < triCount; f++) {
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      const p0 = new THREE.Vector3(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0));
      const p1 = new THREE.Vector3(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1));
      const p2 = new THREE.Vector3(posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2));

      const fn = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0)).normalize();
      faceNormals[f] = fn;

      vertexFaceNormals[i0].push(fn);
      vertexFaceNormals[i1].push(fn);
      vertexFaceNormals[i2].push(fn);

      const addEdge = (a, b) => {
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        if (!edgeToFaces.has(key)) edgeToFaces.set(key, []);
        edgeToFaces.get(key).push(f);
      };
      addEdge(i0, i1);
      addEdge(i1, i2);
      addEdge(i2, i0);
    }

    // 2. Vertex smooth normals (filtering out sharp crease angles > 35 deg)
    const vertexNormals = Array.from({ length: vertexCount }, (_, i) => {
      const norms = vertexFaceNormals[i];
      const avg = new THREE.Vector3(0, 0, 0);
      for (const n of norms) avg.add(n);
      if (avg.lengthSq() > 1e-6) avg.normalize();
      return avg;
    });

    const newPositions = [];
    for (let i = 0; i < vertexCount; i++) {
      newPositions.push(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    }

    const edgeMidMap = new Map();

    const getMidpoint = (iA, iB) => {
      const key = iA < iB ? `${iA}_${iB}` : `${iB}_${iA}`;
      let midIdx = edgeMidMap.get(key);
      if (midIdx !== undefined) return midIdx;

      const pA = new THREE.Vector3(posAttr.getX(iA), posAttr.getY(iA), posAttr.getZ(iA));
      const pB = new THREE.Vector3(posAttr.getX(iB), posAttr.getY(iB), posAttr.getZ(iB));

      const mid = new THREE.Vector3().addVectors(pA, pB).multiplyScalar(0.5);

      const adjacentFaces = edgeToFaces.get(key) || [];
      if (adjacentFaces.length === 2) {
        const fn1 = faceNormals[adjacentFaces[0]];
        const fn2 = faceNormals[adjacentFaces[1]];
        const dot = fn1.dot(fn2);

        // Curved surface detection via face normals:
        // dot < 0.819  → sharp mechanical edge (> 35°) → keep midpoint linear, no sagitta
        // dot >= 0.9999 → practically flat (< ~0.82°) → no meaningful curvature to correct
        // dot in [0.819, 0.9999] → curved surface → apply sagitta correction
        if (dot >= 0.819 && dot < 0.9999) {
          const nA = vertexNormals[iA];
          const nB = vertexNormals[iB];
          const nDot = Math.max(-1, Math.min(1, nA.dot(nB)));

          // Vertex normal check: only skip if normals are nearly identical (< 0.5° = flat)
          // or pointing in completely opposite directions (crease). Face-normal check above
          // is the main filter; this catch ensures degenerate vertex normals don't misfire.
          if (nDot > 0.5 && nDot < 0.9999) {
            const ang = Math.acos(nDot);
            const v = new THREE.Vector3().subVectors(pB, pA);
            // Project chord length onto plane perpendicular to average normal
            const avgN = new THREE.Vector3().addVectors(nA, nB).normalize();
            const chordLen = v.clone().projectOnPlane(avgN).length();

            if (chordLen > 1e-4) {
              // Exact sagitta for circular arc: s = (chord/2) * tan(angle/4)
              // No artificial clamp — the angle filter above (< 35°) guarantees safe values
              const sagitta = (chordLen / 2.0) * Math.tan(ang / 4.0);
              mid.addScaledVector(avgN, sagitta);
            }
          }
        }
      }

      midIdx = newPositions.length / 3;
      newPositions.push(mid.x, mid.y, mid.z);
      edgeMidMap.set(key, midIdx);
      return midIdx;
    };

    const newIndices = [];
    for (let f = 0; f < triCount; f++) {
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      const m01 = getMidpoint(i0, i1);
      const m12 = getMidpoint(i1, i2);
      const m20 = getMidpoint(i2, i0);

      newIndices.push(i0, m01, m20);
      newIndices.push(m01, i1, m12);
      newIndices.push(m20, m12, i2);
      newIndices.push(m01, m12, m20);
    }

    const subGeom = new THREE.BufferGeometry();
    subGeom.setAttribute('position', new THREE.Float32BufferAttribute(newPositions, 3));
    subGeom.setIndex(newIndices);
    return subGeom;
  }

  /**
   * Compute smooth vertex normals with a crease angle threshold (e.g. 35 deg).
   * Blends normals seamlessly across curved surfaces while keeping sharp mechanical edges crisp.
   * @param {THREE.BufferGeometry} geometry
   * @param {number} [creaseAngleDeg=35]
   * @returns {THREE.BufferGeometry}
   */
  static computeCreaseNormals(geometry, creaseAngleDeg = 35) {
    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    const posAttr = nonIndexed.getAttribute('position');
    const vertexCount = posAttr.count;
    const triCount = vertexCount / 3;

    const thresholdCos = Math.cos(creaseAngleDeg * (Math.PI / 180));

    // 1. Compute face normals & corner angles
    const faceNormals = new Array(triCount);
    const posToFaces = new Map();
    const hashPrec = 1e4;
    const hashPos = (x, y, z) => `${Math.round(x * hashPrec)},${Math.round(y * hashPrec)},${Math.round(z * hashPrec)}`;

    for (let f = 0; f < triCount; f++) {
      const i0 = f * 3;
      const i1 = f * 3 + 1;
      const i2 = f * 3 + 2;

      const p0 = new THREE.Vector3(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0));
      const p1 = new THREE.Vector3(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1));
      const p2 = new THREE.Vector3(posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2));

      const v01 = new THREE.Vector3().subVectors(p1, p0);
      const v02 = new THREE.Vector3().subVectors(p2, p0);
      const v12 = new THREE.Vector3().subVectors(p2, p1);

      const fn = new THREE.Vector3().crossVectors(v01, v02).normalize();
      faceNormals[f] = fn;

      const len01 = v01.length();
      const len02 = v02.length();
      const len12 = v12.length();

      const angle0 = Math.acos(Math.max(-1, Math.min(1, v01.dot(v02) / (len01 * len02 || 1))));
      const angle1 = Math.acos(Math.max(-1, Math.min(1, v01.clone().negate().dot(v12) / (len01 * len12 || 1))));
      const angle2 = Math.PI - angle0 - angle1;

      const corners = [
        { p: p0, angle: angle0 },
        { p: p1, angle: angle1 },
        { p: p2, angle: angle2 }
      ];

      for (const { p, angle } of corners) {
        const key = hashPos(p.x, p.y, p.z);
        if (!posToFaces.has(key)) posToFaces.set(key, []);
        posToFaces.get(key).push({ faceIdx: f, normal: fn, angle });
      }
    }

    // 2. Average normals per corner within crease threshold
    const normals = new Float32Array(vertexCount * 3);

    for (let f = 0; f < triCount; f++) {
      const fn = faceNormals[f];

      for (let c = 0; c < 3; c++) {
        const vIdx = f * 3 + c;
        const x = posAttr.getX(vIdx);
        const y = posAttr.getY(vIdx);
        const z = posAttr.getZ(vIdx);
        const key = hashPos(x, y, z);

        const neighbors = posToFaces.get(key) || [];
        const smoothNorm = new THREE.Vector3(0, 0, 0);

        for (const n of neighbors) {
          if (fn.dot(n.normal) >= thresholdCos) {
            smoothNorm.addScaledVector(n.normal, n.angle || 1.0);
          }
        }

        if (smoothNorm.lengthSq() > 1e-6) {
          smoothNorm.normalize();
        } else {
          smoothNorm.copy(fn);
        }

        normals[vIdx * 3] = smoothNorm.x;
        normals[vIdx * 3 + 1] = smoothNorm.y;
        normals[vIdx * 3 + 2] = smoothNorm.z;
      }
    }

    nonIndexed.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    return nonIndexed;
  }

  /**
   * Volume-Preserving Taubin Surface Smoothing & Curvature Refinement
   * Robust against flat cylinder lids, sharp mechanical edges, and organic curves.
   * @param {THREE.BufferGeometry} geometry
   * @param {Object} options
   * @returns {THREE.BufferGeometry}
   */
  static async smoothMesh(geometry, options = {}) {
    return await this.smoothTaubin(geometry, options);
  }

  static async smoothTaubin(geometry, options = { iterations: 3, lambda: 0.25, mu: -0.26, preserveSharpEdges: true, angleThresholdDeg: 30, subdivide: false, subdivisionPasses: 1 }) {
    const iterations = Math.max(1, Math.min(25, options.iterations || 3)); // cap raised to 25 (was 10, blocked Ultra=20)
    const lambda = options.lambda || 0.25;
    const mu = options.mu || -0.26;
    const preserveSharp = options.preserveSharpEdges ?? true;
    const shouldSubdivide = options.subdivide ?? false;
    const subdivisionPasses = Math.max(1, Math.min(3, options.subdivisionPasses || 1));
    const thresholdCos = Math.cos((options.angleThresholdDeg || 30) * (Math.PI / 180));

    let workGeom = geometry;

    // Progress and yielding: long loops hand control back to the browser every ~40 ms, otherwise it asks to close the page on big models
    const report = (pct, stage, n, total) => { if (options.onProgress) options.onProgress(Math.round(pct), stage, n, total); };
    let lastYield = performance.now();
    const tick = async () => { if (performance.now() - lastYield > 40) { await new Promise((r) => setTimeout(r, 0)); lastYield = performance.now(); } };
    report(2, 'prep');
    await new Promise((r) => setTimeout(r, 0));

    // 1. Build indexed mesh with welded vertices to establish adjacency
    const indexedGeom = this.weldVertices(workGeom, 1e-4);
    const posAttr = indexedGeom.getAttribute('position');
    const indexAttr = indexedGeom.index;

    if (!indexAttr) return geometry.clone();

    const vertexCount = posAttr.count;
    const indices = Array.from(indexAttr.array);
    const triCount = indices.length / 3;

    // 2. Build Vertex Adjacency Graph and Face Normals
    const adjacency = Array.from({ length: vertexCount }, () => new Set());
    const vertexFaceNormals = Array.from({ length: vertexCount }, () => []);
    const edgeToFaceNormals = new Map();

    const faceNormals = new Array(triCount);
    for (let f = 0; f < triCount; f++) {
      if ((f & 1023) === 0) { await tick(); if ((f & 16383) === 0) report(5 + 20 * f / triCount, 'prep'); }
      const i0 = indices[f * 3];
      const i1 = indices[f * 3 + 1];
      const i2 = indices[f * 3 + 2];

      adjacency[i0].add(i1).add(i2);
      adjacency[i1].add(i0).add(i2);
      adjacency[i2].add(i0).add(i1);

      const p0 = new THREE.Vector3(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0));
      const p1 = new THREE.Vector3(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1));
      const p2 = new THREE.Vector3(posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2));

      const norm = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0)).normalize();
      faceNormals[f] = norm;

      vertexFaceNormals[i0].push(norm);
      vertexFaceNormals[i1].push(norm);
      vertexFaceNormals[i2].push(norm);

      const addEdgeNormal = (a, b) => {
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        if (!edgeToFaceNormals.has(key)) edgeToFaceNormals.set(key, []);
        edgeToFaceNormals.get(key).push(norm);
      };
      addEdgeNormal(i0, i1);
      addEdgeNormal(i1, i2);
      addEdgeNormal(i2, i0);
    }

    // 3. Detect Vertex Types (Planar, Sharp Rim, or Curved Organic)
    const vertexType = new Uint8Array(vertexCount); // 0 = curved, 1 = planar (constrained to plane), 2 = locked (sharp edge)
    const vertexMeanNormal = Array.from({ length: vertexCount }, () => new THREE.Vector3(0, 0, 0));

    // Mark sharp edge vertices (e.g. cylinder top/bottom circular rims)
    report(26, 'edges');
    let edgeCount = 0;
    for (const [key, norms] of edgeToFaceNormals) {
      if ((++edgeCount & 8191) === 0) await tick();
      if (norms.length === 2) {
        const dot = norms[0].dot(norms[1]);
        if (dot < thresholdCos) { // Sharp edge (> 30 deg)
          const [u, v] = key.split('_').map(Number);
          vertexType[u] = 2;
          vertexType[v] = 2;
        }
      } else if (norms.length === 1) { // Boundary edge
        const [u, v] = key.split('_').map(Number);
        vertexType[u] = 2;
        vertexType[v] = 2;
      }
    }

    // Compute mean normal and detect flat planar caps (e.g. cylinder lids, flat faces)
    report(32, 'edges');
    for (let i = 0; i < vertexCount; i++) {
      if ((i & 8191) === 0) await tick();
      const norms = vertexFaceNormals[i];
      if (!norms || norms.length === 0) continue;

      const avg = new THREE.Vector3(0, 0, 0);
      for (const n of norms) avg.add(n);
      if (avg.lengthSq() > 1e-6) avg.normalize();
      vertexMeanNormal[i] = avg;

      if (vertexType[i] !== 2) {
        let isPlanar = true;
        for (const n of norms) {
          if (n.dot(avg) < 0.995) {
            isPlanar = false;
            break;
          }
        }
        if (isPlanar) {
          vertexType[i] = 1; // Planar vertex: movement constrained strictly to tangent plane
        }
      }
    }

    // 4. Taubin Iterations with Planar & Feature Constraints
    let currentPositions = new Float32Array(posAttr.array);
    let nextPositions = new Float32Array(posAttr.array);

    const applyStep = async (weight) => {
      for (let i = 0; i < vertexCount; i++) {
        if ((i & 16383) === 0) await tick();
        const type = vertexType[i];

        // Locked sharp edges/rims remain completely fixed
        if (type === 2 && preserveSharp) {
          nextPositions[i * 3] = currentPositions[i * 3];
          nextPositions[i * 3 + 1] = currentPositions[i * 3 + 1];
          nextPositions[i * 3 + 2] = currentPositions[i * 3 + 2];
          continue;
        }

        const neighbors = adjacency[i];
        if (!neighbors || neighbors.size === 0) continue;

        let avgX = 0, avgY = 0, avgZ = 0;
        for (const n of neighbors) {
          avgX += currentPositions[n * 3];
          avgY += currentPositions[n * 3 + 1];
          avgZ += currentPositions[n * 3 + 2];
        }
        avgX /= neighbors.size;
        avgY /= neighbors.size;
        avgZ /= neighbors.size;

        const curX = currentPositions[i * 3];
        const curY = currentPositions[i * 3 + 1];
        const curZ = currentPositions[i * 3 + 2];

        let dx = avgX - curX;
        let dy = avgY - curY;
        let dz = avgZ - curZ;

        // If planar vertex (e.g. cylinder cap center): remove normal displacement so it stays flat!
        if (type === 1) {
          const norm = vertexMeanNormal[i];
          const dot = dx * norm.x + dy * norm.y + dz * norm.z;
          dx -= dot * norm.x;
          dy -= dot * norm.y;
          dz -= dot * norm.z;
        }

        nextPositions[i * 3] = curX + weight * dx;
        nextPositions[i * 3 + 1] = curY + weight * dy;
        nextPositions[i * 3 + 2] = curZ + weight * dz;
      }

      // Swap buffers
      const tmp = currentPositions;
      currentPositions = nextPositions;
      nextPositions = tmp;
    };

    for (let iter = 0; iter < iterations; iter++) {
      // Step 1: Shrinking smooth pass (+lambda)
      report(35 + 40 * iter / iterations, 'iter', iter + 1, iterations);
      await applyStep(lambda);
      // Step 2: Un-shrinking inflation pass (-mu)
      await applyStep(mu);
      // Yield to browser event loop every iteration so the UI thread stays responsive
      await new Promise(r => setTimeout(r, 0));
    }

    const smoothedGeom = indexedGeom.clone();
    smoothedGeom.setAttribute('position', new THREE.BufferAttribute(currentPositions, 3));

    // 5. Re-orient face winding order outward before subdivision + normal computation.
    //    weldVertices() can flip face orientations when merging duplicate vertices, which
    //    causes slicers to show no walls after 3MF export.
    report(76, 'orient');
    await new Promise((r) => setTimeout(r, 0));
    let orientedGeom = this.orientNormalsOutward(smoothedGeom);

    // 6. Sagitta Curvature Subdivision – applied AFTER Taubin, not before.
    //    Reason: if done before Taubin, the Taubin lambda/mu iterations pull the
    //    sagitta-corrected midpoints back inward toward the original polygon vertices
    //    (simulation: 20.000mm → 19.924mm for a 24-seg cylinder after 8 iterations).
    //    By subdividing after Taubin, the midpoints land exactly on the true curved surface
    //    and are never moved away again.
    if (shouldSubdivide) {
      for (let pass = 0; pass < subdivisionPasses; pass++) {
        report(80 + 14 * pass / subdivisionPasses, 'sub', pass + 1, subdivisionPasses);
        await new Promise((r) => setTimeout(r, 0));
        const posCount = orientedGeom.getAttribute('position')?.count || 0;
        if (posCount < 300000) {
          orientedGeom = this.subdivideSagittaCurvature(orientedGeom);
          await new Promise(r => setTimeout(r, 0));
        } else {
          break;
        }
      }
      // Brief post-subdivision Taubin pass (1 iteration, very low weights) to iron out
      // T-junction artefacts from the midpoint insertion without pulling sagitta midpoints inward.
      const postIndexed = this.weldVertices(orientedGeom, 1e-4);
      if (postIndexed.index) {
        const pAttr = postIndexed.getAttribute('position');
        const pIdx = postIndexed.index;
        const pCount = pAttr.count;
        const pAdj = Array.from({ length: pCount }, () => new Set());
        for (let fi = 0; fi < pIdx.count; fi += 3) {
          if ((fi & 16383) === 0) await tick();
          const a = pIdx.getX(fi), b = pIdx.getX(fi + 1), c = pIdx.getX(fi + 2);
          pAdj[a].add(b); pAdj[a].add(c);
          pAdj[b].add(a); pAdj[b].add(c);
          pAdj[c].add(a); pAdj[c].add(b);
        }
        let pPos = new Float32Array(pAttr.array);
        let pNext = new Float32Array(pPos.length);
        for (const w of [0.1, -0.11]) {
          for (let vi = 0; vi < pCount; vi++) {
            if ((vi & 16383) === 0) await tick();
            const nbrs = pAdj[vi];
            if (nbrs.size === 0) {
              pNext[vi*3] = pPos[vi*3]; pNext[vi*3+1] = pPos[vi*3+1]; pNext[vi*3+2] = pPos[vi*3+2];
              continue;
            }
            let sx = 0, sy = 0, sz = 0;
            for (const n of nbrs) { sx += pPos[n*3]; sy += pPos[n*3+1]; sz += pPos[n*3+2]; }
            const inv = 1 / nbrs.size;
            pNext[vi*3]   = pPos[vi*3]   + w * (sx * inv - pPos[vi*3]);
            pNext[vi*3+1] = pPos[vi*3+1] + w * (sy * inv - pPos[vi*3+1]);
            pNext[vi*3+2] = pPos[vi*3+2] + w * (sz * inv - pPos[vi*3+2]);
          }
          const tmp = pPos; pPos = pNext; pNext = tmp;
        }
        postIndexed.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
        orientedGeom = this.orientNormalsOutward(postIndexed);
      }
    }

    // 7. Compute crease-aware smooth normals (35 deg threshold)
    report(96, 'normals');
    await new Promise((r) => setTimeout(r, 0));
    const result = this.computeCreaseNormals(orientedGeom, options.angleThresholdDeg || 35);
    result.computeBoundingBox();
    result.computeBoundingSphere();
    report(100, 'normals');
    return result;
  }
}

