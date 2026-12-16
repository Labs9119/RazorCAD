import * as M from '/js/model.js';
import * as S from '/js/sketchmodel.js';
import { KernelClient } from '/js/kernelclient.js';
// Extrude Up To Surface (and Offset From Surface) ending on a curved face of the part: a bar R20 lying along z on
// y = 40 (y 20 to 60, z 0 to 60), a 10 × 20 rectangle on Top under it (x −5 to 5, z 20 to 40) run up to its round
// underside. The end face picked without a normal is taken as it is (curved).
const R = 20, Y0 = 40;
const bar = (d) => {
  const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
  S.addCircle(sk, S.addPoint(sk, 0, Y0), R);
  d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 60 }));
};
const pad = (d, more = {}, plane = 'top') => {
  const sk = M.createFeature(d, 'sketch', { plane: { ref: plane } });
  const p = [[-5, -40], [5, -40], [5, -20], [-5, -20]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
  d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10, end: 'upToSurface', toFace: { p: [0, Y0 - R, 30] }, ...more }));
};
// (the material under the round, x −5 to 5 and 20 long: ∫ (40 − √(400 − x²)) dx × 20)
const under = (h = 0) => { const F = (x) => (x / 2) * Math.sqrt(R * R - x * x) + (R * R / 2) * Math.asin(x / R); return 20 * ((Y0 - h) * 10 - (F(5) - F(-5))); };

export async function run({ threads = 1 } = {}) {
  const k = new KernelClient({ threads }), results = [];
  await k.ready;
  const volume = async (id) => (await k.request('measure', { refs: [{ kind: 'body', id }] })).items[0].volume;
  const build = async (make) => {
    const doc = M.newDoc(); make(doc);
    const r = await k.rebuild(doc), bodies = r.body?.bodies || [];
    let v = 0; for (const b of bodies) v += await volume(b.id);
    return { n: bodies.length, err: r.errors.map((e) => e[1]).join('; '), v };
  };
  const check = (name, ok, info) => results.push({ name, ok: !!ok, ...info });
  const near = (x, y, tol = 2e-3) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
  try {
    const cyl = Math.PI * R * R * 60;
    const a = await build(bar);
    const b = await build((d) => { bar(d); pad(d); });
    check('up to a round face: meets it all over, one body', !a.err && !b.err && b.n === 1 && near(b.v - a.v, under()), { v: [a.v, b.v], want: under(), err: a.err || b.err });
    // (2 short of the face: the material under a round 2 lower)
    const c = await build((d) => { bar(d); pad(d, { end: 'offsetSurface', toOffset: 2 }); });
    const cOk = !c.err && near(c.v - cyl, under(2), 2e-2);
    check('offset from a round face', cOk, { v: c.v - cyl, want: under(2), err: c.err, n: c.n });
    // (a cut from a sketch above the bar, down to its round top: the bar's top cut away over the rectangle)
    const e = await build((d) => {
      bar(d);
      const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 80 });
      const sk = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
      const p = [[-5, -40], [5, -40], [5, -20], [-5, -20]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
      d.features.push(pl, sk, M.createFeature(d, 'extrude', { sketch: sk.id, op: 'cut', end: 'upToSurface', toFace: { p: [0, Y0 + R, 30] }, reverse: true }));
    });
    check('a cut down to a round face removes nothing of the bar', !e.err && near(e.v, cyl), { v: e.v, want: cyl, err: e.err });
    // (a flat face picked as before still works: the bar's end face at z = 60, from a sketch on Front)
    const f = await build((d) => {
      bar(d);
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      S.addCircle(sk, S.addPoint(sk, 0, 80), 3);
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, end: 'upToSurface', toFace: { p: [0, 40, 60], n: [0, 0, 1] } }));
    });
    check('a flat end face still works', !f.err && near(f.v - cyl, Math.PI * 9 * 60), { v: f.v - cyl, err: f.err });
    // (a pad wider than the bar, x −25 to 25: its sides pass beside the round and would run on past it (GitHub issue 30,
    // a boss as wide as a ring went through it): an error, not a pad through the bar)
    const g = await build((d) => {
      bar(d);
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const p = [[-25, -40], [25, -40], [25, -20], [-25, -20]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10, end: 'upToSurface', toFace: { p: [0, Y0 - R, 30] } }));
    });
    check('a profile wider than the face: an error', /passes beside the end face/.test(g.err) && near(g.v, cyl), { v: g.v, err: g.err });
    // (a hollow ring, R20 outside, R14 inside, along z; a round boss r 6 from below up to its outside: it stops at the
    // near wall, not through the hole to the far one)
    const h = await build((d) => {
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const c0 = S.addPoint(sk, 0, Y0); S.addCircle(sk, c0, R); S.addCircle(sk, c0, 14);
      const b0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      S.addCircle(b0, S.addPoint(b0, 0, -30), 6);
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 60 }), b0, M.createFeature(d, 'extrude', { sketch: b0.id, depth: 10, end: 'upToSurface', toFace: { p: [0, Y0 - R, 30] } }));
    });
    // (the boss: r 6 up to y = 40 − √(400 − x²); ∫∫ over the disc ≈ π·36·(40 − 20) + the sliver under the round)
    const ring = Math.PI * (R * R - 14 * 14) * 60, boss = h.v - ring;
    check('a boss into a hollow ring stops at its outside', !h.err && boss > Math.PI * 36 * 20 && boss < Math.PI * 36 * 21, { boss, err: h.err });
  } catch (e) { results.push({ name: 'threw', ok: false, error: e.message, stack: e.stack }); } finally { k.worker.terminate(); }
  return { ok: results.every((r) => r.ok), results };
}
