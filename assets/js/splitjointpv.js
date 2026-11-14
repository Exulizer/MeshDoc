// Live cross-section of a connector (loose dowel, fixed peg, snap peg, lap, tongue and groove), drawn like a technical section.
// Pure drawing: takes plain numbers, returns SVG markup for the preview card (same look as the insert section; classes sp-* live in the stylesheet).
// Section frame: x across, y down, the seam is y = 0, the upper piece lies above it (negative y). All sizes in mm.

const f1 = (v, d = 1) => { const r = String(+(+v).toFixed(d)); return typeof document !== 'undefined' && document.documentElement.lang === 'en' ? r : r.replace('.', ','); };   // decimal comma only on the German page
const HATCH = '<defs><pattern id="spHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="sp-hl"/></pattern></defs>';

/** @param {object} s  peg/snap: { kind, w, h, t, c, fixed:'loose'|'low'|'high', round }  lap/tongue: { kind, T, Wd, D, c }
 *  @param {(key:string,vars?:object)=>string} t  i18n lookup
 *  @returns {{ svg: string, viewH: number, text: string }} */
export function sectionPreview(s, t) {
  if (s.kind === 'zink') return zinkPreview(s, t);
  if (s.kind === 'ecke') return eckePreview(s, t);
  const DIM = 3.2, c = Math.max(0, s.c || 0), wall = s.kind === 'peg' || s.kind === 'snap';
  let half, extent, refHalf, refH;
  if (wall) {
    const sockD = Math.max(s.t || s.h, 1);
    // the pieces keep a fixed size; only the peg, the hole and the dimensions move (the frame grows only when a value would not fit)
    half = Math.max(9, s.w / 2 + c + Math.max(1.6, 0.4 * s.w)); extent = Math.max(14, (s.fixed === 'loose' ? sockD : Math.max(s.h, sockD)) + 3);
    refHalf = 4.5 + 2.2 + DIM; refH = 2 * 10;
  } else {
    half = 6 + 1.6; extent = Math.max(12.5, s.D + 6.5);   // the wall is drawn with a fixed width (its real thickness is written in the label)
    refHalf = 4.5 + DIM; refH = 2 * 5.5;
  }
  const upT = extent, lowT = extent, W = 2 * (half + DIM), H = upT + lowT;
  // one reference scale per kind: values change the drawing proportionally, it only shrinks when something would not fit
  const k = Math.min(250 / (2 * refHalf), 150 / refH, 250 / W, 280 / H), cx = 140, top = 14, ys = top + upT * k, bot = top + H * k;
  const x = (mm) => (cx + mm * k).toFixed(1), y = (mm) => (ys + mm * k).toFixed(1);
  const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map(([a, b]) => `${x(a)},${y(b)}`).join(' ')}"/>`;
  const rect = (x0, y0, x1, y1, cls) => poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], cls);
  const ln = (x0, y0, x1, y1, cls) => `<line class="${cls}" x1="${x(x0)}" y1="${y(y0)}" x2="${x(x1)}" y2="${y(y1)}"/>`;
  const label = (xm, ym, str, anchor, cls = 'sp-d') => `<text class="${cls}" x="${x(xm)}" y="${(+y(ym) + 3.5).toFixed(1)}" text-anchor="${anchor}">${str}</text>`;
  const piece = (pts, cls) => poly(pts, cls) + poly(pts, 'sp-hat');
  const bracket = (xm, y0, y1) => ln(xm, y0, xm, y1, 'sp-dm') + ln(xm - 0.7, y0, xm + 0.7, y0, 'sp-dm') + ln(xm - 0.7, y1, xm + 0.7, y1, 'sp-dm');
  const seam = `<line class="sp-seam" x1="${x(-half - DIM)}" x2="${x(half + DIM)}" y1="${y(0)}" y2="${y(0)}"/>`;
  let g = HATCH + piece([[-half, -upT], [half, -upT], [half, 0], [-half, 0]], 'sp-up') + piece([[-half, 0], [half, 0], [half, lowT], [-half, lowT]], 'sp-low');
  let tagUp = '', tagLow = '', text = '', under = '', labels = '';

  if (wall) {
    const r = s.w / 2, rs = r + c, tt = Math.max(s.t || s.h, 1), snap = s.kind === 'snap', cham = s.round && !snap ? 0.4 : 0;
    const fixed = snap && s.fixed === 'loose' ? 'low' : s.fixed || 'low';
    const dir = fixed === 'high' ? 1 : -1;   // direction the peg points: a peg on the lower piece points up (negative y)
    const hh = Math.max(3, s.h), b = 0.35;
    // socket cavity in the piece the peg points into (and in the other one too when the dowel is loose)
    const sock = (d, depth) => (snap
      ? [[0, 0], [rs, 0], [rs, hh - 1.6], [rs + b, hh - 1.0], [rs + b, hh - 0.6], [rs, hh - 0.2], [rs, Math.max(depth, hh)], [0, Math.max(depth, hh)]]
      : [[0, 0], [rs + cham, 0], [rs, cham], [rs, depth], [0, depth]]).map(([a, z]) => [a, d * z]);
    const mirror = (half1) => [...half1, ...half1.slice().reverse().map(([a, z]) => [-a, z])];
    const cavity = (d, depth) => poly(mirror(sock(d, depth).filter((_, i, arr) => i < arr.length)), 'sp-cav');
    let len;
    if (fixed === 'loose') {
      g += cavity(-1, tt) + cavity(1, tt);
      len = Math.max(1, s.h);   // the loose dowel is a printed piece of its own: its length, with the sockets 0.4 mm deeper on each side
      g += rect(-r, -len / 2, r, len / 2, 'sp-peg') + ln(-r, 0, r, 0, 'sp-kn');
    } else {
      g += cavity(dir, tt);
      const own = dir < 0 ? 'sp-low' : 'sp-up';   // the peg is part of the piece behind the seam
      if (snap) {
        const prof = [[0, -0.3], [r, -0.3], [r, hh - 1.6], [r + b, hh - 1.0], [r + b, hh - 0.6], [r, hh - 0.2], [Math.max(0.2, r - 0.4), hh], [0, hh]].map(([a, z]) => [a, dir * z]);
        const full = mirror(prof);
        g += poly(full, own) + poly(full, 'sp-hat') + rect(-0.4, dir * 0.3 * hh, 0.4, dir * hh, 'sp-cav');   // two slits make the peg springy
        len = hh;
      } else {
        const hp = Math.max(1, s.h);
        g += rect(-r, Math.min(0, dir * hp) - (dir > 0 ? 0.3 : 0), r, Math.max(0, dir * hp) + (dir < 0 ? 0.3 : 0), own) + rect(-r, Math.min(0, dir * hp) - (dir > 0 ? 0.3 : 0), r, Math.max(0, dir * hp) + (dir < 0 ? 0.3 : 0), 'sp-hat');
        len = hp;
      }
    }
    g += seam;
    const y0 = fixed === 'loose' ? -len / 2 : Math.min(0, dir * len), y1 = fixed === 'loose' ? len / 2 : Math.max(0, dir * len);
    g += bracket(half + 1.4, y0, y1);
    labels = label(half + 2.2, (y0 + y1) / 2, f1(len), 'start');
    // socket depth on the left (loose dowel: one side), and the hole size under the drawing
    const sd0 = fixed === 'loose' ? 0 : Math.min(0, dir * tt), sd1 = fixed === 'loose' ? tt : Math.max(0, dir * tt);
    g += bracket(-half - 1.4, sd0, sd1);
    labels += label(-half - 2.2, (sd0 + sd1) / 2, f1(tt), 'end');
    const wTxt = `${s.round ? 'Ø ' : ''}${f1(s.w, 2)}`, hole = `${s.round ? 'Ø ' : ''}${f1(s.w + 2 * c, 2)}`;   // for a strip the first is its width
    under = `${wTxt} · ${t('splSecHole')} ${hole}`;
    text = t(fixed === 'loose' ? 'splSecPegLoose' : snap ? 'splSecSnap' : 'splSecPegFixed', { w: wTxt, l: f1(len), t: f1(tt), c: f1(c, 2), hole });
    tagUp = t(fixed === 'loose' ? 'splSecTagUp' : dir > 0 ? 'splSecTagPeg' : 'splSecTagHole');
    tagLow = t(fixed === 'loose' ? 'splSecTagLow' : dir > 0 ? 'splSecTagHole' : 'splSecTagPeg');
  } else {
    // lap and tongue: a section across the wall, inside on the left and outside on the right
    const T = 12, D = s.D, Wd = Math.min(s.Wd, T - 0.6), hx = T / 2;
    const xa = s.kind === 'lap' ? -hx : -Wd / 2, xb = s.kind === 'lap' ? -hx + Wd : Wd / 2;
    const g0 = s.kind === 'lap' ? -hx : xa - c, g1 = xb + c;
    // the lip (lap) or tongue stands on the lower piece; the upper piece carries the recess with the clearance on every side
    g = HATCH + piece([[-hx, -upT], [hx, -upT], [hx, 0], [g1, 0], [g1, -D - c], [g0, -D - c], [g0, 0], [-hx, 0]].filter((p, i, a) => !(s.kind === 'lap' && i === a.length - 1)), 'sp-up')
      + piece([[-hx, 0], [xa, 0], [xa, -D], [xb, -D], [xb, 0], [hx, 0], [hx, lowT], [-hx, lowT]], 'sp-low') + seam;
    g += bracket(hx + 1.4, -D, 0);
    // width of the lip / tongue as a horizontal bracket just below the seam; inside / outside marked at the bottom of the wall
    const by = Math.min(2.2, lowT - 1);
    g += ln(xa, by, xb, by, 'sp-dm') + ln(xa, by - 0.7, xa, by + 0.7, 'sp-dm') + ln(xb, by - 0.7, xb, by + 0.7, 'sp-dm');
    const wy = lowT - 1;
    labels = label(hx + 2.2, -D / 2, f1(D), 'start') + label((xa + xb) / 2, by + 2.6, f1(Wd), 'middle') + label(0, wy - 1.2, `${t('splSecWall')} ${f1(s.T)}`, 'middle')
      + label(-hx + 0.6, -upT + 1.6, t('splSecInside'), 'start') + label(hx - 0.6, -upT + 1.6, t('splSecOutside'), 'end') + label(-hx + 0.6, -upT + 4.4, `${t('splSecClr')} ${f1(c, 2)}`, 'start');
    text = t(s.kind === 'lap' ? 'splSecLap' : 'splSecTongue', { w: f1(Wd), d: f1(D), c: f1(c, 2), T: f1(s.T) });
    tagUp = t(s.kind === 'lap' ? 'splSecTagUp' : 'splSecTagGroove');
    tagLow = t(s.kind === 'lap' ? 'splSecTagLip' : 'splSecTagTongue');
  }
  g += labels + `<text class="sp-tag" x="${x(-half)}" y="${top - 4}">${tagUp}</text><text class="sp-tag" x="${x(-half)}" y="${(bot + 10).toFixed(1)}">${tagLow}</text>`;
  if (under) g += `<text class="sp-t" x="${x(0)}" y="${(bot + 24).toFixed(1)}" text-anchor="middle">${under}</text>`;
  const vw = Math.min(280, 2 * (half + DIM) * k + 78);   // crop to the drawing plus room for the labels, so the card can stay small and still be readable
  return { svg: g, viewH: Math.ceil(bot + (under ? 30 : 16)), vbX: Math.round(140 - vw / 2), vbW: Math.round(vw), text };
}

