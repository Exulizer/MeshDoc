/**
 * exporter.js - 100% client-side 3D mesh exporter
 * Generates Binary STL, ASCII STL, Wavefront OBJ and 3MF files directly in the browser.
 *
 * Notes:
 *  - Facet normals are always recomputed from the vertices (never copied from smooth vertex normals).
 *  - OBJ and 3MF are written with welded (shared) vertices, so slicers see a closed, indexed mesh.
 */

import { loadJSZip } from './jszip-loader.js?v=2.0.0';

const CHUNK = 20000;

export class MeshExporter {
  /** Returns {pos: Float32Array|ArrayLike, idx: ArrayLike|null, triCount} for any BufferGeometry */
  static _raw(geometry) {
    const pos = geometry.getAttribute('position');
    const idx = geometry.index ? geometry.index.array : null;
    const triCount = idx ? idx.length / 3 : pos.count / 3;
    return { pos: pos.array, idx, triCount };
  }

  /** Read triangle f into out[0..8] */
  static _tri(raw, f, out) {
    const { pos, idx } = raw;
    for (let k = 0; k < 3; k++) {
      const v = idx ? idx[f * 3 + k] : f * 3 + k;
      out[k * 3] = pos[v * 3];
      out[k * 3 + 1] = pos[v * 3 + 1];
      out[k * 3 + 2] = pos[v * 3 + 2];
    }
  }

  static _faceNormal(t) {
    const ax = t[3] - t[0], ay = t[4] - t[1], az = t[5] - t[2];
    const bx = t[6] - t[0], by = t[7] - t[1], bz = t[8] - t[2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const len = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
    return [cx / len, cy / len, cz / len];
  }

  /**
   * Weld vertices by position and return compact indexed data.
   * @returns {{positions: number[], indices: number[]}}
   */
  static weld(geometry, precision = 1e5) {
    const raw = this._raw(geometry);
    const map = new Map();
    const positions = [];
    const indices = [];
    const t = new Float64Array(9);
    for (let f = 0; f < raw.triCount; f++) {
      this._tri(raw, f, t);
      const ids = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const x = t[k * 3], y = t[k * 3 + 1], z = t[k * 3 + 2];
        const key = Math.round(x * precision) + ',' + Math.round(y * precision) + ',' + Math.round(z * precision);
        let id = map.get(key);
        if (id === undefined) {
          id = positions.length / 3;
          map.set(key, id);
          positions.push(x, y, z);
        }
        ids[k] = id;
      }
      indices.push(ids[0], ids[1], ids[2]);
    }
    return { positions, indices };
  }

