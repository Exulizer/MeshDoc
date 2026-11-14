import { quantizeIds } from './qweld.js?v=2.0.0';
/**
 * analyzer.js - 100% Client-side 3D Mesh Diagnostics & Topology Analyzer
 * Detects non-manifold edges, open boundaries (holes), inverted normals,
 * degenerate triangles, signed volume, bounding box, and surface area.
 */

import * as THREE from 'three';

export class MeshAnalyzer {
  /**
   * Analyze a THREE.BufferGeometry
   * @param {THREE.BufferGeometry} geometry
   * @param {Object} [options]
   * @returns {Object} Full diagnostic analysis report
   */
  static analyze(geometry, options = {}) {
    if (!geometry) {
      throw new Error('No geometry provided for analysis.');
    }

    const posAttr = geometry.getAttribute('position');
    if (!posAttr) {
      throw new Error('Geometry has no position attribute.');
    }

    // Ensure bounding box is computed
    geometry.computeBoundingBox();
    const bbox = geometry.boundingBox;
    const size = {
      x: bbox.max.x - bbox.min.x,
      y: bbox.max.y - bbox.min.y,
      z: bbox.max.z - bbox.min.z,
    };

    const vertexCount = posAttr.count;
    const isIndexed = geometry.index !== null;
    const triangleCount = isIndexed ? geometry.index.count / 3 : vertexCount / 3;

    // Vertex identity by rounding to 0.1 micron (typed arrays; millions of string keys would cost gigabytes on big models)
    let flat = posAttr.array;
    if (posAttr.isInterleavedBufferAttribute || posAttr.normalized || !(flat instanceof Float32Array)) {
      flat = new Float32Array(vertexCount * 3);
      for (let i = 0; i < vertexCount; i++) { flat[3 * i] = posAttr.getX(i); flat[3 * i + 1] = posAttr.getY(i); flat[3 * i + 2] = posAttr.getZ(i); }
    }
    const quant = quantizeIds(flat);
    const indexToUnique = quant.ids;
    const uniqueVertexCount = quant.count;

    // Union-find over unique vertices: triangles connect their vertices -> connected components = shells (separate parts)
    const ufParent = new Int32Array(uniqueVertexCount);
    for (let i = 0; i < uniqueVertexCount; i++) ufParent[i] = i;
    const ufFind = (a) => {
      while (ufParent[a] !== a) {
        ufParent[a] = ufParent[ufParent[a]];
        a = ufParent[a];
      }
      return a;
    };
    const ufUnion = (a, b) => {
      const ra = ufFind(a), rb = ufFind(b);
      if (ra !== rb) ufParent[ra] = rb;
    };

    // Edge list as numbers: key*2 + direction bit. Sorting it groups the two (or more) sides of every edge.
    const edgeVals = new Float64Array(triangleCount * 3);
    let edgeN = 0;
    let degenerateTriangles = 0;
    let surfaceArea = 0;
    let flatArea = 0;
    let signedVolume = 0;
    const idxArr = isIndexed ? geometry.index : null;

    for (let f = 0; f < triangleCount; f++) {
      const i0 = idxArr ? idxArr.getX(f * 3) : f * 3;
      const i1 = idxArr ? idxArr.getX(f * 3 + 1) : f * 3 + 1;
      const i2 = idxArr ? idxArr.getX(f * 3 + 2) : f * 3 + 2;
      const u0 = indexToUnique[i0], u1 = indexToUnique[i1], u2 = indexToUnique[i2];
      const x0 = flat[3 * i0], y0 = flat[3 * i0 + 1], z0 = flat[3 * i0 + 2];
      const x1 = flat[3 * i1], y1 = flat[3 * i1 + 1], z1 = flat[3 * i1 + 2];
      const x2 = flat[3 * i2], y2 = flat[3 * i2 + 1], z2 = flat[3 * i2 + 2];

      // Degenerate = collapsed vertices OR (almost) zero area. Count each triangle only once.
      const collapsed = (u0 === u1 || u1 === u2 || u2 === u0);
      const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
      const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const triArea = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);

      if (collapsed || triArea < 1e-7) degenerateTriangles++;
      surfaceArea += triArea;
      if (triArea > 1e-9 && Math.abs(cy) / (2 * triArea) > 0.7) flatArea += triArea;   // top / bottom skin

      // signed volume of the tetrahedron origin + triangle (divergence theorem)
      signedVolume += (x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2)) / 6.0;