/** Zinkung (finger joint / dovetail): section across the tails; the slide direction points out of the picture.
 *  s: { n, tail (narrow end), tailEnd (wide end), depth, angle, P (pitch, mm), c } */
/** corner joint, seen along the wall thickness: the wall B (below) has the tails, the wall A (the band above) the pins; the pockets run right through the wall */
function eckePreview(s, t) {
  const DIM = 3.2, clr = Math.max(0, s.c || 0), cl = clr > 0 ? Math.max(clr * 4, 0.9) : 0, lowT = 15;
  const D = Math.max(3, Math.min(s.depth || 12, 16)), upT = D, H = upT + lowT + 6;
  const tn = Math.tan(((s.angle || 0) * Math.PI) / 180), wb = Math.min(s.tail || 8, 16), we = wb + 2 * D * tn;
  const P = Math.max(s.pitch || 0, we + 2 * cl + 1.2, 2 * wb * 0.9), m = Math.max(1, Math.min((s.n || 1) + 1, 15)), half = Math.max(22, (m * P) / 2 + 1.5), W = 2 * (half + DIM);   // the picture grows so that every tail is drawn
  const k = Math.min(250 / W, 280 / H), cx = 140, top = 20, ys = top + upT * k, bot = top + H * k;
  const x = (mm) => (cx + mm * k).toFixed(1), y = (mm) => (ys + mm * k).toFixed(1);
  const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map(([a, b]) => `${x(a)},${y(b)}`).join(' ')}"/>`;
  const ln = (x0, y0, x1, y1, cls) => `<line class="${cls}" x1="${x(x0)}" y1="${y(y0)}" x2="${x(x1)}" y2="${y(y1)}"/>`;
  const label = (xm, ym, str, anchor, cls = 'sp-d') => `<text class="${cls}" x="${x(xm)}" y="${(+y(ym) + 3.5).toFixed(1)}" text-anchor="${anchor}">${str}</text>`;
  const piece = (pts, cls) => poly(pts, cls) + poly(pts, 'sp-hat');
  const cs = Array.from({ length: m }, (_, i) => (i - (m - 1) / 2) * P);
  const hw = (h) => wb / 2 + h * tn;   // half width of a tail at the height h above the shoulder
  const rr = s.relief > 0 ? Math.max(s.relief * 6, 1.4) : 0;   // relief notch at both sides of every tail root, drawn about 6x
  const low = [[-half, lowT], [-half, 0]];
  for (const c of cs) {
    if (rr) low.push([c - hw(0), 0], [c - hw(0) + rr, 0], [c - hw(rr / 2), -rr / 2]); else low.push([c - hw(0), 0]);
    low.push([c - hw(D), -D], [c + hw(D), -D]);
    if (rr) low.push([c + hw(rr / 2), -rr / 2], [c + hw(0) - rr, 0], [c + hw(0), 0]); else low.push([c + hw(0), 0]);
  }
  low.push([half, 0], [half, lowT]);
  const edges = [-half, ...cs.flatMap((c) => [c, c]), half];   // pins between the tails, the outer ones run to the edge of the block
  let g = HATCH + piece(low, 'sp-low');
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i], b = edges[i + 1], pl = a === -half ? -half : a + hw(0) + cl, pr = b === half ? half : b - hw(0) - cl, pl2 = a === -half ? -half : a + hw(D) + cl, pr2 = b === half ? half : b - hw(D) - cl;
    g += piece([[pl, 0], [pl2, -D], [pr2, -D], [pr, 0]], 'sp-up');
  }
  g += `<line class="sp-seam" x1="${x(-half - DIM)}" x2="${x(half + DIM)}" y1="${y(0)}" y2="${y(0)}"/>`;
  const bx = half + 1.4;
  g += ln(bx, -D, bx, 0, 'sp-dm') + ln(bx - 0.7, -D, bx + 0.7, -D, 'sp-dm') + ln(bx - 0.7, 0, bx + 0.7, 0, 'sp-dm') + label(bx + 0.9, -D / 2, f1(D), 'start');
  const c0 = cs[0], by = 2.4;
  g += ln(c0 - wb / 2, by, c0 + wb / 2, by, 'sp-dm') + ln(c0 - wb / 2, by - 0.7, c0 - wb / 2, by + 0.7, 'sp-dm') + ln(c0 + wb / 2, by - 0.7, c0 + wb / 2, by + 0.7, 'sp-dm') + label(c0, by + 3, f1(wb), 'middle');
  const sx = -half + 3, sy = lowT - 3;
  g += `<circle class="sp-dm" cx="${x(sx)}" cy="${y(sy)}" r="${(1.5 * k).toFixed(1)}"/><circle class="sp-dm" cx="${x(sx)}" cy="${y(sy)}" r="${(0.45 * k).toFixed(1)}"/>` + label(sx + 2.4, sy, t('splSecSlide'), 'start');
  g += label(half - 0.6, sy - 3.4, s.angle > 0 ? `${t('splSecAngle')} ${f1(s.angle)}°` : t('splSecFinger'), 'end') + label(half - 0.6, sy, `${t('splSecClr')} ${f1(clr, 2)} (4×)`, 'end') + (rr ? label(half - 0.6, sy - 6.8, `${t('splSecRelief')} ${f1(s.relief, 2)} (6×)`, 'end') : '');
  g += `<text class="sp-tag" x="${x(-half)}" y="${top - 6}">${t('splSecTagEckeUp')}</text><text class="sp-tag" x="${x(-half)}" y="${(bot + 4).toFixed(1)}">${t('splSecTagEckeLow')}</text>`;
  const text = t(s.angle > 0 ? 'splSecEcke' : 'splSecEckeFinger', { n: s.n || m - 1, w: f1(wb), e: f1(we), d: f1(D), a: f1(s.angle || 0), c: f1(clr, 2) }) + (rr ? ' ' + t('splSecReliefTxt', { r: f1(s.relief, 2) }) : '');
  const vw = Math.min(280, W * k + 78);
  return { svg: g, viewH: Math.ceil(bot + 14), vbX: Math.round(140 - vw / 2), vbW: Math.round(vw), text };
}

