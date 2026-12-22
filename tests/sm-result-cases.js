import * as M from '/js/model.js';
import * as S from '/js/sketchmodel.js';
import { KernelClient } from '/js/kernelclient.js';
// What comes out of sheet metal features, measured: cuts at closed corners take what the same cut takes of an ordinary
// solid, and the flat pattern × thickness is the folded volume (K 0.5: the bends' flat length is that of their middle);
// a miter flange's corners without tabs standing up past its second fold; and corner fillets and chamfers in the flat.
const rect = (x0, y0, x1, y1) => (s) => { const p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((q) => S.addPoint(s, ...q)); p.forEach((id, i) => S.addLine(s, id, p[(i + 1) % 4])); };
const circle = (x, y, r) => (s) => S.addCircle(s, S.addPoint(s, x, y), r);
const sketch = (d, draw, plane = 'top') => { const s = M.createFeature(d, 'sketch', { plane: { ref: plane } }); draw(s); d.features.push(s); return s.id; };
const add = (d, type, o) => { const f = M.createFeature(d, type, o); d.features.push(f); return f; };
const EDGES = [[0, 1, 30], [50, 1, 0], [0, 1, -30], [-50, 1, 0]];
const plate = (d, t = 2) => add(d, 'smBase', { sketch: sketch(d, rect(-50, -30, 50, 30)), thickness: t, radius: t, kFactor: 0.5 });
const cut = (d, draw, plane) => add(d, 'extrude', { sketch: sketch(d, draw, plane), op: 'cut', end: 'through2' });
const edges = (y) => EDGES.map(([x, , z]) => ({ p: [x, y, z] }));