      // Collapsed triangles carry no surface: skip their edges so they cannot fake open boundaries
      if (!collapsed) {
        ufUnion(u0, u1);
        ufUnion(u1, u2);
        for (let k = 0; k < 3; k++) {
          const ua = k === 0 ? u0 : k === 1 ? u1 : u2, ub = k === 0 ? u1 : k === 1 ? u2 : u0;
          const lo = ua < ub ? ua : ub, hi = ua < ub ? ub : ua;
          edgeVals[edgeN++] = (lo * uniqueVertexCount + hi) * 2 + (ua < ub ? 1 : 0);
        }
      }
    }

    // Inspect edges for manifold & boundary issues
    let boundaryEdgesCount = 0;
    let nonManifoldEdgesCount = 0;
    let invertedEdgesCount = 0;

    // Bad edge positions for 3D visual highlight lines [x1,y1,z1, x2,y2,z2, ...]
    const openEdgeLines = [];
    const nonManifoldEdgeLines = [];

    const rootEdges = new Map(); // union-find root -> { open, nonManifold } (per part)
    const bumpRoot = (u, key) => {
      const r = ufFind(u);
      let e = rootEdges.get(r);
      if (!e) { e = { open: 0, nonManifold: 0 }; rootEdges.set(r, e); }
      e[key]++;
    };
    const lineOf = (arr, lo, hi) => {
      const a = quant.rep[lo] * 3, b = quant.rep[hi] * 3;
      arr.push(flat[a], flat[a + 1], flat[a + 2], flat[b], flat[b + 1], flat[b + 2]);
    };

    const sortedEdges = edgeVals.subarray(0, edgeN).sort();
    for (let i = 0; i < edgeN;) {
      const key = Math.floor(sortedEdges[i] / 2);
      let j = i, ones = 0;
      while (j < edgeN && Math.floor(sortedEdges[j] / 2) === key) { ones += sortedEdges[j] - 2 * key; j++; }
      const count = j - i;
      const lo = Math.floor(key / uniqueVertexCount), hi = key - lo * uniqueVertexCount;
      if (count === 1) {
        bumpRoot(lo, 'open');
        boundaryEdgesCount++;     // boundary edge (hole / open shell)
        lineOf(openEdgeLines, lo, hi);
      } else if (count > 2) {
        bumpRoot(lo, 'nonManifold');
        nonManifoldEdgesCount++;  // shared by more than two triangles
        lineOf(nonManifoldEdgeLines, lo, hi);
      } else if (ones !== 1) {
        invertedEdgesCount++;     // two triangles run the same way along the edge: should be opposite
      }
      i = j;
    }

    const volumeMm3 = Math.abs(signedVolume);
    const volumeCm3 = volumeMm3 / 1000.0;
    const surfaceAreaCm2 = surfaceArea / 100.0;
    const isWatertight = boundaryEdgesCount === 0 && nonManifoldEdgesCount === 0 && triangleCount > 0;
    const isManifold = isWatertight && invertedEdgesCount === 0;
    const hasInvertedVolume = signedVolume < 0;

    const dimensions = {
      x: size.x,
      y: size.y,
      z: size.z,
    };

    const shellInfo = this._buildShells(geometry, indexToUnique, ufFind, triangleCount, vertexCount, rootEdges);
    const unitScale = this.detectUnitScaleAnomaly(dimensions, triangleCount);
    const overhangs = this.analyzeOverhangs(geometry, { thresholdAngleDeg: 45 }, surfaceArea);

    return {
      vertexCount,
      uniqueVertexCount,
      triangleCount,
      degenerateTriangles,
      boundaryEdgesCount,
      nonManifoldEdgesCount,
      invertedEdgesCount,
      isWatertight,
      isManifold,
      hasInvertedVolume,
      dimensions,
      unitScale,
      shellCount: shellInfo.shellCount,
      shells: shellInfo.shells,
      triangleShell: shellInfo.triangleShell,
      vertexShell: shellInfo.vertexShell,
      overhangs,
      volumeMm3,
      volumeCm3,
      surfaceAreaMm2: surfaceArea,
      flatAreaMm2: flatArea,
      surfaceAreaCm2,
      errorLines: {
        openEdges: new Float32Array(openEdgeLines),
        nonManifoldEdges: new Float32Array(nonManifoldEdgeLines),
      },
    };
  }

  /**
   * Group triangles into shells (connected components) and collect per-shell statistics.
   * Shells are sorted by triangle count (largest = index 0).
   * @returns {{shellCount:number, shells:Array, triangleShell:Int32Array, vertexShell:Int32Array}}
   */
  static _buildShells(geometry, indexToUnique, find, triangleCount, vertexCount, rootEdges = new Map()) {
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const rootToTmp = new Map();
    const stats = [];
    const triTmp = new Int32Array(triangleCount).fill(-1);

    for (let f = 0; f < triangleCount; f++) {
      const i0 = index ? index.getX(f * 3) : f * 3;
      const i1 = index ? index.getX(f * 3 + 1) : f * 3 + 1;
      const i2 = index ? index.getX(f * 3 + 2) : f * 3 + 2;
      const u0 = indexToUnique[i0], u1 = indexToUnique[i1], u2 = indexToUnique[i2];
      if (u0 === u1 || u1 === u2 || u2 === u0) continue; // collapsed triangle: belongs to no surface

      const root = find(u0);
      let t = rootToTmp.get(root);
      if (t === undefined) {
        t = stats.length;
        rootToTmp.set(root, t);
        stats.push({ root, tris: 0, area: 0, vol: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
      }
      triTmp[f] = t;
      const s = stats[t];
      s.tris++;

      const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
      const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
      const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      s.area += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
      s.vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
      const xs = [ax, bx, cx], ys = [ay, by, cy], zs = [az, bz, cz];
      for (let k = 0; k < 3; k++) {
        if (xs[k] < s.min[0]) s.min[0] = xs[k];
        if (ys[k] < s.min[1]) s.min[1] = ys[k];
        if (zs[k] < s.min[2]) s.min[2] = zs[k];
        if (xs[k] > s.max[0]) s.max[0] = xs[k];
        if (ys[k] > s.max[1]) s.max[1] = ys[k];
        if (zs[k] > s.max[2]) s.max[2] = zs[k];
      }
    }

    const order = stats.map((_, i) => i).sort((a, b) => stats[b].tris - stats[a].tris);
    const rank = new Int32Array(stats.length);
    order.forEach((tmp, r) => { rank[tmp] = r; });

    const triangleShell = new Int32Array(triangleCount).fill(-1);
    const vertexShell = new Int32Array(vertexCount).fill(-1);
    for (let f = 0; f < triangleCount; f++) {
      if (triTmp[f] < 0) continue;
      const r = rank[triTmp[f]];
      triangleShell[f] = r;
      vertexShell[index ? index.getX(f * 3) : f * 3] = r;
      vertexShell[index ? index.getX(f * 3 + 1) : f * 3 + 1] = r;
      vertexShell[index ? index.getX(f * 3 + 2) : f * 3 + 2] = r;
    }

    const shells = order.map((tmp, r) => {
      const s = stats[tmp];
      return {
        index: r,
        triangles: s.tris,
        areaMm2: s.area,
        volumeMm3: Math.abs(s.vol),
        size: { x: s.max[0] - s.min[0], y: s.max[1] - s.min[1], z: s.max[2] - s.min[2] },
        center: { x: (s.max[0] + s.min[0]) / 2, y: (s.max[1] + s.min[1]) / 2, z: (s.max[2] + s.min[2]) / 2 },
        openEdges: (rootEdges.get(s.root) || {}).open || 0,
        nonManifoldEdges: (rootEdges.get(s.root) || {}).nonManifold || 0,
        closed: !((rootEdges.get(s.root) || {}).open || (rootEdges.get(s.root) || {}).nonManifold),
      };
    });

    return { shellCount: shells.length, shells, triangleShell, vertexShell };
  }

  /**
   * "Splinter" candidates: tiny shells (< 1 % of the largest shell's triangles AND < 3 mm in every direction).
   * The largest shell is never a candidate.
   */
  static findSplinterShells(analysis) {
    if (!analysis || !analysis.shells || analysis.shells.length < 2) return [];
    const biggest = analysis.shells[0].triangles;
    return analysis.shells
      .filter((s) => s.index !== 0 && s.triangles < biggest * 0.01 && Math.max(s.size.x, s.size.y, s.size.z) < 3)
      .map((s) => s.index);
  }

  /**
   * Detect potential unit / scale mismatch (e.g. Inches vs mm) based on bounding box
   * @param {Object} dimensions - { x, y, z } in mm
   * @param {number} triangleCount - number of triangles
   * @param {Object} [bedSize={ x: 220, y: 220, z: 250 }] - standard build volume
   * @returns {Object} { isAnomaly: boolean, type: 'inch_as_mm'|'mm_as_inch'|'normal', suggestedFactor: number, labelKey: string }
   */
  static detectUnitScaleAnomaly(dimensions, triangleCount, bedSize = { x: 220, y: 220, z: 250 }) {
    if (!dimensions) return { isAnomaly: false, type: 'normal', suggestedFactor: 1.0, labelKey: 'unitNormal' };

    const maxDim = Math.max(dimensions.x, dimensions.y, dimensions.z);
    const minDim = Math.min(dimensions.x, dimensions.y, dimensions.z);

    // Case A: Model imported in inches instead of mm (appears 25.4x too small)
    // E.g. A part with max dimension 0.1 - 15mm that has substantial facets (triangleCount >= 60)
    // When multiplied by 25.4, it fits comfortably on standard print bed (<= 250mm)
    if (maxDim > 0 && maxDim <= 15.0 && (maxDim * 25.4) <= bedSize.z && (minDim * 25.4) >= 0.2 && triangleCount >= 60) {
      return {
        isAnomaly: true,
        type: 'inch_as_mm',
        suggestedFactor: 25.4,
        labelKey: 'unitSuspectedInch',
      };
    }

    // Case B: Model exported in mm but imported into software expecting inches (appears 25.4x too big)
    if (maxDim > (bedSize.x * 1.2) && (maxDim / 25.4) <= bedSize.z && (minDim / 25.4) >= 1.0) {
      return {
        isAnomaly: true,
        type: 'mm_as_inch',
        suggestedFactor: 1 / 25.4,
        labelKey: 'unitSuspectedMmAsInch',
      };
    }

    return {
      isAnomaly: false,
      type: 'normal',
      suggestedFactor: 1.0,
      labelKey: 'unitNormal',
    };
  }

  /**
   * Analyze overhangs and estimate required 3D print support structures
   * @param {THREE.BufferGeometry} geometry
   * @param {Object} [options]
   * @param {number} [options.thresholdAngleDeg=45] - overhang threshold from vertical (standard: 45°)
   * @param {number} [options.bedMargin=0.05] - triangles with all vertices <= this Y are touching the build plate
   * @param {number} [options.supportDensity=0.15] - infill density factor for supports (standard: 15%)
   * @param {number} [totalSurfaceArea=0] - total surface area in mm² (if already calculated)
   * @returns {Object} Overhang analysis result
   */
  static analyzeOverhangs(geometry, options = {}, totalSurfaceArea = 0) {
    if (!geometry || !geometry.getAttribute('position')) {
      return {
        overhangAreaMm2: 0,
        overhangAreaPercent: 0,
        supportVolumeMm3: 0,
        supportVolumeCm3: 0,
        overhangTriangleCount: 0,
        hasSevereOverhangs: false,
        overhangTrianglesBuffer: new Float32Array(0),
        overhangColorsBuffer: new Float32Array(0),
        thresholdAngleDeg: 45,
      };
    }

    const posAttr = geometry.getAttribute('position');
    const normAttr = geometry.getAttribute('normal');
    const isIndexed = !!geometry.index;
    const triangleCount = isIndexed ? geometry.index.count / 3 : posAttr.count / 3;

    const thresholdDeg = options.thresholdAngleDeg !== undefined
      ? options.thresholdAngleDeg
      : (options.overhangAngleDeg !== undefined ? options.overhangAngleDeg : 45);
    const bedMargin = options.bedMargin !== undefined ? options.bedMargin : 0.05;
    const supportDensity = options.supportDensity !== undefined ? options.supportDensity : 0.15;

    // Normal Ny threshold: for downward face, critical when Ny < -sin(thresholdDeg)
    // E.g. at 45°: -sin(45°) = -0.7071
    const nyCutoff = -Math.sin(thresholdDeg * (Math.PI / 180));

    let calcSurfaceArea = totalSurfaceArea;
    let overhangAreaMm2 = 0;
    let supportVolumeMm3 = 0;
    let overhangTriangleCount = 0;

    const overhangCoords = [];
    const overhangColors = [];

    const getTriangleIndices = (f) => {
      if (isIndexed) {
        return [
          geometry.index.getX(f * 3),
          geometry.index.getX(f * 3 + 1),
          geometry.index.getX(f * 3 + 2),
        ];
      }
      return [f * 3, f * 3 + 1, f * 3 + 2];
    };

    // The slicer drops the model onto the bed: the lowest point is the bed, wherever the mesh sits in space
    let bedY = Infinity;
    for (let i = 0; i < posAttr.count; i++) { const yy = posAttr.getY(i); if (yy < bedY) bedY = yy; }
    if (!Number.isFinite(bedY)) bedY = 0;

    // Smooth colour gradients: every corner takes the average slope of the neighbouring faces that lie within a 30 deg crease.
    // Flat faces stay one flat colour (walls are beyond the crease), curved or sloped surfaces blend softly.
    const smooth = MeshAnalyzer._overhangNeighbours(geometry, triangleCount, getTriangleIndices);
    const cornerAngle = (f, k, faceNy) => {
      const list = smooth.corners[f * 3 + k];
      let sum = 0, w = 0;
      for (let q = 0; q < list.length; q++) {
        const g = list[q];
        const dot = smooth.nx[f] * smooth.nx[g] + smooth.ny[f] * smooth.ny[g] + smooth.nz[f] * smooth.nz[g];
        if (dot < 0.866) continue;
        sum += smooth.ny[g] * smooth.area[g]; w += smooth.area[g];
      }
      const ny = w > 0 ? sum / w : faceNy;
      return ny < 0 ? Math.asin(Math.min(1, -ny)) * (180 / Math.PI) : 0;
    };

    for (let f = 0; f < triangleCount; f++) {
      const [i0, i1, i2] = getTriangleIndices(f);
      const x0 = posAttr.getX(i0), y0 = posAttr.getY(i0) - bedY, z0 = posAttr.getZ(i0);
      const x1 = posAttr.getX(i1), y1 = posAttr.getY(i1) - bedY, z1 = posAttr.getZ(i1);
      const x2 = posAttr.getX(i2), y2 = posAttr.getY(i2) - bedY, z2 = posAttr.getZ(i2);

      const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
      const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const triArea = 0.5 * len;

      if (!totalSurfaceArea) {
        calcSurfaceArea += triArea;
      }

      if (len < 1e-7) continue;

      const ny = cy / len;

      // Skip faces touching the print bed (bottom of the model)
      if (y0 <= bedMargin && y1 <= bedMargin && y2 <= bedMargin) {
        continue;
      }

      // Overhang condition: face normal points downward (Ny < 0)
      if (ny < -0.01) {
        // Calculate overhang angle from vertical (0° = vertical wall, 90° = horizontal bottom)
        const faceAngleDeg = Math.asin(Math.min(1.0, Math.max(0.0, -ny))) * (180 / Math.PI);

        // Include all downward faces with overhang angle >= 15° in the 3D heatmap overlay
        if (faceAngleDeg >= 15) {
          overhangCoords.push(x0, y0 + bedY, z0, x1, y1 + bedY, z1, x2, y2 + bedY, z2);

          for (let k = 0; k < 3; k++) {
            const [r, g, b] = MeshAnalyzer.getOverhangColor(cornerAngle(f, k, ny), thresholdDeg);
            overhangColors.push(r, g, b);
          }
        }

        // Critical overhang metric calculation (faces exceeding support threshold)
        if (ny < nyCutoff) {
          overhangTriangleCount++;
          overhangAreaMm2 += triArea;

          // Support volume: projected area on bed * average height from bed * density factor
          const avgHeight = Math.max(0, (y0 + y1 + y2) / 3.0);
          const projectedArea = triArea * Math.abs(ny);
          supportVolumeMm3 += projectedArea * avgHeight * supportDensity;
        }
      }
    }

    const overhangAreaPercent = calcSurfaceArea > 0 ? (overhangAreaMm2 / calcSurfaceArea) * 100 : 0;
    const supportVolumeCm3 = supportVolumeMm3 / 1000.0;

    return {
      overhangAreaMm2,
      overhangAreaPercent: Math.round(overhangAreaPercent * 10) / 10,
      supportVolumeMm3,
      supportVolumeCm3: Math.round(supportVolumeCm3 * 10) / 10,
      overhangTriangleCount,
      hasSevereOverhangs: overhangTriangleCount > 0,
      overhangTrianglesBuffer: new Float32Array(overhangCoords),
      overhangColorsBuffer: new Float32Array(overhangColors),
      thresholdAngleDeg: thresholdDeg,
    };
  }

  /** Face normals plus, per triangle corner, the faces that share that position. Cached per geometry. */
  static _overhangNeighbours(geometry, triangleCount, getTriangleIndices) {
    MeshAnalyzer._ohCache = MeshAnalyzer._ohCache || new WeakMap();
    const cached = MeshAnalyzer._ohCache.get(geometry);
    if (cached && cached.count === triangleCount) return cached;
    const pos = geometry.getAttribute('position');
    const nx = new Float32Array(triangleCount), ny = new Float32Array(triangleCount), nz = new Float32Array(triangleCount), area = new Float32Array(triangleCount);
    const byPos = new Map();
    const corners = new Array(triangleCount * 3);
    const key = (i) => Math.round(pos.getX(i) * 1e3) + ',' + Math.round(pos.getY(i) * 1e3) + ',' + Math.round(pos.getZ(i) * 1e3);
    for (let f = 0; f < triangleCount; f++) {
      const idx = getTriangleIndices(f);
      const ax = pos.getX(idx[1]) - pos.getX(idx[0]), ay = pos.getY(idx[1]) - pos.getY(idx[0]), az = pos.getZ(idx[1]) - pos.getZ(idx[0]);
      const bx = pos.getX(idx[2]) - pos.getX(idx[0]), by = pos.getY(idx[2]) - pos.getY(idx[0]), bz = pos.getZ(idx[2]) - pos.getZ(idx[0]);
      const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
      const len = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
      nx[f] = cx / len; ny[f] = cy / len; nz[f] = cz / len; area[f] = len * 0.5;
      for (let k = 0; k < 3; k++) {
        const kk = key(idx[k]);
        let list = byPos.get(kk);
        if (!list) { list = []; byPos.set(kk, list); }
        list.push(f);
        corners[f * 3 + k] = list;
      }
    }
    const out = { count: triangleCount, nx, ny, nz, area, corners };
    MeshAnalyzer._ohCache.set(geometry, out);
    return out;
  }

  /**
   * Evaluates the traffic-light heatmap color for an overhang angle
   * Grün: Safe / Sicher (0° to safe threshold)
   * Gelb: Warnung / Schwellenwert (approaching user support threshold)
   * Orange: Support nötig (exceeding threshold)
   * Rot / Tiefrot: Kritisch (severe horizontal bottom)
   * @param {number} angleDeg - Overhang angle in degrees (0 = vertical wall, 90 = flat horizontal bottom)
   * @param {number} thresholdDeg - Support threshold angle in degrees (default 45)
   * @returns {[number, number, number]} RGB color in 0.0-1.0 float range
   */
  static getOverhangColor(angleDeg, thresholdDeg = 45) {
    // Up to the limit (default 45 deg) every printer copes: pure green. Beyond it: yellow -> orange -> red, full red at 90 deg.
    const span = Math.max(1, 90 - thresholdDeg);
    const safeAng = thresholdDeg;
    const warnAng = thresholdDeg + span / 3;
    const critAng1 = thresholdDeg + (2 * span) / 3;
    const critAng2 = 90;
    // Color definitions (sRGB 0.0 - 1.0)
    const cGreen = [0.133, 0.773, 0.369];   // #22c55e (Safe)
    const cYellow = [0.918, 0.702, 0.031];  // #eab308 (Warning / Threshold)
    const cOrange = [0.976, 0.451, 0.086];  // #f97316 (Support recommended)
    const cRed = [0.937, 0.267, 0.267];     // #ef4444 (Critical support)
    const cDarkRed = [0.725, 0.110, 0.110]; // #b91c1c (Extreme underside)

    if (angleDeg <= safeAng) {
      return cGreen;
    } else if (angleDeg <= warnAng) {
      const t = (angleDeg - safeAng) / (warnAng - safeAng);
      return [
        cGreen[0] + t * (cYellow[0] - cGreen[0]),
        cGreen[1] + t * (cYellow[1] - cGreen[1]),
        cGreen[2] + t * (cYellow[2] - cGreen[2]),
      ];
    } else if (angleDeg <= critAng1) {
      const t = (angleDeg - warnAng) / (critAng1 - warnAng);
      return [
        cYellow[0] + t * (cOrange[0] - cYellow[0]),
        cYellow[1] + t * (cOrange[1] - cYellow[1]),
        cYellow[2] + t * (cOrange[2] - cYellow[2]),
      ];
    } else if (angleDeg <= critAng2) {
      const t = (angleDeg - critAng1) / (critAng2 - critAng1);
      return [
        cOrange[0] + t * (cRed[0] - cOrange[0]),
        cOrange[1] + t * (cRed[1] - cOrange[1]),
        cOrange[2] + t * (cRed[2] - cOrange[2]),
      ];
    } else {
      const t = Math.min(1.0, (angleDeg - critAng2) / 15);
      return [
        cRed[0] + t * (cDarkRed[0] - cRed[0]),
        cRed[1] + t * (cDarkRed[1] - cRed[1]),
        cRed[2] + t * (cDarkRed[2] - cRed[2]),
      ];
    }
  }

  /**
   * Calculate material print weight and estimated filament length
   * @param {number} volumeCm3
   * @param {string} material - 'PLA' | 'PETG' | 'ABS' | 'TPU'
   * @param {number} infillPercent - 0 to 100
   * @returns {Object} weight in grams and length in meters
   */
  static calculateMaterial(volumeCm3, material = 'PLA', infillPercent = 10, shell = null) {
    const densities = {
      PLA: 1.24, // g/cm³
      PETG: 1.27,
      ABS: 1.04,
      TPU: 1.21,
    };

    const density = densities[material] || 1.24;
    // Shell model: perimeters x nozzle on the sides, top/bottom layers x layer height on the flat skins, infill inside.
    // Without surface data (shell == null) the old rule of thumb is kept.
    let effectiveFactor;
    if (shell && shell.surfaceAreaCm2 > 0 && volumeCm3 > 0) {
      const wall = (shell.perimeters ?? 2) * (shell.nozzle ?? 0.4) / 10;            // cm
      const skin = (shell.topBottom ?? 2) * (shell.layer ?? 0.2) / 10;              // cm
      const flat = Math.min(shell.surfaceAreaCm2, shell.flatAreaCm2 || 0);
      const shellVol = Math.min(volumeCm3, (shell.surfaceAreaCm2 - flat) * wall + flat * skin);
      effectiveFactor = (shellVol + (volumeCm3 - shellVol) * (infillPercent / 100)) / volumeCm3;
    } else {
      effectiveFactor = 0.15 + (infillPercent / 100) * 0.85;
    }
    const solidWeight = volumeCm3 * density;
    const estimatedWeight = solidWeight * Math.min(1.0, effectiveFactor);

    // 1.75mm filament cross-section area in cm²: PI * (0.175 / 2)^2
    const filamentAreaCm2 = Math.PI * Math.pow(0.175 / 2, 2);
    const filamentLengthCm = (volumeCm3 * Math.min(1.0, effectiveFactor)) / filamentAreaCm2;
    const filamentLengthMeters = filamentLengthCm / 100.0;

    return {
      material,
      density,
      solidWeightGrams: Math.round(solidWeight * 10) / 10,
      estimatedWeightGrams: Math.round(estimatedWeight * 10) / 10,
      filamentLengthMeters: Math.round(filamentLengthMeters * 10) / 10,
    };
  }
}

