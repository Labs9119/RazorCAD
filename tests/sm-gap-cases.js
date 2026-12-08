import * as M from '/js/model.js';
import * as S from '/js/sketchmodel.js';
import * as SC from '/js/sheetcost.js';
import * as DX from '/js/dxf.js';
import { KernelClient } from '/js/kernelclient.js';
// Sheet metal tools added together: bead sections, a drawn cutout, forms shown by their outline in the flat, Break
// Corner, gussets spread along a bend, U and V corner reliefs, rips when converting a solid, bend notes in the press
// brake's own words, stock sheets and the cost estimate. A 100 × 60 plate 2 thick on Top (y 0 to 2; sketch y is −z).
const T = 2, PLATE = 100 * 60 * T;
const plate = (doc) => {
  const sk = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
  const p = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
  doc.features.push(sk, M.createFeature(doc, 'smBase', { sketch: sk.id, thickness: T, radius: 2, kFactor: 0.44 }));
};
const onTop = (doc, draw) => {
  const pl = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: T }), fs = M.createFeature(doc, 'sketch', { plane: { ref: pl.id } });
  draw(fs); doc.features.push(pl, fs); return fs;
};
const line = (a, b) => (s) => S.addLine(s, S.addPoint(s, ...a), S.addPoint(s, ...b));
const rect = (x0, y0, x1, y1) => (s) => { const p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((q) => S.addPoint(s, ...q)); p.forEach((id, i) => S.addLine(s, id, p[(i + 1) % 4])); };
const E = { front: { p: [0, 2, 30] }, right: { p: [50, 2, 0] }, back: { p: [0, 2, -30] }, left: { p: [-50, 2, 0] } };

