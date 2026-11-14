/**
 * plates3mf.js - 3MF files with print plates.
 *
 *  buildPlates3MF  one file with all plates in the layout of Bambu Studio / OrcaSlicer / Anycubic Slicer Next
 *                  (objects with a component wrapper, Metadata/model_settings.config with <plate> blocks, plates in a grid
 *                  with a 20 % gap, columns = ceil(sqrt(n)), rows towards -y). Matches what Anycubic Slicer Next itself writes.
 *  buildPlate3MF   one plain core-3MF per plate, objects inside the bed: opens in every slicer (PrusaSlicer, Cura, ...)
 *
 * items: [{ name, plate, pos: Float32Array (Z-up, plate-local, x/y from the plate corner), idx: Uint32Array }]
 */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f4 = (x) => (Math.round(x * 10000) / 10000).toString();
const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"';

const meshXml = (id, it) => {
  const p = it.pos, ix = it.idx, v = [], t = [];
  for (let k = 0; k < p.length; k += 3) v.push(`     <vertex x="${f4(p[k])}" y="${f4(p[k + 1])}" z="${f4(p[k + 2])}"/>`);
  for (let k = 0; k < ix.length; k += 3) t.push(`     <triangle v1="${ix[k]}" v2="${ix[k + 1]}" v3="${ix[k + 2]}"/>`);
  return `  <object id="${id}" type="model">\n   <mesh>\n    <vertices>\n${v.join('\n')}\n    </vertices>\n    <triangles>\n${t.join('\n')}\n    </triangles>\n   </mesh>\n  </object>\n`;
};
const CT = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n <Default Extension="config" ContentType="text/xml"/>\n <Default Extension="json" ContentType="application/json"/>\n</Types>\n';
const RELS = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n</Relationships>\n';

export function plateOrigin(k, plates, bx, by) {
  const cols = Math.ceil(Math.sqrt(plates));
  return [(k % cols) * bx * 1.2, -Math.floor(k / cols) * by * 1.2];
}

export async function buildPlates3MF(JSZip, items, plates, bx, by, extraFiles = null) {
  let model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS} xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">\n`
    + ' <metadata name="Application">BambuStudio-02.00.00.00</metadata>\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <metadata name="Title">MeshDoc</metadata>\n <resources>\n';
  items.forEach((it, i) => { model += meshXml(2 * i + 1, it); });
  items.forEach((_, i) => { model += `  <object id="${2 * i + 2}" type="model">\n   <components>\n    <component objectid="${2 * i + 1}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n`; });
  model += ' </resources>\n <build>\n';
  items.forEach((it, i) => { const [ox, oy] = plateOrigin(it.plate, plates, bx, by); model += `  <item objectid="${2 * i + 2}" transform="1 0 0 0 1 0 0 0 1 ${f4(ox)} ${f4(oy)} 0" printable="1"/>\n`; });
  model += ' </build>\n</model>\n';

  let cfg = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n';
  items.forEach((it, i) => {
    cfg += `  <object id="${2 * i + 2}">\n    <metadata key="name" value="${esc(it.name)}"/>\n    <metadata key="extruder" value="1"/>\n`
      + `    <part id="${2 * i + 1}" subtype="normal_part">\n      <metadata key="name" value="${esc(it.name)}"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n      <mesh_stat edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n  </object>\n`;
  });
  for (let k = 0; k < plates; k++) {
    cfg += `  <plate>\n    <metadata key="plater_id" value="${k + 1}"/>\n    <metadata key="plater_name" value=""/>\n    <metadata key="locked" value="false"/>\n`;
    items.forEach((it, i) => { if (it.plate === k) cfg += `    <model_instance>\n      <metadata key="object_id" value="${2 * i + 2}"/>\n      <metadata key="instance_id" value="0"/>\n      <metadata key="identify_id" value="${100 + i}"/>\n    </model_instance>\n`; });
    cfg += '  </plate>\n';
  }
  cfg += '</config>\n';

  const zip = new JSZip();
  zip.file('[Content_Types].xml', CT); zip.file('_rels/.rels', RELS);
  zip.file('3D/3dmodel.model', model); zip.file('Metadata/model_settings.config', cfg);
  if (extraFiles) for (const [name, text] of Object.entries(extraFiles)) zip.file(name, text);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** plain core 3MF of the items of ONE plate (objects stay inside the bed, no slicer-specific metadata) */
export async function buildPlate3MF(JSZip, items, title = 'MeshDoc', extraFiles = null) {
  let model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS}>\n <metadata name="Application">MeshDoc (https://www.meshdoc.de)</metadata>\n <metadata name="Title">${esc(title)}</metadata>\n <resources>\n`;
  items.forEach((it, i) => { model += meshXml(i + 1, it).replace(`<object id="${i + 1}" type="model">`, `<object id="${i + 1}" type="model" name="${esc(it.name)}">`); });
  model += ' </resources>\n <build>\n';
  items.forEach((_, i) => { model += `  <item objectid="${i + 1}"/>\n`; });
  model += ' </build>\n</model>\n';
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CT); zip.file('_rels/.rels', RELS); zip.file('3D/3dmodel.model', model);
  if (extraFiles) for (const [name, text] of Object.entries(extraFiles)) zip.file(name, text);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
