/**
 * thickness.worker.js - 100% Client-side Web Worker for Wall Thickness Check 2.0
 * Dual-Engine:
 *   1. Adaptive triangle refinement (subdivision before raycasting)
 *   2. Dual-Engine: Inward Raycast + Rolling-Ball (Inscribed Sphere)
 *   3. Critical 3D Wall Pair Caliper Extraction
 */

import * as THREE from '../../vendor/three/three.module.js';
import { MeshBVH } from '../../vendor/three-mesh-bvh/index.module.js';
import { weldMesh } from '../weld.js';

self.onmessage = function(e) {
  let {
    positions,
    indices,
    weld = false,
    thresholdMm = 0.86,
    nozzleMm = 0.4,
    perimeters = 2,
    singleLineLimit = 0.45,
    maxDistance = 25.0,
    subdivisionTargetMm = 2.0,
    maxProbes = 120000,
  } = e.data;

  try {
    const startTime = performance.now();
    if (weld) { const w = weldMesh(positions, indices, 1e-4); positions = w.positions; indices = w.indices; }

    // 1. Build geometry & BVH inside Worker
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (indices && indices.length > 0) {
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    }
    geometry.computeVertexNormals();

    self.postMessage({ type: 'progress', percent: 15, phase: 'bvh' });

    const bvh = new MeshBVH(geometry, { maxLeafTris: 8, strategy: 1 });
    geometry.boundsTree = bvh;

    const posAttr = geometry.getAttribute('position');
    const normAttr = geometry.getAttribute('normal');
    const vertexCount = posAttr.count;

    const thicknessBuffer = new Float32Array(vertexCount);
    thicknessBuffer.fill(-1);

    const isIndexed = !!geometry.index;
    const indexAttr = geometry.index;
    const triangleCount = isIndexed ? indexAttr.count / 3 : posAttr.count / 3;

    // 2. Adaptive Triangle Refinement / Sampling
    self.postMessage({ type: 'progress', percent: 25, phase: 'refinement' });

    const getTriIndices = (f) => {
      if (isIndexed) {
        return [indexAttr.getX(f * 3), indexAttr.getX(f * 3 + 1), indexAttr.getX(f * 3 + 2)];
      }
      return [f * 3, f * 3 + 1, f * 3 + 2];
    };

    const probePoints = [];
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const nA = new THREE.Vector3();
    const nB = new THREE.Vector3();
    const nC = new THREE.Vector3();
    const faceNorm = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();

    // Adaptive subdivision on triangles
    const triStride = Math.max(1, Math.ceil(triangleCount / (maxProbes / 2))); // dense meshes: sample every n-th triangle
    for (let f = 0; f < triangleCount; f += triStride) {
      const [i0, i1, i2] = getTriIndices(f);
      vA.fromBufferAttribute(posAttr, i0);
      vB.fromBufferAttribute(posAttr, i1);
      vC.fromBufferAttribute(posAttr, i2);

      nA.fromBufferAttribute(normAttr, i0);
      nB.fromBufferAttribute(normAttr, i1);
      nC.fromBufferAttribute(normAttr, i2);

      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      faceNorm.crossVectors(e1, e2).normalize();

      const lAB = vA.distanceTo(vB);
      const lBC = vB.distanceTo(vC);
      const lCA = vC.distanceTo(vA);
      const maxEdge = Math.max(lAB, lBC, lCA);

      const minDot = Math.min(faceNorm.dot(nA), faceNorm.dot(nB), faceNorm.dot(nC));
      const isCurved = minDot < 0.96; // Normal deviation > 16 deg

      // Determine subdivision density
      let div = 1;
      if (maxEdge > subdivisionTargetMm) {
        div = Math.min(4, Math.ceil(maxEdge / subdivisionTargetMm));
      }
      if (isCurved && maxEdge > subdivisionTargetMm * 0.6) {
        div = Math.max(div, 2);
      }

      if (div >= 2) {
        for (let i = 1; i < div; i++) {
          for (let j = 1; j <= div - i; j++) {
            const u = i / div;
            const v = j / div;
            const w = 1.0 - u - v;

            const p = new THREE.Vector3(
              u * vA.x + v * vB.x + w * vC.x,
              u * vA.y + v * vB.y + w * vC.y,
              u * vA.z + v * vB.z + w * vC.z
            );
            const n = new THREE.Vector3(
              u * nA.x + v * nB.x + w * nC.x,
              u * nA.y + v * nB.y + w * nC.y,
              u * nA.z + v * nB.z + w * nC.z
            ).normalize();

            probePoints.push({
              pos: p,
              normal: n,
              faceNormal: faceNorm.clone(),
              tri: [i0, i1, i2],
              vertexIdx: -1,
            });
          }
        }
      }
    }

    // Probe budget: very dense meshes would otherwise take minutes. Keep an even subset of the adaptive points.
    if (probePoints.length > maxProbes) {
      const keep = [];
      const step = probePoints.length / maxProbes;
      for (let k = 0; k < maxProbes; k++) keep.push(probePoints[Math.floor(k * step)]);
      probePoints.length = 0;
      for (const p of keep) probePoints.push(p);
    }

    // Also register original mesh vertices as probe points
    // For very high polygon meshes (> 15,000 vertices), apply stride to vertex loop while keeping all adaptive points
    const vertexStride = vertexCount > 15000 ? Math.ceil(vertexCount / 10000) : 1;
    for (let i = 0; i < vertexCount; i += vertexStride) {
      vA.fromBufferAttribute(posAttr, i);
      nA.fromBufferAttribute(normAttr, i);
      probePoints.push({
        pos: vA.clone(),
        normal: nA.clone(),
        faceNormal: nA.clone(),
        tri: null,
        vertexIdx: i,
      });
    }

    self.postMessage({ type: 'progress', percent: 40, phase: 'measuring', totalProbes: probePoints.length });

    // 3. Dual-Engine Measurement: Inward Raycast + Rolling-Ball Inscribed Sphere
    const ray = new THREE.Ray();
    const probeOrigin = new THREE.Vector3();
    const inwardDir = new THREE.Vector3();
    const sphereCenter = new THREE.Vector3();
    const closestTarget = {};
    const candidateWallPairs = [];

    const totalProbes = probePoints.length;
    const progressInterval = Math.max(100, Math.floor(totalProbes / 8));

    for (let pIdx = 0; pIdx < totalProbes; pIdx++) {
      if (pIdx > 0 && pIdx % progressInterval === 0) {
        const pct = 40 + Math.round((pIdx / totalProbes) * 45);
        self.postMessage({ type: 'progress', percent: pct, phase: 'measuring' });
      }

      const probe = probePoints[pIdx];
      const P = probe.pos;
      inwardDir.copy(probe.normal).negate();

      if (inwardDir.lengthSq() < 1e-6) {
        inwardDir.copy(probe.faceNormal).negate();
      }
      if (inwardDir.lengthSq() < 1e-6) continue;
      inwardDir.normalize();

      // Method A: Inward Raycast
      probeOrigin.copy(P).addScaledVector(inwardDir, 0.005);
      ray.origin.copy(probeOrigin);
      ray.direction.copy(inwardDir);

      let dRay = Infinity;
      let qRay = null;

      const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0.08, maxDistance);
      if (hit && hit.distance >= 0.08) {
        // Confirm strike is opposing inner wall (supports organic, curved, and tessellated walls)
        let isOpposing = true;
        if (hit.face && hit.face.normal) {
          const strikeAngle = inwardDir.dot(hit.face.normal);
          const opposingAngle = probe.normal.dot(hit.face.normal);
          isOpposing = strikeAngle > 0.10 && opposingAngle < -0.05;
        }
        if (isOpposing && hit.distance < 15.0) {
          dRay = hit.distance;
          qRay = hit.point.clone();
        }
      }

      // Method B: Rolling-Ball (Inscribed Sphere)
      let dSphere = Infinity;
      let qSphere = null;

      const rMax = (dRay < Infinity) ? Math.min(dRay * 0.5, 6.0) : 4.0;
      if (rMax > 0.06) {
        let rLow = 0.04;
        let rHigh = rMax;
        let bestContact = null;

        // 4 binary search iterations for inscribed sphere clearance
        for (let iter = 0; iter < 4; iter++) {
          const rMid = (rLow + rHigh) * 0.5;
          sphereCenter.copy(P).addScaledVector(inwardDir, rMid);

          const res = bvh.closestPointToPoint(sphereCenter, closestTarget, 0, rMid + 0.5);
          if (res && res.point) {
            const distToMesh = res.distance;
            const distToOrigin = res.point.distanceTo(P);

            // Sphere collides if mesh point is closer than radius and is not the local tangent patch at P
            if (distToMesh < rMid - 0.015 && distToOrigin > 1.2 * rMid) {
              rHigh = rMid;
              bestContact = res.point.clone();
            } else {
              rLow = rMid;
            }
          } else {
            rLow = rMid;
          }
        }

        dSphere = rLow * 2.0;
        qSphere = bestContact;
      }

      // Consolidate Conservative Safe Thickness: min(dRay, dSphere)
      let safeD = -1;
      let qTarget = null;

      if (dRay < Infinity && dSphere < Infinity) {
        if (dSphere < dRay - 0.02) {
          safeD = dSphere;
          qTarget = qSphere || qRay;
        } else {
          safeD = dRay;
          qTarget = qRay;
        }
      } else if (dRay < Infinity) {
        safeD = dRay;
        qTarget = qRay;
      } else if (dSphere < 12.0 && qSphere) {
        safeD = dSphere;
        qTarget = qSphere;
      }

      if (safeD >= 0.08 && safeD < 15.0) {
        // Map to vertex buffer
        if (probe.vertexIdx >= 0) {
          thicknessBuffer[probe.vertexIdx] = safeD;
        } else if (probe.tri) {
          // If adaptive sample is thinner than triangle vertices, propagate conservative thinness
          for (let ti = 0; ti < 3; ti++) {
            const vIdx = probe.tri[ti];
            if (thicknessBuffer[vIdx] < 0 || safeD < thicknessBuffer[vIdx]) {
              thicknessBuffer[vIdx] = safeD;
            }
          }
        }

        // Collect candidate wall pair for caliper needles if a true opposing inner wall was found (< 15mm)
        if (safeD < 15.0 && qTarget) {
          candidateWallPairs.push({
            p1: [P.x, P.y, P.z],
            p2: [qTarget.x, qTarget.y, qTarget.z],
            dist: Math.round(safeD * 100) / 100,
          });
        }
      }
    }

    self.postMessage({ type: 'progress', percent: 88, phase: 'clustering' });

    // 4. Fill skipped vertices if vertexStride > 1
    if (vertexStride > 1) {
      let lastVal = -1;
      for (let i = 0; i < vertexCount; i++) {
        if (i % vertexStride === 0) {
          lastVal = thicknessBuffer[i];
        } else if (lastVal > 0) {
          thicknessBuffer[i] = lastVal;
        }
      }
      lastVal = -1;
      for (let i = vertexCount - 1; i >= 0; i--) {
        if (thicknessBuffer[i] > 0) {
          lastVal = thicknessBuffer[i];
        } else if (lastVal > 0) {
          thicknessBuffer[i] = lastVal;
        }
      }
    }

    // 5. Compute global statistics
    let minThickness = Infinity;
    let sumThickness = 0;
    let validCount = 0;
    let criticalCount = 0;

    for (let i = 0; i < vertexCount; i++) {
      const d = thicknessBuffer[i];
      if (d >= 0.08 && d < 15.0) {
        validCount++;
        sumThickness += d;
        if (d < minThickness) minThickness = d;
        if (d < thresholdMm) criticalCount++;
      }
    }

    // Also factor candidate wall pairs into minThickness
    for (const pair of candidateWallPairs) {
      if (pair.dist < minThickness) minThickness = pair.dist;
    }

    const minThicknessMm = (minThickness < Infinity && minThickness >= 0.08)
      ? Math.round(minThickness * 100) / 100
      : null;
    const avgThicknessMm = validCount > 0
      ? Math.round((sumThickness / validCount) * 100) / 100
      : (minThicknessMm !== null ? minThicknessMm : null);
    const criticalPercent = validCount > 0 ? Math.round((criticalCount / validCount) * 100) : 0;

    // 6. Select Top 60 Distinct Caliper Wall Pairs (Spatial deduplication)
    candidateWallPairs.sort((a, b) => a.dist - b.dist);
    const selectedWallPairs = [];
    const minSpacingSq = 2.0 * 2.0; // At least 2.0 mm apart between needle origins

    for (const cand of candidateWallPairs) {
      if (selectedWallPairs.length >= 60) break;

      const [cx, cy, cz] = cand.p1;
      let tooClose = false;
      for (const sel of selectedWallPairs) {
        const [sx, sy, sz] = sel.p1;
        const dx = cx - sx;
        const dy = cy - sy;
        const dz = cz - sz;
        if ((dx * dx + dy * dy + dz * dz) < minSpacingSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        selectedWallPairs.push(cand);
      }
    }

    const durationMs = Math.round(performance.now() - startTime);

    self.postMessage({
      type: 'result',
      data: {
        thresholdMm,
        minThicknessMm: minThicknessMm !== null ? minThicknessMm : 999,
        avgThicknessMm: avgThicknessMm !== null ? avgThicknessMm : 999,
        criticalPointsCount: criticalCount,
        criticalPercent,
        testedCount: validCount,
        hasThinWalls: criticalCount > 0 || selectedWallPairs.length > 0,
        thicknessBuffer,
        wallPairs: selectedWallPairs,
        positions: weld ? positions : null,
        indices: weld ? indices : null,
        normals: weld ? Float32Array.from(normAttr.array) : null,
        durationMs,
      }
    }, weld ? [thicknessBuffer.buffer, positions.buffer, indices.buffer] : [thicknessBuffer.buffer]);

  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err.message || String(err)
    });
  }
};