function zinkPreview(s, t) {
  const DIM = 3.2, half = 22, upT = 18, lowT = 15, clr = Math.max(0, s.c || 0), cl = clr > 0 ? Math.max(clr * 4, 0.9) : 0, W = 2 * (half + DIM), H = upT + lowT;   // the gap is drawn about 4x so that it stays visible
  const k = Math.min(250 / W, 280 / H), cx = 140, top = 14, ys = top + upT * k, bot = top + H * k;
  const x = (mm) => (cx + mm * k).toFixed(1), y = (mm) => (ys + mm * k).toFixed(1);
  const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map(([a, b]) => `${x(a)},${y(b)}`).join(' ')}"/>`;
  const ln = (x0, y0, x1, y1, cls) => `<line class="${cls}" x1="${x(x0)}" y1="${y(y0)}" x2="${x(x1)}" y2="${y(y1)}"/>`;
  const label = (xm, ym, str, anchor, cls = 'sp-d') => `<text class="${cls}" x="${x(xm)}" y="${(+y(ym) + 3.5).toFixed(1)}" text-anchor="${anchor}">${str}</text>`;
  const piece = (pts, cls) => poly(pts, cls) + poly(pts, 'sp-hat');
  const D = Math.min(s.depth, upT - 2.5), wb = Math.min(s.tail, half), we = wb + 2 * D * Math.tan((s.angle * Math.PI) / 180);
  const P = Math.max(we + 2 * cl + 1.2, s.P || 18), m = Math.max(1, Math.min(s.n || 1, Math.floor((2 * half) / P)));
  const cs = Array.from({ length: m }, (_, i) => (i - (m - 1) / 2) * P);
  const low = [[-half, lowT], [-half, 0]], up = [[-half, -upT], [half, -upT], [half, 0]];
  const rr = s.relief > 0 ? Math.max(s.relief * 6, 1.4) : 0, tnn = Math.tan((s.angle * Math.PI) / 180);   // relief notch at both sides of every tail root, drawn about 6x
  for (const c of cs) {
    const xl = c - wb / 2, xr = c + wb / 2;
    if (rr) low.push([xl, 0], [xl + rr, 0], [xl - (rr / 2) * tnn, -rr / 2]); else low.push([xl, 0]);
    low.push([c - we / 2, -D], [c + we / 2, -D]);
    if (rr) low.push([xr + (rr / 2) * tnn, -rr / 2], [xr - rr, 0], [xr, 0]); else low.push([xr, 0]);
  }
  low.push([half, 0], [half, lowT]);
  for (const c of [...cs].reverse()) up.push([c + wb / 2 + cl, 0], [c + we / 2 + cl, -D - cl], [c - we / 2 - cl, -D - cl], [c - wb / 2 - cl, 0]);
  up.push([-half, 0]);
  const seam = `<line class="sp-seam" x1="${x(-half - DIM)}" x2="${x(half + DIM)}" y1="${y(0)}" y2="${y(0)}"/>`;
  let g = HATCH + piece(up, 'sp-up') + piece(low, 'sp-low') + seam;
  // depth: bracket outside on the right; tail width at the root: bracket just below the seam; wide end: bracket in the pocket, above the tail
  const bx = half + 1.4;
  g += ln(bx, -D, bx, 0, 'sp-dm') + ln(bx - 0.7, -D, bx + 0.7, -D, 'sp-dm') + ln(bx - 0.7, 0, bx + 0.7, 0, 'sp-dm') + label(bx + 0.9, -D / 2, f1(D), 'start');
  const c0 = cs[0], by = 2.4;
  g += ln(c0 - wb / 2, by, c0 + wb / 2, by, 'sp-dm') + ln(c0 - wb / 2, by - 0.7, c0 - wb / 2, by + 0.7, 'sp-dm') + ln(c0 + wb / 2, by - 0.7, c0 + wb / 2, by + 0.7, 'sp-dm') + label(c0, by + 3, f1(wb), 'middle');
  if (we > wb + 0.2) {
    const ey = -D - cl - 2.2;
    g += ln(c0 - we / 2, ey, c0 + we / 2, ey, 'sp-dm') + ln(c0 - we / 2, ey - 0.7, c0 - we / 2, ey + 0.7, 'sp-dm') + ln(c0 + we / 2, ey - 0.7, c0 + we / 2, ey + 0.7, 'sp-dm') + label(c0, ey - 2.2, f1(we), 'middle');
  }
  // the slide direction comes out of the picture: circle with a dot; the other values stand at the top of the upper piece
  const sx = -half + 3, sy = lowT - 3;
  g += `<circle class="sp-dm" cx="${x(sx)}" cy="${y(sy)}" r="${(1.5 * k).toFixed(1)}"/><circle class="sp-dm" cx="${x(sx)}" cy="${y(sy)}" r="${(0.45 * k).toFixed(1)}"/>` + label(sx + 2.4, sy, t('splSecSlide'), 'start');
  g += label(half - 0.6, sy - 3.4, s.angle > 0 ? `${t('splSecAngle')} ${f1(s.angle)}°` : t('splSecFinger'), 'end') + label(half - 0.6, sy, `${t('splSecClr')} ${f1(clr, 2)} (4×)`, 'end') + (rr ? label(half - 0.6, sy - 6.8, `${t('splSecRelief')} ${f1(s.relief, 2)} (6×)`, 'end') : '');
  g += `<text class="sp-tag" x="${x(-half)}" y="${top - 4}">${t('splSecTagZinkUp')}</text><text class="sp-tag" x="${x(-half)}" y="${(bot + 10).toFixed(1)}">${t('splSecTagZinkLow')}</text>`;
  const text = t(s.angle > 0 ? 'splSecZink' : 'splSecZinkFinger', { n: s.n || m, w: f1(wb), e: f1(we), d: f1(D), a: f1(s.angle), c: f1(clr, 2) }) + (rr ? ' ' + t('splSecReliefTxt', { r: f1(s.relief, 2) }) : '');
  const vw = Math.min(280, W * k + 78);
  return { svg: g, viewH: Math.ceil(bot + 16), vbX: Math.round(140 - vw / 2), vbW: Math.round(vw), text };
}
