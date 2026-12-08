import * as M from '/js/model.js';
import * as S from '/js/sketchmodel.js';
import { KernelClient } from '/js/kernelclient.js';
// More sheet metal tools: the relief inside a flange's width, Relief Patch, corner reliefs at corners picked, a closed
// corner's overlap as a share of the thickness and a cutout in its bend region, a corner gap as a share of the thickness,
// a miter flange's ends mitred, Rip on a thin-walled solid, and edges bent at a radius of their own when converting.
// A 100 × 60 plate 2 thick on Top (y 0 to 2; sketch y is −z).
const T = 2;
const plate = (doc) => {
  const sk = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
  const p = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
  doc.features.push(sk, M.createFeature(doc, 'smBase', { sketch: sk.id, thickness: T, radius: 2, kFactor: 0.44 }));
};
const rect = (x0, y0, x1, y1) => (s) => { const p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((q) => S.addPoint(s, ...q)); p.forEach((id, i) => S.addLine(s, id, p[(i + 1) % 4])); };
const E = { front: { p: [0, 2, 30] }, right: { p: [50, 2, 0] }, back: { p: [0, 2, -30] }, left: { p: [-50, 2, 0] } };
// (a shelled box, open at the top: 100 × 60 × 40, walls 2)
const shelled = (d) => {
  const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
  rect(-50, -30, 50, 30)(sk);
  d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 40 }), M.createFeature(d, 'shell', { thickness: 2, faces: [{ p: [0, 40, 0], n: [0, 1, 0] }] }));
};