export async function run({ threads = 1 } = {}) {
  const k = new KernelClient({ threads }), results = [];
  await k.ready;
  const volume = async (id) => (await k.request('measure', { refs: [{ kind: 'body', id }] })).items[0].volume;
  const build = async (make) => {
    const doc = M.newDoc(); make(doc);
    const r = await k.rebuild(doc), b = r.body?.bodies?.find((x) => x.sheet) || r.body?.bodies?.at(-1);
    const last = doc.features.at(-1);
    return { r, b, err: r.errors.map((e) => e[1]).join('; '), note: r.notes?.[last.id] || '', v: b ? await volume(b.id) : NaN };
  };
  const check = (name, ok, info) => results.push({ name, ok: !!ok, ...info });
  const near = (x, y, tol = 1e-4) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
  try {
    // (beads of each section: the material pushed out, the volume the same)
    for (const beadShape of ['u', 'v']) {
      const x = await build((d) => { plate(d); const fs = onTop(d, line([-20, 10], [20, 10])); d.features.push(M.createFeature(d, 'smForm', { formType: 'bead', beadShape, sketch: fs.id, width: 6, height: 2 })); });
      check(`a ${beadShape.toUpperCase()} bead`, !x.err && near(x.v, PLATE), { v: x.v, err: x.err, note: x.note });
    }
    // (a drawn cutout 40 × 30, walls 3 high: the pre-cut 30 × 20 (in by t + H), the footprint off, walls 2 thick (in from the outline) 5 high on)
    {
      const x = await build((d) => { plate(d); const fs = onTop(d, rect(-20, -20, 20, 10)); d.features.push(M.createFeature(d, 'smForm', { formType: 'drawn', sketch: fs.id, height: 3 })); });
      const want = PLATE - 1200 * T + (1200 - 36 * 26) * (3 + T);
      check('a drawn cutout', !x.err && near(x.v, want) && /1 drawn cutout/.test(x.note) && x.b.sheet.pierces === 2, { v: x.v, want, err: x.err, note: x.note, pierces: x.b?.sheet?.pierces });
    }
    // (a dimple shown by its centre mark and its outline in the flat: 2 + 36 lines)
    {
      const x = await build((d) => { plate(d); const fs = onTop(d, (s) => S.addPoint(s, 0, 0)); d.features.push(M.createFeature(d, 'smForm', { formType: 'dimple', sketch: fs.id, diameter: 10, depth: 2, flatShow: 'both' })); });
      const flat = x.b && await k.request('sheetFlat', { bodyId: x.b.id, flip: false });
      const n = flat ? flat.ents.filter((e) => e.layer === 'FORMING').length : 0;
      check('a dimple\'s outline in the flat', !x.err && n === 38, { forming: n, err: x.err });
    }
    // (Break Corner: the plate's four corners rounded R5, or chamfered 5)
    for (const [cornerType, cut, faces] of [['round', 4 * (25 - (25 * Math.PI) / 4) * T, []], ['chamfer', 4 * 12.5 * T, [{ p: [0, 2, 0], n: [0, 1, 0] }]]]) {
      const x = await build((d) => { plate(d); d.features.push(M.createFeature(d, 'smBreakCorner', { cornerType, size: 5, faces })); });
      check(`corners broken (${cornerType})`, !x.err && near(x.v, PLATE - cut) && /4 corners/.test(x.note), { v: x.v, want: PLATE - cut, err: x.err, note: x.note });
    }
    // (gussets spread along a bend: a flange up along the front edge, its bend clicked at 45°)
    for (const [pattern, re] of [['count', /^3 gussets/], ['pitch', /^4 gussets/]]) {
      const x = await build((d) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: [E.front], length: 20, angle: 90, position: 'inside' }), M.createFeature(d, 'smGusset', { faces: [{ p: [0, 4 - 3 * Math.SQRT1_2, 26 + 3 * Math.SQRT1_2] }], size: 8, width: 4, pattern, count: 3, pitch: 20, margin: 10 })); });
      check(`gussets along a bend (${pattern})`, !x.err && re.test(x.note), { err: x.err, note: x.note });
    }
    // (U and V corner reliefs at a box's corners: material off)
    {
      const box = (d) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: Object.values(E), length: 20, angle: 90, position: 'inside', corner: 'open' })); };
      const none = await build(box);
      for (const reliefType of ['u', 'v']) {
        const x = await build((d) => { box(d); d.features.push(M.createFeature(d, 'smCornerRelief', { reliefType, size: 6, offset: 1 })); });
        check(`${reliefType.toUpperCase()} corner reliefs`, !none.err && !x.err && /4 corners/.test(x.note) && x.v < none.v - 1, { v: x.v, before: none.v, err: x.err || none.err, note: x.note });
      }
    }
    // (a box shelled open at the top converted: ripping one bottom edge, its wall is bent from the next wall instead)
    {
      const shelled = (d, rips) => {
        const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
        rect(-50, -30, 50, 30)(sk);
        d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 40 }), M.createFeature(d, 'shell', { thickness: 2, faces: [{ p: [0, 40, 0], n: [0, 1, 0] }] }));
        d.features.push(M.createFeature(d, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0] }, rips }));
      };
      // (the flat asked for straight after each build: the worker keeps the last one built)
      const a = await build((d) => shelled(d, [])), fa = a.b && await k.request('sheetFlat', { bodyId: a.b.id, flip: false });
      const b = await build((d) => shelled(d, [{ p: [0, 0, 30] }])), fb = b.b && await k.request('sheetFlat', { bodyId: b.b.id, flip: false });
      const sa = fa?.size.map((q) => +q.toFixed(2)).join(' × '), sb = fb?.size.map((q) => +q.toFixed(2)).join(' × ');
      check('a rip when converting', !a.err && !b.err && a.b?.sheet && b.b?.sheet && sa !== sb && b.b.sheet.bends === a.b.sheet.bends, { err: a.err || b.err, flat: [sa, sb], bends: [a.b?.sheet?.bends, b.b?.sheet?.bends] });
    }
    // (the mid-surface of a plate with a flange: a surface body beside it)
    {
      const x = await build((d) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: [E.front], length: 20, angle: 90 }), M.createFeature(d, 'smMidSurface', { face: { p: [0, 2, 0], n: [0, 1, 0] } })); });
      const surf = (x.r.body?.bodies || []).filter((b) => b.kind === 'surface');
      check('a mid-surface', !x.err && surf.length === 1 && /3 faces moved in 1 mm/.test(x.note), { err: x.err, note: x.note, surfaces: surf.length });
    }
    // (a miter flange stopped short of its ends)
    {
      const mk = (trimStart, trimEnd) => build((d) => { plate(d); d.features.push(M.createFeature(d, 'smProfileFlange', { edges: [E.front], segments: '1', len1: 20, ang1: 90, trimStart, trimEnd })); });
      const a = await mk(0, 0), b = await mk(10, 5);
      check('a miter flange trimmed at its ends', !a.err && !b.err && a.v - b.v > 100, { err: a.err || b.err, v: [a.v, b.v] });
    }
    // (bend notes in the press brake's words; the flat's notes carry what they are made from)
    {
      const x = await build((d) => { plate(d); d.features.push(M.createFeature(d, 'smFlange', { edges: [E.front], length: 20, angle: 90 })); });
      const flat = x.b && await k.request('sheetFlat', { bodyId: x.b.id, flip: false });
      const ents = flat ? DX.selectEnts(flat.ents, { ...DX.DEFAULT_OPTIONS, noteFormat: 'B{N} {DIR} {ANGLE} R{RADIUS} T{T} ({INCLUDED})' }) : [];
      const txt = ents.filter((e) => e.type === 'TEXT').map((e) => e.text);
      check('bend notes in the press brake\'s words', txt.includes('B1 UP 90 R2 T2 (90)'), { txt, err: x.err });
    }
    // (stock sheets and the cost)
    {
      const fits = SC.fitSheet([1300, 2000], SC.STOCK_DEFAULT).sheet?.join('x'), not = SC.fitSheet([1600, 2000], SC.STOCK_DEFAULT).fits;
      const c = SC.partCost({ t: 2, flatSize: [100, 60], flatArea: 6000, cutLength: 320, pierces: 1, bends: 0 }, 7.85, { perKg: 2, perM: 1, perPierce: 0.5, perBend: 1, setup: 5, gross: true });
      const csv = SC.costCSV([{ name: 'Plate, "A"', qty: 2, info: { t: 2, flatSize: [100, 60], flatArea: 6000, cutLength: 320, pierces: 1, bends: 0 }, density: 7.85 }], { perKg: 2, perM: 1, perPierce: 0.5, perBend: 1, setup: 5 });
      check('stock sheets and the cost', fits === '1500x3000' && not === false && near(c.total, 6.0084) && csv.includes('"Plate, ""A"""') && /Total,+12\.02/.test(csv) && SC.parseSheets('1200 x 2400, 3000×1500')?.[1]?.join() === '1500,3000', { fits, not, total: c.total, csv });
      // (a drawn cup's blank: Ø100 × 50 sharp-cornered: √(100² + 4·100·50); a blank three times the cup: 150, 120, 100)
      const D = SC.blankForCup(100, 50, 0), st = SC.drawStages(300, 100, 2, 1.25).map((x) => +x.toFixed(3)).join(), v = SC.blankFromVolume(Math.PI * 50 * 50 * 2, 2);
      check("a drawn part's blank", near(D, Math.sqrt(30000)) && st === '150,120,100' && SC.drawStages(D, 100, 2).length === 1 && near(v, 100), { D, st, v });
    }
  } catch (e) { results.push({ name: 'threw', ok: false, error: e.message, stack: e.stack }); } finally { k.worker.terminate(); }
  return { ok: results.every((r) => r.ok), results };
}