  /**
   * Export BufferGeometry to Binary STL ArrayBuffer
   * @param {THREE.BufferGeometry} geometry
   * @returns {ArrayBuffer}
   */
  static toBinarySTL(geometry) {
    const raw = this._raw(geometry);
    const triangleCount = raw.triCount;
    const arrayBuffer = new ArrayBuffer(84 + 50 * triangleCount);
    const dv = new DataView(arrayBuffer);

    // 80 byte header (must not start with "solid")
    const headerStr = 'MeshDoc - meshdoc.de (binary STL)';
    for (let i = 0; i < Math.min(80, headerStr.length); i++) dv.setUint8(i, headerStr.charCodeAt(i));
    dv.setUint32(80, triangleCount, true);

    const t = new Float64Array(9);
    let o = 84;
    for (let f = 0; f < triangleCount; f++) {
      this._tri(raw, f, t);
      const n = this._faceNormal(t);
      dv.setFloat32(o, n[0], true);
      dv.setFloat32(o + 4, n[1], true);
      dv.setFloat32(o + 8, n[2], true);
      o += 12;
      for (let k = 0; k < 9; k++) {
        dv.setFloat32(o, t[k], true);
        o += 4;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
    return arrayBuffer;
  }

  /**
   * Export BufferGeometry to ASCII STL
   * @returns {Blob}
   */
  static toAsciiSTL(geometry, solidName = 'repaired_mesh') {
    const raw = this._raw(geometry);
    const safeName = String(solidName).replace(/[^\w.\-]+/g, '_');
    const parts = [];
    let buf = [`solid ${safeName}\n`];
    const t = new Float64Array(9);
    for (let f = 0; f < raw.triCount; f++) {
      this._tri(raw, f, t);
      const n = this._faceNormal(t);
      buf.push(
        `  facet normal ${n[0].toFixed(6)} ${n[1].toFixed(6)} ${n[2].toFixed(6)}\n    outer loop\n` +
        `      vertex ${t[0].toFixed(6)} ${t[1].toFixed(6)} ${t[2].toFixed(6)}\n` +
        `      vertex ${t[3].toFixed(6)} ${t[4].toFixed(6)} ${t[5].toFixed(6)}\n` +
        `      vertex ${t[6].toFixed(6)} ${t[7].toFixed(6)} ${t[8].toFixed(6)}\n` +
        `    endloop\n  endfacet\n`
      );
      if (buf.length >= CHUNK) {
        parts.push(buf.join(''));
        buf = [];
      }
    }
    buf.push(`endsolid ${safeName}\n`);
    parts.push(buf.join(''));
    return new Blob(parts, { type: 'text/plain' });
  }

  /**
   * Export BufferGeometry to Wavefront OBJ (welded vertices)
   * @returns {Blob}
   */
  static toOBJ(geometry) {
    const { positions, indices } = this.weld(geometry);
    const parts = ['# Exported by MeshDoc (https://www.meshdoc.de) - 100% local, zero upload\n'];
    let buf = [];
    for (let i = 0; i < positions.length; i += 3) {
      buf.push(`v ${positions[i].toFixed(6)} ${positions[i + 1].toFixed(6)} ${positions[i + 2].toFixed(6)}\n`);
      if (buf.length >= CHUNK) { parts.push(buf.join('')); buf = []; }
    }
    for (let i = 0; i < indices.length; i += 3) {
      buf.push(`f ${indices[i] + 1} ${indices[i + 1] + 1} ${indices[i + 2] + 1}\n`);
      if (buf.length >= CHUNK) { parts.push(buf.join('')); buf = []; }
    }
    parts.push(buf.join(''));
    return new Blob(parts, { type: 'text/plain' });
  }

  /**
   * Export BufferGeometry to 3MF (OPC zip package, welded vertices, millimeter)
   * @returns {Promise<Blob>}
   */
  static async to3MF(geometry) {
    const { positions, indices } = this.weld(geometry);

    const vParts = [];
    let buf = [];
    for (let i = 0; i < positions.length; i += 3) {
      buf.push(`        <vertex x="${positions[i].toFixed(5)}" y="${positions[i + 1].toFixed(5)}" z="${positions[i + 2].toFixed(5)}" />\n`);
      if (buf.length >= CHUNK) { vParts.push(buf.join('')); buf = []; }
    }
    vParts.push(buf.join(''));
    buf = [];
    const tParts = [];
    for (let i = 0; i < indices.length; i += 3) {
      buf.push(`        <triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}" />\n`);
      if (buf.length >= CHUNK) { tParts.push(buf.join('')); buf = []; }
    }
    tParts.push(buf.join(''));

    const modelXml = new Blob([
      `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">Repaired 3D Print Model</metadata>
  <metadata name="Application">MeshDoc (https://www.meshdoc.de)</metadata>
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
`, ...vParts, `        </vertices>
        <triangles>
`, ...tParts, `        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" />
  </build>
</model>`], { type: 'application/xml' });

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;

    const JSZip = await loadJSZip();
    const zip = new JSZip();
    zip.file('[Content_Types].xml', contentTypesXml);
    zip.file('_rels/.rels', relsXml);
    zip.file('3D/3dmodel.model', modelXml);
    return await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  }

  /**
   * Trigger local browser file download
   * @param {Blob|ArrayBuffer|string} content
   */
  static downloadFile(content, filename, mimeType = 'application/octet-stream') {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}