// part: 'square' … (a corner type: its cuts), 'apart' (cut into pieces; corners at other angles than 90°) or 'rest'
export async function run({ threads = 1, part = 'rest' } = {}) {
  const k = new KernelClient({ threads }), results = [];
  await k.ready;
  const measure = async (...ids) => k.request('measure', { refs: ids.map((id) => ({ kind: 'body', id })) });
  const build = async (make) => {
    const doc = M.newDoc(); make(doc);
    const r = await k.rebuild(doc), bs = r.body?.bodies || [], b = bs.find((x) => x.sheet);
    const flat = b ? await k.request('sheetFlat', { bodyId: b.id }) : null, v = b ? (await measure(b.id)).items[0].volume : NaN;
    return { bs, v, off: v - (b?.sheet?.flatArea || 0) * (b?.sheet?.t || 2), loops: flat?.cut.loops, stale: b?.sheet?.stale || null, err: r.errors.map((e) => e[1]).join('; '), note: Object.values(r.notes || {}).join(' ') };
  };
  const check = (name, ok, info) => results.push({ name, ok: !!ok, ...info });
  try {
    if (part === 'apart') {
      // a box cut right across: a sheet metal body each side, as big as the ordinary solid's pieces, folded where it
      // was, with a flat of its own; the same when it is cut unbent, then folded; and a flange on the second piece
      const pieces = async (make) => {
        const doc = M.newDoc(); make(doc);
        const r = await k.rebuild(doc), out = [];
        for (const b of r.body?.bodies || []) out.push({ sheet: !!b.sheet && !b.sheet.stale, v: (await measure(b.id)).items[0].volume, flat: (b.sheet?.flatArea || 0) * 2 });
        return { out, err: r.errors.map((e) => e[1]).join('; ') };
      };
      const box = (d, corner) => { plate(d); add(d, 'smFlange', { edges: edges(2), length: 20, angle: 90, corner }); cut(d, circle(-20, 0, 4)); };
      for (const corner of ['square', 'closed']) {
        const across = [rect(20, -90, 24, 90)];
        const ordinary = await pieces((d) => { box(d, corner); add(d, 'chamfer', { edges: [{ p: [-16, 2, 0] }], distance: 0.1 }); cut(d, ...across); });
        const folded = await pieces((d) => { box(d, corner); cut(d, ...across); });
        const unbent = await pieces((d) => { box(d, corner); add(d, 'smUnfold', { face: { p: [0, 2, 0], n: [0, 1, 0] } }); cut(d, ...across); add(d, 'smFold', {}); });
        for (const [name, x] of [['folded', folded], ['unbent', unbent]]) {
          const ok = !x.err && x.out.length === 2 && x.out.every((p) => p.sheet && Math.abs(p.v - p.flat) < 0.6) && Math.abs(x.out[1].v - ordinary.out[1].v) < 0.05 && Math.abs(x.out[0].v - ordinary.out[0].v) < 0.5;
          check(`${corner}: cut across, ${name}`, ok, { got: x.out, want: ordinary.out.map((p) => p.v), err: x.err });
        }
        check(`${corner}: the same unbent as folded`, folded.out.every((p, i) => Math.abs(p.v - unbent.out[i]?.v) < 0.05), { folded: folded.out, unbent: unbent.out });
        const more = await pieces((d) => { box(d, corner); cut(d, ...across); add(d, 'smFlange', { edges: [{ p: [50, 20, 0] }], length: 8, angle: 90 }); });
        check(`${corner}: a flange on the second piece`, !more.err && more.out.length === 2 && more.out[1].v > folded.out[1].v + 100 && Math.abs(more.out[1].v - more.out[1].flat) < 0.6, { got: more.out, err: more.err });
      }
      // flanges round a triangle, a parallelogram and a hexagon: the corners closed, the flat's area the part's volume
      const shapes = { triangle: [[-50, -30], [50, -30], [0, 50]], parallelogram: [[-50, -30], [50, -30], [70, 30], [-30, 30]], hexagon: Array.from({ length: 6 }, (_, i) => [50 * Math.cos(Math.PI / 2 + (i * Math.PI) / 3), 50 * Math.sin(Math.PI / 2 + (i * Math.PI) / 3)]) };
      for (const [name, T] of Object.entries(shapes)) for (const corner of name === 'triangle' ? ['square', 'butt', 'closed'] : ['square']) {
        const x = await build((d) => {
          const draw = (s) => { const p = T.map((q) => S.addPoint(s, ...q)); p.forEach((id, i) => S.addLine(s, id, p[(i + 1) % p.length])); };
          add(d, 'smBase', { sketch: sketch(d, draw), thickness: 2, radius: 2, kFactor: 0.5 });
          add(d, 'smFlange', { edges: T.map((p, i) => { const q = T[(i + 1) % T.length]; return { p: [(p[0] + q[0]) / 2, 2, -(p[1] + q[1]) / 2] }; }), length: 20, angle: 90, corner });
        });
        check(`flanges round a ${name} (${corner})`, !x.err && !x.stale && x.bs.length === 1 && x.loops === 1 && Math.abs(x.off) < 3, { off: x.off, loops: x.loops, err: x.err });
      }
    } else if (part !== 'rest') {
      const o = part === 'mitre' ? { corner: 'closed', cornerBend: 'mitre' } : { corner: part };
      const flat = part === 'square' || part === 'closed'; // (the others fold more metal into the corner than the flat has)
      // (ordinary: a chamfer on a hole's rim first, which the flat can't follow: from then on it is an ordinary solid)
      const mk = (c, ordinary) => build((d) => {
        plate(d); add(d, 'smFlange', { edges: edges(2), length: 20, angle: 90, ...o }); cut(d, circle(-20, 0, 4));
        if (ordinary) add(d, 'chamfer', { edges: [{ p: [-16, 2, 0] }], distance: 0.1 });
        if (c) cut(d, ...c);
      });
      const a0 = await mk(null, false), b0 = await mk(null, true);
      check(`${part}: as folded`, !a0.err && !a0.stale && b0.stale && (!flat || Math.abs(a0.off) < 0.5), { off: a0.off, err: a0.err });
      const cuts = { 'the whole corner': [rect(40, -40, 60, -20)], 'the corner\'s bends': [rect(47, -40, 60, -27)], 'the top of its walls': [rect(40, 12, 60, 30), 'front'], 'a slot across a bend': [rect(10, -40, 14, -20)] };
      for (const [name, c] of Object.entries(cuts)) {
        const a = await mk(c, false), b = await mk(c, true), took = a0.v - a.v, want = b0.v - b.v;
        check(`${part}: cut ${name}`, !a.err && !b.err && !a.stale && Math.abs(took - want) < 0.05 && a.loops === 2 && (!flat || Math.abs(a.off) < 0.6), { took, want, off: a.off, loops: a.loops, err: a.err || b.err });
      }
    } else {
      // a miter flange round a plate 1 thick: walls 20 high, lips 8 in. A probe outside the second bend's round, over the
      // front wall's end at the corner (where the tab stood): clear of the part (at 60° the
      // wall itself is there: its volume only)
      for (const [corner, ang2] of [['mitre', 90], ['mitre', 60], ['closed', 90]]) {
        const r = await build((d) => {
          plate(d, 1);
          add(d, 'smProfileFlange', { edges: edges(1), segments: '2', len1: 20, ang1: 90, len2: 8, ang2, corner, cornerGap: 0.1 });
          const pl = add(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 19.4 });
          add(d, 'extrude', { sketch: sketch(d, circle(-48.7, -29.7, 0.05), pl.id), depth: 0.1, merge: false });
        });
        const gap = r.bs.length === 2 ? (await measure(...r.bs.map((b) => b.id))).distance : NaN;
        check(`a miter flange (${corner}, ${ang2}°) has no tabs at its corners`, !r.err && (gap > 0.05 || ang2 !== 90) && (corner !== 'mitre' || Math.abs(r.off) < 0.5), { gap, off: r.off, err: r.err });
      }
      // corner fillets and chamfers of the sheet: in the flat, and a flange can follow
      const want = { fillet: 2 * (1 - Math.PI / 4) * 25 * 2, chamfer: 2 * 0.5 * 25 * 2 };
      for (const type of ['fillet', 'chamfer']) {
        const mk = (on, more) => build((d) => {
          plate(d); add(d, 'smFlange', { edges: [{ p: [0, 2, 30] }], length: 20, angle: 90 });
          if (on) add(d, type, { edges: [{ p: [50, 20, 29] }, { p: [-50, 1, -30] }], radius: 5, distance: 5 });
          if (more) add(d, 'smFlange', { edges: [{ p: [0, 20, 30] }], length: 10, angle: 90 });
        });
        const a = await mk(false), b = await mk(true), c = await mk(true, true);
        check(`a ${type} on corners of the sheet`, !b.err && !b.stale && Math.abs(a.v - b.v - want[type]) < 0.01 && Math.abs(b.off) < 0.01, { took: a.v - b.v, want: want[type], off: b.off, err: b.err });
        check(`a flange after a ${type}`, !c.err && !c.stale && Math.abs(c.off) < 0.01 && c.v > b.v, { off: c.off, err: c.err });
      }
      // (an inside corner filled in; and a fillet the flat can't have says so)
      const L = (s) => { const p = [[-50, -30], [50, -30], [50, 30], [0, 30], [0, 0], [-50, 0]].map((q) => S.addPoint(s, ...q)); p.forEach((id, i) => S.addLine(s, id, p[(i + 1) % 6])); };
      const inside = (on) => build((d) => { add(d, 'smBase', { sketch: sketch(d, L), thickness: 2, radius: 2, kFactor: 0.5 }); if (on) add(d, 'fillet', { edges: [{ p: [0, 1, 0] }], radius: 6 }); });
      const i0 = await inside(false), i1 = await inside(true);
      check('an inside corner filleted', !i1.err && !i1.stale && Math.abs(i1.v - i0.v - (1 - Math.PI / 4) * 36 * 2) < 0.01 && Math.abs(i1.off) < 0.01, { dv: i1.v - i0.v, off: i1.off, err: i1.err });
      const rim = await build((d) => { plate(d); add(d, 'fillet', { edges: [{ p: [0, 2, 30] }], radius: 0.5 }); });
      check('a fillet along the sheet\'s edge says it is not in the flat', !rim.err && rim.stale && /⚠ Not in the flat pattern/.test(rim.note), { note: rim.note, err: rim.err });
    }
  } catch (e) { results.push({ name: 'threw', ok: false, error: e.message, stack: e.stack }); } finally { k.worker.terminate(); }
  return { ok: results.every((r) => r.ok), results };
}