export async function run({ threads = 1 } = {}) {
  const k = new KernelClient({ threads }), results = [];
  await k.ready;
  const volume = async (id) => (await k.request('measure', { refs: [{ kind: 'body', id }] })).items[0].volume;
  const build = async (make) => {
    const doc = M.newDoc(); make(doc);
    const r = await k.rebuild(doc), b = r.body?.bodies?.find((x) => x.sheet) || r.body?.bodies?.at(-1);
    const last = doc.features.at(-1);
    return { r, b, err: r.errors.map((e) => e[1]).join('; '), note: r.notes?.[last.id] || '', v: b ? await volume(b.id) : NaN, area: b?.sheet?.flatArea };
  };
  const check = (name, ok, info) => results.push({ name, ok: !!ok, ...info });
  const near = (x, y, tol = 1e-4) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
  try {
    // (a flange on the middle 60 of the front edge: its reliefs 1 wide (0.5 × t) beside it, or inside its width)
    const part = (d, more = {}) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: [E.front], length: 20, angle: 90, widthType: 'offsets', startOffset: 20, endOffset: 20, reliefType: 'rect', reliefRatio: 0.5, ...more })); };
    const out = await build((d) => part(d)), inw = await build((d) => part(d, { reliefInWidth: true }));
    // (the flange 2 narrower: its wall (18 − setback) and bend lose 2 wide; the reliefs move in, so the base keeps 2 more)
    check('the relief inside the width', !out.err && !inw.err && inw.v < out.v - 20, { v: [out.v, inw.v], err: out.err || inw.err });
    // (Relief Patch: the flat gets the reliefs back, the part keeps them; in the part too: the material back)
    {
      const pat = await build((d) => { part(d); d.features.push(M.createFeature(d, 'smReliefPatch', { faces: [] })); });
      const all = await build((d) => { part(d); d.features.push(M.createFeature(d, 'smReliefPatch', { faces: [], inModel: true })); });
      const one = await build((d) => { part(d); d.features.push(M.createFeature(d, 'smReliefPatch', { faces: [{ p: [-30, 2, 25], n: [0, 1, 0] }] })); });
      check('relief patch', !pat.err && near(pat.v, out.v) && pat.area > out.area + 1 && /^2 reliefs filled in the flat/.test(pat.note) && /^1 relief filled/.test(one.note) && one.area > out.area && one.area < pat.area,
        { v: [out.v, pat.v], area: [out.area, pat.area, one.area], err: pat.err || one.err, note: [pat.note, one.note] });
      check('relief patch in the part', !all.err && all.v > out.v + 1, { v: [out.v, all.v], err: all.err, note: all.note });
    }
    // (a box of four flanges: corner reliefs at one corner picked)
    const box = (d, more = {}) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: Object.values(E), length: 20, angle: 90, position: 'inside', corner: 'open', ...more })); };
    {
      const x = await build((d) => { box(d); d.features.push(M.createFeature(d, 'smCornerRelief', { reliefType: 'circle', size: 6, faces: [{ p: [45, 15, 30], n: [0, 0, 1] }] })); });
      check('a corner relief at a corner picked', !x.err && /^1 corner/.test(x.note), { err: x.err, note: x.note });
    }
    // (closed corners: the overlap half the thickness, and a round cutout in the bend region)
    {
      const full = await build((d) => box(d, { corner: 'closed', cornerGap: 0.2 })), half = await build((d) => box(d, { corner: 'closed', cornerGap: 0.2, overlapPct: 50 }));
      check('an overlap half the thickness', !full.err && !half.err && half.v < full.v - 1, { v: [full.v, half.v], err: full.err || half.err });
      for (const cornerBend of ['vcut', 'mitre']) {
        const plain = await build((d) => box(d, { corner: 'closed', cornerGap: 0.2, cornerBend }));
        const cut = await build((d) => box(d, { corner: 'closed', cornerGap: 0.2, cornerBend, cornerTreat: 'circle', treatSize: 8 }));
        check(`a cutout in a closed corner's bend region (${cornerBend})`, !plain.err && !cut.err && cut.v < plain.v - 4 && cut.area < plain.area - 4,
          { v: [plain.v, cut.v], area: [plain.area, cut.area], err: plain.err || cut.err });
      }
    }
    // (a corner gap as a share of the thickness: 25 % of 2 = 0.5)
    {
      const mm = await build((d) => box(d, { corner: 'square', cornerGap: 0.5 })), pct = await build((d) => box(d, { corner: 'square', cornerGapUnit: 'pct', cornerGapPct: 25 }));
      check('a corner gap as a share of the thickness', !mm.err && !pct.err && near(mm.v, pct.v, 1e-6), { v: [mm.v, pct.v], err: mm.err || pct.err });
    }
    // (a miter flange with its start mitred 30°, and both ends)
    {
      const mk = (mitreStart, mitreEnd) => build((d) => { plate(d); d.features.push(M.createFeature(d, 'smProfileFlange', { edges: [E.front], segments: '2', len1: 20, ang1: 90, len2: 10, ang2: 90, mitreStart, mitreEnd })); });
      const a = await mk(0, 0), b = await mk(30, 0), c = await mk(30, 30);
      check('a miter flange mitred at its ends', !a.err && !b.err && !c.err && a.v - b.v > 50 && near(b.v - c.v, a.v - b.v, 1e-3), { v: [a.v, b.v, c.v], err: a.err || b.err || c.err });
    }
    // (a miter flange round a corner, two segments: mitred on the diagonal at both levels, overlapped as before, or open;
    // all one body. Round all four sides too.)
    {
      const mk = (corner, edges = [E.front, E.left]) => build((d) => { plate(d); d.features.push(M.createFeature(d, 'smProfileFlange', { edges, segments: '2', len1: 20, ang1: 90, len2: 10, ang2: 90, corner, cornerGap: 0.2 })); });
      const m = await mk('mitre'), o = await mk('closed'), op = await mk('open'), box = await mk('mitre', Object.values(E));
      check('a miter flange mitred round a corner', !m.err && !o.err && !op.err && !box.err && m.b?.sheet && box.b?.sheet && m.v > op.v + 1 && Math.abs(m.v - o.v) > 0.5,
        { v: [m.v, o.v, op.v, box.v], err: m.err || o.err || op.err || box.err, note: [m.note, box.note] });
    }
    // (the mitre's gap carries on up the walls, through the second fold and along the lips: a slab 0.14 thick on the
    // mitre (x + z = −20: walls 2 thick inside the edges at x = −50 and z = 30, their middles at −49 and 29), from above
    // the first bends (R2, 2 thick: up to y = 6) to over the lips, touches nothing)
    {
      const slab = (d) => {
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 6.5 });
        const sk = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
        // (the line x + z = −20 through the walls' middles' corner (−49, 29), from x −52 to −36; sketch y is −z)
        const h = 0.07 / Math.SQRT2, Q = [[-52 - h, 32 - h], [-36 - h, 16 - h], [-36 + h, 16 + h], [-52 + h, 32 + h]].map(([x, z]) => [x, -z]);
        const pts = Q.map((q) => S.addPoint(sk, ...q)); pts.forEach((id, i) => S.addLine(sk, id, pts[(i + 1) % 4]));
        d.features.push(pl, sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 30, merge: false }));
      };
      const doc = M.newDoc(); plate(doc); doc.features.push(M.createFeature(doc, 'smProfileFlange', { edges: [E.front, E.left], segments: '2', len1: 20, ang1: 90, len2: 10, ang2: 90, corner: 'mitre', cornerGap: 0.2 })); slab(doc);
      const r = await k.rebuild(doc), bs = r.body?.bodies || [], sheet = bs.find((b) => b.sheet), other = bs.find((b) => !b.sheet);
      const gap = sheet && other ? (await k.request('measure', { refs: [{ kind: 'body', id: sheet.id }, { kind: 'body', id: other.id }] })).distance : NaN;
      // (the slab 0.03 off each side of a 0.2 gap)
      check('a mitred miter flange keeps its gap through the second fold', !r.errors.length && gap > 0.02, { gap, n: bs.length, err: r.errors.map((e) => e[1]).join('; ') });
    }
    // (Rip on a shelled box: one upright corner cut 0.1 apart; it converts)
    {
      const solidV = async (make) => { const doc = M.newDoc(); make(doc); const r = await k.rebuild(doc); const b = r.body?.bodies?.at(-1); return { err: r.errors.map((e) => e[1]).join('; '), v: b ? await volume(b.id) : NaN, note: r.notes?.[doc.features.at(-1).id] || '' }; };
      const a = await solidV(shelled), b = await solidV((d) => { shelled(d); d.features.push(M.createFeature(d, 'smRip', { edges: [{ p: [50, 20, 30] }], gap: 0.1 })); });
      check('rip a corner of a thin-walled solid', !a.err && !b.err && a.v - b.v > 7.5 && a.v - b.v < 9 && /^1 edge ripped/.test(b.note), { v: [a.v, b.v], dv: a.v - b.v, err: a.err || b.err, note: b.note });
      const c = await build((d) => { shelled(d); d.features.push(M.createFeature(d, 'smRip', { edges: [{ p: [50, 20, 30] }], gap: 0.1 }), M.createFeature(d, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0] } })); });
      check('a ripped solid converts', !c.err && c.b?.sheet, { err: c.err, note: c.note });
    }
    // (converting: a bottom edge bent at R6 instead of R2)
    {
      const conv = (more) => build((d) => { shelled(d); d.features.push(M.createFeature(d, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0] }, ...more })); });
      const a = await conv({}), b = await conv({ radiusEdges: [{ p: [0, 0, 30] }], edgeRadius: 6 });
      check('an edge bent at a radius of its own when converting', !a.err && !b.err && /R2, R6|R6, R2/.test(b.note) && Math.abs(a.area - b.area) > 1, { err: a.err || b.err, note: [a.note, b.note], area: [a.area, b.area] });
    }
  } catch (e) { results.push({ name: 'threw', ok: false, error: e.message, stack: e.stack }); } finally { k.worker.terminate(); }
  return { ok: results.every((r) => r.ok), results };
}
