// RazorCAD regression tests, run inside the app page by run_tests.py (headless Edge).
//  - Parts: each test part (tests/parts/*.rcad) rebuilt by the real geometry kernel, in every configuration:
//    errors, and per body its volume, area, face and edge count (sheet metal: the flat pattern's size).
//    run_tests.py compares these with tests/expected.json.
//  - UI: a few things done the way a user does them (real pointer events on the view): sketch, dimension
//    and extrude; a drawing from the part; an assembly; the mouse buttons on the view.
import * as M from '/js/model.js';
import { threadsPerKernel } from '/js/machine.js';
import { BUILTIN_TEMPLATES } from '/js/drawtemplates.js';
import * as D2 from '/js/drawing.js';
import { checkDrawing } from '/js/drawcheck.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60000, step = 100) {
  const t0 = performance.now();
  for (;;) {
    let v = null;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (performance.now() - t0 > ms) return null;
    await wait(step);
  }
}
const r6 = (x) => (typeof x === 'number' ? +x.toPrecision(10) : x);
const closeModals = () => {
  document.querySelectorAll('.modal-back').forEach((x) => {
    const close = x.querySelector('.modal-h .x');
    if (close) close.click(); else x.remove();
  });
  [...document.querySelectorAll('#tour button')].find((b) => b.textContent === 'Skip the tour')?.click();
};

// ---------------------------------------------------------------- parts
async function partResult(doc) {
  const k = window.app.kernel;
  const out = {};
  const configs = [null, ...(doc.configs || []).map((c) => c.id)];
  for (const cfg of configs) {
    const d = { ...doc, activeConfig: cfg };
    const t0 = performance.now();
    const r = await k.rebuild(d, null, null);
    const ms = Math.round(performance.now() - t0);
    const name = (id) => (d.features.find((f) => f.id === id)?.name || id);
    const bodies = [];
    for (const b of r.body?.bodies || []) {
      let m = {};
      try { const res = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] }); m = res.items?.[0] || res; } catch (e) { m = { error: e.message }; }
      const body = { kind: b.kind, faces: b.faceCount, edges: b.edgeCount, volume: r6(m.volume ?? null), area: r6(m.area ?? null) };
      if (b.sheet) {
        try { const f = await k.request('sheetFlat', { bodyId: b.id, flip: false }); body.flat = { size: f.size.map(r6), bends: f.bends.length }; } catch (e) { body.flat = { error: e.message }; }
      }
      bodies.push(body);
    }
    out[cfg || 'default'] = { errors: (r.errors || []).map(([id, m]) => `${name(id)}: ${m}`), bodies, ms };
  }
  return out;
}

// ---------------------------------------------------------------- UI helpers
function viewEvents() {
  const vp = window.app.viewport, cv = vp.renderer.domElement;
  vp.resize();
  const R = cv.getBoundingClientRect();
  const fire = (type, x, y, o = {}) => cv.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, pointerId: 11, ...o }));
  const project = (p) => { const Q = cv.getBoundingClientRect(), v = p.clone().project(vp.camera); return [Q.left + ((v.x + 1) / 2) * Q.width, Q.top + ((1 - v.y) / 2) * Q.height]; };
  // (a point clicked that toScreen gave: clicked where the model point is shown when the view has come to rest, not
  // where it was when asked: on a slow machine the view can still be settling, a fit after a rebuild, between them)
  const made = new Map(), key = (x, y) => `${x.toFixed(3)},${y.toFixed(3)}`;
  const toScreen = (p) => { const s = project(p); made.set(key(...s), p.clone()); return s; };
  const still = async () => {
    let last = '', same = 0;
    for (let i = 0; i < 100 && same < 2; i++) {
      const k = [...vp.camera.position.toArray(), vp.camera.zoom, ...vp.camera.quaternion.toArray()].map((x) => x.toFixed(6)).join();
      same = k === last ? same + 1 : 0; last = k;
      if (same < 2) await wait(30);
    }
  };
  const click = async (x, y, button = 0) => {
    const p = made.get(key(x, y));
    if (p) { await still(); [x, y] = project(p); }
    const b = { button, buttons: button === 2 ? 2 : button === 1 ? 4 : 1 };
    fire('pointerdown', x, y, b); await wait(30); fire('pointerup', x, y, { ...b, buttons: 0 }); await wait(60);
  };
  return { vp, cv, R, fire, toScreen, click };
}

// big imports kept in the store of models built (here the browser version's): read from the file the first time, by
// a fresh kernel then from the store (OpenCascade's own format, several times quicker), the same solid: a STEP (a
// comment makes the test tray's file big enough to be kept) and an STL (a finely divided sphere, made here)
async function importStore(which) {
  const a = window.app, was = window.RAZORCAD_WEB, { KernelClient, forgetImportTexts } = await import('/js/kernelclient.js');
  const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
  const kernels = [];
  try {
    window.RAZORCAD_WEB = { ...(was || {}), kernel: 'test-' + Math.random().toString(36).slice(2) };
    const docs = [];
    if (which === 'STEP') {
    const r0 = await a.kernel.request('rebuild', { doc: JSON.stringify(tray) });
    if (!r0.body?.bodies?.length) throw new Error(`the tray: no body (${JSON.stringify(r0.errors)}, ${JSON.stringify(r0.body)?.slice(0, 80)})`);
    let step = new TextDecoder().decode(await a.kernel.request('export', { format: 'step', bodyId: r0.body.bodies[0].id }));
    // (a comment of many short lines: the STEP reader does not take a line megabytes long)
    step = step.replace('ISO-10303-21;', 'ISO-10303-21;\n/* ' + 'RazorCAD test padding\n'.repeat(100000) + ' */');
    const d = M.newDoc(); d.name = 'Big import';
    d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'tray.step', data: step }));
    docs.push(['STEP', d, step.length]);
    } else {
    // a binary STL: a sphere of 120 × 130 quads (31 200 triangles), as base64
    const nu = 130, nv = 120, rad = 40, P = (i, j) => { const th = (2 * Math.PI * i) / nu, ph = (Math.PI * j) / nv; return [rad * Math.sin(ph) * Math.cos(th), rad * Math.sin(ph) * Math.sin(th), rad * Math.cos(ph)]; };
    const tris = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a0 = P(i, j), b0 = P(i + 1, j), c0 = P(i + 1, j + 1), d0 = P(i, j + 1);
      if (j > 0) tris.push([a0, b0, c0]);
      if (j < nv - 1) tris.push([a0, c0, d0]);
    }
    const stl = new DataView(new ArrayBuffer(84 + 50 * tris.length));
    stl.setUint32(80, tris.length, true);
    tris.forEach((t, k) => t.forEach((q, v) => q.forEach((x, c) => stl.setFloat32(84 + 50 * k + 12 + 12 * v + 4 * c, x, true))));
    const bytes = new Uint8Array(stl.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const dm = M.newDoc(); dm.name = 'Big mesh';
    dm.features.push(M.createFeature(dm, 'import', { format: 'stl', fileName: 'sphere.stl', data: btoa(bin) }));
    docs.push(['STL', dm, dm.features[0].data.length]);
    }
    const build = async (d) => {
      const k = new KernelClient({ threads: threadsPerKernel() }); kernels.push(k); await k.ready;
      let stored = false; k.onStored = () => { stored = true; };
      const r = await k.request('rebuild', { doc: JSON.stringify(d) });
      if (!r.body?.bodies?.length) throw new Error(`${d.name}: no body: ${JSON.stringify(r.errors)}`);
      // (the volume from the mesh: a precise measure of 30 000 faces takes a while)
      const V = r.body.vertices, T = r.body.triangles;
      let v6 = 0;
      for (let i = 0; i < T.length; i += 3) {
        const [p, q, w] = [0, 1, 2].map((j) => 3 * T[i + j]);
        v6 += V[p] * (V[q + 1] * V[w + 2] - V[q + 2] * V[w + 1]) - V[p + 1] * (V[q] * V[w + 2] - V[q + 2] * V[w]) + V[p + 2] * (V[q] * V[w + 1] - V[q + 1] * V[w]);
      }
      return { r, k, from: r.timing.imports?.[0]?.[1], vol: Math.abs(v6 / 6), faces: r.body.bodies[0].faceCount, stored: () => stored };
    };
    const out = [], bad = [];
    for (const [name, doc, size] of docs) {
      const b1 = await build(doc);
      for (let i = 0; i < 150 && !b1.stored(); i++) await wait(100);
      forgetImportTexts();
      const b2 = await build(doc);
      const ok = size > 2e6 && b1.from === 'file' && b1.stored() && b2.from === 'store' && b2.faces === b1.faces && Math.abs(b2.vol - b1.vol) < 1e-6 * b1.vol;
      if (ok) out.push(`${(size / 1e6).toFixed(1)} MB ${name}: from the file and kept, then from the store (${b2.faces} faces, volume the same)`);
      else bad.push(`${name}, ${size} characters: first from ${b1.from}, kept ${b1.stored()}; second from ${b2.from}; faces ${b1.faces} / ${b2.faces}, volume ${b1.vol} / ${b2.vol}`);
    }
    return !bad.length ? { ok: true, detail: out.join('; ') } : { ok: false, detail: bad.join('; ') };
  } finally {
    kernels.forEach((k) => k.dispose());
    if (was === undefined) delete window.RAZORCAD_WEB; else window.RAZORCAD_WEB = was;
  }
}

// Convert to Sheet Metal, kinds of sheet: the tray (written to STEP, read back as a plain body and converted from its
// base) with open corners, with 120° flanges and with RazorCAD's own closed corners (mitred, square ended, mitred
// bends) comes out exactly as made (faces, volume, flat pattern); with a hem, a clear message; and one body of two
// converted, the other left as it was
async function convertSheetVariants(part) {
  // (the part's own kernel, with its threads: six sheet metal parts built, converted and flattened)
  const k = window.app.kernel, pool = { request: (type, data) => k.request(type, data) }, aff = null;
  const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
  const base = () => { const d = JSON.parse(JSON.stringify(tray)); d.features = d.features.slice(0, 3); return d; };
  const meshOf = (r, b) => {
    const V = r.body.vertices, T = r.body.triangles, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let v6 = 0;
    for (let k = b.triStart; k < b.triStart + b.triCount; k++) for (let j = 0; j < 3; j++) { const x = V[3 * T[k] + j]; min[j] = Math.min(min[j], x); max[j] = Math.max(max[j], x); }
    for (let k = b.triStart; k < b.triStart + b.triCount; k += 3) {
      const [a, c, e] = [0, 1, 2].map((j) => 3 * T[k + j]);
      v6 += V[a] * (V[c + 1] * V[e + 2] - V[c + 2] * V[e + 1]) - V[a + 1] * (V[c] * V[e + 2] - V[c + 2] * V[e]) + V[a + 2] * (V[c] * V[e + 1] - V[c + 1] * V[e]);
    }
    return { faces: b.faceCount, min, max, vol: Math.abs(v6 / 6) };
  };
  const flatSize = async (id) => (await pool.request('sheetFlat', { bodyId: id }, aff)).size.map((x) => +x.toFixed(3)).sort((x, y) => x - y).join(' × ');
  // a part's bodies to STEP, read back, the tray converted from its base (the flat face at y = 0)
  const convert = async (d) => {
    const r0 = await pool.request('rebuild', { doc: JSON.stringify(d) }, aff);
    const tray0 = r0.body.bodies.find((b) => b.sheet);
    const flat0 = tray0 ? await flatSize(tray0.id) : null;
    const step = new TextDecoder().decode(await pool.request('export', { format: 'step' }, aff));
    const di = M.newDoc(); di.name = 'Converted';
    di.features.push(M.createFeature(di, 'import', { format: 'step', fileName: 'tray.step', data: step }));
    const r1 = await pool.request('rebuild', { doc: JSON.stringify(di) }, aff);
    // (the precise volumes too: the meshes of the same solid made two ways can differ by a few parts in a million)
    const exact = async (id) => { const m = await pool.request('measure', { refs: [{ kind: 'body', id }] }, aff); return (m.items?.[0] || m).volume; };
    const e0 = await exact(r1.body.bodies[0].id);
    di.features.push(M.createFeature(di, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0] } }));
    const r2 = await pool.request('rebuild', { doc: JSON.stringify(di) }, aff);
    const conv = r2.body.bodies.find((b) => b.sheet);
    const before = r1.body.bodies.map((b) => meshOf(r1, b)), after = r2.body.bodies.map((b) => meshOf(r2, b));
    const i = conv ? r2.body.bodies.indexOf(conv) : -1;
    const e1 = conv ? await exact(conv.id) : NaN;
    return { r2, conv, before, after, i, e0, e1, flat0, flat1: conv ? await flatSize(conv.id) : null };
  };
  const inside = (a, b) => a.min.every((x, k) => x >= b.min[k] - 1e-3) && a.max.every((x, k) => x <= b.max[k] + 1e-3);
  const cases = {
    open: { set: (d) => { d.features[2].corner = 'open'; }, exact: true },
    angle120: { set: (d) => { Object.assign(d.features[2], { corner: 'open', angle: 120, edges: d.features[2].edges.slice(0, 2) }); }, exact: true },
    // (RazorCAD's own corners made again as it made them)
    butt: { set: (d) => { d.features[2].corner = 'butt'; }, exact: true },
    square: { set: (d) => { d.features[2].corner = 'square'; }, exact: true },
    mitre: { set: (d) => { d.features[2].cornerBend = 'mitre'; }, exact: true },
  };
  const out = [], bad = [];
  for (const [name, c] of part === 'corners' ? Object.entries(cases) : []) {
    const d = base(); c.set(d);
    const x = await convert(d);
    const a = x.before[0], b = x.after[x.i] || {}, dv = c.exact ? (x.e1 - x.e0) / x.e0 : (b.vol - a.vol) / a.vol;
    const ok = !x.r2.errors.length && x.conv && inside(b, a) && x.flat1 === x.flat0
      && (c.exact ? b.faces === a.faces && Math.abs(dv) < 1e-6 : Math.abs(dv) < c.within);
    out.push(`${name} ${(dv * 100).toFixed(c.exact ? 3 : 6)} %${b.faces !== a.faces ? ` (${a.faces} → ${b.faces} faces)` : ''}`);
    if (!ok) bad.push(`${name}: errors ${JSON.stringify(x.r2.errors)}, faces ${a.faces} → ${b.faces}, volume ${a.vol.toFixed(2)} → ${b.vol?.toFixed(2)}, inside ${x.conv && inside(b, a)}, flat ${x.flat0} → ${x.flat1}`);
  }
  // a hem: not converted, with the reason
  if (part === 'others') {
    const d = base();
    Object.assign(d.features[2], { corner: 'open', edges: d.features[2].edges.slice(0, 1) });
    d.features.push(M.createFeature(d, 'smHem', { edges: [{ p: [0, 1.5, -40] }], hemType: 'closed', length: 8 }));
    const x = await convert(d);
    const msg = x.r2.errors.map((e) => e[1]).join(' ');
    if (x.conv || !/hem/i.test(msg)) bad.push(`hem: converted ${!!x.conv}, message "${msg}"`); else out.push('hem: refused');
  }
  // two bodies (the tray and a block beside it): the tray converted, the block as it was
  if (part === 'others') {
    const d = base();
    d.features[2].corner = 'open';
    const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const pts = [[100, -10], [120, -10], [120, 10], [100, 10]];
    Object.assign(sk, { points: pts.map(([px, py], k) => ({ id: 'p' + k, x: px, y: py })), curves: pts.map((_, k) => ({ id: 'c' + k, type: 'line', p1: 'p' + k, p2: 'p' + ((k + 1) % 4), construction: false })), constraints: [] });
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 12, merge: false }));
    const x = await convert(d);
    const blockBefore = x.before.find((m) => m.max[0] > 90), blockAfter = x.after.find((m, k) => k !== x.i && m.max[0] > 90);
    const ok = x.r2.body.bodies.length === 2 && x.conv && blockAfter && Math.abs(blockAfter.vol - blockBefore.vol) < 1e-6 && blockAfter.faces === blockBefore.faces;
    if (!ok) bad.push(`two bodies: ${x.r2.body.bodies.length} bodies, converted ${!!x.conv}, block ${blockBefore?.vol} → ${blockAfter?.vol}`); else out.push('two bodies: one converted');
  }
  return !bad.length ? { ok: true, detail: out.join('; ') } : { ok: false, detail: bad.join(' | ') };
}

const UI = {
  // sketch a rectangle, dimension one side (the Dimension tool), extrude it
  async 'sketch-dimension-extrude'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const { toScreen, click, vp } = viewEvents();
    vp.setStandardView('top', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld(true);
    const sk = a.sketcher, fr = sk.frame;
    const at = (x, y) => toScreen(fr.o.clone().addScaledVector(fr.u, x).addScaledVector(fr.v, y));
    // (a 40 × 20 rectangle about the origin)
    sk.setTool('rect');
    await click(...at(-20, -10)); await click(...at(20, 10));
    const lines = sk.f.curves.filter((c) => c.type === 'line').length;
    if (lines !== 4) return { ok: false, detail: `rectangle: ${lines} lines` };
    sk.setTool('dim');
    await click(...at(0, -10)); await click(...at(0, -18));
    closeModals();
    const dims = sk.f.constraints.filter((k) => k.type === 'dim').length;
    if (dims < 1) return { ok: false, detail: 'the Dimension tool added no dimension' };
    sk.setTool('select');
    await a.exitSketch(true);
    await wait(300);
    a.selection = { kind: 'feature', id: f.id };
    a.startFeature('extrude', 'add');
    await wait(400);
    if (a.pm?.kind !== 'feature') return { ok: false, detail: 'the Extrude panel did not open' };
    if (!a.pm.feature.sketch) a.pm.feature.sketch = f.id;
    a.okPM();
    const body = await until(() => (!a.kernel.pending && a.result?.bodies?.length ? a.result.bodies : null), 30000);
    if (!body) return { ok: false, detail: `no body (errors: ${JSON.stringify([...(a.result?.errors || [])])})` };
    const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: body[0].id }] });
    const vol = (m.items?.[0] || m).volume;
    const want = 40 * 20 * 10; // (the default depth)
    return Math.abs(vol - want) < 1e-6 * want ? { ok: true, detail: `volume ${r6(vol)}` } : { ok: false, detail: `volume ${vol}, expected ${want}` };
  },

  // Midpoint Line by clicks: the midpoint, then one end; the other end mirrored, a Midpoint relation. Construction
  // Geometry turned on before drawing (nothing selected) makes the next lines construction ones, for every tool
  // (a Midpoint Line, then a rectangle), and stays on until turned off
  async 'midpoint-line-construction'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const { toScreen, click, vp } = viewEvents();
    vp.setStandardView('top', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld(true);
    const sk = a.sketcher, fr = sk.frame, S = await import('/js/sketchmodel.js');
    const at = (x, y) => toScreen(fr.o.clone().addScaledVector(fr.u, x).addScaledVector(fr.v, y));
    const ends = (c) => [S.getPoint(sk.f, c.p1), S.getPoint(sk.f, c.p2)];
    const near = (p, x, y) => Math.hypot(p.x - x, p.y - y) < 0.5;
    sk.setTool('midline');
    await click(...at(30, 40)); await click(...at(50, 45));
    const first = sk.f.curves.filter((c) => c.type === 'line');
    if (first.length !== 1) return { ok: false, detail: `Midpoint Line: ${first.length} lines` };
    const [p, q] = ends(first[0]);
    const mirrored = (near(p, 10, 35) && near(q, 50, 45)) || (near(q, 10, 35) && near(p, 50, 45));
    const rel = sk.f.constraints.some((k) => k.type === 'midpoint' && k.refs.includes(first[0].id));
    if (!mirrored || !rel || first[0].construction) return { ok: false, detail: `Midpoint Line: ends (${p.x}, ${p.y}) (${q.x}, ${q.y}), relation ${rel}, construction ${first[0].construction}` };
    sk.setTool('select'); sk.sel = new Set();
    sk.toggleConstruction();
    if (!sk.constructionMode) return { ok: false, detail: 'Construction Geometry with nothing selected did not turn the mode on' };
    sk.setTool('midline');
    await click(...at(-30, -40)); await click(...at(-20, -40));
    sk.setTool('rect');
    await click(...at(60, -60)); await click(...at(80, -50));
    const made = sk.f.curves.filter((c) => c.type === 'line' && c !== first[0]);
    if (made.length !== 5 || made.some((c) => !c.construction)) return { ok: false, detail: `in construction mode: ${made.length} lines, ${made.filter((c) => c.construction).length} construction` };
    if (!sk.constructionMode) return { ok: false, detail: 'construction mode turned itself off when the tool changed' };
    sk.setTool('select'); sk.toggleConstruction();
    sk.setTool('select');
    await a.exitSketch(true);
    return sk.constructionMode ? { ok: false, detail: 'Construction Geometry did not turn the mode off' }
      : { ok: true, detail: 'mirrored about the clicked midpoint, with a Midpoint relation; Midpoint Line and rectangle drawn as construction while the mode is on' };
  },

  // a drawing of the part: three standard views with lines in them (the part the test before made; made here when
  // this test runs on its own, as in a page of its own with run_tests.py --jobs)
  async 'drawing-from-part'() {
    const a = window.app;
    if (a.mode === 'drawing') return { ok: false, detail: 'no part in front' };
    if (!a.result?.bodies?.length) {
      const made = await UI['sketch-dimension-extrude']();
      if (!made.ok) return { ok: false, detail: 'the part to draw: ' + made.detail };
    }
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Test drawing', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed || ed.doc.views.length !== 3) return { ok: false, detail: `${ed?.doc.views.length ?? 0} views` };
    const ok = await until(() => ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    return ok ? { ok: true, detail: ed.doc.views.map((v) => ed.geos.get(v.id).edges.length).join(' / ') + ' lines' } : { ok: false, detail: 'views without lines' };
  },

  // a drawing's hole table (tags, positions from the view's lower-left corner, sizes) and a section at an angle
  async 'drawing-hole-table-angled-section'() {
    const a = window.app, D = await import('/js/drawing.js'), S = await import('/js/sketchmodel.js');
    if (a.mode === 'drawing') { await a.newDocument?.(); closeModals(); }
    const doc = M.newDoc(); doc.name = 'Plate with holes';
    const s = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const P = [[0, 0], [60, 0], [60, 40], [0, 40]].map((q) => S.addPoint(s, ...q)); P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4]));
    const h = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    S.addCircle(h, S.addPoint(h, 10, 10), 3); S.addCircle(h, S.addPoint(h, 50, 10), 3); S.addCircle(h, S.addPoint(h, 30, 30), 5);
    doc.features.push(s, M.createFeature(doc, 'extrude', { sketch: s.id, depth: 5 }), h, M.createFeature(doc, 'extrude', { sketch: h.id, op: 'cut', end: 'through' }));
    await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length, 60000, 100);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Hole table', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed) return { ok: false, detail: 'no drawing' };
    await until(() => ed.doc.views.length && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    // (the view the holes are round in: looking along Z)
    const front = ed.doc.views.find((v) => { const c = D.viewCamera(ed.doc, v); return Math.abs(Math.abs(c.dir[2]) - 1) < 1e-9; });
    if (!front) return { ok: false, detail: 'no view looking along Z' };
    // (Auto Dimension on a view that has a centre mark already: it measured every annotation's text, and a centre
    // mark has none)
    const hole = D.viewPickables(ed.doc, front, ed.geos).circles.find((c) => c.full);
    ed.doc.anns.push({ id: D.newId(ed.doc, 'a'), type: 'cmark', sheet: front.sheet, view: front.id, c: [...hole.c], r: hole.r });
    ed.selected = new Set([front.id]);
    let added;
    try { added = ed.autoDimension({ overall: false, holes: true, positions: false, radii: false, spread: true }); } catch (e) { return { ok: false, detail: `Auto Dimension with a centre mark on the view: ${e.message}` }; }
    if (!(added > 0)) return { ok: false, detail: 'Auto Dimension added no hole diameters' };
    ed.selected = new Set([front.id]);
    const ann = ed.addHoleTable();
    const rows = D.holeTableRows(ed.doc, ann, ed.geos) || [];
    const got = rows.map((r) => `${r.tag} ${+r.x.toFixed(6)},${+r.y.toFixed(6)} Ø${+r.d.toFixed(6)}`).sort().join(' | ');
    const want = ['A1 30,30 Ø10', 'B1 10,10 Ø6', 'B2 50,10 Ø6'];
    const sx = D.viewCamera(ed.doc, front).x[0] < 0;
    // (a view looking from behind shows x the other way round: then only the count is checked)
    if (!(got === want.join(' | ') || sx && rows.length === 3)) return { ok: false, detail: `hole table: ${got} (expected ${want.join(' | ')})` };
    // (a section at 45° from the front view: looking square to the line, along the view's plane)
    const pc = D.viewCamera(ed.doc, front), r = Math.SQRT1_2;
    const sec = { id: D.newId(ed.doc, 'v'), name: 'Section View A-A', type: 'section', parent: front.id, model: front.model, sheet: front.sheet, style: 'hlr', tangent: true, x: front.x + 150, y: front.y, scale: null,
      section: { a: [0, 0], b: [40, 40], arrow: [-r, r], horizontal: true, angle: 45, letter: 'A' } };
    ed.doc.views.push(sec); ed.changed();
    const cam = D.viewCamera(ed.doc, sec), along = pc.x.map((x, k) => (x + pc.y[k]) * r), arrow3 = pc.x.map((x, k) => -x * r + pc.y[k] * r);
    const dotv = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    if (Math.abs(dotv(cam.dir, arrow3) + 1) > 1e-9 || Math.abs(dotv(cam.dir, along)) > 1e-9) return { ok: false, detail: `section camera ${JSON.stringify(cam)}` };
    if (D.alignAxis(sec) !== null) return { ok: false, detail: 'an angled section is held in line with its parent' };
    const drawn = await until(() => (ed.geos.get(sec.id)?.edges?.length || 0) > 0, 60000, 250);
    if (!drawn) return { ok: false, detail: 'the angled section has no lines' };
    return { ok: true, detail: `hole table ${got}; a 45° section drawn (${ed.geos.get(sec.id).edges.length} lines)` };
  },

  // sketching on a drawing (the Sketch tab): a line chain from a view's corner (it snaps there and moves with the view),
  // locked square near horizontal / vertical, ended by Esc; a rectangle, a circle and a 3-point arc; a selected line's
  // type and weight changed from the ribbon; and a view turned on the sheet measured by its lines, not its turned box
  async 'drawing-sketch'() {
    const a = window.app, D = await import('/js/drawing.js'), S = await import('/js/sketchmodel.js');
    if (a.mode === 'drawing') { await a.newDocument?.(); closeModals(); }
    const doc = M.newDoc(); doc.name = 'Block';
    const s = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const P4 = [[0, 0], [80, 0], [80, 50], [0, 50]].map((q) => S.addPoint(s, ...q)); P4.forEach((id, i) => S.addLine(s, id, P4[(i + 1) % 4]));
    doc.features.push(s, M.createFeature(doc, 'extrude', { sketch: s.id, depth: 10 }));
    await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length, 60000, 100);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Sketch', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed) return { ok: false, detail: 'no drawing' };
    await until(() => ed.doc.views.length && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    const bad = [], r6 = (x) => Math.round(x * 1e6) / 1e6;
    const v = ed.doc.views[0], corner = D.viewPickables(ed.doc, v, ed.geos).points[0].P;
    const click = (P) => ed.sketchClick(ed.sketchSnap(P, {}));
    const esc = () => ed.handleKey({ key: 'Escape', target: document.body, ctrlKey: false, metaKey: false });
    const mine = () => ed.doc.anns.filter((x) => x.type === 'sketch');
    // a chain: from the corner (snapped onto it from 0.3 mm off), 1 mm off level over 60, then 1.5 mm off plumb over 40
    ed.startTool('skLine');
    click([corner[0] + 0.3, corner[1] - 0.2]); click([corner[0] + 60, corner[1] + 1]); click([corner[0] + 61.5, corner[1] + 41]);
    esc();
    if (ed.tool?.kind !== 'skLine' || ed.tool.pts.length) bad.push('Esc did not end the chain (or closed the tool)');
    const [l1, l2] = mine();
    const p1 = l1 && D.sketchPoints(ed.doc, l1), p2 = l2 && D.sketchPoints(ed.doc, l2);
    if (!l1 || !l2 || mine().length !== 2) bad.push(`${mine().length} lines`);
    else {
      if (l1.view !== v.id || r6(p1[0][0]) !== r6(corner[0]) || r6(p1[0][1]) !== r6(corner[1])) bad.push(`not from the corner on its view: ${JSON.stringify(p1[0])} ${l1.view}`);
      if (r6(p1[1][1]) !== r6(p1[0][1])) bad.push('first line not level');
      if (r6(p2[1][0]) !== r6(p2[0][0]) || r6(p2[0][0]) !== r6(p1[1][0])) bad.push('second line not plumb from the first one\'s end');
      // (it moves with its view)
      D.moveView(ed.doc, v, 10, 5);
      const q = D.sketchPoints(ed.doc, l1)[0];
      if (r6(q[0] - p1[0][0]) !== 10 || r6(q[1] - p1[0][1]) !== 5) bad.push('the line did not move with its view');
      D.moveView(ed.doc, v, -10, -5);
    }
    ed.cancelTool();
    // a rectangle, a circle and an arc in empty sheet space
    const O = [330, 60];
    ed.startTool('skRect'); click(O); click([O[0] + 40, O[1] + 20]);
    ed.startTool('skCircle'); click([O[0] + 20, O[1] + 10]); click([O[0] + 28, O[1] + 10]);
    ed.startTool('skArc'); click([O[0], O[1] + 60]); click([O[0] + 40, O[1] + 60]); click([O[0] + 20, O[1] + 40]);
    ed.cancelTool();
    const [rc, ci, ar] = mine().slice(2);
    if (rc?.shape !== 'rect' || JSON.stringify(D.sketchPoints(ed.doc, rc).map((p) => p.map(r6))) !== JSON.stringify([O, [O[0] + 40, O[1]], [O[0] + 40, O[1] + 20], [O[0], O[1] + 20]])) bad.push(`rectangle ${JSON.stringify(rc)}`);
    if (ci?.shape !== 'circle' || r6(ci.r) !== 8) bad.push(`circle ${JSON.stringify(ci)}`);
    // (the arc through its third point: centre at x + 20, radius 20, the half above)
    if (ar?.shape !== 'arc' || r6(ar.r) !== 20 || r6(ar.pos[0]) !== O[0] + 20 || r6(ar.pos[1]) !== O[1] + 60) bad.push(`arc ${JSON.stringify(ar)}`);
    else {
      const top = D.sketchPrims(ed.doc, ar)[0].pts.reduce((m, p) => Math.min(m, p[1]), Infinity);
      if (Math.abs(top - (O[1] + 40)) > 0.05) bad.push(`the arc does not pass its third point (top at ${top})`);
    }
    // the ribbon's line type and weight on the selected rectangle
    // (selected: it takes the style; then, nothing selected, the style for new lines goes back without touching it)
    ed.selected = new Set([rc.id]); ed.setSketchStyle({ ltype: 'center', weight: 'thick' }); ed.selected.clear(); ed.setSketchStyle({ ltype: 'continuous', weight: 'thin' });
    const pr = D.sketchPrims(ed.doc, rc)[0];
    if (rc.ltype !== 'center' || rc.weight !== 'thick' || !pr.dash || !(pr.w > 0.3)) bad.push(`style ${rc.ltype} ${rc.weight}`);
    // a view turned 30°: its rectangle round its lines, smaller than round its turned box
    v.rot = 30;
    const g = ed.geos.get(v.id), X = D.viewXform(ed.doc, v), rr = D.viewRect(ed.doc, v, ed.geos);
    const bc = [g.box.min, [g.box.max[0], g.box.min[1]], g.box.max, [g.box.min[0], g.box.max[1]]].map(X.toSheet);
    const boxW = Math.max(...bc.map((p) => p[0])) - Math.min(...bc.map((p) => p[0]));
    if (!(rr.x1 - rr.x0 <= boxW + 1e-6)) bad.push(`turned view ${rr.x1 - rr.x0} wide, its box ${boxW}`);
    v.rot = 0;
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `chain from a view corner, square, moves with the view; rectangle, circle, arc; restyled; turned view ${(rr.x1 - rr.x0).toFixed(1)} wide (box ${boxW.toFixed(1)})` };
  },

  // drawing: a detail view shows hidden lines (its Display options, starting as its parent's), and dimension text
  // centred between the extension lines from the left pane (the Dimension tool's option and a clicked dimension's)
  async 'drawing-detail-hidden-centre-dims'() {
    const a = window.app, D = await import('/js/drawing.js'), S = await import('/js/sketchmodel.js');
    if (a.mode === 'drawing') { await a.newDocument?.(); closeModals(); }
    const doc = M.newDoc(); doc.name = 'Plate';
    const s = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const P4 = [[0, 0], [60, 0], [60, 40], [0, 40]].map((q) => S.addPoint(s, ...q)); P4.forEach((id, i) => S.addLine(s, id, P4[(i + 1) % 4]));
    const h = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    S.addCircle(h, S.addPoint(h, 30, 20), 4);
    doc.features.push(s, M.createFeature(doc, 'extrude', { sketch: s.id, depth: 8 }), h, M.createFeature(doc, 'extrude', { sketch: h.id, op: 'cut', end: 'through' }));
    await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length, 60000, 100);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async (o) => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: o?.name || 'Plate', props: {}, sheet: null, autoDim: false });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed) return { ok: false, detail: 'no drawing' };
    await until(() => ed.doc.views.length && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    const bad = [];
    // (a view the hole is hidden in: one with hidden edges)
    const par = ed.doc.views.find((v) => ed.geos.get(v.id).edges.some((e) => e.k === 'h'));
    if (!par) return { ok: false, detail: 'no view with hidden edges' };
    par.style = 'hlv';
    const X = D.viewXform(ed.doc, par);
    // the Detail View tool: the view, the circle's centre and radius, where it goes
    ed.startTool('detail');
    const box = D.viewRect(ed.doc, par, ed.geos), mid = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
    ed.toolClick(mid, {}); ed.toolClick(mid, {}); ed.toolClick([mid[0] + 40 * X.s, mid[1]], {}); ed.toolClick([20, 20], {});
    const det = ed.doc.views.find((v) => v.type === 'detail');
    if (!det) return { ok: false, detail: 'no detail view' };
    if (det.style !== 'hlv') bad.push(`the detail view starts as ${det.style}, its parent hlv`);
    const dashed = (st) => { det.style = st; const pr = D.sheetPrims(ed.doc, ed.sheet, { geos: ed.geos, selected: new Set(), hover: null, errors: new Map() }); return pr.filter((p) => p.t === 'clip').flatMap((p) => p.prims).filter((p) => p.dash && p.dash.length <= 2).length; };
    const nH = dashed('hlv'), nR = dashed('hlr');
    if (!(nH > 0) || nR !== 0) bad.push(`detail dashed lines: ${nH} with hidden lines visible, ${nR} removed`);
    ed.cancelTool?.(false);
    ed.tool = { kind: 'viewprops', view: det.id }; ed.renderPM();
    const sel = [...document.querySelectorAll('#pm select')].find((x) => [...x.options].some((o) => o.value === 'hlv'));
    if (!sel) bad.push('no hidden-line style in the detail view\'s pane');
    else { sel.value = 'hlv'; sel.onchange(); if (det.style !== 'hlv') bad.push('the pane did not set the style'); }
    ed.cancelTool?.(false); ed.tool = null;
    // centred dimensions: the Dimension tool's option
    const front = ed.doc.views.find((v) => v.type === 'model') || par, XF = D.viewXform(ed.doc, front);
    const prefKeep = a.ui.prefs.dimCentre;
    ed.startTool('dim');
    const cb = document.querySelector('#pm [data-dim-centre] input');
    if (!cb) bad.push('no Centre option in the Dimension tool\'s pane');
    else { cb.checked = true; cb.onchange({ target: cb }); }
    const g = ed.geos.get(front.id).box, y0 = g.min[1];
    const p1 = [g.min[0], y0], p2 = [g.max[0], y0], Ptext = add2s(XF.toSheet(p1), [3, 15]);
    function add2s(p, q) { return [p[0] + q[0], p[1] + q[1]]; }
    const dim = ed.dimFromPicks([{ kind: 'point', view: front.id, p: p1 }, { kind: 'point', view: front.id, p: p2 }], Ptext);
    if (!dim?.centre) bad.push('a new dimension is not centred with the option on');
    ed.cancelTool(false);
    dim.id = D.newId(ed.doc, 'a'); ed.doc.anns.push(dim); ed.changed();
    const textAt = () => D.annPrims(ed.doc, dim, {}).find((p) => p.t === 'text').p;
    const midS = XF.toSheet([(p1[0] + p2[0]) / 2, y0]);
    if (Math.abs(textAt()[0] - midS[0]) > 1e-6) bad.push(`centred text at x ${textAt()[0]}, midway ${midS[0]}`);
    // dragged along: still centred
    D.setAnnPos(ed.doc, dim, add2s(D.annPos(ed.doc, dim), [12, 0]));
    if (Math.abs(textAt()[0] - midS[0]) > 1e-6) bad.push('dragged centred text left the middle');
    // a clicked dimension: its own pane, the option off keeps the text where it is
    ed.selected = new Set([dim.id]); ed.renderPM();
    const cb2 = document.querySelector('#pm [data-dim-centre] input');
    if (!cb2 || !cb2.checked) bad.push('the clicked dimension\'s pane has no ticked Centre option');
    else {
      cb2.checked = false; cb2.onchange({ target: cb2 });
      if (dim.centre || Math.abs(textAt()[0] - midS[0]) > 1e-6) bad.push(`Centre off: centre ${dim.centre}, text at ${textAt()[0]}`);
      D.setAnnPos(ed.doc, dim, add2s(D.annPos(ed.doc, dim), [12, 0]));
      if (Math.abs(textAt()[0] - midS[0] - 12) > 1e-6) bad.push('uncentred text did not follow the drag');
    }
    // an angle dimension (two lines meeting at the view's lower-left corner, placed in each quarter round it): its text
    // along the arc, turned to the arc's tangent, outside the arc and not crossing it
    const c0 = [g.min[0], g.min[1]];
    for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      const l1 = { kind: 'line', view: front.id, a: c0, b: [c0[0], c0[1] + 30] }, l2 = { kind: 'line', view: front.id, a: c0, b: [c0[0] + 30, c0[1]] };
      const Pa = XF.toSheet([c0[0] + sx * 12, c0[1] + sy * 12]);
      const ang = ed.dimFromPicks([l1, l2], Pa);
      const pr = ang && D.annPrims(ed.doc, { ...ang, id: 'x' }, {}), tx = pr?.find((q) => q.t === 'text'), arc = pr?.find((q) => q.t === 'poly');
      if (!tx || !arc) { bad.push(`angle dimension ${sx},${sy}: not drawn`); continue; }
      const O = XF.toSheet(c0), R = Math.hypot(arc.pts[0][0] - O[0], arc.pts[0][1] - O[1]);
      const m = arc.pts[24], e = [(m[0] - O[0]) / R, (m[1] - O[1]) / R], tg = [-e[1], e[0]];
      const rad = (tx.rot || 0) * Math.PI / 180, dir = [Math.cos(rad), -Math.sin(rad)], up = [-Math.sin(rad), -Math.cos(rad)];
      const centre = [tx.p[0] + up[0] * (tx.base === 'top' ? -tx.h / 2 : tx.h / 2), tx.p[1] + up[1] * (tx.base === 'top' ? -tx.h / 2 : tx.h / 2)];
      const along = Math.abs(dir[0] * tg[0] + dir[1] * tg[1]);
      const inner = Math.hypot(centre[0] - O[0], centre[1] - O[1]) - tx.h / 2;
      if (along < 1 - 1e-9 || inner < R + 0.5 || (tx.rot || 0) <= -90 || (tx.rot || 0) > 90.01) bad.push(`angle ${sx},${sy}: text at ${(tx.rot || 0).toFixed(1)}° (along the arc ${along.toFixed(3)}), its near side ${inner.toFixed(2)} from the corner, the arc ${R.toFixed(2)}`);
    }
    if (prefKeep) a.ui.prefs.dimCentre = prefKeep; else delete a.ui.prefs.dimCentre;
    ed.selected.clear(); ed.renderPM();
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `detail view: ${nH} hidden lines shown, none when removed, starts as its parent; dimension text centred by the tool's option and a clicked dimension's; angle text along its arc, outside it, in all four quarters` };
  },

  // thickness analysis (a 5 mm plate: 5 on its faces, its length across its ends) and the undercut check (a hole
  // across the pull direction, 60 long, is undercut, the rest is not: its share of the area)
  async 'thickness-and-undercut-analysis'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    if (a.mode !== 'part') { await a.newDocument?.(); closeModals(); }
    const doc = M.newDoc(); doc.name = 'Plate';
    const sk = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
    const P = [[-30, -20], [30, -20], [30, 20], [-30, 20]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4]));
    const hs = M.createFeature(doc, 'sketch', { plane: { ref: 'right' } }); S.addCircle(hs, S.addPoint(hs, 0, 2.5), 1);
    doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 5 }), hs, M.createFeature(doc, 'extrude', { sketch: hs.id, op: 'cut', end: 'through2' }));
    await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length, 60000, 100);
    a.setAnalysis({ kind: 'thickness', min: 1, max: 6, force: true });
    const vp = a.viewport, t = vp.thicknessStats, geo = vp.body.geometry, pos = geo.getAttribute('position').array, nor = geo.getAttribute('normal').array;
    // (a vertex on the top face, away from the hole: 5 thick)
    let top = null;
    for (let i = 0; i < pos.length / 3; i++) if (Math.abs(pos[3 * i + 1] - 5) < 1e-6 && nor[3 * i + 1] > 0.999 && Math.abs(pos[3 * i + 2]) > 5) { top = t.values[i]; break; }
    a.setAnalysis({ kind: 'undercut', dir: [0, 1, 0], force: true });
    const share = vp.undercutShare;
    a.setAnalysis(null);
    const ok = top != null && Math.abs(top - 5) < 1e-4 && Math.abs(t.max - 60) < 1e-3 && Math.abs(share - (2 * Math.PI * 60) / (2 * 2400 + 2 * 300 + 2 * 200 - 2 * Math.PI + 2 * Math.PI * 60)) < 0.002;
    return ok ? { ok: true, detail: `top face 5 mm thick (${top}), walls up to ${t.max} mm; ${Math.round(share * 100)} % of the surface undercut (the cross hole)` } : { ok: false, detail: `top ${top}, range ${t?.min}–${t?.max}, undercut ${share}` };
  },

  // an assembly with two copies of a part
  async 'assembly-two-components'() {
    const a = window.app;
    const part = M.newDoc(); part.name = 'Block';
    const s = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
    Object.assign(s, { points: [{ id: 'p1', x: -10, y: -10 }, { id: 'p2', x: 10, y: -10 }, { id: 'p3', x: 10, y: 10 }, { id: 'p4', x: -10, y: 10 }], curves: [1, 2, 3, 4].map((i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i % 4) + 1), construction: false })) });
    part.features.push(s, M.createFeature(part, 'extrude', { sketch: s.id, depth: 15 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const ed = a.drawing;
    const pid = ed.addPart(part, null, null);
    await ed.addComponent(pid); await ed.addComponent(pid);
    // (each component's part mesh built, and the two placed apart)
    const tris = await until(() => {
      if (ed.doc.components.length !== 2) return null;
      const n = ed.doc.components.map((c) => ed.geo(c)?.mesh?.triangles?.length || 0);
      return n.every((x) => x > 0) ? n[0] : null;
    }, 60000, 250);
    const [c1, c2] = ed.doc.components;
    const apart = c1 && c2 && JSON.stringify(c1.pos) !== JSON.stringify(c2.pos);
    if (!tris) return { ok: false, detail: `${ed.doc.components.length} components, no mesh` };
    return apart ? { ok: true, detail: `2 components, ${tris / 3} triangles each, placed apart` } : { ok: false, detail: 'the second component was placed on the first' };
  },

  // references that follow edits: a fillet on the inside corner of a step still finds its edge after the step
  // moves (other edges now lie nearer its old place); a shell's removed face after the box gets taller; and
  // an edge that is gone is reported as a missing reference
  async 'references-follow-edits'() {
    const k = window.app.kernel;
    const stepped = (step) => {
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const pts = step === null ? [[0, 0], [100, 0], [100, 20], [0, 20]] : [[0, 0], [100, 0], [100, 20], [step, 20], [step, 50], [0, 50]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % pts.length + 1), construction: false })), constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 30 }));
      return d;
    };
    const vol = async (r) => { const b = r.body?.bodies?.[0]; if (!b) return null; const m = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] }); return (m.items?.[0] || m).volume; };
    const near = (a, b) => a != null && Math.abs(a - b) < 1e-6 * b;
    // 1. the fillet picked with the step at x = 40 (the kernel completes the reference: box, faces at its sides)
    const d1 = stepped(40);
    const ext = d1.features[1];
    const z = ext.reverse ? -15 : 15;
    const fil = M.createFeature(d1, 'fillet', { radius: 5, edges: [{ p: [40, 20, z] }] });
    d1.features.push(fil);
    let r = await k.rebuild(d1, null, null);
    if (r.errors?.length) return { ok: false, detail: 'first build: ' + JSON.stringify(r.errors) };
    if (r.body?.bodies?.length !== 1) return { ok: false, detail: 'first build: no body' };
    Object.assign(fil, r.features?.[fil.id] || {});
    if (!fil.edges[0].fn) return { ok: false, detail: 'the edge reference was not given its sides' };
    // 2. the step moved to x = 85
    const d2 = stepped(85); d2.features[0].id = d1.features[0].id; d2.features[1] = { ...ext }; d2.features.push(JSON.parse(JSON.stringify(fil)));
    r = await k.rebuild(d2, null, null);
    const want = (100 * 20 + 85 * 30) * 30 + (25 - (25 * Math.PI) / 4) * 30;
    const v2 = await vol(r);
    if (r.errors?.length || !near(v2, want)) return { ok: false, detail: `moved step: errors ${JSON.stringify(r.errors)}, volume ${v2} (expected ${want.toFixed(3)})` };
    // 3. the step taken away: the fillet's edge is reported missing
    const d3 = stepped(null); d3.features[0].id = d1.features[0].id; d3.features[1] = { ...ext }; d3.features.push(JSON.parse(JSON.stringify(fil)));
    r = await k.rebuild(d3, null, null);
    const miss = r.missing?.[fil.id];
    if (!r.errors?.length || JSON.stringify(miss) !== '[["edges",0]]') return { ok: false, detail: `removed step: errors ${JSON.stringify(r.errors)}, missing ${JSON.stringify(r.missing)}` };
    // 4. a shell's removed top face after the box grows from 40 to 100 high
    const box = (h) => {
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: h }), M.createFeature(d, 'shell', { thickness: 3, faces: [{ p: [0, 40, 0], n: [0, 1, 0] }] }));
      return d;
    };
    r = await k.rebuild(box(100), null, null);
    const v4 = await vol(r), want4 = 100 * 60 * 100 - 94 * 54 * 97;
    if (r.errors?.length || !near(v4, want4)) return { ok: false, detail: `taller shell: errors ${JSON.stringify(r.errors)}, volume ${v4} (expected ${want4})` };
    return { ok: true, detail: 'moved edge found, missing edge reported, moved face found' };
  },

  // mates follow their part: a face found again after the part's faces are numbered differently, after it
  // moves with a dimension; a mate whose face is gone is reported
  async 'mates-follow-part-edits'() {
    const a = window.app;
    const square = (w) => [[-w / 2, -w / 2], [w / 2, -w / 2], [w / 2, w / 2], [-w / 2, w / 2]];
    const setSketch = (s, pts) => Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % pts.length + 1), construction: false })), constraints: [] });
    const part = M.newDoc(); part.name = 'MateBlock';
    const s = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
    setSketch(s, square(20));
    part.features.push(s, M.createFeature(part, 'extrude', { sketch: s.id, depth: 15 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const ed = a.drawing;
    const pid = ed.addPart(part, null, null);
    await ed.addComponent(pid); await ed.addComponent(pid);
    const [c1, c2] = ed.doc.components;
    const mesh = await until(() => ed.geo(c1)?.mesh, 30000);
    if (!mesh) return { ok: false, detail: 'no part mesh' };
    const faceOf = (m, n) => m.faceGroups.findIndex((g) => g.surf?.t === 'PLANE' && g.surf.n.every((v, k) => Math.abs(v - n[k]) < 1e-9));
    const fx = faceOf(mesh, [1, 0, 0]), fnx = faceOf(mesh, [-1, 0, 0]), fy = faceOf(mesh, [0, 1, 0]);
    if (fx < 0 || fnx < 0 || fy < 0) return { ok: false, detail: 'faces of the block not found' };
    const ref = (c, gi) => { const g = mesh.faceGroups[gi].surf; return { comp: c.id, kind: 'plane', face: gi, p: g.p.slice(), n: g.n.slice(), what: 'Face' }; };
    ed.doc.mates.push({ id: 'mtest', name: 'Coincident1', type: 'coincident', a: ref(c1, fx), b: ref(c2, fnx), value: 0 });
    const m = ed.doc.mates[ed.doc.mates.length - 1];
    // 1. the part's faces numbered differently: the mate points at another face number, the geometry is the +x face
    m.a.face = fy;
    ed.resyncRefs();
    if (m.a.face !== fx || ed.brokenMates.size) return { ok: false, detail: `renumbered: face ${m.a.face} (expected ${fx}), broken ${ed.brokenMates.size}` };
    // 2. the block made 30 wide: the +x face moved to x = 15
    // (a changed part arrives as a new document, as when its file is saved)
    let pd = JSON.parse(JSON.stringify(ed.part(pid).doc));
    setSketch(pd.features[0], square(30)); pd.features[0].rev = (pd.features[0].rev || 0) + 1;
    ed.part(pid).doc = pd;
    await ed.loadParts();
    const moved = await until(() => (Math.abs((ed.geo(c1)?.box?.max?.[0] ?? 0) - 15) < 1e-6 ? true : null), 30000);
    ed.resyncRefs();
    if (!moved || Math.abs(m.a.p[0] - 15) > 1e-6 || ed.brokenMates.size) return { ok: false, detail: `moved: p ${JSON.stringify(m.a.p)}, broken ${ed.brokenMates.size}` };
    // 3. the block made round: no +x face any more
    pd = JSON.parse(JSON.stringify(pd));
    const cs = pd.features[0];
    Object.assign(cs, { points: [{ id: 'p1', x: 0, y: 0 }], curves: [{ id: 'c1', type: 'circle', c: 'p1', r: 12, construction: false }], constraints: [] }); cs.rev++;
    ed.part(pid).doc = pd;
    await ed.loadParts();
    await until(() => (ed.geo(c1)?.mesh?.faceGroups?.some((g) => g.surf?.t === 'CYLINDER') ? true : null), 30000);
    ed.resyncRefs();
    if (JSON.stringify(ed.brokenMates.get('mtest')) !== '["a","b"]') return { ok: false, detail: `round: broken ${JSON.stringify([...ed.brokenMates])}` };
    return { ok: true, detail: 'renumbered face found, moved face followed, lost face reported' };
  },

  // the kernel handles requests one at a time, in order: an export sent while a rebuild is reading an imported
  // STEP file (a pause in that rebuild) waits for it and exports the new model, not the one before
  async 'kernel-one-at-a-time'() {
    const k = window.app.kernel;
    const cube = M.newDoc();
    const s = M.createFeature(cube, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-15, -15], [15, -15], [15, 15], [-15, 15]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    cube.features.push(s, M.createFeature(cube, 'extrude', { sketch: s.id, depth: 30 }));
    let r = await k.rebuild(cube, null, null);
    if (!r.body?.bodies?.length) return { ok: false, detail: 'no cube' };
    const step = new TextDecoder().decode(await k.request('export', { format: 'step' }));
    const imp = M.newDoc();
    imp.features.push(M.createFeature(imp, 'import', { format: 'step', fileName: 'cube.step', data: step }));
    // (an empty model first, so a request run too early has nothing to export)
    await k.rebuild(M.newDoc(), null, null);
    // both sent at once, straight to the worker
    const pr = k.call('rebuild', { doc: JSON.stringify(imp), previewId: null });
    const pe = k.call('export', { format: 'stl' });
    const [rr, stl] = await Promise.allSettled([pr, pe]);
    if (rr.status !== 'fulfilled' || rr.value.errors?.length) return { ok: false, detail: `import: ${rr.reason?.message || JSON.stringify(rr.value.errors)}` };
    if (stl.status !== 'fulfilled') return { ok: false, detail: `the export ran before the rebuild finished: ${stl.reason?.message}` };
    // (a binary STL: 80-byte header, then the triangle count; a cube is 12 triangles)
    const n = new DataView(stl.value.buffer || stl.value).getUint32(80, true);
    const st = await k.stats();
    // (the client's own state put back as it was: the worker's last model is the import)
    k.lastDoc = JSON.stringify(imp);
    return n === 12 ? { ok: true, detail: `export waited for the rebuild (12 triangles); ${st?.handled ?? '?'} requests handled` } : { ok: false, detail: `${n} triangles exported` };
  },

  // cosmetic threads: a plain Ø8.5 bore given an M10 thread (not modelled: the volume stays the same) and an M6
  // tapped hole; both shown in drawing views (lines from the side, ¾ circles end on) and called out
  async 'cosmetic-threads'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-40, -20], [40, -20], [40, 20], [-40, 20]];
    Object.assign(s, { points: [...pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), { id: 'hc', x: -20, y: 0 }], curves: [...pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false }))], constraints: [] });
    const s2 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    Object.assign(s2, { points: [{ id: 'q', x: -20, y: 0 }], curves: [{ id: 'k', type: 'circle', c: 'q', r: 4.25, construction: false }], constraints: [] });
    d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 12 }), s2, M.createFeature(d, 'extrude', { sketch: s2.id, op: 'cut', end: 'through2' }));
    let r = await k.rebuild(d, null, null);
    const vol = async (x) => { const m = await k.request('measure', { refs: [{ kind: 'body', id: x.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
    const v0 = await vol(r);
    // the bore's wall: a point on it (where the plate's top plane cuts it is y = 12 or -12: take the middle)
    const top = r.body.bodies[0];
    const wallY = 6 * Math.sign((await k.request('measure', { refs: [{ kind: 'body', id: top.id }] })).items?.[0]?.centroid?.[1] ?? 1) || 6;
    const ct = M.createFeature(d, 'cosmeticThread', { face: { p: [-20 + 4.25, wallY, 0] } });
    const hp = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    Object.assign(hp, { points: [{ id: 'h1', x: 20, y: 0 }], curves: [], constraints: [] });
    d.features.push(ct, hp);
    r = await k.rebuild(d, null, null);
    if (r.errors?.length) {
      // (the plate may have been extruded down: try the wall the other way)
      ct.face.p[1] = -wallY;
      r = await k.rebuild(d, null, null);
      if (r.errors?.length) return { ok: false, detail: 'thread: ' + JSON.stringify(r.errors) };
    }
    const t = r.threads?.[ct.id]?.[0];
    if (!t || !t.internal || !/^M10/.test(t.label) || Math.abs(t.len - 12) > 1e-6) return { ok: false, detail: `thread data ${JSON.stringify(t)}` };
    const v1 = await vol(r);
    if (Math.abs(v1 - v0) > 1e-6 * v0) return { ok: false, detail: `the cosmetic thread changed the volume: ${v0} → ${v1}` };
    // an M6 tapped hole through the plate, from the sketch plane (into the plate: whichever way it lies)
    const holeF = M.createFeature(d, 'hole', { holeType: 'tapped', thread: 'M6', system: 'metric', end: 'through', sketch: hp.id, reverse: false });
    d.features.push(holeF);
    r = await k.rebuild(d, null, null);
    if (!r.threads?.[holeF.id]?.length) { holeF.reverse = true; r = await k.rebuild(d, null, null); }
    const ht = r.threads?.[holeF.id]?.[0];
    if (r.errors?.length || !ht || Math.abs(ht.len - 12) > 1e-3) return { ok: false, detail: `tapped hole: errors ${JSON.stringify(r.errors)}, thread ${JSON.stringify(ht)}` };
    // drawing views: from above (end on) and from the front (side on)
    const views = await k.request('drawingViews', { doc: JSON.stringify(d), views: [{ id: 'top', dir: [0, -1, 0], up: [0, 0, -1] }, { id: 'front', dir: [0, 0, -1], up: [0, 1, 0] }] });
    const [vt, vf] = views;
    const kinds = (v) => v.edges.filter((e) => e.k === 'th' || e.k === 'thd').map((e) => e.k + ':' + e.g.t).sort().join(',');
    const callouts = (vt.holes || []).map((h) => h.thread?.label).filter(Boolean).sort();
    const okTop = vt.edges.filter((e) => e.k.startsWith('th') && e.g.t === 'a').length === 2 && callouts.length === 2;
    const okFront = vf.edges.filter((e) => e.k === 'thd' && e.g.t === 'l').length === 6;
    return okTop && okFront ? { ok: true, detail: `${t.label} ${t.len} long, volume unchanged; drawing: ¾ circles + ${callouts.join(', ')} callouts, hidden thread lines from the side` }
      : { ok: false, detail: `top: ${kinds(vt)} callouts ${JSON.stringify(callouts)}; front: ${kinds(vf)}` };
  },

  // the state after each feature written out and read back (as between sessions): every test part rebuilt
  // from it without building a feature again, with the same results; a change to the last feature rebuilds
  // only that one
  async 'feature-states-kept'(parts) {
    const k = window.app.kernel;
    const sum = (r) => JSON.stringify([(r.errors || []).length, (r.body?.bodies || []).map((b) => [b.faceCount, b.edgeCount])]);
    const notes = [];
    let bytes = 0, mesh1 = 0, mesh2 = 0;
    for (const p of parts) {
      const d = JSON.parse(p.json);
      const r1 = await k.rebuild(d, null, null);
      const snaps = await k.request('exportSnaps', { ids: d.features.map((f) => f.id) });
      if (!snaps?.brep) return { ok: false, detail: `${p.name}: not written out (${snaps?.error || 'nothing'})` };
      bytes += snaps.brep.length;
      await k.rebuild(M.newDoc(), null, null); // (the cache now holds another part)
      if (!(await k.request('importSnaps', { snaps }))) return { ok: false, detail: `${p.name}: not read back` };
      const r2 = await k.rebuild(d, null, null);
      if (r2.timing?.reused !== d.features.length) return { ok: false, detail: `${p.name}: ${r2.timing?.reused} of ${d.features.length} features reused` };
      if (sum(r1) !== sum(r2)) return { ok: false, detail: `${p.name}: ${sum(r1)} before, ${sum(r2)} after` };
      mesh1 += r1.timing?.mesh || 0; mesh2 += r2.timing?.mesh || 0;
      // (a renamed last feature: rebuilt alone)
      const d3 = JSON.parse(p.json); d3.features[d3.features.length - 1].name += ' (renamed)';
      const r3 = await k.rebuild(d3, null, null);
      if (r3.timing?.reused !== d.features.length - 1 || sum(r3) !== sum(r1)) return { ok: false, detail: `${p.name}: after a change to the last feature ${r3.timing?.reused} reused, ${sum(r3)}` };
      notes.push(p.name);
    }
    return { ok: true, detail: `${notes.length} parts restored without rebuilding (${(bytes / 1048576).toFixed(1)} MB of BRep; meshing ${mesh1} ms → ${mesh2} ms)` };
  },

  // a big part's states written out (more edges and vertices in all its states than a call can take as
  // arguments: this used to overflow the kernel's stack and restart it after the part opened)
  async 'feature-states-of-a-big-part'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    // (a sheet metal plate first: its states hold loose faces and edges, so the faces and edges of every
    // state's bodies are listed when they are written)
    const rect = (s, x0, y0, x1, y1) => { const q = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; Object.assign(s, { points: q.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: q.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] }); return s; };
    const ss = rect(M.createFeature(d, 'sketch', { plane: { ref: 'front' } }), 300, 0, 400, 100);
    d.features.push(ss, M.createFeature(d, 'smBase', { sketch: ss.id, thickness: 2, radius: 2, kFactor: 0.44 }));
    const n = 3000, sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(sk, {
      points: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, x: 200 * Math.cos((2 * Math.PI * i) / n), y: 200 * Math.sin((2 * Math.PI * i) / n) })),
      curves: Array.from({ length: n }, (_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % n), construction: false })), constraints: [],
    });
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10 }));
    for (let j = 0; j < 20; j++) {
      const s = rect(M.createFeature(d, 'sketch', { plane: { ref: 'front' } }), -150 + 15 * j, -5, -140 + 15 * j, 5);
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, op: 'cut', end: 'through2' }));
    }
    const r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: `rebuild: ${JSON.stringify(r.errors)}` };
    let snaps;
    try { snaps = await k.request('exportSnaps', { ids: d.features.map((f) => f.id) }); } catch (e) { return { ok: false, detail: `writing the states: ${e.message}` }; }
    if (!snaps?.brep) return { ok: false, detail: `not written out (${snaps?.error || 'nothing'})` };
    await k.rebuild(M.newDoc(), null, null);
    if (!(await k.request('importSnaps', { snaps }))) return { ok: false, detail: 'not read back' };
    const r2 = await k.rebuild(d, null, null);
    return r2.timing?.reused === d.features.length ? { ok: true, detail: `${n}-sided plate with 20 cuts and a sheet metal plate: ${snaps.n} states' shapes written (${(snaps.brep.length / 1048576).toFixed(1)} MB) and reused` }
      : { ok: false, detail: `${r2.timing?.reused} of ${d.features.length} features reused` };
  },

  async 'extrude-contour-references'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), LR = await import('/js/loftrefs.js');
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const outer = S.addCircle(sk, 'O', 10), inner = S.addCircle(sk, 'O', 3);
    S.addCircle(sk, S.addPoint(sk, 35, 0), 5); d.features.push(sk);
    const regions = LR.selectableRegions(sk), ring = LR.regionRef(sk.id, regions.find((r) => r.outer.segs.some((g) => g.sourceCurve === outer)));
    const disk = LR.regionRef(sk.id, regions.find((r) => r.outer.segs.some((g) => g.sourceCurve === inner)));
    const f = M.createFeature(d, 'extrude', { profiles: [ring], depth: 10 }); d.features.push(f);
    const volume = async (expected) => {
      const r = await a.kernel.rebuild(d, null, null);
      if (r.errors.length || !r.body?.bodies?.length) throw new Error(JSON.stringify(r.errors));
      const m = await a.kernel.request('measure', { refs: r.body.bodies.map((b) => ({ kind: 'body', id: b.id })) });
      const v = m.items.reduce((sum, b) => sum + (b.volume || 0), 0);
      if (Math.abs(v - expected) > expected * 1e-5) throw new Error(`Expected volume ${expected}, got ${v}`);
    };
    await volume(Math.PI * 91 * 10);
    f.profiles = [disk]; await volume(Math.PI * 9 * 10);
    f.profiles = [ring, disk]; await volume(Math.PI * 100 * 10);
    const cut = M.createFeature(d, 'extrude', { profiles: [disk], op: 'cut', depth: 10 }); d.features.push(cut);
    await volume(Math.PI * 91 * 10); d.features.pop();
    const second = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.addCircle(second, S.addPoint(second, 60, 0), 2); d.features.splice(1, 0, second);
    f.profiles = [disk, second.id]; await volume(Math.PI * 13 * 10);
    if (!M.referencesOf(d, f).has(second.id) || !M.referencesOf(d, f).has(sk.id)) return { ok: false, detail: 'Selected sketch dependencies were lost' };
    const line = S.addLine(second, S.addPoint(second, 80, 0), S.addPoint(second, 100, 0)); second.rev = M.newRev();
    f.profiles = [LR.chainRef(second, second.id, line)]; f.thin = true; f.thinT = 2; f.thinDir = 'mid';
    await volume(400); f.thin = false;
    f.profiles = []; let r = await a.kernel.rebuild(d, null, null);
    if (!r.errors.some(([id, message]) => id === f.id && message.includes('Select'))) return { ok: false, detail: 'Empty selection silently extruded a whole sketch' };
    second.plane = { ref: 'front' }; second.rev = M.newRev(); f.profiles = [disk, second.id];
    r = await a.kernel.rebuild(d, null, null);
    if (!r.errors.some(([id, message]) => id === f.id && message.includes('same plane'))) return { ok: false, detail: 'Noncoplanar profiles were accepted' };
    f.profiles = [ring]; sk.curves = sk.curves.filter((c) => c.id !== outer); sk.rev = M.newRev();
    r = await a.kernel.rebuild(d, null, null);
    if (!r.errors.some(([id, message]) => id === f.id && message.includes('deleted'))) return { ok: false, detail: 'Deleted boundary silently selected another profile' };
    delete f.profiles; f.sketch = sk.id; await volume(Math.PI * 34 * 10);
    return { ok: true, detail: 'Selected annulus and hole disk, adjacent regions union, cut, thin open contour, multiple coplanar sketches, dependencies, empty/noncoplanar/deleted references and legacy whole sketches' };
  },

  async 'extrude-canvas-selection'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const d = M.newDoc(), source = M.createFeature(d, 'sketch', { plane: { ref: 'top' }, visible: false });
    S.addCircle(source, 'O', 10); S.addCircle(source, S.addPoint(source, 40, 0), 5); d.features.push(source);
    await a.setDoc(d); a.startFeature('extrude'); await a.rebuild();
    const f = a.pm.feature;
    if (f.profiles.length || !document.querySelector('[data-loft-slot="profiles"]')) return { ok: false, detail: 'Multi-profile sketch was silently selected in full' };
    a.viewport.setStandardView('top', false); a.viewport.camera.zoom = 2; a.viewport.camera.updateProjectionMatrix(); a.viewport.camera.updateMatrixWorld(true);
    const v = viewEvents(), frame = a.result.sketches.get(source.id).frame;
    const pick = async (x, y) => { await v.click(...v.toScreen(frame.o.clone().addScaledVector(frame.u, x).addScaledVector(frame.v, y))); await a.rebuild(); };
    await pick(1, 1);
    if (f.profiles.length !== 1 || f.profiles[0].kind !== 'sketchContour' || a.result.errors.size || !a.result.preview) return { ok: false, detail: `Region pick failed: ${JSON.stringify(f.profiles)} ${JSON.stringify([...a.result.errors])}` };
    await pick(40, 1);
    if (f.profiles.length !== 2 || document.querySelectorAll('[data-loft-label]').length !== 2) return { ok: false, detail: 'Multiple regions or highlights missing' };
    await pick(40, 1);
    if (f.profiles.length !== 1) return { ok: false, detail: 'Clicking a selected region did not remove it' };
    a.pmPick('sketch', source.id); await a.rebuild();
    if (f.profiles.length !== 1 || f.profiles[0] !== source.id) return { ok: false, detail: 'Tree sketch selection did not select all profiles' };
    await pick(1, 1);
    if (f.profiles.length !== 1 || typeof f.profiles[0] === 'string') return { ok: false, detail: 'Canvas selection did not replace the whole-sketch selection' };
    const end = [...document.querySelectorAll('#pm select')].find((s) => [...s.options].some((o) => o.value === 'upToVertex'));
    end.value = 'upToVertex'; end.dispatchEvent(new Event('change'));
    if (a.pickMode() !== 'vertex') return { ok: false, detail: 'Profile picking blocked the end reference' };
    f.end = 'blind'; a.preview(true); await a.rebuild();
    await a.okPM();
    a.undo(); await a.rebuild(); if (a.doc.features.some((q) => q.id === f.id)) return { ok: false, detail: 'Created extrusion could not be undone' };
    a.redo(); await a.rebuild();
    const restored = a.doc.features.find((q) => q.id === f.id);
    if (!restored?.profiles[0]?.region) return { ok: false, detail: 'Redo lost selected region' };
    a.editFeature(f.id); await a.rebuild(); a.pm.feature.profiles.length = 0; a.cancelPM(); await a.rebuild();
    if (!a.doc.features.find((q) => q.id === f.id)?.profiles.length || source.visible !== false) return { ok: false, detail: 'Cancel or source visibility changed' };
    return { ok: true, detail: 'Canvas regions, hidden source visibility, toggle selection, whole sketch from tree, end references, preview, accept/cancel and undo/redo' };
  },

  async 'loft-contour-references'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), LR = await import('/js/loftrefs.js');
    const build = (hole = false) => {
      const d = M.newDoc(), plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 30 }); d.features.push(plane);
      const profiles = [], sources = [];
      for (const ref of ['top', plane.id]) {
        const sk = M.createFeature(d, 'sketch', { plane: { ref } });
        const outer = S.addCircle(sk, 'O', 10); if (hole) S.addCircle(sk, 'O', 3);
        S.addCircle(sk, S.addPoint(sk, 50, 0), 5);
        d.features.push(sk); sources.push({ sk, outer });
        profiles.push(LR.regionRef(sk.id, S.profileRegions(sk, true).find((r) => r.outer.segs.some((g) => g.sourceCurve === outer))));
      }
      const loft = M.createFeature(d, 'loft', { profiles }); d.features.push(loft);
      return { d, loft, sources };
    };
    const volume = async (r) => {
      const body = r.body?.bodies?.[0]; if (!body || r.errors.length) return null;
      const measured = await a.kernel.request('measure', { refs: [{ kind: 'body', id: body.id }] });
      return measured.items?.[0]?.volume;
    };
    for (const hole of [false, true]) {
      const { d, loft, sources } = build(hole);
      let r = await a.kernel.rebuild(d, null, null), vol = await volume(r), expected = Math.PI * (100 - (hole ? 9 : 0)) * 30;
      if (vol == null || Math.abs(vol - expected) > expected * 1e-5) return { ok: false, detail: `Selected region (hole=${hole}) failed: volume=${vol}, ${JSON.stringify(r.errors)}` };
      if (hole) {
        const inner = LR.selectableRegions(sources[0].sk).find((r) => r.outer.segs[0].r === 3);
        if (!inner || inner.holes.length || LR.resolveContour(sources[0].sk, LR.regionRef(sources[0].sk.id, inner)).region.outer.segs[0].r !== 3) return { ok: false, detail: 'The region inside a hole could not be selected independently' };
      }
      if (sources.some(({ sk }) => !M.referencesOf(d, loft).has(sk.id) || !M.sketchesUsedBy(loft).includes(sk.id))) return { ok: false, detail: 'Contour source omitted from dependency/absorption tracking' };
      for (const { sk, outer } of sources) { S.getCurve(sk, outer).r = 12; sk.name += ' renamed'; sk.rev = M.newRev(); }
      r = await a.kernel.rebuild(JSON.parse(JSON.stringify(d)), null, null); vol = await volume(r); expected = Math.PI * (144 - (hole ? 9 : 0)) * 30;
      if (vol == null || Math.abs(vol - expected) > expected * 1e-5) return { ok: false, detail: 'Rename, source dimensions or serialization lost the selected region' };
      sources[0].sk.curves = sources[0].sk.curves.filter((c) => c.id !== sources[0].outer); sources[0].sk.rev = M.newRev();
      r = await a.kernel.rebuild(d, null, null);
      if (!r.errors.some(([id, message]) => id === loft.id && message.includes('deleted'))) return { ok: false, detail: 'Deleted boundary silently selected another contour' };
    }
    // An explicitly selected open contour is valid for a surface loft, alongside unrelated geometry.
    const d = M.newDoc(), plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'front' }], offset: 30 }); d.features.push(plane);
    const refs = [];
    for (const ref of ['front', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref } }), line = S.addLine(sk, S.addPoint(sk, 0, 0), S.addPoint(sk, 20, 10));
      S.addLine(sk, S.addPoint(sk, 100, 0), S.addPoint(sk, 100, 10)); d.features.push(sk); refs.push(LR.chainRef(sk, sk.id, line));
    }
    d.features.push(M.createFeature(d, 'surfLoft', { profiles: refs }));
    const r = await a.kernel.rebuild(d, null, null);
    if (r.errors.length || !r.body?.bodies?.some((b) => b.kind === 'surface')) return { ok: false, detail: `Open selected contours failed to loft: ${JSON.stringify(r.errors)}` };
    return { ok: true, detail: 'Regions from multi-profile sketches, holes and exact volume, stable IDs after source edits/rename/reopen, dependency tracking, missing-boundary diagnostics and open surface contours' };
  },

  async 'loft-selected-guides'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), LR = await import('/js/loftrefs.js');
    const d = M.newDoc(), plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 }); d.features.push(plane);
    const profiles = [];
    for (const ref of ['top', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref } });
      const rect = S.buildRect(sk, S.addPoint(sk, -20, -20), S.addPoint(sk, 20, 20));
      S.addCircle(sk, S.addPoint(sk, 80, 0), 5); d.features.push(sk);
      profiles.push(LR.chainRef(sk, sk.id, rect.lines[0]));
    }
    const rails = M.createFeature(d, 'sketch', { plane: { ref: 'front' }, name: 'Both rails' }), guides = [];
    for (const sign of [1, -1]) {
      const centre = S.addPoint(rails, -32.5 * sign, 50), start = S.addPoint(rails, 20 * sign, sign > 0 ? 0 : 100), end = S.addPoint(rails, 20 * sign, sign > 0 ? 100 : 0);
      const arc = S.addArc(rails, centre, start, end, sign > 0);
      guides.push(LR.chainRef(rails, rails.id, arc, true, true));
    }
    S.addLine(rails, S.addPoint(rails, 90, 0), S.addPoint(rails, 90, 100)); d.features.push(rails);
    const loft = M.createFeature(d, 'loft', { profiles, guides }); d.features.push(loft);
    const r = await a.kernel.rebuild(d, null, null);
    if (r.errors.length || !r.body?.bodies?.length || guides.some((ref) => ref.curves.length !== 1) || !M.referencesOf(d, loft).has(rails.id)) return { ok: false, detail: `Selected rails from one sketch failed: ${JSON.stringify(r.errors)}` };
    const body = r.body.bodies[0], measured = await a.kernel.request('measure', { refs: [{ kind: 'body', id: body.id }] });
    if (!(measured.items?.[0]?.volume > 160000)) return { ok: false, detail: 'Selected bulged guides did not shape the loft' };
    const baseline = JSON.parse(JSON.stringify(d)); baseline.features.at(-1).guides = []; const plain = await a.kernel.rebuild(baseline, null, null);
    const plainBody = plain.body?.bodies?.[0], info = plainBody && await a.kernel.request('measure', { refs: [{ kind: 'body', id: plainBody.id }] });
    if (plain.errors.length || Math.abs(info.items?.[0]?.volume - 160000) > 1) return { ok: false, detail: 'Removing selected rails did not restore the straight loft' };
    return { ok: true, detail: 'Two rails in one multi-curve sketch, construction rail selection, unrelated geometry excluded, dependencies and measured deformation' };
  },

  // Transition / Reducer on a 3D sketch's line (300 square to Ø200, 400 high, in 2 parts): upright, the same part as
  // from a sketch line on the Front plane (X the model's X: the same volume); tilted 30°, the same volume again; the
  // panel lists the 3D sketch, and clicking it in the tree picks it
  async 'transition-3d-sketch-axis'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const vol = async () => (await Promise.all(a.result.bodies.map(async (b) => (await a.kernel.request('measure', { refs: [{ kind: 'body', id: b.id }] })).items[0].volume))).reduce((x, y) => x + y, 0);
    const line2d = (d) => { const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); S.addLine(sk, S.addPoint(sk, 0, 0), S.addPoint(sk, 0, 400)); d.features.push(sk); return sk; };
    const line3d = (q) => (d) => {
      const s3 = M.createFeature(d, 'sketch3d');
      s3.pts = [{ id: 'p1', x: 0, y: 0, z: 0 }, { id: 'p2', x: q[0], y: q[1], z: q[2] }]; s3.segs = [{ id: 's1', a: 'p1', b: 'p2' }]; s3.nextId = 3;
      d.features.push(s3); return s3;
    };
    const build = async (make) => {
      const d = M.newDoc(), ax = make(d), f = M.createFeature(d, 'smTransition', { sketch: ax.id });
      d.features.push(f);
      await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild();
      return { errors: [...a.result.errors].map((e) => e[1]), n: a.result.bodies.length, v: await vol(), f, ax };
    };
    const flat = await build(line2d), up = await build(line3d([0, 400, 0])), c = Math.cos(Math.PI / 6), sn = Math.sin(Math.PI / 6);
    const tilt = await build(line3d([0, 400 * c, 400 * sn]));
    const bad = [], close = (x, y) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(y));
    for (const [name, r] of [['sketch line', flat], ['3D sketch, upright', up], ['3D sketch, tilted', tilt]]) if (r.errors.length || r.n !== 2 || !(r.v > 0)) bad.push(`${name}: ${r.n} bodies, ${r.errors.join('; ')}`);
    if (!bad.length && !(close(up.v, flat.v) && close(tilt.v, flat.v))) bad.push(`volumes ${flat.v}, ${up.v}, ${tilt.v}`);
    // (the panel: the 3D sketch in the axis list; a click on it in the tree picks it)
    a.editFeature(tilt.f.id);
    const opts = [...document.querySelectorAll('#pm select')].flatMap((x) => [...x.options].map((o) => o.value));
    if (!opts.includes(tilt.ax.id)) bad.push('the 3D sketch is not in the panel');
    a.pm.feature.sketch = null;
    if (!a.pmPick('helix', tilt.ax.id) || a.pm.feature.sketch !== tilt.ax.id) bad.push('a click in the tree did not pick the 3D sketch');
    a.cancelPM();
    return { ok: !bad.length, detail: bad.length ? bad.join('; ') : `2 parts each way, ${+flat.v.toFixed(1)} mm³ from a sketch line, a 3D sketch's upright line and one tilted 30°; listed and picked in the panel` };
  },

  // Transition on one line of a sketch or 3D sketch with several: a 3D sketch route (up 400, across 300, out 300) and a
  // 2D sketch with two lines. Without a line picked: refused, saying so; with its line picked: the same part as from a
  // sketch of just that line. In the app, Transition started with only the route there opens its panel (no new sketch),
  // a click on the route's upright line picks it (drawn orange), the panel lists the lines, and ✔ adds it
  async 'transition-axis-line-pick'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),{Vector3}=await import('three'),bad=[];
    const vol=async()=>(await Promise.all(a.result.bodies.map(async(b)=>(await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]})).items[0].volume))).reduce((x,y)=>x+y,0);
    const route=(d)=>{const s3=M.createFeature(d,'sketch3d');s3.pts=[[0,0,0],[0,400,0],[300,400,0],[300,400,300]].map(([x,y,z],i)=>({id:'p'+(i+1),x,y,z}));s3.segs=[1,2,3].map(i=>({id:'s'+i,a:'p'+i,b:'p'+(i+1)}));s3.nextId=8;d.features.push(s3);return s3;};
    const two=(d)=>{const sk=M.createFeature(d,'sketch',{plane:{ref:'front'}});S.addLine(sk,S.addPoint(sk,100,0),S.addPoint(sk,100,300));S.addLine(sk,S.addPoint(sk,0,0),S.addPoint(sk,0,400));d.features.push(sk);return sk;};
    const one=(d)=>{const sk=M.createFeature(d,'sketch',{plane:{ref:'front'}});S.addLine(sk,S.addPoint(sk,0,0),S.addPoint(sk,0,400));d.features.push(sk);return sk;};
    const build=async(make,line)=>{const d=M.newDoc(),ax=make(d),f=M.createFeature(d,'smTransition',{sketch:ax.id,line:line?line(ax):null});d.features.push(f);await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();return {errors:[...a.result.errors].map(e=>e[1]),v:a.result.bodies.length?await vol():0,f,ax};};
    const want=await build(one);
    const none3=await build(route),pick3=await build(route,()=>'s1');
    const none2=await build(two),pick2=await build(two,(sk)=>sk.curves[1].id);
    const close=(x,y)=>Math.abs(x-y)<=1e-6*Math.max(1,Math.abs(y));
    if(want.errors.length||!(want.v>0))bad.push(`one line: ${want.errors}`);
    if(!none3.errors.some(e=>/has 3 lines: click the one for the axis/.test(e)))bad.push(`route, none picked: ${none3.errors}`);
    if(!none2.errors.some(e=>/has 2 lines/.test(e)))bad.push(`two lines, none picked: ${none2.errors}`);
    if(pick3.errors.length||!close(pick3.v,want.v))bad.push(`route, its upright line: ${pick3.errors} ${pick3.v} (want ${want.v})`);
    if(pick2.errors.length||!close(pick2.v,want.v))bad.push(`two lines, the 400 one: ${pick2.errors} ${pick2.v}`);
    // in the app: only the route there
    const d=M.newDoc(),r3=route(d);await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();
    a.startFeature('smTransition');await wait(150);
    if(a.mode==='sketch'||a.pm?.feature?.type!=='smTransition')bad.push(`started: mode ${a.mode}, panel ${a.pm?.feature?.type}`);
    else{
      const vp=a.viewport,rc=vp.canvas.getBoundingClientRect(),q=vp.project(new Vector3(0,200,0));
      a.handleClick({clientX:rc.left+q.x,clientY:rc.top+q.y,button:0,ctrlKey:false,shiftKey:false,altKey:false,preventDefault(){},stopPropagation(){}});await wait(50);
      const f=a.pm.feature;
      if(f.sketch!==r3.id||f.line!=='s1')bad.push(`the click picked ${f.sketch} / ${f.line}`);
      const opts=[...document.querySelectorAll('#pm select')].flatMap(x=>[...x.options].map(o=>o.value));
      if(!['s1','s2','s3'].every(x=>opts.includes(x)))bad.push('the panel does not list the lines');
      await a.okPM();await wait(50);
      if(a.pm||!a.doc.features.some(x=>x.type==='smTransition'&&x.line==='s1')||a.result.errors.size)bad.push(`✔: panel ${a.pm?.kind}, errors ${JSON.stringify([...a.result.errors])}`);
      closeModals();
    }
    // from inside the 3D sketch with its second line selected: that line
    {
      const d2=M.newDoc(),r=route(d2);await a.newDocument?.();closeModals();await a.setDoc(d2);await a.rebuild();
      a.editSketch3D(r.id);await wait(80);a.sketch3d.sel=new Set(['s2']);
      a.startFeature('smTransition');await wait(150);
      if(a.pm?.feature?.sketch!==r.id||a.pm.feature.line!=='s2')bad.push(`from the 3D sketch: ${a.pm?.feature?.sketch} / ${a.pm?.feature?.line}`);
      a.cancelPM();
    }
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`none picked: refused, saying so; picked: the same ${+want.v.toFixed(1)} mm³ from a 3D route and a two-line sketch; in the app a click on the route's line picked it and ✔ added it; a line selected in the 3D sketch taken`};
  },

  async 'print-printer-list'() {
    // the Print Profile dialog's printers: chosen on a starting profile, a copy of it with that printer's bed, used by
    // the part; another chosen on the copy changes its bed, a size from listings (not the maker's page: the X1C) says
    // so; a bed size typed clears the printer
    const a=window.app,P3=await import('/js/print3d.js'),prefs=a.ui.prefs,before=JSON.stringify(prefs.printProfiles||[]),bad=[];
    await a.newDocument?.();closeModals();
    if(P3.PRINTERS.length<18||!P3.PRINTERS.every(x=>x.bed.length===3&&x.bed.every(v=>v>=100&&v<=400))||!P3.PRINTERS.some(x=>/^Prusa/.test(x.name))||!P3.PRINTERS.some(x=>/^Bambu Lab/.test(x.name)))bad.push('the list');
    a.ui.showPrintProfiles();await wait(50);
    const pick=v=>{const s=document.querySelector('[data-print-printer]');s.value=v;s.dispatchEvent(new Event('change'));};
    pick('Prusa CORE One');await wait(50);
    let p=a.printProfile();
    if(p.name!=='PLA, Prusa CORE One'||p.bed.join()!=='250,220,270'||p.printer!=='Prusa CORE One')bad.push(`after CORE One: ${JSON.stringify(p)}`);
    if(document.querySelector('[data-print-printer-check]'))bad.push('a checked size flagged');
    pick('Bambu Lab X1C');await wait(50);p=a.printProfile();
    if(p.name!=='PLA, Prusa CORE One'||p.bed.join()!=='256,256,256')bad.push(`after X1C: ${JSON.stringify(p)}`);
    if(!document.querySelector('[data-print-printer-check]'))bad.push('a size from listings not flagged');
    const x=document.querySelector('[data-print-field="bedX"]');x.value='240';x.dispatchEvent(new Event('change'));await wait(50);p=a.printProfile();
    if(p.bed.join()!=='240,256,256'||p.printer)bad.push(`after typing: ${JSON.stringify(p)}`);
    closeModals();prefs.printProfiles=JSON.parse(before);a.ui.savePrefs();delete a.doc.print;
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${P3.PRINTERS.length} printers; a copy of PLA made for the Prusa CORE One (250 × 220 × 270), changed to the Bambu Lab X1C (flagged: from listings), a bed size typed clears the printer`};
  },

  // Transition flanges (tests/transition-flange-cases.js): flat rings at the ends with bolt holes, each against its
  // volume by hand; and the panel's Flanges group shows the hole settings for the kind of end flanged
  async 'transition-flanges'() {
    const {run}=await import('/tests/transition-flange-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:JSON.stringify(native.results.filter(x=>!x.ok))};
    const a=window.app,d=M.newDoc(),S=await import('/js/sketchmodel.js'),s=M.createFeature(d,'sketch',{plane:{ref:'front'}});S.addLine(s,S.addPoint(s,0,0),S.addPoint(s,0,300));
    const f=M.createFeature(d,'smTransition',{sketch:s.id,bShape:'square',bSize:400,tShape:'round',tD:200,parts:4});d.features.push(s,f);
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);a.editFeature(f.id);await wait(80);
    const bad=[],text=()=>document.querySelector('#pm')?.textContent||'';
    const seen=()=>{const t=text();return {w:t.includes('Width (out from the opening)'),holes:t.includes('Bolt holes on a round flange'),pitch:t.includes('holes at most this far apart')};};
    let v=seen();if(v.w||v.holes||v.pitch)bad.push(`no flange, yet shown: ${JSON.stringify(v)}`);
    f.flangeBot=true;a.ui.renderPM();await wait(30);v=seen();if(!v.w||v.holes||!v.pitch)bad.push(`square flange: ${JSON.stringify(v)}`);
    f.flangeTop=true;a.ui.renderPM();await wait(30);v=seen();if(!v.w||!v.holes||!v.pitch)bad.push(`both: ${JSON.stringify(v)}`);
    a.cancelPM?.();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${native.results.length} kernel cases by hand; the panel shows the hole settings for the ends flanged`};
  },

  // End Flange (tests/end-flange-cases.js): a flat ring on the end of a part (round pipe butt and slipped on, square
  // duct, a spigot in pieces), each against its volume by hand; the panel shows the clearance only when slipped on
  async 'end-flange'() {
    const {run}=await import('/tests/end-flange-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:JSON.stringify(native.results.filter(x=>!x.ok))};
    const a=window.app,d=M.newDoc(),S=await import('/js/sketchmodel.js'),s=M.createFeature(d,'sketch',{plane:{ref:'front'}});
    S.addCircle(s,S.addPoint(s,0,0),152);S.addCircle(s,S.addPoint(s,0,0),150);
    const f=M.createFeature(d,'smEndFlange',{faces:[{p:[151,0,200],n:[0,0,1]}]});d.features.push(s,M.createFeature(d,'extrude',{sketch:s.id,depth:200}),f);
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);
    const bad=[];if(a.result.errors.size)bad.push('errors: '+[...a.result.errors.values()].join('; '));
    if((a.result.bodies||[]).length!==2)bad.push(`${(a.result.bodies||[]).length} bodies, not the pipe and the flange`);
    a.editFeature(f.id);await wait(80);
    const text=()=>document.querySelector('#pm')?.textContent||'';
    if(text().includes('Clearance round the part'))bad.push('clearance shown for a butt flange');
    f.flMount='socket';a.ui.renderPM();await wait(30);
    if(!text().includes('Clearance round the part'))bad.push('no clearance for a slipped-on flange');
    a.cancelPM?.();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${native.results.length} kernel cases by hand; the pipe and its flange; the panel`};
  },

  // What a hands-on run with a multibody part and an assembly found: a pin moved into a plate's hole with mates
  // (Move/Copy Body) follows the hole when the hole moves, mated to its edge or to its wall; a hole being edited
  // shows its place measured on the model before it (not on the pin later put in it); a new Move/Copy Body says what
  // to pick, not an error; two flat faces made Coincident keep the body the right way up; the face menu has
  // Move/Copy Body; a part's highlighted faces are not left over an assembly's tab
  async 'multibody-mates-hands-on'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    const d=M.newDoc(),s1=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[0,0],[100,0],[100,60],[0,60]].map(([u,v])=>S.addPoint(s1,u,v));q.forEach((p,i)=>S.addLine(s1,p,q[(i+1)%4]));
    const plate=M.createFeature(d,'extrude',{sketch:s1.id,depth:10}),hole=M.createFeature(d,'hole',{holeType:'simple',size:'custom',diameter:20,end:'through',faces:[{p:[50,10,-30],n:[0,1,0]}]});
    const s2=M.createFeature(d,'sketch',{plane:{ref:'top'}});S.addCircle(s2,S.addPoint(s2,-50,-50),10);
    const pin=M.createFeature(d,'extrude',{sketch:s2.id,depth:40,merge:false});
    d.features.push(s1,plate,hole,s2,pin);
    await a.newDocument?.();closeModals();await a.setDoc(d);await done();
    // (a new Move/Copy Body: what to pick, not an error)
    a.startFeature('moveBody');await done();
    const st=document.querySelector('#pm .pm-status');
    if(!st||st.classList.contains('err')||/error/.test(document.querySelector('#status-rebuild').textContent))bad.push(`new Move Body shown as an error: ${st?.className} / ${document.querySelector('#status-rebuild').textContent}`);
    // (mates: the pin's wall concentric with the hole's top edge; its top face on the plate's top: picked as in the
    // view, so it keeps the right way up)
    const mb=a.pm.feature;mb.bodies=[pin.id];mb.mode='mates';
    mb.mates=[{type:'concentric',a:{kind:'face',p:[-40,20,50]},b:{kind:'edge',p:[50,10,-40]},value:10,flip:false},{type:'coincident',a:null,b:null,value:10,flip:false}];
    a.pm.mateSlot={i:1,which:'a'};a.pmPickMate({kind:'face',p:[-50,40,50],n:[0,1,0]});a.pmPickMate({kind:'face',p:[20,10,-10],n:[0,1,0]});
    if(mb.mates[1].flip!==true)bad.push('two upward faces made Coincident would turn the pin over');
    await a.okPM();await done();
    const pinAt=(cx,cz)=>{const P=a.viewport.edgeList.flatMap(e=>e.pts).filter(p=>Math.abs(Math.hypot(p.x-cx,p.z-cz)-10)<0.01);return P.length?[Math.min(...P.map(p=>p.y)),Math.max(...P.map(p=>p.y))]:null;};
    let y=pinAt(50,-30);
    if(a.result.errors.size||!y||Math.abs(y[0]+30)>1e-6||Math.abs(y[1]-10)>1e-6)bad.push(`pin not in the hole: ${y} ${[...a.result.errors.values()]}`);
    // (the hole moved: the pin with it)
    const H=()=>M.findFeature(a.doc,hole.id),MB=()=>M.findFeature(a.doc,mb.id);
    H().faces[0].p=[25,10,-30];a.commit();await a.rebuild();await done();
    y=pinAt(25,-30);
    if(a.result.errors.size||!y)bad.push(`pin did not follow the hole (edge mate): ${[...a.result.errors.values()]}`);
    // (mated to the hole's wall instead, and the hole moved again)
    MB().mates[0].b={kind:'face',p:[35,5,-30]};a.commit();await a.rebuild();await done();
    H().faces[0].p=[70,10,-25];a.commit();await a.rebuild();await done();
    y=pinAt(70,-25);
    if(a.result.errors.size||!y)bad.push(`pin did not follow the hole (wall mate): ${[...a.result.errors.values()]}`);
    // (the hole edited: its place measured on the plate before it, though the pin now sits in it)
    a.editFeature(hole.id);await done();await until(()=>document.querySelector('[data-hole-pos] input')?.value==='70',5000,50);
    const pos=[...document.querySelectorAll('[data-hole-pos] input')].map(i=>i.value);
    if(pos.join()!=='70,25')bad.push(`edited hole shows ${pos}`);
    a.cancelPM();await done();
    // (the face menu: Move/Copy Body)
    a.viewport.setStandardView('iso',false);a.viewport.fitAll?.();await wait(80);
    const sp=a.viewport.project(new (a.viewport.camera.position.constructor)(5,5,-0.001)),r=a.viewport.canvas.getBoundingClientRect();
    a.viewportMenu({clientX:r.left+sp.x,clientY:r.top+sp.y,button:2,type:'contextmenu',preventDefault(){},stopPropagation(){}});await wait(80);
    if(!/Move\/Copy Body/.test(document.querySelector('#ctxmenu')?.textContent||''))bad.push('no Move/Copy Body in the face menu');
    a.ui.closeContext();
    // (a feature selected, then an assembly's tab: its highlighted faces gone)
    // (waited for: on a slow machine the highlight comes after more than a moment)
    a.select({kind:'feature',id:plate.id});await until(()=>Object.keys(a.viewport._faceSets||{}).length,3000,40);
    const had=Object.keys(a.viewport._faceSets||{}).length;
    const ed={attach(){},detach(){},doc:{},name:'x'};try{a.enterDrawing(ed);}catch{}
    const left=Object.keys(a.viewport._faceSets||{}).length;
    try{a.exitDrawing();}catch{}
    if(!had||left)bad.push(`highlighted faces: ${had} before, ${left} left over the assembly`);
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'pin follows the hole (edge and wall mates), edited hole place, no error while picking, right way up, face menu, no leftover highlight'};
  },

  // The suggested fixes: a reference found again as the nearest of look-alikes is marked for checking (and accepted);
  // too close to call, it fails rather than taking the wrong one; a curved face (a countersink's cone) found again
  // when it moves; sizes typed for arcs, ellipses, slots and a polygon's sides; the undo history inside a sketch; a
  // drawing view with no clear spot offered the largest scale that gives it one
  async 'suggested-fixes'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),D=await import('/js/drawing.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    const plate=(holeProps)=>{const d=M.newDoc(),s1=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[0,0],[100,0],[100,60],[0,60]].map(([u,v])=>S.addPoint(s1,u,v));q.forEach((p,i)=>S.addLine(s1,p,q[(i+1)%4]));
      const hole=M.createFeature(d,'hole',{end:'through',...holeProps}),s2=M.createFeature(d,'sketch',{plane:{ref:'top'}});S.addCircle(s2,S.addPoint(s2,-50,-50),holeProps.pin);delete hole.pin;
      const pin=M.createFeature(d,'extrude',{sketch:s2.id,depth:40,merge:false});d.features.push(s1,M.createFeature(d,'extrude',{sketch:s1.id,depth:10}),hole,s2,pin);return {d,hole,pin};};
    const mate=async(pin,a0,b0)=>{a.startFeature('moveBody');await done();const mb=a.pm.feature;mb.bodies=[pin.id];mb.mode='mates';mb.mates=[{type:'concentric',a:a0,b:b0,value:10,flip:false}];await a.okPM();await done();return mb;};
    // (two holes the same size: the pin's wall mated to the first one's; the first one moved nearer the edge)
    {
      const {d,hole,pin}=plate({holeType:'simple',size:'custom',diameter:20,faces:[{p:[30,10,-30],n:[0,1,0]},{p:[70,10,-30],n:[0,1,0]}],pin:10});
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      const mb=await mate(pin,{kind:'face',p:[-40,20,50]},{kind:'face',p:[20,5,-30]});
      const H=()=>M.findFeature(a.doc,hole.id),MB=()=>M.findFeature(a.doc,mb.id);
      const pinAt=(cx)=>a.viewport.edgeList.flatMap(e=>e.pts).some(p=>Math.abs(Math.hypot(p.x-cx,p.z+30)-10)<0.01&&p.y>10.5);
      if(!MB().mates[0].b.sf)bad.push('the hole wall the pin is mated to: what it is not kept');
      H().faces[0].p=[12,10,-30];a.commit();await a.rebuild();await done();
      if(a.result.errors.size||!pinAt(12)||pinAt(70))bad.push(`the pin did not follow its hole past the other: ${[...a.result.errors.values()]}`);
      if(M.guessedRefs(MB()).length!==1||!document.querySelector(`[data-fid="${mb.id}"] .twarn`))bad.push(`not marked for checking: ${M.guessedRefs(MB()).length}`);
      if(!a.ui.featureMenu(MB()).some(x=>x.label==='Accept Found References'))bad.push('no Accept Found References');
      a.acceptFoundRefs(mb.id);await done();
      if(M.guessedRefs(MB()).length||document.querySelector(`[data-fid="${mb.id}"] .twarn`))bad.push('still marked after Accept');
      await a.rebuild();await done();
      if(M.guessedRefs(MB()).length)bad.push('marked again after a rebuild');
      // (edited and accepted with ✔: no longer marked either)
      H().faces[0].p=[28,10,-30];a.commit();await a.rebuild();await done();
      a.editFeature(mb.id);await done();
      if(!document.querySelector('[data-pm-guessed]'))bad.push('the panel does not say a reference was guessed');
      await a.okPM();await done();await a.rebuild();await done();
      if(M.guessedRefs(MB()).length)bad.push('still marked after ✔');
      // (moved past the other hole, so it is nearer the old place: not found, rather than the wrong hole)
      H().faces[0].p=[88,10,-30];a.commit();await a.rebuild();await done();
      if(!a.result.errors.get(mb.id))bad.push('too close to call, yet a hole was taken');
    }
    // (a countersink's cone: the pin mated to it follows the hole)
    {
      const {d,hole,pin}=plate({holeType:'csink',size:'M10',faces:[{p:[50,10,-30],n:[0,1,0]}],pin:5});
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      const mb=await mate(pin,{kind:'face',p:[-45,20,50]},{kind:'face',p:[59.35,8,-30]});
      if(M.findFeature(a.doc,mb.id).mates[0].b.sf?.t!=='CONE')bad.push('the cone is not kept as a cone');
      M.findFeature(a.doc,hole.id).faces[0].p=[20,10,-30];a.commit();await a.rebuild();await done();
      const P=a.viewport.edgeList.flatMap(e=>e.pts).filter(p=>p.y>12),x=P.length?(Math.min(...P.map(p=>p.x))+Math.max(...P.map(p=>p.x)))/2:null;
      if(a.result.errors.size||Math.abs(x-20)>1e-6)bad.push(`the pin did not follow the countersink: ${x} ${[...a.result.errors.values()]}`);
    }
    // (sizes typed: an arc, an ellipse, a slot, a polygon's sides, a tangent arc, a 3 point arc's radius)
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await done();
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,cv=a.viewport.canvas.getBoundingClientRect(),cx=cv.left+cv.width/2,cy=cv.top+cv.height/2;
    const at=(dx,dy)=>({button:0,clientX:cx+dx,clientY:cy+dy,ctrlKey:false,shiftKey:false,metaKey:false});
    const key=(k,t=window)=>t.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
    const labels=()=>[...document.querySelectorAll('.sk-type .sk-type-row span')].map(s=>s.textContent).join();
    const type=async(vals)=>{const ins=[...document.querySelectorAll('.sk-type input')];vals.forEach((v,i)=>{ins[i].value=v;ins[i].dispatchEvent(new Event('input',{bubbles:true}));});key('Enter',ins[0]);await wait(30);};
    const dims=()=>sk.f.constraints.filter(k=>k.type==='dim').map(k=>k.kind+(k.axis?'/'+k.axis:'')+':'+k.value);
    const arcOf=(c)=>{const C=S.getPoint(sk.f,c.c),A=S.getPoint(sk.f,c.p1),B=S.getPoint(sk.f,c.p2);return {r:Math.hypot(A.x-C.x,A.y-C.y),sweep:(((Math.atan2(B.y-C.y,B.x-C.x)-Math.atan2(A.y-C.y,A.x-C.x))*180/Math.PI)%360+360)%360,C};};
    sk.setTool('arc');sk.pointerDown(at(-200,0));sk.pointerMove(at(-150,0));key('2');await wait(30);
    if(labels()!=='Radius,Sweep °')bad.push(`arc box: ${labels()}`);
    await type(['20','120']);
    const arc=sk.f.curves.find(c=>c.type==='arc'),g=arc&&arcOf(arc);
    if(!g||Math.abs(g.r-20)>1e-6||Math.abs(g.sweep-120)>1e-6)bad.push(`typed arc ${g?.r} ${g?.sweep}`);
    sk.setTool('ellipse');sk.pointerDown(at(0,0));sk.pointerMove(at(40,10));key('3');await wait(30);await type(['30','12']);
    const e=sk.f.curves.find(c=>c.type==='ellipse'),eg=e&&S.ellipseGeom(sk.f,e);
    if(!eg||Math.abs(eg.ra-30)>1e-6||Math.abs(eg.rb-12)>1e-6)bad.push(`typed ellipse ${eg?.ra} ${eg?.rb}`);
    sk.setTool('slot');sk.pointerDown(at(-100,120));sk.pointerMove(at(-50,100));key('5');await wait(30);
    if(labels()!=='Length,Width')bad.push(`slot box: ${labels()}`);
    await type(['50','16']);
    const slotArcs=sk.f.curves.filter(c=>c.type==='arc').slice(1).map(arcOf);
    if(slotArcs.length!==2||slotArcs.some(x=>Math.abs(x.r-8)>1e-6)||Math.abs(Math.hypot(slotArcs[0].C.x-slotArcs[1].C.x,slotArcs[0].C.y-slotArcs[1].C.y)-50)>1e-6)bad.push('typed slot not 50 long, 16 wide');
    sk.setTool('polygon');sk.pointerDown(at(150,-120));sk.pointerMove(at(180,-120));key('4');await wait(30);await type(['40','8']);
    if(sk.polySides!==8||sk.f.curves.filter(c=>c.type==='line'&&!c.construction).length!==10)bad.push(`typed polygon: ${sk.polySides} sides`);
    const want=['radius:20','radius/major:30','radius:12','distance:50','diameter:16','diameter:40'];
    if(dims().join()!==want.join())bad.push(`dimensions ${dims()}`);
    // (a tangent arc from a line's end: R 15, 90°)
    sk.setTool('line');sk.pointerDown(at(-250,-150));sk.pointerDown(at(-200,-150));sk.endDraw();
    const ln=sk.f.curves.filter(c=>c.type==='line').pop(),P0=S.getPoint(sk.f,ln.p2);
    sk.setTool('tarc');sk.draw={tool:'tarc',from:ln.p2,curve:ln.id,t:S.endTangent(sk.f,ln,ln.p2),p0:{x:P0.x,y:P0.y},p1:{x:P0.x+10,y:P0.y+5}};
    key('1');await wait(30);await type(['15','90']);
    const ta=arcOf(sk.f.curves.filter(c=>c.type==='arc').pop());
    if(Math.abs(ta.r-15)>1e-6||Math.abs(Math.min(ta.sweep,360-ta.sweep)-90)>1e-6)bad.push(`typed tangent arc ${ta.r} ${ta.sweep}`);
    // (a 3 point arc's radius; one too small refused in the box)
    sk.setTool('arc3');const A0={x:100,y:100,kind:'grid'},B0={x:140,y:100,kind:'grid'};
    sk.draw={tool:'arc3',stage:2,s0:A0,p0:A0,s1:B0,p1:B0,p2:{x:120,y:110},sweep:0};
    key('5');await wait(30);await type(['5']);
    if(!/at least half/.test(document.querySelector('.sk-type .merr')?.textContent||''))bad.push('a too small radius was not refused');
    key('Escape',document.querySelector('.sk-type input'));await wait(30);
    sk.draw={tool:'arc3',stage:2,s0:A0,p0:A0,s1:B0,p1:B0,p2:{x:120,y:110},sweep:0};
    key('2');await wait(30);await type(['25']);
    const a3=arcOf(sk.f.curves.filter(c=>c.type==='arc').pop());
    if(Math.abs(a3.r-25)>1e-6||a3.C.y>100)bad.push(`typed 3 point arc r ${a3.r}, centre y ${a3.C.y}`);
    sk.endDraw();
    // (the sketch's undo history: in words; one step per typed shape; back to just after the arc)
    const st=sk.steps(),steps=st.list.map((_,i)=>sk.describeStep(i));
    if(steps[1]!=='Added Arc with 1 dimension'||steps[0]!=='Opened')bad.push(`sketch steps ${steps.join(' | ')}`);
    a.ui.showUndoHistory(document.querySelector('#hud'));
    const rows=[...document.querySelectorAll('#ctxmenu [data-undo-step]')];
    if(rows.length!==st.list.length||!/^Undo history: /.test(document.querySelector('#ctxmenu .vis-h')?.textContent||''))bad.push(`${rows.length} rows in the sketch's undo list`);
    rows.find(r=>r.dataset.undoStep==='1')?.click();await wait(50);
    if(sk.f.curves.length!==1||sk.steps().idx!==1)bad.push(`the undo list did not go back to just after the arc: ${sk.f.curves.length} curves`);
    a.ui.showUndoHistory(document.querySelector('#hud'));document.querySelector('#ctxmenu [data-undo-step]')?.click();await wait(50);
    if(!sk.f.curves.some(c=>c.type==='ellipse'))bad.push('the undo list did not redo to the end');
    a.exitSketch(true);await done();
    // (a drawing view far too big for its sheet: the largest scale that gives it a clear spot, offered)
    {
      const d=M.newDoc(),s1=M.createFeature(d,'sketch',{plane:{ref:'front'}}),q=[[0,0],[100,0],[100,60],[0,60]].map(([u,v])=>S.addPoint(s1,u,v));q.forEach((p,i)=>S.addLine(s1,p,q[(i+1)%4]));
      d.features.push(s1,M.createFeature(d,'extrude',{sketch:s1.id,depth:20}));
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      const keep=a.ui.newDrawingSetup;
      a.ui.newDrawingSetup=async(o)=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A4L'),name:o.name,props:{},sheet:null,autoDim:false});
      try{await a.newDrawing(true);}finally{a.ui.newDrawingSetup=keep;}
      const ed=a.drawing,v=ed.doc.views.find(x=>x.type==='model');
      await until(()=>ed.geos.get(v.id),10000,50);
      v.scale=[5,1];ed.changed();await wait(300);ed.placeClear(v);await until(()=>document.querySelector('#modal-root .modal'),5000,50);
      const btns=[...document.querySelectorAll('#modal-root .modal button')];
      if(!btns.some(b=>b.textContent==='Scale the view down to 1 : 1')||!btns.some(b=>/larger sheet \(A1\)/.test(b.textContent)))bad.push(`offered ${btns.map(b=>b.textContent)}`);
      btns.find(b=>/Scale/.test(b.textContent))?.click();await wait(300);
      if(JSON.stringify(v.scale)!=='[1,1]'||!ed.clearSpot(v)||document.querySelector('#modal-root .modal'))bad.push(`after scaling down: ${JSON.stringify(v.scale)}`);
    }
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'guessed reference marked, accepted and refused when too close; cone found again; typed arc, ellipse, slot, polygon, tangent and 3 point arcs; sketch undo history; view offered a scale that fits'};
  },

  // What hands-on use of sheet metal, patterns and configurations, a bigger assembly and STEP found: a second hole
  // clicked on a face adds one (it took the first away); a blind hole follows a thicker plate (it was left buried)
  // and keeps its distance from the edge as a configuration changes the width; a flat pattern's DXF is named after
  // the part; a view placed clear of the other views' dimensions too; a bill of materials placed clear of the views;
  // a nut through two plates bolted together goes under both (it went between them); a body's own colour in the STEP
  async 'hands-on-round-3'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),D=await import('/js/drawing.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    const plateDoc=(w,h,t,faces,name='Plate')=>{const d=M.newDoc();d.name=name;const s=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
      const ex=M.createFeature(d,'extrude',{sketch:s.id,depth:t});d.features.push(s,ex);if(faces)d.features.push(M.createFeature(d,'hole',{holeType:'simple',size:'custom',diameter:11,end:'through',faces}));return {d,ex};};
    // (two holes clicked on one face; a click on one takes it away)
    {
      const {d}=plateDoc(200,120,10);
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      a.viewport.setStandardView('iso',false);a.viewport.fitAll?.();await wait(150);
      const V3=a.viewport.camera.position.constructor,r=a.viewport.canvas.getBoundingClientRect();
      const ev=(x,y,z)=>{const sp=a.viewport.project(new V3(x,y,z));return {clientX:r.left+sp.x,clientY:r.top+sp.y,button:0,shiftKey:false};};
      a.startFeature('hole');await done();
      a.handleClick(ev(-60,10,0));await done();a.handleClick(ev(60,10,0));await done();a.handleClick(ev(0,10,0));await done();
      const n3=a.pm.feature.faces.length;a.handleClick(ev(0,10,0));await done();
      if(n3!==3||a.pm.feature.faces.length!==2)bad.push(`holes clicked on one face: ${n3}, then ${a.pm.feature.faces.length} after a click on one`);
      a.cancelPM();await done();
    }
    // (a blind hole in a plate made thicker; 20 from the left edge, as the plate is made narrower)
    {
      const {d,ex}=plateDoc(100,60,10);
      const h=M.createFeature(d,'hole',{holeType:'simple',size:'custom',diameter:10,end:'blind',depth:6,faces:[{p:[-30,10,0],n:[0,1,0]}]});d.features.push(h);
      const sk=d.features[0];
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      const ys=()=>[...new Set(a.viewport.edgeList.flatMap(e=>e.pts).filter(p=>Math.abs(Math.hypot(p.x+30,p.z)-5)<0.01).map(p=>+p.y.toFixed(3)))].sort((x,y)=>x-y).join();
      M.findFeature(a.doc,ex.id).depth=20;a.commit();await a.rebuild();await done();
      if(ys()!=='14,20')bad.push(`blind hole after the plate was made thicker: at y ${ys()}`);
      // (the plate narrower: its left edge moves in by 20; the hole stays 20 from it)
      const sk2=M.findFeature(a.doc,sk.id);for(const p of sk2.points)if(p.x<0)p.x+=20;a.commit();await a.rebuild();await done();
      const xs=a.viewport.edgeList.flatMap(e=>e.pts).filter(p=>Math.abs(p.y-20)<1e-6&&Math.abs(p.z)<5.01&&p.x<0&&p.x>-29.9).map(p=>p.x);
      const cx=xs.length?(Math.min(...xs)+Math.max(...xs))/2:null;
      if(a.result.errors.size||Math.abs(cx+10)>1e-3)bad.push(`hole after the left edge moved in by 20: centre x ${cx} (left edge -30) ${[...a.result.errors.values()]}`);
    }
    // (a sheet metal part: its flat pattern named after the part, not the last feature)
    {
      const d=M.newDoc();d.name='Bracket';const s=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[-50,-30],[50,-30],[50,30],[-50,30]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
      d.features.push(s,M.createFeature(d,'smBase',{sketch:s.id}),M.createFeature(d,'hole',{holeType:'simple',size:'custom',diameter:8,end:'through',faces:[{p:[0,2,0],n:[0,1,0]}]}));
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      const b=a.result.bodies.find(x=>x.sheet);
      if(a.sheetPartName(b)!=='Bracket')bad.push(`flat pattern named ${a.sheetPartName(b)} (body ${b.name})`);
      a.updateBody(b.id,{name:'Side panel'});await done();
      if(a.sheetPartName(a.result.bodies.find(x=>x.sheet))!=='Side panel')bad.push('a named body: not its name on the flat pattern');
    }
    // (an assembly: two plates bolted together, legs under them)
    const top=plateDoc(400,240,10,[-150,-50,50,150].flatMap(x=>[-80,0,80].map(z=>({p:[x,10,z],n:[0,1,0]}))),'Clamp plate').d;
    const leg=plateDoc(40,40,300,null,'Leg');leg.d.bodies={[leg.ex.id]:{color:'#cc2222'}};
    a.newAssembly();await wait(300);closeModals();
    const asm=a.drawing,pp=asm.addPart(top,null,null),pl=asm.addPart(leg.d,null,null);
    await asm.addComponent(pp);await asm.addComponent(pp);
    const [cA,cB]=asm.doc.components;Object.assign(cA,{pos:[0,0,0],rot:[0,0,0,1],fixed:true});Object.assign(cB,{pos:[0,10,0],rot:[0,0,0,1],fixed:true});
    for(const [x,z] of [[-180,-100],[180,-100],[180,100],[-180,100]]){await asm.addComponent(pl);Object.assign(asm.doc.components.at(-1),{pos:[x,-300,z],rot:[0,0,0,1],fixed:true});}
    await asm.loadParts();asm.solve();
    const ref={comp:cB.id,kind:'axis',p:[-150,10,-80],d:[0,-1,0],r:5.5,circle:true};
    const h=asm.holeOf(ref),hs=asm.throughStack(h);
    if(Math.abs(hs.depth-20)>1e-6)bad.push(`the hole through both plates is ${hs.depth} deep`);
    await asm.insertStdPart('hexBolt','M10',40,'steel',h,{all:true,washer:true,nut:true});
    const ys=(re)=>[...new Set(asm.doc.components.filter(c=>re.test(c.name)).map(c=>+c.pos[1].toFixed(3)))].sort((x,y)=>x-y).join();
    if(asm.doc.components.length!==54||ys(/Nut/)!=='-2'||ys(/Washer/)!=='0,20')bad.push(`${asm.doc.components.length} components; nuts at y ${ys(/Nut/)}, washers at ${ys(/Washer/)}`);
    const coll=await asm.collisions({});
    if((Array.isArray(coll)?coll.length:coll?.pairs?.length)!==0)bad.push('the fastened plates interfere');
    // (its STEP: the leg's own colour kept)
    const step=await a.readStepAssembly(new TextDecoder().decode((await (a.kernelPool||a.kernel).request('exportAssemblySTEP',{doc:JSON.stringify(asm.exportDoc())},'asm-parts')).bytes));
    if(step.parts.find(p=>p.name==='Leg')?.appearance?.c!==0xcc2222)bad.push(`the leg's colour in the STEP: ${JSON.stringify(step.parts.find(p=>p.name==='Leg')?.appearance)}`);
    // (its drawing: the bill of materials clear of the views)
    const keep=a.ui.newDrawingSetup;
    a.ui.newDrawingSetup=async(o)=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A3L'),name:o.name,props:{},sheet:null,autoDim:false});
    try{await a.newDrawing(true);}finally{a.ui.newDrawingSetup=keep;}
    const ed=a.drawing;await until(()=>ed.doc.views.length&&ed.doc.views.every(v=>ed.geos.get(v.id)),60000,50);
    ed.addBOM();ed.draw();
    const bom=ed.doc.anns.find(x=>x.type==='bom'),pts=(ed.annCache.get(bom.id)||[]).flatMap(p=>p.a?[p.a,p.b]:p.pts||(p.p?[p.p]:[]));
    const bx=[Math.min(...pts.map(q=>q[0])),Math.min(...pts.map(q=>q[1])),Math.max(...pts.map(q=>q[0])),Math.max(...pts.map(q=>q[1]))];
    const over=ed.doc.views.filter(v=>{const r=D.viewRect(ed.doc,v,ed.geos);return r.x0<bx[2]&&r.x1>bx[0]&&r.y0<bx[3]&&r.y1>bx[1];}).map(v=>v.name);
    if(over.length)bad.push(`the bill of materials lies over ${over.join(', ')}`);
    // (a view placed where another view's dimension is: moved clear of it)
    const v1=ed.doc.views[0],r1=D.viewRect(ed.doc,v1,ed.geos);
    ed.doc.anns.push({id:D.newId(ed.doc,'a'),type:'note',sheet:v1.sheet,text:'CLEAR OF THIS NOTE',pos:[r1.x1+30,(r1.y0+r1.y1)/2],h:5});ed.draw();
    const note=ed.doc.anns.at(-1),v2=ed.doc.views.find(v=>v.type==='projected'&&v.side==='right');
    if(v2){v2.x+=note.pos[0]-(D.viewRect(ed.doc,v2,ed.geos).x0+D.viewRect(ed.doc,v2,ed.geos).x1)/2;ed.placeClear(v2,20,false);ed.draw();
      const r2=D.viewRect(ed.doc,v2,ed.geos),np=(ed.annCache.get(note.id)||[]).flatMap(p=>p.a?[p.a,p.b]:p.pts||(p.p?[p.p]:[]));
      if(np.some(q=>q[0]>r2.x0&&q[0]<r2.x1&&q[1]>r2.y0&&q[1]<r2.y1))bad.push('a view placed over a note was left there');}
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'holes clicked on one face, blind hole on a thicker plate, hole kept from its edge, flat pattern named after the part, nut under a stack, STEP colour, bill of materials and view placed clear'};
  },

  // View scales: a view and the views made from it share one scale (set on any of them, the others follow and keep
  // their gaps), a detail view keeps its own; Break from Parent View leaves a projected or section view as it is but
  // on its own (scaled alone, moved to another sheet, kept when its parent is deleted); an old drawing with a
  // projected view at a scale of its own opens with it broken free, looking as it did
  async 'view-scales'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),D=await import('/js/drawing.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    const d=M.newDoc();d.name='Block';const s=M.createFeature(d,'sketch',{plane:{ref:'front'}}),q=[[-50,-30],[50,-30],[50,30],[-50,30]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
    d.features.push(s,M.createFeature(d,'extrude',{sketch:s.id,depth:20}));
    await a.newDocument?.();closeModals();await a.setDoc(d);await done();
    const keep=a.ui.newDrawingSetup;
    a.ui.newDrawingSetup=async(o)=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A3L'),name:o.name,props:{},sheet:null,autoDim:false});
    try{await a.newDrawing(true);}finally{a.ui.newDrawingSetup=keep;}
    const ed=a.drawing,doc=ed.doc,ready=()=>until(()=>doc.views.every(v=>v.type==='detail'||ed.geos.get(v.id)),60000,50);
    await until(()=>doc.views.length>=3,20000,50);await ready();
    const front=doc.views.find(v=>v.type==='model'),side=doc.views.find(v=>v.type==='projected'&&(v.side==='right'||v.side==='left')),vert=doc.views.find(v=>v.type==='projected'&&v.side!==side.side);
    const R=(v)=>D.viewRect(doc,v,ed.geos),mid=(r)=>[(r.x0+r.x1)/2,(r.y0+r.y1)/2],k=(v)=>D.viewScale(doc,v);
    const gapX=()=>{const f=R(front),r=R(side);return r.x0>f.x1?r.x0-f.x1:f.x0-r.x1;},gapY=()=>{const f=R(front),r=R(vert);return r.y0>f.y1?r.y0-f.y1:f.y0-r.y1;};
    // (the side view's scale set: the front and top follow; the front keeps its middle, the others their gaps)
    const k0=k(front),c0=mid(R(front)),gx=gapX(),gy=gapY();
    ed.startViewProps(side);
    if(!document.querySelector('#pm [data-scale-family]'))bad.push('the side view\'s panel does not say what it scales with');
    ed.setFamilyScale(side,k0>=1?[k0*2,1]:[1,1/(k0*2)]);
    if([front,side,vert].some(v=>Math.abs(k(v)-k0*2)>1e-6)||side.scale||!front.scale)bad.push(`scales after the side view was scaled: ${[front,side,vert].map(k)} (own ${JSON.stringify([front.scale,side.scale])})`);
    if(Math.hypot(mid(R(front))[0]-c0[0],mid(R(front))[1]-c0[1])>1e-6||Math.abs(gapX()-gx)>1e-6||Math.abs(gapY()-gy)>1e-6)bad.push(`layout after scaling: front middle ${mid(R(front))} (was ${c0}), gaps ${gapX()} / ${gapY()} (were ${gx} / ${gy})`);
    ed.cancelTool?.();
    // (a detail view of the front keeps its own scale as the front's changes)
    const det={id:D.newId(doc,'v'),name:'Detail View A',type:'detail',parent:front.id,model:front.model,sheet:front.sheet,x:60,y:60,scale:[5,1],detail:{c:[40,20],r:8,letter:'A'}};
    doc.views.push(det);ed.setFamilyScale(front,null);
    if(k(det)!==5||Math.abs(k(side)-D.sheetScale(doc,front.sheet))>1e-9)bad.push(`detail scale ${k(det)}, side ${k(side)} after the front went back to the sheet scale`);
    // (a section of the front, then the side view broken free: it looks as it did, and scales on its own)
    const sec={id:D.newId(doc,'v'),name:'Section View B-B',type:'section',parent:front.id,model:front.model,sheet:front.sheet,style:'hlr',tangent:true,x:front.x,y:front.y+120,scale:null,section:{a:[-60,0],b:[60,0],arrow:[0,-1],horizontal:true,letter:'B'}};
    doc.views.push(sec);ed.changed();await ready();
    const cam0=D.viewCamera(doc,side),r0=R(side);
    ed.breakView(side);await ready();
    const cam1=D.viewCamera(doc,side),r1=R(side);
    if(side.type!=='model'||side.parent||!side.name||Math.hypot(...cam0.dir.map((x,i)=>x-cam1.dir[i]))>1e-9||Math.hypot(...cam0.y.map((x,i)=>x-cam1.y[i]))>1e-9||Math.abs(r0.x0-r1.x0)+Math.abs(r0.y0-r1.y0)+Math.abs(r0.x1-r1.x1)>1e-6)bad.push(`broken side view: ${side.type}, parent ${side.parent}, camera ${cam1.dir} (was ${cam0.dir}), rect ${JSON.stringify(r1)} (was ${JSON.stringify(r0)})`);
    ed.setFamilyScale(side,[1,10]);
    if(Math.abs(k(side)-0.1)>1e-9||Math.abs(k(front)-D.sheetScale(doc,front.sheet))>1e-9)bad.push(`the broken view scaled alone: ${k(side)}, the front ${k(front)}`);
    // (the section broken free: same cut, survives its parent's deletion)
    const pl0=D.sectionPlane(doc,sec);ed.breakView(sec);
    const pl1=D.sectionPlane(doc,sec);
    if(!sec.free||Math.hypot(...pl0.n.map((x,i)=>x-pl1.n[i]))>1e-9||Math.hypot(...pl0.o.map((x,i)=>x-pl1.o[i]))>1e-9||D.alignAxis(sec))bad.push(`broken section: free ${sec.free}, plane ${JSON.stringify(pl1)} (was ${JSON.stringify(pl0)})`);
    // (moved to a new sheet, with its own scale)
    const ch=a.ui.choose;a.ui.choose=async()=> 'new';
    try{await ed.moveToSheet(side);}finally{a.ui.choose=ch;}
    if(doc.sheets.length!==2||side.sheet!==doc.sheets[1].id||ed.sheetId!==side.sheet||Math.abs(k(side)-0.1)>1e-9)bad.push(`moved to a new sheet: ${doc.sheets.length} sheets, on ${side.sheet}, scale ${k(side)}`);
    ed.removeItems([front.id]);ed.changed();await ready();
    if(!doc.views.includes(sec)||sec.parent||doc.views.includes(vert)||doc.views.includes(det)||ed.errors.get(sec.id))bad.push(`front deleted: section ${doc.views.includes(sec)} (parent ${sec.parent}, ${ed.errors.get(sec.id)}), top ${doc.views.includes(vert)}, detail ${doc.views.includes(det)}`);
    // (an old drawing: a projected view with a scale of its own other than its parent's)
    const old={views:[{id:'v1',type:'model',orient:'front',sheet:'s1',x:100,y:100,scale:null},{id:'v2',type:'projected',parent:'v1',side:'right',sheet:'s1',x:200,y:100,scale:[1,5]},{id:'v3',type:'projected',parent:'v1',side:'up',sheet:'s1',x:100,y:50,scale:[1,2]}],sheets:[{id:'s1',scale:[1,2],projection:'first'}]};
    const c2=D.viewCamera(old,old.views[1]);D.upgradeViewScales(old);
    const [o1,o2,o3]=old.views;
    if(o2.type!=='model'||o2.parent||Math.abs(D.viewScale(old,o2)-0.2)>1e-9||Math.hypot(...c2.dir.map((x,i)=>x-D.viewCamera(old,o2).dir[i]))>1e-9||o3.scale||o3.parent!=='v1')bad.push(`old drawing: ${JSON.stringify(old.views)}`);
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'family scaled together keeping its gaps, detail on its own scale, projected and section views broken free as they were, moved to a new sheet, kept when the parent went, an old drawing upgraded'};
  },

  // The bigger usability items: sizes typed while drawing a rectangle, a circle and a line (made at those sizes and
  // dimensioned); the grid's step in the status bar; the undo history (described, and gone straight back to); ✔+
  // starts another of the same; a drawing made with Dimension the views ticked is dimensioned; a view placed over
  // the title block moved clear of it; an edge picked on a thin sheet is the one nearer the eye
  // A small circle drawn with two clicks a few pixels apart: the edge click snaps back onto the centre (the same
  // grid point, or the centre point itself), which gave a radius of 0 and silently no circle. The pointer's own
  // position is used instead, so the circle is made and can be sized by its dimension.
  async 'sketch-small-circle-click'() {
    const a=window.app;
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await until(()=>!a.kernel.pending,60000,50);
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,cv=a.viewport.canvas.getBoundingClientRect(),cx=cv.left+cv.width/2+37,cy=cv.top+cv.height/2+23;
    const at=(dx,dy)=>({button:0,clientX:cx+dx,clientY:cy+dy,ctrlKey:false,shiftKey:false,metaKey:false});
    const click=(p)=>{sk.pointerMove(at(...p));sk.pointerDown(at(...p));sk.pointerUp(at(...p));};
    sk.setTool('circle');click([0,0]);click([3,0]);
    const n=sk.f.curves.filter(c=>c.type==='circle').length;
    return {ok:n===1,detail:n===1?'two clicks 3 px apart make a circle':`${n} circles from two clicks 3 px apart`};
  },

  // A click whose grid snap lands on an existing sketch point, just outside the point's own snap distance: it joins
  // that point instead of making a second, unconnected one on top of it (an arc started there was left loose).
  async 'sketch-grid-snap-joins-point'() {
    const a=window.app,S=await import('/js/sketchmodel.js');
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await until(()=>!a.kernel.pending,60000,50);
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    // (a zoom of 0.2 mm a pixel: a 5 mm grid, 25 px apart; the pointer 12 px right of the point, past its snap
    // distance and still nearest that grid point)
    const sk=a.sketcher;sk.wpp=()=>0.2;
    const g=sk.gridStep(),id=S.addPoint(sk.f,3*g,2*g);
    sk.setTool('arc');
    const s=sk.snap({x:3*g+12*0.2,y:2*g});delete sk.wpp;
    const ok=s.kind==='point'&&s.id===id;
    return {ok,detail:ok?'a grid snap onto an existing point uses that point':`snapped to a ${s.kind} at (${s.x}, ${s.y}), not the point`};
  },

  // Sketch Fillet: corners after the first are made Equal to it, but another radius typed starts again (they were
  // all made equal to the first, R20, with R10 showing in the panel).
  async 'sketch-fillet-new-size'() {
    const a=window.app,S=await import('/js/sketchmodel.js');
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await until(()=>!a.kernel.pending,60000,50);
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,q=[[0,0],[100,0],[100,60],[0,60]].map(([x,y])=>S.addPoint(sk.f,x,y));q.forEach((p,i)=>S.addLine(sk.f,p,q[(i+1)%4]));
    sk.setTool('sfillet');
    const round=(i,r)=>{sk.filletR=r;const c=S.blendCorner(sk.f,q[i],r);return sk.equalToFirstBlend('sfillet',q[i],c)?'equal':'own';};
    const got=[round(0,20),round(1,20),round(2,10),round(3,10)].join(' ');
    const radii=sk.f.constraints.filter(k=>k.type==='dim'&&k.kind==='radius').map(k=>k.value).sort((x,y)=>x-y).join(' ');
    const ok=got==='own equal own equal'&&radii==='10 20';
    return {ok,detail:ok?'R20, R20 equal to it, then R10 typed: its own dimension and the next equal to that':`fillets ${got}, radius dimensions ${radii}`};
  },

  // A dimension's new value the solver can't reach in one go is tried a step at a time from the old value (an
  // outline with 0.5 mm slot arcs, under defined, failed a 12 mm move that went through as 2 mm + 10 mm). Here a
  // stand-in solver that can only move 3 mm at once.
  async 'dimension-change-in-steps'() {
    const a=window.app,S=await import('/js/sketchmodel.js');
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await until(()=>!a.kernel.pending,60000,50);
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,p=S.addPoint(sk.f,10,0),q=S.addPoint(sk.f,10,30),l=S.addLine(sk.f,p,q);
    S.addRel(sk.f,'vertical',[l]);S.addRel(sk.f,'dim',['O',l],{kind:'pointLine',value:10});sk.solve();
    const k=sk.f.constraints.at(-1),real=sk.solve.bind(sk);let at=10;
    sk.solve=(o)=>{const v=sk.ev(k.value);if(Math.abs(v-at)>3+1e-9)return {ok:false,bad:[]};at=v;return real(o);};
    let r;try{k.value=22;r=sk.solve();if(!r.ok)r=sk.solveInSteps(k,10);}finally{delete sk.solve;}
    const x=S.getPoint(sk.f,p).x,ok=r.ok&&k.value===22&&Math.abs(Math.abs(x)-22)<1e-6;
    return {ok,detail:ok?'10 → 22 in steps where one go failed':`solved ${r.ok}, value ${k.value}, line at ${x}`};
  },

  // The wheel over a dimension label zooms the view, as over the model (it did nothing there: zooming in on a
  // corner full of dimensions stopped whenever the cursor was on one).
  async 'wheel-over-label-zooms'() {
    const a=window.app,S=await import('/js/sketchmodel.js');
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await until(()=>!a.kernel.pending,60000,50);
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,p=S.addPoint(sk.f,0,0),q=S.addPoint(sk.f,40,0);S.addLine(sk.f,p,q);S.addRel(sk.f,'dim',[p,q],{kind:'distance',value:40});sk.changed();await wait(50);
    const lab=a.viewport.labelsEl.querySelector('.dim');
    if(!lab)return {ok:false,detail:'no dimension label drawn'};
    const r=lab.getBoundingClientRect(),z0=a.viewport.camera.zoom;
    lab.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,clientX:r.left+r.width/2,clientY:r.top+r.height/2,bubbles:true,cancelable:true}));
    const z1=a.viewport.camera.zoom,ok=z1>z0*1.05;
    return {ok,detail:ok?'the wheel over a dimension label zooms the view':`zoom ${z0} → ${z1} with the wheel over the label`};
  },

  // Wireframe draws every edge, so every edge can be picked: one behind the part's faces was drawn but not clickable.
  async 'wireframe-picks-hidden-edge'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),done=()=>until(()=>!a.kernel.pending,60000,50);
    const d=M.newDoc(),s=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[-40,-30],[40,-30],[40,30],[-40,30]].map(([u,w])=>S.addPoint(s,u,w));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
    d.features.push(s,M.createFeature(d,'extrude',{sketch:s.id,depth:20}));
    await a.newDocument?.();closeModals();await a.setDoc(d);await done();
    const vp=a.viewport;vp.setStandardView('iso',false);vp.fitAll?.();await wait(80);
    // (the straight edge furthest from the eye: behind the faces)
    const dir=new vp.camera.position.constructor();vp.camera.getWorldDirection(dir);
    const mid=(e)=>e.pts[0].clone().lerp(e.pts[e.pts.length-1],.5),depth=(p)=>p.clone().sub(vp.camera.position).dot(dir);
    const back=vp.edgeList.filter((e)=>e.pts.length===2).reduce((x,y)=>(depth(mid(y))>depth(mid(x))?y:x));
    const m=mid(back),sp=vp.project(m),r=vp.canvas.getBoundingClientRect(),ev={clientX:r.left+sp.x,clientY:r.top+sp.y};
    const onIt=(h)=>!!h&&h.point.distanceTo(m)<1,keep=vp.displayStyle;
    const shaded=onIt(vp.pickEdge(ev,6));
    vp.displayStyle='wireframe';const wire=onIt(vp.pickEdge(ev,6));vp.displayStyle=keep;
    const ok=!shaded&&wire;
    return {ok,detail:ok?'the edge behind the faces: not picked shaded, picked in Wireframe':`picked shaded ${shaded}, in Wireframe ${wire}`};
  },

  async 'bigger-usability'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await done();
    a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
    const sk=a.sketcher,cv=a.viewport.canvas.getBoundingClientRect(),cx=cv.left+cv.width/2,cy=cv.top+cv.height/2;
    const at=(dx,dy)=>({button:0,clientX:cx+dx,clientY:cy+dy,ctrlKey:false,shiftKey:false,metaKey:false});
    const key=(k,t=window)=>t.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
    const type=async(vals)=>{const ins=[...document.querySelectorAll('.sk-type input')];vals.forEach((v,i)=>{if(v==null)return;ins[i].value=v;ins[i].dispatchEvent(new Event('input',{bubbles:true}));});key('Enter',ins[0]);await wait(30);};
    // (a rectangle: first corner, mouse to the upper right, 4 typed: Width 40, Height 25)
    sk.setTool('rect');sk.pointerDown(at(-100,40));sk.pointerMove(at(-60,10));key('4');await wait(30);
    if(!document.querySelector('.sk-type'))bad.push('no size box when typing during a rectangle');
    else await type(['40','25']);
    const dims=()=>sk.f.constraints.filter(k=>k.type==='dim');
    const lines=sk.f.curves.filter(c=>c.type==='line'),P=id=>S.getPoint(sk.f,id);
    const xs=lines.flatMap(c=>[P(c.p1).x,P(c.p2).x]),ys=lines.flatMap(c=>[P(c.p1).y,P(c.p2).y]);
    const W=Math.max(...xs)-Math.min(...xs),H=Math.max(...ys)-Math.min(...ys);
    if(lines.length!==4||Math.abs(W-40)>1e-6||Math.abs(H-25)>1e-6)bad.push(`rectangle ${lines.length} lines ${W} × ${H}`);
    if(dims().length!==2)bad.push(`${dims().length} dimensions on the typed rectangle`);
    // (a circle: Ø 30)
    sk.setTool('circle');sk.pointerDown(at(80,0));sk.pointerMove(at(100,0));key('3');await wait(30);await type(['30']);
    const circ=sk.f.curves.find(c=>c.type==='circle');
    if(!circ||Math.abs(S.radiusOf(sk.f,circ)-15)>1e-6)bad.push(`circle r ${circ&&S.radiusOf(sk.f,circ)}`);
    if(!dims().some(k=>k.kind==='diameter'&&+k.value===30))bad.push('no Ø30 dimension');
    // (a line: length 50 at 90°: vertical)
    sk.setTool('line');sk.pointerDown(at(0,-120));sk.pointerMove(at(10,-160));key('5');await wait(30);await type(['50','90']);
    const ln=sk.f.curves.filter(c=>c.type==='line').pop(),A=P(ln.p1),B=P(ln.p2);
    if(Math.abs(Math.hypot(B.x-A.x,B.y-A.y)-50)>1e-6||Math.abs(B.x-A.x)>1e-6)bad.push(`line ${B.x-A.x}, ${B.y-A.y}`);
    if(!sk.f.constraints.some(k=>k.type==='vertical'&&k.refs[0]===ln.id))bad.push('the typed 90° line is not vertical');
    sk.endDraw();
    // (the grid's step shown)
    await wait(80);
    if(!/^Grid /.test(document.querySelector('#status-grid')?.textContent||'')||document.querySelector('#status-grid').hidden)bad.push('no grid size in the status bar');
    a.exitSketch(true);await done();
    if(!document.querySelector('#status-grid').hidden)bad.push('grid size still shown after the sketch');
    // (✔+: the extrude applied, another started)
    a.startFeature('extrude','add');a.pm.feature.profiles=[a.doc.features[0].id];a.ui.renderPM();await done();
    await a.okAndNext();await done();
    if(a.doc.features.filter(f=>f.type==='extrude'&&f!==a.pm?.feature).length!==1||a.pm?.feature?.type!=='extrude'||!a.pm.isNew)bad.push(`✔+: ${a.doc.features.map(f=>f.type)} / ${a.pm?.feature?.type}`);
    a.cancelPM();await done();
    // (undo history: Sketch1 added, then Extrude1; back to just after the sketch)
    const h=a.history,steps=h.stack.map((_,i)=>h.describe(i));
    if(steps[h.idx]!=='Added Extrude1'||!steps.includes('Added Sketch1'))bad.push(`history ${steps.join(' | ')}`);
    a.ui.showUndoHistory(document.querySelector('#hud'));
    const rows=[...document.querySelectorAll('#ctxmenu [data-undo-step]')];
    if(rows.length!==h.stack.length)bad.push(`${rows.length} rows in the undo list, ${h.stack.length} steps`);
    rows.find(r=>r.textContent.includes('Added Sketch1'))?.click();await done();
    if(a.doc.features.some(f=>f.type==='extrude'))bad.push('the undo list did not go back to before the extrude');
    a.redo();await done();
    // (a drawing with Dimension the views ticked)
    const keep=a.ui.newDrawingSetup;
    a.ui.newDrawingSetup=async(o)=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A3L'),name:o.name,props:{},sheet:null,autoDim:true});
    try{await a.newDrawing(true);}finally{a.ui.newDrawingSetup=keep;}
    const ed=a.drawing;
    if(!ed?.doc.anns.length)bad.push('the new drawing was not dimensioned');
    // (a view put over the title block: moved clear of it)
    const {titleBlockRect}=await import('/js/drawingformats.js'),D=await import('/js/drawing.js');
    const tb=titleBlockRect(ed.sheet,ed.doc.format),v=ed.doc.views.find(x=>x.type==='model'),r0=D.viewRect(ed.doc,v,ed.geos);
    v.x+=(tb.x0+tb.x1)/2-(r0.x0+r0.x1)/2;v.y+=(tb.y0+tb.y1)/2-(r0.y0+r0.y1)/2;ed.placeClear(v);
    const r1=D.viewRect(ed.doc,v,ed.geos);
    if(r1.x0<tb.x1&&r1.x1>tb.x0&&r1.y0<tb.y1&&r1.y1>tb.y0)bad.push('the view was left over the title block');
    // (a thin sheet seen at a slant: its top edge picked, not the bottom one just behind it)
    {
      const d=M.newDoc(),s=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[-40,-30],[40,-30],[40,30],[-40,30]].map(([u,w])=>S.addPoint(s,u,w));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
      d.features.push(s,M.createFeature(d,'smBase',{sketch:s.id,thickness:2}));
      await a.newDocument?.();closeModals();await a.setDoc(d);await done();
      a.viewport.setStandardView('iso',false);a.viewport.fitAll?.();await wait(80);
      const E=a.viewport.edgeList,yTop=Math.max(...E.flatMap(e=>e.pts.map(p=>p.y))),zMax=Math.max(...E.flatMap(e=>e.pts.map(p=>p.z)));
      const top=E.find(e=>e.pts.every(p=>Math.abs(p.y-yTop)<1e-6&&Math.abs(p.z-zMax)<1e-6));
      if(!top)bad.push('no top front edge found');
      else{
        const mid=top.pts[0].clone().lerp(top.pts[top.pts.length-1],.5),sp=a.viewport.project(mid),r=a.viewport.canvas.getBoundingClientRect();
        const below=mid.clone();below.y-=2;const sb=a.viewport.project(below);
        // (clicked between the two, a little nearer the bottom one)
        const px=sp.x*.4+sb.x*.6,py=sp.y*.4+sb.y*.6,hit=a.viewport.pickEdge({clientX:r.left+px,clientY:r.top+py},6);
        if(!hit||Math.abs(hit.point.y-yTop)>1e-3)bad.push(`thin sheet edge picked at y ${hit?.point.y} (top ${yTop})`);
      }
    }
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'typed rectangle, circle and line, grid size, undo history, ✔+, auto-dimensioned drawing, view moved clear, top edge picked'};
  },

  // The hands-on review's fixes: a feature left open when another is started is asked about (applied here), never
  // lost; a hole's place typed from the face's edges; double-click sizes (the feature's and its sketch's) typed in a
  // box; blank own sizes of fillet edges not shown as errors; an empty sketch says so; Edge Flange edges on both faces
  // of the sheet fold the same way; an Extruded Surface and a Structural Member go on from the sketch drawn for them;
  // a drawing's tab says Drawing beside a part of the same name; a view over the title block is warned about
  async 'usability-fixes'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),bad=[];
    const done=()=>until(()=>!a.kernel.pending,60000,50);
    const plate=()=>{const d=M.newDoc(),s=M.createFeature(d,'sketch',{plane:{ref:'front'}}),q=[[-50,-30],[50,-30],[50,30],[-50,30]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));S.addRel(s,'dim',[q[0],q[1]],{kind:'hdist',value:100,s:1});d.features.push(s,M.createFeature(d,'extrude',{sketch:s.id,depth:20}));return d;};
    await a.newDocument?.();closeModals();await a.setDoc(plate());await done();
    a.viewport.setStandardView('front',false);a.viewport.fitAll?.();await wait(50);
    // (a hole on the front face, typed 20 from the left and 15 from the bottom)
    a.startFeature('hole');a.pm.feature.faces.push({p:[0,0,20],n:[0,0,1]});a.ui.renderPM();await done();
    const pos=[...document.querySelectorAll('[data-hole-pos] input')];
    if(pos.length!==2||Math.abs(+pos[0].value-50)>1e-3||Math.abs(+pos[1].value-30)>1e-3)bad.push(`hole place shown ${pos.map(i=>i.value)}`);
    else{pos[0].value='20';pos[0].dispatchEvent(new Event('input',{bubbles:true}));pos[1].value='15';pos[1].dispatchEvent(new Event('input',{bubbles:true}));}
    const hp=a.pm.feature.faces[0].p;if(Math.abs(hp[0]+30)>1e-6||Math.abs(hp[1]+15)>1e-6)bad.push(`hole moved to ${hp}`);
    // (Chamfer started with the hole open: asked; Apply keeps the hole)
    a.startFeature('chamfer');await until(()=>document.querySelector('.modal-back'),5000,50);
    const dlg=document.querySelector('.modal-back');
    if(!dlg||!/Hole1 is still open/.test(dlg.textContent))bad.push('no question about the open hole');
    [...(dlg?.querySelectorAll('.modal-f button')||[])].find(b=>b.textContent==='Apply')?.click();
    await until(()=>a.pm?.feature?.type==='chamfer',8000,50);
    if(!a.doc.features.some(f=>f.type==='hole'))bad.push('the hole was lost');
    if(a.pm?.feature?.type!=='chamfer')bad.push('Chamfer did not start after Apply');
    a.cancelPM();await done();
    // (fillet edges: a blank own size is no error)
    a.startFeature('fillet');a.pm.feature.edges=[{p:[-50,0,20]},{p:[50,0,20]}];a.ui.renderPM();await done();
    if([...document.querySelectorAll('[data-edge-size] input, input[data-edge-size]')].some(i=>i.classList.contains('bad')))bad.push('blank edge sizes shown as errors');
    a.cancelPM();await done();
    // (double-click sizes: the extrude's depth and its sketch's width, typed)
    const ex=a.doc.features.find(f=>f.type==='extrude');a.ui.showQuickDims(ex,300,300);await wait(30);
    const qd=document.querySelector('.quick-dims'),rows=[...(qd?.querySelectorAll('[data-quick-dim]')||[])];
    if(rows.length!==2)bad.push(`${rows.length} sizes in the double-click box`);
    const depth=rows.map(r=>r.querySelector('input')).find(i=>i.value==='20');
    if(depth){depth.value='35';depth.dispatchEvent(new Event('input',{bubbles:true}));depth.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await done();if(+M.findFeature(a.doc,ex.id).depth!==35)bad.push('the typed depth was not applied');}
    else bad.push('no depth in the double-click box');
    document.querySelector('.quick-dims')?.remove();
    // (an empty sketch)
    const s2=M.createFeature(a.doc,'sketch',{plane:{ref:'top'}});a.doc.features.push(s2);await a.editSketch(s2.id);
    // (waited for: the sketch's panel can take longer than a moment on a slow machine)
    if(!await until(()=>/Empty/.test(document.querySelector('#pm')?.textContent||''),5000,50))bad.push('an empty sketch does not say it is empty');
    a.exitSketch(false);await done();
    // (edge flanges on the top and the bottom face of the sheet: both up)
    {
      const d=M.newDoc(),s=M.createFeature(d,'sketch',{plane:{ref:'top'}}),q=[[-30,-25],[40,-25],[40,30],[-30,30]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));
      d.features.push(s,M.createFeature(d,'smBase',{sketch:s.id}),M.createFeature(d,'smFlange',{edges:[{p:[5,2,25]},{p:[40,0,2.5]}]}));
      await a.setDoc(d);await done();
      let lo=Infinity;const V=a.result.body?.vertices||[];for(let i=1;i<V.length;i+=3)lo=Math.min(lo,V[i]);
      if(a.result.errors.size||!(lo>-1e-6))bad.push(`flanges on both faces: lowest ${lo}, ${[...a.result.errors.values()]}`);
    }
    // (an Extruded Surface and a Structural Member started with nothing drawn: sketched first, then on with it)
    for(const [type,draw] of [['surfExtrude',(sk)=>{const p=[[0,0],[40,30],[80,0]].map(([x,y])=>S.addPoint(sk,x,y));S.addLine(sk,p[0],p[1]);S.addLine(sk,p[1],p[2]);}],['structMember',(sk)=>{const q=[[0,0],[200,0],[200,100],[0,100]].map(([x,y])=>S.addPoint(sk,x,y));q.forEach((p,i)=>S.addLine(sk,p,q[(i+1)%4]));}]]){
      await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await done();
      a.select({kind:'plane',id:'front'});a.startFeature(type);await until(()=>a.mode==='sketch',5000,50);
      if(!/continues with it/.test(document.querySelector('#vp-banner')?.textContent||''))bad.push(`${type}: no word that it continues after the sketch`);
      draw(a.sketcher.f);a.exitSketch(true);await until(()=>a.pm?.feature?.type===type,8000,50);await done();
      if(a.pm?.feature?.type!==type||a.result.errors.get(a.pm.feature.id))bad.push(`${type} after its sketch: ${a.pm?.feature?.type} ${a.result.errors.get(a.pm?.feature?.id)||''}`);
      a.cancelPM();await done();
    }
    // (a drawing of a part of the same name: its tab says Drawing; a view over the title block: warned)
    await a.newDocument?.();closeModals();await a.setDoc(plate());await done();
    const keep=a.ui.newDrawingSetup;
    a.ui.newDrawingSetup=async(o)=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A3L'),name:o.name,props:{},sheet:null});
    try{await a.newDrawing(true);}finally{a.ui.newDrawingSetup=keep;}
    const ed=a.drawing;
    await until(()=>ed.doc.views.every((v)=>(ed.geos.get(v.id)?.edges?.length||0)>0),60000,100);
    if(!document.querySelector('#doc-title .doctab-kind'))bad.push('the drawing tab does not say Drawing');
    const {titleBlockRect}=await import('/js/drawingformats.js'),tb=titleBlockRect(ed.sheet,ed.doc.format),v=ed.doc.views[2];
    v.x=(tb.x0+tb.x1)/2;v.y=(tb.y0+tb.y1)/2;ed.warnOverlap(v);await wait(50);
    if(!/lies over the title block/.test(document.querySelector('#toast')?.textContent||''))bad.push('no warning for a view over the title block');
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'open feature asked about, hole place typed, double-click sizes, edge sizes, empty sketch, flanges one way, surface and members after their sketch, drawing tab, overlap warning'};
  },

  // Bodies selected together: with the body filter on, a click selects a body, Ctrl+click adds one or takes it away
  // (all highlighted); a right-click on one of them keeps them all and offers what to do with them (Delete Bodies
  // filled with them; Edit Material puts one material on them all); the tree's Ctrl+click as well. Bodies or faces
  // selected: a right-click anywhere in the view brings up their menu
  async 'body-multi-select'() {
    const a=window.app,{Vector3}=await import('three'),S=await import('/js/sketchmodel.js'),d=M.newDoc(),bad=[];
    for(const x of [-250,0,250]){const s=M.createFeature(d,'sketch',{plane:{ref:'front'}});const q=[[x-60,-60],[x+60,-60],[x+60,60],[x-60,60]].map(([u,v])=>S.addPoint(s,u,v));q.forEach((p,i)=>S.addLine(s,p,q[(i+1)%4]));d.features.push(s,M.createFeature(d,'extrude',{sketch:s.id,depth:120,merge:false}));}
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);
    const vp=a.viewport;vp.setView?.('front');vp.fitAll?.();await wait(80);
    a.filters.clear();a.toggleFilter('body');
    const r=vp.canvas.getBoundingClientRect(),ev=(x,ctrl)=>{const q=vp.project(new Vector3(x,0,120));return {clientX:r.left+q.x,clientY:r.top+q.y,button:0,ctrlKey:ctrl,metaKey:false,shiftKey:false,preventDefault(){},stopPropagation(){}};};
    const ids=()=>a.selectedBodyIds().join(','),[b1,b2,b3]=a.result.bodies.map((b)=>b.id);
    a.selectAt(ev(-250,false));if(ids()!==b1)bad.push(`a click: ${ids()}`);
    a.selectAt(ev(0,true));a.selectAt(ev(250,true));if(ids()!==[b1,b2,b3].join())bad.push(`Ctrl+clicks: ${ids()}`);
    a.selectAt(ev(0,true));if(ids()!==[b1,b3].join())bad.push(`Ctrl+click again: ${ids()}`);
    if(!vp._faceSets?.bodySel)bad.push('the bodies not highlighted');
    a.selectBody(b3,{type:'contextmenu'});if(ids()!==[b1,b3].join())bad.push(`right-click in the tree dropped them: ${ids()}`);
    const items=a.bodiesMenuItems(a.selectedBodyIds()),labels=items.map((x)=>x?.label).filter(Boolean);
    for(const l of ['Hide 2 Bodies','Edit Material… (2 bodies)','Delete 2 Bodies…'])if(!labels.includes(l))bad.push(`no "${l}"`);
    a.startFeature('deleteBody');await wait(30);
    if((a.pm?.feature?.bodies||[]).join()!==[b1,b3].join())bad.push(`Delete Bodies started with ${JSON.stringify(a.pm?.feature?.bodies)}`);
    a.cancelPM?.();await wait(30);
    a.select(a.bodySelOf([b1,b3]));
    items.find((x)=>x?.label==='Edit Material… (2 bodies)').action();await wait(30);
    const dlg=[...document.querySelectorAll('.modal')].at(-1);
    [...(dlg?.querySelectorAll('.li')||[])].find((x)=>x.textContent.includes('Copper'))?.click();
    [...(dlg?.querySelectorAll('.modal-f button')||[])].find((x)=>x.textContent==='Apply')?.click();
    await until(()=>!a.kernel.pending);await wait(30);
    const mats=a.result.bodies.map((b)=>b.material?.name||'');
    if(mats.join()!=='Copper,,Copper')bad.push(`materials ${mats.join()}`);
    a.selectBody(b2,{ctrlKey:false});a.selectBody(b1,{ctrlKey:true});if(ids()!==[b2,b1].join())bad.push(`the tree's Ctrl+click: ${ids()}`);
    // a right-click anywhere in the view (empty space, or on a body not selected): the selection's menu
    const menuAt=(x,y)=>{let got=null;const keep=a.ui.showContext;a.ui.showContext=(cx,cy,items)=>{got=items.filter((i)=>i&&i!=='sep').map((i)=>i.label);};try{const q=vp.project(new Vector3(x,y,120));a.viewportMenu({clientX:r.left+q.x,clientY:r.top+q.y,button:2,shiftKey:false,ctrlKey:false,preventDefault(){}});}finally{a.ui.showContext=keep;}return got||[];};
    a.select(a.bodySelOf([b1,b3]));
    let m=menuAt(0,400);if(!m.includes('Hide 2 Bodies'))bad.push(`right-click in empty space with 2 bodies: ${m.slice(0,4).join(' / ')}`);
    m=menuAt(0,0);if(!m.includes('Hide 2 Bodies')||ids()!==[b1,b3].join())bad.push(`right-click on a body not selected: ${m.slice(0,4).join(' / ')}; ${ids()}`);
    a.toggleFilter('clear');a.selectAt(ev(-250,false));a.selectAt(ev(250,true));
    m=menuAt(0,400);if(!m.includes('Face Appearance… (2 faces)')||!m.includes('Hide 2 Bodies'))bad.push(`right-click in empty space with 2 faces: ${m.slice(0,4).join(' / ')}`);
    a.selectAt(ev(-250,false));m=menuAt(0,400);if(!m.includes('Face Appearance…')||!m.some((l)=>/^Body Properties/.test(l)))bad.push(`right-click in empty space with a face: ${m.slice(0,4).join(' / ')}`);
    a.select(null);m=menuAt(0,400);if(m.some((l)=>/Appearance|Body Properties/.test(l)))bad.push(`nothing selected, empty space: ${m.slice(0,4).join(' / ')}`);
    a.toggleFilter('clear');a.select(null);closeModals();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'click, Ctrl+click to add and take away, right-click, Delete Bodies, Edit Material, the tree; a right-click anywhere brings up the menu of what is selected'};
  },

  // 3D sketch Dimension: a line clicked shows its length at once, with extension and dimension lines, following the
  // mouse (as in a 2D sketch); a click off it places it there, kept with the dimension (its offset) and drawn there
  async 'sketch3d-dimension-preview'() {
    const a=window.app,{Vector3}=await import('three'),d=M.newDoc(),f=M.createFeature(d,'sketch3d'),bad=[];
    f.pts=[{id:'p1',x:0,y:0,z:0},{id:'p2',x:100,y:0,z:0}];f.segs=[{id:'s1',a:'p1',b:'p2'}];f.rels=[];f.nextId=4;d.features.push(f);
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);
    a.editSketch3D(f.id);await wait(100);
    const sk=a.sketch3d,vp=a.viewport;vp.setView?.('front');await wait(50);sk.redraw();
    const r=vp.canvas.getBoundingClientRect(),ev=(p)=>{const q=vp.project(new Vector3(...p));return {clientX:r.left+q.x,clientY:r.top+q.y,button:0,ctrlKey:false,shiftKey:false,preventDefault(){},stopPropagation(){}};};
    sk.setTool('dim');
    const down=(p)=>{const e=ev(p);sk.pointerMove(e);sk.pointerDown(e);sk.pointerUp(e);};
    down([50,0,0]);await wait(30);
    const lab=()=>document.querySelector('[data-dim-pending]');
    if(!lab())bad.push('nothing shown after the first click on the line');
    else if(!/100/.test(lab().textContent))bad.push(`it shows ${lab().textContent}`);
    // the mouse moved off the line: the dimension goes with it
    sk.pointerMove(ev([50,20,0]));await wait(30);
    const off=sk.dimPending?.off,g=sk.dimPending&&sk.dimGeom('length',['s1'],null,off);
    // (whatever the view: the point it follows is under the mouse, and the dimension line stands off the line, along it)
    const m=off&&vp.project(new Vector3(off[0],off[1],off[2])),want=vp.project(new Vector3(50,20,0)),dl=g?.lines?.[2];
    if(!g||g.lines.length!==3||!m||Math.hypot(m.x-want.x,m.y-want.y)>1||Math.hypot(dl[0][1],dl[0][2])<5||Math.abs(dl[1][0]-dl[0][0]-100)>1e-6)bad.push(`following the mouse: ${JSON.stringify(g)}`);
    // a click there places it
    down([50,20,0]);await wait(30);sk.closeInput?.();
    const rel=f.rels.find(x=>x.type==='length');
    if(!rel||!rel.off||rel.off.some((x,i)=>Math.abs(x-off[i])>1e-5))bad.push(`placed: ${JSON.stringify(rel)}`);
    if(lab())bad.push('still being placed after the click');
    const placed=[...document.querySelectorAll('.s3-dim')].find(x=>/100/.test(x.textContent));
    if(!placed)bad.push('no value shown where it was placed');
    a.exitSketch3D(false);
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'shown on the first click, followed the mouse, placed and kept there with its lines'};
  },

  // Dimension IDs: a 40 × 20 rectangle (its width and height dimensioned) extruded; every dimension and the extrude's
  // depth get IDs (D…, none twice); the depth driven by the width's ID (40 / 2: 40 × 20 × 20); the width renamed
  // Width, the depth following; the width deleted: a warning (it is used), the depth holds 20 and the extrude fails,
  // saying why (two values using it: bullets); Undo brings it back; a new dimension never takes an old ID
  async 'dimension-ids'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),DIM=await import('/js/dimids.js'),bad=[];
    const d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}});
    const p=[[0,0],[40,0],[40,20],[0,20]].map(q=>S.addPoint(sk,...q));p.forEach((id,i)=>S.addLine(sk,id,p[(i+1)%4]));
    S.addRel(sk,'dim',[p[0],p[1]],{kind:'distance',value:40});S.addRel(sk,'dim',[p[1],p[2]],{kind:'distance',value:20});
    const ex=M.createFeature(d,'extrude',{sketch:sk.id,depth:10});d.features.push(sk,ex);
    await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();
    const vol=async()=>(await Promise.all(a.result.bodies.map(async(b)=>(await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]})).items[0].volume))).reduce((x,y)=>x+y,0);
    const dims=DIM.dimsOf(a.doc),ids=dims.map(x=>x.did);
    const wId=sk.constraints.find(k=>k.type==='dim'&&k.value===40)?.did,depthId=ex.dimIds?.depth;
    if(ids.some(x=>!/^D\d+$/.test(x||''))||new Set(ids).size!==ids.length||!wId||!depthId)bad.push(`IDs: ${JSON.stringify(ids)}, depth ${depthId}`);
    // the depth driven by the width
    ex.depth=`${wId} / 2`;a.commit();await a.rebuild();
    const v1=await vol();if(Math.abs(v1-16000)>1e-6||a.result.errors.size)bad.push(`driven: ${v1} ${JSON.stringify([...a.result.errors])}`);
    // the panel shows the depth's ID
    a.editFeature(ex.id);await wait(80);
    if(!document.querySelector(`#pm [data-dim-id="${depthId}"]`))bad.push('no ID tag on the depth');
    a.cancelPM();await wait(50);
    // renamed
    DIM.renameDim(a.doc,wId,'Width');a.commit();await a.rebuild();
    if(ex.depth!=='Width / 2'||a.result.errors.size)bad.push(`renamed: depth ${ex.depth}`);
    // deleted while the depth (and the second side's depth) use it
    Object.assign(ex,{side2:true,end2:'blind',depth2:'Width / 4'});a.assignDimIds();a.commit();await a.rebuild();
    const v2=await vol();
    const w=sk.constraints.find(k=>k.did==='Width');sk.constraints=sk.constraints.filter(k=>k!==w);a.commit();await wait(50);
    const warn=document.querySelector('[data-dim-deleted]');
    if(!warn||!/Width is used by/.test(warn.textContent))bad.push(`warning: ${warn?.textContent||'none'}`);
    closeModals();await a.rebuild();
    const err=a.result.errors.get(ex.id)||'',v3=await vol();
    if(a.doc.lostDims?.Width!==40)bad.push(`lost: ${JSON.stringify(a.doc.lostDims)}`);
    if((err.match(/• /g)||[]).length!==2||!/uses Width, which was deleted/.test(err))bad.push(`failing: ${err}`);
    if(Math.abs(v3-v2)>1e-6)bad.push(`held: ${v3} (was ${v2})`);
    const title=[...document.querySelectorAll('#tree .tree-item, #tree [data-fid]')].find(n=>n.dataset?.fid===ex.id)?.title||'';
    if(title&&!/• /.test(title))bad.push(`tree tooltip: ${title}`);
    // Undo: the width back, nothing lost
    sk.constraints.push(w);a.checkLostDims();a.commit();await a.rebuild();
    if(a.doc.lostDims||a.result.errors.size)bad.push(`after putting it back: ${JSON.stringify(a.doc.lostDims)} ${JSON.stringify([...a.result.errors])}`);
    // a new dimension: a new ID, past every one given
    const before=a.doc.nextDim;S.addRel(sk,'dim',[p[2],p[3]],{kind:'distance',value:40});a.commit();
    const nd=sk.constraints.at(-1).did;
    if(!nd||+nd.slice(1)<before||DIM.dimsOf(a.doc).filter(x=>x.did===nd).length!==1)bad.push(`new ID ${nd} (counter was ${before})`);
    closeModals();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`IDs ${ids.join(', ')}; depth driven by the width (16000 mm³); renamed Width; deleted: warned, held, failing with 2 bullets; put back; new ID ${nd}`};
  },

  // ✔ on a feature that fails: it is not added to the tree; a dialog says why and the panel stays open. A good one is
  // added; an edit that makes a feature fail is not kept (✕ brings it back as it was)
  async 'failing-feature-refused'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}}),bad=[];
    const p=[[0,0],[40,0],[40,20],[0,20]].map(q=>S.addPoint(sk,...q));p.forEach((id,i)=>S.addLine(sk,id,p[(i+1)%4]));
    const block=M.createFeature(d,'extrude',{sketch:sk.id,depth:10});d.features.push(sk,block);
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);
    const n0=a.doc.features.length;
    // a fillet with no edges picked: refused
    a.startFeature('fillet');await wait(150);const fil=a.pm?.feature;
    await a.okPM();await wait(50);
    const dlg=document.querySelector('[data-feature-refused]');
    if(!dlg||!/can't be added/.test(dlg.closest('.modal')?.textContent||''))bad.push('no dialog saying it can\'t be added');
    if(a.pm?.feature!==fil)bad.push('the panel closed');
    closeModals();a.cancelPM();await wait(50);
    if(a.doc.features.length!==n0)bad.push(`the tree has ${a.doc.features.length - n0} more features`);
    // an edit that fails (depth 0): not kept; ✕ keeps the block as it was
    a.editFeature(block.id);await wait(100);a.pm.feature.depth=0;await a.okPM();await wait(50);
    if(!document.querySelector('[data-feature-refused]'))bad.push('a failing edit was not refused');
    closeModals();a.cancelPM();await wait(150);await until(()=>!a.kernel.pending);await a.rebuild();
    if(M.findFeature(a.doc,block.id).depth!==10||a.result.errors.size)bad.push(`after ✕: depth ${M.findFeature(a.doc,block.id).depth}, errors ${JSON.stringify([...a.result.errors])}`);
    // a good one: added
    a.editFeature(block.id);await wait(100);a.pm.feature.depth=15;await a.okPM();await wait(50);
    if(document.querySelector('[data-feature-refused]')||a.pm||M.findFeature(a.doc,block.id).depth!==15)bad.push('a good edit was not accepted');
    closeModals();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):'a fillet with no edges refused (dialog, panel open, not added); a failing edit refused and ✕ kept the block; a good edit accepted'};
  },

  // Structural Member groups (tests/member-group-cases.js): segments picked, groups trimmed one to another
  async 'member-groups'() {
    const {run}=await import('/tests/member-group-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:JSON.stringify(native.results.filter(x=>!x.ok))};
    // in the app: Add Group, a click on the rectangle's near long side puts it in (orange), again takes it out, once
    // more in; ✔: one member, 400 long
    const a=window.app,S=await import('/js/sketchmodel.js'),{Vector3}=await import('three'),d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}}),bad=[];
    const p=[[-200,-100],[200,-100],[200,100],[-200,100]].map(q=>S.addPoint(sk,...q));p.forEach((id,i)=>S.addLine(sk,id,p[(i+1)%4]));
    const f=M.createFeature(d,'structMember',{ptype:'shs',size:'50x50x3 SHS',path:sk.id,paths:[sk.id]});d.features.push(sk,f);
    await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();
    if(a.result.bodies.length!==4)bad.push(`before: ${a.result.bodies.length} members`);
    a.editFeature(f.id);await wait(100);
    document.querySelector('[data-member-group-add]')?.click();await wait(50);
    if(a.pm.memberGroup!==0||a.pickMode()!=='memberSegs')bad.push('Add Group did not start picking');
    const vp=a.viewport,rc=vp.canvas.getBoundingClientRect(),q=vp.project(new Vector3(0,0,100)),click=()=>a.handleClick({clientX:rc.left+q.x,clientY:rc.top+q.y,button:0,ctrlKey:false,shiftKey:false,altKey:false,preventDefault(){},stopPropagation(){}});
    click();await wait(30);const k0=JSON.stringify(a.pm.feature.groups[0].segs);
    click();await wait(30);const k1=a.pm.feature.groups[0].segs.length;
    click();await wait(30);
    if(k0!==JSON.stringify([{s:sk.id,c:sk.curves[0].id}])||k1!==0)bad.push(`clicks: ${k0}, then ${k1}`);
    await a.okPM();await wait(80);await until(()=>!a.kernel.pending);
    const L=a.result.bodies.filter(b=>b.member).map(b=>b.member.length);
    if(a.pm||L.length!==1||Math.abs(L[0]-400)>1e-6)bad.push(`after ✔: ${JSON.stringify(L)} ${a.pm?.kind||''}`);
    closeModals();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${native.results.length} kernel cases (lengths by hand where groups meet, one line, a line gone, a 3D sketch's line); in the app a line clicked into a group, out and in again, ✔: one member`};
  },

  // Structural members round a frame face the same way whichever way each line was drawn (tests/member-orientation-cases.js)
  async 'member-orientation'() {
    const {run}=await import('/tests/member-orientation-cases.js'),native=await run({threads:threadsPerKernel()});
    return {ok:native.ok,detail:native.ok?`${native.results.length} cases: a U of 75 PFC and a rectangle, lines drawn either way, every channel the same way round`:JSON.stringify(native.results.filter(x=>!x.ok))};
  },

  // Lofted Bend flanges (tests/loft-flange-cases.js): flat rings round the profiles, by hand for either material side
  async 'loft-flanges'() {
    const {run}=await import('/tests/loft-flange-cases.js'),native=await run({threads:threadsPerKernel()});
    return {ok:native.ok,detail:native.ok?`${native.results.length} cases: flanges out past both profiles, the opening as the material lies, 20 holes; a flat 3D sketch profile the same`:JSON.stringify(native.results.filter(x=>!x.ok))};
  },

  // Edges named by the extrusion that made them, found again by their name after a change (tests/edge-name-cases.js)
  async 'edge-names'() {
    const {run}=await import('/tests/edge-name-cases.js'),native=await run({threads:threadsPerKernel()});
    return {ok:native.ok,detail:native.ok?`${native.results.length} cases: a fillet stays with its boss when another boss comes to its place; a pocket's floor edge and a block's corner edge follow`:JSON.stringify(native.results.filter(x=>!x.ok))};
  },

  // Sketches on model faces follow the face (tests/face-sketch-cases.js); in the app a sketch started on a face clicked
  // keeps the face (the point clicked and its normal), and the block made taller takes the sketch and its boss up
  async 'face-sketch-follows'() {
    const {run,fixture}=await import('/tests/face-sketch-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:JSON.stringify(native.results.filter(x=>!x.ok))};
    const a=window.app,S=await import('/js/sketchmodel.js'),d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}});
    const p=[[-20,-10],[20,-10],[20,10],[-20,10]].map(q=>S.addPoint(sk,...q));p.forEach((id,i)=>S.addLine(sk,id,p[(i+1)%4]));
    const block=M.createFeature(d,'extrude',{sketch:sk.id,depth:10});d.features.push(sk,block);
    await a.newDocument?.();closeModals();await a.setDoc(d);await until(()=>!a.kernel.pending);
    const vp=a.viewport,i=vp.faceIndexNear([5,10,2]),bad=[];
    if(i<0)return {ok:false,detail:'the top face is not in the view'};
    a.select({kind:'face',face:vp.faceInfo(i),point:[5,10,2]});a.startSketch();
    await until(()=>a.mode==='sketch');
    const on=a.doc.features.find(f=>f.type==='sketch'&&f!==a.doc.features[0]);
    if(on?.plane?.ref!=='face'||on.plane.face?.p?.join()!=='5,10,2'||on.plane.face.n.map(Math.round).join()!=='0,1,0')bad.push(`the plane: ${JSON.stringify(on?.plane)}`);
    S.addCircle(on,S.addPoint(on,0,0),3);a.exitSketch(true);await until(()=>a.mode!=='sketch'&&!a.kernel.pending);
    const boss=M.createFeature(a.doc,'extrude',{sketch:on.id,depth:5});a.doc.features.push(boss);
    M.findFeature(a.doc,block.id).depth=20;a.commit();await a.rebuild();await until(()=>!a.kernel.pending);
    const y=a.result.sketches.get(on.id)?.frame?.o?.y;
    if(Math.abs(y-20)>1e-6)bad.push(`the sketch at y ${y}`);
    if(Math.abs(on.plane.frame.o[1]-20)>1e-6)bad.push(`its plane in the part at y ${on.plane.frame.o[1]}`);
    if(a.result.errors.size)bad.push(`errors: ${JSON.stringify([...a.result.errors])}`);
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${native.results.length} kernel cases; a sketch started on the top face clicked keeps it, and goes up with it to y 20`};
  },

  // Features that take a 3D sketch where they took a sketch (tests/sketch3d-input-cases.js): Hole, Boss, Snap Hook and
  // the 3D-printing fasteners square to the face under each point, Sketch Pattern, Helix, Reference Axis and Point,
  // Loft, Lofted Bend, Sprue and Runners; and the panels list 3D sketches for them
  async 'sketch3d-inputs'() {
    const {run}=await import('/tests/sketch3d-input-cases.js'),native=await run({threads:threadsPerKernel()}),{Vector3}=await import('three');
    if(!native.ok)return {ok:false,detail:JSON.stringify(native.results.filter(x=>!x.ok))};
    const a=window.app,d=M.newDoc(),s3=M.createFeature(d,'sketch3d');s3.pts=[{id:'p1',x:0,y:0,z:0},{id:'p2',x:0,y:10,z:0}];s3.segs=[{id:'s1',a:'p1',b:'p2'}];d.features.push(s3);
    const missing=[];
    for(const type of ['hole','boss','snapHook','nutPocket','insertHole','plasticScrewHole','helix','spattern','moldRunner','smLoft']){
      await a.newDocument?.();closeModals();const doc=JSON.parse(JSON.stringify(d)),f=M.createFeature(doc,type);doc.features.push(f);await a.setDoc(doc);
      a.editFeature(f.id);const opts=[...document.querySelectorAll('#pm select')].flatMap(x=>[...x.options].map(o=>o.value));
      if(!opts.includes(s3.id))missing.push(type);
      if(type!=='smLoft'&&(!a.pmPick('helix',s3.id)||a.pm.feature.sketch!==s3.id))missing.push(type+' (tree)');
      a.cancelPM();
    }
    // (Reference Axis: the 3D sketch's line in its references list; Loft: the 3D sketch among its profile sources)
    for(const [type,props,sel] of [['axis',{referenceDefinition:true,axisType:'references',refs:[]},`[data-datum-sketch="${s3.id}"][data-datum-curve="s1"]`],['loft',{},'[data-loft-legacy] option']]){
      await a.newDocument?.();closeModals();const doc=JSON.parse(JSON.stringify(d)),f=M.createFeature(doc,type,props);doc.features.push(f);await a.setDoc(doc);
      a.editFeature(f.id);const found=[...document.querySelectorAll(sel)].some(x=>type==='axis'||x.value===s3.id);if(!found)missing.push(type);a.cancelPM();
    }
    // (Reference Axis: a click on the 3D sketch's line in the view picks it, drawn orange; a click on its end, the point)
    {
      await a.newDocument?.();closeModals();const doc=JSON.parse(JSON.stringify(d)),ax=M.createFeature(doc,'axis',{referenceDefinition:true,axisType:'references',refs:[]});doc.features.push(ax);await a.setDoc(doc);
      a.editFeature(ax.id);a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);a.viewport.camera.updateMatrixWorld(true);
      const v=viewEvents(),[x1,y1]=v.toScreen(new Vector3(0,0,0)),[x2,y2]=v.toScreen(new Vector3(0,10,0));
      await v.click((x1+x2)/2,(y1+y2)/2);await wait(150);await until(()=>!a.kernel.pending);
      const r=a.pm?.feature?.refs?.[0],line=r?.kind==='sketch'&&r.sketch===s3.id&&r.curve==='s1';
      const orange=(a.viewport.refGroup?.children||[]).some(o=>o.material?.color?.getHex?.()===0xf97316);
      await v.click(x2,y2);await wait(150);await until(()=>!a.kernel.pending);
      const r2=a.pm?.feature?.refs?.[1],point=r2?.kind==='sketch'&&r2.sketch===s3.id&&r2.point==='p2';
      if(!line||!orange||!point)missing.push(`the axis's 3D sketch picks (${Math.round(Math.hypot(x2-x1,y2-y1))} px long): ${JSON.stringify(a.pm?.feature?.refs)}, drawn orange ${orange}`);
      a.cancelPM();
    }
    // (Loft: manual connectors on 3D sketch profiles: a start vertex from the panel's list, and one clicked in the view)
    {
      await a.newDocument?.();closeModals();const doc=M.newDoc(),sq=(h,at)=>[[-h,at,-h],[h,at,-h],[h,at,h],[-h,at,h]];
      const mk=(pts)=>{const f=M.createFeature(doc,'sketch3d');f.pts=pts.map(([x,y,z],i)=>({id:'p'+(i+1),x,y,z}));f.segs=[0,1,2,3].map(i=>({id:'s'+(i+1),a:'p'+(i+1),b:'p'+((i+1)%4+1)}));doc.features.push(f);return f;};
      const A=mk(sq(10,0)),B=mk(sq(5,30)),lf=M.createFeature(doc,'loft',{profiles:[A.id,B.id],correspondenceMode:'manual',loftCorrespondence:{}});doc.features.push(lf);await a.setDoc(doc);await a.rebuild();
      a.editFeature(lf.id);await wait(200);await until(()=>!a.kernel.pending);
      const sel=document.querySelector('[data-loft-connector-point="1"]'),opts=sel?[...sel.options].map(o=>o.textContent):[];
      if(!sel||!opts.includes('Point 2')||document.querySelector('[data-loft-manual]')?.disabled)missing.push(`the Loft's connectors on 3D sketch profiles: ${opts.join(', ')||'none'}`);
      else{
        sel.value='p2';sel.dispatchEvent(new Event('change'));await wait(200);await until(()=>!a.kernel.pending);
        const c=a.pm.feature.loftCorrespondence?.[B.id];if(c?.point!=='p2'||a.result.errors.has(lf.id))missing.push(`the Loft's 3D connector from the list: ${JSON.stringify(c)} ${a.result.errors.get(lf.id)||''}`);
        a.activateLoftConnector(1);a.viewport.setStandardView('iso',false);a.viewport.zoomToFit(null,false);await wait(160);a.viewport.camera.updateMatrixWorld(true);
        const v=viewEvents();await v.click(...v.toScreen(new Vector3(5,30,5)));await wait(200);await until(()=>!a.kernel.pending);
        const c2=a.pm.feature.loftCorrespondence?.[B.id];if(c2?.point!=='p3'||a.result.errors.has(lf.id))missing.push(`the Loft's 3D connector clicked: ${JSON.stringify(c2)} ${a.result.errors.get(lf.id)||''}`);
      }
      a.cancelPM();
    }
    return {ok:!missing.length,detail:missing.length?`3D sketch inputs: ${missing.join('; ')}`:native.results.map(x=>x.name).join('; ')+'; listed in the panels (Reference Axis, Loft and the rest) and picked in the tree; an axis\'s 3D sketch line and point clicked in the view; Loft connectors on 3D sketch points, from the list and clicked'};
  },

  async 'print-joints'() {
    const {run}=await import('/tests/print-joint-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    // (Calibrate Fits: the test piece made on its own kernel, saved, the fits typed and kept in a copy of the profile)
    const a=window.app,prefs=a.ui.prefs;await a.newDocument?.();closeModals();
    const before=JSON.stringify(prefs.printProfiles||[]),cal=await a.calibrateFits();
    if(!cal||cal.bytes[0]!==0x50)return {ok:false,detail:'No fit test piece made'};
    const box=document.querySelector('[data-calibrate-fits]');if(!box)return {ok:false,detail:'No Calibrate Fits dialog'};
    const loose=box.querySelector('[data-fit="loose"]');loose.value='0.45';loose.dispatchEvent(new Event('change'));
    [...document.querySelectorAll('.modal-f button')].find(b=>/Save the fits/.test(b.textContent)).click();await wait(100);
    const p=a.printProfile(),ok=p.name==='PLA, 0.4 mm nozzle (calibrated)'&&p.fits.loose===0.45;
    prefs.printProfiles=JSON.parse(before);a.ui.savePrefs();delete a.doc.print;closeModals();
    return {ok,detail:ok?`${native.results.length} kernel cases (fit clearances on a pin, a hole and a face; a hinge; a bar split with dowels; Auto-Orient; the pegs), each to its numbers; Calibrate Fits kept in a copy of the profile`:`profile after calibrating: ${JSON.stringify(p)}`};
  },

  async 'print-shapes'() {
    const {run}=await import('/tests/print-shape-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    return {ok:true,detail:`${native.results.length} kernel cases (teardrop and flat-topped holes, the first-layer chamfer, a round facing down turned into a chamfer, bridging steps and a skin over a counterbore), each to its volume`};
  },

  async 'print-fasteners'() {
    const {run}=await import('/tests/print-fastener-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    // (the panel: Nut Pocket from the 3D Print tab, a click on the top face)
    const a=window.app,{fixture}=await import('/tests/print-fastener-cases.js'),d=fixture('nutPocket',{size:'M4'});d.doc.features.pop();
    await a.newDocument?.();closeModals();await a.setDoc(d.doc);await a.rebuild();
    a.startFeature('nutPocket');await wait(150);
    if(a.pickMode()!=='faces'||!document.querySelector('#pm select'))return {ok:false,detail:`Nut Pocket panel: pick mode ${a.pickMode()}`};
    a.cancelPM();
    return {ok:true,detail:`${native.results.length} kernel cases (nut pocket from the face, a captive slot, sized from the profile; insert holes; screw holes into plastic), each to its volume; the panel`};
  },

  async 'print-check-details'() {
    // the hole, pin and overhang checks: a 20 × 20 × 10 block with a Ø1 hole through it (under Ø1.5: fails), a Ø1.5 pin
    // 5 high on it (under Ø2: fails), and a wedge on one side whose underside faces down 60° from vertical (over 45°:
    // fails) next to one at 30° (fine)
    const a = window.app, P3 = await import('/js/print3d.js'), S = await import('/js/sketchmodel.js'), doc = M.newDoc();
    const poly = (sk, pts) => { const p = pts.map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % p.length])); };
    const s1 = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } }); poly(s1, [[-10, -10], [10, -10], [10, 10], [-10, 10]]);
    const h = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } }); S.addCircle(h, S.addPoint(h, -5, 0), 0.5);
    const pl = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 10 }), pin = M.createFeature(doc, 'sketch', { plane: { ref: pl.id } }); S.addCircle(pin, S.addPoint(pin, 5, 0), 0.75);
    // (wedges in the Front plane: x from 10 out, y: the underside 60° from vertical runs from (10, 4) to (10 + 6·tan60°… kept
    // short: out 3, down 3·cot60° = 1.732); the other at 30°: out 3, down 3·cot30° = 5.196)
    const w = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); poly(w, [[10, 10], [10, 10 - 3 / Math.tan(Math.PI / 3)], [13, 10]]);
    const w2 = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); poly(w2, [[-10, 10], [-13, 10], [-10, 10 - 3 / Math.tan(Math.PI / 6)]]);
    doc.features.push(s1, M.createFeature(doc, 'extrude', { sketch: s1.id, depth: 10 }), h, M.createFeature(doc, 'extrude', { sketch: h.id, op: 'cut', end: 'through2' }),
      pl, pin, M.createFeature(doc, 'extrude', { sketch: pin.id, depth: 5 }), w, M.createFeature(doc, 'extrude', { sketch: w.id, depth: 4, symmetric: true }), w2, M.createFeature(doc, 'extrude', { sketch: w2.id, depth: 4, symmetric: true }));
    doc.print = { R: P3.Y_UP };
    await a.newDocument?.(); closeModals(); await a.setDoc(doc); await a.rebuild();
    if (a.result.errors.size) return { ok: false, detail: JSON.stringify([...a.result.errors]) };
    const res = await a.checkPrintability(); closeModals(); a.viewport.setPointMarks('print', null);
    const t = res.findings.map((x) => `${x.level}: ${x.text}`), has = (re) => t.some((x) => re.test(x));
    const want = [/^fail: Hole Ø1 mm: under Ø1\.5 mm/, /^fail: Pin Ø1\.5 mm: under Ø2 mm/, /^fail: Overhang 60°: over the 45° limit/];
    const missing = want.filter((re) => !has(re)), stray = t.filter((x) => /Overhang 30/.test(x));
    return { ok: !missing.length && !stray.length, detail: missing.length || stray.length ? `missing ${missing.join(', ')}; stray ${stray}; got ${JSON.stringify(t)}` : t.filter((x) => /^fail/.test(x)).join('; ') };
  },

  async 'print-tab-checks'() {
    // 3D Print, phases 1 and 2: a T (a 40 × 20 × 10 block, a 64 × 20 × 2 shelf on it, Y up as the print's Z up): the
    // shelf's undersides are bridges 12 mm across (over the 10 mm limit), the support under them 2 × 240 × 10 mm³,
    // the volume 8000 + 2560 mm³ (13.09 g of PLA, 4.39 m of 1.75 mm filament); exported for printing it sits on the
    // bed (z 0 to 12) at its middle (110, 110); a hollowed cube's void found (16³ mm³)
    const a = window.app, P3 = await import('/js/print3d.js'), S = await import('/js/sketchmodel.js'), doc = M.newDoc();
    const rect = (sk, x0, z0, x1, z1) => { const p = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4])); };
    const s1 = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } }); rect(s1, -20, -10, 20, 10);
    const pl = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 10 }), s2 = M.createFeature(doc, 'sketch', { plane: { ref: pl.id } }); rect(s2, -32, -10, 32, 10);
    doc.features.push(s1, M.createFeature(doc, 'extrude', { sketch: s1.id, depth: 10 }), pl, s2, M.createFeature(doc, 'extrude', { sketch: s2.id, depth: 2 }));
    doc.print = { R: P3.Y_UP };
    await a.newDocument?.(); closeModals(); await a.setDoc(doc); await a.rebuild(); await wait(100);
    const bad = [], close = (x, y, t = 1e-6) => Math.abs(x - y) <= t;
    if (P3.allProfiles({}).length !== 4 || P3.profileFor(doc, {}).name !== 'PLA, 0.4 mm nozzle') bad.push('profiles');
    for (const n of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0.3, -0.5, 0.81]]) { const q = P3.turn(P3.faceDown(n), n.map((x) => x / Math.hypot(...n))); if (!close(q[2], -1, 1e-9)) bad.push(`faceDown ${n}`); }
    const res = await a.checkPrintability(); closeModals();
    const fails = res.findings.filter((x) => x.level === 'fail'), st = res.stats;
    if (fails.length !== 2 || !fails.every((x) => x.check === 'bridge' && /Bridge 12 mm/.test(x.text))) bad.push(`findings ${JSON.stringify(res.findings.map((x) => x.text))}`);
    if (!close(st.support, 4.8, 1e-6)) bad.push(`support ${st.support}`);
    if (!close(st.volume, 10.56, 1e-6) || !close(st.mass, 10.56 * 1.24, 1e-6) || !close(st.filament, 10.56 / (Math.PI * 0.0875 ** 2) / 100, 1e-6)) bad.push(`volume ${st.volume} mass ${st.mass} filament ${st.filament}`);
    if (!close(st.contact, 800, 1e-6)) bad.push(`contact ${st.contact}`);
    const stl = await a.kernel.exportBody('stl', null, {}, { print: { R: P3.Y_UP, bed: [220, 220] } }), dv = new DataView(stl.buffer, stl.byteOffset), n = dv.getUint32(80, true);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let t = 0; t < n; t++) for (let v = 1; v <= 3; v++) for (let c = 0; c < 3; c++) { const x = dv.getFloat32(84 + 50 * t + 12 * v + 4 * c, true); lo[c] = Math.min(lo[c], x); hi[c] = Math.max(hi[c], x); }
    if (!(n > 0) || !close(lo[2], 0, 1e-4) || !close(hi[2], 12, 1e-4) || !close((lo[0] + hi[0]) / 2, 110, 1e-4) || !close((lo[1] + hi[1]) / 2, 110, 1e-4) || !close(hi[0] - lo[0], 64, 1e-4)) bad.push(`STL ${n} triangles, ${lo} to ${hi}`);
    const mf = await a.kernel.exportBody('3mf', null, {}, { print: { R: P3.Y_UP, bed: [220, 220] } });
    if (mf[0] !== 0x50 || mf[1] !== 0x4b) bad.push('3MF is not a zip');
    a.overhangMap(); if (a.analysis?.kind !== 'overhang') bad.push('Overhang Map'); a.overhangMap();
    a.togglePrintBed(); if (!a.viewport.printBed || a.viewport.printBed.geometry.getAttribute('position').count < 50) bad.push('bed not drawn'); a.togglePrintBed();
    if (!document.querySelector('[data-tab="print"]') && !a.ui.toolbarTabs().some((t) => t.id === 'print')) bad.push('no 3D Print tab');
    // (the findings' numbered marks on the model, gone when another part comes to the front)
    const marks = () => a.viewport._marks?.get('print')?.els.length || 0;
    if (!marks()) bad.push('no marks on the findings');
    // a closed void: a 20 mm cube hollowed 2 thick
    const h = M.newDoc(), hs = M.createFeature(h, 'sketch', { plane: { ref: 'front' } }); rect(hs, -10, -10, 10, 10);
    h.features.push(hs, M.createFeature(h, 'extrude', { sketch: hs.id, depth: 20 }), M.createFeature(h, 'shell', { faces: [], thickness: 2 }));
    await a.setDoc(h); await a.rebuild();
    if (marks()) bad.push('the marks stayed on another part');
    const cav = await a.kernel.request('printCavities', {});
    if (cav.length !== 1 || !close(cav[0].volume, 4096, 1e-6)) bad.push(`cavities ${JSON.stringify(cav)}`);
    return { ok: !bad.length, detail: bad.length ? bad.join('; ') : `2 bridges of 12 mm found, support ${st.support} cm³, ${+st.volume.toFixed(2)} cm³ = ${+st.mass.toFixed(2)} g, ${+st.filament.toFixed(2)} m of filament; exported on the bed (z 0 to 12, centred); the overhang map and the bed; the marks cleared on another part; a hollow cube's void 4096 mm³` };
  },

  async 'loft-more-connectors-panel'() {
    // the Profile Correspondence panel's Add connector / remove buttons: one more connector on each square profile
    // builds (the same square, 2000 mm³), one removed again leaves the counts unequal and the loft says so
    const {fixture}=await import('/tests/loft-correspondence-cases.js'),LC=await import('/js/loftcorrespondence.js'),LR=await import('/js/loftrefs.js');
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture();d.profiles.forEach((ref,i)=>{d.feature.loftCorrespondence[LR.refKey(ref)]={point:d.sources[i].points[0]};});
    await a.newDocument?.();closeModals();await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    for(const i of [0,1]){const add=document.querySelector(`[data-loft-connector-extra-add="${i}"]`);if(!add)return {ok:false,detail:`No Add connector for profile ${i+1}`};add.click();await settle();}
    const counts=d.profiles.map(ref=>LC.connectionFor(a.pm.feature,ref)?.extra?.length);
    if(counts.join()!=='1,1'||a.result.errors.size)return {ok:false,detail:`After adding: ${counts} extra connectors, errors ${JSON.stringify([...a.result.errors])}`};
    const built=await a.kernel.rebuild(a.doc),m=(await a.kernel.request('measure',{refs:[{kind:'body',id:built.body.bodies.at(-1).id}]})).items[0];
    if(Math.abs(m.volume-2000)>1e-6)return {ok:false,detail:`Volume ${m.volume}, not 2000`};
    document.querySelector('[data-loft-connector-extra-remove="0:0"]').click();await settle();
    const err=[...a.result.errors.values()].join(' ');a.cancelPM();
    return {ok:/same number of connectors/.test(err),detail:`a connector added on each square (2000 mm³ as before); one removed: "${err}"`};
  },

  async 'loft-manual-correspondence'() {
    const {run,fixture}=await import('/tests/loft-correspondence-cases.js'),LC=await import('/js/loftcorrespondence.js'),S=await import('/js/sketchmodel.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const volume=async()=>{const built=await a.kernel.rebuild(a.doc),id=built.body?.bodies?.at(-1)?.id;if(!id)throw new Error('No built loft: '+JSON.stringify(built.errors));const m=(await a.kernel.request('measure',{refs:[{kind:'body',id}]})).items[0].volume;await a.rebuild();return m;};
    const drag=async(from,to)=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);const p=ev.toScreen(new Vector3(...from)),q=ev.toScreen(new Vector3(...to));ev.fire('pointerdown',...p,{button:0,buttons:1});await wait(30);ev.fire('pointermove',...q,{button:0,buttons:1});await wait(30);ev.fire('pointerup',...q,{button:0,buttons:0});await settle();};
    const data=fixture();data.feature.correspondenceMode='auto';await a.newDocument?.();closeModals();await a.setDoc(data.doc);a.editFeature(data.feature.id);await settle();
    if(document.querySelector('[data-loft-manual]').checked)return {ok:false,detail:'Legacy automatic loft was changed on edit'};
    const manual=document.querySelector('[data-loft-manual]');manual.checked=true;manual.dispatchEvent(new Event('change'));await settle();
    let graph=a.loftConnectionGraph();if(!graph||graph.sections[0].points.length!==4||a.viewport.loftConnectionGroup.children.length<3)return {ok:false,detail:'Four numbered connector chains were not shown'};
    const first=[...graph.sections[1].points[0]],target=[...graph.sections[1].points[1]],ref=data.profiles[1];
    a.viewport.setStandardView('iso',false);a.viewport.zoomToFit(null,false);await wait(160);
    document.querySelector('[data-loft-connector-pick="1"]').click();await click(target);
    if(a.result.errors.size||a.pm.loftConnector||!LC.connectionFor(a.pm.feature,ref)?.point||Math.abs(await volume()-4000/3)>0.001)return {ok:false,detail:'Actual connector start pick did not change solid correspondence: '+JSON.stringify({errors:[...a.result.errors],feature:a.pm.feature,target})};
    graph=a.loftConnectionGraph();await drag(graph.sections[1].points[0],first);
    if(a.result.errors.size||Math.abs(await volume()-2000)>0.001)return {ok:false,detail:'Dragging the connector back did not restore the prism: '+JSON.stringify([...a.result.errors])};
    const point=LC.connectionFor(a.pm.feature,ref).point;document.querySelector('[data-loft-connector-pick="1"]').click();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    if(!a.pm||a.pm.loftConnector)return {ok:false,detail:'Escape cancelled the feature instead of the connector pick'};
    await a.okPM();a.undo();await a.rebuild();if(M.findFeature(a.doc,data.feature.id).correspondenceMode!=='auto')return {ok:false,detail:'Undo did not restore automatic mode'};a.redo();await a.rebuild();
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(data.feature.id);await settle();
    if(LC.connectionFor(a.pm.feature,ref)?.point!==point)return {ok:false,detail:'Saved connector anchor was not restored'};
    document.querySelector('[data-loft-list="profiles"] .li:nth-child(2) [data-loft-action="up"]').click();await settle();
    if(LC.connectionFor(a.pm.feature,ref)?.point!==point||a.result.errors.size)return {ok:false,detail:'Reordering lost the stable profile connector'};
    a.cancelPM();await a.rebuild();if(M.findFeature(a.doc,data.feature.id).profiles[0].sketch!==data.profiles[0].sketch)return {ok:false,detail:'Cancel did not restore profile order'};
    const top=M.findFeature(a.doc,data.sources[1].sk.id);await a.enterSketch(top,false);for(const p of a.sketcher.f.points)p.x*=2;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    if(a.result.errors.size||Math.abs(await volume()-3000)>0.001)return {ok:false,detail:'Source edits broke the stable connector anchor'};
    const circle=fixture({circle:true});await a.setDoc(circle.doc);a.editFeature(circle.feature.id);await settle();
    let input=document.querySelector('[data-loft-connector-angle="1"] input');input.value='90';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();
    if(a.result.errors.size||Math.abs(await volume()-4000*Math.PI/3)>0.01)return {ok:false,detail:'Circular seam angle was not applied geometrically'};
    a.viewport.setStandardView('iso',false);a.viewport.zoomToFit(null,false);await wait(160);graph=a.loftConnectionGraph();await drag(graph.sections[1].points[0],[10,0,20]);
    if(a.result.errors.size||Math.abs(await volume()-2000*Math.PI)>0.01)return {ok:false,detail:'Dragging a circular seam did not update its angle'};
    a.cancelPM();await a.rebuild();
    const surface=fixture({type:'surfLoft',open:true});await a.setDoc(surface.doc);a.editFeature(surface.feature.id);await settle();const reverse=document.querySelector('[data-loft-connector-reverse="1"]');reverse.checked=true;reverse.dispatchEvent(new Event('change'));await settle();
    if(a.result.errors.size||a.loftConnectionGraph().sections[1].points[0][1]!==10)return {ok:false,detail:'Open surface reverse traversal failed'};
    document.querySelector('[data-loft-connector-reset]').click();await settle();if(a.loftConnectionGraph()||document.querySelector('[data-loft-manual]').checked)return {ok:false,detail:'Reset did not restore full automatic behavior'};
    a.cancelPM();await a.rebuild();
    return {ok:true,detail:JSON.stringify({native,ui:'real start-point picks and endpoint drags, circle seam angle and drag, open surface reverse, reorder, source edits, undo/redo, serialization, Escape, cancel and Automatic reset'})};
  },

  async 'loft-canvas-selection'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    document.querySelectorAll('.modal-back .modal-h .x').forEach((b) => b.click());
    await a.newDocument?.(); closeModals();
    const d = M.newDoc(), plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 30 }); d.features.push(plane);
    const sources = [];
    for (const ref of ['top', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref }, visible: false });
      S.addCircle(sk, 'O', 10); S.addCircle(sk, S.addPoint(sk, 50, 0), 5); d.features.push(sk); sources.push(sk);
    }
    await a.setDoc(d); a.startFeature('loft'); await a.rebuild();
    const f = a.pm.feature;
    if (f.profiles.length || !document.querySelector('[data-loft-slot="profiles"]')) return { ok: false, detail: 'Loft did not start with a canvas profile selector' };
    a.viewport.setStandardView('iso', false); a.viewport.camera.zoom = 2; a.viewport.camera.updateProjectionMatrix(); a.viewport.camera.updateMatrixWorld(true);
    const v = viewEvents();
    for (const sk of sources) {
      const frame = a.result.sketches.get(sk.id).frame, p = frame.o.clone().addScaledVector(frame.u, 10);
      await v.click(...v.toScreen(p));
    }
    await a.rebuild();
    if (f.profiles.length !== 2 || f.profiles.some((r) => r.kind !== 'sketchContour' || r.curves.length !== 1) || a.result.errors.size || !a.result.preview) return { ok: false, detail: `Canvas selection failed: ${JSON.stringify(f.profiles)}; ${JSON.stringify([...a.result.errors])}` };
    if (document.querySelectorAll('[data-loft-label]').length !== 2) return { ok: false, detail: 'Viewport profile labels are missing' };
    const first = JSON.stringify(f.profiles[0]);
    document.querySelector('[data-loft-list="profiles"] [data-loft-action="down"]').click();
    if (JSON.stringify(f.profiles[1]) !== first) return { ok: false, detail: 'Profile order could not be changed' };
    document.querySelector('[data-loft-slot="guides"]').click();
    if (a.pm.loftSlot !== 'guides') return { ok: false, detail: 'Guide and profile pick modes are not separate' };
    document.querySelector('[data-loft-slot="profiles"]').click();
    const cb = document.querySelector('[data-loft-chain]'); cb.checked = false; cb.dispatchEvent(new Event('change'));
    const frame = a.result.sketches.get(sources[0].id).frame, p = frame.o.clone().addScaledVector(frame.u, 50).addScaledVector(frame.v, 5);
    await v.click(...v.toScreen(p));
    if (a.pm.loftDraft?.curves.length !== 1 || f.profiles.length !== 2) return { ok: false, detail: 'Manual selection mutated the feature before confirmation' };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (!a.pm || a.pm.loftDraft || f.profiles.length !== 2) return { ok: false, detail: `Escape state: ${JSON.stringify({ pm: a.pm?.kind, draft: a.pm?.loftDraft, count: f.profiles.length, modal: !!document.querySelector('.modal-back'), mode: a.mode })}` };
    await v.click(...v.toScreen(p)); document.querySelector('[data-loft-finish]').click();
    if (f.profiles.length !== 3 || a.pm.loftDraft) return { ok: false, detail: 'Manual contour could not be confirmed' };
    document.querySelector('[data-loft-list="profiles"] .li:last-child [data-loft-action="remove"]').click();
    await a.okPM();
    if (a.pm || document.querySelector('[data-loft-label]') || sources.some((s) => s.visible !== false)) return { ok: false, detail: 'Accept left selection labels or changed source visibility' };
    a.undo(); await a.rebuild(); if (a.doc.features.some((q) => q.id === f.id)) return { ok: false, detail: 'Created loft could not be undone' };
    a.redo(); await a.rebuild(); if (!a.doc.features.find((q) => q.id === f.id)?.profiles.every((r) => r.kind === 'sketchContour')) return { ok: false, detail: 'Redo lost contour references' };
    a.editFeature(f.id); await a.rebuild(); a.pm.feature.profiles.pop(); a.cancelPM(); await a.rebuild();
    if (a.doc.features.find((q) => q.id === f.id).profiles.length !== 2) return { ok: false, detail: 'Cancel failed to restore edited contour references' };
    return { ok: true, detail: 'Native canvas picks from hidden source sketches, separate slots, numbered highlights, reorder/remove, manual confirmation/Escape, visibility, accept/cancel and undo/redo' };
  },

  async 'sketch-grouped-tools'() {
    const a = window.app, prefs = a.ui.tbPrefs(), previous = prefs.sketchLayout, previousVariants=structuredClone(prefs.sketchVariants);
    try {
      prefs.sketchVariants={};
      await a.newDocument?.(); closeModals();
      const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } }); a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
      a.ui.showToolbarCustomize('sketch');
      const select = document.querySelector('[data-sketch-layout]');
      if (!select) return { ok: false, detail: 'Missing layout option' };
      const keys = a.ui.currentKeys('sketch').join(',');
      select.value = 'grouped'; select.dispatchEvent(new Event('change'));
      document.querySelector('.modal-back .modal-h .x').click();
      if (document.querySelectorAll('#cm-buttons [data-group]').length !== 5 || document.querySelector('#cm-buttons [data-key="tool-midline"]')) return { ok: false, detail: 'Tools were not grouped' };
      const primary=group=>document.querySelector(`[data-group="sketch-group-${group}"] [data-sketch-primary]`),arrow=group=>document.querySelector(`[data-sketch-variants="sketch-group-${group}"]`);
      a.ui.closeContext();primary('line').click();
      if(a.sketcher.tool!=='line'||!document.querySelector('#ctxmenu').hidden)return {ok:false,detail:'Primary click opened a menu instead of starting the tool'};
      arrow('slot').click();
      if (document.querySelectorAll('#ctxmenu .mi').length !== 5) return { ok: false, detail: 'Slot flyout did not expose five variants' };
      if(a.sketcher.tool!=='line')return {ok:false,detail:'Arrow changed the active tool'};
      arrow('line').click();
      [...document.querySelectorAll('#ctxmenu .mi')].find((q) => q.textContent.includes('Midpoint Line')).click();
      if (a.sketcher.tool !== 'midline' || !document.querySelector('[data-group="sketch-group-line"]').classList.contains('active')) return { ok: false, detail: 'Flyout did not activate the variant' };
      a.sketcher.setTool('select');primary('line').click();
      if(a.sketcher.tool!=='midline'||!primary('line').textContent.includes('Midpoint Line')||!document.querySelector('#ctxmenu').hidden)return {ok:false,detail:'Primary did not reuse the last variant'};
      for(const [group,tool] of [['line','centerline'],['rectangle','crect'],['arc','arc3'],['spline','cspline'],['slot','arcslot3']]){
        arrow(group).click();const label=(await import('/js/sketcher.js')).SKETCH_TOOLS[tool].label;
        [...document.querySelectorAll('#ctxmenu .mi')].find(q=>q.textContent.includes(label)).click();
        const variant=document.querySelector(`[data-sketch-tool-variant="${group}"]`);
        if(variant?.value!==tool||prefs.sketchVariants[group]!==tool)return {ok:false,detail:group+': menu and Property Panel disagree'};
        const other=[...variant.options].find(o=>o.value!==tool).value;variant.value=other;variant.dispatchEvent(new Event('change'));
        a.sketcher.setTool('select');primary(group).click();
        if(a.sketcher.tool!==other||document.querySelector(`[data-sketch-tool-variant="${group}"]`)?.value!==other)return {ok:false,detail:group+': Property Panel choice was not reused'};
      }
      a.sketcher.setTool('midline');a.sketcher.setTool('select');primary('line').click();
      if(a.sketcher.tool!=='midline')return {ok:false,detail:'Activation outside the flyout was not remembered'};
      primary('line').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
      if(document.querySelector('#ctxmenu').hidden||document.querySelectorAll('#ctxmenu .mi').length!==3)return {ok:false,detail:'Keyboard menu access failed'};a.ui.closeContext();
      const {platform}=await import('/js/platform.js');await platform.setPrefs(a.ui.prefs);const saved=await platform.getPrefs();
      if(saved.toolbars?.sketchVariants?.line!=='midline')return {ok:false,detail:'Last variant was not saved in preferences'};
      const filtered=a.ui.groupSketchTools([{id:'tool-line',label:'Line',icon:'line'},{id:'tool-midline',label:'Midpoint Line',icon:'line',disabled:true}]);
      if(filtered[0].primary.id!=='tool-line')return {ok:false,detail:'A disabled remembered variant blocked the default tool'};
      prefs.sketchLayout = 'expanded'; a.ui.renderCommandManager();
      if (!document.querySelector('#cm-buttons [data-key="tool-midline"]') || a.ui.currentKeys('sketch').join(',') !== keys) return { ok: false, detail: 'Switching layout changed toolbar customization' };
      const variant=document.querySelector('[data-sketch-tool-variant="line"]');variant.value='centerline';variant.dispatchEvent(new Event('change'));
      if(a.sketcher.tool!=='centerline'||prefs.sketchVariants.line!=='centerline')return {ok:false,detail:'Property Panel selector failed in expanded layout'};
      return { ok: true, detail: 'Split primary/arrow behavior, five variant families, Property Panel synchronization, saved last choice, keyboard access, disabled fallback and preserved expanded ordering' };
    } finally { prefs.sketchLayout = previous; prefs.sketchVariants=previousVariants;a.ui.savePrefs(); a.ui.renderCommandManager(); }
  },

  async 'sketch-new-drawing-tools'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const draw = async (tool, points, construction = false) => {
      await a.newDocument?.(); closeModals();
      const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } }); a.doc.features.push(f); a.commit(); await a.enterSketch(f, true); await wait(100);
      const sk = a.sketcher; sk.autoRelations = false; sk.normalTo(false);
      a.viewport.camera.zoom = 3; a.viewport.camera.updateProjectionMatrix(); a.viewport.camera.updateMatrixWorld(true);
      sk.setTool(tool);
      if (construction) { const cb = document.querySelector('[data-construction-mode]'); cb.checked = true; cb.dispatchEvent(new Event('change')); }
      const v = viewEvents();
      for (const [x, y] of points) { const w = sk.frame.o.clone().addScaledVector(sk.frame.u, x).addScaledVector(sk.frame.v, y); const xy = v.toScreen(w); v.fire('pointermove', ...xy); await v.click(...xy); }
      return { f, sk };
    };
    let { f, sk } = await draw('midline', [[10, 10], [40, 10]], true);
    const line = f.curves.find((c) => c.type === 'line'), mid = f.constraints.find((k) => k.type === 'midpoint');
    if (!line?.construction || !mid || Math.abs(S.getPoint(f, line.p1).x + 20) > 1e-5 || !sk.solveOk) return { ok: false, detail: `Midpoint line or preconstruction failed: ${JSON.stringify({ line, mid, points: f.points, tool: sk.tool, draw: sk.draw, ok: sk.solveOk })}` };
    sk.sel = new Set([line.id]); sk.toggleConstruction();
    if (line.construction) return { ok: false, detail: 'Postcreation construction toggle regressed' };
    sk.undo(); if (!f.curves[0].construction) return { ok: false, detail: 'Construction toggle did not undo' };
    const cases = [
      ['slot', [[10, 10], [50, 10], [30, 18]]],
      ['cslot', [[10, 10], [50, 10], [30, 18]]],
      ['oslot', [[10, 10], [70, 10], [30, 18]]],
      ['arcslot', [[10, 10], [50, 10], [10, 50], [10, 58]]],
      ['arcslot', [[10, 10], [50, 10], [10, -30], [10, -38]]],
      ['arcslot3', [[50, 10], [10, 50], [38, 38], [10, 58]]],
      ['arcslot3', [[50, 10], [10, 50], [-30, 10], [10, 58]]],
    ];
    for (const [tool, points] of cases) {
      ({ f, sk } = await draw(tool, points));
      const outline = f.curves.filter((c) => !c.construction);
      if (!sk.solveOk || outline.length !== 4 || S.profileLoops(f).length !== 1) return { ok: false, detail: `${tool}: solve=${sk.solveOk}, outline=${outline.length}, loops=${S.profileLoops(f).length}` };
      const dof = V.analyzeSketch(f, sk.ev).dofDefined, expected = tool.startsWith('arcslot') ? 6 : 5;
      if (dof !== expected) return { ok: false, detail: `${tool}: ${dof} freedoms instead of ${expected}; unexpected helper freedoms` };
      const before = sk.snapshotData(); sk.undo(); if (f.curves.length) return { ok: false, detail: `${tool}: undo left geometry` }; sk.redo();
      if (sk.snapshotData() !== before) return { ok: false, detail: `${tool}: redo changed geometry` };
      a.exitSketch(true); await a.rebuild();
      if (a.result.errors.size) return { ok: false, detail: `${tool}: kernel rebuild failed` };
      const extrude = M.createFeature(a.doc, 'extrude', { sketch: f.id, depth: 3 }); a.doc.features.push(extrude); await a.rebuild();
      if (a.result.errors.size || !a.result.body) return { ok: false, detail: `${tool}: closed slot did not produce a solid: ${JSON.stringify([...a.result.errors])}` };
    }
    ({ f, sk } = await draw('arcslot', [[10, 10], [50, 10], [10, 50], [10, 58]], true));
    if (f.curves.some((c) => !c.construction) || S.profileLoops(f).length) return { ok: false, detail: 'Construction arc slot contributed a profile' };
    if (S.slotLayout('oslot', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 6 }]) || S.slotLayout('arcslot3', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }])) return { ok: false, detail: 'Invalid slot accepted' };
    if (S.slotLayout('arcslot', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 9.99, y: 0.1 }, { x: 12, y: 0 }], -6.27)) return { ok: false, detail: 'Overlapping major-arc caps accepted' };
    return { ok: true, detail: 'Midpoint line, pre/post construction, five closed tangent slot variants, undo/redo, kernel rebuild and degenerate-input rejection' };
  },

  async 'sketch-parametric-offset'() {
    const {run}=await import('/tests/sketch-offset-cases.js'),math=run();if(!math.ok)return {ok:false,detail:math};
    const a=window.app,S=await import('/js/sketchmodel.js');await a.newDocument?.();closeModals();
    const d=M.newDoc(),f=M.createFeature(d,'sketch',{plane:{ref:'front'}}),p=[[0,0],[40,0],[40,30],[0,30]].map(q=>S.addPoint(f,...q));p.forEach((id,i)=>S.addLine(f,id,p[(i+1)%4]));d.features.push(f);await a.setDoc(d);await a.enterSketch(f,true);await wait(100);const sk=a.sketcher;sk.setTool('offset');
    sk.offsetChain=false;if(sk.offsetSketchChain(f.curves[0].id).items.length!==1)return {ok:false,detail:'Individual selection ignored'};sk.offsetChain=true;if(sk.offsetSketchChain(f.curves[0].id).items.length!==4)return {ok:false,detail:'Chain selection failed'};
    const mode=document.querySelector('[data-offset-mode]');mode.value='both';mode.dispatchEvent(new Event('change'));
    sk.offsetDistance='3';sk.offsetTyped=true;const before=sk.snapshotData();sk.offsetClick({x:20,y:0});sk.offsetClick({x:20,y:3});
    if(!sk.solveOk||f.constraints.filter(k=>k.type==='offsetGeometry').length!==2||f.constraints.filter(k=>k.kind==='offset').length!==1)return {ok:false,detail:'Both sides did not share one driving dimension'};
    sk.closeModify();sk.undo();if(sk.snapshotData()!==before)return {ok:false,detail:'Undo did not remove offset'};sk.redo();if(f.constraints.filter(k=>k.type==='offsetGeometry').length!==2)return {ok:false,detail:'Redo lost parametric offset'};
    const dimension=f.constraints.find(k=>k.kind==='offset');dimension.value='2+2';if(!sk.solve().ok)return {ok:false,detail:'Expression dimension failed'};
    const group=f.constraints.find(k=>k.type==='offsetGeometry'),SO=await import('/js/sketchoffset.js'),expected=SO.targets(f,group,4);for(const [id,q] of Object.entries(expected.points)){const p=S.getPoint(f,id);if(Math.hypot(p.x-q[0],p.y-q[1])>1e-5)return {ok:false,detail:'Edited dimension did not drive both offsets'};}
    // Publish a standalone offset contour to the native kernel and check its area.
    const native=M.newDoc(),sf=M.createFeature(native,'sketch',{plane:{ref:'front'}}),pp=[[0,0],[40,0],[40,30],[0,30]].map(q=>S.addPoint(sf,...q));pp.forEach((id,i)=>S.addLine(sf,id,pp[(i+1)%4],true));const ch=S.chainOf(sf,sf.curves[0].id);SO.build(sf,ch,[-2],{construction:false});native.features.push(sf,M.createFeature(native,'extrude',{sketch:sf.id,depth:5}));
    a.exitSketch(false);await a.setDoc(native);await a.rebuild();if(a.result.errors.size||!a.result.body)return {ok:false,detail:'Native offset contour rebuild failed: '+JSON.stringify([...a.result.errors])};
    const volume=(await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.bodies[0].id}]})).items[0].volume;if(Math.abs(volume-44*34*5)>.001)return {ok:false,detail:'Native offset volume '+volume};
    const curved=M.newDoc(),cs=M.createFeature(curved,'sketch',{plane:{ref:'front'}}),cp=[[0,0],[40,0],[40,30],[0,30]].map(q=>S.addPoint(cs,...q));S.addLine(cs,cp[0],cp[1],true);S.addLine(cs,cp[1],cp[2],true);S.addCtrlSpline(cs,[cp[2],S.addPoint(cs,30,35),S.addPoint(cs,10,35),cp[3]],3,true);S.addLine(cs,cp[3],cp[0],true);SO.build(cs,SO.chainOf(cs,cs.curves[0].id),[-2],{construction:false});curved.features.push(cs,M.createFeature(curved,'extrude',{sketch:cs.id,depth:5}));await a.setDoc(curved);await a.rebuild();
    if(a.result.errors.size||!a.result.body)return {ok:false,detail:'Native mixed spline offset extrusion failed: '+JSON.stringify([...a.result.errors])};const curvedVolume=(await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.bodies[0].id}]})).items[0].volume;
    return {ok:curvedVolume>volume&&curvedVolume<10000,detail:{math,nativeVolume:volume,curvedVolume}};
  },

  async 'sketch-line-spline-tangent'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),V=await import('/js/solver.js');
    const fixture=(kind='ctrl',end=0)=>{
      const d=M.newDoc(),f=M.createFeature(d,'sketch',{plane:{ref:'front'}});d.features.push(f);
      const p=[[0,0],[10,4],[20,14],[30,20]].map(q=>S.addPoint(f,...q));
      const sp=kind==='ctrl'?S.addCtrlSpline(f,p,3,false,false,[1,2,3,1]):kind==='fit'?S.addFitSpline(f,p):S.addSpline(f,p);
      const endpoint=p[end?3:0],q=S.getPoint(f,endpoint),lp=S.addPoint(f,q.x-20,q.y),line=S.addLine(f,lp,endpoint);
      for(const id of [lp,endpoint]){const t=S.getPoint(f,id);S.addRel(f,'fix',[id],{x:t.x,y:t.y});}
      return {d,f,sp,line,endpoint};
    };
    const parallel=(f,sp,line,end)=>{const c=S.getCurve(f,sp),pieces=S.splinePieces(f,c),g=end===c.p1?pieces[0]:pieces.at(-1),u=end===c.p1?[g.c1[0]-g.a[0],g.c1[1]-g.a[1]]:[g.b[0]-g.c2[0],g.b[1]-g.c2[1]],l=S.getCurve(f,line),p=S.getPoint(f,l.p1),q=S.getPoint(f,l.p2);return Math.hypot(...u)>1e-6&&Math.abs(u[0]*(q.y-p.y)-u[1]*(q.x-p.x))/(Math.hypot(...u)*Math.hypot(q.x-p.x,q.y-p.y))<1e-6;};
    for(const kind of ['ctrl','fit','legacy'])for(const end of [0,1]){
      const {f,sp,line,endpoint}=fixture(kind,end);S.addRel(f,'tangent',[line,sp,endpoint]);
      const r=V.solveSketch(f,Number);if(!r.ok||!parallel(f,sp,line,endpoint))return {ok:false,detail:{kind,end,r}};
      const saved=JSON.parse(JSON.stringify(f));if(!V.solveSketch(saved,Number).ok||!parallel(saved,sp,line,endpoint))return {ok:false,detail:'Serialization lost tangent'};
      const fixedLine=S.getCurve(saved,line),source=saved.constraints.find(k=>k.type==='fix'&&k.refs[0]===fixedLine.p1);source.y-=8;
      if(!V.solveSketch(saved,Number).ok||!parallel(saved,sp,line,endpoint)||saved.constraints.find(k=>k.type==='tangent').refs[2]!==endpoint)return {ok:false,detail:'Tangent did not follow line edits with a stable endpoint'};
    }
    await a.newDocument?.();closeModals();const {d,f,sp,line,endpoint}=fixture();await a.setDoc(d);await a.enterSketch(f,true);await wait(100);
    const sk=a.sketcher;sk.sel=new Set([sp,line]);a.ui.renderPM();
    const button=[...document.querySelectorAll('#pm button')].find(b=>b.title==='Tangent');if(!button)return {ok:false,detail:'Line + control spline did not offer Tangent'};
    const before=sk.snapshotData();button.click();if(!sk.solveOk||!parallel(f,sp,line,endpoint)||!f.constraints.some(k=>k.type==='tangent'&&k.refs[2]===endpoint))return {ok:false,detail:'UI tangent failed'};
    sk.undo();if(sk.snapshotData()!==before)return {ok:false,detail:'Undo changed original spline'};sk.redo();if(!parallel(f,sp,line,endpoint))return {ok:false,detail:'Redo lost tangent'};
    // A fixed incompatible endpoint handle must be refused without changing the sketch.
    sk.undo();const c=S.getCurve(f,sp),h=S.getPoint(f,c.pts[1]);S.addRel(f,'fix',[h.id],{x:h.x,y:h.y});sk.solve();const locked=sk.snapshotData();
    if(sk.tryAddConstraints([['tangent',[line,sp,endpoint]]],{quiet:true})||sk.snapshotData()!==locked)return {ok:false,detail:'Conflicting tangent was not rejected atomically'};
    const ambiguous=fixture(),l=S.getCurve(ambiguous.f,ambiguous.line);l.p1=S.addPoint(ambiguous.f,-10,10);l.p2=S.addPoint(ambiguous.f,40,10);
    let rejected=false;try{S.lineSplineTangentEnd(ambiguous.f,ambiguous.line,ambiguous.sp);}catch{rejected=true;}
    if(!rejected||S.lineSplineTangentEnd(ambiguous.f,ambiguous.line,ambiguous.sp,ambiguous.endpoint)!==ambiguous.endpoint)return {ok:false,detail:'Ambiguous endpoint not handled'};
    a.exitSketch(false);return {ok:true,detail:'Control/rational, fit and legacy spline tangents at both ends; Property panel command, stable endpoint refs, persistence, undo/redo, ambiguity and conflict rejection'};
  },

  async 'sketch-fit-spline-handles'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } }); a.doc.features.push(f); a.commit(); await a.enterSketch(f, true); await wait(100);
    const sk = a.sketcher; sk.autoRelations = false; sk.normalTo(false);
    a.viewport.camera.zoom = 3; a.viewport.camera.updateProjectionMatrix(); a.viewport.camera.updateMatrixWorld(true);
    sk.setTool('spline'); const v = viewEvents();
    for (const [x, y] of [[10, 10], [40, 40], [70, 10]]) {
      const w = sk.frame.o.clone().addScaledVector(sk.frame.u, x).addScaledVector(sk.frame.v, y); const xy = v.toScreen(w); v.fire('pointermove', ...xy); await v.click(...xy);
    }
    sk.endDraw(true); sk.setTool('select');
    const c = f.curves.find((c) => c.type === 'spline');
    if (!c?.handles || c.handles.length !== 3 || f.curves.filter((q) => q.fitHandle).length !== 3) return { ok: false, detail: 'Drawing did not create fit points and tangent handles' };
    const H = S.getPoint(f, c.handles[0]), before = sk.snapshotData();
    sk.startDrag({ kind: 'point', id: H.id }, { x: H.x, y: H.y }); sk.dragMove({ x: 23, y: 29 }, { x: 0, y: 0 }); sk.pointerUp({});
    let pcs = S.splinePieces(f, c);
    if (Math.hypot(pcs[0].c1[0] - 23, pcs[0].c1[1] - 29) > 1e-6 || Math.hypot(pcs[0].b[0] - 40, pcs[0].b[1] - 40) > 1e-6 || Math.hypot(pcs[0].b[0] - pcs[0].c2[0] - (pcs[1].c1[0] - pcs[1].a[0]), pcs[0].b[1] - pcs[0].c2[1] - (pcs[1].c1[1] - pcs[1].a[1])) > 1e-6) return { ok: false, detail: 'Handle drag failed to preserve interpolation or tangent continuity' };
    sk.undo(); if (sk.snapshotData() !== before) return { ok: false, detail: 'Handle drag did not undo' }; sk.redo();
    const point = S.getPoint(f, c.pts[1]), handle = S.getPoint(f, c.handles[1]), oldVector = [handle.x - point.x, handle.y - point.y];
    sk.startDrag({ kind: 'point', id: point.id }, { ...point }); sk.dragMove({ x: 40, y: 45 }, { x: 0, y: 0 }); sk.pointerUp({});
    if (Math.hypot(handle.x - point.x - oldVector[0], handle.y - point.y - oldVector[1]) > 1e-6) return { ok: false, detail: 'Fit-point drag left its handle behind' };
    for (const id of c.pts) { const q = S.getPoint(f, id); S.addRel(f, 'fix', [id], { x: q.x, y: q.y }); }
    if (V.analyzeSketch(f, sk.ev).dofDefined !== 6) return { ok: false, detail: 'Free handle directions/strengths were incorrectly ignored as construction-line slides' };
    for (const id of c.handles.slice(1)) { const q = S.getPoint(f, id); S.addRel(f, 'fix', [id], { x: q.x, y: q.y }); }
    sk.changed(); const leg = f.curves.find((q) => q.fitHandle && q.p2 === c.handles[0]);
    if (!sk.tryAddConstraints([['horizontal', [leg.id]], ['dim', [c.pts[0], c.handles[0]], { kind: 'distance', value: 12 }]], { quiet: true }) || V.analyzeSketch(f, sk.ev).dofDefined !== 0) return { ok: false, detail: 'Tangent handles could not be dimensioned and fully constrained' };
    const saved = JSON.parse(JSON.stringify(f)); pcs = S.splinePieces(saved, S.getCurve(saved, c.id));
    if (Math.abs(pcs[0].c1[0] - 22) > 1e-6 || Math.abs(pcs[0].c1[1] - 10) > 1e-6) return { ok: false, detail: 'Handle length/direction or serialization failed' };
    const copy = JSON.parse(JSON.stringify(f)), copied = S.copyItems(copy, [c.id], (x, y) => [x + 100, y]);
    const copySpline = S.getCurve(copy, copied[0]);
    if (!copySpline.handles || Math.abs(S.splinePieces(copy, copySpline)[0].c1[0] - 122) > 1e-6) return { ok: false, detail: 'Copy lost tangent handles' };
    const mirror = JSON.parse(JSON.stringify(f)), axis = S.addLine(mirror, S.addPoint(mirror, 0, -100), S.addPoint(mirror, 0, 100), true);
    S.mirrorItems(mirror, [c.id], axis);
    const mirrored = mirror.curves.find((q) => q.type === 'spline' && q.id !== c.id);
    if (!mirrored?.handles || Math.abs(S.splinePieces(mirror, mirrored)[0].c1[0] + 22) > 1e-6 || !V.solveSketch(mirror, sk.ev).ok) return { ok: false, detail: 'Mirror lost tangent handles' };
    const block = S.blockData(f, [c.id]), pasted = S.pasteItems(copy, block, 0, 0);
    if (!S.getCurve(copy, pasted[0]).handles || !V.solveSketch(copy, sk.ev).ok) return { ok: false, detail: 'Block insertion lost spline handle geometry' };
    const fullBlock = S.blockData(f, [c.id, ...f.curves.filter((q) => q.ctrlOf === c.id).map((q) => q.id)]), allPasted = S.pasteItems(copy, fullBlock, 200, 0);
    const blockSpline = S.getCurve(copy, allPasted[0]);
    if (copy.curves.filter((q) => q.ctrlOf === blockSpline.id && q.fitHandle).length !== 3 || !V.solveSketch(copy, sk.ev).ok) return { ok: false, detail: 'Block with selected handle lines duplicated helpers or lost their constraints' };
    const pattern = JSON.parse(JSON.stringify(f));
    S.setSketchPattern(pattern, { sources: [c.id], path: '', n1: '3', d1: '100', a1: '0', n2: '1', d2: '20', a2: '90' }, sk.ev);
    const splines = pattern.curves.filter((q) => q.type === 'spline');
    if (splines.length !== 3 || splines.some((q) => !q.handles) || !V.solveSketch(pattern, sk.ev).ok) return { ok: false, detail: 'Pattern failed to preserve fit spline handles' };
    const frame = sk.frameArr(), target = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    const projected = S.addProjected(target, S.projectCurve(frame, S.curve3D(f, c, frame), { preserveSpline: true }), { kind: 'sketch', fid: f.id, cid: c.id });
    a.doc.features.push(target); S.addLine(f, c.p2, c.p1); sk.changed(); a.exitSketch(true); await a.rebuild();
    const pc = S.getCurve(target, projected[0]);
    if (a.result.errors.size || !pc.handles || JSON.stringify(S.splinePieces(target, pc)) !== JSON.stringify(S.splinePieces(f, c))) return { ok: false, detail: 'Linked projection did not preserve tangent handles' };
    const extrude = M.createFeature(a.doc, 'extrude', { sketch: f.id, depth: 3 }); a.doc.features.push(extrude); await a.rebuild();
    if (a.result.errors.size || !(a.result.body?.mesh?.triangles?.length || a.result.body?.bodies?.length)) return { ok: false, detail: `Handled spline profile did not extrude: ${JSON.stringify([...a.result.errors])}` };
    return { ok: true, detail: 'Fit-point drawing, tangent/strength drag, fit-point translation, constraints and DOFs, undo/redo, serialization, copies, blocks, patterns, linked projection and solid extrusion' };
  },

  // Plug-ins (plugins.js), as the browser version keeps them: one with two modules (a relative import), a form, a
  // part command and an assembly command on a tab of its own, its settings and the rebuilt event; one that fails in
  // activate() (shown, the other unharmed); the New Plug-in template's generator; turned off, its tab goes
  // Bodies to Parts, the whole way: a master with two identical bodies (one turned) and another; parts, an assembly with
  // the master as an envelope; the master changed and saved: shapes and properties follow, what was changed in a part
  // stays, the identical bodies share one part in two places, and the envelope stays out of the BOM
  async 'bodies-to-parts'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), { platform } = await import('/js/platform.js');
    const { BodiesToParts, masterFeature, masterImports, overridesOf, resetToMaster, relPath, fromRel, fromTemplate } = await import('/js/bodiestoparts.js');
    const { groupBodies } = await import('/js/bodygroups.js'), { bomRows, withoutEnvelope } = await import('/js/bom.js'), { matchBodies } = await import('/js/bodymatch.js');
    const b2p = a.b2p, files = new Map(), key = (p) => String(p).replace(/\//g, '\\').toLowerCase();
    const keep = { files: b2p.files, saveText: platform.saveText, auto: a.ui.prefs.b2pAuto, path: a.filePath };
    const fail = (detail) => ({ ok: false, detail });
    if (relPath('C:\\job\\frame', 'C:\\job\\frame\\parts\\a.rcad') !== 'parts\\a.rcad' || relPath('C:\\job\\a', 'C:\\job\\b\\c.rcad') !== '..\\b\\c.rcad' || relPath('C:\\a', 'D:\\b.rcad') !== null) return fail('relPath');
    if (fromRel('C:\\job\\a', '..\\b\\c.rcad') !== 'C:\\job\\b\\c.rcad') return fail('fromRel');
    if (fromTemplate('{part}-{n} {body}', 'Frame', 'Side[2]', 3) !== 'Frame-03 Side-2') return fail(fromTemplate('{part}-{n} {body}', 'Frame', 'Side[2]', 3));
    // (a mirror image is no match)
    const P = [[0, 0, 0], [10, 0, 0], [10, 5, 0], [0, 5, 0], [0, 0, 2], [3, 0, 2]], cp = [3, 2, 1];
    if (matchBodies(P, cp, P.map((p) => [-p[0], p[1], p[2]]), [-3, 2, 1])) return fail('A mirror image was taken for the same body');
    if (!matchBodies(P, cp, P.map((p) => [-p[1] + 7, p[0], p[2]]), [-2 + 7, 3, 1])) return fail('A turned copy was not found');
    try {
      Object.assign(platform, { saveText: async (name, text, path) => { files.set(key(path), text); return path; } });
      b2p.files = { desktop: () => true, read: async (p) => files.get(key(p)) ?? null, write: async (p, t) => { files.set(key(p), t); return p; },
        create: async (p, t) => { if (files.has(key(p))) throw new Error('written over ' + p); files.set(key(p), t); return p; }, open: async () => true, pick: async () => null };
      a.ui.prefs.b2pAuto = true;
      await a.newDocument?.(); closeModals();
      const doc = M.newDoc(); doc.name = 'Frame';
      const plate = (pts, hole, r) => {
        const s = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }), ids = pts.map((q) => S.addPoint(s, ...q));
        ids.forEach((id, i) => S.addLine(s, id, ids[(i + 1) % ids.length]));
        S.addCircle(s, S.addPoint(s, ...hole), r);
        return s;
      };
      const s1 = plate([[0, 0], [60, 0], [60, 40], [0, 40]], [15, 10], 4), s2 = plate([[140, 0], [140, 60], [100, 60], [100, 0]], [130, 15], 4), s3 = plate([[200, 0], [230, 0], [230, 30], [200, 30]], [215, 15], 6);
      const e1 = M.createFeature(doc, 'extrude', { sketch: s1.id, depth: 5, merge: false }), e2 = M.createFeature(doc, 'extrude', { sketch: s2.id, depth: 5, merge: false }), e3 = M.createFeature(doc, 'extrude', { sketch: s3.id, depth: 8, merge: false });
      doc.features.push(s1, e1, s2, e2, s3, e3);
      doc.material = null;
      doc.customProps = [{ name: 'Part Number', value: 'M-1' }, { name: 'Project', value: 'J100' }];
      await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length === 3, 60000, 100);
      a.filePath = 'C:\\job\\Frame.rcad';
      files.set(key(a.filePath), '{}');
      const groups = groupBodies(a.result.bodies);
      if (groups.length !== 2 || groups[0].members.length !== 2) return fail(`Identical bodies: ${groups.map((g) => g.members.length)}`);
      const rows = groups.map((g, i) => ({ on: true, each: false, members: g.members, name: g.rep.name, n: i + 1 }));
      const list = BodiesToParts.planRows(rows, 'Frame', '{part}-{n}', 'P-{n}');
      if (list.length !== 2 || list[0].places.length !== 2 || list[0].file !== 'Frame-01' || list[0].partNumber !== 'P-01') return fail(`Plan: ${JSON.stringify(list)}`);
      try { const at = await a.kernel.request('bodyPlacement', { from: list[0].places[0], to: list[0].places[1] }); if (!at) return fail('No placement of the turned copy'); } catch (e) { return fail('bodyPlacement: ' + e.message); }
      await b2p.make({ folder: 'C:\\job', rows: list, assembly: { name: 'Frame Assembly', envelope: true, folders: false } });
      const f = masterFeature(a.doc);
      if (!f || a.doc.features.at(-1) !== f || f.links.length !== 2) return fail(`The feature is not last, with two links: ${a.doc.features.map((x) => x.type)} ${f?.links.map((l) => l.name)}`);
      // the feature stays last
      const added = M.createFeature(a.doc, 'plane', {});
      M.insertFeature(a.doc, added);
      if (a.doc.features.at(-1) !== f || a.doc.features.at(-2) !== added) return fail('A new feature went below Bodies to Parts');
      M.moveFeatures(a.doc, [f.id], e1.id);
      if (a.doc.features.at(-1) !== f) return fail('Bodies to Parts was moved up');
      M.moveFeatures(a.doc, [added.id], null);
      if (a.doc.features.at(-1) !== f) return fail('A feature was moved below Bodies to Parts');
      a.doc.features = a.doc.features.filter((x) => x !== added);
      const read = (name) => JSON.parse(files.get(key(`C:\\job\\${name}`)));
      const p1 = read('Frame-01.rcad'), g1 = masterImports(p1)[0];
      if (p1.features[0] !== g1 || g1.name !== 'Imported from Master' || g1.master.rel !== 'Frame.rcad' || g1.master.link !== f.links[0].id) return fail('The part does not start with its import');
      const props = Object.fromEntries((p1.customProps || []).map((x) => [x.name, x.value]));
      if (props['Part Number'] !== 'P-01' || props.Project !== 'J100') return fail(`Properties: ${JSON.stringify(props)}`);
      const volumeOf = async (d) => { const r = await a.kernel.rebuild(d, null, null); if (r.errors?.length) throw new Error(`rebuild: ${r.errors}`); const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
      const v1 = await volumeOf(p1);
      if (Math.abs(v1 - (60 * 40 - Math.PI * 16) * 5) > 1e-3) return fail(`Part volume ${v1}`);
      // a feature added in the part, which the master knows nothing of, stays through an update
      const cut = M.createFeature(p1, 'sketch', { plane: { ref: 'front' } }); S.addCircle(cut, S.addPoint(cut, 45, 25), 5);
      p1.features.push(cut, M.createFeature(p1, 'extrude', { sketch: cut.id, op: 'cut', end: 'through' }));
      const v2 = await volumeOf(p1);
      if (!(v2 < v1 - 100)) return fail(`The part's own cut: ${v1} to ${v2}`);
      // an override in the part: its own material; it must stay
      p1.material = 'steel';
      files.set(key('C:\\job\\Frame-01.rcad'), JSON.stringify(p1));
      if (overridesOf(p1, masterImports(p1)[0]).join() !== 'material') return fail(`Overrides: ${overridesOf(p1, masterImports(p1)[0])}`);
      // the assembly: envelope first, one part in two places, the turned one where its body is
      const asm = read('Frame Assembly.rasm');
      if (!asm.components[0].envelope || asm.components.length !== 4) return fail(`Components: ${asm.components.map((c) => c.name)}`);
      if (asm.parts.length !== 3) return fail(`${asm.parts.length} parts`);
      const [, c1, c2] = asm.components;
      if (c1.part !== c2.part) return fail('The identical bodies are not one part');
      const THREE = await import('three');
      const corner = new THREE.Vector3(0, 0, 0).applyQuaternion(new THREE.Quaternion(...c2.rot)).add(new THREE.Vector3(...c2.pos));
      if (Math.hypot(corner.x - 140, corner.y) > 1e-6) return fail(`The turned copy's corner is at ${corner.toArray()} (rot ${c2.rot}, pos ${c2.pos})`);
      for (const p of asm.parts) p.mass = { '': 1 };
      const bom = bomRows(asm);
      if (bom.length !== 2 || bom.some((r) => r.name === 'Frame') || bom[0].qty !== 2) return fail(`BOM: ${bom.map((r) => `${r.name} x${r.qty}`)}`);
      if (withoutEnvelope(asm).components.length !== 3) return fail('withoutEnvelope');
      // bodies added later join the same assembly, under the envelope; the envelope isn't added twice
      const again = await b2p.makeAssembly({ name: 'Frame Assembly', envelope: true, folders: false }, [], 'C:\\job\\Frame.rcad', 'C:\\job', f.assembly);
      if (key(again.path) !== key(f.assembly.path) || read('Frame Assembly.rasm').components.filter((c) => c.envelope).length !== 1) return fail('A second run did not use the same assembly');
      // body folders become sub-assemblies, each a file of its own
      a.doc.bodyFolders = [{ id: 'g1', name: 'Plates', kind: 'solid', bodies: [e1.id] }];
      await b2p.built();
      await b2p.makeAssembly({ name: 'Foldered', envelope: false, folders: true }, [{ link: f.links[0], doc: read('Frame-01.rcad') }], 'C:\\job\\Frame.rcad', 'C:\\job');
      const top = read('Foldered.rasm'), sub = read('Plates.rasm');
      if (top.parts[0]?.path !== 'C:\\job\\Plates.rasm' || sub.components.length !== 2) return fail(`Sub-assembly: ${top.parts[0]?.path}, ${sub.components?.length} components`);
      delete a.doc.bodyFolders;
      // one body changed: only its part is told, the others hold the same shape whatever has been meshed since
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      const none = await b2p.changes();
      if (none.length) return fail(`Nothing changed, yet ${none.map((x) => x.link.name)} would update`);
      const keepDepth = e3.depth;
      a.doc.features.find((x) => x.id === e3.id).depth = 9;
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      const one = await b2p.changes();
      if (one.length !== 1 || one[0].link !== f.links[1]) return fail(`One body changed, ${one.map((x) => x.link.name)} would update`);
      a.doc.features.find((x) => x.id === e3.id).depth = keepDepth;
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      // the master changed: deeper, and a colour on the body; saved
      const stamp = f.links[0].stamp;
      a.doc.features.find((x) => x.id === e1.id).depth = 7;
      a.doc.features.find((x) => x.id === e2.id).depth = 7;
      M.ensureBodySettings(a.doc, e1.id).color = '#ff0000';
      a.doc.customProps.find((x) => x.name === 'Project').value = 'J200';
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      await a.saveFile();
      if (f.links[0].stamp === stamp) return fail('The save changed nothing');
      const p2 = read('Frame-01.rcad'), g2 = masterImports(p2)[0];
      const v3 = await volumeOf(p2);
      if (Math.abs(v3 - (v2 / 5) * 7) > 1) return fail(`After the master changed: ${v3}, expected ${(v2 / 5) * 7}: the part's own cut must stay`);
      if (p2.material !== 'steel') return fail(`The override went: ${p2.material}`);
      if (p2.bodies?.[g2.id]?.color !== '#ff0000') return fail('The colour did not come through');
      if (p2.customProps.find((x) => x.name === 'Project').value !== 'J200') return fail('The property did not come through');
      if (g2.stamp !== f.links[0].stamp) return fail('The stamps differ after the update');
      resetToMaster(p2, g2);
      if ((p2.material ?? null) !== (g2.inherited.material ?? null)) return fail('Reset to Master left the material');
      // nothing changed: nothing written; a rolled-back master gives nothing
      const before = files.get(key('C:\\job\\Frame-02.rcad'));
      await a.saveFile();
      if (files.get(key('C:\\job\\Frame-02.rcad')) !== before) return fail('A save with no change wrote the part');
      await b2p.refreshStatus();
      if (b2p.statusOf(f.links[0].id)?.state !== 'ok') return fail(`Status: ${JSON.stringify(b2p.statusOf(f.links[0].id))}`);
      files.delete(key('C:\\job\\Frame-02.rcad'));
      await b2p.refreshStatus();
      if (b2p.statusOf(f.links[1].id)?.state !== 'missing') return fail(`Missing file: ${JSON.stringify(b2p.statusOf(f.links[1].id))}`);
      a.doc.rollbackAt = e2.id;
      if (!b2p.notPublishable()) return fail('A rolled-back master would publish');
      a.doc.rollbackAt = null;
      // Make Independent: the turned copy gets a file of its own, stays where it is, and follows its body from there
      files.set(key('C:\\job\\Frame-02.rcad'), JSON.stringify(p2));
      const shared = read('Frame-01.rcad'), asm2 = read('Frame Assembly.rasm'), c3 = asm2.components[2];
      const ed = { doc: asm2, part: (id) => asm2.parts.find((x) => x.id === id), begin() {}, change() {}, addPart(d, path) { const id = `pt${asm2.nextId++}`; asm2.parts.push({ id, name: d.name, path, doc: d }); return id; } };
      asm2.parts.find((x) => x.id === c3.part).doc = shared;
      const was = { pos: [...c3.pos], rot: [...c3.rot] };
      Object.assign(a.tabs[a.tabIndex], { filePath: a.filePath, doc: a.doc });
      const made = await b2p.makeIndependent(ed, c3);
      if (!made || !read(made.split('\\').pop())) return fail(`Make Independent: ${made}`);
      if (read(made.split('\\').pop()).customProps.find((x) => x.name === 'Part Number').value !== 'P-01-2') return fail('The independent part kept the shared part number');
      if (c3.part === asm2.components[1].part || JSON.stringify(c3.pos) !== JSON.stringify(was.pos)) return fail('The component did not stay, on a part of its own');
      if (f.links.length !== 3 || f.links[0].places.length !== 1 || !f.links[2].frame) return fail(`Links: ${JSON.stringify(f.links.map((l) => l.places))}`);
      const v4 = await volumeOf(read(made.split('\\').pop()));
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      // its body deeper in the master: the independent part follows, in its own place, its added cut still through it
      a.doc.features.find((x) => x.id === e2.id).depth = 9;
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      await b2p.push((await b2p.changes()).filter((x) => x.link === f.links[2]));
      const v5 = await volumeOf(read(made.split('\\').pop()));
      if (Math.abs(v5 - (v4 / 7) * 9) > 1) return fail(`The independent part: ${v4} to ${v5}, expected ${(v4 / 7) * 9}`);
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      // a file is never written over
      if (await b2p.freePath('C:\\job', 'Frame-02', M.PART_EXT) !== 'C:\\job\\Frame-02-2.rcad') return fail('freePath');
      return { ok: true, detail: 'parts, assembly, envelope, updates, overrides and status all right' };
    } finally {
      Object.assign(platform, { saveText: keep.saveText });
      b2p.files = keep.files;
      a.ui.prefs.b2pAuto = keep.auto;
      a.filePath = keep.path;
      if (a.tabs[a.tabIndex]) a.tabs[a.tabIndex].filePath = keep.path;
      a.dirty = false;
      closeModals();
    }
  },

  // Published planes and sketches: a part takes them read-only, models on them, and follows when the master moves them;
  // Relink: a body replaced in the master, and files that moved
  async 'bodies-to-parts-refs'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), { platform } = await import('/js/platform.js');
    const { BodiesToParts, masterFeature, masterImports, publishable } = await import('/js/bodiestoparts.js');
    const b2p = a.b2p, files = new Map(), key = (p) => String(p).replace(/\//g, '\\').toLowerCase();
    const keep = { files: b2p.files, saveText: platform.saveText, auto: a.ui.prefs.b2pAuto, path: a.filePath, prompt: a.ui.promptFields };
    const fail = (detail) => ({ ok: false, detail });
    try {
      Object.assign(platform, { saveText: async (name, text, path) => { files.set(key(path), text); return path; } });
      let picked = null;
      b2p.files = { desktop: () => true, read: async (p) => files.get(key(p)) ?? null, write: async (p, t) => { files.set(key(p), t); return p; },
        create: async (p, t) => { files.set(key(p), t); return p; }, open: async () => true, pick: async () => null, pickFile: async () => picked };
      a.ui.prefs.b2pAuto = true;
      await a.newDocument?.(); closeModals();
      const doc = M.newDoc(); doc.name = 'Skeleton';
      const box = (x, w) => { const s = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }), P = [[x, 0], [x + w, 0], [x + w, w], [x, w]].map((q) => S.addPoint(s, ...q)); P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4])); return s; };
      const s1 = box(0, 40), s2 = box(100, 30), e1 = M.createFeature(doc, 'extrude', { sketch: s1.id, depth: 10, merge: false }), e2 = M.createFeature(doc, 'extrude', { sketch: s2.id, depth: 10, merge: false });
      const plane = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'front' }], offset: 30, name: 'Top of Frame' });
      const lay = M.createFeature(doc, 'sketch', { plane: { ref: plane.id }, name: 'Layout' });
      const c = S.addPoint(lay, 20, 20); S.addCircle(lay, c, 6);
      doc.features.push(s1, e1, s2, e2, plane, lay);
      await a.setDoc(doc); await until(() => !a.kernel.pending && a.result?.bodies?.length === 2, 60000, 100);
      a.filePath = 'C:\\job\\Skeleton.rcad'; files.set(key(a.filePath), '{}');
      Object.assign(a.tabs[a.tabIndex], { filePath: a.filePath, doc: a.doc });
      if (!publishable(a.doc).some((f) => f.id === plane.id)) return fail('The plane cannot be published');
      await b2p.make({ folder: 'C:\\job', publish: [plane.id, lay.id], rows: [{ name: 'Leg', file: 'Leg', bodies: [e1.id], places: [e1.id] }], assembly: null });
      const f = masterFeature(a.doc), read = (n) => JSON.parse(files.get(key(`C:\\job\\${n}`)));
      const p = read('Leg.rcad'), g = masterImports(p)[0];
      const pl = p.features.find((x) => x.type === 'plane'), sk = p.features.find((x) => x.type === 'sketch');
      if (!pl?.published || !sk?.published || pl.parent !== g.id || sk.parent !== g.id) return fail(`Published: ${p.features.map((x) => x.type + ':' + x.parent)}`);
      if (p.features.indexOf(pl) !== 1 || sk.constraints.length) return fail('They should follow the import, without relations');
      const planeZ = (r, id) => r.planes[id]?.o?.[2], sketchZ = (r, id) => r.sketches[id]?.frame?.o?.[2];
      // the part models on them: a sketch on the published plane, and an extrude of the published sketch
      const own = M.createFeature(p, 'sketch', { plane: { ref: pl.id } }); S.addCircle(own, S.addPoint(own, 5, 5), 2);
      const ex = M.createFeature(p, 'extrude', { sketch: sk.id, depth: 4, merge: false }), ex2 = M.createFeature(p, 'extrude', { sketch: own.id, depth: 4, merge: false });
      p.features.push(ex, own, ex2);
      files.set(key('C:\\job\\Leg.rcad'), JSON.stringify(p));
      const r1 = await a.kernel.rebuild(p, null, null);
      if (r1.errors?.length) return fail(`Building on them: ${r1.errors}`);
      if (Math.abs(planeZ(r1, pl.id) - 30) > 1e-6 || Math.abs(sketchZ(r1, sk.id) - 30) > 1e-6 || Math.abs(sketchZ(r1, own.id) - 30) > 1e-6) return fail(`Where they are: ${planeZ(r1, pl.id)}, ${sketchZ(r1, sk.id)}, ${sketchZ(r1, own.id)}`);
      if (r1.body.bodies.length !== 3) return fail(`${r1.body.bodies.length} bodies`);
      // the master moves the plane and changes the sketch: the part's own features follow, ids kept
      a.doc.features.find((x) => x.id === plane.id).offset = 50;
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      await a.saveFile();
      const p2 = read('Leg.rcad');
      const r2 = await a.kernel.rebuild(p2, null, null);
      if (r2.errors?.length) return fail(`After the move: ${r2.errors}`);
      if (Math.abs(sketchZ(r2, own.id) - 50) > 1e-6 || Math.abs(planeZ(r2, pl.id) - 50) > 1e-6) return fail(`After the move: ${sketchZ(r2, own.id)}`);
      if (p2.features.filter((x) => x.published).length !== 2) return fail('Published features were added twice');
      // read-only in the part
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      // Relink: the body replaced in the master, so its id is gone; another takes its place
      a.doc.features = a.doc.features.filter((x) => x.id !== e1.id && x.id !== s1.id);
      await a.rebuild(); await until(() => !a.kernel.pending && a.result?.bodies?.length === 1, 60000, 100);
      await b2p.refreshStatus();
      const link = f.links[0];
      if (b2p.statusOf(link.id)?.state !== 'gone') return fail(`Status: ${JSON.stringify(b2p.statusOf(link.id))}`);
      a.ui.promptFields = async (t, ic, fields) => ({ [fields[0].key]: fields[0].options[0][0] });
      if (!(await b2p.relink(link)) || link.bodies[0] !== e2.id || link.places[0] !== e2.id) return fail(`Relink: ${JSON.stringify(link)}`);
      await a.saveFile();
      const v = await (async () => { const r = await a.kernel.rebuild(read('Leg.rcad'), null, null); const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; })();
      if (Math.abs(v - 30 * 30 * 10) > 1e-3) return fail(`After Relink the part holds ${v}`);
      await a.rebuild(); await until(() => !a.kernel.pending, 60000, 100);
      // a part that moved is found again; a wrong file is refused
      files.set(key('C:\\other\\Leg.rcad'), files.get(key('C:\\job\\Leg.rcad')));
      files.delete(key('C:\\job\\Leg.rcad'));
      await b2p.refreshStatus();
      if (b2p.statusOf(link.id)?.state !== 'missing') return fail(`Moved: ${JSON.stringify(b2p.statusOf(link.id))}`);
      picked = { path: 'C:\\other\\Wrong.rcad', content: JSON.stringify(M.newDoc()) };
      if (await b2p.relink(link)) return fail('A wrong file was taken');
      picked = { path: 'C:\\other\\Leg.rcad', content: files.get(key('C:\\other\\Leg.rcad')) };
      if (!(await b2p.relink(link)) || b2p.statusOf(link.id)?.state !== 'ok') return fail(`Found again: ${JSON.stringify(b2p.statusOf(link.id))}`);
      return { ok: true, detail: 'published planes and sketches followed; Relink of bodies and files works' };
    } finally {
      Object.assign(platform, { saveText: keep.saveText });
      Object.assign(a.ui, { promptFields: keep.prompt });
      b2p.files = keep.files;
      a.ui.prefs.b2pAuto = keep.auto;
      a.filePath = keep.path;
      if (a.tabs[a.tabIndex]) a.tabs[a.tabIndex].filePath = keep.path;
      a.dirty = false;
      closeModals();
    }
  },

  // An envelope: first in the tree wherever it is in the list, see-through, in no BOM; and the Bodies to Parts dialog
  async 'envelope-component'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), { newAssembly } = await import('/js/assembly.js'), { bomRows } = await import('/js/bom.js');
    const fail = (detail) => ({ ok: false, detail });
    await a.newDocument?.(); closeModals();
    const box = (name, w) => {
      const d = M.newDoc(); d.name = name;
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }), P = [[0, 0], [w, 0], [w, w], [0, w]].map((q) => S.addPoint(s, ...q));
      P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4]));
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 10 }));
      return d;
    };
    const doc = newAssembly('Top Down');
    doc.parts.push({ id: 'pt1', name: 'Plate', path: null, doc: box('Plate', 20) }, { id: 'pt2', name: 'Skeleton', path: null, doc: box('Skeleton', 40) });
    doc.components.push({ id: 'c1', part: 'pt1', name: 'Plate<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false },
      { id: 'c2', part: 'pt2', name: 'Skeleton<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false, envelope: true });
    doc.nextId = 3;
    const ed = a.openAssemblyTab(doc, null);
    await until(() => ed.geo(doc.components[0])?.mesh && ed.geo(doc.components[1])?.mesh, 60000, 100);
    ed.renderTree();
    const rows = [...document.querySelectorAll('#tree .tn')].filter((n) => /Plate<1>|Skeleton<1>/.test(n.textContent)).map((n) => n.textContent);
    if (!/Skeleton/.test(rows[0]) || !/envelope/.test(rows[0])) return fail(`Tree: ${rows}`);
    if (ed.geo(doc.components[1]).mesh.bodies.some((b) => b.transparency !== 0.8)) return fail('The envelope is not see-through');
    if (ed.geo(doc.components[0]).mesh.bodies.some((b) => b.transparency)) return fail('The part is see-through');
    if (bomRows(doc).map((r) => r.name).join() !== 'Plate') return fail(`BOM: ${bomRows(doc).map((r) => r.name)}`);
    if (ed.items().map((x) => x.id).join() !== 'c1') return fail('The envelope can be exploded');
    if (!ed.compMenu(doc.components[1]).some((x) => x.label === 'Stop Being an Envelope')) return fail('No way to stop it being an envelope');
    ed.setEnvelope('c1', true);
    if (doc.components[0].id !== 'c1' || !doc.components[0].fixed) return fail('Make Envelope does not put it first, fixed');
    ed.setEnvelope('c1', false);
    if (doc.components.find((c) => c.id === 'c1').envelope) return fail('Stop Being an Envelope');
    // a part inside a sub-assembly: its file newer than the copy the sub-assembly holds reaches the top assembly
    {
      const part = box('Deep', 10), newer = JSON.parse(JSON.stringify(part));
      newer.customProps = [{ name: 'Part Number', value: 'NEW-1' }];
      const sub = newAssembly('Sub');
      sub.parts.push({ id: 'pt1', name: 'Deep', path: 'C:\\t\\Deep.rcad', doc: part });
      sub.components.push({ id: 'c1', part: 'pt1', name: 'Deep<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false });
      doc.parts.push({ id: 'pt3', name: 'Sub', path: null, doc: sub });
      // (the newer part, as an open tab has it)
      const tab = { filePath: 'C:\\t\\Deep.rcad', doc: newer };
      a.tabs.push(tab);
      try {
        await ed.refreshParts();
        const held = doc.parts.find((p) => p.id === 'pt3').doc.parts[0].doc.customProps?.[0]?.value;
        if (held !== 'NEW-1') return fail(`A part inside a sub-assembly stayed old: ${held}`);
      } finally { a.tabs = a.tabs.filter((t) => t !== tab); doc.parts = doc.parts.filter((p) => p.id !== 'pt3'); }
    }
    // (the assembly's tab closed: the tests after this one run in this page)
    ed.dirty = false;
    await a.closeTab(a.tabs.findIndex((t) => t.drawing === ed));
    // the dialog: one row for identical bodies, the assembly options, cancelling makes nothing
    await a.newDocument?.(); closeModals();
    const part = box('Master', 30);
    await a.setDoc(part); await until(() => !a.kernel.pending && a.result?.bodies?.length, 60000, 100);
    const keep = { files: a.b2p.files, path: a.filePath };
    try {
      a.filePath = 'C:\\job\\Master.rcad';
      a.b2p.files = { desktop: () => true, read: async () => null, write: async () => null, create: async () => null, open: async () => true, pick: async () => null };
      const open = a.b2p.start();
      await until(() => document.querySelector('.modal-back .b2p'), 5000);
      const t = document.querySelector('.modal-back .b2p').textContent;
      for (const w of ['Folder', 'Make Assembly', 'File names', 'Part numbers']) if (!t.includes(w)) return fail(`The dialog has no ${w}: ${t}`);
      if (document.querySelector('.modal-back .b2p .b2p-name')?.value !== 'Extrude1') return fail(`The name: ${document.querySelector('.modal-back .b2p .b2p-name')?.value}`);
      [...document.querySelectorAll('.modal-back button')].find((b) => b.textContent.trim() === 'Cancel').click();
      await open;
      if (a.doc.features.some((f) => f.type === 'bodiesToParts')) return fail('Cancel left a feature');
    } finally { a.b2p.files = keep.files; a.filePath = keep.path; closeModals(); }
    return { ok: true, detail: 'envelope first, see-through, out of the BOM; the dialog opens and cancels' };
  },

  // Bodies to Parts: a sheet metal body taken out of its master stays the same solid, with the same flat pattern
  async 'bodies-to-parts-sheet'() {
    const k = window.app.kernel, bad = [];
    for (const file of ['sheet-metal.rcad', 'sheet-metal-tray.rcad']) {
      const master = await (await fetch('/tests/parts/' + file)).json();
      const r = await k.rebuild(master, null, null);
      const bodies = (r.body?.bodies || []).filter((b) => b.sheet);
      if (!bodies.length) { bad.push(`${file}: no sheet metal body`); continue; }
      const sizes = {};
      for (const b of bodies) {
        const flat = await k.request('sheetFlat', { bodyId: b.id, flip: false }), m = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] });
        sizes[b.id] = { size: flat.size.map(r6), bends: flat.bends.length, volume: r6((m.items?.[0] || m).volume) };
      }
      const published = await k.request('publishBodies', { ids: bodies.map((b) => b.id) });
      for (const body of published) {
        const d = M.newDoc();
        d.features.push(M.createFeature(d, 'masterImport', { data: JSON.stringify({ bodies: [JSON.parse(JSON.stringify(body))] }) }));
        const c = await k.rebuild(d, null, null);
        if (c.errors?.length) { bad.push(`${file} ${body.id}: ${c.errors}`); continue; }
        const b = c.body?.bodies?.[0];
        if (!b?.sheet) { bad.push(`${file} ${body.id}: no longer sheet metal`); continue; }
        const flat = await k.request('sheetFlat', { bodyId: b.id, flip: false }), m = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] });
        const now = { size: flat.size.map(r6), bends: flat.bends.length, volume: r6((m.items?.[0] || m).volume) };
        if (JSON.stringify(now) !== JSON.stringify(sizes[body.id])) bad.push(`${file} ${body.id}: ${JSON.stringify(sizes[body.id])} became ${JSON.stringify(now)}`);
        const tooBig = JSON.stringify(body).length;
        if (tooBig > 2e7) bad.push(`${file} ${body.id}: ${tooBig} bytes`);
      }
    }
    return { ok: !bad.length, detail: bad.join(' · ') || 'solid and flat pattern the same after the trip' };
  },

  // an Update Now that did not get through says so at the next start and offers the setup (the release page when
  // that can't run); nothing is shown when there is nothing to tell
  async 'update-outcome'() {
    const a = window.app, { platform } = await import('/js/platform.js');
    const saved = { updateResult: platform.updateResult, runSetup: platform.runSetup, openUrl: platform.openUrl };
    const modal = () => document.querySelector('.modal-back');
    const press = (label) => [...modal().querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
    let ran = 0, setupRuns = true;
    const pages = [];
    closeModals();
    Object.assign(platform, {
      updateResult: async () => ({ state: 'failed', to: '9.9.9', error: 'The disk is full', log: 'C:\\t\\update.log' }),
      runSetup: async () => { ran++; return setupRuns; }, openUrl: (url) => pages.push(url),
    });
    try {
      const shown = a.ui.updateOutcome();
      await until(modal, 5000);
      const text = modal().textContent;
      for (const part of ['9.9.9 was not installed', 'The disk is full', 'update.log']) if (!text.includes(part)) return { ok: false, detail: `Not said: ${part} (${text})` };
      press('Run the Setup');
      await shown;
      if (ran !== 1 || pages.length) return { ok: false, detail: `Setup runs ${ran}, pages ${pages.length}` };
      setupRuns = false;
      const gone = a.ui.updateOutcome();
      await until(modal, 5000);
      press('Run the Setup');
      await gone;
      if (!pages[0]?.endsWith('/releases')) return { ok: false, detail: `A setup that can't run opens ${pages[0]}` };
      const later = a.ui.updateOutcome();
      await until(modal, 5000);
      press('Later');
      await later;
      if (ran !== 2) return { ok: false, detail: 'Later ran the setup' };
      platform.updateResult = async () => null;
      await a.ui.updateOutcome();
      if (modal()) return { ok: false, detail: 'A dialog with nothing to tell' };
      return { ok: true, detail: 'failed update reported; setup, release page and Later work' };
    } finally {
      Object.assign(platform, saved);
      closeModals();
    }
  },

  async 'plugins'() {
    const a = window.app, { platform } = await import('/js/platform.js'), { pluginTemplate, linkModules } = await import('/js/plugins.js');
    const P = a.plugins, KEY = 'razorcad.plugins.v1';
    localStorage.removeItem(KEY); a.ui.prefs.plugins = {}; a.ui.prefs.pluginData = {};
    await a.newDocument?.(); closeModals();
    // (relative imports in a circle refused, not hung)
    try { linkModules({ 'a.js': "import './b.js';", 'b.js': "import './a.js';" }, 'a.js'); return { ok: false, detail: 'A circle of imports was not refused' }; } catch { /* refused */ }
    const files = {
      'plugin.json': JSON.stringify({ name: 'Test Tools', version: '2.0.0', tab: 'Test Tools', main: 'main.js', razorcad: '0.1' }),
      'lib/size.js': 'export const twice = (x) => 2 * x;',
      'sizes.json': '{"default": 15}',
      'main.js': `import { twice } from './lib/size.js';
        export async function activate(api) {
          const { default: d } = await api.readJSON('sizes.json');
          api.on('rebuilt', () => api.settings.set('rebuilds', (api.settings.get('rebuilds', 0)) + 1));
          api.command({ id: 'block', label: 'Test Block', icon: 'extrude', async run(rc) {
            const v = await api.form('Test Block', [{ key: 'w', label: 'Width', type: 'number', unit: 'mm', value: d, min: 1 }, { key: 'tall', label: 'Tall', type: 'checkbox', value: false }]);
            if (!v) return;
            const sk = await rc.sketch('top', (s) => s.centerRect(0, 0, v.w, v.w));
            await rc.extrude(sk, v.tall ? twice(v.w) : v.w);
            api.settings.set('last', v.w);
          } });
          api.separator();
          api.command({ id: 'asm', label: 'Test Assembly Tool', in: ['assembly'], run() {} });
        }`,
    };
    const id = await platform.newPlugin('Test Tools', files), bad = await platform.newPlugin('Broken', { 'plugin.json': '{"name":"Broken"}', 'main.js': 'export function activate() { throw new Error("no good"); }' });
    await P.reload();
    let p = P.list.find((x) => x.id === id), pb = P.list.find((x) => x.id === bad);
    if (!p || !pb || p.state !== 'off' || pb.state !== 'off') return { ok: false, detail: 'Plug-ins found were started before being turned on: ' + JSON.stringify(P.list.map((x) => [x.id, x.state])) };
    await P.setOn(pb, true); await P.setOn(p, true);
    if (pb.state !== 'failed' || !/no good/.test(pb.error)) return { ok: false, detail: 'A plug-in failing in activate() was not shown as failed: ' + pb.state + ' ' + pb.error };
    if (p.state !== 'running') return { ok: false, detail: 'The plug-in did not start: ' + p.error };
    // (turned on again, and run again, while running: started once, its commands not added twice)
    await P.setOn(p, true); await P.run(p);
    if (p.state !== 'running' || p.commands.filter((c) => c !== 'sep').length !== 2) return { ok: false, detail: `Started twice: ${p.state} ${p.error || ''}, ${p.commands.length} commands` };
    // its tab on the part ribbon, after the built-in ones, with its part command only
    const tab = document.querySelector(`#cm-tabs [data-tab="plugin:${id}"]`);
    if (!tab || tab.textContent.trim() !== 'Test Tools') return { ok: false, detail: 'No Test Tools tab on the ribbon' };
    tab.click(); await wait(20);
    const btns = [...document.querySelectorAll('#cm-buttons .cm-btn')].map((b) => b.textContent.trim());
    if (btns.join('|') !== 'Test Block') return { ok: false, detail: 'The tab shows ' + JSON.stringify(btns) };
    if (!a.ui.menuDefs().Tools.some((d) => d.label === 'Test Tools ▸ Test Block') || !a.ui.commandList().some((c) => c.label === 'Test Tools ▸ Test Block')) return { ok: false, detail: 'The command is not in the Tools menu and command search' };
    // run from its button: the form (the value from the plug-in's own file), a wrong value refused, then built
    const n0 = a.doc.features.length, rebuilds0 = P.data(id).rebuilds || 0;
    document.querySelector('#cm-buttons .cm-btn').click(); await wait(60);
    const form = document.querySelector('.plugin-form'), w = form?.querySelector('[data-key="w"]');
    if (!w || w.value !== '15') return { ok: false, detail: 'The form did not offer the size from sizes.json: ' + w?.value };
    w.value = '0'; w.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(20);
    if (!document.contains(form) || !w.classList.contains('bad')) return { ok: false, detail: 'A width below its minimum was accepted' };
    w.value = '40/2'; form.querySelector('[data-key="tall"]').checked = true;
    w.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (let i = 0; i < 100 && a.macros.running; i++) await wait(50);
    const ex = a.doc.features[a.doc.features.length - 1];
    if (a.doc.features.length !== n0 + 2 || ex.type !== 'extrude' || ex.depth !== 40 || (a.result?.errors?.size || 0)) return { ok: false, detail: `The command did not add a 20 wide, 40 tall block (depth ${ex.depth}: the form's 40/2 and the module's twice())` };
    if (P.data(id).last !== 20) return { ok: false, detail: 'The plug-in\'s setting was not kept' };
    await wait(50);
    if (!((P.data(id).rebuilds || 0) > rebuilds0)) return { ok: false, detail: 'The rebuilt event did not reach the plug-in' };
    a.undo(); await wait(50);
    if (a.doc.features.length !== n0) return { ok: false, detail: 'The command was not one undo step' };
    // the New Plug-in template: its generator makes a new part, a plate with four holes
    const tid = await platform.newPlugin('Template Test', pluginTemplate('Template Test', '0.21.4-beta'));
    await P.reload();
    const pt = P.list.find((x) => x.id === tid);
    await P.setOn(pt, true);
    if (pt.state !== 'running') return { ok: false, detail: 'The template plug-in did not start: ' + pt.error };
    const doc0 = a.doc, run = P.exec(pt, pt.commands[0]);
    await wait(60);
    const tf = document.querySelector('.plugin-form');
    if (!tf) return { ok: false, detail: 'The template\'s form did not open' };
    tf.querySelector('[data-key="width"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const r = await run;
    if (!r.ok) return { ok: false, detail: 'The template\'s command failed: ' + r.error };
    const types = a.doc.features.filter((f) => !['plane', 'axis', 'point'].includes(f.type)).map((f) => f.type + (f.op === 'cut' ? '-cut' : '')).join(',');
    if (a.doc === doc0 || types !== 'sketch,extrude,sketch,extrude-cut' || (a.result?.errors?.size || 0)) return { ok: false, detail: 'The template did not make a new part with a plate and holes: ' + types };
    // in an assembly: the assembly command on the tab; turned off: the tab gone
    await a.newAssembly?.(); await wait(100);
    const asmTab = document.querySelector(`#cm-tabs [data-tab="plugin:${id}"]`);
    if (a.mode === 'drawing' && !asmTab) return { ok: false, detail: 'No plug-in tab on the assembly ribbon' };
    if (asmTab) { asmTab.click(); await wait(20); if ([...document.querySelectorAll('#cm-buttons .cm-btn')].map((b) => b.textContent.trim()).join('|') !== 'Test Assembly Tool') return { ok: false, detail: 'The assembly tab shows the wrong commands' }; }
    p = P.list.find((x) => x.id === id); // (the list as reloaded for the template)
    await P.setOn(p, false);
    if (document.querySelector(`#cm-tabs [data-tab="plugin:${id}"]`) || P.menuItems().some((d) => /Test Block/.test(d.label))) return { ok: false, detail: `Turned off, the plug-in's tab or commands stayed (state ${p.state}, mode ${a.mode}, tabs ${[...document.querySelectorAll('#cm-tabs button')].map((b) => b.dataset.tab || b.textContent).join('/')})` };
    for (const x of [id, bad, tid]) await platform.removePlugin(x);
    localStorage.removeItem(KEY); a.ui.prefs.plugins = {}; a.ui.prefs.pluginData = {};
    await P.reload();
    closeModals();
    return { ok: true, detail: 'two modules, form (checked, remembered), part and assembly tabs, one undo step, settings, rebuilt event, failed plug-in shown, template generator, turned off' };
  },

  async 'expression-parameter-completion'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const doc = M.newDoc(); doc.equations = [{ name: 'neck_length', expr: '120' }, { name: 'neck_width', expr: '20' }];
    const f = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const p = S.addPoint(f, 100, 0), line = S.addLine(f, 'O', p);
    S.addRel(f, 'horizontal', [line]);
    const dim = S.addRel(f, 'dim', ['O', p], { kind: 'hdist', value: 100, s: 1 });
    // (a part of its own in front: an earlier test may leave a drawing there)
    doc.features.push(f); await a.newDocument?.(); closeModals(); await a.setDoc(doc); closeModals();
    // (a quick-sizes box closed before its key handler was added left it behind, swallowing the Escape below)
    a.ui.showQuickDims(f, 20, 20); document.querySelector('.quick-dims .x').click(); await wait(20);
    await a.enterSketch(f, false);
    const sk = a.sketcher;
    const key = (input, k) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const type = (input, text, caret = text.length) => { input.focus(); input.value = text; input.setSelectionRange(caret, caret); input.dispatchEvent(new Event('input', { bubbles: true })); };
    sk.openModify(sk.dims.findIndex((d) => d.k.id === dim.id));
    let input = sk.modifyEl.querySelector('input');
    type(input, 'neck_');
    let options = [...document.querySelectorAll('.expr-complete [role="option"]')];
    if (options.length !== 2 || !options[0].textContent.includes('120')) return { ok: false, detail: 'Missing parameter names or evaluated values' };
    key(input, 'ArrowDown'); key(input, 'Tab');
    if (input.value !== 'neck_width' || !sk.modifyEl || document.querySelector('.expr-complete') || S.getPoint(f, p).x !== 100) return { ok: false, detail: 'Tab failed to complete or prematurely applied the dimension' };
    type(input, 'neck_l');
    const shown = !!document.querySelector('.expr-complete'), focus = document.activeElement === input ? 'field' : document.activeElement?.tagName;
    key(input, 'Escape');
    if (!sk.modifyEl || document.querySelector('.expr-complete') || input.value !== 'neck_l') return { ok: false, detail: `Escape cancelled the dimension instead of only the suggestions (suggestions shown: ${shown}, focus: ${focus})` };
    type(input, '(neck_l+4)/2', 7); key(input, 'Enter');
    if (input.value !== '(neck_length+4)/2' || !sk.modifyEl) return { ok: false, detail: 'Completion damaged the surrounding formula or confirmed the dialog' };
    key(input, 'Enter');
    if (sk.modifyEl || Math.abs(S.getPoint(f, p).x - 62) > 1e-6) return { ok: false, detail: 'Completed formula did not drive the dimension' };
    sk.undo(); if (Math.abs(S.getPoint(f, p).x - 100) > 1e-6) return { ok: false, detail: 'Dimension completion did not undo' };
    sk.redo();
    sk.sel = new Set([line]); sk.linearPatternSel();
    input = document.querySelector('#pm [data-pattern="d1"]');
    type(input, 'neck_w/2', 6);
    document.querySelector('.expr-complete [role="option"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    if (input.value !== 'neck_width/2' || sk.patternError || !sk.patternPreview) return { ok: false, detail: 'Mouse completion did not update the pattern preview' };
    await a.okPM();
    if (f.patterns[0].d1 !== 'neck_width/2') return { ok: false, detail: 'Pattern lost the completed expression' };
    sk.linearPatternSel(f.patterns[0].id); input = document.querySelector('#pm [data-pattern="d1"]');
    type(input, 'neck_'); a.cancelPM(); await wait(0);
    if (document.querySelector('.expr-complete')) return { ok: false, detail: 'Removed field left an orphan popup' };
    let stored = null;
    const wrapper = a.ui.exprInput(10, 'mm', (v) => { stored = v; }); document.body.appendChild(wrapper);
    input = wrapper.querySelector('input'); type(input, 'Neck_l'); key(input, 'Tab');
    if (input.value !== 'neck_length' || stored !== 'neck_length') { wrapper.remove(); return { ok: false, detail: 'Feature expression field did not complete case-insensitively' }; }
    type(input, 'unknown'); if (document.querySelector('.expr-complete')) { wrapper.remove(); return { ok: false, detail: 'Unknown prefix offered unrelated names' }; }
    type(input, '12'); key(input, 'ArrowUp');
    const numeric = input.value === '13'; wrapper.remove();
    const answer = a.ui.promptFields('Expression completion test', 'equations', [{ key: 'value', label: 'Value', type: 'expr', value: 1 }]);
    await wait(10); input = document.querySelector('.modal-back input');
    type(input, 'neck_l'); key(input, 'Escape');
    if (!input.isConnected || document.querySelector('.expr-complete')) return { ok: false, detail: 'Modal capture closed the dialog instead of the suggestions' };
    type(input, 'neck_l'); key(input, 'Enter');
    if (!input.isConnected || input.value !== 'neck_length') return { ok: false, detail: 'Modal accepted before completing the name' };
    key(input, 'Enter'); const result = await answer;
    return { ok: numeric && result?.value === 'neck_length', detail: 'Dimension, feature and pattern formulas, values, keyboard/mouse, caret replacement, modal Escape/Enter, deferred confirmation, undo/redo, popup cleanup and numeric stepping' };
  },

  async 'sketch-coincident-midpoints'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
    const sk = a.sketcher;
    const p = [[10, -20], [10, 20], [35, 3], [35, 11]].map(([x, y]) => S.addPoint(f, x, y));
    const axis = S.addLine(f, p[0], p[1], true), segment = S.addLine(f, p[2], p[3]);
    for (const id of p.slice(0, 2)) { const q = S.getPoint(f, id); S.addRel(f, 'fix', [id], { x: q.x, y: q.y }); }
    S.addRel(f, 'vertical', [segment]);
    S.addRel(f, 'dim', [p[2], p[3]], { kind: 'vdist', value: 8, s: 1 });
    sk.changed(); sk.sel = new Set([axis, segment]); a.ui.renderPM();
    const buttons = [...document.querySelectorAll('#pm button')];
    const button = buttons.find((b) => b.title === 'Midpoint');
    if (!button || buttons.some((b) => b.title === 'Coincident Midpoints')) return { ok: false, detail: 'Two segments did not offer the single Midpoint command' };
    const before = sk.snapshotData(), count = f.points.length;
    const centred = (data) => {
      const q = p.map((id) => S.getPoint(data, id));
      return Math.hypot((q[0].x + q[1].x - q[2].x - q[3].x) / 2, (q[0].y + q[1].y - q[2].y - q[3].y) / 2) < 1e-6;
    };
    button.click();
    if (!f.constraints.some((k) => k.type === 'midpointCoincident' && k.refs.includes(axis) && k.refs.includes(segment))) return { ok: false, detail: 'Midpoint command did not retain the two-line constraint type' };
    if (!sk.solveOk || !centred(f) || f.points.length !== count || V.analyzeSketch(f, sk.ev).dofDefined !== 0) return { ok: false, detail: 'Midpoints failed to coincide without helper points' };
    sk.undo(); if (sk.snapshotData() !== before) return { ok: false, detail: 'Undo did not restore the sketch' };
    sk.redo(); if (!centred(f)) return { ok: false, detail: 'Redo lost the midpoint relation' };
    const saved = JSON.parse(JSON.stringify(f));
    for (const k of saved.constraints.filter((k) => k.type === 'fix')) { k.x += 15; k.y += 9; }
    const result = V.solveSketch(saved, sk.ev);
    if (!result.ok || !centred(saved) || Math.abs(S.getPoint(saved, p[2]).x - 25) > 1e-6) return { ok: false, detail: 'Saved relation did not follow source edits' };
    const locked = JSON.parse(JSON.stringify(f));
    locked.constraints = locked.constraints.filter((k) => k.type !== 'midpointCoincident');
    for (const id of p.slice(2)) { const q = S.getPoint(locked, id); S.addRel(locked, 'fix', [id], { x: q.x + 5, y: q.y }); }
    sk.restoreData(JSON.stringify(locked));
    const snapshot = sk.snapshotData();
    if (sk.tryAddConstraints([['midpointCoincident', [axis, segment]]], { quiet: true }) || sk.snapshotData() !== snapshot) return { ok: false, detail: 'Conflicting midpoint relation was not rejected atomically' };
    // The same command still creates the point-to-line relation (with the line selected first).
    sk.undo();
    const point = p[2];
    sk.sel = new Set([axis, point]); a.ui.renderPM();
    const pointButton = [...document.querySelectorAll('#pm button')].find((b) => b.title === 'Midpoint');
    if (!pointButton) return { ok: false, detail: 'Point and line did not offer Midpoint' };
    pointButton.click();
    const mid = S.getPoint(f, point), ends = S.getCurve(f, axis);
    const e1 = S.getPoint(f, ends.p1), e2 = S.getPoint(f, ends.p2);
    if (!sk.solveOk || !f.constraints.some((k) => k.type === 'midpoint' && k.refs[0] === point && k.refs[1] === axis)
      || Math.hypot(mid.x - (e1.x + e2.x) / 2, mid.y - (e1.y + e2.y) / 2) > 1e-6) return { ok: false, detail: 'Unified Midpoint did not preserve point-to-line behavior' };
    return { ok: true, detail: 'Unified Midpoint command, distinct internal types, construction line, no helper points, fully defined, undo/redo, serialization, source edits and conflict rollback' };
  },

  async 'sketch-equal-control-polygon-batch'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
    const sk = a.sketcher, pts = [[0, 20], [4, 20], [12, 11], [20, 2], [20, -2], [12, -11], [4, -20], [0, -20]].map(([x, y]) => S.addPoint(f, x, y));
    const spline = S.addCtrlSpline(f, pts, 5);
    const legs = f.curves.filter((c) => c.ctrlOf === spline).map((c) => c.id), oblique = [legs[1], legs[2], legs[4], legs[5]];
    for (const i of [0, 1, 3, 4, 6, 7]) { const p = S.getPoint(f, pts[i]); S.addRel(f, 'fix', [p.id], { x: p.x, y: p.y }); }
    S.addRel(f, 'parallel', [legs[2], legs[1]]); S.addRel(f, 'parallel', [legs[5], legs[4]]);
    S.addRel(f, 'equal', [legs[1], legs[5]]);
    sk.changed();
    const before = sk.snapshotData(), rank = V.sketchRank(f, sk.ev), count = f.constraints.length;
    sk.sel = new Set(oblique); sk.addRelation('equal');
    const lengths = oblique.map((id) => S.curveLength(f, S.getCurve(f, id)));
    if (!sk.solveOk || f.constraints.length !== count + 1 || V.sketchRank(f, sk.ev) !== rank + 1 || Math.max(...lengths) - Math.min(...lengths) > 1e-6) return { ok: false, detail: 'A redundant relation rejected the useful equality in a four-leg batch' };
    sk.undo(); if (sk.snapshotData() !== before) return { ok: false, detail: 'Undo did not restore the pre-batch sketch' };
    sk.redo(); if (f.constraints.length !== count + 1) return { ok: false, detail: 'Redo did not restore the accepted subset' };
    let accepted = 0, redundant = 0;
    for (let i = 0; i < oblique.length; i++) for (let j = i + 1; j < oblique.length; j++) {
      sk.restoreData(before);
      const result = sk.tryAddConstraints([['equal', [oblique[i], oblique[j]]]], { quiet: true });
      if (result) accepted++; else { redundant++; if (sk.snapshotData() !== before) return { ok: false, detail: 'A redundant pair changed the sketch' }; }
    }
    if (accepted !== 4 || redundant !== 2) return { ok: false, detail: `Pair results: ${accepted} useful, ${redundant} already constrained` };
    sk.restoreData(before);
    const p = S.addPoint(f, 40, 0), q = S.addPoint(f, 45, 0), fixedLine = S.addLine(f, p, q);
    for (const id of [p, q]) { const p = S.getPoint(f, id); S.addRel(f, 'fix', [id], { x: p.x, y: p.y }); }
    sk.changed(); const original = sk.snapshotData();
    if (sk.tryAddConstraints([['equal', [legs[1], legs[2]]], ['equal', [legs[1], fixedLine]]], { quiet: true }) || sk.snapshotData() !== original) return { ok: false, detail: 'A conflicting batch partially changed the sketch' };
    for (const id of [pts[2], pts[5]]) { const p = S.getPoint(f, id); S.addRel(f, 'fix', [id], { x: p.x, y: p.y }); }
    sk.changed(); const fixed = sk.snapshotData();
    if (sk.tryAddConstraints([['equal', [legs[1], fixedLine]]], { quiet: true }) || sk.snapshotData() !== fixed) return { ok: false, detail: 'A conflicting pair changed the sketch' };
    return { ok: true, detail: 'Eight-control-point spline: four oblique legs gain one useful equality and skip two implied ones; all six pairs classified; undo/redo works; true conflicts roll back atomically' };
  },

  async 'sketch-equal-curve-length'() {
    const S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const weighted = S.newSketchData(), control = [[10, 0], [10, 10], [0, 10]].map(([x, y]) => S.addPoint(weighted, x, y));
    const quarter = S.addCtrlSpline(weighted, control, 2, false, false, [1, Math.SQRT1_2, 1]);
    if (Math.abs(S.curveLength(weighted, S.getCurve(weighted, quarter)) - 5 * Math.PI) > 1e-8) return { ok: false, detail: 'Weighted spline arc length differs from the exact quarter circle' };
    const ellipse = S.addEllipse(weighted, S.addPoint(weighted, 30, 0), S.addPoint(weighted, 40, 0), 5);
    if (Math.abs(S.curveLength(weighted, S.getCurve(weighted, ellipse)) - 48.44224110273838) > 1e-7) return { ok: false, detail: 'Ellipse arc length is inaccurate' };
    const a = window.app; await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
    const ids = [[0, 0], [10, 0], [0, 10], [30, 0], [35, 0], [27.5, Math.sqrt(18.75)]].map(([x, y]) => S.addPoint(f, x, y));
    const one = S.addArc(f, ids[0], ids[1], ids[2]), two = S.addArc(f, ids[3], ids[4], ids[5]);
    const fixes = ids.slice(0, 5).map((id) => { const p = S.getPoint(f, id); return S.addRel(f, 'fix', [id], { x: p.x, y: p.y }).id; });
    const sk = a.sketcher; sk.changed(); sk.sel = new Set([one, two]); a.ui.renderPM();
    const button = [...document.querySelectorAll('#pm .pm-rels button')].find((b) => b.textContent.includes('Equal Curve Length'));
    if (!button || ![...document.querySelectorAll('#pm .pm-rels button')].some((b) => b.textContent.includes('Equal Radius'))) return { ok: false, detail: 'Length and radius relations are not distinguishable in the panel' };
    button.click();
    const length = (id) => S.curveLength(f, S.getCurve(f, id));
    if (!f.constraints.some((k) => k.type === 'equalLength') || !sk.solveOk || Math.abs(length(one) - length(two)) > 1e-7 || Math.abs(S.radiusOf(f, S.getCurve(f, one)) - 10) > 1e-6 || Math.abs(S.radiusOf(f, S.getCurve(f, two)) - 5) > 1e-6) return { ok: false, detail: 'Equal lengths did not preserve different radii' };
    sk.undo(); if (f.constraints.some((k) => k.type === 'equalLength')) return { ok: false, detail: 'Undo did not remove Equal Curve Length' };
    sk.redo();
    f.constraints.find((k) => k.id === fixes[1]).x = 12;
    f.constraints.find((k) => k.id === fixes[2]).y = 12;
    sk.changed();
    if (!sk.solveOk || Math.abs(length(one) - 6 * Math.PI) > 1e-7 || Math.abs(length(one) - length(two)) > 1e-7) return { ok: false, detail: 'Arc length equality did not follow a source change' };
    const built = await a.kernel.rebuild(JSON.parse(JSON.stringify(a.doc)), null, null);
    if (built.errors.length || !built.sketches[f.id].data.constraints.some((k) => k.type === 'equalLength')) return { ok: false, detail: 'Equal Curve Length did not survive serialized rebuild' };
    const mixed = S.newSketchData(), p = S.addPoint(mixed, 0, 0), q = S.addPoint(mixed, 20, 0), line = S.addLine(mixed, p, q);
    const fix = (id) => { const p = S.getPoint(mixed, id); S.addRel(mixed, 'fix', [id], { x: p.x, y: p.y }); };
    fix(p); fix(q);
    const points = [[0, 40], [3, 40], [7, 40], [10, 40]].map(([x, y]) => S.addPoint(mixed, x, y));
    const spline = S.addCtrlSpline(mixed, points, 3); points.slice(0, 3).forEach(fix);
    S.addRel(mixed, 'horizontal', [mixed.curves.find((c) => c.ctrlOf === spline && c.p2 === points[3]).id]);
    S.addRel(mixed, 'equalLength', [line, spline]);
    const solved = V.solveSketch(mixed, Number);
    return { ok: solved.ok && !solved.bad.length && Math.abs(S.curveLength(mixed, S.getCurve(mixed, spline)) - 20) < 1e-7, detail: 'Exact rational quarter-circle and ellipse lengths; distinct UI actions; different-radius arcs stay equal in length after edits, undo/redo and rebuild; mixed line/spline constraint solves' };
  },

  async 'sketch-dimension-drafting-layout'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true); await wait(100);
    const sk = a.sketcher, p = S.addPoint(f, 0, 0), q = S.addPoint(f, 12, 0);
    S.addLine(f, p, q);
    const edge = S.addLine(f, S.addPoint(f, 20, 0), S.addPoint(f, 100, -24));
    const side = S.addLine(f, S.addPoint(f, 4, -20), S.addPoint(f, 4, -40));
    const L = Math.hypot(80, -24);
    const point = S.addPoint(f, 0, -20), centre = S.addPoint(f, 20 + 80 * 15 / L - 24 * 13 / L, -24 * 15 / L - 80 * 13 / L);
    S.getPoint(f, point).keep = true; S.getPoint(f, centre).keep = true;
    const twelve = S.addRel(f, 'dim', [p, q], { kind: 'hdist', value: 12, off: 10, driven: true });
    const four = S.addRel(f, 'dim', [point, side], { kind: 'pointLine', value: 4, off: 10, driven: true });
    const thirteen = S.addRel(f, 'dim', [centre, edge], { kind: 'pointLine', value: 13, off: 10, driven: true });
    sk.changed();
    const small = sk.dimGraphics(four, 1), wide = sk.dimGraphics(twelve, 0.1), normal = sk.dimGraphics(thirteen, 0.1);
    if (!small.segs.some((p) => p[0] < -1 || p[0] > 5)) return { ok: false, detail: 'Short dimension arrows were not placed outside' };
    if (wide.segs.some((p) => p[0] < -1e-8 || p[0] > 12 + 1e-8)) return { ok: false, detail: 'Wide dimension unnecessarily used outside arrows' };
    if (Math.abs(normal.textDir[0] * 80 + normal.textDir[1] * -24) > 1e-8) return { ok: false, detail: 'Perpendicular dimension text is not aligned with its dimension line' };
    const before = JSON.stringify([f.points, f.curves]);
    sk.moveDimensionLabel(thirteen, { x: 50, y: -25 }); sk.changed();
    await wait(60); // (the labels placed on the next frame: under load that can be a moment later)
    const after = sk.dims.find((d) => d.k.id === thirteen.id);
    const el = sk.dimPool[sk.dims.indexOf(after)];
    return { ok: JSON.stringify([f.points, f.curves]) === before && Math.hypot(after.at[0] - 50, after.at[1] + 25) < 1e-6 && !el.style.transform.includes('rotate(0rad)'), detail: '4 mm outside arrows, 12 mm inside arrows, aligned perpendicular text and movable extension-line layout; geometry preserved' };
  },

  async 'sketch-dimension-confirm-placement'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
    const sk = a.sketcher, p = S.addPoint(f, 0, 0), q = S.addPoint(f, 40, 0), line = S.addLine(f, p, q);
    const circle = S.addCircle(f, S.addPoint(f, 60, 0), 5);
    sk.changed(); sk.normalTo(false); a.viewport.camera.updateMatrixWorld(true);
    const v = viewEvents(), at = (x, y) => v.toScreen(sk.frame.o.clone().addScaledVector(sk.frame.u, x).addScaledVector(sk.frame.v, y));
    const count = () => f.constraints.filter((k) => k.type === 'dim').length;
    const before = sk.snapshotData(), history = sk.hist.length;
    sk.sel = new Set([line]); sk.setTool('dim');
    if (!sk.draw?.placing || count()) return { ok: false, detail: 'Preselection did not enter placement mode, or created a dimension immediately' };
    v.fire('pointermove', ...at(20, 15));
    if (!sk.dims.some((d) => d.preview) || count() || sk.snapshotData() !== before) return { ok: false, detail: 'Preview altered the sketch' };
    sk.key({ key: 'Escape' });
    if (sk.draw || count() || sk.hist.length !== history || sk.snapshotData() !== before) return { ok: false, detail: 'Esc committed a dimension or changed undo history' };
    sk.sel = new Set([line]); sk.setTool('dim');
    // Placement is an explicit phase: clicking on another curve must not change the chosen references.
    v.fire('pointermove', ...at(60, 5)); await v.click(...at(60, 5));
    const k = f.constraints.find((k) => k.type === 'dim'), dm = sk.dims.find((d) => d.k.id === k?.id);
    if (count() !== 1 || k.kind !== 'hdist' || k.refs.join() !== [p, q].join() || Math.hypot(dm.at[0] - 60, dm.at[1] - 5) > 1e-5) return { ok: false, detail: 'Confirmation picked different geometry or ignored the clicked label position' };
    sk.closeModify(); sk.sel = new Set([circle]); sk.setTool('dim');
    v.fire('pointermove', ...at(75, 20));
    if (count() !== 1) return { ok: false, detail: 'Circle preselection created a dimension before confirmation' };
    await v.click(...at(75, 20));
    const diameter = f.constraints.find((k) => k.type === 'dim' && k.kind === 'diameter');
    sk.closeModify();
    return { ok: count() === 2 && diameter?.refs[0] === circle && !sk.draw, detail: 'Preselected line and circle stay in preview until a placement click; Esc cancels without history changes; clicked text position is preserved even over other geometry' };
  },

  async 'sketch-dimension-placement'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true);
    const sk = a.sketcher, p = S.addPoint(f, 0, 0), q = S.addPoint(f, 40, 0), r = S.addPoint(f, 40, 30);
    const line = S.addLine(f, p, q), other = S.addLine(f, p, r), circle = S.addCircle(f, S.addPoint(f, 70, 0), 6);
    const arc = S.addArc(f, S.addPoint(f, 100, 0), S.addPoint(f, 106, 0), S.addPoint(f, 100, 6));
    const dims = [
      S.addRel(f, 'dim', [p, q], { kind: 'hdist', value: 40 }),
      S.addRel(f, 'dim', [q, r], { kind: 'vdist', value: 30 }),
      S.addRel(f, 'dim', [p, r], { kind: 'distance', value: 50, driven: true }),
      S.addRel(f, 'dim', [circle], { kind: 'radius', value: 6 }),
      S.addRel(f, 'dim', [circle], { kind: 'diameter', value: 12, driven: true }),
      S.addRel(f, 'dim', [line, other], { kind: 'angle', value: 36.86989764584402, driven: true }),
      S.addRel(f, 'dim', [r, line], { kind: 'pointLine', value: 30, driven: true }),
      S.addRel(f, 'dim', [arc], { kind: 'radius', value: 6, driven: true }),
    ];
    sk.changed();
    const geometry = JSON.stringify([f.points, f.curves]);
    for (const k of dims) {
      const dm = sk.dims.find((d) => d.k.id === k.id), target = k.refs[0] === arc ? [80, -20] : [dm.at[0] + 8, dm.at[1] + 6];
      const value = k.value;
      sk.moveDimensionLabel(k, { x: target[0], y: target[1] }); sk.changed();
      const moved = sk.dims.find((d) => d.k.id === k.id);
      if (Math.hypot(moved.at[0] - target[0], moved.at[1] - target[1]) > 1e-6 || k.value !== value || JSON.stringify([f.points, f.curves]) !== geometry) return { ok: false, detail: `${k.kind}: annotation failed to move independently of geometry/value` };
      if (k.refs[0] === arc && (k.ang < 0 || k.ang > Math.PI / 2)) return { ok: false, detail: 'Radius leader left the actual arc' };
    }
    const last = dims[dims.length - 1].id, pos = () => sk.dims.find((d) => d.k.id === last).at;
    const end = JSON.stringify(pos()); sk.undo();
    if (JSON.stringify(pos()) === end) return { ok: false, detail: 'Undo did not restore annotation position' };
    sk.redo();
    if (JSON.stringify(pos()) !== end) return { ok: false, detail: 'Redo did not restore annotation position' };
    const saved = JSON.parse(JSON.stringify(a.doc)), rebuilt = await a.kernel.rebuild(saved, null, null);
    const after = rebuilt.sketches[f.id]?.data.constraints.find((k) => k.id === last);
    return { ok: !rebuilt.errors.length && JSON.stringify(after?.labelOffset) === JSON.stringify(f.constraints.find((k) => k.id === last).labelOffset), detail: 'Seven dimension kinds moved without geometry/value changes; undo/redo and serialized kernel rebuild preserve annotation placement' };
  },

  async 'sketch-rename-underdefined'() {
    const a = window.app;
    await a.newDocument?.(); closeModals();
    const S = await import('/js/sketchmodel.js');
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    const p = S.addPoint(f, 2, 3), q = S.addPoint(f, 20, 5);
    S.addLine(f, p, q);
    a.doc.features.push(f); a.commit(); a.ui.renderTree();
    const row = document.querySelector(`#tree .tn[data-fid="${f.id}"]`);
    if (!row?.querySelector('.tl')?.textContent.startsWith('(-)')) return { ok: false, detail: 'Expected an under-defined sketch' };
    a.ui.renameFeature(f.id);
    const input = row.querySelector('input.rename');
    if (!input) return { ok: false, detail: 'Rename did not open' };
    input.value = 'Neck outline';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return { ok: f.name === 'Neck outline', detail: 'Renamed a sketch whose tree label includes (-)' };
  },

  async 'sketch-intersection-references'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), doc = M.newDoc();
    const plane = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 40 });
    const source = M.createFeature(doc, 'sketch', { plane: { ref: plane.id }, visible: false });
    const circle = S.addCircle(source, 'O', 40);
    const target = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    doc.features.push(plane, source, target); await a.setDoc(doc); closeModals(); await a.enterSketch(target, false); await wait(350);
    const sk = a.sketcher, vp = a.viewport; sk.intersectionCurve(); vp.setStandardView('iso', false); vp.camera.updateMatrixWorld(true);
    const frame = a.result.sketches.get(source.id).frame, world = frame.o.clone().addScaledVector(frame.u, 40);
    const v = viewEvents(), screen = v.toScreen(world);
    if (sk.externalHit({ clientX: screen[0], clientY: screen[1] }, { vertices: false })?.cid !== circle) return { ok: false, detail: 'Hidden source curve not pickable' };
    await v.click(...screen);
    if (target.constraints.filter(k => k.src?.intersection).length !== 2) return { ok: false, detail: 'Intersection click did not create two linked points' };
    await v.click(...screen);
    if (target.points.length !== 2) return { ok: false, detail: 'Repeated intersection duplicated points' };
    sk.setTool('select'); a.exitSketch(true); await a.rebuild();
    S.getCurve(source, circle).r = 50; source.rev = M.newRev(); await a.rebuild();
    const points = a.result.sketches.get(target.id).sketch.points;
    if (a.result.errors.size || !points.every(p => Math.abs(Math.abs(p.x) - 50) < 1e-6 && Math.abs(p.y - 40) < 1e-6)) return { ok: false, detail: 'Source edit broke intersection links' };
    await a.enterSketch(target, false); sk.setTool('convert'); vp.setStandardView('iso', false); vp.camera.updateMatrixWorld(true);
    const next = v.toScreen(frame.o.clone().addScaledVector(frame.u, 50)); await v.click(...next);
    return { ok: source.visible === false && target.constraints.some(k => k.src?.fid === source.id && !k.src.intersection), detail: 'Hidden source selection, linked circle-plane points, repeat click, radius update, independent projection and saved visibility' };
  },

  // a reference axis in a sketch: shown while sketching, picked in the view or the tree as a linked construction
  // line, a line made collinear with it, and the line following the axis when it moves
  async 'sketch-relation-to-reference-axis'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), doc = M.newDoc();
    const plane = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 30 });
    const axis = M.createFeature(doc, 'axis', { axisType: 'twoPlanes', planeA: 'front', planeB: plane.id });
    const sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const p1 = S.addPoint(sk, 10, 5), p2 = S.addPoint(sk, 50, 8), ln = S.addLine(sk, p1, p2);
    doc.features.push(plane, axis, sk); await a.setDoc(doc); closeModals();
    await until(() => !a.kernel.pending && a.result?.axes?.has(axis.id), 30000, 100);
    if (a.result.errors.size) return { ok: false, detail: 'rebuild: ' + [...a.result.errors.values()].join('; ') };
    await a.enterSketch(sk, false); await wait(300);
    const s = a.sketcher, vp = a.viewport, bad = [];
    vp.setStandardView('front', false); vp.camera.updateMatrixWorld(true);
    // in the view: the axis drawn through the turning point, picked there
    const ax = a.result.axes.get(axis.id), pv = vp.rotationPivot();
    const on = ax.o.clone().addScaledVector(ax.d, pv.clone().sub(ax.o).dot(ax.d) + 5);
    const v = viewEvents(), sc = v.toScreen(on);
    const ext = s.externalHit({ clientX: sc[0], clientY: sc[1] });
    if (ext?.kind !== 'extAxis' || ext.id !== axis.id) bad.push(`the view pick found ${JSON.stringify(ext?.kind)}`);
    // in the tree: a linked line along the axis, selected
    s.sel = new Set([ln]);
    a.treePickFeature(axis.id);
    const k = sk.constraints.find((x) => x.type === 'projected' && x.src?.kind === 'axis' && x.src.id === axis.id);
    if (!k) return { ok: false, detail: bad.concat('no linked reference from the tree click').join('; ') };
    if (!s.sel.has(k.refs[0]) || !s.sel.has(ln)) bad.push('the axis reference was not added to the selection');
    s.addRelation('collinear');
    const y = () => [p1, p2].map((id) => +S.getPoint(sk, id).y.toFixed(6));
    if (y().some((q) => Math.abs(q - 30) > 1e-6)) bad.push(`collinear with the axis: y ${y()}`);
    // clicking it again uses the same reference
    a.treePickFeature(axis.id);
    if (sk.constraints.filter((x) => x.type === 'projected' && x.src?.kind === 'axis').length !== 1) bad.push('a second click made a second reference');
    s.sel.clear(); a.exitSketch(true); await a.rebuild();
    plane.offset = 45; plane.rev = M.newRev(); await a.rebuild();
    const got = a.result.sketches.get(sk.id).sketch.points.filter((q) => q.id === p1 || q.id === p2).map((q) => +q.y.toFixed(6));
    if (a.result.errors.size || got.some((q) => Math.abs(q - 45) > 1e-6)) bad.push(`after moving the axis: y ${got} ${[...a.result.errors.values()].join('; ')}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'axis shown and picked in the view and the tree; a line collinear with it follows it from y 30 to 45' };
  },

  async 'sketch-intersection-spline'() {
    // a fit spline on Front crossing the Top plane: linked points at its crossings, checked against a dense sampling of
    // the spline (60,000 steps), on the plane, and following an edit of the spline
    const a = window.app, S = await import('/js/sketchmodel.js'), doc = M.newDoc();
    const source = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const fit = [[0, 5], [20, 30], [40, -10], [60, 20]].map((q) => S.addPoint(source, ...q)), spline = S.addFitSpline(source, fit);
    const target = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
    doc.features.push(source, target); await a.setDoc(doc); closeModals(); await a.rebuild();
    const arr = (fr) => ({ o: fr.o.toArray(), u: fr.u.toArray(), v: fr.v.toArray(), n: fr.n.toArray() });
    const check = async (stage) => {
      const sf = arr(a.result.sketches.get(source.id).frame), tf = arr(a.result.sketches.get(target.id).frame);
      const dist = (p) => (p[0] - tf.o[0]) * tf.n[0] + (p[1] - tf.o[1]) * tf.n[1] + (p[2] - tf.o[2]) * tf.n[2];
      const want = [];
      for (const g of S.splinePieces(a.result.sketches.get(source.id).sketch, S.getCurve(source, spline))) {
        let p0 = S.fromFrame2D(sf, ...S.bezierAt(g, 0)), d0 = dist(p0);
        for (let i = 1; i <= 15000; i++) {
          const p1 = S.fromFrame2D(sf, ...S.bezierAt(g, i / 15000)), d1 = dist(p1);
          if (d0 === 0) want.push(p0); else if (d0 * d1 < 0) want.push(p0.map((x, k) => x + (p1[k] - x) * d0 / (d0 - d1)));
          p0 = p1; d0 = d1;
        }
      }
      const linked = target.constraints.filter((k) => k.type === 'projected' && k.src?.intersection);
      const pts = a.result.sketches.get(target.id).sketch.points.filter((p) => linked.some((k) => k.refs.includes(p.id))).map((p) => S.fromFrame2D(tf, p.x, p.y));
      const off = (p) => Math.min(...want.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
      if (a.result.errors.size) return `${stage}: ${[...a.result.errors.values()].join('; ')}`;
      if (want.length < 2 || pts.length !== want.length) return `${stage}: ${pts.length} linked points for ${want.length} crossings`;
      const worst = Math.max(...pts.map(off)), plane = Math.max(...pts.map((p) => Math.abs(dist(p))));
      if (worst > 1e-5 || plane > 1e-9) return `${stage}: off the spline by ${worst} or the plane by ${plane}`;
      return { n: pts.length, worst };
    };
    const prims = S.intersectCurve(arr(a.result.sketches.get(target.id).frame), S.curve3D(a.result.sketches.get(source.id).sketch, S.getCurve(source, spline), arr(a.result.sketches.get(source.id).frame)));
    S.addProjected(target, prims, { kind: 'sketch', fid: source.id, cid: spline, intersection: true });
    target.rev = M.newRev(); await a.rebuild();
    const first = await check('linked');
    if (typeof first === 'string') return { ok: false, detail: first };
    S.getPoint(source, fit[1]).y = 12; source.rev = M.newRev(); await a.rebuild();
    const second = await check('after the spline was edited');
    if (typeof second === 'string') return { ok: false, detail: second };
    return { ok: true, detail: `${first.n} crossings linked (within ${first.worst.toExponential(1)} mm of a 60,000-step sampling, on the plane), ${second.n} after the spline was edited` };
  },

  async 'sketch-auto-line-relations'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),V=await import('/js/solver.js'),{Vector3}=await import('three'),d=M.newDoc(),f=M.createFeature(d,'sketch',{plane:{ref:'front'}}),p=S.addPoint(f,0,0),q=S.addPoint(f,40,20),reference=S.addLine(f,p,q);d.features.push(f);
    for(const id of [p,q]){const t=S.getPoint(f,id);S.addRel(f,'fix',[id],{x:t.x,y:t.y});}
    await a.newDocument?.();closeModals();await a.setDoc(d);await a.enterSketch(f,true);const sk=a.sketcher;sk.autoRelations=true;sk.normalTo(false);a.viewport.zoomToFit(null,false);a.viewport.camera.zoom=4;a.viewport.camera.updateProjectionMatrix();a.viewport.camera.updateMatrixWorld(true);sk.setTool('line');
    if(sk.lineInference({x:40,y:56},{x:0,y:30},9*sk.wpp()))return {ok:false,detail:'Direction far outside inference angle was snapped'};
    if(!sk.snap({x:60,y:30.05}).extension)return {ok:false,detail:'Line extension was not inferred'};
    if(sk.snap({x:40.01,y:20.01},{prev:{x:0,y:30}}).id!==q)return {ok:false,detail:'Directional inference displaced an endpoint snap'};
    const ref=S.getCurve(f,reference);ref.construction=true;if(sk.lineInference({x:40,y:50.05},{x:0,y:30},9*sk.wpp())?.inferCurve!==reference)return {ok:false,detail:'Construction reference ignored'};ref.ctrlOf='helper';if(sk.lineInference({x:40,y:50.05},{x:0,y:30},9*sk.wpp()))return {ok:false,detail:'Control polygon helper used for automatic inference'};delete ref.ctrlOf;ref.construction=false;
    sk.autoRelations=false;if(sk.snap({x:40,y:50.05},{prev:{x:0,y:30}}).inferCurve)return {ok:false,detail:'Disabled automatic relations still inferred parallel'};sk.autoRelations=true;
    const click=async(x,y)=>{a.viewport.camera.updateMatrixWorld(true);const v=viewEvents(),xy=v.toScreen(new Vector3(x,y,0));v.fire('pointermove',...xy);await v.click(...xy);};
    await click(0,30);await click(40,50.05);sk.setTool('select');
    const parallel=f.constraints.find(k=>k.type==='parallel');if(!parallel||parallel.refs[0]!==reference||!sk.solveOk)return {ok:false,detail:'Real parallel drawing did not create a persistent relation'};
    sk.setTool('line');await click(40,20);await click(70,35.05);sk.setTool('select');if(!f.constraints.some(k=>k.type==='collinear'&&k.refs[0]===reference)||!sk.solveOk)return {ok:false,detail:'Continuation did not create collinear relation'};
    sk.setTool('line');await click(100,50.05);const extension=f.constraints.find(k=>k.autoExtension&&k.refs[0]===sk.draw.last),start=S.getPoint(f,sk.draw.last);if(!extension||sk.lineInference({x:start.x+30,y:start.y+15},start,9*sk.wpp())?.inferCurve!==extension.refs[1])return {ok:false,detail:'Collinear continuation changed its extension source'};await click(130,65.05);sk.setTool('select');if(f.constraints.filter(k=>k.type==='collinear').length!==2||f.constraints.some(k=>k.autoExtension))return {ok:false,detail:'Extension did not become a clean collinear relation'};
    const snapshot=sk.snapshotData();sk.undo();if(f.constraints.filter(k=>k.type==='collinear').length!==1)return {ok:false,detail:'Undo kept automatic relation'};sk.redo();if(sk.snapshotData()!==snapshot)return {ok:false,detail:'Redo changed automatic relation'};
    const saved=JSON.parse(JSON.stringify(f));saved.constraints.find(k=>k.type==='fix'&&k.refs[0]===q).y=30;const solved=V.solveSketch(saved,Number);if(!solved.ok)return {ok:false,detail:'Source direction edit broke inferred relations'};
    const line=id=>{const c=S.getCurve(saved,id);return [S.getPoint(saved,c.p1),S.getPoint(saved,c.p2)];},[ra,rb]=line(reference),u=[rb.x-ra.x,rb.y-ra.y];
    for(const k of saved.constraints.filter(k=>['parallel','collinear'].includes(k.type))){const [aa,bb]=line(k.refs[1]),v=[bb.x-aa.x,bb.y-aa.y];if(Math.abs(u[0]*v[1]-u[1]*v[0])/(Math.hypot(...u)*Math.hypot(...v))>1e-6)return {ok:false,detail:'Inferred direction did not follow saved source edit'};}
    a.exitSketch(false);return {ok:true,detail:'Actual parallel/collinear and extension drawing, automatic-relations toggle, angle rejection, undo/redo, serialization and source edits'};
  },

  async 'sketch-projection-source'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),{Vector3}=await import('three'),doc=M.newDoc(),sources=[];
    for(let i=0;i<2;i++){const f=M.createFeature(doc,'sketch',{name:i?'Sketch1':'Outline',visible:!i,plane:{ref:'front'}}),p=[[0,0],[40,0],[40,20],[0,20]].map(q=>S.addPoint(f,...q));S.addLine(f,p[0],p[1]);S.addLine(f,p[3],p[2]);S.addLine(f,p[0],p[3]);doc.features.push(f);sources.push(f);}
    const target=M.createFeature(doc,'sketch',{plane:{ref:'front'}});doc.features.push(target);await a.newDocument?.();closeModals();await a.setDoc(doc);await a.enterSketch(target,true);const sk=a.sketcher;sk.setTool('convert');sk.normalTo(false);a.viewport.zoomToFit(null,false);await wait(100);
    const choose=value=>{const s=document.querySelector('[data-projection-source]');s.value=value;s.dispatchEvent(new Event('change'));};choose('sketch:'+sources[1].id);
    const point=(x,y)=>{a.viewport.camera.updateMatrixWorld(true);const v=viewEvents();return {v,p:v.toScreen(new Vector3(x,y,0))};};
    for(const y of [0,20]){const {v,p}=point(20,y);await v.click(...p);}
    const projected=target.constraints.filter(k=>k.type==='projected');if(target.curves.length!==2||projected.length!==2||projected.some(k=>k.src.fid!==sources[1].id))return {ok:false,detail:'Overlapping source filter projected the wrong sketch or an extra connecting edge'};
    if(sources[0].visible!==true||sources[1].visible!==false)return {ok:false,detail:'Source filtering changed saved visibility'};
    choose('model');const {p}=point(0,10);if(sk.externalHit({clientX:p[0],clientY:p[1]},{vertices:false}))return {ok:false,detail:'Model-only mode still picked a sketch'};
    choose('sketch:'+sources[0].id);const sourceHit=sk.externalHit({clientX:p[0],clientY:p[1]},{vertices:false});if(sourceHit?.fid!==sources[0].id)return {ok:false,detail:'Source switch did not change eligible entities'};
    sk.setTool('intersect');if(sk.externalHit({clientX:p[0],clientY:p[1]},{vertices:false})?.fid!==sources[0].id)return {ok:false,detail:'Intersection Curve lost the source filter'};
    sk.setTool('select');if(sources[0].visible!==true||sources[1].visible!==false)return {ok:false,detail:'Leaving projection changed source visibility'};
    a.exitSketch(true);await a.setDoc(JSON.parse(JSON.stringify(a.doc)));const saved=M.findFeature(a.doc,target.id);if(saved.constraints.filter(k=>k.type==='projected').some(k=>k.src.fid!==sources[1].id))return {ok:false,detail:'Reopen lost the selected source reference'};
    return {ok:true,detail:'Two real canvas picks on overlapping sketches create exactly two curves linked to the selected source; switching source/model filters, visibility and reopen'};
  },

  async 'sketch-project-small-arc'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const doc = M.newDoc(), source = M.createFeature(doc, 'sketch', { plane: { ref: 'front' }, visible: true });
    const centre = S.addPoint(source, 0, 0), start = S.addPoint(source, 2, 0), end = S.addPoint(source, 0, 2);
    const arc = S.addArc(source, centre, start, end);
    const target = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    doc.features.push(source, target); await a.setDoc(doc); closeModals(); await a.enterSketch(target, false); await wait(300);
    const sk = a.sketcher, vp = a.viewport;
    sk.normalTo(false); vp.camera.zoom = 1; vp.camera.updateProjectionMatrix(); vp.camera.updateMatrixWorld(true);
    const world = sk.frame.o.clone().addScaledVector(sk.frame.u, Math.SQRT2).addScaledVector(sk.frame.v, Math.SQRT2);
    const v = viewEvents(), screen = v.toScreen(world);
    const event = { clientX: screen[0], clientY: screen[1] };
    const hit = sk.externalHit(event, { vertices: false });
    if (hit?.kind !== 'extCurve' || hit.cid !== arc) return { ok: false, detail: `Project Edges picked ${hit?.kind} instead of the small arc` };
    sk.setTool('convert'); await v.click(...screen);
    const projection = target.constraints.find((k) => k.type === 'projected');
    if (!projection || projection.src.cid !== arc || projection.ref || S.getCurve(target, projection.refs[0])?.type !== 'arc') return { ok: false, detail: 'Click did not create a persistent projected arc' };
    // A previously selected external entity may already have an automatic reference.
    // An explicit Project Edges click must promote it, rather than report "already in sketch".
    projection.ref = true; S.getCurve(target, projection.refs[0]).construction = true;
    sk.sel.clear(); await v.click(...screen);
    if (projection.ref || S.getCurve(target, projection.refs[0]).construction || target.constraints.filter((k) => k.type === 'projected').length !== 1) return { ok: false, detail: 'Explicit projection did not promote an automatic reference in place' };
    sk.setTool('select'); sk.sel.clear(); a.exitSketch(true); await a.rebuild();
    await a.enterSketch(source, false); a.exitSketch(true); await a.rebuild();
    if (!S.getCurve(target, projection.refs[0])) return { ok: false, detail: 'Opening and closing the source removed the projection' };
    S.getPoint(source, centre).x += 5; S.getPoint(source, start).x += 5; S.getPoint(source, end).x += 5; source.rev = M.newRev();
    await a.rebuild(); await a.enterSketch(target, false);
    const curve = S.getCurve(target, projection.refs[0]);
    return { ok: !a.result.errors.size && !!curve && Math.abs(S.getPoint(target, curve.c).x - 5) < 1e-6, detail: 'Small arc selected instead of nearby vertices; persistent projection survives exit, source translation and reopening' };
  },

  // Projected geometry trimmed, split or extended stays linked along its source: a projected circle trimmed into an
  // arc, a projected line split in two and a projected arc extended all rebuild without "projected reference could
  // not be found", and follow the source when it changes (the arc to the new radius, the line pieces to the new line);
  // a sketch saved before (a circle trimmed into an arc, its relation not marked) rebuilds and follows too
  async 'sketch-project-trimmed'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const fr = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
    const doc = M.newDoc(), source = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const circ = S.addCircle(source, S.addPoint(source, 0, 0), 80);
    const lineId = S.addLine(source, S.addPoint(source, -100, 120), S.addPoint(source, 100, 120));
    const arcId = S.addArc(source, S.addPoint(source, 0, -200), S.addPoint(source, 50, -200), S.addPoint(source, 0, -150));
    const target = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const project = (cid) => S.addProjected(target, S.projectCurve(fr, S.curve3D(source, S.getCurve(source, cid), fr)), { kind: 'sketch', fid: source.id, cid })[0];
    const tc = project(circ), tl = project(lineId), ta = project(arcId);
    // a construction line across the circle's middle to trim it against, and one for the arc to be extended to
    S.addLine(target, S.addPoint(target, -150, 0), S.addPoint(target, 150, 0), true);
    S.addLine(target, S.addPoint(target, -30, -250), S.addPoint(target, -30, -100), true);
    if (!S.trimAt(target, tc, 0, -80)) return { ok: false, detail: 'The projected circle could not be trimmed' };
    if (!S.splitAt(target, tl, 0, 120)) return { ok: false, detail: 'The projected line could not be split' };
    if (!S.extendAt(target, ta, 0, -150)) return { ok: false, detail: 'The projected arc could not be extended' };
    // the same trim as a sketch saved before: a second copy whose relation is not marked
    const old = JSON.parse(JSON.stringify(target));
    for (const k of old.constraints) if (k.type === 'projected' && S.getCurve(old, k.refs[0])?.type === 'arc' && k.src.cid === circ) { delete k.part; }
    old.id = 'f' + (doc.nextId++); doc.features.push(source, target, old); await a.setDoc(doc); closeModals(); await a.rebuild();
    const errs = () => [...a.result.errors].map(([id, e]) => `${id}: ${e.message || e}`).join('; ');
    if (a.result.errors.size) return { ok: false, detail: `Rebuild after trimming: ${errs()}` };
    const arcs = (sk) => sk.constraints.filter((k) => k.type === 'projected').map((k) => S.getCurve(sk, k.refs[0]));
    const rad = (sk, c) => { const C = S.getPoint(sk, c.c), P = S.getPoint(sk, c.p1); return Math.hypot(P.x - C.x, P.y - C.y); };
    if (arcs(target).length !== 4 || arcs(target).some((c) => !c)) return { ok: false, detail: `Expected 4 linked curves (arc, two line pieces, extended arc), got ${arcs(target).length}` };
    // the source changed: circle Ø180, line 10 higher, the arc 20 bigger
    S.getCurve(source, circ).r = 90;
    for (const p of source.points) if (Math.abs(p.y - 120) < 1e-9) p.y = 130;
    S.getPoint(source, S.getCurve(source, arcId).p1).x = 70; S.getPoint(source, S.getCurve(source, arcId).p2).y = -130;
    source.rev = M.newRev(); await a.rebuild();
    if (a.result.errors.size) return { ok: false, detail: `Rebuild after the source changed: ${errs()}` };
    const t2 = M.findFeature(a.doc, target.id), o2 = M.findFeature(a.doc, old.id), bad = [];
    for (const sk of [t2, o2]) {
      const k = sk.constraints.find((x) => x.type === 'projected' && x.src.cid === circ), c = S.getCurve(sk, k.refs[0]);
      if (c.type !== 'arc' || Math.abs(rad(sk, c) - 90) > 1e-6 || !k.part) bad.push(`${sk === t2 ? '' : 'old '}trimmed circle r ${rad(sk, c)}`);
    }
    for (const k of t2.constraints.filter((x) => x.type === 'projected' && x.src.cid === lineId)) {
      const c = S.getCurve(t2, k.refs[0]);
      if ([c.p1, c.p2].some((id) => Math.abs(S.getPoint(t2, id).y - 130) > 1e-6)) bad.push('line piece off the moved line');
    }
    const ka = t2.constraints.find((x) => x.type === 'projected' && x.src.cid === arcId), ea = S.getCurve(t2, ka.refs[0]);
    if (Math.abs(rad(t2, ea) - 70) > 1e-6) bad.push(`extended arc r ${rad(t2, ea)}`);
    if (t2.constraints.filter((x) => x.type === 'projected' && x.src.cid === lineId).length !== 2) bad.push('the split line has no second linked piece');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'Trimmed circle, split line and extended arc stay linked and follow the source; an older trimmed circle rebuilds' };
  },

  async 'sketch-project-spline'() {
    const S = await import('/js/sketchmodel.js');
    const source = S.newSketchData(), dest = S.newSketchData();
    const pts = [[0, 0], [0, 4], [4, 8], [8, 8], [12, 4], [12, 0]].map(([x, y]) => S.addPoint(source, x, y));
    const id = S.addCtrlSpline(source, pts, 5), c = S.getCurve(source, id);
    const fr = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
    const target = { ...fr, o: [0, 0, 19] };
    const project = () => S.projectCurve(target, S.curve3D(source, c, fr), { preserveSpline: true });
    const ids = S.addProjected(dest, project(), { kind: 'sketch', fid: 'source', cid: id });
    const d = S.getCurve(dest, ids[0]), k = dest.constraints.find((k) => k.type === 'projected');
    if (ids.length !== 1 || d.type !== 'spline' || d.degree !== 5 || !k.src.spline) return { ok: false, detail: 'Projection did not preserve one linked spline' };
    const expected = S.curvePoints(source, c), actual = S.curvePoints(dest, d);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) return { ok: false, detail: 'Projection changed the curve' };
    S.getPoint(source, pts[2]).y += 3;
    if (!S.updateProjected(dest, k, project()) || k.pts[d.pts[2]][1] !== 11) return { ok: false, detail: 'Source edit did not update projection targets' };
    const legacy = S.projectCurve(target, S.curve3D(source, c, fr));
    return { ok: legacy.length > 1 && legacy.every((g) => g.type === 'line'), detail: 'One degree-5 linked spline, source edits followed, legacy segment projections preserved' };
  },

  // a control-point spline crossing its own control polygon: a click where they cross picks the polygon's leg (the
  // spline can be picked anywhere else), so the leg can be dimensioned; elsewhere along the curve, the spline
  async 'sketch-pick-polygon-leg'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const sk = a.sketcher, S = await import('/js/sketchmodel.js');
    const pts = [[0, 0], [20, 5], [20, 35], [40, 40]].map(([x, y]) => S.addPoint(sk.f, x, y));
    const sp = S.addCtrlSpline(sk.f, pts, 3);
    sk.changed(); a.viewport.zoomToFit(); await wait(200);
    // (the curve passes through (20, 20), on the middle leg; at its quarter it is off the polygon)
    const atCross = sk.hitTest({ x: 20, y: 20 }), q = S.splinePieces(sk.f, S.getCurve(sk.f, sp))[0], onCurve = S.bezierAt(q, 0.3);
    const elsewhere = sk.hitTest({ x: onCurve[0], y: onCurve[1] });
    const leg = S.getCurve(sk.f, atCross?.id);
    await a.exitSketch(true);
    const ok = leg?.ctrlOf === sp && elsewhere?.id === sp;
    return { ok, detail: `where they cross: ${leg ? (leg.ctrlOf ? 'the polygon leg' : leg.type) : 'nothing'}; along the curve: ${elsewhere?.id === sp ? 'the spline' : elsewhere?.kind}` };
  },

  // relations and dimensions of deleted geometry leave nothing on the screen: a line with Horizontal and two circles
  // with Equal and a diameter; the circles deleted, the labels shown are the ones left (the hidden ones are not drawn)
  async 'sketch-stale-labels'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const sk = a.sketcher, S = await import('/js/sketchmodel.js');
    const L = S.addLine(sk.f, S.addPoint(sk.f, -30, 0), S.addPoint(sk.f, 30, 2));
    S.addRel(sk.f, 'horizontal', [L]);
    const c1 = S.addCircle(sk.f, S.addPoint(sk.f, -10, 20), 4), c2 = S.addCircle(sk.f, S.addPoint(sk.f, 10, 20), 4);
    S.addRel(sk.f, 'equal', [c1, c2]);
    S.addRel(sk.f, 'dim', [c1], { kind: 'diameter', value: 8 });
    sk.changed(); await wait(200);
    const shown = () => [[...sk.dimPool].filter((e) => getComputedStyle(e).display !== 'none').length, [...sk.relPool].filter((e) => getComputedStyle(e).display !== 'none').length];
    const before = shown();
    sk.sel = new Set([c1, c2]);
    sk.deleteSelected();
    await wait(200);
    const after = shown(), left = [sk.dims.length, sk.rels.length];
    await a.exitSketch(true);
    const ok = before[0] >= 1 && before[1] > after[1] && after[0] === left[0] && after[1] === left[1];
    return { ok, detail: `before: ${before[0]} dimension(s), ${before[1]} relation symbol(s); after deleting the circles: ${after[0]} and ${after[1]} shown (${left[0]} and ${left[1]} left)` };
  },

  // the sketch's selection box, with the pointer: a rectangle and a circle beside it. Dragged left to right round the
  // rectangle (a window): its four lines and four corners, not the circle; dragged right to left over part of the
  // circle (crossing): the circle and its centre, not the rectangle; Ctrl adds to what is selected
  // A relation refused says why: two horizontal lines, their starts 10 apart (dimension): made parallel, it is already
  // satisfied by the Horizontal relations (named); made collinear, it would over-define the sketch, and the message
  // names relations in the way, shown selected
  async 'relation-diagnosis'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const sk = a.sketcher, S = await import('/js/sketchmodel.js');
    const ends = [], line = (y) => { const p = S.addPoint(sk.f, 0, y); ends.push(p); return S.addLine(sk.f, p, S.addPoint(sk.f, 40, y)); };
    const id = (x) => x?.id ?? x;
    const l1 = line(0), l2 = line(10);
    sk.changed();
    const msgs = [], toast = a.toast;
    a.toast = (m) => msgs.push(m);
    try {
      const set = [['horizontal', [id(l1)]], ['horizontal', [id(l2)]], ['dim', [id(ends[0]), id(ends[1])], { kind: 'vdist', value: 10 }]].map((c) => sk.tryAddConstraints([c]));
      const n0 = sk.f.constraints.length;
      const par = sk.tryAddConstraints([['parallel', [id(l1), id(l2)]]]);
      const parMsg = msgs.at(-1) || '';
      const col = sk.tryAddConstraints([['collinear', [id(l1), id(l2)]]]);
      const colMsg = msgs.at(-1) || '', colSel = [...sk.sel];
      const known = sk.f.constraints.filter((k) => k.type === 'horizontal' || k.type === 'dim').map((k) => k.id);
      const ok = set.every(Boolean) && !par && !col && sk.f.constraints.length === n0
        && /Parallel is already satisfied: Horizontal, Horizontal \(highlighted\) already define the geometry/.test(parMsg)
        && /Collinear would over-define the sketch: it conflicts with .*(Horizontal|dimension)/.test(colMsg) && colSel.length && colSel.every((x) => known.includes(x));
      return { ok, detail: `parallel: "${parMsg}"; collinear: "${colMsg}" (${colSel.length} selected)` };
    } finally { a.toast = toast; await a.exitSketch?.(false); }
  },

  // Measure snaps: a 100 × 60 × 10 block with a Ø10 hole at x = −30, seen from the top. Hovering at the hole's centre
  // marks "Centre"; clicked, then the middle of the block's long edge ("Midpoint"): the distance between them, both
  // numbered on the model. With "Keep the first item" a third click (the middle of a short edge) replaces the second,
  // and the panel lists both distances measured
  async 'measure-snaps'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const d = a.doc, S = await import('/js/sketchmodel.js');
    const s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.buildCenterRect(s0, 'O', 0, 0, 50, 30);
    const s1 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.addCircle(s1, S.addPoint(s1, -30, 0), 5);
    for (const x of [s0, M.createFeature(d, 'extrude', { sketch: s0.id, depth: 10 }), s1, M.createFeature(d, 'extrude', { sketch: s1.id, op: 'cut', end: 'through2', depth: 10 })]) M.insertFeature(d, x);
    a.commit();
    await a.rebuild();
    await wait(300);
    const { vp, fire, toScreen, click } = viewEvents();
    vp.setStandardView('top', false); vp.zoomToFit(null, false); await wait(300);
    a.startMeasure();
    const V = (x, y, z) => vp.camera.position.clone().set(x, y, z);
    const marks = (cls) => [...document.querySelectorAll('.point-mark' + (cls ? '.' + cls : ''))].map((x) => x.textContent);
    try {
      const c = toScreen(V(-30, 10, 0));
      fire('pointermove', c[0] + 2, c[1] + 1); await wait(80);
      const hover = marks().join('|');
      await click(...c);
      const m1 = toScreen(V(0, 10, 30)), m2 = toScreen(V(50, 10, 0));
      await click(...m1);
      await wait(200);
      const pm = a.pm, labels1 = pm.picks.map((x) => x.label).join(','), dist1 = pm.result?.distance, picked = marks('pick').join(',');
      pm.keepFirst = true;
      await click(...m2);
      await wait(200);
      const labels2 = pm.picks.map((x) => x.label).join(','), dist2 = pm.result?.distance, hist = pm.history.length;
      const near = (v, w) => Math.abs(v - w) < 1e-3;
      // (the centre of the top or the bottom of the hole: they are one point in this view)
      const ok = /Centre/.test(hover) && labels1 === 'Centre,Midpoint' && (near(dist1, Math.hypot(30, 30)) || near(dist1, Math.hypot(30, 30, 10))) && picked === '1,2'
        && labels2 === 'Centre,Midpoint' && (near(dist2, 80) || near(dist2, Math.hypot(80, 10))) && hist === 2;
      return { ok, detail: `hover "${hover}"; picked ${labels1} (${picked}): ${dist1?.toFixed(3)} mm; keeping the first: ${labels2}: ${dist2?.toFixed(3)} mm; ${hist} measured` };
    } finally { a.cancelPM(); }
  },

  // A variable fillet's point dragged along its edge: a 100 × 60 × 10 block, a fillet on one top edge (R2 at its
  // vertices) with a point at 50 % (R5); pressed on its mark and dragged to the place a quarter of the way along, it
  // is there (about 25 %), the mark follows, and the fillet rebuilds with it there
  async 'fillet-point-drag'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const d = a.doc, S = await import('/js/sketchmodel.js');
    const s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.buildCenterRect(s0, 'O', 0, 0, 50, 30);
    const ex = M.createFeature(d, 'extrude', { sketch: s0.id, depth: 10 });
    for (const x of [s0, ex]) M.insertFeature(d, x);
    a.commit(); await a.rebuild();
    const vp = a.viewport;
    // (a top edge along X: the one through (0, 10, ±30) the model has)
    const edgeP = [[0, 10, 30], [0, 10, -30]].find((q) => vp.edgeIndexForPoint(q) >= 0);
    const fl = M.createFeature(d, 'fillet', { filletType: 'variable', radiusMode: 'vertices', radius: 2, edges: [{ p: edgeP }], edgePoints: [{ edge: 0, t: 50, r: 5 }] });
    M.insertFeature(d, fl); a.commit(); await a.rebuild();
    const v0 = ((await a.kernel.request('measure', { refs: [{ kind: 'body', id: a.result.bodies[0].id }] })).items?.[0] || {}).volume;
    a.editFeature(fl.id);
    // (the model as it was before the fillet, shown for editing: its edges come once that is built, which on a slow
    // machine takes a while)
    await until(() => (a.pm?.feature && !a.kernel.pending && a.filletPoints(a.pm.feature)?.[0]) || null, 20000);
    vp.setStandardView('iso', false); vp.zoomToFit(null, false); await wait(300);
    const { fire, toScreen } = viewEvents();
    const f = a.pm.feature, at = a.filletPoints(f)?.[0];
    if (!at) return { ok: false, detail: 'the point of the fillet was not found on its edge (the model as it was before the fillet was not shown)' };
    const quarter = (() => { const { P, L } = at, s = L[L.length - 1] / 4; let k = 1; while (k < P.length - 1 && L[k] < s) k++; return P[k - 1].clone().lerp(P[k], (s - L[k - 1]) / ((L[k] - L[k - 1]) || 1)); })();
    const from = toScreen(vp.camera.position.clone().set(...at.p)), to = toScreen(quarter);
    fire('pointerdown', ...from, { button: 0, buttons: 1 }); await wait(40);
    for (let k = 1; k <= 5; k++) { fire('pointermove', from[0] + ((to[0] - from[0]) * k) / 5, from[1] + ((to[1] - from[1]) * k) / 5, { button: 0, buttons: 1 }); await wait(30); }
    const during = a.filletPoints(f)?.[0]?.p || [NaN, NaN, NaN];
    fire('pointerup', ...to, { button: 0, buttons: 0 }); await wait(100);
    await until(() => !a.kernel.pending, 30000);
    await wait(300);
    const t1 = f.edgePoints[0].t, moved = Math.hypot(...during.map((x, k) => x - quarter.toArray()[k]));
    a.okPM?.(); await wait(200); await a.rebuild();
    const v1 = ((await a.kernel.request('measure', { refs: [{ kind: 'body', id: a.result.bodies[0].id }] })).items?.[0] || {}).volume;
    const ok = Math.abs(t1 - 25) < 1.5 && moved < 1 && !a.result.errors?.length && Math.abs(v1 - v0) > 1e-3;
    return { ok, detail: `dragged from 50 % to ${t1} % (the mark ${moved.toFixed(2)} mm from the quarter point while dragging); volume ${v0?.toFixed(2)} → ${v1?.toFixed(2)} mm³${a.result.errors?.length ? ' ' + JSON.stringify(a.result.errors) : ''}` };
  },

  // The manual inside RazorCAD: F1 with the Fillet panel open shows the manual's Fillet section in a panel at the
  // right; the search finds Freeform; its left edge dragged 100 px left makes it 100 px wider (and the 3D view
  // narrower); ✕ closes it with the part as it was; ⧉ puts it in a window of its own (a pop-up in the browser) at the
  // same section, the panel closed; F1 then shows there; ⇤ in that window docks it back; Ctrl+K finds manual sections
  async 'help-manual-panel'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const d = a.doc, S = await import('/js/sketchmodel.js');
    const s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.buildCenterRect(s0, 'O', 0, 0, 50, 30);
    const ex = M.createFeature(d, 'extrude', { sketch: s0.id, depth: 10 });
    for (const x of [s0, ex]) M.insertFeature(d, x);
    a.commit(); await a.rebuild();
    const panel = document.getElementById('helppanel'), out = [];
    const key = (k, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
    try {
      a.startFeature('fillet'); await wait(200);
      const cw0 = a.viewport.canvas.clientWidth;
      key('F1');
      await until(() => !panel.hidden && panel.querySelector('.hv-article h2') || null, 10000);
      const title = panel.querySelector('.hv-article h2')?.textContent;
      await wait(300);
      const cw1 = a.viewport.canvas.clientWidth;
      out.push(['F1 on the Fillet panel: the Fillet section, the view narrower', title === 'Fillet' && cw1 < cw0 - 200, `${title}; view ${cw0} → ${cw1} px`]);
      a.cancelPM?.(); await wait(100);
      // (search)
      const input = panel.querySelector('.hv-q');
      input.value = 'freeform'; input.dispatchEvent(new Event('input'));
      await until(() => panel.querySelector('.hv-hit') || null, 5000);
      const first = panel.querySelector('.hv-hit b')?.textContent;
      out.push(['the search for "freeform" finds the Freeform section first', first === 'Freeform', first]);
      panel.querySelector('.hv-hit').click();
      await until(() => panel.querySelector('.hv-article h2')?.textContent === 'Freeform' || null, 5000);
      out.push(['clicked, it is shown with the word marked', !!panel.querySelector('.hv-article mark'), panel.querySelector('.hv-article h2')?.textContent]);
      // (wider by dragging its left edge)
      const sp = document.getElementById('help-splitter'), r = sp.getBoundingClientRect(), w0 = panel.getBoundingClientRect().width;
      const ev = (t, x) => sp.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: r.top + 50, button: 0, buttons: t === 'pointerup' ? 0 : 1, pointerId: 1, bubbles: true }));
      try { ev('pointerdown', r.left + 2); ev('pointermove', r.left - 48); ev('pointermove', r.left - 98); ev('pointerup', r.left - 98); } catch (e) { out.push(['drag', false, String(e)]); }
      await wait(200);
      const w1 = panel.getBoundingClientRect().width;
      out.push(['its left edge dragged 100 px left: 100 px wider', Math.abs(w1 - w0 - 100) < 3, `${w0} → ${w1} px`]);
      // (closed: the part as it was)
      const n0 = a.doc.features.length, tabs0 = a.tabs.length;
      panel.querySelector('[data-help-close]').click(); await wait(200);
      out.push(['✕ closes it; the part stays open as it was', panel.hidden && a.doc === d && a.doc.features.length === n0 && a.tabs.length === tabs0 && a.viewport.canvas.clientWidth > cw1 + 200, `features ${a.doc.features.length}, tabs ${a.tabs.length}, view ${a.viewport.canvas.clientWidth} px`]);
      // (a window of its own)
      await a.ui.help.open('Fillet');
      await until(() => panel.querySelector('.hv-article h2')?.textContent === 'Fillet' || null, 5000);
      panel.querySelector('[data-help-pop]').click();
      const P = await import('/js/platform.js');
      // (a slow machine: the window and its manual take a while to load)
      const win = await until(() => { const w = P.platform._helpWin; return w && !w.closed && w.document?.querySelector('.hv-article h2') ? w : null; }, 40000).catch(() => null);
      out.push(['⧉: a window of its own at the same section, the panel closed', !!win && win.document.querySelector('.hv-article h2').textContent === 'Fillet' && panel.hidden, win ? win.document.querySelector('.hv-article h2')?.textContent : 'no window (pop-ups blocked?)']);
      if (win) {
        await a.ui.help.open('Freeform');
        await until(() => win.document.querySelector('.hv-article h2')?.textContent === 'Freeform' || null, 5000).catch(() => null);
        out.push(['help asked for again: shown in that window, not the panel', win.document.querySelector('.hv-article h2')?.textContent === 'Freeform' && panel.hidden, win.document.querySelector('.hv-article h2')?.textContent]);
        win.document.querySelector('[data-help-dock]').click();
        await until(() => !panel.hidden || null, 5000).catch(() => null);
        await wait(200);
        out.push(['⇤ docks it back at the same section, the window closed', !panel.hidden && panel.querySelector('.hv-article h2')?.textContent === 'Freeform' && win.closed, `${panel.hidden ? 'hidden' : panel.querySelector('.hv-article h2')?.textContent}, window ${win.closed ? 'closed' : 'open'}`]);
      }
      a.ui.help.close();
      // (the command search)
      key('k', { ctrlKey: true }); await wait(100);
      const cs = document.querySelector('#cmd-search input');
      if (cs) { cs.value = 'harness formboard'; cs.dispatchEvent(new Event('input')); await wait(100); }
      const rows = [...document.querySelectorAll('#cmd-search .cs-manual')].map((x) => x.querySelector('.cs-l')?.textContent);
      out.push(['Ctrl+K finds sections of the manual too', rows.length > 0, rows.join('; ')]);
      document.querySelector('#cmd-search')?.remove();
    } finally { a.ui.help.close(); try { P_close(); } catch { /* none */ } }
    function P_close() { import('/js/platform.js').then((P) => { try { P.platform._helpWin?.close(); } catch { /* gone */ } }); }
    const bad = out.filter((x) => !x[1]);
    return { ok: !bad.length, detail: out.map(([n, ok, v]) => `${ok ? '✓' : '✗'} ${n} (${v})`).join('; ') };
  },

  // A freeform face's handle dragged on the model: a 100 × 60 × 10 block, its top face reshaped by one handle 2 mm up;
  // pressed on the handle's mark and dragged up the screen, the handle's height grows, the mark follows while dragging
  // and the face rebuilds through it (more volume)
  async 'freeform-handle-drag'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const d = a.doc, S = await import('/js/sketchmodel.js');
    const s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    S.buildCenterRect(s0, 'O', 0, 0, 50, 30);
    const ex = M.createFeature(d, 'extrude', { sketch: s0.id, depth: 10 });
    const ff = M.createFeature(d, 'freeform', { faces: [{ p: [0, 10, 0] }], nu: 1, nv: 1, h0: 2 });
    for (const x of [s0, ex, ff]) M.insertFeature(d, x);
    a.commit(); await a.rebuild();
    const vol = async () => ((await a.kernel.request('measure', { refs: [{ kind: 'body', id: a.result.bodies[0].id }] })).items?.[0] || {}).volume;
    const v0 = await vol();
    a.editFeature(ff.id);
    await until(() => (a.pm?.feature && !a.kernel.pending && a.freeformHandles(a.pm.feature)?.[0]) || null, 20000);
    const vp = a.viewport;
    vp.setStandardView('iso', false); vp.zoomToFit(null, false); await wait(300);
    const { fire, toScreen } = viewEvents();
    const f = a.pm.feature, at = a.freeformHandles(f)?.[0];
    if (!at) return { ok: false, detail: 'the handle was not shown' };
    const from = toScreen(vp.camera.position.clone().set(...at.p)), to = [from[0], from[1] - 60];
    fire('pointerdown', ...from, { button: 0, buttons: 1 }); await wait(40);
    for (let k = 1; k <= 5; k++) { fire('pointermove', from[0], from[1] - 12 * k, { button: 0, buttons: 1 }); await wait(30); }
    const h1 = Number(f.h0), during = a.freeformHandles(f)?.[0]?.p || [NaN, NaN, NaN];
    fire('pointerup', ...to, { button: 0, buttons: 0 }); await wait(100);
    await until(() => !a.kernel.pending, 30000);
    await wait(300);
    // (OK finished before measuring: while the feature is open the part is shown without it)
    await a.okPM?.(); await until(() => (!a.pm?.feature && !a.kernel.pending) || null, 30000); await a.rebuild();
    const v1 = await vol(), note = a.result.notes.get(ff.id) || '';
    const ok = h1 > 2.5 && Math.abs(during[1] - (10 + h1)) < 1e-6 && v1 > v0 + 1 && /met to/.test(note) && !a.result.errors?.size;
    return { ok, detail: `handle dragged from 2 to ${h1} mm (its mark at y ${during[1]?.toFixed?.(3)} while dragging); volume ${v0?.toFixed(2)} → ${v1?.toFixed(2)} mm³; ${note}${a.result.errors?.size ? ' ' + JSON.stringify([...a.result.errors]) : ''}` };
  },

  // An assembly's own up axis: chosen Z up from its Origin's right-click menu, it is kept with the assembly (undo
  // takes it back), the tree shows the Top plane as XY and the status bar "Z up"; its STEP file is written Z up (a
  // 100 × 60 × 10 plate lying on RazorCAD's Top plane is 10 along Z in the file, as a part's export would be)
  async 'up-axis-assembly'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Plate';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const P = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
    Object.assign(s, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 }));
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    await asm.addComponent(asm.addPart(p, null, null));
    await until(() => asm.geo(asm.doc.components[0])?.mesh, 30000);
    try {
      const origin = [...document.querySelectorAll('#tree .tn')].find((n) => n.querySelector('.tl')?.textContent === 'Origin');
      origin?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }));
      await wait(150);
      const item = [...document.querySelectorAll('#ctxmenu .mi')].find((x) => /Z up \(Top plane XY/.test(x.textContent));
      item?.click();
      await wait(200);
      const up = asm.doc.upAxis, status = document.querySelector('#status-up')?.textContent;
      const topSub = [...document.querySelectorAll('#tree .tn')].find((n) => /Top Plane/.test(n.textContent))?.textContent || '';
      const step = new TextDecoder().decode((await a.kernel.request('exportAssemblySTEP', { doc: JSON.stringify(asm.doc) })).bytes);
      const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
      let box;
      try {
        const d = M.newDoc(); d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'asm.step', data: step }));
        const r = await k.rebuild(d, null, null);
        const V = r.body.vertices, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < V.length; i += 3) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], V[i + c]); hi[c] = Math.max(hi[c], V[i + c]); }
        box = hi.map((x, c) => +(x - lo[c]).toFixed(3));
      } finally { k.dispose(); }
      asm.undo?.(); await wait(150);
      const undone = asm.doc.upAxis ?? 'y';
      // (read back into a part shown Y up, the file's Z is RazorCAD's −Z: 10 thick along Z)
      const ok = !!item && up === 'z' && status === 'Z up' && /XY/.test(topSub) && box?.join() === '100,60,10' && undone === 'y';
      return { ok, detail: `menu item ${item ? 'found' : 'missing'}; up ${up}, status "${status}", tree "${topSub.trim()}"; STEP box ${box}; after undo ${undone}` };
    } finally {
      if (a.drawing?.doc) delete a.drawing.doc.upAxis;
      // (back to a part, as the next test expects)
      const i = a.tabs.findIndex((t) => t.kind !== 'drawing');
      if (i >= 0) await a.activateTab(i); else { await a.newDocument?.(); closeModals(); }
      a.applyUpAxis();
    }
  },

  // Settings: one window (File / Tools ▸ Settings…) of pages with the look, units and up axis, your gauges and the
  // other settings' editors; a change applies at once: Z up for the part, inches, a gauge of your own deleted, inches
  // for new parts
  async 'settings-window'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const prefs = a.ui.prefs ||= {}, gaugesWere = prefs.gauges;
    prefs.gauges = [{ name: 'Test 2 mm', t: 2, R: 2, K: 0.44 }];
    const menus = a.ui.baseMenuDefs(), inFile = menus.File.some((x) => x?.label === 'Settings…'), inTools = menus.Tools.some((x) => x?.label === 'Settings…');
    a.ui.showSettings(); await wait(150);
    const box = document.querySelector('.settings'), rowOf = (label) => [...box.querySelectorAll('.pm-row')].find((r) => r.querySelector('label')?.textContent === label)?.querySelector('select');
    try {
      const up = rowOf('Up axis'), units = rowOf('Units');
      up.value = 'z'; up.dispatchEvent(new Event('change'));
      units.value = 'in'; units.dispatchEvent(new Event('change'));
      const gaugeBefore = box.querySelectorAll('.pm-list .li .x').length;
      box.querySelector('.pm-list .li .x')?.click();
      const nu = rowOf('Units for new parts');
      nu.value = 'in'; nu.dispatchEvent(new Event('change'));
      const newIn = prefs.newUnits === 'in';
      const sections = [...box.querySelectorAll('.settings-sec h4')].map((x) => x.textContent).join(', ');
      const buttons = box.querySelectorAll('.settings-btns .pm-btn').length, pages = [...box.querySelectorAll('.settings-nav button')].map((b) => b.textContent).join(', ');
      const ok = inFile && inTools && a.doc.upAxis === 'z' && a.units === 'in' && gaugeBefore === 1 && !(prefs.gauges || []).length && buttons >= 5 && /Window/.test(sections) && /STEP/.test(sections) && /Export/.test(pages) && newIn;
      return { ok, detail: `File ${inFile}, Tools ${inTools}; pages ${pages}; ${sections}; up ${a.doc.upAxis}, units ${a.units}, gauges ${gaugeBefore} → ${(prefs.gauges || []).length}, ${buttons} buttons, new parts in inches ${newIn}` };
    } finally {
      closeModals();
      delete prefs.newUnits;
      a.setUpAxis('y'); a.setUnits('mm');
      if (gaugesWere) prefs.gauges = gaugesWere; else delete prefs.gauges;
      a.ui.savePrefs();
    }
  },

  // Settings ▸ Export: STEP as AP242 (the default), AP214 and AP203 (the file's FILE_SCHEMA; AP242 again after them),
  // in inches (the file's unit, the 40 mm edge 1.5748 in), without colours, the author and organisation in its header;
  // STL as ASCII; the DXF settings opened from Settings have a Back button (and Cancel) back to Settings ▸ Export; the
  // gear beside Save and Rebuild opens Settings
  async 'export-settings'() {
    const a = window.app, bad = [], prefs = a.ui.prefs ||= {}, was = prefs.export, S = await import('/js/sketchmodel.js'), EO = await import('/js/exportopts.js');
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.(); closeModals();
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const q = [[0, 0], [40, 0], [40, 20], [0, 20]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10 }));
    await a.setDoc(d); await a.rebuild(); await wait(100);
    const step = async (o) => { if (o) prefs.export = o; else delete prefs.export; return new TextDecoder().decode(await a.stepBytes()); };
    const schema = (t) => /FILE_SCHEMA\s*\(\s*\(\s*'([^' {]+)/.exec(t)?.[1] || '?';
    try {
      const t0 = await step(null);
      if (!/AP242/.test(schema(t0)) || !/COLOUR_RGB/.test(t0) || !/'RazorCAD'/.test(t0)) bad.push(`default: ${schema(t0)}, colours ${/COLOUR_RGB/.test(t0)}`);
      const t1 = await step({ stepSchema: 'ap214' });
      if (schema(t1) !== 'AUTOMOTIVE_DESIGN') bad.push(`AP214: ${schema(t1)}`);
      const t2 = await step({ stepSchema: 'ap203', stepUnit: 'in', stepColors: false, stepAuthor: 'Jo Test', stepOrg: "O'Brien Ltd" });
      if (schema(t2) !== 'CONFIG_CONTROL_DESIGN') bad.push(`AP203: ${schema(t2)}`);
      if (!/'INCH'/i.test(t2) || !/1\.5748/.test(t2)) bad.push('not in inches');
      if (/COLOUR_RGB/.test(t2)) bad.push('colours written');
      const fn = /FILE_NAME\s*\(([^;]*)\);/.exec(t2)?.[1] || '';
      if (!fn.includes("('Jo Test')") || !fn.includes("('O''Brien Ltd')") || !fn.includes("'RazorCAD'")) bad.push(`header ${fn}`);
      const t3 = await step(null);
      if (!/AP242/.test(schema(t3)) || /'INCH'/i.test(t3)) bad.push(`after: ${schema(t3)}`);
      const stl = new TextDecoder().decode((await a.kernel.exportBody('stl', null, {}, EO.kernelExportOpts(EO.exportOptions({ export: { stlFormat: 'ascii' } })))).slice(0, 5));
      if (stl !== 'solid') bad.push(`STL ${stl}`);
      // the DXF settings from Settings ▸ Export: Back, and Cancel, come back to it
      a.ui.showSettings('export'); await wait(50);
      const dxfBtn = () => [...document.querySelectorAll('.settings-page:not([hidden]) .pm-btn')].find((b) => b.textContent === 'DXF Settings…');
      dxfBtn()?.click(); await wait(50);
      const back = document.querySelector('.modal-backbtn');
      if (!back || document.querySelector('.settings')) bad.push('no Back button');
      back?.click(); await wait(50);
      if (document.querySelector('.settings .settings-page:not([hidden])')?.dataset.page !== 'export') bad.push('Back did not go to Settings ▸ Export');
      dxfBtn()?.click(); await wait(50);
      [...document.querySelectorAll('.modal-f button')].find((b) => b.textContent === 'Cancel')?.click(); await wait(50);
      if (!document.querySelector('.settings')) bad.push('Cancel did not go back to Settings');
      closeModals();
      a.ui.showDxfSettings();
      if (document.querySelector('.modal-backbtn')) bad.push('Back button without Settings');
      closeModals();
      document.querySelector('#menubar .mb-quick button[title="Settings"]')?.click(); await wait(50);
      if (!document.querySelector('.settings')) bad.push('the gear does not open Settings');
    } finally {
      closeModals();
      if (was) prefs.export = was; else delete prefs.export;
      a.ui.savePrefs();
    }
    return { ok: !bad.length, detail: bad.length ? bad.join('; ') : 'AP242 by default, AP214, AP203 in inches without colours with the header; AP242 again; ASCII STL; Back and Cancel to Settings ▸ Export; the gear' };
  },

  // Sketch Fillet where a spline meets a line or an arc: R5 at the corner of a line along −X and a spline through
  // (20, 10), (40, 0), (60, −10) from it; the fillet is 5 from the line (tangent) and touches the spline square to its
  // radius (the spline's end handle along it), the spline is cut back to it and keeps its fit points further on, and
  // the sketch solves; the same with an arc in place of the line
  async 'sketch-fillet-spline'() {
    const S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const run = (withArc) => {
      const sk = S.newSketchData(), P = S.addPoint(sk, 0, 0);
      if (withArc) { const c = S.addPoint(sk, -20, 0), e = S.addPoint(sk, -40, 0); S.addArc(sk, c, P, e); } else S.addLine(sk, P, S.addPoint(sk, -40, 0));
      const sp = S.addFitSpline(sk, [P, ...[[20, 10], [40, 0], [60, -10]].map(([x, y]) => S.addPoint(sk, x, y))]);
      const before = S.getCurve(sk, sp).pts.slice(1).map((id) => { const q = S.getPoint(sk, id); return [q.x, q.y]; });
      const made = S.blendCorner(sk, P, 5);
      const sol = V.solveSketch(sk, (x) => Number(x));
      const arc = S.getCurve(sk, made[3]), C = S.getPoint(sk, arc.c), spl = S.getCurve(sk, sp);
      const T = S.getPoint(sk, spl.p1), H = S.getPoint(sk, spl.handles[0]);
      const rad = Math.hypot(T.x - C.x, T.y - C.y), square = ((H.x - T.x) * (T.x - C.x) + (H.y - T.y) * (T.y - C.y)) / (Math.hypot(H.x - T.x, H.y - T.y) * rad);
      // (the other curve: a line's distance, or the arc's circle: |centre to its centre| − its radius)
      const B = sk.curves.find((c) => c.type === (withArc ? 'arc' : 'line') && c.id !== arc.id && !c.ctrlOf);
      const toOther = withArc
        ? (() => { const bc = S.getPoint(sk, B.c), bp = S.getPoint(sk, B.p1); return Math.abs(Math.hypot(C.x - bc.x, C.y - bc.y) - Math.hypot(bp.x - bc.x, bp.y - bc.y)); })()
        : (() => { const a1 = S.getPoint(sk, B.p1), a2 = S.getPoint(sk, B.p2); return Math.abs((C.x - a1.x) * (a2.y - a1.y) - (C.y - a1.y) * (a2.x - a1.x)) / Math.hypot(a2.x - a1.x, a2.y - a1.y); })();
      const kept = spl.pts.slice(1).map((id) => { const q = S.getPoint(sk, id); return [q.x, q.y]; });
      const keptFar = before.slice(-2).every((q) => kept.some((k) => Math.hypot(k[0] - q[0], k[1] - q[1]) < 1e-9));
      const rels = sk.constraints.map((k) => k.type);
      return { rad, square, toOther, keptFar, solved: sol.ok && !sol.bad.length, rels: rels.includes('splineTangent') && rels.includes('tangent') };
    };
    const L = run(false), A = run(true);
    const good = (x) => Math.abs(x.rad - 5) < 1e-6 && Math.abs(x.square) < 1e-6 && Math.abs(x.toOther - 5) < 1e-6 && x.keptFar && x.solved && x.rels;
    return { ok: good(L) && good(A), detail: `with a line: radius ${L.rad.toFixed(4)}, handle·radius ${L.square.toExponential(1)}, ${L.toOther.toFixed(4)} from the line, far fit points kept ${L.keptFar}, solves ${L.solved}; with an arc: radius ${A.rad.toFixed(4)}, ${A.toOther.toFixed(4)} from it, handle·radius ${A.square.toExponential(1)}, solves ${A.solved}` };
  },

  // Feature folders: holes A and B of a 100 × 60 × 10 block put in a folder show under it in the tree; a Linear
  // Pattern (2 along X, 12 apart) of the folder copies both; a hole C put in the folder later is copied too
  async 'feature-folders'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    await a.newDocument?.();
    closeModals();
    const d = a.doc;
    const sketch = (curves, points) => { const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }); Object.assign(s, { points, curves, constraints: [] }); return s; };
    const circle = (x, y, r) => sketch([{ id: 'c', type: 'circle', c: 'o', r, construction: false }], [{ id: 'o', x, y }]);
    const P = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
    const s0 = sketch(P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), P.map(([x, y], i) => ({ id: 'p' + i, x, y })));
    const hole = (x, y, r) => { const s = circle(x, y, r); return [s, M.createFeature(d, 'extrude', { sketch: s.id, op: 'cut', end: 'through2', depth: 10 })]; };
    const [sa, A] = hole(-30, 0, 5), [sb, B] = hole(30, 0, 4), [sc, C] = hole(0, 15, 3);
    for (const x of [s0, M.createFeature(d, 'extrude', { sketch: s0.id, depth: 10 }), sa, A, sb, B, sc, C]) M.insertFeature(d, x);
    const fid = M.newFeatureFolder(d, 'Holes', [A.id, B.id]);
    a.commit(); await a.rebuild(); await wait(200);
    const rows = [...document.querySelectorAll('#tree .tn')].map((n) => ({ t: n.querySelector('.tl')?.textContent, folder: !!n.dataset.folderF }));
    const fi = rows.findIndex((r) => r.folder && r.t === 'Holes');
    const under = rows.slice(fi + 1, fi + 5).map((r) => r.t).filter((t) => t === A.name || t === B.name).join(',');
    const pat = M.createFeature(d, 'lpattern', { feature: null, features: ['folder:' + fid], dir1: 'x', dist1: 12, count1: 2 });
    M.insertFeature(d, pat); a.commit(); await a.rebuild();
    const vol = async () => ((await a.kernel.request('measure', { refs: [{ kind: 'body', id: a.result.bodies[0].id }] })).items?.[0] || {}).volume;
    const v1 = await vol(), n1 = a.result.notes?.get?.(pat.id) ?? a.result.notes?.[pat.id];
    M.putFeatureInFolder(d, C.id, fid); a.commit(); await a.rebuild();
    const v2 = await vol();
    const block = 60000, h = (r) => Math.PI * r * r * 10;
    const near = (v, w) => Math.abs(v - w) < 1e-3 * w;
    const ok = fi >= 0 && under === `${A.name},${B.name}` && near(v1, block - 2 * h(5) - 2 * h(4) - h(3)) && near(v2, block - 2 * h(5) - 2 * h(4) - 2 * h(3)) && !a.result.errors?.size;
    return { ok, detail: `folder at row ${fi} with ${under}; pattern of it: ${v1?.toFixed(1)} mm³ (${n1}); with C added: ${v2?.toFixed(1)} mm³` };
  },

  async 'sketch-box-select'() {
    const a = window.app;
    await a.newDocument?.();
    closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const { toScreen, fire, vp } = viewEvents();
    vp.setStandardView('top', false); vp.zoomToFit(); await wait(200);
    const sk = a.sketcher, fr = sk.frame, S = await import('/js/sketchmodel.js');
    const r = S.buildCenterRect(sk.f, 'O', 0, 0, 20, 10);
    const cc = S.addPoint(sk.f, 45, 0), circ = S.addCircle(sk.f, cc, 8);
    sk.changed();
    vp.zoomToFit(); await wait(200);
    const at = (x, y) => toScreen(fr.o.clone().addScaledVector(fr.u, x).addScaledVector(fr.v, y));
    const drag = async (p, q, o = {}) => {
      fire('pointerdown', ...p, { button: 0, buttons: 1, ...o }); await wait(30);
      fire('pointermove', ...q, { button: 0, buttons: 1, ...o }); await wait(30);
      fire('pointerup', ...q, { button: 0, buttons: 0, ...o }); await wait(60);
    };
    sk.setTool('select');
    await drag(at(-28, -16), at(28, 16));
    const win = new Set(sk.sel);
    const rectIds = [...r.lines, ...r.corners];
    // (a centre rectangle has its construction diagonals too: inside the window as well)
    const winOk = rectIds.every((id) => win.has(id)) && !win.has(circ) && !win.has(cc);
    // crossing, right to left over the circle's left part (x 40 to 50 takes in its centre too)
    sk.sel.clear();
    await drag(at(50, 12), at(40, -12));
    const cross = new Set(sk.sel);
    const crossOk = cross.has(circ) && cross.has(cc) && !rectIds.some((id) => cross.has(id));
    // Ctrl: the rectangle added
    await drag(at(-28, -16), at(28, 16), { ctrlKey: true });
    const both = sk.sel.size === win.size + cross.size;
    const crossNames = [...cross].map((id) => S.itemName(sk.f, id)).join(', ');
    // (and a Control-Point Spline drawn with the degree chosen before drawing: 5, from seven clicks)
    sk.setTool('cspline');
    const degSel = [...document.querySelectorAll('#pm select')].find((x) => x.options.length === S.CTRL_MAX_DEGREE);
    if (degSel) { degSel.value = '5'; degSel.dispatchEvent(new Event('change')); }
    const { click } = viewEvents();
    for (const [x, y] of [[-30, 30], [-20, 45], [-10, 30], [0, 45], [10, 30], [20, 45], [30, 30]]) await click(...at(x, y));
    sk.key(new KeyboardEvent('keydown', { key: 'Enter' }));
    await wait(100);
    const drawn = sk.f.curves.find((c) => c.ctrl);
    sk.setTool('select');
    await a.exitSketch(true);
    const degOk = !!degSel && drawn?.degree === 5 && drawn?.pts.length === 7;
    const ok = winOk && crossOk && both && degOk;
    return { ok, detail: `window: ${win.size} selected (the rectangle's ${rectIds.length}, circle ${win.has(circ)}); crossing: ${crossNames}; with Ctrl: ${both ? 'added' : 'not added'}; spline drawn with the degree chosen first: ${drawn ? `degree ${drawn.degree}, ${drawn.pts.length} control points` : 'none'}` };
  },

  // an inch document: a sketch dimension shown and changed in inches, an extrude depth typed in inches (and
  // as an expression of a variable), the defaults in round inches; the geometry stays in millimetres
  async 'inch-units'() {
    const a = window.app, was = a.ui.prefs?.scaleFirstDim;
    // (sizes changed one at a time here: the first dimension does not scale the sketch)
    (a.ui.prefs ||= {}).scaleFirstDim = false;
    try { return await (async () => {
    await a.newDocument?.();
    closeModals();
    a.setUnits('in');
    if (document.querySelector('#status-units').textContent !== 'IPS') return { ok: false, detail: 'the status bar does not say IPS' };
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'top' } });
    a.doc.features.push(f); a.commit();
    await a.enterSketch(f, true);
    await wait(300);
    const { toScreen, click, vp } = viewEvents();
    vp.setStandardView('top', false); vp.zoomToFit(); await wait(200);
    const sk = a.sketcher, fr = sk.frame;
    const at = (x, y) => toScreen(fr.o.clone().addScaledVector(fr.u, x).addScaledVector(fr.v, y));
    sk.setTool('rect');
    await click(...at(-20, -10)); await click(...at(20, 10));
    sk.setTool('dim');
    await click(...at(0, -10)); await click(...at(0, -18));
    closeModals();
    const k = sk.f.constraints.find((c) => c.type === 'dim');
    if (!k) return { ok: false, detail: 'no dimension' };
    const i = sk.dims.findIndex((d) => d.k === k);
    const label = sk.dimPool[i]?.textContent;
    sk.openModify(i);
    const box = document.querySelector('.modify input');
    const shown = box.value;
    box.value = '2';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(100);
    if (Math.abs(k.value - 50.8) > 1e-9) return { ok: false, detail: `dimension label ${label}, box ${shown}, stored ${k.value}` };
    const label2 = sk.dimPool[sk.dims.findIndex((d) => d.k === k)]?.textContent;
    sk.setTool('select');
    await a.exitSketch(true);
    await wait(300);
    a.doc.equations = [{ name: 'w', expr: '3' }];
    a.commit(); await a.rebuild();
    a.selection = { kind: 'feature', id: f.id };
    a.startFeature('extrude', 'add');
    await wait(400);
    const field = [...document.querySelectorAll('#pm .pm-input')].find((w) => w.querySelector('.unit')?.textContent === 'in');
    const inp = field?.querySelector('input');
    const def = inp?.value;
    inp.value = 'w/2'; inp.dispatchEvent(new Event('input'));
    const stored = a.pm.feature.depth;
    a.okPM();
    const body = await until(() => (!a.kernel.pending && a.result?.bodies?.length ? a.result.bodies : null), 30000);
    if (!body) return { ok: false, detail: 'no body' };
    const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: body[0].id }] });
    const vol = (m.items?.[0] || m).volume, want = 50.8 * 20 * 1.5 * 25.4;
    const ok = label === '1.575' && shown === '1.574803' && label2 === '2' && def === '0.375' && stored === '(w/2)*in' && Math.abs(vol - want) < 1e-6 * want;
    a.setUnits('mm');
    return ok ? { ok: true, detail: `dimension 1.575 → 2 in, default depth 0.375 in, w/2 → ${stored}, volume ${r6(vol)}` }
      : { ok: false, detail: `label ${label}, box ${shown}, label after ${label2}, default ${def}, stored ${stored}, volume ${vol} (want ${want})` };
    })(); } finally { if (was === undefined) delete a.ui.prefs.scaleFirstDim; else a.ui.prefs.scaleFirstDim = was; }
  },

  // an assembly drawing: a BOM table (2 blocks, 1 plate) and balloons whose numbers come from the part clicked
  async 'gltf-export'() {
    const S = await import('/js/sketchmodel.js');
    const a = window.app; await a.newDocument?.(); closeModals();
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const P = [[0, 0], [40, 0], [40, 20], [0, 20]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4]));
    const s2 = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); S.addCircle(s2, S.addPoint(s2, 100, 0), 5);
    doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 10 }), s2, M.createFeature(doc, 'extrude', { sketch: s2.id, depth: 30 }));
    doc.material = 'brass';
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    const b = a.glbBytes(), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2 || dv.getUint32(8, true) !== b.length) return { ok: false, detail: 'Not a glTF 2 binary' };
    const jl = dv.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jl))), bin = b.subarray(28 + jl);
    if (json.meshes.length !== 2 || bin.length !== json.buffers[0].byteLength) return { ok: false, detail: 'Meshes or buffer', json };
    // (each body's box from its points, in mm before the root's 0.001 scale)
    const acc = json.accessors[0], ok1 = Math.abs(acc.max[0] - acc.min[0] - 40) < 1e-4 && Math.abs(acc.max[2] - acc.min[2] - 10) < 1e-4;
    const m = json.materials[0], ok2 = m.pbrMetallicRoughness.metallicFactor === 1 && json.nodes[0].scale[0] === 0.001;
    const idx = new Uint32Array(bin.buffer, bin.byteOffset + json.bufferViews[2].byteOffset, json.accessors[2].count);
    const ok3 = idx.every((i) => i < acc.count) && json.accessors[2].count % 3 === 0;
    return ok1 && ok2 && ok3 ? { ok: true, detail: `2 bodies, ${json.accessors[2].count / 3 + json.accessors[5].count / 3} triangles, brass polished (metallic), in metres` } : { ok: false, detail: { ok1, ok2, ok3, acc, m } };
  },

  async 'dfm-check'() {
    const {run,fixture}=await import('/tests/dfm-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();await a.setDoc(fixture());await wait(300);await until(()=>!a.kernel.pending);
    const f=await a.dfmCheck({minR:1,minHole:1,maxRatio:10,tiny:0.01,quiet:true});
    const marks=document.querySelectorAll('#labels .point-mark').length;
    a.viewport.setPointMarks('dfm',null);
    if(!f?.length||marks<f.length)return {ok:false,detail:`${f?.length} findings, ${marks} marks`};
    return {ok:true,detail:`${native.results.length} kernel cases (sharp inside corners, deep, small and odd-size holes, small inside rounds); ${f.length} findings marked on the model`};
  },

  async 'render-and-decals'() {
    const S = await import('/js/sketchmodel.js'), Rn = await import('/js/render.js'), {packFeature} = await import('/js/kernelclient.js');
    const a = window.app; await a.newDocument?.(); closeModals();
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
    const P = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4]));
    doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 10 }));
    doc.material = 'al6061';
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    // (a decal on the top face, from a red square picture)
    const cv = document.createElement('canvas'); cv.width = cv.height = 32; const g = cv.getContext('2d'); g.fillStyle = '#d00'; g.fillRect(0, 0, 32, 32);
    a.pm = { kind: 'decal', draft: { name: 'logo.png', src: cv.toDataURL('image/png'), w: 20, h: 20, angle: 0 } };
    const keepF = a.faceAt, keepI = a.viewport.faceInfo.bind(a.viewport);
    a.faceAt = () => ({ hit: { point: { toArray: () => [0, 10, 0] }, face: 0 } }); a.viewport.faceInfo = () => ({ planar: true, normal: { toArray: () => [0, 1, 0] } });
    let d; try { d = a.decalClick({}); } finally { a.faceAt = keepF; a.viewport.faceInfo = keepI; }
    if (!d || a.doc.decals?.length !== 1 || !a.viewport._decals?.children.length) return { ok: false, detail: 'The decal was not put on' };
    // (kept out of what the kernel is sent)
    await wait(200); await until(() => !a.kernel.pending);
    if (a.result.errors.size) return { ok: false, detail: 'The part with a decal did not build' };
    const st = a.renderSetup();
    if (st.looks[0] !== 'brushed') return { ok: false, detail: `Aluminium should look brushed, not ${st.looks[0]}` };
    a.viewport.setStandardView('iso', false);
    const img = await a.renderView({ size: '320x200', env: 'studio', floor: true, exposure: 1, quiet: true });
    if (!img?.url?.startsWith('data:image/png') || img.width !== 320 || img.height !== 200) return { ok: false, detail: 'No render', img };
    // (the picture: not blank, the decal's red in it)
    const im = await new Promise((res) => { const x = new Image(); x.onload = () => res(x); x.src = img.url; });
    const c2 = document.createElement('canvas'); c2.width = 320; c2.height = 200; const g2 = c2.getContext('2d'); g2.drawImage(im, 0, 0);
    const px = g2.getImageData(0, 0, 320, 200).data; let red = 0, varied = new Set();
    for (let i = 0; i < px.length; i += 4) { if (px[i] > px[i + 1] + 60 && px[i] > px[i + 2] + 80) red++; varied.add(px[i] >> 4); }
    if (!red || varied.size < 4) { const samp = []; for (let y = 20; y < 200; y += 30) for (let x = 20; x < 320; x += 50) { const i = (y * 320 + x) * 4; samp.push(`${px[i]},${px[i + 1]},${px[i + 2]}`); } return { ok: false, detail: `The render looks wrong: ${red} red pixels, ${varied.size} levels; ${samp.join(' ')}` }; }
    // (16 passes: the same picture with smoother edges and softer shadows: more tones in it)
    const tones = async (url) => { const x = await new Promise((res) => { const q = new Image(); q.onload = () => res(q); q.src = url; }); const c = document.createElement('canvas'); c.width = x.width; c.height = x.height; const g3 = c.getContext('2d'); g3.drawImage(x, 0, 0); const d3 = g3.getImageData(0, 0, c.width, c.height).data, set = new Set(); for (let i = 0; i < d3.length; i += 4) set.add((d3[i] << 16) | (d3[i + 1] << 8) | d3[i + 2]); return set.size; };
    const one = await a.renderView({ size: '200x120', env: 'studio', floor: true, exposure: 1, quality: 1, quiet: true }), many = await a.renderView({ size: '200x120', env: 'studio', floor: true, exposure: 1, quality: 16, quiet: true });
    const t1 = await tones(one.url), t16 = await tones(many.url);
    if (!(t16 > t1 * 1.3)) return { ok: false, detail: `16 passes do not look smoother: ${t1} and ${t16} tones` };
    return { ok: true, detail: `a 320 × 200 render (brushed aluminium from the material, studio light, a floor shadow) with the decal in it (${red} red pixels); 16 passes ${t16} tones against ${t1}; the decal kept out of the kernel` };
  },

  // Perspective view: a long bar seen end on at an angle; in perspective its near end is drawn taller than its far end
  // (orthographic: the same), a click on a face still picks it, a dragged distance still follows the pointer, renders
  // use it, and it is kept in the settings; back to orthographic after
  async 'perspective-view'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), THREE = await import('three'), bad = [];
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const q = [[0, 0], [300, 0], [300, 40], [0, 40]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 40 }));
    await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(150);
    const vp = a.viewport;
    vp.setStandardView('iso', false); vp.zoomToFit(null, false); await wait(100);
    // (the bar's two end edges as drawn: their lengths on the screen)
    const endLen = () => { const l = (p, r) => { const A = vp.project(new THREE.Vector3(...p)), B = vp.project(new THREE.Vector3(...r)); return Math.hypot(A.x - B.x, A.y - B.y); }; return [l([0, 40, 0], [0, 40, -40]), l([300, 40, 0], [300, 40, -40])]; };
    const [o0, o1] = endLen();
    const render = async () => (await a.renderView({ size: '160x100', env: 'studio', floor: true, exposure: 1, quality: 1, quiet: true }))?.url;
    const orthoImg = await render();
    try {
      a.setPerspective(true); await wait(100);
      if (!a.ui.prefs.perspective) bad.push('not kept in the settings');
      if (!document.querySelector('#hud button.on [data-icon="perspective"], #hud button.on')) bad.push('the toolbar button is not on');
      const [p0, p1] = endLen();
      if (Math.abs(o0 - o1) > 1) bad.push(`orthographic ends differ: ${o0.toFixed(1)} and ${o1.toFixed(1)}`);
      if (Math.abs(p0 - p1) < 3) bad.push(`perspective ends alike: ${p0.toFixed(1)} and ${p1.toFixed(1)}`);
      // (a click at a point of the top face, as drawn, picks that point)
      const want = new THREE.Vector3(150, 40, -20), sp = vp.project(want), R = vp.canvas.getBoundingClientRect();
      const hit = vp.aimRay({ clientX: R.left + sp.x, clientY: R.top + sp.y }).intersectObject(vp.body, false)[0];
      if (!hit || hit.point.distanceTo(want) > 1) bad.push(`the click picked ${hit ? hit.point.toArray().map((v) => v.toFixed(1)) : 'nothing'}`);
      // (dragging 50 px along X's direction on the screen moves about as far as 50 px there is)
      const dir = new THREE.Vector3(1, 0, 0), s0 = vp.project(want), s1 = vp.project(want.clone().add(dir)), px = Math.hypot(s1.x - s0.x, s1.y - s0.y), ux = (s1.x - s0.x) / px, uy = (s1.y - s0.y) / px;
      const moved = vp.dragAlong(dir, want, { clientX: 0, clientY: 0 }, { clientX: ux * 50, clientY: uy * 50 });
      if (!(moved > 0)) bad.push(`a drag along X moved ${moved}`);
      const perspImg = await render();
      if (!perspImg || perspImg === orthoImg) bad.push('the render is not in perspective');
    } finally { a.setPerspective(false); }
    if (vp.perspective || a.ui.prefs.perspective) bad.push('still in perspective');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `end edges ${o0.toFixed(1)} / ${o1.toFixed(1)} px orthographic; in perspective the near one longer; picking, dragging and renders in perspective` };
  },

  // Deleting a feature keeps what it was made from: a Transition on a 3D sketch's line deleted, the 3D sketch stays;
  // an extrude deleted, its sketch stays. Undo brings them back.
  async 'delete-keeps-parents'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), d = M.newDoc(), bad = [];
    const s3 = M.createFeature(d, 'sketch3d'); s3.pts = [{ id: 'p1', x: 0, y: 0, z: 0 }, { id: 'p2', x: 0, y: 300, z: 0 }]; s3.segs = [{ id: 's1', a: 'p1', b: 'p2' }]; s3.nextId = 3;
    const tr = M.createFeature(d, 'smTransition', { sketch: s3.id, bShape: 'round', bD: 300, tShape: 'round', tD: 200, parts: 2 });
    const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const q = [[400, 0], [460, 0], [460, 40], [400, 40]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
    const ex = M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10 });
    d.features.push(s3, tr, sk, ex);
    await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(100);
    if (a.result.errors.size) return { ok: false, detail: 'did not build: ' + JSON.stringify([...a.result.errors]) };
    const keep = window.confirm; window.confirm = () => true;
    try { a.deleteFeature(tr.id); a.deleteFeature(ex.id); } finally { window.confirm = keep; }
    await wait(100);
    const ids = () => a.doc.features.map((f) => f.id);
    if (ids().includes(tr.id) || ids().includes(ex.id)) bad.push('the features were not deleted');
    if (!ids().includes(s3.id)) bad.push('deleting the Transition deleted its 3D sketch');
    if (!ids().includes(sk.id)) bad.push('deleting the extrude deleted its sketch');
    a.undo(); a.undo(); await wait(100);
    if (!ids().includes(tr.id) || !ids().includes(ex.id)) bad.push('Undo did not bring them back');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'the 3D sketch and the sketch stay when the Transition and the extrude are deleted; Undo brings the features back' };
  },

  // Part of a sketch for a route: in a Pipe Route's panel, a click on the 2nd line and one on the 4th takes the run
  // between (2, 3, 4); Use the Whole Sketch clears it; a click on the corner point (200, 0) and one on (400, 150) takes
  // lines 2 and 3; built, only those are piped (2 straight pipes, not 4). A cable on lines 1 and 2: 350 mm long.
  // A sweep's path, from one segment to another: the 1st and the 3rd clicked, 1 to 3 in the contour.
  async 'route-partial-path'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), G = await import('/js/geometry.js'), bad = [];
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    const P = [[0, 0], [200, 0], [200, 150], [400, 150], [400, 300]].map((v) => S.addPoint(sk, ...v));
    const L = [0, 1, 2, 3].map((i) => S.addLine(sk, P[i], P[i + 1]));
    const lid = (c) => (typeof c === 'string' ? c : c.id);
    d.features.push(sk);
    await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(100);
    const vp = a.viewport; vp.setStandardView('front', false); vp.zoomToFit(null, false); vp.anim = null; await wait(50);
    const fr = a.result.sketches.get(sk.id).frame, R = vp.canvas.getBoundingClientRect();
    const ev = (x, y) => { const s = vp.project(G.toWorld(fr, x, y)); return { clientX: R.left + s.x, clientY: R.top + s.y, button: 0 }; };
    a.startFeature('pipeRoute'); await wait(100);
    const f = a.pm?.feature;
    if (f?.type !== 'pipeRoute') return { ok: false, detail: 'Pipe Route did not open' };
    a.pathSegsClick(ev(200, 75)); a.pathSegsClick(ev(400, 225));
    const want = (ids) => JSON.stringify([...f.pathSegs].sort()) === JSON.stringify(ids.map(lid).sort());
    if (f.path !== sk.id || !want([L[1], L[2], L[3]])) bad.push(`segment to segment: ${JSON.stringify(f.pathSegs)}`);
    document.querySelector('[data-path-all]')?.click();
    if (f.pathSegs.length) bad.push('Use the Whole Sketch did not clear the picks');
    a.pathSegsClick(ev(200, 0)); a.pathSegsClick(ev(400, 150));
    if (!want([L[1], L[2]])) bad.push(`point to point: ${JSON.stringify(f.pathSegs)}`);
    await a.okPM(); await wait(200); await until(() => !a.kernel.pending);
    if (a.result.errors.size) bad.push('the route did not build: ' + JSON.stringify([...a.result.errors]));
    const list = await a.kernel.request('cutList', {});
    if (list.length !== 2) bad.push(`${list.length} straight pipes, not 2`);
    // (a cable on lines 1 and 2)
    const c = M.createFeature(a.doc, 'cable', { path: sk.id, pathSegs: [lid(L[0]), lid(L[1])], diameter: 6, slack: 0 });
    a.doc.features.push(c); await a.rebuild(); await wait(100);
    const note = a.result.notes?.get(c.id) || '';
    if (!/route 350 mm/.test(note)) bad.push(`cable: ${note || JSON.stringify([...a.result.errors])}`);
    // (a sweep's path from one segment to another)
    a.startFeature('sweep'); await wait(100);
    if (a.pm?.feature?.type === 'sweep') {
      a.activateSweepSlot('path'); a.pm.feature.selectionChains = { path: false }; a.pm.sweepRun = true;
      a.loftClick(ev(100, 0)); a.loftClick(ev(300, 150));
      const got = a.pm.loftDraft?.curves || [];
      if (JSON.stringify([...got].sort()) !== JSON.stringify([L[0], L[1], L[2]].map(lid).sort())) bad.push(`sweep from–to: ${JSON.stringify(got)}`);
      a.cancelPM();
    } else bad.push('Sweep did not open');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'route runs picked segment to segment and point to point; 2 pipes built from lines 2 and 3; a 350 mm cable on lines 1 and 2; a sweep path picked from one segment to another' };
  },

  // Construction lines: a sketch used by an extrude (so hidden) shows no lines; ticking Construction lines in the
  // Visibility list shows its construction line (dotted), and it can be picked; the sketch set to hide its own keeps
  // it hidden; its menu offers the setting. The eye button: a click hides everything ticked (the ticks kept), again
  // shows it; right-click opens the list
  async 'construction-lines-and-visibility'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), G = await import('/js/geometry.js'), bad = [];
    const keepSel = JSON.parse(JSON.stringify(a.visSel)), keepOn = a.visOn;
    try {
      const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const q = [[0, 0], [60, 0], [60, 40], [0, 40]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
      const cl = S.addLine(sk, S.addPoint(sk, -20, 20), S.addPoint(sk, 80, 20)); (typeof cl === 'string' ? sk.curves.find((c) => c.id === cl) : cl).construction = true;
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10 }));
      a.setVisibility('construction', false);
      await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(100);
      const vp = a.viewport, dotted = () => vp.sketchGroup.children.filter((o) => o.material?.isLineDashedMaterial).length, solid = () => vp.sketchGroup.children.filter((o) => o.material && !o.material.isLineDashedMaterial).length;
      a.updateSketchDisplay();
      if (dotted() || solid()) bad.push(`the used sketch shows ${dotted()} dotted, ${solid()} solid line sets`);
      a.setVisibility('construction', true);
      if (dotted() !== 1 || solid()) bad.push(`Construction lines on: ${dotted()} dotted, ${solid()} solid`);
      vp.setStandardView('front', false); vp.zoomToFit(null, false); vp.anim = null; await wait(50);
      const fr = a.result.sketches.get(sk.id).frame, s = vp.project(G.toWorld(fr, 70, 20)), R = vp.canvas.getBoundingClientRect();
      const hit = a.sketchCurveAt({ clientX: R.left + s.x, clientY: R.top + s.y });
      if (!hit || hit.sketch !== sk.id) bad.push('the construction line shown could not be picked');
      const labels = a.ui.featureMenu(a.doc.features[0]).filter((x) => x && x.label).map((x) => x.label);
      if (!labels.includes('Hide Construction Lines')) bad.push(`the sketch's menu: ${labels.join(', ')}`);
      a.setSketchConstruction(sk.id, false);
      if (dotted()) bad.push('hidden for the sketch, yet shown');
      a.setSketchConstruction(sk.id, true);
      // (the eye: everything ticked hidden, the ticks kept; again: shown)
      a.setVisibility('planes', true);
      a.toggleVisibility(false);
      if (a.vis.planes || a.vis.sketches || !a.visSel.planes || dotted()) bad.push(`eye off: vis ${JSON.stringify(a.vis)}, ticks ${JSON.stringify(a.visSel)}, ${dotted()} dotted`);
      const eye = document.querySelector('#hud .vis-btn');
      eye?.click();
      if (!a.visOn || !a.vis.planes || dotted() !== 1) bad.push('the eye clicked again did not show them');
      eye?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 120 }));
      const menu = document.querySelector('#ctxmenu');
      if (!menu || menu.hidden || !/Construction lines/.test(menu.textContent)) bad.push('right-click on the eye did not open the list');
      a.ui.closeContext?.();
    } finally { Object.assign(a.visSel, keepSel); a.visOn = keepOn; a.saveVis(); a.updateSketchDisplay(); a.ui.renderHUD(); }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'a used sketch’s construction line shown and picked with Construction lines ticked, hidden for that sketch; the eye hides and shows what is ticked; right-click opens the list' };
  },

  // Spotlights: the tool opens with a light (the realistic view on, the light shining there, its handles shown); its
  // lamp dragged in the view moves it (the light in the view with it, the panel's numbers too), its ring dragged onto
  // the part aims it at the part's surface; brightness changes the light at once; ✗ takes them away (the realistic
  // view off again); ✔ keeps them, Undo takes them back; a render is brighter with a spotlight; the Appearances tab
  // lists them and the Render tab has the tools
  async 'spotlights'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), THREE = await import('three'), bad = [];
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const q = [[0, 0], [60, 0], [60, 40], [0, 40]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 15 }));
    d.render = { env: 'dark', floor: true, exposure: 1, envStrength: 0.2, keyLight: false };
    await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(150);
    const vp = a.viewport;
    if (a.realisticView) a.toggleRealistic(false);
    vp.setStandardView('iso', false); vp.zoomToFit(null, false); await wait(50);
    const mean = async () => { const img = await a.renderView({ size: '120x80', env: 'dark', floor: true, exposure: 1, quality: 1, quiet: true }); const x = await new Promise((res) => { const q2 = new Image(); q2.onload = () => res(q2); q2.src = img.url; }); const c = document.createElement('canvas'); c.width = 120; c.height = 80; const g = c.getContext('2d'); g.drawImage(x, 0, 0); const px = g.getImageData(0, 0, 120, 80).data; let s = 0; for (let i = 0; i < px.length; i += 4) s += px[i] + px[i + 1] + px[i + 2]; return s / (120 * 80 * 3); };
    const dark = await mean();
    // (opened: one light, the realistic view on, the light in the view, its handles)
    a.startLights();
    await wait(50);
    vp.zoomToFit(null, false); vp.anim = null;
    a.showLightsInView(); vp.anim = null; await wait(50);
    const l = a.doc.render.lights?.[0];
    if (a.pm?.kind !== 'lights' || !l) return { ok: false, detail: 'The Spotlights tool did not open with a light' };
    if (!a.realisticView) bad.push('the realistic view is not on');
    const spot = () => vp._spots?.children.find((o) => o.isSpotLight && o.userData.light === l.id);
    if (!spot()) bad.push('no spotlight in the view');
    if (!vp._lightHandles?.children.length) bad.push('no handles');
    // (the lamp dragged across the screen)
    const R = vp.canvas.getBoundingClientRect(), ev = (x, y, extra = {}) => ({ clientX: R.left + x, clientY: R.top + y, button: 0, pointerId: 1, shiftKey: false, ...extra });
    let sp = vp.project(new THREE.Vector3(...l.pos));
    const p0 = [...l.pos];
    if (!a.lightDown(ev(sp.x, sp.y))) bad.push('the lamp was not picked');
    a.lightMove(ev(sp.x + 40, sp.y + 10)); a.lightMove(ev(sp.x + 80, sp.y + 20));
    const sp1 = vp.project(new THREE.Vector3(...l.pos));
    if (Math.hypot(sp1.x - sp.x - 80, sp1.y - sp.y - 20) > 2) bad.push(`the lamp is at ${sp1.x.toFixed(0)}, ${sp1.y.toFixed(0)} on the screen, not under the pointer`);
    if (spot() && spot().position.distanceTo(new THREE.Vector3(...l.pos)) > 1e-6) bad.push('the light in the view did not move with the lamp');
    if (Number(document.querySelector('[data-light-xyz="pos0"]')?.value) !== l.pos[0]) bad.push('the panel’s X did not follow');
    a.lightUp(ev(sp.x + 80, sp.y + 20));
    if (JSON.stringify(p0) === JSON.stringify(l.pos)) bad.push('the lamp did not move');
    // (Shift+drag: nearer or farther along the beam)
    const dist0 = new THREE.Vector3(...l.pos).distanceTo(new THREE.Vector3(...l.aim));
    sp = vp.project(new THREE.Vector3(...l.pos));
    a.lightDown(ev(sp.x, sp.y)); a.lightMove(ev(sp.x, sp.y - 60, { shiftKey: true })); a.lightUp(ev(sp.x, sp.y - 60));
    const dist1 = new THREE.Vector3(...l.pos).distanceTo(new THREE.Vector3(...l.aim));
    if (Math.abs(dist1 - dist0) < 1) bad.push(`Shift+drag did not move it along the beam (${dist0.toFixed(1)} → ${dist1.toFixed(1)})`);
    // (the ring dragged onto the top face, near a corner: the aim lands on the face)
    const want = new THREE.Vector3(10, 15, -8), tw = vp.project(want);
    sp = vp.project(new THREE.Vector3(...l.aim));
    if (!a.lightDown(ev(sp.x, sp.y))) bad.push('the aim ring was not picked');
    a.lightMove(ev(tw.x, tw.y)); a.lightUp(ev(tw.x, tw.y));
    if (new THREE.Vector3(...l.aim).distanceTo(want) > 1) bad.push(`aimed at ${l.aim}, not the top face at ${want.toArray()}`);
    // (brightness: the light in the view at once)
    const rg = document.querySelector('[data-light-field="power"]');
    if (!rg) bad.push('no brightness slider'); else { rg.value = '3'; rg.dispatchEvent(new Event('input')); if (Math.abs((spot()?.intensity ?? 0) - 3) > 1e-6) bad.push(`brightness 3 gave ${spot()?.intensity}`); }
    // (✗: no lights, the realistic view off)
    a.cancelPM();
    if (a.doc.render.lights?.length) bad.push('Cancel kept the lights');
    if (a.realisticView) bad.push('the realistic view stayed on after Cancel');
    if (vp._lightHandles) bad.push('handles left after Cancel');
    // (✔ keeps a light; Undo takes it back)
    a.startLights(); a.okPM(); await wait(50);
    if (a.doc.render.lights?.length !== 1) bad.push(`${a.doc.render.lights?.length || 0} lights after OK`);
    const lit = await mean();
    if (!(lit > dark + 1)) bad.push(`the render is no brighter with a spotlight (${dark.toFixed(1)} → ${lit.toFixed(1)})`);
    // (the Appearances tab lists it; the Render tab has the tools)
    a.ui.showLeft('appear'); await wait(30);
    if (!document.querySelector('[data-ap-light]')) bad.push('the Appearances tab does not list the light');
    a.ui.showLeft('tree');
    const labels = (a.ui.commandDefs().render || []).map((x) => x.label);
    for (const t of ['Spotlights', 'Add Spotlight']) if (!labels.includes(t)) bad.push(`the Render tab has no ${t}`);
    a.undo(); await wait(100);
    if (a.doc.render?.lights?.length) bad.push('Undo did not take the light back');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `a spotlight placed, dragged (screen, along its beam), aimed onto the face and brightened, live in the realistic view; Cancel, OK and Undo; render ${dark.toFixed(1)} → ${lit.toFixed(1)} brighter` };
  },

  // Render scenes: a block rendered in every scene; each picture's corners show the scene's background (its colour, or
  // the top and bottom of its gradient; a photographed place (garden, forest, workshop…) shows behind the part, its
  // HDR lighting loaded), the part lit (not black) in each, and no two scenes alike; the Lighting dialog offers them all
  async 'render-scenes'() {
    const a = window.app, R = await import('/js/render.js'), S = await import('/js/sketchmodel.js');
    const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const q = [[0, 0], [40, 0], [40, 30], [0, 30]].map((v) => S.addPoint(sk, ...v)); q.forEach((id, i) => S.addLine(sk, id, q[(i + 1) % 4]));
    d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 20 }));
    await a.newDocument?.(); closeModals(); await a.setDoc(d); await a.rebuild(); await wait(150);
    a.viewport.setStandardView('iso', false);
    const W = 120, H = 80, bad = [], means = {};
    const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255], near = (p, c, tol = 40) => p.every((v, i) => Math.abs(v - c[i]) <= tol);
    for (const [id, sc] of Object.entries(R.SCENES)) {
      const img = await a.renderView({ size: `${W}x${H}`, env: id, floor: true, exposure: 1, quality: 1, quiet: true });
      if (!img?.url) { bad.push(`${id}: no render`); continue; }
      const im = await new Promise((res) => { const x = new Image(); x.onload = () => res(x); x.src = img.url; });
      const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const px = g.getImageData(0, 0, W, H).data, at = (x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2]]; };
      if (sc.photo) {
        // (a photographed place: its surroundings behind the part, not one flat colour; its lighting loaded)
        if (!R.photoReady(id)) bad.push(`${id}: its lighting did not load`);
        const tones = new Set(); for (let x = 0; x < W; x += 3) for (let y = 0; y < H; y += 3) if (Math.abs(x - W / 2) > W / 4 || Math.abs(y - H / 2) > H / 4) tones.add(at(x, y).map((v) => v >> 4).join());
        if (tones.size < 6) bad.push(`${id}: the place does not show behind the part (${tones.size} tones)`);
      } else {
        const [top, bottom] = Array.isArray(sc.bg) ? sc.bg.map(rgb) : [rgb(sc.bg), rgb(sc.bg)];
        if (!near(at(1, 1), top)) bad.push(`${id}: top corner ${at(1, 1)}, not ${top}`);
        if (!near(at(1, H - 2), bottom)) bad.push(`${id}: bottom corner ${at(1, H - 2)}, not ${bottom}`);
      }
      // (the part, in the middle: lit)
      const mid = at(W / 2, H / 2);
      if (Math.max(...mid) < 25) bad.push(`${id}: the part is black (${mid})`);
      let s = [0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 3; k++) s[k] += px[i + k];
      means[id] = s.map((v) => v / (W * H));
    }
    const ids = Object.keys(means);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (means[ids[i]].every((v, k) => Math.abs(v - means[ids[j]][k]) < 2)) bad.push(`${ids[i]} and ${ids[j]} look the same`);
    // (a photographed place turned (Lighting ▸ Turn the place): another side of it behind the part)
    const was = a.doc.render;
    const shot = async (t) => { a.doc.render = { ...(was || {}), placeTurn: t }; return (await a.renderView({ size: `${W}x${H}`, env: 'warehouse', floor: true, exposure: 1, quality: 1, quiet: true }))?.url; };
    const [u0, u1] = [await shot(0), await shot(120)];
    if (was) a.doc.render = was; else delete a.doc.render;
    if (!u0 || u0 === u1) bad.push('turning the place does not change the picture');
    // (the Lighting dialog lists every scene)
    const p = a.renderLighting(); await wait(100);
    const opts = [...document.querySelectorAll('.modal select option')].map((o) => o.value);
    closeModals(); await p.catch(() => {});
    for (const id of ids) if (!opts.includes(id)) bad.push(`Lighting does not offer ${id}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `${ids.length} scenes rendered, each with its own background and the part lit` };
  },

  // Appearances: two blocks; anodised red on one top face, then oak on its body (the later one wins), moved above it
  // (red again), the red suppressed (oak); a grating on the whole part (see-through: its faces drawn by its own mesh,
  // left out of the body's drawing but still picked); the Appearances tab lists them in order; the panel picks a face
  // and Cancel puts it back; the realistic view and a render with them; every library look draws its tile; an
  // assembly's copy of the part carries the colours; the Render tab has its tools
  async 'appearances'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),AP=await import('/js/appearances.js'),bad=[];
    const d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}});
    for(const [x0,x1] of [[0,40],[60,100]]){const q=[[x0,0],[x1,0],[x1,20],[x0,20]].map(v=>S.addPoint(sk,...v));q.forEach((id,i)=>S.addLine(sk,id,q[(i+1)%4]));}
    const ex=M.createFeature(d,'extrude',{sketch:sk.id,depth:10});d.features.push(sk,ex);
    await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();await wait(150);
    const vp=a.viewport,nf=vp.mesh.faceGroups.length;
    // (a top face: flat, facing up, highest)
    let top=-1,best=-Infinity;for(let fi=0;fi<nf;fi++){const f=vp.faceInfo(fi);if(f.planar&&f.normal.y>0.99&&f.center.y>best){best=f.center.y;top=fi;}}
    const info=vp.faceInfo(top),bodyId=a.result.bodies[vp.faceBody[top]].id;
    if(a.result.bodies.length<2)bad.push(`${a.result.bodies.length} bodies`);
    const lookAt=(fi)=>a.apLooks?.[fi]?.preset||null;
    const colAt=(fi)=>{const g=vp.mesh.faceGroups[fi],v=vp.mesh.triangles[g.start*(vp.faceGroupScale||1)]*3,c=vp.bodyGeo.getAttribute('color').array;return [c[v],c[v+1],c[v+2]];};
    // anodised red on the top face
    const red=a.startAppearance({faces:[{p:info.center.toArray(),n:info.normal.toArray(),b:bodyId}],preset:'anodRed'});await a.okPM();
    const c1=colAt(top);
    if(lookAt(top)!=='anodRed'||!(c1[0]>c1[1]*2))bad.push(`red: ${lookAt(top)} ${c1.map(x=>x.toFixed(2))}`);
    if(!vp._looks?.children.length||!vp.lookFaces.has(top))bad.push('no textured mesh for the anodised face');
    const other=[...Array(nf).keys()].find(fi=>vp.faceBody[fi]!==vp.faceBody[top]);
    if(lookAt(other))bad.push('the other body has an appearance');
    // oak on the body, after it: oak wins; moved above the red: red again; the red suppressed: oak
    const oak=a.startAppearance({bodies:[bodyId],preset:'oak'});await a.okPM();
    if(lookAt(top)!=='oak')bad.push(`after oak: ${lookAt(top)}`);
    a.moveAppearance(oak.id,0);
    if(lookAt(top)!=='anodRed'||a.doc.appearances[0]!==oak)bad.push(`oak moved up: ${lookAt(top)}`);
    a.suppressAppearance(red.id,true);
    if(lookAt(top)!=='oak')bad.push(`red suppressed: ${lookAt(top)}`);
    // the Appearances tab: both, in order
    a.ui.showLeft('appear');
    const rows=[...document.querySelectorAll('#appearances [data-ap]')].map(n=>n.dataset.ap);
    if(rows.join()!==[oak.id,red.id].join())bad.push(`tab rows ${rows}`);
    if(!document.querySelector(`#appearances [data-ap="${red.id}"]`)?.classList.contains('suppressed'))bad.push('suppressed not shown');
    // a grating on the whole part: see-through, its faces drawn by its own mesh but still picked
    const gr=a.startAppearance({target:'part',preset:'barGrating'});await a.okPM();
    if(!vp.mesh.faceGroups.every((_,fi)=>lookAt(fi)==='barGrating'))bad.push('grating not on every face');
    const groups=vp.body.geometry.groups;
    if(groups.length!==3||groups[2].count!==vp.mesh.triangles.length||vp.body.material[2]!==vp.hideMat)bad.push(`body groups ${JSON.stringify(groups)}`);
    vp.setStandardView('iso',false);await wait(80);
    const r=vp.canvas.getBoundingClientRect(),sp=vp.project(info.center),hit=vp.pickBody({clientX:r.left+sp.x,clientY:r.top+sp.y});
    if(!hit||hit.face<0)bad.push('the grating faces are not picked');
    // the panel: a face clicked onto the oak, then Cancel puts it back
    a.startAppearance({id:oak.id});
    if(!document.querySelector('#pm [data-ap-preset="oak"].on'))bad.push('panel without the library');
    const keep=a.faceAt;a.faceAt=()=>({hit:{point:{toArray:()=>info.center.toArray()},face:other}});
    try{ oak.target='faces';oak.faces=[];a.appearanceClick({}); }finally{a.faceAt=keep;}
    if(oak.faces.length!==1)bad.push('the click did not pick the face');
    a.cancelPM();
    if(oak.target!=='bodies'||oak.bodies[0]!==bodyId||oak.faces.length)bad.push(`cancel: ${JSON.stringify(oak)}`);
    // the realistic view, and a render with the appearances (the grating's holes and all)
    a.toggleRealistic(true);
    if(!vp._looks?.children.every(m=>m.material.isMeshPhysicalMaterial))bad.push('realistic view not physically based');
    a.toggleRealistic(false);
    const st=a.renderSetup();
    if(!st.groups?.some(g=>g.spec.cut))bad.push('the render has no see-through look');
    const img=await a.renderView({size:'160x100',env:'studio',floor:true,exposure:1,quality:1,quiet:true});
    if(!img?.url?.startsWith('data:image/png'))bad.push('no render');
    // every look of the library draws its tile (meshes with holes, the rest solid)
    for(const p of AP.LIBRARY.filter(x=>x.tex)){const cv=AP.tileCanvas(AP.lookSpec({preset:p.id}),32),px=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data;let holes=0,odd=0;for(let i=0;i<px.length;i+=4){if(px[i+3]<128)holes++;if(Number.isNaN(px[i]))odd++;}if(!!p.cut!==holes>0||odd)bad.push(`${p.id}: ${holes} holes`);}
    // an assembly's copy of the part: the faces' colours
    a.deleteAppearance(gr.id);
    const am=AP.meshWithAppearances(a.result.body,a.doc.appearances);
    if(!am.faceGroups[top]?.look?.c||am.faceGroups[top].look.c!==AP.lookSpec(oak.look).color)bad.push(`assembly look ${JSON.stringify(am.faceGroups[top]?.look)}`);
    // the Render tab
    const tabs=a.ui.toolbarTabs().map(t=>t.id),defs=a.ui.commandDefs().render||[];
    if(!tabs.includes('render')||!['Render','Realistic View','Lighting','Add Appearance','Decal'].every(l=>defs.some(d=>d.label===l)))bad.push('Render tab');
    a.ui.showLeft('tree');closeModals();
    return {ok:!bad.length,detail:bad.length?bad.join('; '):`${nf} faces: red on a face, oak on its body over it, moved up and suppressed; a grating on the whole part (drawn by its own mesh, picked); the tab, the panel and Cancel; the realistic view; a render; ${AP.LIBRARY.filter(x=>x.tex).length} textures drawn; the assembly's colours; the Render tab`};
  },

  async 'kernel-defeaturing-and-pmi'() {
    const {run}=await import('/tests/k14-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:native};
    return {ok:true,detail:native.skipped?'skipped: this geometry kernel has no defeaturing or PMI (Kernel Lab k14 has)':`${native.results.length} cases (every edge rounded taken out exactly, a round resized, a boss deleted and healed; STEP with semantic PMI written and read back)`};
  },

  async 'boundary-surface-continuity'() {
    const {run}=await import('/tests/boundary-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} cases (touching; G1 and G2 to a face along its edge, checked; a face it does not run along refused)`}:{ok:false,detail:native};
  },

  async 'freeform-face'() {
    const {run}=await import('/tests/freeform-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} cases (one handle with the edges kept G0 / G1 / G2: through it, tangent plane and curvature kept, less bulge the more is held; a reshaped face reshaped again; a round refused)`}:{ok:false,detail:native};
  },

  async 'fillet-g2'() {
    const {run}=await import('/tests/fillet-g2-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} cases (a round as before; a G2 blend: one solid, its own shape, its tangent plane and curvature met)`}:{ok:false,detail:native};
  },

  // sheet metal tools from the gap list: bead sections, a drawn cutout, form outlines in the flat, Break Corner, gussets
  // along a bend, U / V corner reliefs, rips when converting, bend notes in the press brake's words, stock sheets, cost
  async 'sheet-metal-more-tools'() {
    const { run } = await import('/tests/sm-gap-cases.js'), native = await run({ threads: threadsPerKernel() });
    return native.ok ? { ok: true, detail: native.results.map((r) => r.name).join(', ') } : { ok: false, detail: native.results.filter((r) => !r.ok) };
  },

  async 'sheet-metal-corners-reliefs-rips'() {
    const { run } = await import('/tests/sm-gap2-cases.js'), native = await run({ threads: threadsPerKernel() });
    return native.ok ? { ok: true, detail: native.results.map((r) => r.name).join(', ') } : { ok: false, detail: native.results.filter((r) => !r.ok) };
  },

  // The first dimension placed in a sketch scales the whole sketch to it (issue 32); the next one does not, and
  // with the option off the first does not either
  async 'sketch-first-dimension-scales'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), wait = (ms) => new Promise((r) => setTimeout(r, ms)), bad = [];
    const was = a.ui.prefs?.scaleFirstDim;
    const run = async (off) => {
      a.ui.prefs ||= {}; if (off) a.ui.prefs.scaleFirstDim = false; else delete a.ui.prefs.scaleFirstDim;
      const d = M.newDoc(), sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const p = [[10, 10], [50, 10], [50, 30], [10, 30]].map((q) => S.addPoint(sk, ...q)), ls = p.map((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
      S.addRel(sk, 'horizontal', [ls[0]]); S.addRel(sk, 'horizontal', [ls[2]]); S.addRel(sk, 'vertical', [ls[1]]); S.addRel(sk, 'vertical', [ls[3]]);
      const c = S.addCircle(sk, S.addPoint(sk, 30, 20), 5);
      d.features.push(sk); await a.setDoc(d); await a.rebuild(); await a.editSketch(sk.id); await wait(300);
      const z = a.sketcher;
      const dim = async (i, j, v) => {
        const res = z.tryAddConstraints([['dim', [p[i], p[j]], { kind: 'distance', value: Math.hypot(S.getPoint(z.f, p[i]).x - S.getPoint(z.f, p[j]).x, S.getPoint(z.f, p[i]).y - S.getPoint(z.f, p[j]).y), off: 5 }]], { asDriven: true });
        z.redraw(); z.freshDim = res.kept.id; z.openModify(z.dims.findIndex((x) => x.k.id === res.kept.id)); await wait(50);
        const inp = z.modifyEl.querySelector('input'); inp.value = String(v); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); await wait(50);
      };
      await dim(0, 1, 100);
      const P = (id) => S.getPoint(z.f, id), first = { w: P(p[1]).x - P(p[0]).x, h: P(p[2]).y - P(p[1]).y, r: S.getCurve(z.f, c).r };
      await dim(1, 2, 30);
      const second = { w: P(p[1]).x - P(p[0]).x, h: P(p[2]).y - P(p[1]).y, r: S.getCurve(z.f, c).r };
      a.exitSketch(false); await a.rebuild();
      return { first, second };
    };
    try {
      const on = await run(false), off = await run(true), near = (x, y) => Math.abs(x - y) < 1e-6;
      if (!(near(on.first.w, 100) && near(on.first.h, 50) && near(on.first.r, 12.5))) bad.push(`first dimension: ${JSON.stringify(on.first)} (want 100 × 50, R12.5)`);
      if (!(near(on.second.w, 100) && near(on.second.h, 30) && near(on.second.r, 12.5))) bad.push(`second dimension: ${JSON.stringify(on.second)} (want 100 × 30, R12.5)`);
      if (!(near(off.first.w, 100) && near(off.first.h, 20) && near(off.first.r, 5))) bad.push(`option off: ${JSON.stringify(off.first)} (want 100 × 20, R5)`);
    } finally { if (was === undefined) delete a.ui.prefs.scaleFirstDim; else a.ui.prefs.scaleFirstDim = was; }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'scaled ×2.5 on the first dimension, not on the second, nor with the option off' };
  },

  // Set as Front (issue 33): the view as it is becomes Front and the other standard views follow; kept in the file;
  // Reset Front gives the built-in one back
  async 'set-as-front-view'() {
    const a = window.app, vp = a.viewport, bad = [];
    const look = () => { const q = vp.camera.quaternion, T = (x, y, z) => vp.camera.up.clone().set(x, y, z).applyQuaternion(q).toArray().map((c) => Math.round(c * 1000) / 1000 + 0); return JSON.stringify([T(0, 0, 1), T(0, 1, 0)]); };
    await a.setDoc(M.newDoc()); a.selection = null;
    vp.setStandardView('right', false); const wasRight = look();
    vp.setStandardView('back', false); const wasBack = look();
    vp.setStandardView('right', false); a.setFrontView();
    vp.setStandardView('front', false); if (look() !== wasRight) bad.push(`Front ${look()}, want ${wasRight}`);
    vp.setStandardView('right', false); if (look() !== wasBack) bad.push(`Right ${look()}, want ${wasBack}`);
    vp.setStandardView('top', false); if (look() !== JSON.stringify([[0, 1, 0], [-1, 0, 0]])) bad.push(`Top ${look()}`);
    // (kept in the file: opened again, Front is still the old Right)
    const saved = JSON.parse(JSON.stringify(a.doc)); await a.setDoc(saved); vp.setStandardView('front', false);
    if (look() !== wasRight) bad.push(`after opening again: Front ${look()}`);
    a.setFrontView(true); vp.setStandardView('front', false);
    if (look() !== JSON.stringify([[0, 0, 1], [0, 1, 0]]) || a.doc.viewFront) bad.push(`Reset Front: ${look()}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'Front, Right and Top follow the view set as Front; kept in the file; Reset Front' };
  },

  // Extrude Up To Surface / Offset From Surface ending on a curved face of the part (issue 30)
  async 'extrude-up-to-curved-face'() {
    const { run } = await import('/tests/upto-curved-cases.js'), native = await run({ threads: threadsPerKernel() });
    return native.ok ? { ok: true, detail: native.results.map((r) => r.name).join(', ') } : { ok: false, detail: native.results.filter((r) => !r.ok) };
  },

  async 'sheet-metal-forms'() {
    const {run}=await import('/tests/sm-form-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} cases (a dimple, a bead, a lance and an emboss: volumes and where the material went)`}:{ok:false,detail:native};
  },

  async 'point-clouds-and-fitting'() {
    const {run,fixture}=await import('/tests/points-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();
    const P=Float32Array.from(Array.from({length:3000},(_,i)=>[(i%50)*2,Math.floor(i/50)*2,5]).flat());
    await a.setDoc(fixture(P,'plane').doc);await wait(300);await until(()=>!a.kernel.pending);
    const pts=a.viewport._cloudGroup?.children?.[0];
    if(!pts||pts.geometry.getAttribute('position').count!==3000)return {ok:false,detail:'The points are not shown'};
    if(a.result.bodies.length!==1||a.result.bodies[0].kind!=='surface')return {ok:false,detail:'The fitted plane is not a surface body',b:a.result.bodies};
    return {ok:true,detail:`${native.results.length} cases (XYZ, PLY ASCII and binary read; a plane, a sphere, a slanted cylinder and a freeform saddle fitted within tolerance); the points shown in the view`};
  },

  async 'harness-formboard'() {
    const RT = await import('/js/routing.js');
    // (three cables from one point: a trunk, a straight on and a branch: laid at their lengths, the branch at 45°)
    const fb = RT.formboard([{ name: 'A', cut: 100, D: 6, ends: [[0, 0, 0], [80, 0, 0]] }, { name: 'B', cut: 50, D: 4, ends: [[80, 0, 0], [80, 40, 10]] }, { name: 'C', cut: 120, D: 4, ends: [[80, 0, 0], [200, 0, 0]] }]);
    const L = (l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), ang = (l) => (Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180) / Math.PI;
    const okPure = fb.lines.length === 3 && fb.lines.every((l) => Math.abs(L(l) - l.cut) < 1e-9) && fb.nodes.filter((n) => n.n === 3).length === 1 && Math.abs(ang(fb.lines[1])) < 1e-9 && Math.abs(Math.abs(ang(fb.lines[2])) - 45) < 1e-9;
    if (!okPure) return { ok: false, detail: fb };
    // (in the app: two cables of a part meeting at an end)
    const a = window.app; await a.newDocument?.(); closeModals();
    const doc = M.newDoc(), g1 = M.createFeature(doc, 'sketch3d', { segs: null, pts: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 150, y: 50, z: 0 }], kind: 'spline', radius: 0 }), g2 = M.createFeature(doc, 'sketch3d', { segs: null, pts: [{ x: 150, y: 50, z: 0 }, { x: 200, y: 50, z: 40 }], kind: 'lines', radius: 0 });
    doc.features.push(g1, g2, M.createFeature(doc, 'cable', { path: g1.id, diameter: 8, slack: 10 }), M.createFeature(doc, 'cable', { path: g2.id, diameter: 5, slack: 0 }));
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    const f2 = a.harnessFormboard(true);
    const want2 = Math.hypot(50, 0, 40);
    if (!f2 || f2.lines.length !== 2 || !f2.lines.some((l) => Math.abs(l.cut - want2) < 1e-6) || f2.nodes.filter((n) => n.n === 2).length !== 1) return { ok: false, detail: f2 };
    return { ok: true, detail: `a trunk, a straight on and a 45° branch at their lengths; a part's two cables joined end to end (${f2.lines.map((l) => l.cut.toFixed(1)).join(' + ')} mm)` };
  },

  async 'duct-fittings'() {
    const {run,fixture}=await import('/tests/duct-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture({kind:'elbow',D:300,t:1,angle:90,R:450,gores:5});await a.setDoc(d.doc);await settle();
    const list=a.ductPatternList();if(list.length!==2||list.reduce((s,p)=>s+p.qty,0)!==5)return {ok:false,detail:'The patterns of the elbow',list};
    const DX=await import('/js/dxf.js'),DU=await import('/js/ducts.js'),dxf=DX.buildDXF(DU.patternEnts(list),{OUTLINE:{color:7,ltype:'CONTINUOUS'},NOTES:{color:7,ltype:'CONTINUOUS'}});
    if(!dxf.includes('Elbow end gore x2'))return {ok:false,detail:'The DXF lacks the gore names'};
    a.editFeature(d.feature.id);await settle();if(!(document.querySelector('#pm')?.textContent||'').includes('Gores'))return {ok:false,detail:'No panel'};a.cancelPM?.();await settle(); // (the rebuild cancelling starts is done before the next test)
    return {ok:true,detail:`${native.results.length} cases (an elbow's and a cone's exact volumes, transition / offset / lateral solids; gore heights, the cone's sector, unfolded lengths of a transition and an offset, a lateral's branch and main); the patterns to DXF`};
  },

  async 'nest-true-shapes'() {
    const N = await import('/js/nest.js');
    const poly = (pts, layer = 'OUTLINE') => pts.map((p, i) => ({ type: 'LINE', layer, a: p, b: pts[(i + 1) % pts.length] }));
    const L = poly([[0, 0], [200, 0], [200, 50], [50, 50], [50, 200], [0, 200]]);
    const frame = [...poly([[0, 0], [330, 0], [330, 330], [0, 330]]), ...poly([[50, 50], [280, 50], [280, 280], [50, 280]], 'HOLES')];
    const sq = poly([[0, 0], [100, 0], [100, 100], [0, 100]]);
    const inPoly = (p, loops) => { let c = false; for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const [xi, yi] = l[i], [xj, yj] = l[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
    const check = (parts, sheets, W, H) => {
      for (const s of sheets) {
        const placed = s.placed.map((q) => N.outlineLoops(N.placeEnts(parts[q.i].ents, parts[q.i].size, q)));
        for (const [i, a] of placed.entries()) {
          for (const l of a) for (const p of l) if (p[0] < 10 - 1e-6 || p[1] < 10 - 1e-6 || p[0] > W - 10 + 1e-6 || p[1] > H - 10 + 1e-6) return 'outside the margin';
          for (const [j, b] of placed.entries()) if (i !== j) for (const l of a) for (let k = 0; k < l.length - 1; k++) { const m = [(l[k][0] + l[k + 1][0]) / 2, (l[k][1] + l[k + 1][1]) / 2]; if (inPoly(m, b) || inPoly(l[k], b)) return `parts ${i} and ${j} overlap`; }
        }
      }
      return null;
    };
    const Ls = [{ name: 'L', qty: 6, size: [200, 200], area: 17500, ents: L }];
    const rect = N.nest(Ls, { W: 600, H: 400, margin: 10, gap: 5 }), shape = N.nestShapes(Ls, { W: 600, H: 400, margin: 10, gap: 5 });
    const e1 = check(Ls, shape, 600, 400);
    if (e1 || shape.length >= rect.length) return { ok: false, detail: `L shapes: ${rect.length} sheets by rectangles, ${shape.length} by outlines; ${e1}` };
    const fp = [{ name: 'Frame', qty: 1, size: [330, 330], area: 330 * 330 - 230 * 230, ents: frame }, { name: 'Square', qty: 4, size: [100, 100], area: 10000, ents: sq }];
    const r2 = N.nest(fp, { W: 400, H: 400, margin: 10, gap: 5 }), s2 = N.nestShapes(fp, { W: 400, H: 400, margin: 10, gap: 5 }), e2 = check(fp, s2, 400, 400);
    if (e2 || s2.length !== 1 || r2.length < 2) return { ok: false, detail: `frame: ${r2.length} sheets by rectangles, ${s2.length} by outlines; ${e2}` };
    const turned = N.nestShapes([{ name: 'Bar', qty: 1, size: [500, 20], area: 10000, ents: poly([[0, 0], [500, 0], [500, 20], [0, 20]]) }], { W: 400, H: 400, margin: 10, gap: 5, rotations: [0, 45] });
    if (turned[0]?.placed[0]?.rot !== 45 || check([{ ents: poly([[0, 0], [500, 0], [500, 20], [0, 20]]), size: [500, 20] }], turned, 400, 400)) return { ok: false, detail: 'A bar too long for the sheet was not turned 45° to fit' };
    return { ok: true, detail: `6 L shapes on ${shape.length} sheets by their outlines (${rect.length} by rectangles); 4 squares inside a frame's hole on one sheet (${r2.length} by rectangles); a long bar turned 45° to fit; no overlaps, inside the margin` };
  },

  async 'nest-flat-patterns'() {
    const N = await import('/js/nest.js'), {fixture} = await import('/tests/sheet-options-cases.js'), {buildDXF} = await import('/js/dxf.js');
    const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]].map((p, i, a) => ({ type: 'LINE', layer: 'OUTLINE', a: p, b: a[(i + 1) % 4] }));
    const parts = [{ name: 'A', qty: 6, size: [100, 50], area: 5000, ents: rect(100, 50) }, { name: 'B', qty: 2, size: [300, 200], area: 60000, ents: rect(300, 200) }, { name: 'C', qty: 3, size: [40, 180], area: 7200, ents: rect(40, 180) }];
    const o = { W: 400, H: 300, margin: 10, gap: 5, rotate: true };
    const sheets = N.nest(parts, o), all = sheets.flatMap((s, k) => s.placed.map((q) => ({ ...q, k })));
    const inside = all.every((q) => q.x >= 10 - 1e-9 && q.y >= 10 - 1e-9 && q.x + q.w <= 390 + 1e-9 && q.y + q.h <= 290 + 1e-9);
    const apart = all.every((p, i) => all.every((q, j) => j <= i || p.k !== q.k || p.x + p.w + 5 <= q.x + 1e-9 || q.x + q.w + 5 <= p.x + 1e-9 || p.y + p.h + 5 <= q.y + 1e-9 || q.y + q.h + 5 <= p.y + 1e-9));
    if (all.length !== 11 || !inside || !apart) return { ok: false, detail: `placed ${all.length}, inside ${inside}, apart ${apart}`, sheets };
    let big = ''; try { N.nest([{ name: 'X', qty: 1, size: [500, 100] }], o); } catch (e) { big = e.message; }
    if (!/does not fit/.test(big)) return { ok: false, detail: 'A part too big was not refused' };
    const turned = N.placeEnts(rect(100, 50), [100, 50], { x: 20, y: 30, rot: 90 }), xs = turned.flatMap((e) => [e.a[0], e.b[0]]), ys = turned.flatMap((e) => [e.a[1], e.b[1]]);
    if (Math.min(...xs) !== 20 || Math.max(...xs) !== 70 || Math.min(...ys) !== 30 || Math.max(...ys) !== 130) return { ok: false, detail: 'A turned part is not where its rectangle is' };
    // (in the app: a bent part's flat pattern nested, two sets)
    const a = window.app; await a.newDocument?.(); closeModals();
    const d = fixture(); await a.setDoc(d.doc); await wait(300); await until(() => !a.kernel.pending);
    const r = await a.nestFlatPatterns({ W: 500, H: 300, margin: 10, gap: 5, rotate: true, sets: 2, quiet: true });
    if (!r || r.sheets.length !== 1 || r.sheets[0].placed.length !== 2) return { ok: false, detail: 'The part was not nested', r };
    const rs = await a.nestFlatPatterns({ W: 500, H: 300, margin: 10, gap: 5, turns: '90', method: 'shape', sets: 2, quiet: true });
    if (!rs || rs.sheets.length !== 1 || rs.sheets[0].placed.length !== 2 || rs.sheets[0].placed[0].dx == null) return { ok: false, detail: 'The part was not nested by its outline', rs };
    const dxf = buildDXF(N.nestEnts(r.parts, r.sheets, r.opts), { OUTLINE: { color: 7, ltype: 'CONTINUOUS' }, SHEET: { color: 8, ltype: 'CONTINUOUS' }, NOTES: { color: 7, ltype: 'CONTINUOUS' } });
    const lines = dxf.split(/\r?\n/).map((x) => x.trim());
    if (!lines.includes('SHEET') || lines.filter((x) => x === 'OUTLINE').length < 8) return { ok: false, detail: 'The nest DXF lacks the sheet or the outlines' };
    return { ok: true, detail: `11 parts of 3 sizes on ${sheets.length} sheets (inside the margin, 5 apart, some turned); a part too big refused; a bent part's flat pattern nested twice and written to DXF` };
  },

  async 'drawing-compare'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); S.addCircle(sk, 'O', 15); doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 10 }));
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    const partTab = a.tabIndex, keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Cmp', props: {}, sheet: null });
    let A, B;
    try { await a.newDrawing(true); A = a.drawing; await a.activateTab(partTab); await a.newDrawing(true); B = a.drawing; } finally { a.ui.newDrawingSetup = keep; }
    for (const ed of [A, B]) await until(() => ed.doc.views.every((v) => ed.geos.get(v.id)?.edges?.length), 60000, 250);
    const f = (await import('/js/drawing.js')).frameRect(B.sheet, B.doc.format);
    B.doc.anns.push({ id: 'tx', type: 'table', sheet: B.sheet.id, title: 'ADDED', header: true, rows: [['A', 'B'], ['1', '2']], pos: [f.x0 + 20, f.y0 + 20] });
    const same = await A.compareWith(A, 700), diff = await A.compareWith(B, 700), s0 = same.sheets[0], s1 = diff.sheets[0];
    const ok = s0.onlyHere === 0 && s0.onlyThere === 0 && s0.same > 0 && s1.onlyThere > 50 && s1.onlyHere < s1.onlyThere / 5;
    await a.newDocument?.(); closeModals();
    return ok ? { ok: true, detail: `a drawing against itself: the same; against a copy with a table added: ${s1.onlyThere} px only in the other, ${s1.onlyHere} only here` } : { ok: false, detail: { s0: { ...s0, url: undefined }, s1: { ...s1, url: undefined } } };
  },

  async 'drawing-broken-out-section'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), Dm = await import('/js/drawing.js');
    await a.newDocument?.(); closeModals();
    // (a block 40 × 30 × 20 on Front (z 0 to 20) with a Ø10 hole 10 deep from its back: hidden from the front)
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); const P = [[-20, -15], [20, -15], [20, 15], [-20, 15]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4]));
    const hs = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); S.addCircle(hs, 'O', 5);
    doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 20 }), hs, M.createFeature(doc, 'extrude', { sketch: hs.id, op: 'cut', depth: 10 }));
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Breakout', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing, v = ed.doc.views.find((x) => x.orient === 'front');
    await until(() => ed.geos.get(v.id)?.edges?.length, 60000, 250);
    const before = ed.geos.get(v.id).edges.filter((e) => e.k === 'v').length;
    // (the outline round the hole, 15 deep: down to z = 5, into the hole)
    const kf = a.ui.promptFields; a.ui.promptFields = async () => ({ depth: '15' });
    try {
      ed.startTool('breakout', { view: v.id });
      const X = Dm.viewXform(ed.doc, v);
      for (const q of [[-8, -8], [8, -8], [8, 8], [-8, 8], [-8, -8]]) await ed.toolClick(X.toSheet(q), {});
    } finally { a.ui.promptFields = kf; }
    if (!v.breakout || v.breakout.depth !== 15) return { ok: false, detail: 'The broken-out section was not made', b: v.breakout };
    await until(() => (ed.geos.get(v.id)?.cut || []).length, 60000, 250);
    const g = ed.geos.get(v.id), after = g.edges.filter((e) => e.k === 'v').length;
    const hatched = Dm.sheetPrims(ed.doc, ed.doc.sheets.find((s) => s.id === v.sheet), { geos: ed.geos }).some((p) => p.t === 'hatch');
    if (!(g.cut.length && g.cut[0].length === 2 && after > before && hatched)) return { ok: false, detail: `cut ${g.cut.length} (${g.cut[0]?.length} loops), visible edges ${before} → ${after}, hatched ${hatched}` };
    await a.newDocument?.(); closeModals();
    return { ok: true, detail: `outline clicked round the hidden hole, 15 deep: the cut face hatched (with the hole in it), visible edges ${before} → ${after}` };
  },

  async 'drawing-general-table'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), Dm = await import('/js/drawing.js');
    await a.newDocument?.(); closeModals();
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } }); S.addCircle(sk, 'O', 10); doc.features.push(sk, M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 5 }));
    await a.setDoc(doc); await wait(300); await until(() => !a.kernel.pending);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Table drawing', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing; ed.doc.props.material = 'Steel S355';
    const kf = a.ui.promptFields, kt = a.ui.promptText;
    let t;
    try {
      a.ui.promptFields = async () => ({ title: 'NOTES', header: true, del: false });
      a.ui.promptText = async () => 'ITEM\tVALUE\nMaterial\t{material}\nFinish | Zinc plated';
      t = await ed.generalTable();
    } finally { a.ui.promptFields = kf; a.ui.promptText = kt; }
    if (!t || t.rows.length !== 3 || t.rows[1][0] !== 'Material') return { ok: false, detail: 'The table was not made from the rows', t };
    const texts = Dm.annPrims(ed.doc, t, {}).filter((p) => p.t === 'text');
    const ok = texts.some((p) => p.text === 'NOTES' && p.bold) && texts.some((p) => p.text === 'Steel S355') && texts.some((p) => p.text === 'ITEM' && p.bold) && texts.some((p) => p.text === 'Zinc plated' && !p.bold);
    if (!ok) return { ok: false, detail: 'The table does not show as set', texts: texts.map((p) => p.text) };
    const lines = Dm.annPrims(ed.doc, t, {}).filter((p) => p.t === 'line').length;
    if (lines !== 5 + 3) return { ok: false, detail: `Grid lines: ${lines}` };
    return { ok: true, detail: 'a titled table from rows pasted with tabs and |, the header bold, a drawing property filled in, its grid' };
  },

  // Insert Components lists assemblies open in other tabs (not itself) and puts the chosen one in whole, as a
  // sub-assembly; only parts were listed, so a sub-assembly had to be browsed for even when it was open.
  async 'assembly-insert-open-subassembly'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const p = M.newDoc(); p.name = 'Plate'; const s = M.createFeature(p, 'sketch', { plane: { ref: 'front' } });
    const P = [[0, 0], [40, 0], [40, 20], [0, 20]].map((q) => S.addPoint(s, ...q)); P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4]));
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 5 }));
    a.newAssembly(); await wait(300); closeModals();
    const sub = a.drawing; sub.doc.name = 'Sub assembly';
    await sub.addComponent(sub.addPart(p, null, null));
    a.newAssembly(); await wait(300); closeModals();
    const top = a.drawing;
    top.insertComponents(); await wait(100);
    const rows = [...document.querySelectorAll('.modal .pm-list .li')];
    const row = rows.find((r) => r.textContent.includes('Sub assembly')), self = rows.some((r) => r.textContent.includes(top.doc.name));
    if (!row) { closeModals(); return { ok: false, detail: `the open assembly is not listed (${rows.map((r) => r.textContent).join(' | ')})` }; }
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await wait(300);
    const part = top.doc.parts[0], ok = !self && top.doc.components.length === 1 && part && Array.isArray(part.doc?.components) && part.doc !== sub.doc;
    return { ok, detail: ok ? 'the other open assembly listed (not this one) and inserted whole, as a copy' : `listed itself ${self}, components ${top.doc.components.length}, part ${JSON.stringify(part && Object.keys(part))}` };
  },

  // One coincident mate between faces at right angles, the part inserted a metre away: reached (the solver turned the
  // part to close the distance instead of moving it and gave up: "can't be reached").
  async 'assembly-mate-far-quarter-turn'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), A = await import('/js/assembly.js');
    const box = (name, x0, x1, y0, y1, d) => { const p = M.newDoc(); p.name = name; const s = M.createFeature(p, 'sketch', { plane: { ref: 'front' } }); const P = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((q) => S.addPoint(s, ...q)); P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4])); p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: d })); return p; };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    await asm.addComponent(asm.addPart(box('Plate', -600, 600, -500, 500, 5), null, null));
    await asm.addComponent(asm.addPart(box('Motor', -350, 285.5, -200, 200, 300), null, null));
    const [plate, motor] = asm.doc.components;
    motor.pos = [1136.352393, -305.415314, -36]; motor.rot = [0, 0, 0, 1];
    const fa = { comp: motor.id, kind: 'plane', p: [285.51, 0, 0], n: [1, 0, 0], what: 'Face' }, fb = { comp: plate.id, kind: 'plane', p: [-116.165042, 96.557399, 5], n: [0, 0, 1], what: 'Face' };
    // (the solver alone, from where the motor was put: out of reach)
    const alone = A.solveAssembly(asm.view(), { only: [{ id: 't', type: 'coincident', a: fa, b: fb, align: -1, side: 1, value: null }] });
    motor.pos = [1136.352393, -305.415314, -36]; motor.rot = [0, 0, 0, 1];
    asm.startMate(); asm.pmPick(fa); asm.pmPick(fb);
    const on = () => { const w = asm.worldRef(fa); return !asm.pm.error && Math.abs(Math.abs(w.n[2]) - 1) < 1e-6 && Math.abs(w.p[2] - 5) < 1e-6 ? Math.sign(w.n[2]) : 0; };
    const first = on();
    // (the other way round, as the panel's Aligned / Anti-Aligned button does)
    asm.pm.align = -asm.pm.align; asm.pm.flipped = true; asm.previewMate();
    const second = on();
    asm.cancelMate?.();
    const ok = first !== 0 && second === -first;
    return { ok, detail: ok ? `the motor turned a quarter turn and moved across onto the plate, either way round (the solver alone from there: ${alone.ok ? 'reached' : 'not reached'})` : `first ${first}, flipped ${second}` };
  },

  async 'drawing-alternate-position'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), Dm = await import('/js/drawing.js');
    const box = (name, w, h) => { const p = M.newDoc(); p.name = name; const s = M.createFeature(p, 'sketch', { plane: { ref: 'front' } }); const P = [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].map((q) => S.addPoint(s, ...q)); P.forEach((id, i) => S.addLine(s, id, P[(i + 1) % 4])); p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 })); return p; };
    a.newAssembly(); await wait(400); closeModals();
    const asm = a.drawing, base = asm.addPart(box('Base', 60, 10), null, null), lid = asm.addPart(box('Lid', 60, 4), null, null);
    await asm.addComponent(base); await asm.addComponent(lid);
    const [cb, cl] = asm.doc.components;
    cb.pos = [0, 0, 0]; cb.rot = [0, 0, 0, 1]; cb.fixed = true; cl.pos = [0, 10, 0]; cl.rot = [0, 0, 0, 1]; cl.fixed = true;
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    // (the lid lifted 40: kept as a position, then put back)
    cl.pos = [0, 50, 0]; const pos = asm.savePosition('Lid up'); cl.pos = [0, 10, 0];
    if (!pos || pos.comps[cl.id].pos[1] !== 50) return { ok: false, detail: 'The position was not kept' };
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Alt position', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    await until(() => ed.doc.views.every((v) => ed.geos.get(v.id)?.edges?.length), 60000, 250);
    const v = ed.doc.views.find((x) => x.orient === 'front') || ed.doc.views[0];
    v.altPos = pos.id; ed.changed?.(); await ed.updateGeometry();
    await until(() => ed.geos.get(v.id + '~alt')?.edges?.length, 60000, 250);
    const g = ed.geos.get(v.id), ga = ed.geos.get(v.id + '~alt');
    const top = (G) => Math.max(...G.edges.flatMap(({ g: e }) => (e.t === 'l' ? [e.a[1], e.b[1]] : [])));
    if (!(Math.abs(top(ga) - top(g) - 40) < 1e-6)) return { ok: false, detail: `The alternate position is not 40 higher (${top(g)} and ${top(ga)})` };
    const prims = Dm.sheetPrims(ed.doc, ed.doc.sheets.find((s) => s.id === v.sheet), { geos: ed.geos });
    const phantom = prims.filter((p) => p.dash?.length === 6).length;
    if (!phantom) return { ok: false, detail: 'No phantom lines on the sheet' };
    return { ok: true, detail: `a position kept in the assembly (the lid 40 up) shown in the front view: ${phantom} phantom lines, the top 40 higher` };
  },

  async 'assembly-drawing-bom-balloons'() {
    const a = window.app;
    const box = (name, w, d, h) => {
      const p = M.newDoc(); p.name = name;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: h }));
      return p;
    };
    a.newAssembly();
    await wait(400);
    closeModals();
    const asm = a.drawing;
    const plate = asm.addPart(box('Plate', 60, 40, 5), null, null), block = asm.addPart(box('Block', 20, 20, 15), null, null);
    await asm.addComponent(plate); await asm.addComponent(block); await asm.addComponent(block);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Assembly drawing', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed?.doc?.views?.length) return { ok: false, detail: 'no drawing views' };
    await until(() => ed.doc.views.every((v) => ed.geos.get(v.id)?.edges?.length), 60000, 250);
    // the BOM table
    ed.addBOM();
    const bomAnn = ed.doc.anns.find((x) => x.type === 'bom');
    const Dm = await import('/js/drawing.js');
    const texts = Dm.annPrims(ed.doc, bomAnn, {}).filter((p) => p.t === 'text').map((p) => p.text);
    const bomOk = texts.includes('BILL OF MATERIALS') && texts.includes('Plate') && texts.includes('Block');
    // a balloon on the second block: the middle of its top seen from above (or its middle from the front)
    const v = ed.doc.views.find((x) => x.orient === 'front') || ed.doc.views[0];
    const req = Dm.viewRequest(ed.doc, v);
    const c3 = asm.doc.components[2], g = asm.geo(c3)?.box;
    const mid = [0, 1, 2].map((k) => c3.pos[k] + (g.min[k] + g.max[k]) / 2);
    const un = (q) => { const l = Math.hypot(...q); return q.map((t) => t / l); }, cr = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], dt = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    const dir = un(req.dir), x = un(cr(req.up, dir)), y = cr(dir, x);
    const X = Dm.viewXform(ed.doc, v), P = X.toSheet([dt(mid, x), dt(mid, y)]);
    ed.startTool('balloon');
    await ed.toolClick(P, {});
    await ed.toolClick([P[0] + 15, P[1] - 15], {});
    const bl = ed.doc.anns.find((x) => x.type === 'balloon');
    const blockItem = (await import('/js/bom.js')).bomItemOf(ed.doc.models[0].doc, c3.id);
    ed.cancelTool?.();
    return bomOk && bl && String(bl.item) === String(blockItem) ? { ok: true, detail: `BOM: ${texts.filter((t) => /^(Plate|Block)$/.test(t)).join(', ')}; balloon on a block → item ${bl.item}` }
      : { ok: false, detail: `bom ${bomOk} (${texts.join('|')}), balloon ${JSON.stringify(bl)} (block item ${blockItem})` };
  },

  // an exploded view of an assembly on a drawing sheet: the view switched to the assembly's exploded view
  // shows the moved component where the explode puts it (and its projected view follows)
  async 'exploded-drawing-view'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const asm = a.drawing;
    const pid = asm.addPart(p, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const c2 = asm.doc.components[1];
    asm.doc.explodes.push({ id: 'ex1', name: 'Exploded View 1', steps: [{ items: [c2.id], dir: [1, 0, 0], dist: 50 }] });
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Exploded drawing', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    const ready = () => until(() => ed.doc.views.every((v) => ed.geos.get(v.id)?.box && !ed.errors.get(v.id)), 60000, 200);
    await ready();
    const front = ed.doc.views.find((v) => v.type === 'model');
    const width = (v) => { const b = ed.geos.get(v.id).box; return b.max[0] - b.min[0]; };
    const kids = ed.doc.views.filter((v) => v.parent === front.id);
    const w0 = width(front), k0 = kids.map(width);
    front.explode = 'ex1';
    const before = ed.geos.get(front.id);
    await ed.updateGeometry();
    await until(() => ed.geos.get(front.id) !== before, 30000, 100);
    await ready();
    const w1 = width(front), k1 = kids.map(width);
    const grew = Math.abs(w1 - w0 - 50) < 1e-3;
    // (the projected views: the one beside it, looking along x, is unchanged in width; the one above grows too)
    const kidsFollow = k1.some((w, i) => Math.abs(w - k0[i] - 50) < 1e-3);
    return grew && kidsFollow ? { ok: true, detail: `front view ${r6(w0)} → ${r6(w1)} mm wide; projected views follow` } : { ok: false, detail: `front ${w0} → ${w1}, projected ${JSON.stringify(k0)} → ${JSON.stringify(k1)}` };
  },

  // an exploded view of a multi-body part on a drawing sheet: two cubes side by side, the second moved 50 along X
  // by the part's exploded view; the view switched to it grows 50 wide (and its projected views follow), and the
  // part itself is left as it was
  async 'exploded-part-drawing-view'() {
    const a = window.app;
    if (a.mode === 'drawing') { await a.newDocument?.(); closeModals(); }
    const p = M.newDoc(); p.name = 'Two cubes';
    for (const x0 of [-30, 10]) {
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[x0, -10], [x0 + 20, -10], [x0 + 20, 10], [x0, 10]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20, merge: false }));
    }
    await a.setDoc(p); await until(() => !a.kernel.pending && a.result?.bodies?.length === 2, 60000, 100);
    const second = a.result.bodies.map((b) => b.id).sort().pop();
    a.doc.explodes = [{ id: 'ex1', name: 'Exploded View 1', steps: [{ id: 's1', items: [second], dir: [1, 0, 0], dist: 50 }] }];
    const nFeat = a.doc.features.length;
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Exploded part', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    if (!ed) return { ok: false, detail: 'no drawing' };
    const ready = () => until(() => ed.doc.views.every((v) => ed.geos.get(v.id)?.box && !ed.errors.get(v.id)), 60000, 200);
    await ready();
    const D = await import('/js/drawing.js');
    // (the view looking along Z: X across it)
    const front = ed.doc.views.find((v) => v.type === 'model' && Math.abs(Math.abs(D.viewCamera(ed.doc, v).dir[2]) - 1) < 1e-9);
    if (!front) return { ok: false, detail: 'no view looking along Z' };
    const width = (v) => { const b = ed.geos.get(v.id).box; return b.max[0] - b.min[0]; };
    const kids = ed.doc.views.filter((v) => v.parent === front.id);
    const w0 = width(front), k0 = kids.map(width);
    front.explode = 'ex1';
    const before = ed.geos.get(front.id);
    await ed.updateGeometry();
    await until(() => ed.geos.get(front.id) !== before, 30000, 100);
    await ready();
    const w1 = width(front), k1 = kids.map(width);
    const grew = Math.abs(w1 - w0 - 50) < 1e-3, kidsFollow = k1.some((w, i) => Math.abs(w - k0[i] - 50) < 1e-3);
    const model = ed.doc.models.find((m) => m.id === front.model)?.doc, untouched = model && model.features.length === nFeat;
    return grew && kidsFollow && untouched ? { ok: true, detail: `front view ${r6(w0)} → ${r6(w1)} mm wide; projected views follow; the part keeps its ${nFeat} features` }
      : { ok: false, detail: `front ${w0} → ${w1}, projected ${JSON.stringify(k0)} → ${JSON.stringify(k1)}, features ${model?.features.length} (was ${nFeat})` };
  },

  // explode lines follow each step: a cube moved up 40, then across 50 and 10 more, has its line go up and
  // turn the corner (not straight across); a cube moved one way only has a straight line
  async 'explode-line-corners'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const asm = a.drawing;
    const pid = asm.addPart(p, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const [c1, c2] = asm.doc.components;
    asm.doc.explodes.push({ id: 'ex1', name: 'Exploded View 1', steps: [
      { id: 's1', items: [c1.id, c2.id], dir: [0, 1, 0], dist: 40 },
      { id: 's2', items: [c2.id], dir: [1, 0, 0], dist: 50 },
      { id: 's3', items: [c2.id], dir: [1, 0, 0], dist: 10 }] });
    asm.doc.exploded = 'ex1';
    asm.buildMesh();
    const lines = [];
    asm._exLines?.traverse((o) => { if (o.isLine) { const P = o.geometry.attributes.position; lines.push(Array.from({ length: P.count }, (_, i) => [P.getX(i), P.getY(i), P.getZ(i)])); } });
    const rel = (L) => L.map((q) => q.map((x, i) => r6(x - L[0][i])));
    const got = lines.map(rel).sort((x, y) => x.length - y.length);
    const want = [[[0, 0, 0], [0, 40, 0]], [[0, 0, 0], [0, 40, 0], [60, 40, 0]]];
    const ok = JSON.stringify(got) === JSON.stringify(want);
    asm.doc.exploded = null; asm.buildMesh();
    return ok ? { ok: true, detail: 'straight line for one move; up 40 then across 60 with the corner shown' } : { ok: false, detail: JSON.stringify(got) };
  },

  // assembly interference: of three 20 mm cubes, one overlapping another by 5 mm (2000 mm³) and one only
  // touching (not counted)
  async 'assembly-interference'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const asm = a.drawing;
    const pid = asm.addPart(p, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid); await asm.addComponent(pid);
    const [c1, c2, c3] = asm.doc.components;
    c1.pos = [0, 0, 0]; c2.pos = [15, 0, 0]; c3.pos = [-20, 0, 0];
    let html = '';
    const keep = a.ui.choose;
    a.ui.choose = async (title, ic, h) => { html = h; return 'ok'; };
    try { await asm.checkInterference(); } finally { a.ui.choose = keep; }
    const r = await a.kernel.request('asmInterference', { doc: JSON.stringify(asm.doc) });
    const ok = r.pairs.length === 1 && Math.abs(r.pairs[0].volume - 2000) < 1e-6 && html.includes('2000 mm³') && [c1, c2].every((c) => html.includes(c.name.replace(/</g, '&lt;').replace(/>/g, '&gt;')));
    return ok ? { ok: true, detail: `1 interference, ${r6(r.pairs[0].volume)} mm³ (${c1.name} / ${c2.name}); touching cube not counted` } : { ok: false, detail: `${JSON.stringify(r.pairs)} | ${html.replace(/<[^>]+>/g, ' ').slice(0, 200)}` };
  },

  // Measure in an assembly: faces, vertices, an edge and a whole component of placed (and turned) cubes, from the
  // parts' own geometry; the ribbon button, the panel, Esc
  async 'assembly-measure'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly();
    await wait(400);
    closeModals();
    const asm = a.drawing, bad = [];
    const pid = asm.addPart(p, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid); await asm.addComponent(pid);
    const [c1, c2, c3] = asm.doc.components;
    // (the cube: x and z −10…10, y 0…20; c2 50 along x, c3 50 along x and turned 45° about y)
    c1.pos = [0, 0, 0]; c2.pos = [50, 0, 0]; c3.pos = [0, 0, 60];
    const h = Math.sin(Math.PI / 8); c3.rot = [0, h, 0, Math.cos(Math.PI / 8)];
    asm.updateGeometry?.();
    const btn = asm.commandDefs().assembly.find((d) => d.label === 'Measure');
    if (!btn) bad.push('no Measure on the Assembly tab');
    btn?.action(); await wait(50);
    if (!asm.measuring()) bad.push('Measure did not start');
    if (!/Measure/.test(document.querySelector('#pm')?.textContent || '')) bad.push('no Measure panel');
    const pm = a.pm;
    const run = async (...picks) => { pm.picks = picks.map((x) => ({ label: x.kind, ...x })); await asm.runMeasure(); if (pm.error) bad.push(pm.error); return pm.result || {}; };
    const near = (x, y, tol = 1e-6) => Number.isFinite(x) && Math.abs(x - y) < tol;
    // two facing flat faces: 30 apart, parallel
    let r = await run({ kind: 'face', p: [10, 10, 0], comp: c1.id }, { kind: 'face', p: [40, 10, 0], comp: c2.id });
    if (!near(r.distance, 30) || !near(r.angle, 0)) bad.push(`faces: ${r.distance} at ${r.angle}°`);
    const d1 = r.distance;
    // two corners
    r = await run({ kind: 'vertex', p: [10, 20, 10] }, { kind: 'vertex', p: [40, 0, -10] });
    if (!near(r.distance, Math.sqrt(1700))) bad.push(`corners: ${r.distance}`);
    // an edge of c2 (upright, 20 long)
    r = await run({ kind: 'edge', p: [60, 10, 10], comp: c2.id });
    if (!near(r.items?.[0]?.length, 20)) bad.push(`edge: ${JSON.stringify(r.items)}`);
    // a whole component: c3, turned
    r = await run({ kind: 'body', comp: c3.id });
    if (!near(r.items?.[0]?.volume, 8000, 1e-3) || !near(r.items?.[0]?.area, 2400, 1e-3)) bad.push(`body: ${JSON.stringify(r.items)}`);
    // c1's front face (z = 10) to the turned c3: its nearest corner, 60 − 10√2 − 10 along z
    r = await run({ kind: 'face', p: [0, 10, 10], comp: c1.id }, { kind: 'body', comp: c3.id });
    const d3 = 50 - 10 * Math.SQRT2;
    if (!near(r.distance, d3, 1e-5)) bad.push(`face to the turned cube: ${r.distance}, not ${d3}`);
    // the origin's Right Plane to c2's far face
    r = await run({ kind: 'plane', o: [0, 0, 0], n: [1, 0, 0] }, { kind: 'face', p: [60, 10, 0], comp: c2.id });
    if (!near(r.distance, 60)) bad.push(`plane: ${r.distance}`);
    if (pm.history.length < 4 || !near(pm.history.at(-1).distance, d1)) bad.push(`history: ${pm.history.length}`);
    // (the kernel is sent only the components picked)
    const md = asm.measureDoc([c2.id]);
    if (md.components.length !== 1 || md.components[0].id !== c2.id) bad.push(`cut down to ${md.components.length} components`);
    // Esc ends it
    // (from the panel's tick box, as after ticking it; no dialog or menu left open by an earlier test: Esc closes those first)
    closeModals(); a.ui.closeContext?.(); a.ui.closeDropdown?.();
    const left = [document.getElementById('ctxmenu')?.offsetParent ? 'menu' : '', document.querySelector('#cmd-search') ? 'search' : ''].filter(Boolean);
    const cb = document.querySelector('#pm input[type=checkbox]');
    (cb || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(50);
    if (a.pm || asm.measuring()) bad.push(`Esc did not end Measure (${cb ? 'from the tick box' : 'no tick box'}${left.length ? ', ' + left.join(', ') + ' open' : ''})`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `faces 30 apart, corners ${r6(Math.sqrt(1700))}, edge 20, a turned cube 8000 mm³ and ${r6(d3)} from a face, a plane 60 from a face; Esc ends it` };
  },

  // Shortcuts of your own for Hide, Show All, Make Transparent, Make Opaque, Isolate and Exit Isolate (GitHub issue
  // 18): in Customize Shortcuts for parts and assemblies alike; pressed, they work on the selection
  async 'visibility-shortcuts'() {
    const a = window.app, bad = [], ui = a.ui;
    const keep = ui.prefs?.shortcuts ? JSON.parse(JSON.stringify(ui.prefs.shortcuts)) : null;
    const map = ui.shortcutPrefs();
    const labels = ['Hide', 'Show All', 'Make Transparent', 'Make Opaque', 'Isolate', 'Exit Isolate'];
    labels.forEach((l, i) => { map[`Alt+F${i + 1}`] = { k: l.toLowerCase(), label: l }; });
    const press = async (l) => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: `F${labels.indexOf(l) + 1}`, altKey: true, bubbles: true })); await wait(80); };
    try {
      // (a part of two blocks)
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const sq = (x0, n) => [[x0, 0], [x0 + 10, 0], [x0 + 10, 10], [x0, 10]].map(([x, y], i) => ({ id: n + i, x, y }));
      const P = [...sq(0, 'a'), ...sq(30, 'b')];
      const lines = (n) => [0, 1, 2, 3].map((i) => ({ id: n + 'l' + i, type: 'line', p1: n + i, p2: n + ((i + 1) % 4), construction: false }));
      Object.assign(s, { points: P, curves: [...lines('a'), ...lines('b')], constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 10 }));
      await a.setDoc(d); await until(() => a.result?.bodies?.length === 2, 30000, 100);
      const cmds = ui.commandList().map((c) => c.label);
      for (const l of labels) if (!cmds.includes(l)) bad.push(`part: no ${l} command`);
      const [b1, b2] = a.result.bodies;
      if (!b2) bad.push(`part: ${a.result.bodies.length} bodies`);
      else {
        a.select({ kind: 'body', id: b1.id });
        await press('Make Transparent'); if (!a.isBodyTransparent(b1.id)) bad.push('part: not made transparent');
        a.select({ kind: 'body', id: b1.id });
        await press('Make Opaque'); if (a.isBodyTransparent(b1.id)) bad.push('part: not made opaque');
        a.select({ kind: 'body', id: b2.id });
        await press('Isolate'); if (!a.isolated?.has(b2.id) || a.isolated.has(b1.id)) bad.push('part: not isolated');
        await press('Exit Isolate'); if (a.isolated) bad.push('part: still isolated');
        a.select({ kind: 'body', id: b1.id });
        await press('Hide'); if (!a.isBodyHidden(b1.id)) bad.push('part: not hidden');
        await press('Show All'); if (a.isBodyHidden(b1.id)) bad.push('part: not shown again');
      }
      // (an assembly of two of them)
      const p = M.newDoc(); p.name = 'Block';
      const s2 = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      Object.assign(s2, { points: sq(0, 'a'), curves: lines('a'), constraints: [] });
      p.features.push(s2, M.createFeature(p, 'extrude', { sketch: s2.id, depth: 10 }));
      a.newAssembly(); await wait(400); closeModals();
      const asm = a.drawing, pid = asm.addPart(p, null, null);
      await asm.addComponent(pid); await asm.addComponent(pid);
      const [c1, c2] = asm.doc.components;
      await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000, 100);
      const acmds = ui.commandList().map((c) => c.label);
      for (const l of labels) if (!acmds.includes(l)) bad.push(`assembly: no ${l} command`);
      const item = (c) => asm.display.items[asm._leaves.findIndex((l) => l.comp === c)];
      asm.select({ kind: 'comp', id: c1.id });
      await press('Make Transparent'); asm.flushGeometry?.();
      if (!c1.transparent || !(item(c1)?.mesh?.bodies?.[0]?.transparency >= 0.7)) bad.push(`assembly: not made transparent (${c1.transparent})`);
      asm.select({ kind: 'comp', id: c1.id });
      await press('Make Opaque'); asm.flushGeometry?.();
      if (c1.transparent || item(c1)?.mesh?.bodies?.[0]?.transparency) bad.push('assembly: not made opaque');
      asm.select({ kind: 'comp', id: c2.id });
      await press('Isolate'); asm.flushGeometry?.();
      if (!item(c1)?.hidden || item(c2)?.hidden) bad.push(`assembly: not isolated (${item(c1)?.hidden}, ${item(c2)?.hidden})`);
      // (Isolate again on it: back to all)
      asm.select({ kind: 'comp', id: c2.id }); await press('Isolate');
      if (asm.isolated) bad.push('assembly: Isolate again did not end it');
      asm.select({ kind: 'comp', id: c2.id }); await press('Isolate');
      await press('Exit Isolate'); asm.flushGeometry?.();
      if (asm.isolated || item(c1)?.hidden) bad.push('assembly: still isolated');
      asm.select({ kind: 'comp', id: c2.id });
      await press('Hide'); if (!asm.eff(c2).hidden) bad.push('assembly: not hidden');
      await press('Show All'); if (asm.eff(c2).hidden) bad.push('assembly: not shown again');
      // (undone: transparency is kept in the assembly, as hiding is)
      asm.select({ kind: 'comp', id: c1.id }); await press('Make Transparent'); asm.undo();
      if (asm.comp(c1.id)?.transparent) bad.push('assembly: Make Transparent not undone');
    } finally {
      ui.prefs.shortcuts = keep || {};
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'six commands in both kinds of document; each pressed as a shortcut does its work on bodies and on components' };
  },

  // The ribbon hidden for working from the keyboard (GitHub issue 20): View ▸ Hide Ribbon (a command, so it can have a
  // key; set on Hide Ribbon it shows it again too), the tabs kept, a click on one shows it; kept in the preferences
  async 'ribbon-hidden'() {
    const a = window.app, ui = a.ui, bad = [];
    const keep = { hidden: ui.prefs?.ribbonHidden, shortcuts: ui.prefs?.shortcuts ? JSON.parse(JSON.stringify(ui.prefs.shortcuts)) : null };
    const shown = () => getComputedStyle(document.querySelector('#cm-buttons')).display !== 'none';
    try {
      await a.setDoc(M.newDoc()); await wait(100);
      if (!ui.commandList().some((c) => c.label === 'Hide Ribbon')) bad.push('no Hide Ribbon command');
      ui.shortcutPrefs()['Alt+F9'] = { k: 'hide ribbon', label: 'Hide Ribbon' };
      const press = async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', altKey: true, bubbles: true })); await wait(80); };
      await press();
      if (shown() || !ui.prefs.ribbonHidden) bad.push('not hidden by its key');
      if (getComputedStyle(document.querySelector('#cm-tabs')).display === 'none') bad.push('the tabs went too');
      if (!ui.commandList().some((c) => c.label === 'Show Ribbon')) bad.push('no Show Ribbon command while hidden');
      await press();
      if (!shown()) bad.push('the same key did not show it again');
      await press();
      document.querySelector('#cm-tabs button')?.click(); await wait(50);
      if (!shown() || ui.prefs.ribbonHidden) bad.push('a click on a tab did not show it');
    } finally {
      if (keep.hidden) ui.prefs.ribbonHidden = true; else delete ui.prefs.ribbonHidden;
      ui.prefs.shortcuts = keep.shortcuts || {};
      ui.applyRibbon();
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'hidden and shown by one key, the tabs kept, a tab click shows it' };
  },

  // Macros kept as files in a folder (GitHub issue 19; the Windows app, here with the folder's calls stood in for):
  // those in the preferences moved into it, a change written, a rename and a delete made there, another folder chosen
  // gets the macros it hasn't got
  async 'macros-folder'() {
    const a = window.app, mc = a.macros, { platform } = await import('/js/platform.js'), bad = [];
    const saved = { files: mc.files, folder: mc.folder, prefs: a.ui.prefs.macros };
    const fns = ['listMacros', 'macrosFolder', 'writeMacro', 'deleteMacro', 'chooseMacrosFolder', 'defaultMacrosFolder'], old = Object.fromEntries(fns.map((k) => [k, platform[k]]));
    const disks = { A: new Map([['On disk', 'rc.log(0);']]), B: new Map([['Second', 'rc.log(9);']]) };
    let at = 'A';
    Object.assign(platform, {
      listMacros: async () => [...disks[at]].map(([name, code]) => ({ name, code })),
      macrosFolder: async () => ({ folder: 'X:\\' + at, default: at === 'A', exists: true }),
      writeMacro: async (n, c) => { disks[at].set(n, c); return n + '.js'; },
      deleteMacro: async (n) => disks[at].delete(n),
      chooseMacrosFolder: async () => { at = 'B'; return 'X:\\B'; },
      defaultMacrosFolder: async () => { at = 'A'; return 'X:\\A'; },
    });
    const names = (m) => [...m.keys()].sort().join(', ');
    try {
      mc.files = null;
      a.ui.prefs.macros = [{ id: 'm1', name: 'Old one', code: 'rc.log(1);' }];
      await mc.load();
      if (names(disks.A) !== 'Old one, On disk' || a.ui.prefs.macros) bad.push(`moved: ${names(disks.A)}; prefs ${JSON.stringify(a.ui.prefs.macros)}`);
      if (mc.list().length !== 2) bad.push(`${mc.list().length} listed`);
      // (changed, renamed and deleted, as the Macros window stores them)
      mc.store([{ id: 'f:Old one', name: 'Renamed', code: 'rc.log(2);' }]); await wait(50);
      if (names(disks.A) !== 'Renamed' || disks.A.get('Renamed') !== 'rc.log(2);') bad.push(`stored: ${names(disks.A)}`);
      if (!a.ui.commandList().some((c) => c.label === 'Macro: Renamed')) bad.push('not in Tools ▸ Macro:');
      // (another folder: it gets the one it hasn't got, and its own)
      await mc.changeFolder(false);
      if (names(disks.B) !== 'Renamed, Second' || mc.list().length !== 2 || mc.folder.folder !== 'X:\\B') bad.push(`other folder: ${names(disks.B)}, ${mc.list().length} listed`);
      await mc.changeFolder(true);
      if (mc.folder.folder !== 'X:\\A' || names(disks.A) !== 'Renamed, Second') bad.push(`back to the default: ${names(disks.A)}`);
    } finally {
      Object.assign(platform, old);
      mc.files = saved.files; mc.folder = saved.folder;
      if (saved.prefs) a.ui.prefs.macros = saved.prefs; else delete a.ui.prefs.macros;
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'moved from the preferences, written, renamed and deleted in the folder, copied into another folder and back' };
  },

  // A mate's value typed key by key (GitHub issue 23): the field keeps the focus and takes every digit, 125 in three keys
  async 'mate-value-typing'() {
    const a = window.app;
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly(); await wait(400); closeModals();
    const asm = a.drawing, pid = asm.addPart(p, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid);
    const [c1, c2] = asm.doc.components;
    c1.pos = [0, 0, 0]; c2.pos = [50, 0, 0];
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000, 100);
    asm.startMate();
    // (the two facing side faces, in each component's own coordinates)
    asm.pmPick({ comp: c1.id, kind: 'plane', p: [10, 10, 0], n: [1, 0, 0], what: 'Face', gi: 'a' });
    asm.pmPick({ comp: c2.id, kind: 'plane', p: [-10, 10, 0], n: [-1, 0, 0], what: 'Face', gi: 'b' });
    const btn = [...document.querySelectorAll('#pm button')].find((b) => /distance/i.test(b.title || b.textContent));
    btn?.click(); await wait(50);
    const field = () => [...document.querySelectorAll('#pm input')].find((i) => i.type !== 'checkbox');
    let f = field();
    if (!f) return { ok: false, detail: `no value field (type ${asm.pm?.type})` };
    f.focus(); f.value = '';
    const typed = [];
    for (const ch of '125') {
      const cur = document.activeElement;
      if (cur?.tagName !== 'INPUT') return { ok: false, detail: `the field lost the focus after "${typed.join('')}"` };
      cur.value += ch; cur.dispatchEvent(new Event('input', { bubbles: true })); await wait(30);
      typed.push(ch);
    }
    const v = asm.pm?.value, still = document.activeElement?.tagName === 'INPUT' && document.activeElement.value === '125';
    asm.cancelMate?.(true);
    return v === 125 && still ? { ok: true, detail: 'typed 1, 2, 5: the field kept the focus and the mate took 125' } : { ok: false, detail: `value ${v}, field "${document.activeElement?.value}" (${asm.pm?.type})` };
  },

  // Z up in assemblies (GitHub issue 25): an empty assembly takes its first part's Z up; then a circular pattern
  // about the Z axis and an explode along +Z go upright (RazorCAD's own Y), not along its Z
  async 'assembly-z-up'() {
    const a = window.app, W = await import('/js/wcs.js'), bad = [];
    const keepUp = a.ui.prefs?.upAxis, keepPrompt = a.ui.promptFields;
    try {
      if (a.ui.prefs) delete a.ui.prefs.upAxis;
      const p = M.newDoc(); p.name = 'Post'; p.upAxis = 'z';
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-5, -5], [5, -5], [5, 5], [-5, 5]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 30 }));
      a.newAssembly(); await wait(400); closeModals();
      const asm = a.drawing;
      if (asm.doc.upAxis === 'z') bad.push('the new assembly was Z up already');
      const pid = asm.addPart(p, null, null);
      await asm.addComponent(pid);
      if (asm.doc.upAxis !== 'z' || W.getUp() !== 'z') bad.push(`the assembly did not take the part's Z up (${asm.doc.upAxis}, ${W.getUp()})`);
      await asm.addComponent(pid);
      // (a circular pattern about the Z axis: about RazorCAD's Y, upright)
      const c2 = asm.doc.components[1];
      asm.select({ kind: 'comp', id: c2.id });
      a.ui.promptFields = async (title, ic, fields) => Object.fromEntries(fields.map((f) => [f.key, f.key === 'axis' ? 'z' : f.key === 'count' ? 2 : f.value]));
      await asm.startCompPattern('circular');
      const pt = (asm.doc.compPatterns || []).at(-1);
      if (!pt || pt.axis.d.some((x, i) => Math.abs(x - [0, 1, 0][i]) > 1e-9)) bad.push(`the Z axis of a pattern: ${JSON.stringify(pt?.axis)}`);
      // (the exploded view's +Z: upright)
      asm.startExplode(); await wait(50);
      const t = asm.explodeTool;
      const plusZ = [...document.querySelectorAll('.ex-dirs button')].find((b) => b.textContent === '+Z');
      plusZ?.click();
      if (!plusZ || t?.dir.some((x, i) => Math.abs(x - [0, 1, 0][i]) > 1e-9)) bad.push(`+Z in the exploded view: ${plusZ ? JSON.stringify(t?.dir) : 'no +Z button'}`);
      t?.close(false);
    } catch (e) { bad.push(e.message); } finally {
      a.ui.promptFields = keepPrompt;
      if (a.ui.prefs) { if (keepUp) a.ui.prefs.upAxis = keepUp; else delete a.ui.prefs.upAxis; }
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'the empty assembly took the Z up part\'s axes; a pattern about Z and an explode along +Z are upright' };
  },

  // A kernel that stops as it starts (GitHub issue 22: 5 threads with 1 GB free): tried again on one thread, and not
  // reported as a crash when that works; fewer threads when the memory is short
  async 'kernel-start-fallback'() {
    const { KernelClient } = await import('/js/kernelclient.js'), { threadsPerKernel } = await import('/js/machine.js'), bad = [];
    class Failing extends KernelClient {
      newWorker() {
        const w = super.newWorker();
        if (!this.failedOnce) { this.failedOnce = true; setTimeout(() => w.onerror?.({ message: 'Out of memory (test)', preventDefault() {} }), 0); }
        return w;
      }
    }
    const k = new Failing({ threads: 4 });
    let crashes = 0;
    k.onCrash = () => { crashes++; };
    try {
      await k.ready;
      const r = await k.request('ping');
      if (!r) bad.push('no answer after the retry');
      if (k.threads !== 1) bad.push(`retried on ${k.threads} threads`);
      if (crashes) bad.push(`${crashes} crash${crashes === 1 ? '' : 'es'} reported for a start that worked on the retry`);
    } catch (e) { bad.push('did not start: ' + e.message); } finally { k.dispose(); }
    const t = (free) => threadsPerKernel(12, true, false, free);
    if (t(1000) !== 1 || t(1500) !== 2 || t(8000) !== threadsPerKernel(12, true, false)) bad.push(`threads by free memory: ${t(1000)}, ${t(1500)}, ${t(8000)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'a failed start tried again on one thread, not reported; 1 thread under 1 GB free, 2 under 2 GB' };
  },

  // The mouse-only scheme (GitHub issue 26): middle-drag pans, middle + left held rotates, middle + a left click then a
  // drag zooms; the usual scheme is as it was (middle-drag rotates)
  async 'mouse-only-navigation'() {
    const a = window.app, vp = a.viewport, c = vp.controls, cv = vp.canvas, bad = [];
    const keep = c.scheme;
    const r = cv.getBoundingClientRect(), x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
    const ev = (type, x, y, button, buttons) => cv.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button, buttons, pointerId: 7, bubbles: true, pointerType: 'mouse' }));
    const state = () => ({ q: c.camera.quaternion.clone(), t: c.target.clone(), z: c.camera.zoom });
    const turned = (s0, s1) => s0.q.angleTo(s1.q) > 1e-3, moved = (s0, s1) => s0.t.distanceTo(s1.t) > 1e-6, zoomed = (s0, s1) => Math.abs(s0.z - s1.z) > 1e-9 * s0.z;
    try {
      await a.setDoc(M.newDoc()); await wait(100);
      c.scheme = 'middlePan';
      let s0 = state();
      ev('pointerdown', x0, y0, 1, 4); ev('pointermove', x0 + 30, y0 + 10, -1, 4); ev('pointermove', x0 + 60, y0 + 20, -1, 4);
      let s1 = state();
      if (!moved(s0, s1) || turned(s0, s1)) bad.push('middle-drag did not pan');
      // (the left button held as well: rotate)
      s0 = state();
      ev('pointermove', x0 + 60, y0 + 20, 0, 5); ev('pointermove', x0 + 90, y0 + 40, -1, 5); ev('pointermove', x0 + 120, y0 + 60, -1, 5);
      s1 = state();
      if (!turned(s0, s1)) bad.push('middle + left did not rotate');
      ev('pointermove', x0 + 120, y0 + 60, 0, 4); // (left let go after moving: back to panning)
      // (a left click with the middle button down, then a drag: zoom)
      ev('pointermove', x0 + 120, y0 + 60, 0, 5); ev('pointermove', x0 + 120, y0 + 60, 0, 4);
      s0 = state();
      ev('pointermove', x0 + 120, y0 + 20, -1, 4); ev('pointermove', x0 + 120, y0 - 20, -1, 4);
      s1 = state();
      if (!zoomed(s0, s1) || turned(s0, s1)) bad.push('middle + a left click, then a drag, did not zoom');
      ev('pointerup', x0 + 120, y0 - 20, 1, 0);
      // (the usual scheme: middle-drag rotates)
      c.scheme = 'default';
      s0 = state();
      ev('pointerdown', x0, y0, 1, 4); ev('pointermove', x0 + 30, y0, -1, 4); ev('pointermove', x0 + 60, y0, -1, 4); ev('pointerup', x0 + 60, y0, 1, 0);
      if (!turned(s0, state())) bad.push('the usual middle-drag no longer rotates');
      // (the setting)
      const keepP = a.ui.prefs.mouseScheme;
      a.ui.prefs.mouseScheme = 'middlePan'; a.ui.applyMouseScheme();
      if (c.scheme !== 'middlePan') bad.push('the setting did not change the scheme');
      if (keepP) a.ui.prefs.mouseScheme = keepP; else delete a.ui.prefs.mouseScheme;
    } finally { c.scheme = keep; c.drag = null; }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'mouse only: middle pans, middle + left rotates, middle + a left click then a drag zooms; the usual middle-drag still rotates' };
  },

  // New Part in place (GitHub issue 21): in an empty assembly it opens on its own, fixed at the origin; with a cube in
  // the assembly and its top face selected, it opens with the cube in context and a sketch on that face
  async 'assembly-new-part-in-place'() {
    const a = window.app, bad = [];
    const back = async (asm) => { const i = a.tabs.findIndex((t) => t.drawing === asm); if (a.mode === 'sketch') a.exitSketch(false); a.showBanner(null); if (i >= 0) await a.activateTab(i); await wait(200); };
    // (an empty assembly)
    a.newAssembly(); await wait(400); closeModals();
    let asm = a.drawing;
    if (!asm.commandDefs().assembly.some((d) => d.label === 'New Part')) bad.push('no New Part on the Assembly tab');
    await asm.newPartInPlace(); await wait(300);
    const c0 = asm.doc.components[0];
    if (!c0 || !c0.fixed || c0.pos.some((x) => x !== 0)) bad.push(`empty assembly: ${JSON.stringify(c0)}`);
    if (a.mode !== 'part' || a.doc?.name !== 'Part1') bad.push(`empty assembly: the part did not open (${a.mode}, ${a.doc?.name})`);
    // (modelled there: a block, which the assembly shows once back in it)
    {
      const d = a.doc, s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const q = [[0, 0], [30, 0], [30, 10], [0, 10]];
      Object.assign(s0, { points: q.map(([x, y], i) => ({ id: 'q' + i, x, y })), curves: q.map((_, i) => ({ id: 'k' + i, type: 'line', p1: 'q' + i, p2: 'q' + ((i + 1) % 4), construction: false })), constraints: [] });
      d.features.push(s0, M.createFeature(d, 'extrude', { sketch: s0.id, depth: 5 }));
      a.commit(); await a.rebuild?.(); await wait(300);
    }
    await back(asm);
    if (!(await until(() => asm.geo(asm.doc.components[0])?.mesh?.triangles?.length, 30000, 100))) bad.push('the block made in place is not shown in the assembly');
    // (a cube, its top face selected)
    const p = M.newDoc(); p.name = 'Cube';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 20 }));
    a.newAssembly(); await wait(400); closeModals();
    asm = a.drawing;
    const pid = asm.addPart(p, null, null);
    await asm.addComponent(pid);
    await until(() => asm.geo(asm.doc.components[0])?.mesh, 30000, 100);
    const cube = asm.doc.components[0];
    asm.select({ kind: 'refs', refs: [{ comp: cube.id, kind: 'plane', p: [0, 20, 0], n: [0, 1, 0], what: 'Face', gi: 'top' }] });
    await asm.newPartInPlace();
    await until(() => a.mode === 'sketch', 20000, 100);
    const made = asm.doc.components.find((x) => x !== cube);
    if (!made || !made.fixed) bad.push('the new part is not a fixed component');
    if (!a.doc?.features.some((f) => f.type === 'import' && f.context?.comp === cube.id)) bad.push('the cube is not in context');
    const sk = a.doc?.features.find((f) => f.type === 'sketch');
    if (a.mode !== 'sketch' || sk?.plane?.ref !== 'face' || Math.abs((sk?.plane?.face?.p?.[1] ?? 0) - 20) > 1e-6) bad.push(`no sketch on the top face (${a.mode}, ${JSON.stringify(sk?.plane?.face)})`);
    await back(asm);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'empty assembly: the part opens, fixed at the origin; with a cube: in context, a sketch on its top face' };
  },

  // A 3D mouse (GitHub issue 24; no device here: its reports made up): read as the devices send them, the view panned
  // by a sideways push, zoomed by a push forward, turned by a twist; a cap at rest moves nothing; the setting shows
  async 'space-mouse-view'() {
    const a = window.app, S = await import('/js/spacemouse.js'), c = a.viewport.controls, bad = [];
    const dv = (...v) => { const b = new DataView(new ArrayBuffer(v.length * 2)); v.forEach((x, i) => b.setInt16(2 * i, x, true)); return b; };
    const st = { t: [0, 0, 0], r: [0, 0, 0], buttons: 0 };
    S.parseReport(1, dv(200, 0, 0), st); S.parseReport(2, dv(0, 0, 0), st);
    if (st.t[0] !== 200) bad.push(`report 1: ${st.t}`);
    S.parseReport(1, dv(1, 2, 3, 4, 5, 6), st);
    if (String(st.r) !== '4,5,6') bad.push(`six axes in one report: ${st.r}`);
    // (what the view is told to do, on a stand-in for its controls: the shared camera may be moving for other reasons)
    const did = [], fake = { pan: (x, y) => did.push(['pan', x, y]), zoomAt: (f) => did.push(['zoom', f]), rotateScreen: (h, v) => did.push(['turn', h, v]), roll: (r) => did.push(['roll', r]) };
    const move = (t, r) => { did.length = 0; const moved = S.moveView(fake, { t, r, buttons: 0 }, 0.1, 1, false); return { moved, did: did.slice() }; };
    let m = move([300, 0, 0], [0, 0, 0]);
    if (!(m.did.length === 1 && m.did[0][0] === 'pan' && m.did[0][1] > 0 && m.did[0][2] === 0)) bad.push(`a sideways push: ${JSON.stringify(m.did)}`);
    m = move([0, -300, 0], [0, 0, 0]);
    if (!(m.did.length === 1 && m.did[0][0] === 'zoom' && m.did[0][1] > 1)) bad.push(`a push forward did not zoom in: ${JSON.stringify(m.did)}`);
    m = move([0, 0, 0], [0, 0, 300]);
    if (!(m.did.length === 1 && m.did[0][0] === 'turn' && Math.abs(m.did[0][1]) > 0)) bad.push(`a twist did not turn the view: ${JSON.stringify(m.did)}`);
    m = move([5, -8, 10], [3, -11, 0]);
    if (m.moved || m.did.length) bad.push(`a cap at rest moved the view: ${JSON.stringify(m.did)}`);
    // (and the real controls take it)
    const z0 = c.camera.zoom; S.moveView(c, { t: [0, -300, 0], r: [0, 0, 0], buttons: 0 }, 0.1, 1, false);
    if (!(c.camera.zoom > z0)) bad.push("the view's own controls did not zoom");
    // (the setting)
    a.ui.showSettings?.(); await wait(100);
    const page = document.querySelector('[data-page="display"]'); page?.click(); await wait(50);
    if (!document.querySelector('[data-space-mouse]')) bad.push('no 3D mouse setting');
    closeModals();
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'reports read; push sideways pans, forward zooms in, a twist turns; at rest nothing moves; in Settings ▸ Display' };
  },

  // A component's own planes and origin (GitHub issue 27): under it in the tree, shown where it is, mated to the
  // assembly's planes from the tree while a mate is made, and Mate to Origin holding it square at the origin
  async 'component-origin-planes'() {
    const a = window.app, bad = [];
    try {
      const p = M.newDoc(); p.name = 'Block';
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'front' } });
      const pts = [[0, 0], [40, 0], [40, 20], [0, 20]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 }));
      a.newAssembly(); await wait(400); closeModals();
      const asm = a.drawing;
      const pid = asm.addPart(p, null, null);
      await asm.addComponent(pid); await asm.addComponent(pid);
      const c2 = asm.doc.components[1];
      // (the second one floating, moved and turned 20° about the up axis)
      const h = (20 * Math.PI) / 360;
      Object.assign(c2, { fixed: false, pos: [70, 15, -25], rot: [0, Math.sin(h), 0, Math.cos(h)] });
      asm.updateGeometry(); asm.flushGeometry?.();
      asm._openSubs.add(c2.id); asm.renderTree();
      const rowOf = (key) => document.querySelector(`#tree [data-comp-plane="${c2.id}|${key}"]`);
      if (!['front', 'top', 'right', 'origin'].every(rowOf)) bad.push('its planes and origin are not under the component in the tree');
      // (shown from its eye: where the component is)
      rowOf('front')?.querySelector('.tvis')?.click();
      const vis = (a.viewport.planeVis || []).find((x) => x.id === `${c2.id}|front`);
      if (!vis) bad.push('its Front Plane was not shown from its eye');
      else if (vis.frame.o.distanceTo(new a.viewport.camera.position.constructor(70, 15, -25)) > 1e-6) bad.push(`its Front Plane is not at the component: ${vis.frame.o.toArray()}`);
      if (asm.compPlaneOf(`${c2.id}|front`)?.cplane !== 'front') bad.push('a component plane in the view is not a mate reference');
      // (a mate made from the tree: its Front Plane, then the assembly's)
      asm.startMate(); await wait(30);
      rowOf('front').click();
      const asmFront = [...document.querySelectorAll('#tree .tn')].find((n) => n.querySelector('.tl')?.textContent === 'Front Plane' && !n.dataset.compPlane);
      asmFront?.click();
      const pk = asm.pm?.picks || [];
      if (pk.length !== 2 || pk[0].cplane !== 'front' || pk[1].plane !== 'front') bad.push(`tree picks in a mate: ${JSON.stringify(pk.map((r) => r.what))}`);
      if (asm.pm?.type !== 'coincident') bad.push(`the mate offered: ${asm.pm?.type}`);
      asm.okMate(); asm.cancelMate(true);
      const m1 = asm.doc.mates.find((m) => m.a.comp === c2.id && m.a.cplane === 'front');
      if (!m1) bad.push('no mate on its Front Plane');
      if (Math.abs(c2.pos[2]) > 1e-4) bad.push(`its Front Plane is not on the assembly's: z ${c2.pos[2]}`);
      // (Mate to Origin: the other two, and it lands square at the origin)
      asm.mateToOrigin(c2.id);
      const n = asm.doc.mates.filter((m) => m.a.comp === c2.id && m.a.cplane).length;
      if (n !== 3) bad.push(`Mate to Origin left ${n} plane mates (not 3)`);
      const q = new a.viewport.camera.quaternion.constructor(...c2.rot).normalize();
      if (Math.hypot(...c2.pos) > 1e-4 || q.angleTo(new a.viewport.camera.quaternion.constructor()) > 1e-4) bad.push(`not square at the origin: ${c2.pos.map((x) => x.toFixed(4))}, ${q.angleTo(new a.viewport.camera.quaternion.constructor()).toFixed(5)} rad`);
      if (!c2.planeVis?.front) bad.push('the plane shown was not kept with the component');
    } catch (e) { bad.push(e.message); } finally { closeModals(); }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: "planes and origin under the component, shown where it is, mated to the assembly's from the tree; Mate to Origin squares it at the origin" };
  },

  // Each tool's last settings (GitHub issue 28): an Extrude Cut accepted with Blind, 7 deep and reversed, the next
  // Extrude Cut starts so (on its own sketch), an Extrude doesn't; an expression isn't kept; off in Settings: none
  async 'tool-memory'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), TM = await import('/js/toolmemory.js'), bad = [];
    const done = () => until(() => !a.kernel.pending, 60000, 50);
    const keep = JSON.stringify(a.ui.prefs || {});
    try {
      a.ui.prefs ||= {}; delete a.ui.prefs.toolMemory; delete a.ui.prefs.rememberTools;
      await a.newDocument?.(); closeModals();
      const d = M.newDoc(), s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const q = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map(([u, v]) => S.addPoint(s, u, v)); q.forEach((p, i) => S.addLine(s, p, q[(i + 1) % 4]));
      const hole = (x, r) => { const k = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); S.addCircle(k, S.addPoint(k, x, 10), r); return k; };
      const c1 = hole(0, 5);
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 20 }), c1);
      await a.setDoc(d); await done();
      a.startFeature('extrude', 'cut'); await done();
      let f = a.pm?.feature;
      if (f?.end !== 'through2') bad.push(`a first Extrude Cut started with ${f?.end}, not Through All`);
      Object.assign(f, { end: 'blind', depth: 7, reverse: true });
      await a.okPM(); await done();
      const m = a.ui.prefs.toolMemory?.['extrude:cut'];
      if (!m || m.end !== 'blind' || m.depth !== 7 || m.reverse !== true) bad.push(`kept: ${JSON.stringify(m)}`);
      if (m && ['profiles', 'sketch', 'op', 'name', 'thin'].some((k) => k in m)) bad.push(`kept what it was made on: ${Object.keys(m)}`);
      // (the next Extrude Cut, on another sketch)
      const c2 = hole(25, 4); a.doc.features.push(c2); await a.rebuild(); await done();
      a.startFeature('extrude', 'cut'); await done();
      f = a.pm?.feature;
      if (f?.end !== 'blind' || f?.depth !== 7 || f?.reverse !== true) bad.push(`the next Extrude Cut: ${f?.end} ${f?.depth} ${f?.reverse}`);
      if (!JSON.stringify(f?.profiles || []).includes(c2.id)) bad.push(`the next Extrude Cut is not on its own sketch: ${JSON.stringify(f?.profiles)}`);
      a.cancelPM(); await done();
      // (an Extrude: its own)
      a.startFeature('extrude'); await done();
      if (a.pm?.feature?.depth === 7 || a.pm?.feature?.reverse) bad.push('an Extrude took the Extrude Cut\'s settings');
      a.cancelPM(); await done();
      // (an expression, an end that needs a face: not kept)
      const k2 = TM.settingsOf({ ...M.createFeature(M.newDoc(), 'extrude', {}), depth: 'W / 2', end: 'upToSurface', end2: 'upToNext' });
      if ('depth' in k2 || 'end' in k2 || k2.end2 !== 'upToNext') bad.push(`an expression or an Up To Surface kept: ${JSON.stringify(k2)}`);
      // (off in Settings: nothing recalled)
      a.ui.showSettings('general'); await wait(80);
      const box = document.querySelector('[data-remember-tools] input');
      if (!box) bad.push('no setting for it');
      else { box.checked = false; box.dispatchEvent(new Event('change')); }
      if (Object.keys(a.toolMemory.recall('extrude', 'cut')).length) bad.push('turned off, it still gave settings');
      closeModals();
    } catch (e) { bad.push(e.message); } finally { a.ui.prefs = JSON.parse(keep); a.ui.savePrefs(); closeModals(); }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'an Extrude Cut started as the last (Blind 7, reversed) on its own sketch; an Extrude its own; expressions and picked ends not kept; off: none' };
  },

  // A flange added next to one made before (GitHub issue 29): the corner between them made as for two flanges made
  // together (corner to corner, mitred, overlapped; at 90° and leaning out at 45°), in either order; older parts as
  // they were; a flange folded down left alone
  async 'sheet-flange-meets-earlier'() {
    const S = await import('/js/sketchmodel.js'), { KernelClient } = await import('/js/kernelclient.js');
    const k = new KernelClient({ threads: 1 }), bad = [];
    await k.ready;
    const mk = (flanges, after) => {
      const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'top' } });
      const p = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map((q) => S.addPoint(sk, ...q)); p.forEach((id, i) => S.addLine(sk, id, p[(i + 1) % 4]));
      doc.features.push(sk, M.createFeature(doc, 'smBase', { sketch: sk.id, thickness: 2, radius: 2, kFactor: 0.44 }));
      for (const f of flanges) doc.features.push(M.createFeature(doc, 'smFlange', { length: 20, angle: 90, lengthRef: 'outer', position: 'inside', ...f }));
      after?.(doc);
      return doc;
    };
    const vol = (b) => { const V = b.vertices, I = b.triangles; let s = 0; for (let i = 0; i < I.length; i += 3) { const a = I[i] * 3, c = I[i + 1] * 3, d = I[i + 2] * 3; s += V[a] * (V[c + 1] * V[d + 2] - V[c + 2] * V[d + 1]) - V[a + 1] * (V[c] * V[d + 2] - V[c + 2] * V[d]) + V[a + 2] * (V[c] * V[d + 1] - V[c + 1] * V[d]); } return s / 6; };
    const build = async (fl, after) => { const r = await k.rebuild(mk(fl, after)); return { v: r.body ? vol(r.body) : NaN, err: r.errors.map((e) => e[1]).join('; '), corners: Object.values(r.notes || {}).join(',') }; };
    const E = [{ p: [0, 2, 30] }, { p: [50, 2, 0] }, { p: [0, 2, -30] }, { p: [-50, 2, 0] }];
    try {
      for (const corner of ['butt', 'square', 'closed']) for (const angle of [90, 45]) {
        const same = await build([{ edges: E.slice(0, 2), corner, angle }]);
        const sep = await build([{ edges: [E[0]], angle }, { edges: [E[1]], corner, angle }]);
        const rev = await build([{ edges: [E[1]], angle }, { edges: [E[0]], corner, angle }]);
        // (an overlap: the flange made first covers the other's end, as the first picked does in one feature)
        const sameRev = await build([{ edges: [E[1], E[0]], corner, angle }]);
        if (same.err || sep.err || rev.err) bad.push(`${corner} ${angle}°: ${same.err} ${sep.err} ${rev.err}`);
        else if (Math.abs(same.v - sep.v) > 0.05 || Math.abs(sameRev.v - rev.v) > 0.05 || !/1 corner/.test(sep.corners)) bad.push(`${corner} ${angle}°: one feature ${same.v.toFixed(2)}, one after the other ${sep.v.toFixed(2)}; the other way round ${sameRev.v.toFixed(2)} / ${rev.v.toFixed(2)} (${sep.corners})`);
      }
      // (a box, four flanges one after another, mitred: as the four together)
      const box4 = await build([{ edges: E, corner: 'butt' }]), seq4 = await build(E.map((e) => ({ edges: [e], corner: 'butt' })));
      if (Math.abs(box4.v - seq4.v) > 0.05) bad.push(`four flanges one at a time ${seq4.v.toFixed(2)}, together ${box4.v.toFixed(2)}`);
      // (an older part: its flange as it was, the earlier flange not cut back)
      const old = await build([{ edges: [E[0]] }, { edges: [E[1]], corner: 'butt' }], (d) => { delete d.features.at(-1).meetFlanges; });
      const open = await build([{ edges: [E[0]], corner: 'open' }, { edges: [E[1]], corner: 'open' }]);
      if (Math.abs(old.v - open.v) > 0.05 || old.corners) bad.push(`an older part changed: ${old.v.toFixed(2)} (open ${open.v.toFixed(2)}) ${old.corners}`);
      // (a flange folded down next to one folded up: not joined)
      const down = await build([{ edges: [E[0]], corner: 'butt' }, { edges: [{ p: [50, 0, 0] }], corner: 'butt' }]);
      if (down.err || down.corners) bad.push(`a flange folded down was joined: ${down.err} ${down.corners}`);
    } catch (e) { bad.push(e.message); } finally { k.terminate?.(); }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'corner to corner, mitred and overlapped corners (90° and 45°) as for flanges made together, in either order; a box one flange at a time; older parts and a flange folded down as before' };
  },

  // The assembly's layout (GitHub issue 21) and its planes in a part edited in context (GitHub issue 27): a layout
  // sketch made on the assembly's Top Plane, drawn in the assembly; a part (moved and turned) edited in context gets the
  // assembly's planes (hidden) and the layout's sketch where they are from it, kept up to date when it moves
  async 'assembly-layout-sketch'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), AS = await import('/js/assembly.js'), bad = [];
    try {
      const p = M.newDoc(); p.name = 'Block';
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'front' } });
      const pts = [[0, 0], [40, 0], [40, 20], [0, 20]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 }));
      a.newAssembly(); await wait(400); closeModals();
      const asm = a.drawing, asmTab = () => a.tabs.findIndex((t) => t.drawing === asm);
      await asm.addComponent(asm.addPart(p, null, null));
      const c1 = asm.doc.components[0];
      Object.assign(c1, { pos: [100, 0, 0], rot: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }); // (turned 90° about the up axis)
      asm.updateGeometry(); asm.flushGeometry?.();
      // (the layout, on the assembly's Top Plane)
      asm.pickRef({ ...AS.originRef('top'), gi: 'plane:top' });
      const L = await asm.newLayoutSketch();
      if (!L?.layout || !L.envelope || !L.fixed) bad.push(`the layout component: ${JSON.stringify(L)}`);
      if (!(await until(() => a.mode === 'sketch', 5000, 50))) bad.push(`no sketch started on the Top Plane (${a.mode})`);
      else {
        const f = a.sketcher.f;
        if (f.plane?.ref !== 'top') bad.push(`the layout sketch is on ${JSON.stringify(f.plane)}`);
        const q = [[-30, -30], [30, -30], [30, 30], [-30, 30]].map(([x, y]) => S.addPoint(f, x, y)); q.forEach((id, i) => S.addLine(f, id, q[(i + 1) % 4]));
        a.exitSketch(true); await until(() => !a.kernel.pending, 30000, 50);
      }
      await a.activateTab(asmTab());
      if (!(await until(() => asm._layoutLines?.userData.layout === 1, 10000, 50))) bad.push('the layout sketch is not drawn in the assembly');
      if (asm.items().some((x) => x.id === L?.id)) bad.push('the layout is among the components counted (BOM, mass)');
      // (the block edited in context: the assembly's planes and the layout sketch where they are from it)
      await asm.editInContext(c1.id, []);
      await until(() => !a.kernel.pending, 30000, 50);
      const top = a.doc.features.find((f) => f.context?.ref === 'asm:top'), lay = a.doc.features.find((f) => f.context?.ref?.startsWith('layout:'));
      const near = (x, y) => x && x.every((v, i) => Math.abs(v - y[i]) < 1e-6);
      if (!top || top.visible !== false || !near(top.fixedFrame?.o, [0, 0, -100]) || !near(top.fixedFrame?.n, [0, 1, 0])) bad.push(`the assembly's Top Plane in the part: ${JSON.stringify(top?.fixedFrame)} visible ${top?.visible}`);
      if (!lay || !near(lay.plane?.frame?.o, [0, 0, -100]) || (lay.curves || []).length !== 4) bad.push(`the layout sketch in the part: ${JSON.stringify(lay?.plane)} ${lay?.curves?.length}`);
      if (a.result.errors.size) bad.push(`the part: ${[...a.result.errors.values()]}`);
      // (moved in the assembly: brought up to date when the part comes to the front)
      const partTab = a.tabIndex;
      await a.activateTab(asmTab());
      c1.pos = [120, 0, 0];
      await a.activateTab(partTab);
      if (!(await until(() => near(a.doc.features.find((f) => f.context?.ref?.startsWith('layout:'))?.plane?.frame?.o, [0, 0, -120]), 10000, 50))) bad.push('the layout sketch did not follow the part moved');
    } catch (e) { bad.push(e.message); } finally { closeModals(); }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: "a layout sketch on the assembly's Top Plane, drawn in the assembly, out of the components counted; a part edited in context took the assembly's planes (hidden) and the sketch where they are from it, and followed it moved" };
  },

  // gear and rack-pinion mates, through the assembly solver: gear A (R10) turned 30° turns gear B (R20) −15°,
  // the rack slides 2π·10 · 30/360 = 5.236 mm; then 200° more in four steps (turns past half a turn add up)
  async 'gear-rack-mates'() {
    const A = await import('/js/assembly.js');
    const THREE = await import('three');
    const ax = (p, d, r) => ({ kind: 'axis', p, d, r });
    const pl = (p, n) => ({ kind: 'plane', p, n });
    const comp = (id, fixed = false, pos = [0, 0, 0]) => ({ id, part: 'p', name: id, pos, rot: [0, 0, 0, 1], fixed });
    const doc = {
      components: [comp('base', true), comp('ga'), comp('gb', false, [30, 0, 0]), comp('rack', false, [0, -10, 0])],
      mates: [
        { id: 'm1', type: 'concentric', a: { comp: 'base', ...ax([0, 0, 0], [0, 0, 1]) }, b: { comp: 'ga', ...ax([0, 0, 0], [0, 0, 1], 10) } },
        { id: 'm2', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'ga', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm3', type: 'concentric', a: { comp: 'base', ...ax([30, 0, 0], [0, 0, 1]) }, b: { comp: 'gb', ...ax([0, 0, 0], [0, 0, 1], 20) } },
        { id: 'm4', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'gb', ...pl([0, 0, 0], [0, 0, 1]) } },
        // the rack: on the base plane, against a wall (y), free to slide along x
        { id: 'm5', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'rack', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm6', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, -10, 0], [0, 1, 0]) }, b: { comp: 'rack', ...pl([0, 0, 0], [0, 1, 0]) } },
      ],
    };
    const byId = (id) => doc.components.find((c) => c.id === id);
    const poseOf = (id) => { const c = byId(id); return { p: c.pos.slice(), q: new THREE.Quaternion(...c.rot) }; };
    const worldRef = (r) => { const ps = poseOf(r.comp); const v = (x) => new THREE.Vector3(...x).applyQuaternion(ps.q).toArray(); return { kind: r.kind, p: v(r.p).map((x, i) => x + ps.p[i]), n: r.n && v(r.n), d: r.d && v(r.d), r: r.r }; };
    const gear = { id: 'g', type: 'gear', side: 1, value: 0.5, a: doc.mates[0].b, b: doc.mates[2].b };
    const rack = { id: 'r', type: 'rack', side: 1, value: 2 * Math.PI * 10, a: doc.mates[0].b, b: { comp: 'rack', ...ax([0, 0, 0], [1, 0, 0]) } };
    gear.ref = A.mechRef(gear, poseOf, worldRef);
    rack.ref = A.mechRef(rack, poseOf, worldRef);
    doc.mates.push(gear, rack);
    let r0 = A.solveAssembly(doc);
    const turnA = (deg) => { const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (deg * Math.PI) / 180).multiply(new THREE.Quaternion(...byId('ga').rot)); byId('ga').rot = [q.x, q.y, q.z, q.w]; };
    const angleOf = (id) => { const q = byId(id).rot; return (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI; };
    turnA(30);
    const r1 = A.solveAssembly(doc, { pinned: new Set(['ga']) });
    const b1 = angleOf('gb'), x1 = byId('rack').pos[0];
    // (in steps, as a drag turns it: one jump of more than half a turn can't be told from a turn the other way)
    let r2 = null;
    for (let k = 0; k < 4; k++) { turnA(50); r2 = A.solveAssembly(doc, { pinned: new Set(['ga']) }); if (!r2.ok) break; }
    // (B has now turned −115° in all; the rack has slid 2π·10·230/360)
    const b2 = angleOf('gb'), x2 = byId('rack').pos[0];
    const ok = r0.ok && r1.ok && r2.ok && Math.abs(b1 + 15) < 1e-4 && Math.abs(x1 - (2 * Math.PI * 10 * 30) / 360) < 1e-4 && Math.abs(b2 + 115) < 1e-3 && Math.abs(x2 - (2 * Math.PI * 10 * 230) / 360) < 1e-3;
    return ok ? { ok: true, detail: `A +30° → B ${r6(b1)}°, rack ${r6(x1)} mm; +200° more → B ${r6(b2)}°, rack ${r6(x2)} mm` } : { ok: false, detail: `ok ${r0.ok}/${r1.ok}/${r2.ok}; B ${b1}, rack ${x1}; then B ${b2}, rack ${x2}` };
  },

  // width, symmetric, limit and screw mates, through the assembly solver
  async 'assembly-width-symmetric-limit-screw'() {
    const A = await import('/js/assembly.js');
    const THREE = await import('three');
    const ax = (p, d, r) => ({ kind: 'axis', p, d, r });
    const pl = (p, n) => ({ kind: 'plane', p, n });
    const pt = (p) => ({ kind: 'point', p });
    const comp = (id, fixed = false, pos = [0, 0, 0]) => ({ id, part: 'p', name: id, pos, rot: [0, 0, 0, 1], fixed });
    const out = [];
    // (width: a 6 mm block between the faces of a 20 mm slot, x ±10: centred)
    {
      const doc = { components: [comp('base', true), comp('w', false, [5, 0, 0])], mates: [
        { id: 'm', type: 'width', align: -1, a: { comp: 'base', ...pl([-10, 0, 0], [-1, 0, 0]) }, a2: { comp: 'base', ...pl([10, 0, 0], [1, 0, 0]) }, b: { comp: 'w', ...pl([-3, 0, 0], [-1, 0, 0]) }, b2: { comp: 'w', ...pl([3, 0, 0], [1, 0, 0]) } }] };
      const r = A.solveAssembly(doc), x = doc.components[1].pos[0];
      out.push({ name: 'width', ok: r.ok && Math.abs(x) < 1e-6, x });
    }
    // (symmetric: a point mirrored about the plane x = 0)
    {
      const doc = { components: [comp('base', true), comp('s1', true, [7, 1, 2]), comp('s2', false, [0, 0, 0])], mates: [
        { id: 'm', type: 'symmetric', align: 1, a: { comp: 's1', ...pt([0, 0, 0]) }, b: { comp: 's2', ...pt([0, 0, 0]) }, s: { comp: 'base', ...pl([0, 0, 0], [1, 0, 0]) } }] };
      const r = A.solveAssembly(doc), p = doc.components[2].pos;
      out.push({ name: 'symmetric points', ok: r.ok && Math.hypot(p[0] + 7, p[1] - 1, p[2] - 2) < 1e-6, p });
      // (planes: a face mirrored, facing the other way)
      const d2 = { components: [comp('base', true), comp('f1', true, [0, 0, 0]), comp('f2', false, [1, 2, 3])], mates: [
        { id: 'm', type: 'symmetric', align: 1, a: { comp: 'f1', ...pl([4, 0, 0], [1, 0, 0]) }, b: { comp: 'f2', ...pl([0, 0, 0], [-1, 0, 0]) }, s: { comp: 'base', ...pl([0, 0, 0], [1, 0, 0]) } }] };
      const r2 = A.solveAssembly(d2), x2 = d2.components[2].pos[0];
      out.push({ name: 'symmetric faces', ok: r2.ok && Math.abs(x2 + 4) < 1e-6, x: x2 });
    }
    // (a distance limited to 2 to 8: left alone inside, brought back to the nearer limit outside)
    for (const [z0, want] of [[5, 5], [12, 8], [-3, 2]]) {
      const doc = { components: [comp('base', true), comp('L', false, [0, 0, z0])], mates: [
        { id: 'm', type: 'distance', align: 1, side: 1, value: 5, limit: true, min: 2, max: 8, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'L', ...pl([0, 0, 0], [0, 0, 1]) } }] };
      const r = A.solveAssembly(doc), z = doc.components[1].pos[2];
      out.push({ name: `limit from ${z0}`, ok: r.ok && Math.abs(z - want) < 1e-9, z });
    }
    // (an angle limited to 0 to 30°: a face turned 50° comes back to 30)
    {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (50 * Math.PI) / 180);
      const doc = { components: [comp('base', true), { ...comp('T'), rot: [q.x, q.y, q.z, q.w] }], mates: [
        { id: 'm', type: 'angle', value: 10, limit: true, min: 0, max: 30, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'T', ...pl([0, 0, 0], [0, 0, 1]) } }] };
      const r = A.solveAssembly(doc), qq = new THREE.Quaternion(...doc.components[1].rot), n = new THREE.Vector3(0, 0, 1).applyQuaternion(qq), ang = (Math.acos(Math.min(1, n.z)) * 180) / Math.PI;
      out.push({ name: 'angle limit', ok: r.ok && Math.abs(ang - 30) < 1e-4, ang });
    }
    // (a screw: the rod turned a quarter, the nut kept from turning, advances a quarter of the 2 mm pitch)
    {
      const doc = { components: [comp('base', true), comp('rod'), comp('nut', false, [0, 0, 5])], mates: [
        { id: 'm1', type: 'concentric', a: { comp: 'base', ...ax([0, 0, 0], [0, 0, 1]) }, b: { comp: 'rod', ...ax([0, 0, 0], [0, 0, 1], 5) } },
        { id: 'm2', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'rod', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm3', type: 'parallel', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [1, 0, 0]) }, b: { comp: 'nut', ...pl([0, 0, 0], [1, 0, 0]) } },
      ] };
      const byId = (id) => doc.components.find((c) => c.id === id);
      const poseOf = (id) => { const c = byId(id); return { p: c.pos.slice(), q: new THREE.Quaternion(...c.rot) }; };
      const worldRef = (r) => { const ps = poseOf(r.comp); const v = (x) => new THREE.Vector3(...x).applyQuaternion(ps.q).toArray(); return { kind: r.kind, p: v(r.p).map((x, i) => x + ps.p[i]), n: r.n && v(r.n), d: r.d && v(r.d), r: r.r }; };
      const screw = { id: 's', type: 'screw', side: 1, value: 2, a: { comp: 'rod', ...ax([0, 0, 0], [0, 0, 1], 5) }, b: { comp: 'nut', ...ax([0, 0, 0], [0, 0, 1], 5) } };
      screw.ref = A.mechRef(screw, poseOf, worldRef);doc.mates.push(screw);
      const r0 = A.solveAssembly(doc), z0 = byId('nut').pos[2];
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2).multiply(new THREE.Quaternion(...byId('rod').rot)); byId('rod').rot = [q.x, q.y, q.z, q.w];
      const r1 = A.solveAssembly(doc, { pinned: new Set(['rod']) }), dz = byId('nut').pos[2] - z0;
      out.push({ name: 'screw', ok: r0.ok && r1.ok && Math.abs(Math.abs(dz) - 0.5) < 1e-6, dz });
    }
    // (a slot: a pin, axis along Z, 0 from a straight edge 40 long along X; left alone inside, held at an end outside)
    for (const [x0, want] of [[15, 15], [55, 40], [-8, 0]]) {
      const doc = { components: [comp('base', true), comp('pin', false, [x0, 3, 0])], mates: [
        { id: 'm', type: 'slot', value: 0, a: { comp: 'pin', ...ax([0, 0, 0], [0, 0, 1], 2) }, b: { comp: 'base', kind: 'axis', p: [0, 0, 0], d: [1, 0, 0], len: 40 } }] };
      const r = A.solveAssembly(doc), p = doc.components[1].pos;
      out.push({ name: `slot from ${x0}`, ok: r.ok && Math.abs(p[0] - want) < 1e-9 && Math.abs(p[1]) < 1e-9, p });
    }
    // (a path: a point kept on a quarter circle of radius 20, its polyline 64 pieces)
    {
      const pts = Array.from({ length: 65 }, (_, i) => { const t = (i / 64) * Math.PI / 2; return [20 * Math.cos(t), 20 * Math.sin(t), 0]; });
      const doc = { components: [comp('base', true), comp('f', false, [18, 9, 4])], mates: [
        { id: 'm', type: 'path', a: { comp: 'f', ...pt([0, 0, 0]) }, b: { comp: 'base', kind: 'point', p: pts[32], pts } }] };
      const r = A.solveAssembly(doc), p = doc.components[1].pos, rr = Math.hypot(p[0], p[1]);
      out.push({ name: 'path', ok: r.ok && Math.abs(p[2]) < 1e-9 && Math.abs(rr - 20) < 20 * (1 - Math.cos(Math.PI / 256)) + 1e-9, p });
    }
    // (a cam: an eccentric disc R30 about (5, 0); a roller R6, its axis along Z, kept on the line x = 0 by a slot; the
    // cam mate puts it 6 from the disc: y = √(36² − 5²))
    {
      const pts = Array.from({ length: 513 }, (_, i) => { const t = (i / 512) * 2 * Math.PI; return [5 + 30 * Math.cos(t), 30 * Math.sin(t), 0]; });
      const doc = { components: [comp('base', true), comp('f', false, [0.5, 40, 0])], mates: [
        { id: 's', type: 'slot', value: 0, a: { comp: 'f', ...ax([0, 0, 0], [0, 0, 1], 6) }, b: { comp: 'base', kind: 'axis', p: [0, 0, 0], d: [0, 1, 0], len: 100 } },
        { id: 'c', type: 'cam', value: 6, a: { comp: 'base', kind: 'point', p: pts[0], pts }, b: { comp: 'f', ...ax([0, 0, 0], [0, 0, 1], 6) } }] };
      const r = A.solveAssembly(doc), p = doc.components[1].pos, want = Math.sqrt(36 * 36 - 25);
      out.push({ name: 'cam', ok: r.ok && Math.abs(p[0]) < 1e-9 && Math.abs(p[1] - want) < 30 * (1 - Math.cos(Math.PI / 512)) + 1e-6, p, want });
      const ch = A.mateChoices({ kind: 'axis', p: [0, 0, 0], d: [0, 0, 1], r: 6 }, { kind: 'point', p: pts[0], pts });
      out.push({ name: 'cam offered for a roller and a curved edge', ok: ch.includes('cam') });
    }
    const ok = out.every((x) => x.ok);
    return ok ? { ok: true, detail: out.map((x) => `${x.name} ✓`).join(', ') } : { ok: false, detail: out };
  },

  // component patterns: linear, circular and mirror copies placed from their seed, following it, and dropped (with
  // their mates) when the count goes down
  async 'assembly-component-patterns'() {
    const A = await import('/js/assembly.js'), THREE = await import('three');
    const qz = (deg) => { const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (deg * Math.PI) / 180); return [q.x, q.y, q.z, q.w]; };
    const near = (a, b, tol = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) < tol);
    const sameRot = (a, b) => Math.abs(Math.abs(a.reduce((s, x, i) => s + x * b[i], 0)) - 1) < 1e-9;
    let n = 0; const id = (b) => b + ++n;
    const out = [];
    {
      const doc = { components: [{ id: 's', part: 'p', name: 'S', pos: [1, 2, 3], rot: qz(20), fixed: false }], mates: [], compPatterns: [{ id: 'L', name: 'L', kind: 'linear', seeds: ['s'], dir: [1, 0, 0], dist: 10, count: 3 }] };
      A.applyCompPatterns(doc, id);
      const cs = doc.components.filter((c) => c.patternOf === 'L').sort((a, b) => a.k - b.k);
      out.push({ name: 'linear', ok: cs.length === 2 && near(cs[0].pos, [11, 2, 3]) && near(cs[1].pos, [21, 2, 3]) && cs.every((c) => sameRot(c.rot, qz(20)) && c.fixed) });
      doc.components[0].pos = [1, 5, 3]; A.applyCompPatterns(doc, id);
      out.push({ name: 'follows its seed', ok: near(doc.components.find((c) => c.patternOf && c.k === 1).pos, [21, 5, 3]) });
      doc.mates.push({ id: 'm', type: 'coincident', a: { comp: 's', kind: 'point', p: [0, 0, 0] }, b: { comp: cs[1].id, kind: 'point', p: [0, 0, 0] } });
      doc.compPatterns[0].count = 2; A.applyCompPatterns(doc, id);
      out.push({ name: 'fewer copies, their mates gone', ok: doc.components.filter((c) => c.patternOf).length === 1 && !doc.mates.length });
    }
    {
      const doc = { components: [{ id: 's', part: 'p', name: 'S', pos: [10, 0, 0], rot: [0, 0, 0, 1] }], mates: [], compPatterns: [{ id: 'C', name: 'C', kind: 'circular', seeds: ['s'], axis: { p: [0, 0, 0], d: [0, 0, 1] }, angle: 360, count: 4 }] };
      A.applyCompPatterns(doc, id);
      const cs = doc.components.filter((c) => c.patternOf).sort((a, b) => a.k - b.k);
      out.push({ name: 'circular', ok: cs.length === 3 && near(cs[0].pos, [0, 10, 0], 1e-6) && near(cs[1].pos, [-10, 0, 0], 1e-6) && sameRot(cs[0].rot, qz(90)) && sameRot(cs[2].rot, qz(270)) });
    }
    {
      const doc = { components: [{ id: 's', part: 'p', name: 'S', pos: [5, 1, 1], rot: qz(30) }], mates: [], compPatterns: [{ id: 'M', name: 'M', kind: 'mirror', seeds: ['s'], plane: { p: [0, 0, 0], n: [1, 0, 0] } }] };
      A.applyCompPatterns(doc, id);
      const c = doc.components.find((x) => x.patternOf);
      out.push({ name: 'mirror', ok: !!c && near(c.pos, [-5, 1, 1]) && sameRot(c.rot, qz(-30)) });
    }
    const ok = out.every((x) => x.ok);
    return ok ? { ok: true, detail: out.map((x) => x.name + ' ✓').join(', ') } : { ok: false, detail: out };
  },

  // the Component Pattern command in an assembly: three copies made, shown in the tree, deleted again
  async 'assembly-component-pattern-command'() {
    const made = await UI['assembly-two-components']();
    if (!made.ok) return { ok: false, detail: 'the assembly: ' + made.detail };
    const a = window.app, ed = a.drawing, c = ed.doc.components[1];
    ed.sel = { kind: 'comp', id: c.id };
    const keep = a.ui.promptFields;
    a.ui.promptFields = async () => ({ dir: 'x', dist: '40', count: '4', dir2: 'none', dist2: '0', count2: '1' });
    try { await ed.startCompPattern('linear'); } finally { a.ui.promptFields = keep; }
    const copies = ed.doc.components.filter((x) => x.patternOf);
    const x0 = c.pos[0], xs = copies.map((x) => x.pos[0] - x0).sort((p, q) => p - q);
    const inTree = [...document.querySelectorAll('#tree .tl')].some((n) => /^Pattern1$/.test(n.textContent));
    if (copies.length !== 3 || xs.some((x, i) => Math.abs(x - 40 * (i + 1)) > 1e-6) || !inTree) return { ok: false, detail: `copies ${copies.length} at ${xs}, in the tree ${inTree}` };
    ed.deleteCompPattern(ed.doc.compPatterns[0].id);
    if (ed.doc.components.some((x) => x.patternOf)) return { ok: false, detail: 'copies left after deleting the pattern' };
    return { ok: true, detail: `3 copies 40, 80, 120 mm along X, in the tree; deleted with the pattern` };
  },

  // Assembly tree and Edit Part: a part expands to its features; Edit Part is first on its menu; a part can take its
  // shape from another (cross reference) but not from one that takes its shape from it, nor from another instance of
  // itself (a circular reference): refused with a warning, nothing added
  async 'assembly-edit-part-circular'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), bad = [];
    const box = (name, w) => { const d = M.newDoc(); d.name = name; const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); const P = [[-w / 2, -w / 2], [w / 2, -w / 2], [w / 2, w / 2], [-w / 2, w / 2]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4])); d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: w })); return d; };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, asmTab = a.tabs[a.tabIndex], pa = asm.addPart(box('Lid', 20), null, null), pb = asm.addPart(box('Base', 10), null, null);
    await asm.addComponent(pa); await asm.addComponent(pb); await asm.addComponent(pb);
    const [ca, cb, cb2] = asm.doc.components, PA = asm.part(ca.part), PB = asm.part(cb.part);
    asm.doc.uid ||= 'asm-test';
    // (the lid already takes its shape from the base: a context feature of it, as Edit in Context makes)
    const ctx = M.createFeature(PA.doc, 'import', { format: 'step', fileName: 'Base.step', data: '', context: { comp: cb.id, host: ca.id, asm: asm.doc.uid } });
    ctx.name = 'Context: Base'; PA.doc.features.push(ctx);
    if (asm.circularVia(PA.id, cb)) bad.push('the lid refused the base, which does not depend on it');
    if (!asm.circularVia(PB.id, ca)) bad.push('the base was let take the lid, which depends on it');
    if (!asm.circularVia(PB.id, cb2)) bad.push('the base was let take another instance of itself');
    // the tree: the lid expands to its features
    asm._openSubs = new Set([ca.id]); asm.renderTree(); await wait(30);
    const labels = [...document.querySelectorAll('#tree .tl')].map((n) => n.textContent);
    if (!['Sketch1', 'Extrude1', 'Context: Base'].every((x) => labels.includes(x)) && !(labels.includes('Extrude1') && labels.includes('Context: Base'))) bad.push(`the lid's features not under it: ${labels.join(', ')}`);
    if (asm.compMenu(ca)[0]?.label !== 'Edit Part') bad.push(`its menu starts ${asm.compMenu(ca)[0]?.label}`);
    if (asm.compMenu(asm.doc.components[1]).every((x) => x?.label !== 'Edit Part')) bad.push('no Edit Part for the base');
    // the base in context of the lid: refused, with a warning; no context feature added to the base
    const n0 = PB.doc.features.length;
    await asm.editInContext(cb.id, [ca.id, cb2.id]); await wait(150);
    const warn = document.querySelector('[data-circular-refused]');
    if (!warn || !/circular reference/.test(warn.textContent) || !/Lid already takes its shape from Base/.test(warn.textContent)) bad.push(`warning: ${warn?.textContent || 'none'}`);
    closeModals();
    const baseDoc = a.doc?.name === 'Base' ? a.doc : PB.doc;
    if (baseDoc.features.some((f) => f.type === 'import' && f.context) || PB.doc.features.length !== n0) bad.push('a context feature was added to the base');
    if (a.tabs.includes(asmTab)) await a.activateTab(a.tabs.indexOf(asmTab));
    return { ok: !bad.length, detail: bad.length ? bad.join('; ') : 'the lid (taking the base) expands to its features; Edit Part first on the menu; the base refused the lid and another instance of itself, with a warning, nothing added' };
  },

  // Fasten All Holes: two plates stacked, four lined-up Ø9 holes: four M8 bolts, each with two washers and a nut, as
  // long as the stack; done again, nothing more
  async 'assembly-edit-in-context'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), THREE = await import('three');
    const box = (name, w) => { const d = M.newDoc(); d.name = name; const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); const P = [[-w / 2, -w / 2], [w / 2, -w / 2], [w / 2, w / 2], [-w / 2, w / 2]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4])); d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: w })); return d; };
    // (another assembly open first, its components with the same ids: the context follows its own assembly)
    a.newAssembly(); await wait(300); closeModals();
    const other = a.drawing, po = other.addPart(box('Other', 15), null, null);
    await other.addComponent(po); await other.addComponent(po);
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, pa = asm.addPart(box('Lid', 20), null, null), pb = asm.addPart(box('Base', 10), null, null);
    await asm.addComponent(pa); await asm.addComponent(pb);
    const [ca, cb] = asm.doc.components;
    // (the lid at (0, 0, 0) turned 90° about Z; the base at (40, 0, 0): from the lid it is 40 along −Y)
    const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    ca.pos = [0, 0, 0]; ca.rot = [qz.x, qz.y, qz.z, qz.w]; ca.fixed = true; cb.pos = [40, 0, 0]; cb.rot = [0, 0, 0, 1]; cb.fixed = true;
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const r = await asm.editInContext(ca.id, [cb.id]);
    // (the part rebuilt here before it is measured: the kernel measures what it built last, which on a busy run can be
    // another model, e.g. the assembly's parts being loaded)
    await wait(300); await until(() => !a.kernel.pending, 30000); await a.rebuild();
    const doc = a.doc, ctx = doc.features.find((f) => f.type === 'import' && f.context);
    if (!r || !ctx || ctx.context.comp !== cb.id) return { ok: false, detail: 'No context feature in the part', r };
    const bodies = a.result.bodies || [], cb2 = bodies.find((b) => b.id.startsWith(ctx.id));
    if (bodies.length !== 2 || !cb2 || !a.isBodyTransparent(cb2.id)) return { ok: false, detail: 'The part should show its own body and a transparent context body', bodies: bodies.map((b) => b.id) };
    // (where the base is from the lid: its centre at (0, −40, 5))
    const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: cb2.id }] }), v = m.items[0].volume;
    const near = await a.kernel.request('measure', { refs: [{ kind: 'vertex', p: [0, -40, 5] }, { kind: 'body', id: cb2.id }] });
    if (Math.abs(v - 1000) > 1e-6 || near.distance > 1e-9) return { ok: false, detail: 'The context body is not the base where it is', v, d: near.distance };
    // (left out where the part is used: the assembly's mesh of it, an export)
    const pm = await a.kernel.request('partMesh', { doc: JSON.stringify(doc), withVolume: true });
    if (Math.abs(pm.body.volume - 8000) > 1e-6) return { ok: false, detail: `The context body went into the part as the assembly sees it (volume ${pm.body.volume}, ${Object.keys(pm.body).join(' ')})` };
    // (the base moved 20 further in the assembly: back in the part, its context body follows)
    const partTab = a.tabIndex, asmTab = a.tabs.findIndex((t) => t.drawing === asm), sig0 = ctx.context.sig;
    await a.activateTab(asmTab); cb.pos = [60, 0, 0]; asm.solve?.(); await wait(100);
    await a.activateTab(partTab);
    await until(() => a.doc.features.find((f) => f.id === ctx.id)?.context.sig !== sig0, 30000);
    // (until the part, rebuilt, has the base where it moved to)
    const movedTo = async () => { await until(() => !a.kernel.pending, 30000); await a.rebuild(); return a.kernel.request('measure', { refs: [{ kind: 'vertex', p: [0, -60, 5] }, { kind: 'body', id: cb2.id }] }); };
    let moved = await movedTo();
    for (let i = 0; i < 20 && !(moved.distance <= 1e-9); i++) { await wait(250); moved = await movedTo(); }
    if (moved.distance > 1e-9) return { ok: false, detail: 'The context did not follow the base', d: moved.distance };
    return { ok: true, detail: 'the base came into the lid as a transparent context body where it is (turned with the lid), is left out of the part as the assembly builds it, and follows the base when it moves' };
  },

  async 'collect-files-and-revisions'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), {platform} = await import('/js/platform.js'), R = await import('/js/revisions.js');
    // (revision letters)
    const seq = ['', 'A', 'B', 'Z', 'AZ', 'ZZ', '3', 'R7'].map(R.nextRev).join(' ');
    if (seq !== 'A B C AA BA AAA 4 R8') return { ok: false, detail: 'Revision letters: ' + seq };
    const box = (name, w) => { const d = M.newDoc(); d.name = name; const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); const P = [[0, 0], [w, 0], [w, w], [0, w]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4])); d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: w })); return d; };
    // (a part's revisions: A then B, each keeping the part as it was)
    const pd = box('Bracket', 10);
    R.newRevision(pd, { desc: 'Initial release' }); pd.features[1].depth = 12; const e = R.newRevision(pd, { desc: 'Thicker' });
    const snapA = JSON.parse(pd.revisionLog[0].snapshot);
    if (e.rev !== 'B' || snapA.features[1].depth !== 10 || pd.customProps.find((p) => p.name === 'Revision').value !== 'B' || snapA.revisionLog) return { ok: false, detail: 'Revisions are not kept as they should be' };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, p1 = asm.addPart(box('Base', 20), null, null), p2 = asm.addPart(box('Pin', 5), null, null);
    await asm.addComponent(p1); await asm.addComponent(p2); await asm.addComponent(p2);
    const files = [], keep = platform.saveInto;
    platform.saveInto = async (folder, name, bytes) => { files.push({ name, text: new TextDecoder().decode(bytes) }); return `${folder}/${name}`; };
    let out; try { out = await asm.collectFiles({ prefix: 'P1-', suffix: '', folder: 'C:/pack' }); } finally { platform.saveInto = keep; }
    const names = files.map((f) => f.name).sort().join(', ');
    if (!out || !/^P1-Assembly\d+\.rasm, P1-Base\.rcad, P1-Pin\.rcad$/.test(names)) return { ok: false, detail: 'Files: ' + names };
    const top = JSON.parse(files.at(-1).text);
    if (top.parts.length !== 2 || !top.parts.every((p) => p.path.startsWith('C:/pack/P1-') && p.doc)) return { ok: false, detail: 'The copied assembly does not use the copied files' };
    if (asm.doc.parts.some((p) => p.path)) return { ok: false, detail: 'Collect Files changed the open assembly' };
    return { ok: true, detail: `revision letters A, B … AA; a part's revisions keep it as it was; Collect Files wrote ${files.length} files (${names}), the copy using them, the open assembly left as it was` };
  },

  async 'number-parts-and-where-used'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const box = (name, pn) => { const d = M.newDoc(); d.name = name; if (pn) d.customProps = [{ name: 'Part Number', value: pn }]; const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); S.addCircle(sk, 'O', 5); d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 4 })); return d; };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, p1 = asm.addPart(box('Base'), null, null), p2 = asm.addPart(box('Pin', 'KEEP-1'), null, null), p3 = asm.addPart(box('Cap'), null, null);
    await asm.addComponent(p1); await asm.addComponent(p2); await asm.addComponent(p3);
    const n = asm.numberParts({ prefix: 'RC-', start: 10, step: 10, digits: 3 });
    const pn = (id) => asm.part(id).doc.customProps.find((x) => x.name === 'Part Number')?.value;
    if (n !== 2 || pn(p1) !== 'RC-010' || pn(p2) !== 'KEEP-1' || pn(p3) !== 'RC-020') return { ok: false, detail: `numbered ${n}: ${pn(p1)} ${pn(p2)} ${pn(p3)}` };
    const n2 = asm.numberParts({ prefix: 'X', start: 1, digits: 2, all: true });
    if (n2 !== 3 || pn(p2) !== 'X02') return { ok: false, detail: 'Numbering again' };
    // (Where Used from the part, opened from the assembly: the assembly)
    const c = asm.doc.components[0]; await asm.openPart(c.id); await wait(300);
    const keep = a.ui.modal; let w; a.ui.modal = () => ({ close() {}, body: document.createElement('div') });
    try { w = await a.whereUsed(); } finally { a.ui.modal = keep; }
    if (!w?.open?.length) return { ok: false, detail: 'Where Used did not find the open assembly', w };
    return { ok: true, detail: `2 parts numbered RC-010, RC-020 (one with a number kept), all 3 again X01…; Where Used: ${w.open.join(', ')}` };
  },

  async 'assembly-flexible-subassembly'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const box = (name) => { const d = M.newDoc(); d.name = name; const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } }); S.addCircle(sk, 'O', 5); d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 4 })); return d; };
    // (a sub-assembly: a fixed disc a, and a disc b on a's axis free to slide and turn; the top assembly holds b's face
    // on a plane 30 up)
    const ax = { kind: 'axis', p: [0, 0, 0], d: [0, 0, 1], r: 5 };
    const sub = { kind: 'assembly', name: 'Hinge', parts: [{ id: 'p1', name: 'Disc', doc: box('Disc') }], components: [
      { id: 'a', part: 'p1', name: 'A', pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true }, { id: 'b', part: 'p1', name: 'B', pos: [0, 0, 10], rot: [0, 0, 0, 1], fixed: false }],
      mates: [{ id: 'm1', type: 'concentric', a: { comp: 'a', ...ax }, b: { comp: 'b', ...ax } }] };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, ps = asm.addPart(sub, null, null), pw = asm.addPart(box('Wall'), null, null);
    await asm.addComponent(ps); await asm.addComponent(pw);
    const [cs, cw] = asm.doc.components;
    Object.assign(cs, { pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true }); Object.assign(cw, { pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true });
    asm.doc.mates.push({ id: 'top', name: 'Coincident1', type: 'coincident', align: 1, a: { comp: cw.id, kind: 'plane', p: [0, 0, 30], n: [0, 0, 1] }, b: { comp: cs.id, sub: ['b'], kind: 'plane', p: [0, 0, 10], n: [0, 0, 1] } });
    const rigid = asm.solve();
    asm.setFlexible(cs.id, true);
    const flex = asm.solveOk, z = cs.flex?.b?.pos?.[2];
    const leafB = asm.leaves().find((l) => l.comp === cs && l.chain[0] === 'b'), zl = leafB?.M.elements[14];
    // (solved again it stays: the mate's reference goes with b, not with the sub-assembly)
    asm.solve();
    const z2 = cs.flex?.b?.pos?.[2];
    // (b moved off the plane in this assembly: the mate no longer met, and solving brings it back)
    asm.setFlexPose(`${cs.id}/b`, [0, 0, 45], [0, 0, 0, 1]);
    const r3 = asm.solve(), z3 = cs.flex?.b?.pos?.[2];
    const ok = !rigid.ok && flex && Math.abs(z - 30) < 1e-6 && Math.abs(zl - 30) < 1e-6 && sub.components[1].pos[2] === 10 && Math.abs(z2 - 30) < 1e-6 && r3.ok && Math.abs(z3 - 30) < 1e-6;
    asm.setFlexible(cs.id, false);
    return ok ? { ok: true, detail: 'rigid: the mate on a part inside the sub-assembly cannot be met; flexible: that part moves 20 to meet it (kept in this assembly, the sub-assembly unchanged), stays there solved again and goes back there when moved off; rigid again' } : { ok: false, detail: { rigid: rigid.ok, flex, z, zl, z2, z3, r3: r3.ok } };
  },

  async 'assembly-fasten-all-holes'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), SP = await import('/js/stdparts.js');
    const plate = M.newDoc(); plate.name = 'Plate';
    const sk = M.createFeature(plate, 'sketch', { plane: { ref: 'top' } });
    const P = [[-30, -20], [30, -20], [30, 20], [-30, 20]].map((q) => S.addPoint(sk, ...q)); P.forEach((id, i) => S.addLine(sk, id, P[(i + 1) % 4]));
    for (const [x, y] of [[-20, -10], [20, -10], [20, 10], [-20, 10]]) S.addCircle(sk, S.addPoint(sk, x, y), 4.5);
    plate.features.push(sk, M.createFeature(plate, 'extrude', { sketch: sk.id, depth: 10 }));
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing, pid = asm.addPart(plate, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid);
    const [c1, c2] = asm.doc.components;
    c2.pos = [c1.pos[0], c1.pos[1] + 10, c1.pos[2]]; c2.rot = [...c1.rot]; c2.fixed = true;
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    asm.vp.setStandardView('iso', false);
    const stacks = asm.holeStacks().filter((s) => s.holes.length >= 2).length;
    const n = await asm.autoFasten({ kind: 'hexBolt', washer: true, nut: true });
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const count = (re) => asm.doc.components.filter((c) => re.test(c.name)).length;
    const set = SP.setParts('hexBolt', 'M8'), L = SP.fitLength('hexBolt', 'M8', 20, 2 * SP.heightOf(...set.washer) + SP.heightOf(...set.nut));
    const lengthOk = asm.doc.parts.some((p) => p.libKey && p.name.includes('M8') && p.name.includes(String(L)));
    const again = await asm.autoFasten({ kind: 'hexBolt', washer: true, nut: true });
    const ok = stacks === 4 && n === 4 && count(/^Hex Bolt/) === 4 && count(/^Washer/) === 8 && count(/^Hex Nut/) === 4 && again === 0 && asm.solveOk && lengthOk;
    return ok ? { ok: true, detail: `4 stacks: 4 M8 × ${L} bolts, 8 washers, 4 nuts, mated; done again, none more` } : { ok: false, detail: `stacks ${stacks}, put in ${n} then ${again}; bolts ${count(/^Hex Bolt/)}, washers ${count(/^Washer/)}, nuts ${count(/^Hex Nut/)}, solved ${asm.solveOk}, M8×${L} part ${lengthOk} (${asm.doc.parts.map((p) => p.name).join(', ')})` };
  },

  // the Getting Started Tour: steps with → and ←, each pointing at its part of the window; done at the end
  async 'getting-started-tour'() {
    const ui = window.app.ui;
    closeModals();
    // (the tour shows the part window: an assembly or drawing left in front by another test is put behind)
    if (window.app.mode !== 'part') { await window.app.newDocument?.(); closeModals(); }
    const keep = ui.prefs.tourDone;
    ui.startTour();
    const titles = [];
    for (let k = 0; k < 12 && document.querySelector('#tour'); k++) {
      titles.push(document.querySelector('#tour .tb-t').textContent);
      const last = [...document.querySelectorAll('#tour .tb-nav button')].some((b) => b.textContent === 'Finish');
      if (last) { [...document.querySelectorAll('#tour .tb-nav button')].find((b) => b.textContent === 'Finish').click(); break; }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await wait(20);
      if (k === 1) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await wait(20); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await wait(20); }
    }
    const ok = !document.querySelector('#tour') && ui.prefs.tourDone === true && titles.length >= 6 && titles[0].startsWith('Welcome');
    ui.prefs.tourDone = keep ?? true;
    return ok ? { ok: true, detail: `${titles.length} steps: ${titles.join(' · ')}` } : { ok: false, detail: `${titles.join(' · ')}; open ${!!document.querySelector('#tour')}` };
  },

  // STEP export of an assembly with its structure: a plate, two blocks and a sub-assembly of two more blocks;
  // read back, each part is in it once, every component placed where it was, named as in the assembly
  async 'assembly-step-mixed-product'() {
    const { readStepAssembly } = await import('/js/stepasm.js');
    // Structure-only fixture: a pure assembly uses a mixed product twice. Its B-rep and
    // its child's B-rep must both survive, with no duplicate geometry in the pure parent.
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=PRODUCT_DEFINITION('Root','',$,$);
#2=PRODUCT_DEFINITION('Neck','',$,$);
#3=PRODUCT_DEFINITION('Hardware','',$,$);
#4=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','', '',#1,#2,$);
#5=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','', '',#1,#2,$);
#6=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','', '',#2,#3,$);
#10=PRODUCT_DEFINITION_SHAPE('',$,#1);
#11=PRODUCT_DEFINITION_SHAPE('',$,#2);
#12=PRODUCT_DEFINITION_SHAPE('',$,#3);
#20=SHAPE_DEFINITION_REPRESENTATION(#10,#30);
#21=SHAPE_DEFINITION_REPRESENTATION(#11,#31);
#22=SHAPE_DEFINITION_REPRESENTATION(#12,#32);
#30=SHAPE_REPRESENTATION('',(),$);
#31=SHAPE_REPRESENTATION('',(#40),$);
#32=SHAPE_REPRESENTATION('',(#41),$);
#40=MANIFOLD_SOLID_BREP('Neck',#50);
#41=MANIFOLD_SOLID_BREP('Hardware',#51);
#50=CLOSED_SHELL('',());
#51=CLOSED_SHELL('',());
ENDSEC;END-ISO-10303-21;`;
    const r=readStepAssembly(text),mixed=r.assemblies.find(a=>a.name==='Neck'),root=r.assemblies.find(a=>a.key===r.root),own=r.parts.find(p=>p.name==='Neck');
    const ok=r.parts.length===2&&r.occurrences.length===4&&root.children.length===2&&mixed.children.length===2&&own?.solids===1&&own.step.includes("MANIFOLD_SOLID_BREP('Neck'")&&!own.step.includes("MANIFOLD_SOLID_BREP('Hardware'")&&mixed.children.every(c=>c.kind==='part'&&c.pos.every(v=>v===0)&&c.rot[3]===1);
    return {ok,detail:ok?'Mixed product retains own local solid and child; repeated instances preserved; pure assembly adds no geometry':JSON.stringify(r)};
  },

  async 'assembly-step-export'() {
    const a = window.app;
    const box = (name, w, d, h) => {
      const p = M.newDoc(); p.name = name;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: h }));
      return p;
    };
    const plateDoc = box('Plate', 60, 40, 5), blockDoc = box('Block', 20, 20, 15);
    const comp = (id, part, name, pos) => ({ id, part, name, pos, rot: [0, 0, 0, 1], fixed: false, hidden: false });
    const sub = { kind: 'assembly', version: 1, name: 'Pair', nextId: 3, parts: [{ id: 'pt1', name: 'Block', doc: blockDoc }], components: [comp('s1', 'pt1', 'Block<1>', [0, 0, 0]), comp('s2', 'pt1', 'Block<2>', [30, 0, 0])], mates: [] };
    const asm = { kind: 'assembly', version: 1, name: 'Top', nextId: 9, parts: [{ id: 'pa', name: 'Plate', doc: plateDoc }, { id: 'pb', name: 'Block', doc: blockDoc }, { id: 'pc', name: 'Pair', doc: sub }],
      components: [comp('c1', 'pa', 'Plate<1>', [0, 0, 0]), comp('c2', 'pb', 'Block<1>', [100, 0, 0]), comp('c3', 'pb', 'Block<2>', [150, 0, 0]), comp('c4', 'pc', 'Pair<1>', [0, 50, 0]), { ...comp('c5', 'pb', 'Block<3>', [0, 0, 300]), suppressed: true }], mates: [] };
    const r = await a.kernel.request('exportAssemblySTEP', { doc: JSON.stringify(asm) });
    const text = new TextDecoder().decode(r.bytes);
    const { readStepAssembly } = await import('/js/stepasm.js');
    const s = readStepAssembly(text);
    const top = s.assemblies?.find((x) => x.key === s.root);
    const pair = s.assemblies?.find((x) => x.name === 'Pair');
    const names = (top?.children || []).map((c) => c.name).sort();
    const at = (n) => top?.children.find((c) => c.name === n)?.pos?.map((v) => Math.round(v * 1e6) / 1e6).join(',');
    const ok = r.parts === 2 && s.parts?.length === 2 && s.occurrences?.length === 5 && pair?.children?.length === 2
      && JSON.stringify(names) === JSON.stringify(['Block<1>', 'Block<2>', 'Pair<1>', 'Plate<1>']) && at('Block<2>') === '150,0,0' && at('Pair<1>') === '0,50,0';
    return ok ? { ok: true, detail: `${s.parts.length} parts, ${s.occurrences.length} placed, sub-assembly kept; names ${names.join(', ')}` }
      : { ok: false, detail: `stats ${JSON.stringify({ parts: r.parts, comps: r.components })}, read: parts ${s.parts?.length}, occ ${s.occurrences?.length}, top ${JSON.stringify(top?.children?.map((c) => [c.name, c.kind, c.pos]))}, warnings ${JSON.stringify(s.warnings)}` };
  },

  // Tab: a plate bent up along a line, the bend and flange cut away over one stretch of it; a tab sketched on the plate's
  // face, out across the bend's line over that stretch (a relief left beside the rest of the bend), is added flat in the
  // plate's plane: exactly its area x the thickness more, the part still folds (bend lines in the flat pattern); a tab
  // over the bend itself is refused
  async 'sheet-metal-tab'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const rect = (sk, x0, y0, x1, y1) => {
      const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      Object.assign(sk, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      return sk;
    };
    const s = rect(M.createFeature(d, 'sketch', { plane: { ref: 'top' } }), -50, -30, 50, 30);
    d.features.push(s, M.createFeature(d, 'smBase', { sketch: s.id, thickness: 2, radius: 2, kFactor: 0.44 }));
    let r = await k.rebuild(d, null, null);
    const m0 = await k.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] });
    const up = (m0.items?.[0] || m0).centroid?.[1] > 0;
    // the plate's face (the side the base flange grew to), a bend line across it at x 30
    const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: up ? 2 : 0 });
    const bs = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
    Object.assign(bs, { points: [{ id: 'a', x: 30, y: -30 }, { id: 'b', x: 30, y: 30 }], curves: [{ id: 'l', type: 'line', p1: 'a', p2: 'b', construction: false }], constraints: [] });
    const bend = M.createFeature(d, 'smSketchBend', { sketch: bs.id, angle: 90 });
    // the bend and the flange cut away for y 10..30 (from x 26, clear of the bend's zone)
    const cs = rect(M.createFeature(d, 'sketch', { plane: { ref: 'top' } }), 26, 10, 80, 40);
    const cut = M.createFeature(d, 'extrude', { sketch: cs.id, op: 'cut', end: 'through2' });
    d.features.push(pl, bs, bend, cs, cut);
    r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: `Plate, bend and cut: ${JSON.stringify(r.errors)}` };
    const vol = async (x) => { const m = await k.request('measure', { refs: [{ kind: 'body', id: x.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
    const v0 = await vol(r);
    // the tab: x 26..50, y 15..30 on the plate's face (5 of relief, y 10..15, beside the rest of the bend)
    const ts = rect(M.createFeature(d, 'sketch', { plane: { ref: pl.id } }), 26, 15, 50, 30);
    const tab = M.createFeature(d, 'smTab', { sketch: ts.id });
    d.features.push(ts, tab);
    r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: `Tab: ${JSON.stringify(r.errors)}` };
    const v1 = await vol(r), want = 24 * 15 * 2;
    const [fv] = await k.request('drawingViews', { doc: JSON.stringify(d), views: [{ id: 'f', flat: true, body: null, dir: [0, 0, 1], up: [0, 1, 0] }] });
    const bendLines = (fv.edges || []).filter((e) => e.k === 'bu' || e.k === 'bd').length;
    if (Math.abs(v1 - v0 - want) > 1e-3 || !bendLines || r.body.bodies.length !== 1) return { ok: false, detail: `volume ${v0} → ${v1} (want +${want}), bend lines ${bendLines}, bodies ${r.body.bodies.length}` };
    // a tab over the bend that is still there: refused
    Object.assign(ts, rect({}, 26, -5, 50, 5));
    ts.rev = M.newRev();
    r = await k.rebuild(d, null, null);
    const refused = (r.errors || []).some((e) => /runs over another part of the sheet/.test(JSON.stringify(e)));
    return refused ? { ok: true, detail: `Tab added flat across the cut-away bend's line: +${+(v1 - v0).toFixed(3)} mm³, the part still folds (${bendLines} bend lines); a tab over the bend refused` }
      : { ok: false, detail: `A tab over the bend was not refused: ${JSON.stringify(r.errors)}` };
  },

  // etch lines: a line and a circle sketched on the top face of a sheet metal plate are marked in its flat
  // pattern (the flat view's 'et' lines, inside the outline); the folded body is unchanged
  async 'sheet-metal-etch'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    d.features.push(s, M.createFeature(d, 'smBase', { sketch: s.id, thickness: 2, radius: 2, kFactor: 0.44 }));
    let r = await k.rebuild(d, null, null);
    const vol = async (x) => { const m = await k.request('measure', { refs: [{ kind: 'body', id: x.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
    const v0 = await vol(r);
    // the plate's top face: a plane through it (the base flange grows from the sketch plane one way or the other)
    const b = r.body.bodies[0];
    const m0 = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] });
    const up = (m0.items?.[0] || m0).centroid?.[1] > 0;
    const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: up ? 2 : 0 });
    const es = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
    Object.assign(es, { points: [{ id: 'a', x: -30, y: 0 }, { id: 'b', x: 20, y: 0 }, { id: 'o', x: 30, y: 10 }], curves: [{ id: 'l', type: 'line', p1: 'a', p2: 'b', construction: false }, { id: 'k', type: 'circle', c: 'o', r: 6, construction: false }], constraints: [] });
    const et = M.createFeature(d, 'smEtch', { sketch: es.id });
    d.features.push(pl, es, et);
    r = await k.rebuild(d, null, null);
    if (r.errors?.length) {
      // (the plate went the other way: the plane on its other face)
      pl.offset = up ? 0 : 2; r = await k.rebuild(d, null, null);
      if (r.errors?.length) return { ok: false, detail: JSON.stringify(r.errors) };
    }
    const v1 = await vol(r);
    const [fv] = await k.request('drawingViews', { doc: JSON.stringify(d), views: [{ id: 'f', flat: true, body: null, dir: [0, 0, 1], up: [0, 1, 0] }] });
    const etch = (fv.edges || []).filter((e) => e.k === 'et');
    const inside = etch.every((e) => [e.g.a, e.g.b].every((p) => p[0] >= fv.box.min[0] - 1e-6 && p[0] <= fv.box.max[0] + 1e-6 && p[1] >= fv.box.min[1] - 1e-6 && p[1] <= fv.box.max[1] + 1e-6));
    const len = etch.reduce((t, e) => t + Math.hypot(e.g.b[0] - e.g.a[0], e.g.b[1] - e.g.a[1]), 0);
    const want = 50 + 2 * Math.PI * 6;
    // (and in the DXF, on its ETCH layer)
    const flat = await k.request('sheetFlat', { bodyId: r.body.bodies[0].id, flip: false });
    const X = await import('/js/dxf.js');
    const dxf = X.buildDXF(X.selectEnts(flat.ents, X.DEFAULT_OPTIONS), {});
    const inDxf = flat.ents.some((e) => e.layer === 'ETCH') && dxf.includes('ETCH');
    const ok = Math.abs(v1 - v0) < 1e-6 * v0 && etch.length >= 2 && inside && Math.abs(len - want) < 0.05 * want && inDxf;
    return ok ? { ok: true, detail: `${etch.length} etch segments, ${r6(len)} mm long (line + circle ≈ ${r6(want)}); volume unchanged` } : { ok: false, detail: `dxf ${inDxf}, volume ${v0} → ${v1}, ${etch.length} segments, inside ${inside}, length ${len} (want ${want}); notes ${JSON.stringify(r.notes?.[et.id])}` };
  },

  // a fan scroll as sheet metal: SM-Extrude of a profile that starts with an arc (R400 into R500, then a straight
  // side), 3 thick, 300 deep, with a 300 x 200 opening cut in the R500 roll (a straight-sided cut across a big bend:
  // all of it cut, not a sliver); and an inlet plate: a base flange with a hole in its middle, sketched on an offset
  // plane and made the other way, with flanges on two edges, stays where it was drawn (it does not fold about a flange)
  async 'sheet-scroll-opening-and-holed-plate'() {
    const k = window.app.kernel, bad = [];
    const vol = async (r, id) => { const m = await k.request('measure', { refs: [{ kind: 'body', id }] }); return (m.items?.[0] || m).volume; };
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(s, {
      points: [{ id: 'c1', x: 100, y: 0 }, { id: 'a', x: 100, y: -400 }, { id: 'b', x: 500, y: 0 }, { id: 'c', x: -500, y: 0 }, { id: 'e', x: -500, y: -200 }],
      curves: [{ id: 'k1', type: 'arc', c: 'c1', p1: 'a', p2: 'b', construction: false }, { id: 'k2', type: 'arc', c: 'O', p1: 'b', p2: 'c', construction: false },
        { id: 'k3', type: 'line', p1: 'c', p2: 'e', construction: false }],
      constraints: [],
    });
    const sc = M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 300, thickness: 3, side: 'other', radius: 3 });
    d.features.push(s, sc);
    let r = await k.rebuild(d, null, null);
    if (r.errors?.length || !r.body?.bodies?.length) return { ok: false, detail: `scroll: ${JSON.stringify(r.errors)}` };
    const v0 = await vol(r, r.body.bodies[0].id);
    // the opening: from a plane above the roll, cut down through it
    const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 600 });
    const cs = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
    const q = [[-150, -250], [150, -250], [150, -50], [-150, -50]];
    Object.assign(cs, { points: q.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: q.map((_, i) => ({ id: 'l' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
    d.features.push(pl, cs, M.createFeature(d, 'extrude', { sketch: cs.id, op: 'cut', end: 'blind', depth: 150, reverse: true }));
    r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: `opening: ${JSON.stringify(r.errors)}` };
    const v1 = await vol(r, r.body.bodies[0].id);
    // what the opening takes: 200 deep across the ring R500..R503 where |x| < 150
    let area = 0;
    for (let i = 0, n = 3000; i < n; i++) { const x = -150 + (300 * (i + 0.5)) / n; area += (Math.sqrt(503 * 503 - x * x) - Math.sqrt(500 * 500 - x * x)) * (300 / n); }
    const want = 200 * area, got = v0 - v1;
    if (!r.body.bodies[0].sheet || Math.abs(got - want) > 0.005 * want) bad.push(`opening took ${r6(got)} mm³, want ${r6(want)}`);
    // the inlet plate
    const d2 = M.newDoc();
    const p2 = M.createFeature(d2, 'plane', { refs: [{ kind: 'plane', id: 'front' }], offset: -500 });
    const ps = M.createFeature(d2, 'sketch', { plane: { ref: p2.id } });
    const r4 = [[-400, -300], [400, -300], [400, 300], [-400, 300]];
    Object.assign(ps, {
      points: [...r4.map(([x, y], i) => ({ id: 'p' + i, x, y }))],
      curves: [...r4.map((_, i) => ({ id: 'l' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), { id: 'h', type: 'circle', c: 'O', r: 250, construction: false }],
      constraints: [],
    });
    const bf = M.createFeature(d2, 'smBase', { sketch: ps.id, thickness: 5, radius: 5, reverse: true });
    const ef = M.createFeature(d2, 'smFlange', { edges: [{ p: [0, -300, -505] }, { p: [0, 300, -505] }], length: 40, lengthRef: 'outer', position: 'inside' });
    d2.features.push(p2, ps, bf, ef);
    const r2 = await k.rebuild(d2, null, null);
    let box = null;
    const b2 = r2.body?.bodies?.[0];
    if (b2) {
      const V = r2.body.vertices, T = r2.body.triangles, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = b2.triStart; i < b2.triStart + b2.triCount; i++) for (let j = 0; j < 3; j++) { const x = V[3 * T[i] + j]; lo[j] = Math.min(lo[j], x); hi[j] = Math.max(hi[j], x); }
      box = [lo, hi];
    }
    const placed = box && Math.abs(box[0][0] + 400) < 0.2 && Math.abs(box[1][0] - 400) < 0.2 && Math.abs(box[0][1] + 300) < 0.2 && Math.abs(box[1][1] - 300) < 0.2 && Math.abs(box[1][2] + 500) < 0.2 && Math.abs(box[0][2] + 540) < 0.2;
    if (r2.errors?.length || !placed) bad.push(`plate: ${JSON.stringify(r2.errors)} box ${JSON.stringify(box)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `scroll made (starts with a roll); the opening took ${r6(got)} mm³ (${r6(want)}); the holed plate stayed put with its flanges` };
  },

  // a curved door (SM-Extrude of a lone R500 arc: all one bend, no flat) with the two corners at one end rounded R10 by
  // a cut square to the sheet there that runs out over its edges: the rounds are in the flat pattern (no sliver of
  // sheet left along an edge, which made the cut fall back to one the pattern doesn't follow) and the part folds again
  // whole, less the rounds (a cut whose tool lay on the bend's own end face took nearly all of it)
  async 'sheet-all-bend-corner-rounds'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(s, { points: [{ id: 'a', x: 500, y: 0 }, { id: 'b', x: 0, y: 500 }], curves: [{ id: 'k1', type: 'arc', c: 'O', p1: 'a', p2: 'b', construction: false }], constraints: [] });
    const sc = M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 300, direction: 'mid', thickness: 3, side: 'other', radius: 3 });
    d.features.push(s, sc);
    let r = await k.rebuild(d, null, null);
    const vol = async (id) => { const m = await k.request('measure', { refs: [{ kind: 'body', id }] }); return (m.items?.[0] || m).volume; };
    const v0 = await vol(r.body.bodies[0].id);
    // the rounds, at the arc's end (y 0) and the sheet's edges (z ±150): drawn on a plane square to the sheet there
    // (x 600), each the corner outside an R10 quarter circle tangent to both edges, run on 5 past them; cut in to x 400
    const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'right' }], offset: 600 });
    const cs = M.createFeature(d, 'sketch', { plane: { ref: pl.id } });
    const pts = [], curves = [];
    for (const su of [-1, 1]) {
      const u = -150 * su, P = (x, y) => { pts.push({ id: 'p' + pts.length, x, y }); return 'p' + (pts.length - 1); };
      const o1 = P(u - 5 * su, -5), o2 = P(u + 10 * su, -5), a = P(u + 10 * su, 0), b = P(u, 10), o3 = P(u - 5 * su, 10), c = P(u + 10 * su, 10);
      for (const [p, q] of [[o1, o2], [o2, a], [b, o3], [o3, o1]]) curves.push({ id: 'l' + curves.length, type: 'line', p1: p, p2: q, construction: false });
      curves.push({ id: 'l' + curves.length, type: 'arc', c, ...(su > 0 ? { p1: b, p2: a } : { p1: a, p2: b }), construction: false });
    }
    Object.assign(cs, { points: pts, curves, constraints: [] });
    const cut = M.createFeature(d, 'extrude', { sketch: cs.id, op: 'cut', end: 'blind', depth: 200, reverse: true });
    d.features.push(pl, cs, cut);
    r = await k.rebuild(d, null, null);
    const b = r.body?.bodies?.[0];
    if (r.errors?.length || !b) return { ok: false, detail: JSON.stringify(r.errors) };
    const f = await k.request('sheetFlat', { bodyId: b.id, flip: false });
    // what the rounds take: (10² − π 10²/4) each, through the 3 thick sheet (square to it there, to within 0.01 %)
    const want = 2 * 3 * (100 - (Math.PI * 100) / 4), got = v0 - (await vol(b.id));
    const bad = [];
    if (r.notes?.[cut.id]) bad.push(`note: ${r.notes[cut.id]}`);
    if (f.stale) bad.push(`flat pattern without ${f.stale}`);
    if (f.cut?.loops !== 1) bad.push(`flat has ${f.cut?.loops} loops (want 1: the rounds in its outline)`);
    if (b.faceCount !== 8) bad.push(`${b.faceCount} faces (want 8: 6 and the two rounds)`);
    if (Math.abs(got - want) > 0.02 * want) bad.push(`the rounds took ${r6(got)} mm³, want ${r6(want)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `rounds in the flat outline; they took ${r6(got)} mm³ (${r6(want)})` };
  },

  // a rolled skin of two bends run straight on into each other (no flat between, as an aerofoil blade's) cut across
  // both: the cut takes exactly its share, with no slivers left where the bends meet
  async 'sheet-rolled-bends-cut-across'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(s, { points: [{ id: 'a', x: 100, y: 0 }, { id: 'b', x: 0, y: 100 }, { id: 'c', x: -100, y: 0 }],
      curves: [{ id: 'k1', type: 'arc', c: 'O', p1: 'a', p2: 'b', construction: false }, { id: 'k2', type: 'arc', c: 'O', p1: 'b', p2: 'c', construction: false }], constraints: [] });
    const sc = M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 300, direction: 'mid', thickness: 3, side: 'other', radius: 3 });
    d.features.push(s, sc);
    let r = await k.rebuild(d, null, null);
    const vol = async (id) => { const m = await k.request('measure', { refs: [{ kind: 'body', id }] }); return (m.items?.[0] || m).volume; };
    const v0 = await vol(r.body.bodies[0].id);
    // its top trimmed on a slant across both bends, as a blade's is to its shroud: all above z = 50 + x/2 cut away
    // (drawn on the Top plane, sketch y = -z, and cut right through). The skin is a half tube about the z axis, so
    // what is cut off, (100 - x/2) high over its section, is exactly 100 x the section (the x/2 cancels side to
    // side): a third of its 300 length
    const cs = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    Object.assign(cs, { points: [{ id: 'p0', x: -200, y: 50 }, { id: 'p1', x: 200, y: -150 }, { id: 'p2', x: 200, y: -400 }, { id: 'p3', x: -200, y: -400 }],
      curves: [0, 1, 2, 3].map((i) => ({ id: 'l' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
    const cut = M.createFeature(d, 'extrude', { sketch: cs.id, op: 'cut', end: 'through2' });
    d.features.push(cs, cut);
    r = await k.rebuild(d, null, null);
    const b = r.body?.bodies?.[0];
    if (r.errors?.length || !b) return { ok: false, detail: JSON.stringify(r.errors) };
    const got = await vol(b.id), want = (v0 * 200) / 300;
    const f = await k.request('sheetFlat', { bodyId: b.id, flip: false });
    const bad = [];
    if (r.notes?.[cut.id]) bad.push(`note: ${r.notes[cut.id]}`);
    if (f.stale) bad.push(`flat pattern without ${f.stale}`);
    if (Math.abs(got - want) > 1e-3 * want) bad.push(`${r6(got)} mm³ left, want ${r6(want)}`);
    // (slivers left where the bends meet show as extra faces: 9 instead of 7 here, thin enough to hide in the volume;
    // on a blade's skin of many short bends they were thousands of mm³ each)
    if (b.faceCount !== 7) bad.push(`${b.faceCount} faces, want 7 (slivers where the bends meet?)`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `${r6(got)} mm³ left (${r6(want)}); ${b.faceCount} faces` };
  },

  // a whole cone as a Lofted Bend (formed) between two circles open only at a 0.5 mm seam (it came out 2.5 m long);
  // a roll trimmed to a rounded panel by a cut round it (a ring: the panel kept, not lost); a sketch spline made a
  // surface (one face) and converted to sheet metal; and a circular pattern's body copies called after their body
  async 'sheet-cone-loft-ring-cut-spline-and-pattern-names'() {
    const k = window.app.kernel, bad = [];
    const vol = async (id) => { const m = await k.request('measure', { refs: [{ kind: 'body', id }] }); return (m.items?.[0] || m).volume; };
    const boxOf = (r, b) => {
      const V = r.body.vertices, T = r.body.triangles, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = b.triStart; i < b.triStart + b.triCount; i++) for (let j = 0; j < 3; j++) { const x = V[3 * T[i] + j]; lo[j] = Math.min(lo[j], x); hi[j] = Math.max(hi[j], x); }
      return [lo, hi];
    };
    const sketchOn = (d, plane, points, curves) => { const s = M.createFeature(d, 'sketch', { plane }); Object.assign(s, { points, curves: curves.map((c) => ({ construction: false, ...c })), constraints: [] }); return s; };
    // the cone: R344.94 at Y 110 to R201.88 at Y 185, 2.5 thick
    {
      const d = M.newDoc(), prof = [];
      for (const [y, r] of [[110, 344.94], [185, 201.88]]) {
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: y }), h = 0.25 / r;
        const s = sketchOn(d, { ref: pl.id }, [{ id: 'a', x: r * Math.cos(h), y: r * Math.sin(h) }, { id: 'b', x: r * Math.cos(-h), y: r * Math.sin(-h) }], [{ id: 'c', type: 'arc', c: 'O', p1: 'a', p2: 'b' }]);
        d.features.push(pl, s); prof.push(s.id);
      }
      d.features.push(M.createFeature(d, 'smLoft', { profileA: prof[0], profileB: prof[1], thickness: 2.5, method: 'formed', bends: 72 }));
      const r = await k.rebuild(d, null, null), b = r.body?.bodies?.[0];
      const box = b && boxOf(r, b), wide = box && Math.max(box[1][0] - box[0][0], box[1][2] - box[0][2]);
      if (r.errors?.length || !b?.sheet || !(wide > 690 && wide < 694)) bad.push(`cone: ${JSON.stringify(r.errors)} ${wide} wide`);
      // one piece of sheet: one smooth face each side (with the two ends and the seam: 6 faces), and its blank
      // two arcs (concentric) and the two seam lines
      else {
        const f = await k.request('sheetFlat', { bodyId: b.id, flip: false });
        const out = f.ents.filter((e) => e.layer === 'OUTLINE'), arcs = out.filter((e) => e.type === 'ARC');
        const kinds = out.map((e) => e.type).sort().join(',');
        const conc = arcs.length === 2 && Math.hypot(arcs[0].c[0] - arcs[1].c[0], arcs[0].c[1] - arcs[1].c[1]) < 0.05;
        if (b.faceCount !== 6 || kinds !== 'ARC,ARC,LINE,LINE' || !conc) bad.push(`cone: ${b.faceCount} faces, blank ${kinds.length > 60 ? out.length + ' entities' : kinds}`);
      }
    }
    // the ring cut: an R500 roll (50° to 130°, 300 deep) and a frame |x| < 350 (past the roll), Z -50..350, round a
    // 400 x 200 R20 panel
    {
      const d = M.newDoc(), c5 = Math.cos((50 * Math.PI) / 180) * 500, s5 = Math.sin((50 * Math.PI) / 180) * 500;
      const s = sketchOn(d, { ref: 'front' }, [{ id: 'a', x: c5, y: s5 }, { id: 'b', x: -c5, y: s5 }], [{ id: 'c', type: 'arc', c: 'O', p1: 'a', p2: 'b' }]);
      const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 600 });
      const P = [], C = [];
      const pt = (x, y) => { const id = 'p' + P.length; P.push({ id, x, y }); return id; };
      const fr = [pt(-350, -350), pt(350, -350), pt(350, 50), pt(-350, 50)];
      fr.forEach((q, i) => C.push({ id: 'f' + i, type: 'line', p1: q, p2: fr[(i + 1) % 4] }));
      const [u0, u1, v0, v1, rr] = [-200, 200, -250, -50, 20];
      const lines = [[[u0 + rr, v0], [u1 - rr, v0]], [[u1, v0 + rr], [u1, v1 - rr]], [[u1 - rr, v1], [u0 + rr, v1]], [[u0, v1 - rr], [u0, v0 + rr]]];
      const arcs = [[[u1 - rr, v0 + rr], [u1 - rr, v0], [u1, v0 + rr]], [[u1 - rr, v1 - rr], [u1, v1 - rr], [u1 - rr, v1]], [[u0 + rr, v1 - rr], [u0 + rr, v1], [u0, v1 - rr]], [[u0 + rr, v0 + rr], [u0, v0 + rr], [u0 + rr, v0]]];
      const key = new Map(), at = (q) => { const kk = q.join(); if (!key.has(kk)) key.set(kk, pt(...q)); return key.get(kk); };
      lines.forEach(([a, b], i) => C.push({ id: 'l' + i, type: 'line', p1: at(a), p2: at(b) }));
      arcs.forEach(([c, a, b], i) => C.push({ id: 'r' + i, type: 'arc', c: pt(...c), p1: at(a), p2: at(b) }));
      const cs = sketchOn(d, { ref: pl.id }, P, C);
      d.features.push(s, M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 300, thickness: 3, side: 'other', radius: 3 }), pl, cs,
        M.createFeature(d, 'extrude', { sketch: cs.id, op: 'cut', end: 'blind', depth: 300, reverse: true }));
      const r = await k.rebuild(d, null, null);
      let area = 0;
      for (let i = 0, n = 4000; i < n; i++) { const x = -200 + (400 * (i + 0.5)) / n; area += (Math.sqrt(503 * 503 - x * x) - Math.sqrt(500 * 500 - x * x)) * (400 / n); }
      const want = 200 * area - (4 * (400 - Math.PI * 100) * 3) / Math.cos(Math.asin(190 / 501.5));
      const vs = [];
      for (const b of r.body?.bodies || []) vs.push(await vol(b.id));
      const panel = Math.max(0, ...vs), pb = r.body?.bodies?.[vs.indexOf(panel)];
      // (and its flat pattern, kept up to date by the cut: the panel alone, at the neutral radius 500 + 0.44 × 3; the
      // cut's edges are traced where they cross the sheet's middle, R501.5)
      const Rn = 500 + 0.44 * 3, Rm = 501.5;
      const wantFlat = Rn * 2 * Math.asin(200 / Rm) * 200 - 4 * (400 - Math.PI * 100);
      const flatOk = pb?.sheet && !pb.sheet.stale && Math.abs(pb.sheet.flatArea - wantFlat) < 0.01 * wantFlat;
      if (r.errors?.length || Math.abs(panel - want) > 0.002 * want || !flatOk) bad.push(`ring cut: ${JSON.stringify(r.errors)} panel ${r6(panel)} mm³, want ${r6(want)}; flat ${JSON.stringify(pb?.sheet)}`);
    }
    // the spline: 7 points, a surface 100 deep (one face), made a 2 thick sheet
    {
      const d = M.newDoc(), q = [[0, 0], [40, 18], [80, 22], [120, 10], [160, -6], [200, -8], [240, 4]];
      const s = sketchOn(d, { ref: 'top' }, q.map(([x, y], i) => ({ id: 'p' + i, x, y })), [{ id: 's', type: 'spline', pts: q.map((_, i) => 'p' + i), p1: 'p0', p2: 'p6', closed: false }]);
      const sf = M.createFeature(d, 'surfExtrude', { sketch: s.id, depth: 100 });
      d.features.push(s, sf);
      let r = await k.rebuild(d, null, null);
      const faces = r.body?.bodies?.[0]?.faceCount;
      d.features.push(M.createFeature(d, 'smConvert', { face: { p: [120, 50, -10], n: [0, 0, 1] }, autoThickness: false, thickness: 2, thickSide: 'one' }));
      r = await k.rebuild(d, null, null);
      if (faces !== 1 || r.errors?.length || !r.body?.bodies?.some((b) => b.sheet)) bad.push(`spline: ${faces} faces, ${JSON.stringify(r.errors)}`);
    }
    // the pattern: a named block, 4 round Y
    {
      const d = M.newDoc(), q = [[100, -10], [140, -10], [140, 10], [100, 10]];
      const s = sketchOn(d, { ref: 'top' }, q.map(([x, y], i) => ({ id: 'p' + i, x, y })), q.map((_, i) => ({ id: 'l' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4) })));
      const ex = M.createFeature(d, 'extrude', { sketch: s.id, depth: 10 });
      d.features.push(s, ex, M.createFeature(d, 'cpattern', { bodies: [ex.id], axis: 'y', angle: 360, count: 4, equal: true }));
      d.bodies = { [ex.id]: { name: 'Lug', material: null, description: '', props: [] } };
      const r = await k.rebuild(d, null, null);
      const names = (r.body?.bodies || []).map((b) => b.kname).filter(Boolean);
      if (names.join() !== 'Lug (2),Lug (3),Lug (4)') bad.push(`pattern names ${JSON.stringify(names)}`);
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'whole cone lofted; the ring cut kept the panel; the spline surface one face, converted; copies called Lug (2) … (4)' };
  },

  // a fan blade folded from one sheet: a Clark Y airfoil (13.8 %, chord 164.5) with its nose rounded R4.5 (R2
  // inside, 2.5 thick) and open at the tail, made by Sheet Metal Extrude 180 deep with the material inside. The nose
  // is the one bend (one bend line, R2, in the blank); the two skins are formed (no bend lines, and no lines where
  // their arcs meet in the view); the upper skin (the profile's start) is cut back where it would run into the lower
  // one. Closed, the airfoil is refused; a solid extrude of the open one is too.
  async 'sheet-airfoil-blade'() {
    const k = window.app.kernel, bad = [];
    const make = (open, type = 'smExtrude') => {
      const d = M.newDoc(), s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      Object.assign(s, {
        points: [{ id: 'p1', x: 0, y: 220 }, { id: 'p2', x: 155, y: 275 }],
        curves: [{ id: 'c1', type: 'line', p1: 'p1', p2: 'p2', construction: true }], constraints: [],
        airfoils: [{ id: 'a1', line: 'c1', spec: { kind: 'clarky', t: 13.8 }, sharpTE: true, flip: false, swap: false, noseR: 4.5, open }],
      });
      const f = M.createFeature(d, type, type === 'smExtrude' ? { sketch: s.id, depth: 180, thickness: 2.5, side: 'one', radius: 2, trimAt: 'start' } : { sketch: s.id, depth: 180 });
      d.features.push(s, f);
      return { d, f };
    };
    const { d, f } = make(true);
    const r = await k.rebuild(d, null, null), b = r.body?.bodies?.[0], note = r.notes?.[f.id] || '';
    if (r.errors?.length || !b?.sheet) bad.push(`blade: ${JSON.stringify(r.errors)}`);
    else {
      const fl = await k.request('sheetFlat', { bodyId: b.id, flip: false });
      const bends = fl.ents.filter((e) => e.layer === 'BEND_UP' || e.layer === 'BEND_DOWN'), out = fl.ents.filter((e) => e.layer === 'OUTLINE');
      const xs = out.flatMap((e) => [e.a[0], e.b[0]]), ys = out.flatMap((e) => [e.a[1], e.b[1]]);
      const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
      // (the blank: a rectangle 180 wide; its length the profile's neutral layer, about 300)
      if (bends.length !== 1 || !/R2\b/.test(bends[0].note) || out.length !== 4 || Math.abs(Math.min(w, h) - 180) > 1e-6 || !(Math.max(w, h) > 290 && Math.max(w, h) < 330)) bad.push(`blank: ${bends.length} bend lines (${bends.map((e) => e.note)}), ${out.length} outline edges, ${w} × ${h}`);
      if (b.sheet.bends !== 1 || !(b.sheet.formed > 10)) bad.push(`sheet info: ${JSON.stringify(b.sheet)}`);
      if (!/2 curves formed/.test(note) || !/trimmed back [\d.]+ mm at its start/.test(note)) bad.push(`note: ${note}`);
      // (shown: the outlines at both ends, the nose's own lines and the sheet's ends, not a line per arc)
      // (the lines up the blade, along Y: where faces meet; the outlines at the two ends are drawn)
      const up = (e) => { const p = e.pts, n = p.length; return Math.abs(p[n - 3] - p[0]) < 1e-6 && Math.abs(p[n - 1] - p[2]) < 1e-6 && Math.abs(p[n - 2] - p[1]) > 1; };
      const lines = r.body.edges.slice(b.edgeStart, b.edgeStart + b.edgeCount).filter((e) => e.type === 'LINE' && up(e)).length;
      if (lines > 8) bad.push(`${lines} lines up the blade shown (${b.faceCount} faces)`);
    }
    const closed = await k.rebuild(make(false).d, null, null);
    if (!/Open at the trailing edge/.test(JSON.stringify(closed.errors))) bad.push(`closed airfoil: ${JSON.stringify(closed.errors)}`);
    const solid = await k.rebuild(make(true, 'extrude').d, null, null);
    if (!/open at its trailing edge/.test(JSON.stringify(solid.errors))) bad.push(`solid extrude of the open one: ${JSON.stringify(solid.errors)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `one bend line (R2), formed skins, ${note}` };
  },

  // a folded blade (Clark Y 13.8 %, chord 181, nose R4.5 in 2.5 sheet, 260 deep) trimmed by a cone revolved round Y,
  // as a fan blade is to its shroud. Some of its skin's bends near the nose are under a mm wide in the flat; the cut
  // carried onto two of them kept the wrong side, so the body still reached Y 260 there (a strip) and lost most of
  // another bend, while the flat pattern was right. Checked: the body ends under the cone, and what the cut keeps and
  // what the opposite cut keeps (all above the cone) make up the whole blade
  async 'sheet-airfoil-blade-cut-narrow-bends'() {
    const k = window.app.kernel, bad = [];
    const make = (above) => {
      const d = M.newDoc(), s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      Object.assign(s, {
        points: [{ id: 'p1', x: 17.05, y: 247.4 }, { id: 'p2', x: -153.79, y: 306.59 }],
        curves: [{ id: 'c1', type: 'line', p1: 'p1', p2: 'p2', construction: true }], constraints: [],
        airfoils: [{ id: 'a1', line: 'c1', spec: { kind: 'clarky', t: 13.8 }, sharpTE: true, flip: true, swap: false, noseR: 4.5, open: true }],
      });
      const f = M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 260, thickness: 2.5, side: 'other', radius: 2, kFactor: 0.44, trimSelf: true, trimAt: 'end' });
      d.features.push(s, f);
      if (above == null) return { d, f };
      // the cone: Y 386.38 on the axis down to 142.48 at radius 400 (Y 237 to 177 over the blade), on the Front
      // plane; the region above it cut away, or (above) the one below it
      const cs = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const ys = above ? [-10, 386.38, 142.48, -10] : [450, 386.38, 142.48, 450];
      Object.assign(cs, { points: [[0, ys[0]], [0, ys[1]], [400, ys[2]], [400, ys[3]]].map(([x, y], i) => ({ id: 'q' + i, x, y })),
        curves: [0, 1, 2, 3].map((i) => ({ id: 'l' + i, type: 'line', p1: 'q' + i, p2: 'q' + ((i + 1) % 4), construction: false })), constraints: [] });
      const cut = M.createFeature(d, 'revolve', { sketch: cs.id, op: 'cut', axis: 'v', angle: 360, end: 'oneway', scopeAll: false, scope: [f.id] });
      d.features.push(cs, cut);
      return { d, f: cut };
    };
    const vol = async (id) => { const m = await k.request('measure', { refs: [{ kind: 'body', id }] }); return (m.items?.[0] || m).volume; };
    const res = [];
    for (const above of [null, false, true]) {
      const { d, f } = make(above);
      const r = await k.rebuild(d, null, null), b = r.body?.bodies?.[0];
      if (r.errors?.length || !b?.sheet) { bad.push(`${above}: ${JSON.stringify(r.errors)}`); continue; }
      if (r.notes?.[f.id] && above != null) bad.push(`note: ${r.notes[f.id]}`);
      const ys = r.body.edges.slice(b.edgeStart, b.edgeStart + b.edgeCount).flatMap((e) => e.pts.filter((_, i) => i % 3 === 1));
      res.push({ v: await vol(b.id), top: Math.max(...ys), bottom: Math.min(...ys) });
    }
    if (bad.length) return { ok: false, detail: bad.join('; ') };
    const [whole, below, top] = res;
    if (!(below.top < 237)) bad.push(`the trimmed blade reaches Y ${r6(below.top)} (a strip left above the cone?)`);
    if (!(top.bottom > 176)) bad.push(`the part above the cone reaches down to Y ${r6(top.bottom)}`);
    if (Math.abs(below.v + top.v - whole.v) > 1e-4 * whole.v) bad.push(`${r6(below.v)} + ${r6(top.v)} mm³ kept, want ${r6(whole.v)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `trimmed to Y ${r6(below.top)}; ${r6(below.v)} + ${r6(top.v)} = ${r6(whole.v)} mm³` };
  },

  // the same blade in drawing views: seen end on, its outline is there (the skins' long flat arcs, R up to ~3 m,
  // were dropped as "reaching far outside the part" by their whole circles); seen from the side, no line where the
  // formed skins' arcs meet (as in the 3D view), only the nose's and the ends'
  async 'drawing-formed-blade'() {
    const k = window.app.kernel, bad = [];
    const d = M.newDoc(), s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    Object.assign(s, {
      points: [{ id: 'p1', x: 0, y: 220 }, { id: 'p2', x: 155, y: 275 }],
      curves: [{ id: 'c1', type: 'line', p1: 'p1', p2: 'p2', construction: true }], constraints: [],
      airfoils: [{ id: 'a1', line: 'c1', spec: { kind: 'clarky', t: 13.8 }, sharpTE: true, flip: false, swap: false, noseR: 4.5, open: true }],
    });
    d.features.push(s, M.createFeature(d, 'smExtrude', { sketch: s.id, depth: 180, thickness: 2.5, side: 'one', radius: 2, trimAt: 'start' }));
    const r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: JSON.stringify(r.errors) };
    const views = await k.request('drawingViews', { doc: JSON.stringify(d), views: [{ id: 'end', dir: [0, 1, 0], up: [0, 0, -1] }, { id: 'side', dir: [0, 0, 1], up: [0, 1, 0] }] });
    const end = views.find((v) => v.id === 'end'), side = views.find((v) => v.id === 'side');
    // end on: the arcs of the outline seen (about 25 a skin side), the big flat ones among them
    const arcs = end.edges.filter((e) => e.k === 'v' && e.g.t === 'a');
    if (arcs.length < 40 || !arcs.some((e) => e.g.r > 1000)) bad.push(`end view: ${arcs.length} arcs, largest R${Math.round(Math.max(0, ...arcs.map((e) => e.g.r)))}`);
    // from the side: the lines up the blade (180 long, along the view's y)
    const up = side.edges.filter((e) => e.g.t === 'l' && Math.abs(e.g.a[0] - e.g.b[0]) < 1e-3 && Math.abs(Math.abs(e.g.a[1] - e.g.b[1]) - 180) < 0.5);
    // (the nose's lines are within 5 of x 0, the trimmed skin's end at 138, the tail at 154 to 155; none between)
    const mid = up.filter((e) => e.g.a[0] > 8 && e.g.a[0] < 135);
    if (mid.length || up.length < 4) bad.push(`side view: lines up the blade at x ${up.map((e) => e.g.a[0].toFixed(1)).join(' ')}`);
    // (and the ends' outlines still drawn: lines across at the bottom and top, each made of the arcs seen edge on)
    const across = (y) => side.edges.filter((e) => e.k === 'v' && e.g.t === 'l' && Math.abs(e.g.a[1] - y) < 1e-3 && Math.abs(e.g.b[1] - y) < 1e-3).reduce((t, e) => t + Math.abs(e.g.a[0] - e.g.b[0]), 0);
    if (!(across(0) > 100 && across(180) > 100)) bad.push(`side view: ${across(0).toFixed(1)} and ${across(180).toFixed(1)} mm of line across the ends`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `end on ${arcs.length} arcs; from the side ${up.length} lines up the blade` };
  },

  // a diameter dimension as a leader only: one arrow onto the circle and no line across it (the usual one has two
  // arrows and its line through the centre); a radius as a leader only: onto the arc, no line from the centre
  async 'drawing-diameter-leader'() {
    const D = await import('/js/drawing.js');
    const dwg = D.newDrawing();
    dwg.views.push({ id: 'v1', type: 'model', model: 'm1', sheet: 's1', orient: 'front', x: 100, y: 100, scale: null });
    const a = { id: 'a1', type: 'dim', kind: 'diameter', view: 'v1', sheet: 's1', c: [0, 0], r: 20, pos: [40, -40] };
    const arrows = (ps) => ps.filter((p) => p.t === 'poly' && p.fill).length;
    // (the closest any line comes to the circle's centre, on the sheet: [100, 100])
    const nearest = (ps) => Math.min(...ps.filter((p) => p.t === 'line').map(({ a: p, b: q }) => {
      const d = [q[0] - p[0], q[1] - p[1]], t = Math.max(0, Math.min(1, ((100 - p[0]) * d[0] + (100 - p[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])));
      return Math.hypot(p[0] + t * d[0] - 100, p[1] + t * d[1] - 100);
    }));
    const full = D.annPrims(dwg, a, {}), lead = D.annPrims(dwg, { ...a, leaderOnly: true }, {});
    // (a radius: from its centre as usual; leader only, onto the arc and no nearer the centre)
    const ra = { ...a, kind: 'radius' }, rFull = D.annPrims(dwg, ra, {}), rLead = D.annPrims(dwg, { ...ra, leaderOnly: true }, {});
    const ok = arrows(full) === 2 && nearest(full) < 1e-6 && arrows(lead) === 1 && nearest(lead) > 19.9 && D.dimText(dwg, { ...a, leaderOnly: true }) === D.dimText(dwg, a)
      && nearest(rFull) < 1e-6 && arrows(rLead) === 1 && nearest(rLead) > 19.9;
    return ok ? { ok: true, detail: `across: ${arrows(full)} arrows through the centre; leader: ${arrows(lead)} arrow, ${nearest(lead).toFixed(1)} from it; radius leader ${nearest(rLead).toFixed(1)} from it` }
      : { ok: false, detail: `across ${arrows(full)} arrows, ${nearest(full)}; leader ${arrows(lead)} arrows, ${nearest(lead)}; radius ${nearest(rFull)}, leader ${arrows(rLead)} arrows, ${nearest(rLead)}` };
  },

  // motion studies: gear A turned two full turns (72 steps) carries gear B (−360°) and the rack (2π·10·2 mm) with
  // it, past the half turn one jump couldn't do; a Distance mate driven from 10 to 40 mm
  async 'motion-study'() {
    const A = await import('/js/assembly.js');
    const { motionFrames } = await import('/js/motion.js');
    const THREE = await import('three');
    const ax = (p, d, r) => ({ kind: 'axis', p, d, r });
    const pl = (p, n) => ({ kind: 'plane', p, n });
    const comp = (id, fixed = false, pos = [0, 0, 0]) => ({ id, part: 'p', name: id, pos, rot: [0, 0, 0, 1], fixed });
    const doc = {
      components: [comp('base', true), comp('ga'), comp('gb', false, [30, 0, 0]), comp('rack', false, [0, -10, 0])],
      mates: [
        { id: 'm1', name: 'Concentric1', type: 'concentric', a: { comp: 'base', ...ax([0, 0, 0], [0, 0, 1]) }, b: { comp: 'ga', ...ax([0, 0, 0], [0, 0, 1], 10) } },
        { id: 'm2', name: 'Coincident1', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'ga', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm3', name: 'Concentric2', type: 'concentric', a: { comp: 'base', ...ax([30, 0, 0], [0, 0, 1]) }, b: { comp: 'gb', ...ax([0, 0, 0], [0, 0, 1], 20) } },
        { id: 'm4', name: 'Coincident2', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'gb', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm5', name: 'Coincident3', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b: { comp: 'rack', ...pl([0, 0, 0], [0, 0, 1]) } },
        { id: 'm6', name: 'Coincident4', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, -10, 0], [0, 1, 0]) }, b: { comp: 'rack', ...pl([0, 0, 0], [0, 1, 0]) } },
      ],
    };
    const byId = (id) => doc.components.find((c) => c.id === id);
    const poseOf = (id) => { const c = byId(id); return { p: c.pos.slice(), q: new THREE.Quaternion(...c.rot) }; };
    const worldRef = (r) => { const ps = poseOf(r.comp); const v = (x) => new THREE.Vector3(...x).applyQuaternion(ps.q).toArray(); return { kind: r.kind, p: v(r.p).map((x, i) => x + ps.p[i]), n: r.n && v(r.n), d: r.d && v(r.d), r: r.r }; };
    const gear = { id: 'g', name: 'Gear1', type: 'gear', side: 1, value: 0.5, a: doc.mates[0].b, b: doc.mates[2].b };
    const rack = { id: 'r', name: 'Rack1', type: 'rack', side: 1, value: 2 * Math.PI * 10, a: doc.mates[0].b, b: { comp: 'rack', ...ax([0, 0, 0], [1, 0, 0]) } };
    gear.ref = A.mechRef(gear, poseOf, worldRef); rack.ref = A.mechRef(rack, poseOf, worldRef);
    doc.mates.push(gear, rack);
    A.solveAssembly(doc);
    const study = { driver: { kind: 'turn', comp: 'ga', mate: 'm1', side: 'b', amount: 720 }, steps: 72 };
    const r = motionFrames(doc, study, (v, o) => A.solveAssembly(v, o));
    // gear B's total turn: summed over the frames (it passes ±180° on the way)
    let turnB = 0;
    const ang = (q) => 2 * Math.atan2(q[2], q[3]);
    for (let i = 1; i < r.frames.length; i++) {
      const qa = r.frames[i - 1].find((f) => f.id === 'gb').rot, qb = r.frames[i].find((f) => f.id === 'gb').rot;
      let d = ang(qb) - ang(qa); while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      turnB += d;
    }
    const rackX = r.frames[r.frames.length - 1].find((f) => f.id === 'rack').pos[0];
    // a Distance mate driven: two blocks on a rail
    const doc2 = { components: [comp('a', true), comp('b', false, [10, 0, 0])], mates: [
      { id: 'd1', name: 'Distance1', type: 'distance', value: 10, side: 1, align: 1, a: { comp: 'a', ...pl([0, 0, 0], [1, 0, 0]) }, b: { comp: 'b', ...pl([0, 0, 0], [1, 0, 0]) } },
      { id: 'd2', name: 'Lock-ish', type: 'parallel', align: 1, a: { comp: 'a', ...pl([0, 0, 0], [0, 1, 0]) }, b: { comp: 'b', ...pl([0, 0, 0], [0, 1, 0]) } },
    ] };
    const r2 = motionFrames(doc2, { driver: { kind: 'mate', mate: 'd1', to: 40 }, steps: 10 }, (v, o) => A.solveAssembly(v, o));
    const bx = r2.frames[r2.frames.length - 1].find((f) => f.id === 'b').pos[0];
    // (clearance from display meshes: two 10 mm cubes 25 apart along X are 15 apart; the second turned 45° about Z is
    // 15 − 5(√2 − 1) from the first, its edge nearest)
    const C = await import('/js/collide.js');
    const cube = (() => { const v = [], t = []; for (const x of [0, 10]) for (const y of [0, 10]) for (const z of [0, 10]) v.push(x - 5, y - 5, z - 5); for (const f of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) t.push(f[0], f[1], f[2], f[0], f[2], f[3]); return { vertices: Float32Array.from(v), triangles: Uint32Array.from(t), faceGroups: [] }; })();
    const Mx = (x, deg = 0) => new THREE.Matrix4().makeRotationZ((deg * Math.PI) / 180).setPosition(x, 0, 0);
    const c1 = C.meshesDistance(cube, Mx(0), cube, Mx(25)).d, c2 = C.meshesDistance(cube, Mx(0), cube, Mx(25, 45)).d;
    const clearOk = Math.abs(c1 - 15) < 1e-6 && Math.abs(c2 - (20 - 5 * Math.SQRT2)) < 1e-5;
    if (!clearOk) return { ok: false, detail: `clearance ${c1} and ${c2}` };
    const ok = !r.error && r.done === 72 && Math.abs((turnB * 180) / Math.PI + 360) < 0.01 && Math.abs(rackX - 2 * Math.PI * 10 * 2) < 0.01 && !r2.error && Math.abs(bx - 40) < 1e-4;
    return ok ? { ok: true, detail: `720° of gear A → B ${r6((turnB * 180) / Math.PI)}°, rack ${r6(rackX)} mm; Distance mate 10 → ${r6(bx)} mm; clearances 15 and ${r6(c2)} mm` }
      : { ok: false, detail: `error ${r.error}, done ${r.done}, B ${(turnB * 180) / Math.PI}°, rack ${rackX}; mate: ${r2.error} b ${bx}` };
  },

  // mechanical mates: a hinge (concentric + touching faces) turns free and stops at its limit; a universal joint at
  // 30° turns the second shaft unevenly (≈4.1° ahead or behind at 45°, level again at 90° and after a whole turn); a
  // linear coupler slides one block twice the other's (the other way when reversed); a motion study with two drivers
  // moves both at once; each type has its group and icon
  async 'mechanical-mates'() {
    const A = await import('/js/assembly.js');
    const { motionFrames } = await import('/js/motion.js');
    const { ICONS } = await import('/js/icons.js');
    const THREE = await import('three');
    const ax = (p, d, r) => ({ kind: 'axis', p, d, r });
    const pl = (p, n) => ({ kind: 'plane', p, n });
    const comp = (id, fixed = false, pos = [0, 0, 0]) => ({ id, part: 'p', name: id, pos, rot: [0, 0, 0, 1], fixed });
    const bad = [];
    const tools = (doc) => {
      const byId = (id) => doc.components.find((c) => c.id === id);
      const poseOf = (id) => { const c = byId(id); return { p: c.pos.slice(), q: new THREE.Quaternion(...c.rot) }; };
      const worldRef = (r) => { const ps = poseOf(r.comp); const v = (x) => new THREE.Vector3(...x).applyQuaternion(ps.q).toArray(); return { kind: r.kind, p: v(r.p).map((x, i) => x + ps.p[i]), n: r.n && v(r.n), d: r.d && v(r.d), r: r.r }; };
      const turn = (id, axis, deg) => { const c = byId(id), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis), (deg * Math.PI) / 180).multiply(new THREE.Quaternion(...c.rot)); c.rot = [q.x, q.y, q.z, q.w]; };
      const angle = (id, axis) => { const q = byId(id).rot; return (2 * Math.atan2(q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2], q[3]) * 180) / Math.PI; };
      return { byId, poseOf, worldRef, turn, angle };
    };
    // (a hinge: a lid on a base about Z, 5 mm up to start; then limited to ±45° and turned 80°)
    {
      const doc = { components: [comp('base', true), comp('lid', false, [0, 0, 5])], mates: [] };
      const T = tools(doc);
      const h = { id: 'h', name: 'Hinge1', type: 'hinge', a: { comp: 'base', ...ax([0, 0, 0], [0, 0, 1], 4) }, b: { comp: 'lid', ...ax([0, 0, 0], [0, 0, 1], 4) }, a2: { comp: 'base', ...pl([0, 0, 0], [0, 0, 1]) }, b2: { comp: 'lid', ...pl([0, 0, 0], [0, 0, -1]) } };
      Object.assign(h, A.jointRefs(h, T.poseOf('base'), T.poseOf('lid'), T.worldRef(h.a), T.worldRef(h.b)));
      doc.mates.push(h);
      const r1 = A.solveAssembly(doc);
      T.turn('lid', [0, 0, 1], 30);
      const r2 = A.solveAssembly(doc), a2 = T.angle('lid', [0, 0, 1]);
      Object.assign(h, { limit: true, min: -45, max: 45 });
      T.turn('lid', [0, 0, 1], 50);
      const r3 = A.solveAssembly(doc), a3 = T.angle('lid', [0, 0, 1]);
      if (!r1.ok || Math.abs(T.byId('lid').pos[2]) > 1e-6 || !r2.ok || Math.abs(a2 - 30) > 1e-4 || r1.dofs.get('lid') !== 1 || !r3.ok || Math.abs(a3 - 45) > 1e-3) bad.push(`hinge: z ${T.byId('lid').pos[2]} (dofs ${r1.dofs.get('lid')}), turned 30 → ${a2}, 80 against ±45 → ${a3} (${r1.ok}/${r2.ok}/${r3.ok})`);
    }
    // (a universal joint: shaft A along X, shaft B 30° off it in XY, meeting at the origin; A turned a whole turn)
    let uj = '';
    {
      const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6), dB = [c30, s30, 0];
      const doc = { components: [comp('base', true), comp('sa'), comp('sb')], mates: [
        { id: 'c1', name: 'Concentric1', type: 'concentric', a: { comp: 'base', ...ax([0, 0, 0], [1, 0, 0]) }, b: { comp: 'sa', ...ax([0, 0, 0], [1, 0, 0], 5) } },
        { id: 'p1', name: 'Coincident1', type: 'coincident', align: 1, a: { comp: 'base', ...pl([-50, 0, 0], [1, 0, 0]) }, b: { comp: 'sa', ...pl([-50, 0, 0], [1, 0, 0]) } },
        { id: 'c2', name: 'Concentric2', type: 'concentric', a: { comp: 'base', ...ax([0, 0, 0], dB) }, b: { comp: 'sb', ...ax([0, 0, 0], dB, 5) } },
        { id: 'p2', name: 'Coincident2', type: 'coincident', align: 1, a: { comp: 'base', ...pl(dB.map((x) => 50 * x), dB) }, b: { comp: 'sb', ...pl(dB.map((x) => 50 * x), dB) } },
      ] };
      const T = tools(doc);
      const u = { id: 'u', name: 'Universal Joint1', type: 'universal', a: doc.mates[0].b, b: doc.mates[2].b };
      Object.assign(u, A.jointRefs(u, T.poseOf('sa'), T.poseOf('sb'), T.worldRef(u.a), T.worldRef(u.b)));
      doc.mates.push(u);
      const r0 = A.solveAssembly(doc);
      const r = motionFrames(doc, { driver: { kind: 'turn', comp: 'sa', mate: 'c1', side: 'b', amount: 360 }, steps: 72 }, (v, o) => A.solveAssembly(v, o));
      const tw = (f, d) => 2 * Math.atan2(f.rot[0] * d[0] + f.rot[1] * d[1] + f.rot[2] * d[2], f.rot[3]);
      let tb = 0;
      const outAt = [];
      for (let i = 1; i < r.frames.length; i++) {
        let d = tw(r.frames[i].find((f) => f.id === 'sb'), dB) - tw(r.frames[i - 1].find((f) => f.id === 'sb'), dB);
        while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        tb += d; outAt[i] = (tb * 180) / Math.PI;
      }
      // (a Cardan joint at 30°: tan θ2 = tan θ1 · cos 30° or / cos 30°, so 40.9° or 49.1° at 45°)
      const dev = Math.abs(Math.abs(outAt[9]) - 45);
      uj = `at 45° → ${r6(Math.abs(outAt[9]))}°, 90° → ${r6(Math.abs(outAt[18]))}°, 360° → ${r6(Math.abs(outAt[72]))}°`;
      if (!r0.ok || r.error || r.done !== 72 || Math.abs(dev - 4.1066) > 0.02 || Math.abs(Math.abs(outAt[18]) - 90) > 0.01 || Math.abs(Math.abs(outAt[72]) - 360) > 0.01) bad.push(`universal joint: ${r0.ok}, ${r.error}, done ${r.done}, ${uj}`);
    }
    // (a linear coupler: block a on a rail along X, b on one along Y, ratio 2; c on a rail along Z, driven too)
    {
      const rail = (id, n1, n2) => [
        { id: id + '1', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], n1) }, b: { comp: id, ...pl([0, 0, 0], n1) } },
        { id: id + '2', type: 'coincident', align: 1, a: { comp: 'base', ...pl([0, 0, 0], n2) }, b: { comp: id, ...pl([0, 0, 0], n2) } },
        { id: id + '3', type: 'parallel', align: 1, a: { comp: 'base', ...pl([0, 0, 0], n1.map((x, i) => (i === 0 ? n2[1] * n1[2] - n2[2] * n1[1] : i === 1 ? n2[2] * n1[0] - n2[0] * n1[2] : n2[0] * n1[1] - n2[1] * n1[0]))) }, b: { comp: id, ...pl([0, 0, 0], n1.map((x, i) => (i === 0 ? n2[1] * n1[2] - n2[2] * n1[1] : i === 1 ? n2[2] * n1[0] - n2[0] * n1[2] : n2[0] * n1[1] - n2[1] * n1[0]))) } },
      ];
      const doc = { components: [comp('base', true), comp('a'), comp('b'), comp('c')], mates: [...rail('a', [0, 1, 0], [0, 0, 1]), ...rail('b', [1, 0, 0], [0, 0, 1]), ...rail('c', [1, 0, 0], [0, 1, 0])] };
      const T = tools(doc);
      const k = { id: 'k', name: 'Linear Coupler1', type: 'coupler', side: 1, value: 2, a: { comp: 'a', ...ax([0, 0, 0], [1, 0, 0]) }, b: { comp: 'b', ...ax([0, 0, 0], [0, 1, 0]) } };
      k.ref = A.mechRef(k, T.poseOf, T.worldRef);
      doc.mates.push(k);
      const ch = A.mateChoices(T.worldRef(k.a), T.worldRef(k.b));
      T.byId('a').pos[0] = 10;
      const r1 = A.solveAssembly(doc, { pinned: new Set(['a']) }), y1 = T.byId('b').pos[1];
      k.side = -1; k.ref = A.mechRef(k, T.poseOf, T.worldRef);
      T.byId('a').pos[0] = 15;
      const r2 = A.solveAssembly(doc, { pinned: new Set(['a']) }), y2 = T.byId('b').pos[1];
      if (!ch.includes('coupler') || !r1.ok || Math.abs(y1 - 20) > 1e-5 || !r2.ok || Math.abs(y2 - 10) > 1e-5) bad.push(`coupler: choices ${ch}, a 10 → b ${y1}; reversed, a +5 → b ${y2}`);
      // (two drivers: a slid 10 more (b follows, 10 back), c slid 15 up, at once)
      const st = { driver: { kind: 'slide', comp: 'a', mate: 'k', side: 'a', amount: 10 }, more: [{ kind: 'slide', comp: 'c', mate: 'c3', side: 'b', amount: 15 }], steps: 5 };
      const r = motionFrames(doc, st, (v, o) => A.solveAssembly(v, o)), last = r.frames[r.frames.length - 1], at = (id) => last.find((f) => f.id === id).pos;
      if (r.error || r.done !== 5 || Math.abs(at('a')[0] - 25) > 1e-5 || Math.abs(at('b')[1] - (10 - 20)) > 1e-5 || Math.abs(Math.abs(at('c')[2]) - 15) > 1e-5) bad.push(`two drivers: ${r.error}, a ${at('a')}, b ${at('b')}, c ${at('c')}`);
      st.more.push({ kind: 'slide', comp: 'a', mate: 'k', side: 'a', amount: 5 });
      if (!/moved by another driver/.test(motionFrames(doc, st, (v, o) => A.solveAssembly(v, o)).error || '')) bad.push('a component driven twice is not refused');
    }
    // (every type in a group of the Mate panel, with an icon of its own)
    const lost = Object.entries(A.MATE_TYPES).filter(([, t]) => !A.MATE_GROUPS.some(([g]) => g === t.group) || !ICONS[t.icon]).map(([k]) => k);
    const axes = A.mateChoices(ax([0, 0, 0], [0, 0, 1], 5), ax([10, 0, 0], [0, 0, 1], 5));
    if (lost.length || !['hinge', 'universal', 'gear', 'screw', 'coupler'].every((t) => axes.includes(t))) bad.push(`types without a group or icon: ${lost}; two cylinders offer ${axes}`);
    return { ok: !bad.length, detail: bad.length ? bad.join('; ') : `hinge free and stopped at 45°; universal joint ${uj}; coupler 2:1 and reversed; two drivers at once` };
  },

  // more kernels at once: an assembly of six different (slow) parts built side by side, faster than in one kernel
  // and with the same meshes
  async 'parallel-kernels'(parts) {
    const a = window.app, pool = a.kernelPool;
    if (!pool) return { ok: false, detail: 'no kernel pool' };
    const base = JSON.parse(parts.find((p) => p.name === 'dimple-pattern').json);
    // (six different parts: the dimple pattern with other counts; `salt` keeps them from earlier builds)
    const make = (salt) => [0, 1, 2, 3, 4, 5].map((i) => { const d = JSON.parse(JSON.stringify(base)); d.name = `Ball${i}`; for (const f of d.features) if (f.type === 'cpattern') f.count = 18 + i * 2 + salt; return d; });
    const build = async (docs) => {
      a.newAssembly(); await wait(300); closeModals();
      const asm = a.drawing;
      const ids = docs.map((d) => asm.addPart(d, null, null));
      for (const [i, pid] of ids.entries()) { asm.doc.components.push({ id: 'c' + i, part: pid, name: `Ball${i}<1>`, pos: [i * 80, 0, 0], rot: [0, 0, 0, 1], fixed: !i, hidden: false }); }
      const t0 = performance.now();
      await asm.loadParts();
      const ms = performance.now() - t0;
      const tris = asm.doc.components.map((c) => asm.geo(c)?.mesh?.triangles?.length || 0);
      return { ms, tris };
    };
    const size = pool.size;
    pool.size = 1;
    const one = await build(make(0));
    pool.size = Math.max(2, size);
    const many = await build(make(0).map((d, i) => { d.features.find((f) => f.type === 'cpattern').count += 1000; d.features.find((f) => f.type === 'cpattern').count -= 1000; d.name += 'b'; return d; }));
    pool.size = size;
    // (the second set is the same geometry under other names: the same meshes, built again)
    const same = JSON.stringify(one.tris) === JSON.stringify(many.tris) && one.tris.every((n) => n > 0);
    // (the speed is only checked on a PC with 8 threads or more: on a small shared machine such as the 4-thread CI
    // runner, which also draws the view in software, the time of a second kernel varies too much from run to run)
    const big = (navigator.hardwareConcurrency || 4) >= 8;
    const faster = !big || many.ms < one.ms * 0.8;
    return same && faster ? { ok: true, detail: `6 parts: ${Math.round(one.ms)} ms in 1 kernel, ${Math.round(many.ms)} ms in ${Math.max(2, size)} (${pool.stats().started} started)${big ? '' : '; speed not checked on this small machine'}` }
      : { ok: false, detail: `same ${same} (${JSON.stringify(one.tris)} / ${JSON.stringify(many.tris)}), ${Math.round(one.ms)} ms vs ${Math.round(many.ms)} ms` };
  },

  // standard parts: a 9 mm hole through a 10 mm plate picked → an M8 bolt, 20 mm long (through it with room for a nut), in it (mated concentric
  // and seated on the plate's top); a second one reuses the part; a nut and a bearing build too
  async 'standard-parts'() {
    const a = window.app;
    const S = await import('/js/stdparts.js');
    const p = M.newDoc(); p.name = 'Plate';
    const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
    Object.assign(s, { points: [...pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), { id: 'p5', x: 0, y: 0 }], curves: [...pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), { id: 'c5', type: 'circle', c: 'p5', r: 4.5, construction: false }], constraints: [] });
    p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 }));
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    await asm.addComponent(asm.addPart(p, null, null));
    const plate = asm.doc.components[0];
    await until(() => asm.geo(plate)?.mesh, 30000);
    // (at once, not animated: the hole's end is the one facing the camera, and a view left from before, e.g. a
    // sketch's, faces neither end)
    asm.vp.setStandardView('iso', false);
    const mesh = asm.geo(plate).mesh, gi = mesh.faceGroups.findIndex((g) => g.surf?.t === 'CYLINDER');
    const sf = mesh.faceGroups[gi].surf;
    const ref = { comp: plate.id, kind: 'axis', p: sf.p, d: sf.d, r: sf.r, face: gi, gi: `0:f${gi}`, what: 'Cylindrical face' };
    const hole = asm.holeOf(ref);
    const fit = S.fitToHole('hexBolt', 2 * hole.r, hole.depth);
    const bolt = await asm.insertStdPart('hexBolt', fit.size, fit.length, 'steel', hole);
    await until(() => asm.geo(bolt)?.mesh, 30000);
    const mates = asm.doc.mates.filter((m) => m.b.comp === bolt.id).map((m) => m.type).sort().join(',');
    const r3 = (v) => v.map((x) => Math.round(x * 1000) / 1000).join(',');
    // (the mates are solved after its mesh comes: under load that can be a moment later)
    await until(() => r3(bolt.pos) === '0,10,0' || null, 5000);
    const placed = r3(bolt.pos) === '0,10,0' && r3(bolt.rot) === '0,0,0,1';
    const bbox = asm.geo(bolt).box, bh = Math.round((bbox.max[1] - bbox.min[1]) * 100) / 100;
    const bolt2 = await asm.insertStdPart('hexBolt', fit.size, fit.length, 'steel', null);
    const nut = await asm.insertStdPart('hexNut', 'M8', null, 'steel', null);
    const brg = await asm.insertStdPart('bearing', '6204', null, 'steel', null);
    await until(() => [bolt2, nut, brg].every((c) => asm.geo(c)?.mesh), 30000);
    const parts = asm.doc.parts.length;
    const ok = fit.size === 'M8' && fit.length === 20 && Math.abs(hole.depth - 10) < 1e-3 && hole.face.face !== undefined && mates === 'coincident,concentric'
      && asm.solveOk && placed && bh === 25.3 && parts === 4 && bolt2.part === bolt.part;
    return ok ? { ok: true, detail: `Ø9 × 10 hole → ${fit.size}×${fit.length}, mated (${mates}), at ${r3(bolt.pos)}, ${bh} mm tall; ${parts} parts for 5 components` }
      : { ok: false, detail: `fit ${JSON.stringify(fit)}, depth ${hole.depth}, face ${hole.face.face}, mates ${mates}, solved ${asm.solveOk}, pos ${r3(bolt.pos)} rot ${r3(bolt.rot)}, height ${bh}, parts ${parts}` };
  },

  // macros: one run builds a plate with four holes (one undo step); a recording of features added, changed and
  // undone, and of a command, plays back into a new part as the same features
  async 'macros'() {
    const a = window.app, mc = a.macros;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const idx0 = a.history.idx;
    const r = await mc.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 120, 80));
await rc.extrude(p, 10);
const h = await rc.sketch('top', (s) => { for (const x of [-1, 1]) for (const y of [-1, 1]) s.circle(x * 50, y * 30, 4.5); });
await rc.cut(h, 10);
const b = await rc.rebuild();
rc.log(b.bodies, b.errors.length);`, 'test');
    const vol = async () => { const m = await a.kernel.request('measure', { refs: [{ kind: 'body', id: a.result.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
    const v1 = await vol(), want = 120 * 80 * 10 - 4 * Math.PI * 4.5 * 4.5 * 10;
    const ran = r.ok && r.log[0] === '1 0' && a.doc.features.length === 4 && Math.abs(v1 - want) < 1 && a.history.idx === idx0 + 1;
    // recording
    a.newDocument(); await wait(200);
    mc.startRecording();
    const d = a.doc, sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    const S = await import('/js/sketchmodel.js');
    S.addCircle(sk, S.addPoint(sk, 0, 0), 15);
    M.insertFeature(d, sk); a.commit();
    mc.note('Features ▸ Extrude…');
    const ex = M.createFeature(d, 'extrude', { sketch: sk.id, depth: 30 });
    M.insertFeature(d, ex); a.commit();
    const ch = M.createFeature(d, 'chamfer', { distance: 1 });
    M.insertFeature(d, ch); a.commit();
    a.undo();
    mc.note('Zoom to Fit');
    M.findFeature(a.doc, ex.id).depth = 40; a.commit();
    mc.note('Isometric');
    await a.rebuild();
    const code = mc.stopRecording();
    document.querySelectorAll('.modal-back').forEach((x) => x.remove());
    const v2 = await vol();
    a.newDocument(); await wait(200);
    const r2 = await mc.run(code, 'recorded');
    await wait(100);
    const v3 = r2.ok ? await vol() : 0;
    const types = a.doc.features.map((f) => f.type).join(',');
    const recOk = r2.ok && types === 'sketch,extrude' && M.findFeature(a.doc, a.doc.features[1].id).depth === 40 && Math.abs(v3 - v2) < 1e-6
      && code.includes('await rc.command("Isometric");') && !code.includes('"Extrude"') && code.includes('rc.remove(') && code.includes('rc.set(');
    return ran && recOk ? { ok: true, detail: `plate ${Math.round(v1)} mm³ in one undo step; recorded ${code.split('\n').length - 2} lines, played back: ${types}, ${Math.round(v3)} mm³` }
      : { ok: false, detail: `run ${JSON.stringify(r)}, ${a.history.idx - idx0} steps, vol ${v1} vs ${want}; playback ${JSON.stringify(r2)} types ${types}, vol ${v3} vs ${v2}; code:\n${code}` };
  },

  // auto dimensions: a 120 × 80 × 10 plate with four Ø9 holes in three standard views → each overall size once,
  // one "4× Ø9", the holes' positions from the edges; a second run adds nothing
  async 'auto-dimension'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const r = await a.macros.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 120, 80));
await rc.extrude(p, 10);
const h = await rc.sketch('top', (s) => { for (const x of [-1, 1]) for (const y of [-1, 1]) s.circle(x * 50, y * 30, 4.5); });
await rc.cut(h, 10);`, 'plate');
    if (!r.ok) return { ok: false, detail: 'plate: ' + r.error };
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Auto dims', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    await until(() => ed.doc.views.length === 3 && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    const Dm = await import('/js/drawing.js');
    const n1 = ed.autoDimension();
    const dims = ed.doc.anns.filter((x) => x.type === 'dim');
    const lin = dims.filter((x) => x.kind === 'linear').map((x) => Math.round(Dm.dimValue(ed.doc, x) * 1000) / 1000).sort((p, q) => p - q);
    const dia = dims.filter((x) => x.kind === 'diameter').map((x) => Dm.dimText(ed.doc, x));
    const n2 = ed.autoDimension();
    const ok = JSON.stringify(lin) === JSON.stringify([10, 10, 10, 70, 80, 110, 120]) && JSON.stringify(dia) === JSON.stringify(['4× Ø9']) && n1 === 8 && n2 === 0;
    return ok ? { ok: true, detail: `${n1} dimensions: ${lin.join(', ')} and ${dia.join(', ')}; again: ${n2}` }
      : { ok: false, detail: `added ${n1} (${lin.join(', ')} | ${dia.join(', ')}), again ${n2}` };
  },

  // BOM columns: parts' custom properties in the assembly's bill of materials and as BOM table columns on its
  // drawing, with a column of values typed into the table; a part's drawing takes its number from Part Number
  async 'bom-columns'() {
    const a = window.app;
    const box = (name, w, h, props) => {
      const p = M.newDoc(); p.name = name; p.customProps = props;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-w / 2, -w / 2], [w / 2, -w / 2], [w / 2, w / 2], [-w / 2, w / 2]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: h }));
      return p;
    };
    const base = box('Base', 60, 5, [{ name: 'Part Number', value: 'PN-100' }, { name: 'Vendor', value: 'Acme' }]);
    const pin = box('Pin', 8, 20, [{ name: 'Part Number', value: 'PN-200' }, { name: 'Finish', value: 'Zinc' }]);
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const pb = asm.addPart(base, null, null), pp = asm.addPart(pin, null, null);
    await asm.addComponent(pb); await asm.addComponent(pp); await asm.addComponent(pp);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const B = await import('/js/bom.js'), Dm = await import('/js/drawing.js');
    const names = B.bomPropNames(asm.doc).join(',');
    asm.showBOM();
    const win = document.querySelector('.modal-back table.bom')?.textContent || '';
    closeModals();
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'BOM cols', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    ed.addBOM();
    const ann = ed.doc.anns.find((x) => x.type === 'bom');
    const rows = B.bomRows(ed.doc.models[0].doc);
    const pinRow = rows.find((r) => r.name === 'Pin');
    ann.cols = [{ key: 'item', title: 'ITEM', w: 12 }, { key: 'prop:Part Number', title: 'PART NO.', w: 30 }, { key: 'name', title: 'PART', w: 40 }, { key: 'qty', title: 'QTY', w: 11 }, { key: 'text', title: 'NOTES', w: 30, values: { [pinRow.key]: 'press fit' } }];
    ed.changed();
    const texts = Dm.annPrims(ed.doc, ann, {}).filter((p) => p.t === 'text').map((p) => p.text);
    const tableOk = ['PART NO.', 'NOTES', 'PN-100', 'PN-200', 'press fit', 'Pin', '2'].every((t) => texts.includes(t)) && !texts.includes('MATERIAL');
    // a drawing of the pin part: its number from Part Number
    const pi = a.tabs.findIndex((t) => t.kind !== 'drawing');
    if (pi >= 0) await a.activateTab(pi);
    a.newDocument(); await wait(200);
    Object.assign(a.doc, JSON.parse(JSON.stringify(pin))); a.commit(); await a.rebuild();
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Pin drawing', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const num = a.drawing.doc.props.number;
    const ok = names === 'Part Number,Vendor,Finish' && win.includes('Vendor') && win.includes('Acme') && win.includes('Zinc') && tableOk && num === 'PN-200';
    return ok ? { ok: true, detail: `properties ${names}; table ${texts.slice(0, 6).join(' | ')}…; drawing number ${num}` }
      : { ok: false, detail: `names ${names}; window ${win.slice(0, 120)}; table ${texts.join(' | ')}; number ${num}` };
  },

  // the dark theme: View ▸ Theme ▸ Dark turns the window and the 3D view dark (fully defined sketch lines light),
  // Light turns it back; the choice is kept in the preferences
  async 'dark-theme'() {
    const a = window.app, T = await import('/js/theme.js');
    const bg = () => getComputedStyle(document.body).backgroundColor;
    const light = bg(), before = a.ui.prefs?.theme;
    a.ui.menuDefs().View.find((x) => /Theme ▸ .*Dark/.test(x.label)).action();
    await wait(50);
    const dark = bg(), vp = getComputedStyle(document.getElementById('viewport')).backgroundImage, kept = a.ui.prefs.theme;
    const sk = T.sketchDefined(), menu = a.ui.menuDefs().View.find((x) => /● Dark/.test(x.label));
    a.ui.setTheme(before || 'light');
    await wait(50);
    const back = bg();
    const lum = (c) => { const m = c.match(/\d+/g).map(Number); return (m[0] + m[1] + m[2]) / 3; };
    const ok = lum(dark) < 60 && lum(light) > 180 && back === light && /rgb\(4[0-9], 5[0-9], 6[0-9]\)|44, 53, 66/.test(vp) && kept === 'dark' && sk === 0xe5e7eb && !!menu;
    return ok ? { ok: true, detail: `window ${light} → ${dark} → ${back}` } : { ok: false, detail: `bg ${light} / ${dark} / ${back}, viewport ${vp.slice(0, 80)}, kept ${kept}, sketch ${sk.toString(16)}, menu ${!!menu}` };
  },

  // languages: View ▸ Language ▸ Deutsch shows the menus, ribbon and dialogs in German (labels in parts too);
  // commands keep their English names for macros; English again afterwards
  async 'languages'() {
    const a = window.app, I = await import('/js/i18n.js');
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    // (the ribbon's Features tab, whatever a test before left open: a new part when only drawings are)
    if (a.mode === 'drawing') { await a.newDocument(); closeModals(); }
    if (a.mode === 'sketch') await a.exitSketch(true);
    a.ui.cmTab = 'features';
    const before = I.language();
    await a.ui.setLang('de');
    await wait(50);
    const menubar = [...document.querySelectorAll('#menubar > button[data-menu]')].map((b) => b.textContent).join(',');
    const ribbon = document.getElementById('cm-buttons').innerText.replace(/\u00ad/g, '');
    const parts = I.t('Features ▸ Fillet…'), counted = I.t('Mates (2)'), kept = I.t('Some text nobody wrote');
    a.ui.modal('Bill of Materials', 'bom', '<p>x</p>', [{ label: 'Close' }]);
    const modal = document.querySelector('.modal-back:last-child .modal-h span')?.textContent.replace(/\u00ad/g, '') + '|' + document.querySelector('.modal-back:last-child .modal-f button')?.textContent;
    closeModals();
    const r = await a.macros.run(`await rc.command('Zoom to Fit');`, 'cmd');
    await a.ui.setLang(before === 'en' ? 'en' : before);
    await wait(50);
    const back = document.querySelector('#menubar > button[data-menu]')?.textContent;
    const ok = menubar === 'Datei,Bearbeiten,Ansicht,Einfügen,Extras,Hilfe' && ribbon.includes('Verrundung') && ribbon.includes('Extrusion') && parts === 'Features ▸ Verrundung…'
      && counted === 'Verknüpfungen (2)' && kept === 'Some text nobody wrote' && modal === 'Stückliste|Schließen' && r.ok && back === 'File';
    return ok ? { ok: true, detail: `${menubar}; ${parts}; ${modal}; macro command ok; back to ${back}` }
      : { ok: false, detail: `menubar ${menubar}; ribbon has Verrundung ${ribbon.includes('Verrundung')} (mode ${a.mode}, tab ${a.ui.cmTab}: ${ribbon.slice(0, 80)}); ${parts}; ${counted}; ${modal}; macro ${JSON.stringify(r)}; back ${back}` };
  },

  // STEP round trip: a test part exported as STEP and imported into a new part gives the same solid (volume,
  // area, faces and edges)
  async 'step-closed-shells'(parts) {
    // a STEP part written as a surface model (closed shells, no solid, as some programs write theirs): read as a
    // solid, the same volume; an open shell in the same file stays a surface
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    try {
      const src = JSON.parse(parts.find((p) => p.name === 'holes').json);
      const r0 = await k.rebuild(src, null, null);
      const v0 = (await k.request('measure', { refs: [{ kind: 'body', id: r0.body.bodies[0].id }] })).items?.[0]?.volume;
      let text = new TextDecoder().decode(await k.exportBody('step', null, { name: 'holes' }));
      const brep = text.match(/#(\d+)\s*=\s*MANIFOLD_SOLID_BREP\s*\(\s*'([^']*)'\s*,\s*#(\d+)\s*\)/);
      if (!brep) return { ok: false, detail: 'no solid in the STEP written' };
      text = text.replace(brep[0], `#${brep[1]} = SHELL_BASED_SURFACE_MODEL('${brep[2]}', (#${brep[3]}))`).replace(/ADVANCED_BREP_SHAPE_REPRESENTATION/g, 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION');
      const d = M.newDoc(); d.name = 'surface model';
      d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'shells.step', data: text }));
      const r1 = await k.rebuild(d, null, null);
      const solids = (r1.body?.bodies || []).filter((b) => b.kind === 'solid'), surfs = (r1.body?.bodies || []).filter((b) => b.kind === 'surface');
      const v1 = solids.length ? (await k.request('measure', { refs: [{ kind: 'body', id: solids[0].id }] })).items?.[0]?.volume : null;
      const ok = solids.length === 1 && !surfs.length && Math.abs(v1 - v0) <= 1e-6 * v0;
      return ok ? { ok: true, detail: `closed shell read as a solid, volume ${r6(v1)} as written` }
        : { ok: false, detail: `${solids.length} solids, ${surfs.length} surfaces, volume ${v1} (written ${v0}), errors ${JSON.stringify(r1.errors)}` };
    } finally { k.dispose(); }
  },

  async 'step-roundtrip'(parts) {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    const src = JSON.parse(parts.find((p) => p.name === 'holes').json);
    // (a kernel of its own: the app's coalesces rebuilds, and one the app makes meanwhile would answer this one's)
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    try {
      const r0 = await k.rebuild(src, null, null);
      const m = async (r) => { const x = await k.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] }); return x.items?.[0] || x; };
      const g0 = await m(r0), b0 = r0.body.bodies[0];
      const bytes = await k.exportBody('step', null, { name: 'holes' });
      const text = new TextDecoder().decode(bytes);
      const d = M.newDoc(); d.name = 'reimported';
      d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'holes.step', data: text, name: 'holes' }));
      const r1 = await k.rebuild(d, null, null);
      const g1 = r1.body?.bodies?.length ? await m(r1) : {};
      const b1 = r1.body?.bodies?.[0] || {};
      const same = (x, y) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x));
      const ok = text.startsWith('ISO-10303-21') && r1.errors.length === 0 && same(g1.volume, g0.volume) && same(g1.area, g0.area) && b0.faceCount > 0 && b1.faceCount === b0.faceCount && b1.edgeCount === b0.edgeCount;
      return ok ? { ok: true, detail: `${Math.round(text.length / 1024)} kB of STEP; volume ${r6(g1.volume)}, ${b1.faceCount} faces, ${b1.edgeCount} edges, as before` }
        : { ok: false, detail: `errors ${JSON.stringify(r1.errors)}; volume ${g1.volume} vs ${g0.volume}, area ${g1.area} vs ${g0.area}, faces ${b1.faceCount}/${b0.faceCount}, edges ${b1.edgeCount}/${b0.edgeCount}` };
    } finally { k.dispose(); }
  },

  // a big assembly: 3 parts placed 40 times each (120 components) loads, counts right in the bill of materials and
  // exports as one STEP assembly with each part once
  async 'big-assembly'(parts) {
    const a = window.app;
    const docs = ['plate-features', 'holes', 'shell-box'].map((n) => JSON.parse(parts.find((p) => p.name === n).json));
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const ids = docs.map((d) => asm.addPart(d, null, null));
    let n = 0;
    ids.forEach((pid, j) => { for (let i = 0; i < 40; i++) asm.doc.components.push({ id: 'c' + ++n, part: pid, name: `${docs[j].name}<${i + 1}>`, pos: [(i % 8) * 160, j * 120, Math.floor(i / 8) * 120], rot: [0, 0, 0, 1], fixed: n === 1, hidden: false }); });
    const t0 = performance.now();
    await asm.loadParts();
    const ms = Math.round(performance.now() - t0);
    const built = asm.doc.components.every((c) => asm.geo(c)?.mesh);
    const B = await import('/js/bom.js');
    const rows = B.bomRows(asm.doc);
    const r = await (a.kernelPool || a.kernel).request('exportAssemblySTEP', { doc: JSON.stringify(asm.exportDoc()) }, 'asm-parts');
    const ok = built && rows.length === 3 && rows.every((x) => x.qty === 40) && r.parts === 3 && r.components === 120;
    return ok ? { ok: true, detail: `120 components of 3 parts loaded in ${ms} ms; BOM 3 × 40; STEP: ${r.parts} parts, ${r.components} placed` }
      : { ok: false, detail: `built ${built}, BOM ${JSON.stringify(rows.map((x) => [x.name, x.qty]))}, STEP ${JSON.stringify({ parts: r.parts, comps: r.components })}` };
  },

  // Report a Problem: the text shown first (editable); Open GitHub Issue opens the new-issue page filled in with
  // it (here caught instead of opened); nothing else is sent
  async 'report-problem'() {
    const a = window.app, P = (await import('/js/platform.js')).platform;
    const keep = P.openUrl;
    let opened = null;
    P.openUrl = async (u) => { opened = u; return true; };
    try {
      await a.ui.reportProblem('');
      const ti = document.querySelector('.report-issue .ri-title'), tb = document.querySelector('.report-issue .ri-body');
      ti.value = 'Problem: the fillet fails';
      tb.value += '\nIt happens with a 0.1 mm edge.';
      [...document.querySelectorAll('.modal-f button')].find((b) => b.textContent === 'Open GitHub Issue').click();
      await wait(20);
    } finally { P.openUrl = keep; closeModals(); }
    const u = opened ? new URL(opened) : null;
    const ok = !!u && u.origin + u.pathname === 'https://github.com/Labs9119/RazorCAD/issues/new' && u.searchParams.get('title') === 'Problem: the fillet fails'
      && u.searchParams.get('body').includes('It happens with a 0.1 mm edge.') && u.searchParams.get('body').includes('**Report**');
    return ok ? { ok: true, detail: `${opened.length} characters: ${u.searchParams.get('title')}` } : { ok: false, detail: `opened ${opened}` };
  },

  // the fonts that come with RazorCAD: sketch text in Arial (not there in the test browser) is made in DejaVu Sans,
  // text in DejaVu Serif builds as it is, and drawing text in Times New Roman gets DejaVu Serif's metrics
  async 'bundled-fonts'() {
    const a = window.app, F = await import('/js/fonts.js'), P = (await import('/js/platform.js')).platform;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const r = await a.macros.run(`
const s = await rc.add('sketch', { plane: { ref: 'top' }, nextSid: 3, texts: [
  { id: 't1', text: 'RAZOR', x: -40, y: 0, h: 12, font: 'Arial', bold: true, italic: false, angle: 0 },
  { id: 't2', text: 'cad', x: 20, y: 0, h: 12, font: 'DejaVu Serif', bold: false, italic: true, angle: 0 }] });
await rc.extrude(s, 2);
const b = await rc.rebuild();
rc.log(b.bodies, b.errors.length);`, 'text');
    const vol = r.ok && a.result.bodies.length ? (await a.kernel.request('measure', { refs: a.result.bodies.map((b) => ({ kind: 'body', id: b.id })) })) : null;
    const v = vol ? (vol.items || [vol]).reduce((s, x) => s + (x.volume || 0), 0) : 0;
    const m = await F.loadDrawingFont('Times New Roman', false, (file) => P.fontData(file));
    const fams = await a.fontFamilies();
    const ok = r.ok && Number(r.log[0]?.split(' ')[1]) === 0 && a.result.bodies.length >= 1 && v > 100 && !!m?.metrics && F.fallbackFamily('Courier New') === 'DejaVu Sans Mono' && fams.includes('DejaVu Serif');
    return ok ? { ok: true, detail: `text extruded (${a.result.bodies.length} bodies, ${Math.round(v)} mm³); drawing font metrics from DejaVu Serif; ${fams.length} families offered` }
      : { ok: false, detail: `run ${JSON.stringify(r)}, bodies ${a.result.bodies.length}, volume ${v}, metrics ${!!m?.metrics}, families ${fams.join(',')}` };
  },

  // standard parts, round two: every type builds as one solid; a bolt with a washer under its head and a washer and
  // nut on the far side goes into all four holes of a plate; a hole ending on a round bar (no flat face there) keeps
  // its seat when the hole is moved
  async 'standard-parts-2'() {
    const a = window.app, S = await import('/js/stdparts.js'), k = a.kernel;
    const bad = [];
    for (const t of S.STD_TYPES) {
      const sp = S.makeStdPart(t.id, t.sizes[Math.floor(t.sizes.length / 2)], null, 'steel');
      const r = await k.rebuild(sp.doc, null, null);
      // (a bearing is two rings)
      if (r.errors.length || (r.body?.bodies || []).length !== (t.id === 'bearing' ? 2 : 1)) bad.push(`${t.id}: ${r.errors.map(([, m]) => m).join('; ') || (r.body?.bodies || []).length + ' bodies'}`);
    }
    const box = (name, geo, more) => { const p = M.newDoc(); p.name = name; const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } }); Object.assign(s, geo, { constraints: [] }); p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: 10 })); more?.(p); return p; };
    const pts = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
    const plate = box('Plate', { points: [...pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), ...[[-20, -10], [20, -10], [20, 10], [-20, 10]].map(([x, y], i) => ({ id: 'h' + i, x, y }))],
      curves: [...pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), ...[0, 1, 2, 3].map((i) => ({ id: 'k' + i, type: 'circle', c: 'h' + i, r: 4.5, construction: false }))] });
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    await asm.addComponent(asm.addPart(plate, null, null));
    const pc = asm.doc.components[0];
    await until(() => asm.geo(pc)?.mesh, 30000);
    asm.vp.setStandardView('iso', false); // (at once: the hole's end facing the camera is the one used)
    const mesh = asm.geo(pc).mesh, gi = mesh.faceGroups.findIndex((g) => g.surf?.t === 'CYLINDER');
    const sf = mesh.faceGroups[gi].surf;
    const hole = asm.holeOf({ comp: pc.id, kind: 'axis', p: sf.p, d: sf.d, r: sf.r, face: gi, gi: `0:f${gi}`, what: 'Cylindrical face' });
    const others = asm.matchingHoles(hole).length;
    const set = S.setParts('hexBolt', 'M8'), extra = 2 * S.heightOf(...set.washer) + S.heightOf(...set.nut);
    const L = S.fitLength('hexBolt', 'M8', hole.depth, extra);
    await asm.insertStdPart('hexBolt', 'M8', L, 'steel', hole, { washer: true, nut: true, all: true });
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const count = (re) => asm.doc.components.filter((c) => re.test(c.name)).length;
    const y = (re) => [...new Set(asm.doc.components.filter((c) => re.test(c.name)).map((c) => Math.round(c.pos[1] * 1000) / 1000))].sort((p, q) => p - q).join('/');
    const stackOk = others === 3 && L === 25 && count(/^Hex Bolt/) === 4 && count(/^Washer/) === 8 && count(/^Hex Nut/) === 4 && asm.doc.mates.length === 32 && asm.solveOk
      && y(/^Hex Bolt/) === '11.6' && y(/^Hex Nut/) === '-1.6' && y(/^Washer/) === '0/10';
    // (bolts, washers and nuts seated in clearance holes do not collide)
    const clashes = asm.collisions();
    // a cross hole in a round bar: its end is on the curved surface, a plane of its own, kept up when the hole moves
    const bar = M.newDoc(); bar.name = 'Bar';
    const s1 = M.createFeature(bar, 'sketch', { plane: { ref: 'right' } }); Object.assign(s1, { points: [{ id: 'p1', x: 0, y: 0 }], curves: [{ id: 'c1', type: 'circle', c: 'p1', r: 15, construction: false }], constraints: [] });
    const s2 = M.createFeature(bar, 'sketch', { plane: { ref: 'top' } }); Object.assign(s2, { points: [{ id: 'p1', x: 10, y: 0 }], curves: [{ id: 'c1', type: 'circle', c: 'p1', r: 4, construction: false }], constraints: [] });
    bar.features.push(s1, M.createFeature(bar, 'extrude', { sketch: s1.id, depth: 40, end: 'midplane' }), s2, M.createFeature(bar, 'extrude', { sketch: s2.id, op: 'cut', end: 'through2' }));
    const pb = asm.addPart(bar, null, null);
    await asm.addComponent(pb);
    const bc = asm.doc.components[asm.doc.components.length - 1];
    await until(() => asm.geo(bc)?.mesh, 30000);
    const bm = asm.geo(bc).mesh, bgi = bm.faceGroups.findIndex((g) => g.surf?.t === 'CYLINDER' && Math.abs(g.surf.r - 4) < 1e-6);
    const bs = bm.faceGroups[bgi].surf;
    const bh = asm.holeOf({ comp: bc.id, kind: 'axis', p: bs.p, d: bs.d, r: bs.r, face: bgi, gi: `x:f${bgi}`, what: 'Cylindrical face' });
    const own = !!bh.face.holeEnd;
    const pin = await asm.insertStdPart('dowelPin', 'Ø8', 20, 'steel', bh, {});
    const seatMate = asm.doc.mates.find((m) => m.b.comp === pin.id && m.type === 'coincident');
    const before = seatMate.a.p.map((v) => Math.round(v * 1000) / 1000).join(',');
    // (the part changed, as when it is saved again: a new copy of it)
    const nd = JSON.parse(JSON.stringify(asm.part(pb).doc)), hs = nd.features.find((f) => f.id === s2.id);
    hs.points[0].x = 20; hs.rev = M.newRev();
    asm.part(pb).doc = nd;
    await asm.loadParts();
    const after = seatMate.a.p.map((v) => Math.round(v * 1000) / 1000).join(',');
    const moved = Math.abs(seatMate.a.p[0] - before.split(',').map(Number)[0]) > 9.99 || Math.abs(seatMate.a.p[2] - before.split(',').map(Number)[2]) > 9.99;
    const ok = !bad.length && stackOk && !clashes.length && own && moved;
    return ok ? { ok: true, detail: `${S.STD_TYPES.length} types build; 4 holes × (washer, M8×${L}, washer, nut), 32 mates; bar hole end ${before} → ${after}` }
      : { ok: false, detail: `bad ${bad.join(' | ')}; clashes ${JSON.stringify(clashes.slice(0, 4))}; others ${others}, L ${L}, bolts ${count(/^Hex Bolt/)}, washers ${count(/^Washer/)}, nuts ${count(/^Hex Nut/)}, mates ${asm.doc.mates.length}, solved ${asm.solveOk}, y bolt ${y(/^Hex Bolt/)} nut ${y(/^Hex Nut/)} washer ${y(/^Washer/)}; own end ${own}; ${before} → ${after}` };
  },

  // equations shared across an assembly: two parts made 5 thick by their own `thickness` variable are made 12
  // thick by the assembly's `thickness = 2*base` (base = 6); a part without the variable is left; undo puts it back
  async 'assembly-equations'() {
    const a = window.app;
    const box = (name, w, eq) => {
      const p = M.newDoc(); p.name = name; if (eq) p.equations = [{ name: 'thickness', expr: '5' }];
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[0, 0], [w, 0], [w, 20], [0, 20]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: eq ? 'thickness' : 5 }));
      return p;
    };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const parts = [box('Left', 30, true), box('Right', 50, true), box('Spacer', 10, false)].map((d) => asm.addPart(d, null, null));
    for (const p of parts) await asm.addComponent(p);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const h = (c) => { const b = asm.geo(c).box; return Math.round((b.max[1] - b.min[1]) * 1000) / 1000; };
    const hs = () => asm.doc.components.map(h).join('/');
    const before = hs();
    const has = asm.partsWithVariable('thickness').join(',');
    asm.showEquations();
    await wait(200);
    const rowsBefore = document.querySelectorAll('.modal .grid tr').length;
    closeModals();
    asm.begin();
    asm.doc.equations = [{ name: 'base', expr: '6', drive: false }, { name: 'thickness', expr: '2*base' }];
    const n = asm.applyEquationLinks();
    await asm.loadParts(); asm.solve(); asm.change();
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh && asm.geo(c).box), 30000);
    await until(() => hs() !== before, 30000);
    const after = hs();
    // the dialog lists both variables and who they drive
    asm.showEquations();
    await wait(200);
    const txt = document.querySelector('.modal .grid')?.textContent || '';
    closeModals();
    asm.undo();
    await until(() => hs() === before, 30000);
    const undone = hs();
    const ok = before === '5/5/5' && has === 'Left,Right' && n === 2 && after === '12/12/5' && /Left, Right/.test(txt) && /12/.test(txt) && rowsBefore === 1 && undone === '5/5/5';
    return ok ? { ok: true, detail: `heights ${before} → ${after} (thickness = 2*base drives Left, Right), undo ${undone}` }
      : { ok: false, detail: `before ${before}, has ${has}, n ${n}, after ${after}, undo ${undone}, rows ${rowsBefore}, dialog "${txt.slice(0, 200)}"` };
  },

  // collision detection: a pin in its hole (the same radius, its end inside the hole) and a block resting on the
  // plate do not collide; the block pushed 2 mm into the plate does. Dragging with Stop at Collisions brings the
  // block up to the plate and no further, and a motion study that lowers it stops at the step before it reaches the plate.
  async 'collision-detection'() {
    const a = window.app;
    const part = (name, loops, depth) => {
      const p = M.newDoc(); p.name = name;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [], curves = [];
      for (const l of loops) {
        if (l.r) { pts.push({ id: 'q' + pts.length, x: l.c[0], y: l.c[1] }); curves.push({ id: 'k' + curves.length, type: 'circle', c: pts[pts.length - 1].id, r: l.r, construction: false }); continue; }
        const b = pts.length;
        l.forEach(([x, y], i) => pts.push({ id: 'q' + (b + i), x, y }));
        l.forEach((_, i) => curves.push({ id: 'k' + curves.length, type: 'line', p1: 'q' + (b + i), p2: 'q' + (b + (i + 1) % l.length), construction: false }));
      }
      Object.assign(s, { points: pts, curves, constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth }));
      return p;
    };
    const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const ps = [part('Plate', [rect(-30, -20, 30, 20), { c: [0, 0], r: 5 }], 10), part('Pin', [{ c: [0, 0], r: 5 }], 6), part('Block', [rect(15, -5, 25, 5)], 8)].map((d) => asm.addPart(d, null, null));
    for (const p of ps) await asm.addComponent(p);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const [plate, pin, block] = asm.doc.components;
    const place = (c, y) => { c.pos = [0, y, 0]; c.rot = [0, 0, 0, 1]; };
    place(plate, 0); place(pin, 2); place(block, 10);
    const ys = asm.doc.components.map((c) => c.pos[1] + asm.geo(c).box.min[1]).join('/');
    const clear = asm.collisions();
    place(block, 8);
    const hit = asm.collisions();
    // a drag that would push it in: held where it was clear
    const ui = a.ui, mode0 = ui.prefs?.collide;
    (ui.prefs ||= {}).collide = 'stop';
    place(block, 10.5);
    const d = { start: asm.doc.components.map((c) => ({ pos: c.pos.slice(), rot: c.rot.slice() })) };
    d.free = d.start; d.overlap = new Set();
    block.pos = [0, 9.5, 0]; asm.dragCollisions(d);
    const stopY = block.pos[1];
    const okStop = Math.abs(block.pos[1] - 10) < 0.01 && (asm.clash || []).length === 2;
    block.pos = [0, 10.2, 0]; asm.dragCollisions(d);
    const okFree = Math.abs(block.pos[1] - 10.2) < 1e-9 && !asm.clash;
    if (mode0 === undefined) delete ui.prefs.collide; else ui.prefs.collide = mode0;
    // a motion study lowering the block 1 mm a step from 14: it reaches the plate at step 4 (y = 10 just touches)
    place(block, 14);
    const { MotionTool } = await import('/js/motion.js');
    const mt = new MotionTool(asm);
    mt.study = { collide: true, stopAtCollision: true };
    mt.before = JSON.stringify({ comps: asm.doc.components, mates: asm.doc.mates });
    const snap = (y) => asm.doc.components.map((c) => ({ id: c.id, pos: c === block ? [0, y, 0] : c.pos.slice(), rot: c.rot.slice() }));
    mt.frames = [14, 13, 12, 11, 10, 9, 8].map(snap);
    const cl = mt.findClashes();
    const okMotion = mt.firstClash?.step === 5 && mt.frames.length === 5 && /Block/.test(mt.firstClash.names) && Math.abs(block.pos[1] - 14) < 1e-9 && cl.get(5)?.length === 2;
    asm.clash = null;
    const ok = ys === '0/2/10' && clear.length === 0 && hit.length === 1 && /Plate/.test(hit[0].join()) && /Block/.test(hit[0].join()) && okStop && okFree && okMotion;
    return ok ? { ok: true, detail: `pin in hole and block on plate clear; block 2 mm in: ${hit[0].join(' × ')}; drag stopped at ${stopY.toFixed(3)} (the plate at 10); motion stops before step ${mt.firstClash.step}` }
      : { ok: false, detail: `ys ${ys}; clear ${JSON.stringify(clear)}; hit ${JSON.stringify(hit)}; stop ${okStop} free ${okFree} (y ${block.pos[1]}); motion ${JSON.stringify(mt.firstClash)} frames ${mt.frames.length}` };
  },

  // assembly features: an M8 hole made in the assembly at two points through two stacked plates (10 and 12 thick)
  // cuts both (Ø9), the parts' own documents unchanged; a hex bolt, washers and a nut go in each (M8×35, no
  // collisions), and the kernel's assembly (drawings, exports) has the holes too. A rectangular cut through both
  // takes 20×10 out of each; undo puts it back; the bottom plate moved, its holes move with the top one's.
  async 'assembly-features'() {
    const a = window.app, { meshVolume } = await import('/js/bom.js'), { asmPartFeatures } = await import('/js/asmcuts.js');
    const plate = (name, t) => {
      const p = M.newDoc(); p.name = name;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: t }));
      return p;
    };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const docs = [plate('Top', 10), plate('Bottom', 12)];
    for (const d of docs) await asm.addComponent(asm.addPart(d, null, null));
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const [top, bot] = asm.doc.components;
    top.pos = [0, 12, 0]; bot.pos = [0, 0, 0]; top.rot = [0, 0, 0, 1]; bot.rot = [0, 0, 0, 1];
    asm.change();
    const built = () => asm.doc.components.every((c) => asm.geo(c)?.mesh);
    const vol = (c) => Math.round(meshVolume(asm.geo(c).mesh));
    asm.startAsmFeature('hole');
    const ht = asm.holeTool;
    ht.f.at = { comp: top.id, n: [0, 1, 0], pts: [[-20, 10, 0], [20, 10, 0]], u: [1, 0, 0] };
    ht.fast = { kind: 'hexBolt', washer: true, nut: true };
    ht.detect();
    const roles = ht.f.comps.map((e) => e.role).join(',');
    await ht.ok();
    await until(built, 30000);
    const cyl = (c) => asm.geo(c).mesh.faceGroups.filter((g) => g.surf?.t === 'CYLINDER').map((g) => g.surf.r.toFixed(2)).join(',');
    const cnt = (re) => asm.doc.components.filter((c) => re.test(c.name)).length;
    const holes = cyl(top) === '4.50,4.50' && cyl(bot) === '4.50,4.50' && Math.abs(vol(top) - (24000 - 2 * Math.PI * 4.5 ** 2 * 10)) < 10;
    const untouched = docs.every((d) => d.features.length === 2) && asm.doc.parts.every((p) => !p.doc.features.some((f) => f.type === 'hole'));
    const fast = cnt(/^Hex Bolt M8×35/) === 2 && cnt(/^Washer/) === 4 && cnt(/^Hex Nut/) === 2 && asm.solveOk && !asm.collisions().length;
    const r = await (a.kernelPool || a.kernel).request('asmInterference', { doc: JSON.stringify(asm.doc) }, 'asm-parts');
    const plates = new Set([top.id, bot.id]), kernelOk = !r.pairs.some((x) => plates.has(x.a.split('/')[0]) || plates.has(x.b.split('/')[0]));
    // (the last component tapped: its hole is tapped M8, the first plain clearance)
    const tl = asmPartFeatures({ ...asm.doc, asmFeatures: [{ ...asm.doc.asmFeatures[0], tapLast: true }] });
    const tapOk = tl.get(top.id)[0].holeType === 'simple' && tl.get(bot.id)[0].holeType === 'tapped' && tl.get(bot.id)[0].thread === 'M8';
    // a rectangular cut through both
    const v0 = vol(top);
    asm.startAsmFeature('cut');
    const ct = asm.holeTool;
    ct.f.at = { comp: top.id, n: [0, 1, 0], pts: [[0, 10, 0]], u: [1, 0, 0] };
    ct.detect();
    await ct.ok();
    await until(() => built() && vol(top) !== v0, 30000);
    const vCut = [vol(top), vol(bot)], cutOk = Math.abs(vCut[0] - (v0 - 2000)) < 2 && Math.abs(vCut[1] - (24000 * 1.2 - 2 * Math.PI * 4.5 ** 2 * 12 - 2400)) < 10;
    asm.undo();
    await until(() => built() && vol(top) === v0, 30000);
    const undoOk = vol(top) === v0 && asm.doc.asmFeatures.length === 1;
    // the bottom plate moved 5 along x: its holes are where the top one's are (undo put new components in)
    const bot2 = asm.doc.components[1];
    bot2.pos = [5, 0, 0];
    asm.change();
    await until(() => built() && /-25|15/.test(asm.geo(bot2).mesh.faceGroups.filter((g) => g.surf?.t === 'CYLINDER').map((g) => g.surf.p[0].toFixed(0)).join()), 30000);
    const xs = asm.geo(bot2).mesh.faceGroups.filter((g) => g.surf?.t === 'CYLINDER').map((g) => Math.round(g.surf.p[0])).sort((p, q) => p - q).join(',');
    const ok = roles === 'first,last' && holes && untouched && fast && kernelOk && tapOk && cutOk && undoOk && xs === '-25,15';
    return ok ? { ok: true, detail: `2 × M8 normal (Ø9) through both plates, 2 × (washer, M8×35, washer, nut); cut 20×10 through both, undone; bottom moved: its holes at x ${xs}` }
      : { ok: false, detail: `roles ${roles}; holes ${holes} (${cyl(top)} / ${cyl(bot)}, vol ${vol(top)}); untouched ${untouched}; fast ${fast} (${asm.doc.components.map((c) => c.name).join(', ')}, clashes ${JSON.stringify(asm.collisions())}); kernel ${kernelOk} ${JSON.stringify(r.pairs)}; tap ${tapOk}; cut ${cutOk} ${vCut}; undo ${undoOk}; xs ${xs}` };
  },

  // speed mode: an assembly of a round boss and a ring (curved faces), each twice, is shown from simplified meshes —
  // far fewer triangles, the same faces (so mates and picking hold); a component selected gets its part in full;
  // speed mode off shows everything in full again.
  async 'speed-mode'() {
    const a = window.app;
    const round = (name, R, r, h) => {
      const p = M.newDoc(); p.name = name;
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      Object.assign(s, { points: [{ id: 'p1', x: 0, y: 0 }], curves: [{ id: 'c1', type: 'circle', c: 'p1', r: R, construction: false }, ...(r ? [{ id: 'c2', type: 'circle', c: 'p1', r, construction: false }] : [])], constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: h }));
      return p;
    };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const ps = [asm.addPart(round('Boss', 40, 0, 30), null, null), asm.addPart(round('Ring', 60, 45, 10), null, null)];
    for (const p of [...ps, ...ps]) await asm.addComponent(p);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    asm.flushGeometry();
    const tris = () => { asm.flushGeometry(); return asm.display.stats().triangles; };
    const faces = (c) => asm.geo(c).mesh.faceGroups.length;
    const full = tris(), f0 = asm.doc.components.map(faces).join(',');
    const after = await asm.setSpeedMode(true);
    const f1 = asm.doc.components.map(faces).join(',');
    const coarse = asm.doc.components.every((c) => asm.geo(c).coarse);
    // the ring selected: its part in full, the boss still simplified
    const ring = asm.doc.components[1];
    asm.select({ kind: 'comp', id: ring.id });
    await until(() => !asm.geo(ring).coarse, 30000);
    const mixed = !!asm.geo(asm.doc.components[0]).coarse;
    const back = await asm.setSpeedMode(false);
    const ok = after < full * 0.5 && f1 === f0 && coarse && mixed && !asm.geo(ring).coarse && back === full && !asm.doc.speedMode;
    return ok ? { ok: true, detail: `${full} → ${after} triangles shown (faces ${f0} kept); the selected ring in full; off: ${back}` }
      : { ok: false, detail: `full ${full}, speed ${after}, faces ${f0} / ${f1}, coarse ${coarse}, mixed ${mixed}, back ${back}` };
  },

  // macros in assemblies and drawings: a recording of a part inserted twice and mated plays back into a new
  // assembly as the same (2 components, 1 mate, solved); a note added to a drawing plays back into another drawing
  async 'macros-editors'() {
    const a = window.app, mc = a.macros;
    const part = M.newDoc(); part.name = 'Block';
    const s = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    part.features.push(s, M.createFeature(part, 'extrude', { sketch: s.id, depth: 15 }));
    a.newAssembly(); await wait(300); closeModals();
    let asm = a.drawing;
    mc.startRecording();
    const pid = asm.addPart(part, null, null);
    await asm.addComponent(pid); await asm.addComponent(pid);
    const [c1, c2] = asm.doc.components;
    await until(() => asm.geo(c2)?.mesh, 30000);
    asm.begin();
    asm.doc.mates.push({ id: asm.uid('m'), name: 'Coincident1', type: 'coincident', align: -1, side: 1, value: null, a: { comp: c1.id, kind: 'plane', p: [0, 15, 0], n: [0, 1, 0], what: 'Face' }, b: { comp: c2.id, kind: 'plane', p: [0, 0, 0], n: [0, -1, 0], what: 'Face' } });
    asm.solve(); asm.change('Mate added');
    const code = mc.stopRecording();
    closeModals();
    a.newAssembly(); await wait(300); closeModals();
    asm = a.drawing;
    const r = await mc.run(code, 'asm');
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const top = asm.doc.components[1];
    const asmOk = r.ok && asm.doc.parts.length === 1 && asm.doc.components.length === 2 && asm.doc.mates.length === 1 && asm.solveOk && Math.abs(top.pos[1] - 15) < 1e-6
      && asm.doc.mates[0].a.comp === asm.doc.components[0].id && asm.undoStack.length === 1;
    // a drawing: a note added
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'D1', props: {}, sheet: null });
    let ed;
    try { await a.newDrawing(); ed = a.drawing; } finally { a.ui.newDrawingSetup = keep; }
    mc.startRecording();
    ed.doc.anns.push({ id: D2.newId(ed.doc, 'a'), type: 'note', sheet: ed.sheetId, pos: [50, 50], text: 'Deburr all edges' });
    ed.changed();
    const code2 = mc.stopRecording();
    closeModals();
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'D2', props: {}, sheet: null });
    try { await a.newDrawing(); } finally { a.ui.newDrawingSetup = keep; }
    const ed2 = a.drawing;
    const r2 = await mc.run(code2, 'dwg');
    const note = ed2.doc.anns.find((x) => x.type === 'note');
    const dwgOk = r2.ok && note?.text === 'Deburr all edges' && note.sheet === ed2.sheetId;
    return asmOk && dwgOk ? { ok: true, detail: `assembly: ${code.split('\n').length - 2} lines → 2 components, 1 mate, solved, one undo step; drawing: the note` }
      : { ok: false, detail: `asm ${JSON.stringify(r)} parts ${asm.doc.parts.length} comps ${asm.doc.components.length} mates ${asm.doc.mates.length} solved ${asm.solveOk} y ${top?.pos} undo ${asm.undoStack.length}; dwg ${JSON.stringify(r2)} note ${JSON.stringify(note)}; code:\n${code.slice(0, 600)}\n${code2.slice(0, 400)}` };
  },

  // Auto Dimension options: chain style with a ±0.1 tolerance on the plate (edge → hole → hole), then ordinate
  // style (values from the corner); texts on a row do not overlap, also with holes close together
  async 'auto-dimension-styles'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const r = await a.macros.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 120, 80));
await rc.extrude(p, 10);
const h = await rc.sketch('top', (s) => { for (const x of [-50, -44, 50]) s.circle(x, 30, 2); });
await rc.cut(h, 10);`, 'plate');
    if (!r.ok) return { ok: false, detail: r.error };
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Styles', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    await until(() => ed.doc.views.length === 3 && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    const n1 = ed.autoDimension({ style: 'chain', tol: '±0.1', spread: true });
    const dims = ed.doc.anns.filter((x) => x.type === 'dim' && x.kind === 'linear');
    const vals = dims.map((x) => Math.round(D2.dimValue(ed.doc, x) * 1000) / 1000).sort((p, q) => p - q).join(',');
    const tolOk = dims.every((x) => D2.dimText(ed.doc, x).endsWith(' ±0.1'));
    // (texts on one row: no two overlap)
    const th = ed.doc.settings?.textH || 3.5;
    let overlap = 0;
    for (const v of ed.doc.views) for (const o of ['h', 'v']) {
      const rows = new Map();
      for (const x of dims.filter((d) => d.view === v.id && d.orient === o)) { const k = Math.round(x.pos[o === 'h' ? 1 : 0] * 1000); if (!rows.has(k)) rows.set(k, []); rows.get(k).push(x); }
      for (const list of rows.values()) {
        const iv = list.map((x) => { const w = D2.textWidth(D2.dimText(ed.doc, x), th), c = x.pos[o === 'h' ? 0 : 1]; return [c - w / 2, c + w / 2]; }).sort((p, q) => p[0] - q[0]);
        for (let i = 1; i < iv.length; i++) if (iv[i][0] < iv[i - 1][1]) overlap++;
      }
    }
    ed.undo();
    const n2 = ed.autoDimension({ style: 'ordinate', tol: '', spread: true });
    const ords = ed.doc.anns.filter((x) => x.type === 'ordinate');
    // (the view with the holes: the most ordinate values)
    const top = [...ed.doc.views].sort((p, q) => ords.filter((x) => x.view === q.id).length - ords.filter((x) => x.view === p.id).length)[0];
    const xvals = ords.filter((x) => x.view === top?.id && x.axis === 'x').map((x) => Math.round(Math.abs(x.p[0] - x.o[0]) * 1000) / 1000).sort((p, q) => p - q).join(',');
    const ok = vals === '6,10,10,70,80,94,120' && tolOk && overlap === 0 && n1 === 8 && xvals === '0,10,16,110,120' && n2 > 8;
    return ok ? { ok: true, detail: `chain: ${vals} (±0.1), no overlaps; ordinate: x ${xvals}` }
      : { ok: false, detail: `chain ${n1}: ${vals}, tol ${tolOk}, overlaps ${overlap}; ordinate ${n2}: x ${xvals}` };
  },

  // Check Drawing: a new drawing of a plate with three Ø4 holes lists the empty title block fields, the views with no
  // dimensions and the sizes not dimensioned (overall sizes, 3× Ø4); a hole callout gives the diameter; after Auto
  // Dimension (chain style) and the title block filled in nothing is left to fix; a note whose view was deleted is
  // reported.
  async 'drawing-check'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const r = await a.macros.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 120, 80));
await rc.extrude(p, 10);
const h = await rc.sketch('top', (s) => { for (const x of [-50, -44, 50]) s.circle(x, 30, 2); });
await rc.cut(h, 10);`, 'plate');
    if (!r.ok) return { ok: false, detail: r.error };
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'Check', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    await until(() => ed.doc.views.length === 3 && ed.doc.views.every((v) => (ed.geos.get(v.id)?.edges?.length || 0) > 0), 60000, 250);
    for (const k of ['title', 'number', 'drawnBy', 'material']) ed.doc.props[k] = '';
    const texts = (res, lv) => res.items.filter((x) => !lv || x.level === lv).map((x) => x.text);
    const r1 = ed.checkDrawingDialog();
    const shown = document.querySelectorAll('.modal .dc-item').length;
    closeModals();
    const t1 = texts(r1);
    const tb = ['Title', 'Drawing No.', 'Drawn', 'Material'].every((l) => t1.includes(`${l} is empty`));
    const noDims = t1.filter((t) => / has no dimensions$/.test(t)).length;
    const hole = t1.find((t) => /hole Ø4 \(3× holes\) has no diameter/.test(t));
    const sizes = t1.filter((t) => /the overall (width|height) \((120|80|10)\)/.test(t)).length;
    // a hole callout for them
    const hv = ed.doc.views.find((v) => r1.items.some((x) => x.view === v.id && /hole Ø4/.test(x.text)));
    ed.doc.anns.push({ id: D2.newId(ed.doc, 'a'), type: 'note', sheet: hv.sheet, view: hv.id, leader: [0, 0], text: '3× Ø4 THRU ALL', h: 3.5, pos: [10, 10] });
    const r2 = checkDrawing(ed.doc, ed.geos);
    const calloutOk = !texts(r2).some((t) => /hole Ø4/.test(t));
    // (chain dimensions give the hole positions as well as baseline ones)
    ed.autoDimension({ style: 'chain' });
    Object.assign(ed.doc.props, { title: 'Plate', number: 'P-100', drawnBy: 'Test', material: 'Steel', date: '2026-10-21', revision: 'A', company: 'Co', finish: 'None', tolerance: 'ISO 2768-m' });
    const r3 = checkDrawing(ed.doc, ed.geos);
    const clean = !r3.items.some((x) => x.level !== 'info');
    ed.doc.anns.push({ id: D2.newId(ed.doc, 'a'), type: 'note', sheet: hv.sheet, view: 'gone', text: 'x', h: 3.5, pos: [0, 0] });
    const r4 = checkDrawing(ed.doc, ed.geos);
    const orphan = texts(r4, 'error').some((t) => /view that was deleted/.test(t));
    ed.doc.anns.pop();
    const covered = t1.filter((t) => / has no dimensions \(its sizes are given in other views\)$/.test(t)).length;
    const ok = tb && noDims === 2 && covered === 1 && !!hole && sizes >= 3 && shown === r1.items.length && calloutOk && clean && orphan;
    return ok ? { ok: true, detail: `${r1.items.length} found (${texts(r1, 'error').length} to fix); after the callout, Auto Dimension and the title block: ${r3.items.length} notes (${texts(r3).join('; ')})` }
      : { ok: false, detail: `tb ${tb}, noDims ${noDims}, hole ${hole}, sizes ${sizes}, shown ${shown}/${r1.items.length}, callout ${calloutOk}, clean ${clean} (${texts(r3).join('; ')}), orphan ${orphan}; first: ${t1.join(' | ')}` };
  },

  // accessibility: in an Extrude's Property panel every field has a name (its label and unit), the group headings
  // are buttons that say whether they are open and open / close with Enter, the icon buttons are named; Tab and Enter
  // on a panel button are left to it (no hiding, no OK); F6 goes round the panel, the ribbon and the view; a dialog
  // is named, takes the focus, keeps Tab inside and gives the focus back.
  async 'accessibility'() {
    const a = window.app, { focusRegion } = await import('/js/a11y.js');
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    const r = await a.macros.run(`await rc.sketch('top', (s) => s.centerRect(0, 0, 40, 20));`, 'a11y');
    if (!r.ok) return { ok: false, detail: r.error };
    const sk = a.doc.features.find((f) => f.type === 'sketch');
    a.selection = { kind: 'feature', id: sk.id };
    a.startFeature('extrude', 'add');
    await wait(400);
    const pm = document.querySelector('#pm');
    const name = (c) => c.getAttribute('aria-label') || (c.id && document.querySelector(`label[for="${c.id}"]`)?.textContent) || c.closest('label')?.textContent?.trim();
    const fields = [...pm.querySelectorAll('input, select, textarea')].filter((c) => c.getClientRects().length);
    const unnamed = fields.filter((c) => !name(c)).map((c) => c.outerHTML.slice(0, 60));
    const depth = fields.find((c) => /Depth/.test(c.getAttribute('aria-label') || ''));
    const heads = [...pm.querySelectorAll('.pm-gt')];
    const headsOk = heads.length > 0 && heads.every((h) => h.getAttribute('role') === 'button' && h.tabIndex === 0 && h.getAttribute('aria-expanded') === 'true');
    const icons = [...pm.querySelectorAll('.pm-actions button')];
    const iconsOk = icons.length >= 2 && icons.every((b) => b.getAttribute('aria-label'));
    // Enter on a heading: the group closes (not the panel's OK)
    const h = heads[0];
    h.focus();
    h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(50);
    const closedOk = h.closest('.pm-group').classList.contains('collapsed') && h.getAttribute('aria-expanded') === 'false' && a.pm?.kind === 'feature';
    h.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await wait(50);
    // Tab and Enter on the OK button: the browser's (moves the focus / presses it), not the app's shortcuts
    const okBtn = icons[0];
    okBtn.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    okBtn.dispatchEvent(tab);
    const ent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    okBtn.dispatchEvent(ent);
    const keysOk = !tab.defaultPrevented && !ent.defaultPrevented && a.pm?.kind === 'feature';
    // F6 round the window (from nowhere in particular)
    document.activeElement?.blur();
    const stops = [focusRegion(1), focusRegion(1), focusRegion(1)].map((t) => (t?.closest('#pm') ? 'pm' : t?.closest('#cm-buttons') ? 'ribbon' : t?.id === 'c' ? 'view' : t?.closest('#tree') ? 'tree' : '?')).join(',');
    a.cancelPM();
    await wait(100);
    // a dialog
    const before = document.querySelector('#cm-buttons button');
    before.focus();
    const body = document.createElement('div');
    body.innerHTML = '<input type="text"><select><option>a</option></select>';
    const m = a.ui.modal('Some Dialog', 'equations', body, [{ label: 'OK', primary: true }, { label: 'Cancel' }]);
    await wait(50);
    const dlg = document.querySelector('.modal');
    const named = dlg.getAttribute('role') === 'dialog' && dlg.getAttribute('aria-label') === 'Some Dialog';
    const inside = dlg.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    const btns = [...dlg.querySelectorAll('button')].filter((b) => b.getClientRects().length);
    btns[btns.length - 1].focus();
    const t2 = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(t2);
    const wrapped = t2.defaultPrevented && dlg.contains(document.activeElement) && document.activeElement !== btns[btns.length - 1];
    m.close();
    await wait(50);
    const restored = document.activeElement === before;
    const live = document.querySelector('#status-msg').getAttribute('role') === 'status';
    const ok = !unnamed.length && !!depth && headsOk && iconsOk && closedOk && keysOk && stops === 'pm,ribbon,view' && named && inside && wrapped && restored && live;
    return ok ? { ok: true, detail: `${fields.length} fields named (e.g. "${depth.getAttribute('aria-label')}"), ${heads.length} headings, F6 ${stops}, dialog focus in / round / back` }
      : { ok: false, detail: `unnamed ${JSON.stringify(unnamed)}, depth ${!!depth}, heads ${headsOk}, icons ${iconsOk}, closed ${closedOk}, keys ${keysOk} (tab ${tab.defaultPrevented}, enter ${ent.defaultPrevented}, pm ${a.pm?.kind}), F6 ${stops}, dialog named ${named} inside ${inside} wrapped ${wrapped} restored ${restored}, live ${live}` };
  },

  // meshing only what changed: a plate with five holes (cut one after another), its last hole moved — the main
  // kernel meshes only the faces and edges that changed, keeping the rest; its mesh is exactly what a fresh kernel
  // makes of the changed part (every vertex, normal, triangle, face group and edge point)
  async 'incremental-mesh'() {
    const a = window.app, k = a.kernel;
    const d = M.newDoc(); d.name = 'Holes';
    const s0 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
    Object.assign(s0, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    d.features.push(s0, M.createFeature(d, 'extrude', { sketch: s0.id, depth: 12 }));
    for (const [i, x] of [-36, -18, 0, 18, 36].entries()) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      Object.assign(sk, { points: [{ id: 'q1', x, y: i % 2 ? 10 : -10 }], curves: [{ id: 'k1', type: 'circle', c: 'q1', r: 4 + i, construction: false }], constraints: [] });
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, op: 'cut', end: 'through2' }));
    }
    await k.rebuild(JSON.parse(JSON.stringify(d)), null, null);
    const d2 = JSON.parse(JSON.stringify(d));
    const last = d2.features.filter((f) => f.type === 'sketch').pop();
    last.points[0].x = 40; last.rev = M.newRev();
    const inc = await k.rebuild(d2, null, null);
    const fresh = await a.kernelPool.request('rebuild', { doc: JSON.stringify({ ...d2, features: d2.features.map((f) => ({ ...f, rev: (f.rev || '') + '-fresh' })) }) });
    const A = inc.body, B = fresh.body;
    const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
    // (face ids are hash codes of where the kernel keeps each face: different in another kernel)
    const groups = JSON.stringify(A.faceGroups.map((g) => [g.start, g.count, g.surf?.t])) === JSON.stringify(B.faceGroups.map((g) => [g.start, g.count, g.surf?.t]));
    const edges = A.edges.length === B.edges.length && A.edges.every((e, i) => same(e.pts, B.edges[i].pts));
    const ok = same(A.vertices, B.vertices) && same(A.triangles, B.triangles) && same(A.normals, B.normals) && groups && edges && !inc.errors.length;
    return ok ? { ok: true, detail: `${A.faceGroups.length} faces, ${A.triangles.length / 3} triangles, ${A.edges.length} edges: the same as a fresh build (mesh ${inc.timing?.mesh} ms)` }
      : { ok: false, detail: `vertices ${A.vertices.length}/${B.vertices.length} same ${same(A.vertices, B.vertices)}, triangles ${A.triangles.length}/${B.triangles.length} same ${same(A.triangles, B.triangles)}, normals ${same(A.normals, B.normals)}, groups ${groups}, edges ${edges}, errors ${inc.errors.length}` };
  },

  // kernels by what the PC has: the budget from threads and free memory (a small, a mid-size and a big PC); each
  // open part keeps a kernel of its own, so switching back to a part needs no rebuild (every feature reused) and it
  // can build while another part is in front; a closed part's kernel is stopped; past the budget, a new part takes
  // the kernel of the part used longest ago
  async 'kernel-per-tab'() {
    const a = window.app, { kernelBudget } = await import('/js/machine.js');
    const budgets = [[{ threads: 4, freeMB: 3000 }, 2], [{ threads: 8, freeMB: 12000 }, 6], [{ threads: 8, freeMB: 5000 }, 2], [{ threads: 24, freeMB: 30000 }, 16], [{ threads: 16, freeMB: null, totalMB: 8192 }, 4]];
    const budgetOk = budgets.every(([m, n]) => kernelBudget(m) === n);
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    const keep = a.tabKernelMax;
    a.tabKernelMax = Math.max(2, keep);
    try {
      a.newDocument(); await wait(200);
      const r = await a.macros.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 60, 40)); await rc.extrude(p, 10);
const h = await rc.sketch('top', (s) => { s.circle(-20, 0, 4); s.circle(20, 0, 4); }); await rc.cut(h, 10);`, 'tab A');
      if (!r.ok) return { ok: false, detail: r.error };
      const iA = a.tabIndex, kA = a.kernel, nA = a.doc.features.length;
      a.newDocument(); await wait(200);
      const iB = a.tabIndex, kB = a.kernel;
      await a.macros.run(`await rc.extrude(await rc.sketch('top', (s) => s.centerRect(0, 0, 10, 10)), 5);`, 'tab B');
      // back to A: its own kernel, which still holds it
      await a.activateTab(iA);
      while (a.kernel.busy || a.kernel.pending) await wait(20);
      // (kernel A still holds part A: rebuilt again, every feature is reused)
      const again = await kA.rebuild(JSON.parse(JSON.stringify(a.doc)), null, null);
      const back = a.kernel === kA && again.timing?.reused === nA;
      // B closed: its kernel stopped
      await a.activateTab(iB);
      a.dirty = false; // (closed without the Save question)
      await a.closeTab(iB);
      const stopped = kB.disposed === true && a.kernel === kA;
      // only one kernel for parts: a new part borrows A's, and A rebuilds when it comes back
      a.tabKernelMax = 1;
      if (a._spareKernel) { a._spareKernel.dispose(); a._spareKernel = null; }
      const before = a.liveKernels();
      a.newDocument(); await wait(200);
      // (no new kernel: one already running, given up by the part that had it)
      const lent = before.has(a.kernel) && !a.tabs.some((t, i) => i !== a.tabIndex && t.kernel === a.kernel);
      const ok = budgetOk && kA !== kB && back && stopped && lent;
      return ok ? { ok: true, detail: `budgets ${budgets.map(([m]) => kernelBudget(m)).join('/')}; A and B each their own kernel, back to A with all ${nA} features reused; B's kernel stopped; with one, lent` }
        : { ok: false, detail: `budget ${budgetOk} (${budgets.map(([m]) => kernelBudget(m)).join('/')}), own ${kA !== kB}, back ${back} (reused ${again?.timing?.reused}/${nA}), stopped ${stopped}, lent ${lent}` };
    } finally { a.tabKernelMax = keep; }
  },

  // cuts made together: a plate with a run of cuts (holes, a slot, a linear pattern of a hole, a hole feature at
  // sketch points), then a boss (which needs the body: the waiting cuts are made first) and one more cut. Built with
  // the cuts made together and one by one (another kernel): the same volume, area, faces and edges. Editing the last
  // cut makes only its own cut again (the others remembered); a cut feature's faces are still found (highlighting);
  // the section of a sketch drawn while cuts were waiting is the same.
  async 'cuts-together'() {
    const a = window.app, k = a.kernel, pool = a.kernelPool;
    const d = M.newDoc(); d.name = 'Cuts';
    const rect = (sk, x0, y0, x1, y1) => {
      const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], b = sk.points.length;
      sk.points.push(...pts.map(([x, y], i) => ({ id: 'p' + (b + i), x, y })));
      sk.curves.push(...pts.map((_, i) => ({ id: 'c' + (b + i), type: 'line', p1: 'p' + (b + i), p2: 'p' + (b + (i + 1) % 4), construction: false })));
    };
    const sketch = (fill) => { const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }); Object.assign(sk, { points: [], curves: [], constraints: [] }); fill(sk); d.features.push(sk); return sk; };
    const circle = (sk, x, y, r) => { const id = 'q' + sk.points.length; sk.points.push({ id, x, y }); sk.curves.push({ id: 'k' + sk.curves.length, type: 'circle', c: id, r, construction: false }); };
    const base = sketch((sk) => rect(sk, -50, -30, 50, 30));
    d.features.push(M.createFeature(d, 'extrude', { sketch: base.id, depth: 20 }));
    const cuts = [];
    for (const [i, x] of [-40, -25, -10, 5, 20].entries()) {
      const sk = sketch((s2) => circle(s2, x, i % 2 ? 12 : -12, 2.5 + i * 0.5));
      const c = M.createFeature(d, 'extrude', { sketch: sk.id, op: 'cut', end: 'through2' });
      d.features.push(c); cuts.push(c);
    }
    const slot = sketch((sk) => rect(sk, 30, -20, 45, -5));
    d.features.push(M.createFeature(d, 'extrude', { sketch: slot.id, op: 'cut', depth: 6, reverse: true }));
    d.features.push(M.createFeature(d, 'lpattern', { feature: cuts[0].id, dir1: 'x', dist1: 4, count1: 3, dir2: 'none' }));
    const hp = sketch((sk) => { sk.points.push({ id: 'h1', x: 35, y: 15 }, { id: 'h2', x: 42, y: 15 }); });
    d.features.push(M.createFeature(d, 'hole', { sketch: hp.id, holeType: 'simple', size: 'custom', diameter: 3, end: 'through' }));
    // (a boss: needs the body, so the cuts so far are made first)
    const bs = sketch((sk) => rect(sk, -10, -5, 10, 5));
    const bossSketch = bs;
    d.features.push(M.createFeature(d, 'extrude', { sketch: bs.id, depth: 30 }));
    const lastSk = sketch((sk) => circle(sk, 0, 0, 2));
    const last = M.createFeature(d, 'extrude', { sketch: lastSk.id, op: 'cut', end: 'through2' });
    d.features.push(last);
    const props = async (kern, r, aff) => {
      const out = [];
      for (const b of r.body.bodies) {
        const m = aff ? await pool.request('measure', { refs: [{ kind: 'body', id: b.id }] }, aff) : await kern.request('measure', { refs: [{ kind: 'body', id: b.id }] });
        const x = m.items?.[0] || m;
        out.push(`${x.volume.toFixed(4)}/${x.area.toFixed(4)}/${b.faceCount}/${b.edgeCount}`);
      }
      return out.join(' ');
    };
    const fresh = (doc) => { const c = JSON.parse(JSON.stringify(doc)); c.features[0].rev = M.newRev(); return c; };
    const dT = fresh(d);
    const together = await k.rebuild(JSON.parse(JSON.stringify(dT)), null, null);
    const t1 = await props(k, together);
    const made = together.timing.features.filter(([n]) => /made together/.test(n)).map(([n]) => +n.match(/\d+/)[0]);
    const one = await pool.request('rebuild', { doc: JSON.stringify(fresh(d)), batchCuts: false }, 'cuts-together');
    const t0 = await props(pool, one, 'cuts-together');
    const noneOneByOne = !one.timing.features.some(([n]) => /made together/.test(n));
    // the last cut edited: only its own cut made again
    const d2 = JSON.parse(JSON.stringify(dT)); d2.features.find((f) => f.id === lastSk.id).curves[0].r = 3; d2.features.find((f) => f.id === lastSk.id).rev = M.newRev();
    const e1 = await k.rebuild(d2, null, null);
    // (the cuts the edit really made: its own only, the others remembered; counted by the kernel, as timing entries
    // carried over from the saved state can't be told from new ones)
    const madeByEdit = e1.timing.cutsMade;
    const e0 = await pool.request('rebuild', { doc: JSON.stringify(fresh(d2)), batchCuts: false }, 'cuts-together');
    const same2 = (await props(k, e1)) === (await props(pool, e0, 'cuts-together'));
    // a cut feature's faces (highlighting), and a sketch's section, as one by one
    const ff1 = await k.request('featureFaces', { id: cuts[2].id });
    const sec1 = await k.request('sectionCurves', { sketchId: bossSketch.id }).catch((e) => ({ err: e.message }));
    await pool.request('rebuild', { doc: JSON.stringify(fresh(d2)), batchCuts: false }, 'cuts-together');
    const ff0 = await pool.request('featureFaces', { id: cuts[2].id }, 'cuts-together');
    const sec0 = await pool.request('sectionCurves', { sketchId: bossSketch.id }, 'cuts-together').catch((e) => ({ err: e.message }));
    const n = (x) => (Array.isArray(x) ? x.length : -1);
    const ok = t1 === t0 && made.length >= 2 && made.some((m) => m >= 5) && noneOneByOne && same2 && !together.errors.length
      && together.timing.cutsMade >= 3 && madeByEdit === 1 && n(ff1) > 0 && n(ff1) === n(ff0) && n(sec1) > 0 && n(sec1) === n(sec0);
    return ok ? { ok: true, detail: `made together: ${made.join(' + ')}; same as one by one (${t1}); edit: only its own cut; faces ${n(ff1)}, section ${n(sec1)}` }
      : { ok: false, detail: `together ${t1} | one by one ${t0}; made ${made}; oneByOne clean ${noneOneByOne}; edit same ${same2}, cuts made ${together.timing.cutsMade} then ${madeByEdit}; faces ${n(ff1)}/${n(ff0)}; section ${n(sec1)}/${n(sec0)} ${JSON.stringify(sec1).slice(0, 80)}; errors ${JSON.stringify(together.errors)}` };
  },

  // a hole clicked on the floor of a pocket that an earlier cut made: the cut is made before the hole looks for its face
  // (the hole would otherwise wait with it, and not find the floor)
  async 'hole-on-cut-floor'() {
    const d = M.newDoc(); d.name = 'Pocket hole';
    const rect = (x0, y0, x1, y1) => {
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }), pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      Object.assign(sk, { points: pts.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: pts.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      d.features.push(sk); return sk;
    };
    d.features.push(M.createFeature(d, 'extrude', { sketch: rect(-50, -30, 50, 30).id, depth: 20 }));
    d.features.push(M.createFeature(d, 'extrude', { sketch: rect(-20, -15, 20, 15).id, op: 'cut', depth: 8 }));
    // (counterbored: from the floor the counterbore is in the material, from the plate's underside in the pocket)
    const hole = M.createFeature(d, 'hole', { holeType: 'cbore', size: 'custom', diameter: 5, cboreD: 9, cboreDepth: 3, end: 'through', faces: [{ p: [0, 8, 0], n: [0, -1, 0] }] });
    d.features.push(hole);
    const r = await window.app.kernel.rebuild(d, null, null);
    const m = await window.app.kernel.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] });
    const vol = (m.items?.[0] || m).volume, want = 100 * 60 * 20 - 40 * 30 * 8 - Math.PI * (4.5 * 4.5 * 3 + 2.5 * 2.5 * 9);
    const ok = !r.errors.length && Math.abs(vol - want) < 0.5;
    return ok ? { ok: true, detail: `the hole on the pocket floor: volume ${vol.toFixed(1)} (${want.toFixed(1)} wanted)` } : { ok: false, detail: { errors: r.errors, vol, want } };
  },

  // previews of cuts: a pattern of overlapping holes previewed, the material it removes (one intersection with all
  // its copies) is what the pattern really removes (the body with and without it); previewing the last cut after a
  // full rebuild takes the other waiting cuts from it (none made again)
  async 'preview-cuts'() {
    const pool = window.app.kernelPool, aff = 'preview-cuts';
    const d = M.newDoc(); d.name = 'Preview cuts';
    const sketch = (fill) => { const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }); Object.assign(sk, { points: [], curves: [], constraints: [] }); fill(sk); d.features.push(sk); return sk; };
    const circle = (sk, x, y, r) => { const id = 'q' + sk.points.length; sk.points.push({ id, x, y }); sk.curves.push({ id: 'k' + sk.curves.length, type: 'circle', c: id, r, construction: false }); };
    const base = sketch((sk) => {
      const pts = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
      sk.points.push(...pts.map(([x, y], i) => ({ id: 'p' + i, x, y })));
      sk.curves.push(...pts.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })));
    });
    d.features.push(M.createFeature(d, 'extrude', { sketch: base.id, depth: 20 }));
    const hole = M.createFeature(d, 'extrude', { sketch: sketch((sk) => circle(sk, -40, -12, 2.5)).id, op: 'cut', end: 'through2' });
    d.features.push(hole);
    const pat = M.createFeature(d, 'lpattern', { feature: hole.id, dir1: 'x', dist1: 4, count1: 4, dir2: 'none' });
    d.features.push(pat);
    const last = M.createFeature(d, 'extrude', { sketch: sketch((sk) => circle(sk, 20, 12, 3)).id, op: 'cut', end: 'through2' });
    d.features.push(last);
    const fresh = (doc) => { const c = JSON.parse(JSON.stringify(doc)); c.features[0].rev = M.newRev(); return c; };
    const build = (doc, previewId = null) => pool.request('rebuild', { doc: JSON.stringify(doc), previewId }, aff);
    const volume = async (r) => {
      const m = await pool.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] }, aff);
      return (m.items?.[0] || m).volume;
    };
    const mvol = (m) => {
      if (!m) return 0;
      const v = m.vertices, t = m.triangles; let s6 = 0;
      for (let i = 0; i < t.length; i += 3) {
        const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2];
        s6 += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
      }
      return Math.abs(s6 / 6);
    };
    const dn = fresh(d); dn.features.find((f) => f.id === pat.id).suppressed = true;
    const without = await volume(await build(dn));
    const full = fresh(d);
    const withIt = await volume(await build(full));
    const removedReally = without - withIt;
    // (the last cut first: a preview keeps the saved states up to its feature only)
    const pl = await build(JSON.parse(JSON.stringify(full)), last.id);
    const pp = await build(JSON.parse(JSON.stringify(full)), pat.id);
    const shown = mvol(pp.preview?.remove);
    // (the copies overlap: counted once each they would show a third more)
    const near = Math.abs(shown - removedReally) / removedReally;
    const ok = removedReally > 100 && near < 0.03 && pp.preview && !pp.preview.missed && pl.preview?.remove && pl.timing.cutsMade === 0 && !pp.errors.length && !pl.errors.length;
    return ok ? { ok: true, detail: `pattern removes ${removedReally.toFixed(1)} mm³, its preview shows ${shown.toFixed(1)}; last cut previewed with no waiting cut made again` }
      : { ok: false, detail: `removed ${removedReally.toFixed(1)}, preview ${shown.toFixed(1)} (${(near * 100).toFixed(1)}%), missed ${pp.preview?.missed}; last preview ${!!pl.preview?.remove}, cuts made ${pl.timing.cutsMade}; errors ${JSON.stringify([...pp.errors, ...pl.errors])}` };
  },

  // a flat face's centre (kept in assembly mates) by the quicker plain integration: on these test parts the same as
  // the adaptive one to well under 1e-6 mm, and every coordinate the same to the 6 decimals mates keep, so mates
  // (and the components they hold) don't move
  async 'flat-face-centres'() {
    const pool = window.app.kernelPool, aff = 'flat-face-centres', out = [], bad = [];
    for (const name of ['plate-features', 'holes', 'sheet-metal', 'shell-box', 'frame-members', 'multibody-combine']) {
      const doc = JSON.parse(await (await fetch(`/tests/parts/${name}.rcad`)).text());
      await pool.request('rebuild', { doc: JSON.stringify(doc) }, aff);
      const c = await pool.request('centreCheck', {}, aff);
      out.push(`${name} ${c.faces}`);
      if (!(c.faces > 0) || c.worst > 1e-7 || c.roundDiff) bad.push(`${name}: ${c.faces} faces, worst ${c.worst}, ${c.roundDiff} differ at 6 decimals`);
    }
    return !bad.length ? { ok: true, detail: `flat faces the same centre to 1e-7 mm (6 decimals all the same): ${out.join(', ')}` } : { ok: false, detail: bad.join('; ') };
  },

  // the part's size for meshing, from quick face boxes and the precise box of only the faces that reach furthest:
  // exactly the box of every face's precise box, on parts with lofts and sweeps (B-spline faces), revolves (tori),
  // a thickened surface, several bodies and a dimple pattern
  async 'quick-part-box'() {
    const pool = window.app.kernelPool, aff = 'quick-part-box', out = [], bad = [];
    for (const name of ['sweep-loft', 'revolve-pattern', 'surface-thicken', 'multibody-combine', 'dimple-pattern']) {
      const doc = JSON.parse(await (await fetch(`/tests/parts/${name}.rcad`)).text());
      await pool.request('rebuild', { doc: JSON.stringify(doc) }, aff);
      const c = await pool.request('boxCheck', {}, aff);
      const same = c.quick.every((v, i) => v.every((x, k) => x === c.full[i][k]));
      out.push(`${name} ${c.precise}/${c.faces}`);
      if (!same) bad.push(`${name}: ${JSON.stringify(c.quick)} vs ${JSON.stringify(c.full)}`);
    }
    return !bad.length ? { ok: true, detail: `the same box to the last digit; precise boxes worked out (of the faces): ${out.join(', ')}` }
      : { ok: false, detail: bad.join('; ') };
  },

  // the browser version's store of models built: written and read back, each model's size kept apart (so letting
  // old ones go reads only the sizes), nothing read under another kernel; an assembly's parts are kept there too
  // (built once: opened again, none is built)
  async 'web-model-store'() {
    const a = window.app, P = (await import('/js/platform.js')).platform, was = window.RAZORCAD_WEB;
    const kernel = 'test-' + Math.random().toString(36).slice(2);
    let builds = 0;
    const pool = a.kernelPool, orig = pool.request;
    try {
      window.RAZORCAD_WEB = { ...(was || {}), kernel };
      const key = 'k' + kernel, data = 'x'.repeat(5000);
      const wrote = await P.writeModelCache(key, data);
      const back = await P.readModelCache(key);
      const db = await new Promise((r) => { const q = indexedDB.open('razorcad-models'); q.onsuccess = () => r(q.result); });
      const meta = await new Promise((r) => { const q = db.transaction('meta').objectStore('meta').get(key); q.onsuccess = () => r(q.result); });
      db.close();
      window.RAZORCAD_WEB = { ...(was || {}), kernel: kernel + 'b' };
      const other = await P.readModelCache(key);
      window.RAZORCAD_WEB = { ...(was || {}), kernel };
      // an assembly of one small part, opened twice
      const part = M.newDoc(); part.name = 'Store block';
      const sk = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
      const pts = [[0, 0], [30, 0], [30, 20], [0, 20]];
      Object.assign(sk, { points: pts.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: pts.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      part.features.push(sk, M.createFeature(part, 'extrude', { sketch: sk.id, depth: 7 + Math.random() }));
      const asm = { kind: 'assembly', version: 1, name: 'Store test', nextId: 3, parts: [{ id: 'pt1', name: part.name, path: null, doc: part }], components: [{ id: 'c1', part: 'pt1', name: 'Store block<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false }], mates: [], configs: [], explodes: [] };
      pool.request = (t, d, x) => { if (t === 'partMesh') builds++; return orig.call(pool, t, d, x); };
      const opens = [];
      for (let i = 0; i < 2; i++) {
        builds = 0;
        await a.openFromFile({ content: JSON.stringify(asm), name: 'Store test.rasm', path: null });
        const ed = a.tabs[a.tabIndex].drawing;
        for (let w = 0; w < 100 && !(ed.parts?.size && [...ed.parts.values()].every((x) => x.mesh)); w++) await new Promise((r) => setTimeout(r, 100));
        opens.push({ builds, shown: !!(ed.parts?.size && [...ed.parts.values()].every((x) => x.mesh)) });
        await new Promise((r) => setTimeout(r, 400)); // (the write)
        ed.dirty = false;
        await a.closeTab(a.tabIndex);
      }
      const ok = wrote === true && back === data && meta?.size === data.length && meta?.kernel === kernel && other === null
        && opens[0].builds === 1 && opens[0].shown && opens[1].builds === 0 && opens[1].shown;
      return ok ? { ok: true, detail: `written and read back (${meta.size} characters, size kept apart); none under another kernel; assembly: built once, then from the store` }
        : { ok: false, detail: `wrote ${wrote}, back ${back === data}, meta ${JSON.stringify(meta)?.slice(0, 80)}, other ${other === null ? 'null' : 'found'}; opens ${JSON.stringify(opens)}` };
    } finally { pool.request = orig; if (was === undefined) delete window.RAZORCAD_WEB; else window.RAZORCAD_WEB = was; }
  },

  // Convert to Sheet Metal, corners: the sheet-metal tray (closed corners, V cutout) written to STEP, read back
  // as a plain body and converted: its four corners known for RazorCAD's own and made again as it made them (the
  // relief, the curved V lines): the same faces and volume, nothing outside the body; converted again, the same part
  // again. Measuring the tray (its closed corners' B-spline faces): the exact volume, quickly (it took 16 s)
  async 'convert-developed'() {
    // Convert to Sheet Metal of shapes curved other than as plain bends: a cone wall (radius 50 to 80 over 60 high,
    // 2 thick about that line), half way round and all the way (a ring: cut open at a seam), written to STEP, read
    // back and converted from its biggest face with K 0.5 (the neutral layer is the line turned round): unrolled,
    // the flat is the cone's own area; a spherical cap (curved both ways) is spread out flat, its stretch reported
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    const convert = async (d) => {
      const r0 = await k.rebuild(d, null, null);
      const b0 = r0.body?.bodies?.[0];
      if (!b0) throw new Error(`no body: ${JSON.stringify(r0.errors)}`);
      const step = new TextDecoder().decode(await k.exportBody('step', b0.id, { name: d.name }));
      const di = M.newDoc(); di.name = 'Converted';
      di.features.push(M.createFeature(di, 'import', { format: 'step', fileName: 'wall.step', data: step }));
      const r1 = await k.rebuild(di, null, null);
      const b1 = r1.body.bodies[0], V = r1.body.vertices, Nm = r1.body.normals, T = r1.body.triangles;
      // (its biggest face: a point on it and the normal there)
      let best = null;
      for (let i = b1.faceStart; i < b1.faceStart + b1.faceCount; i++) {
        const g = r1.body.faceGroups[i];
        let A = 0;
        for (let q = g.start; q < g.start + g.count; q += 3) {
          const [p, u, w] = [0, 1, 2].map((j) => [0, 1, 2].map((c) => V[3 * T[q + j] + c]));
          const a = u.map((x, c) => x - p[c]), b = w.map((x, c) => x - p[c]);
          A += Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
        }
        const v0 = T[g.start];
        if (!best || A > best.A) best = { A, p: [0, 1, 2].map((c) => V[3 * v0 + c]), n: [0, 1, 2].map((c) => Nm[3 * v0 + c]) };
      }
      const cf = M.createFeature(di, 'smConvert', { face: { p: best.p, n: best.n, body: b1.id }, kFactor: 0.5 });
      di.features.push(cf);
      const r2 = await k.rebuild(di, null, null);
      return { di, sheet: r2.body?.bodies?.find((b) => b.sheet)?.sheet, errors: (r2.errors || []).map((e) => e[1]), note: r2.notes?.[cf.id] || '' };
    };
    // a closed profile in the front plane turned round its vertical axis
    const turned = (name, pts, curves, angle) => {
      const d = M.newDoc(); d.name = name;
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves, constraints: [] });
      d.features.push(s, M.createFeature(d, 'revolve', { sketch: s.id, axis: 'v', angle }));
      return d;
    };
    const line = (id, a, b) => ({ id, type: 'line', p1: a, p2: b, construction: false });
    try {
      // the wall: the line (50, 0)–(80, 60), a rectangle 1 each side of it
      const L = Math.hypot(30, 60), n = [60 / L, -30 / L];
      const quad = [[50 - n[0], -n[1]], [50 + n[0], n[1]], [80 + n[0], 60 + n[1]], [80 - n[0], 60 - n[1]]];
      const sides = [line('c1', 'p1', 'p2'), line('c2', 'p2', 'p3'), line('c3', 'p3', 'p4'), line('c4', 'p4', 'p1')];
      const out = [], bad = [];
      for (const angle of [180, 360]) {
        const want = (Math.PI * (50 + 80) * L * angle) / 360;
        const a = await convert(turned(`Cone ${angle}`, quad, sides, angle));
        const dA = a.sheet ? (a.sheet.flatArea - want) / want : NaN;
        const name = angle === 360 ? 'a ring (cut at a seam)' : 'half a cone';
        if (a.sheet?.lofted === 'developed' && Math.abs(dA) < 5e-4) out.push(`${name}: ${a.sheet.flatArea.toFixed(1)} mm² for ${want.toFixed(1)} (${(100 * dA).toFixed(4)} %)`);
        else bad.push(`${name}: ${a.sheet ? `${a.sheet.lofted}, ${a.sheet.flatArea} for ${want}` : JSON.stringify(a.errors)}`);
        if (angle !== 180 || !a.sheet) continue;
        // a hole 10 across straight through the wall (half way up, along z): unrolled again, a hole in the flat
        const hs = M.createFeature(a.di, 'sketch', { plane: { ref: 'front' } });
        Object.assign(hs, { points: [{ id: 'h0', x: 0, y: 30 }, { id: 'h1', x: 5, y: 30 }], curves: [{ id: 'hc', type: 'circle', c: 'h0', r: 5, construction: false }], constraints: [] });
        a.di.features.push(hs, M.createFeature(a.di, 'extrude', { sketch: hs.id, op: 'cut', end: 'through2' }));
        const r3 = await k.rebuild(a.di, null, null);
        const sh = r3.body?.bodies?.find((b) => b.sheet)?.sheet, lost = sh ? a.sheet.flatArea - sh.flatArea : NaN;
        // (the hole's area on the wall: a circle of 5 seen on a wall leaning 1 in 2 from the axis, a little more)
        if (sh?.lofted === 'developed' && sh.pierces === a.sheet.pierces + 1 && lost > Math.PI * 25 && lost < Math.PI * 25 * 1.2) out.push(`a hole cut in it: in the flat too (${lost.toFixed(1)} mm² less)`);
        else bad.push(`hole: ${sh ? `${sh.lofted}, pierces ${a.sheet.pierces} → ${sh.pierces}, ${lost} mm² less` : ""} errors ${JSON.stringify(r3.errors)} faces ${r3.body?.bodies?.map((b) => b.faceCount)} notes ${JSON.stringify(r3.notes)}`);
      }
      // a spherical cap 2 thick (radius 50 to 52, from the top down to 40° off the axis): curved both ways
      const s40 = Math.sin((40 * Math.PI) / 180), c40 = Math.cos((40 * Math.PI) / 180);
      const cap = turned('Cap', [[0, 50], [0, 52], [52 * s40, 52 * c40], [50 * s40, 50 * c40], [0, 0]], [
        line('c1', 'p1', 'p2'), { id: 'a1', type: 'arc', c: 'p5', p1: 'p3', p2: 'p2', construction: false },
        line('c2', 'p3', 'p4'), { id: 'a2', type: 'arc', c: 'p5', p1: 'p4', p2: 'p1', construction: false },
      ], 360);
      let b;
      try { b = await convert(cap); } catch (e) { b = { errors: ['(cap) ' + e.message] }; }
      // (the neutral layer, K 0.5: radius 51; its cap's area 2πR²(1 − cos 40°); laid flat it keeps its edge lengths as
      // nearly as it can: the area within 5 %, no edge stretched 10 % or more, both in the note)
      const capArea = 2 * Math.PI * 51 * 51 * (1 - c40), st = /stretched up to ([\d.]+) % \(98 % of it; ([\d.]+) % on average\), area (-?[\d.]+) %/.exec(b.note || '');
      if (!b.sheet || b.sheet.lofted !== 'developed' || !st || Math.abs(b.sheet.flatArea / capArea - 1) > 0.05 || +st[1] >= 10) bad.push(`spherical cap: ${b.sheet ? `${b.sheet.lofted}, ${b.sheet.flatArea} for ${capArea}, note ${b.note}` : JSON.stringify(b.errors)}`);
      else out.push(`a spherical cap (curved both ways) spread out flat: ${b.sheet.flatArea.toFixed(1)} mm² for ${capArea.toFixed(1)} curved, stretched up to ${st[1]} %`);
      return !bad.length ? { ok: true, detail: out.join('; ') } : { ok: false, detail: bad.join('; ') + (out.length ? ' | ' + out.join('; ') : '') };
    } finally { k.dispose(); }
  },

  async 'convert-closed-tube'() {
    // Convert to Sheet Metal of a closed tube (bends all the way round, no flat end: the ordinary way refuses it):
    // unrolled instead, cut open at a seam. A rounded rectangle 100 × 60 (corners R10), 2 thick about the profile,
    // 50 deep, converted from a flat side with K 0.5: the flat is (the profile's length) × 50
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const d = M.newDoc(); d.name = 'Tube';
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const P = [[-40, -30], [40, -30], [50, -20], [50, 20], [40, 30], [-40, 30], [-50, 20], [-50, -20]];
      const C = [[40, -20], [40, 20], [-40, 20], [-40, -20]];
      Object.assign(s, {
        points: [...P.map(([x, y], i) => ({ id: 'p' + i, x, y })), ...C.map(([x, y], i) => ({ id: 'c' + i, x, y }))],
        curves: [
          { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' }, { id: 'a0', type: 'arc', c: 'c0', p1: 'p1', p2: 'p2' },
          { id: 'l1', type: 'line', p1: 'p2', p2: 'p3' }, { id: 'a1', type: 'arc', c: 'c1', p1: 'p3', p2: 'p4' },
          { id: 'l2', type: 'line', p1: 'p4', p2: 'p5' }, { id: 'a2', type: 'arc', c: 'c2', p1: 'p5', p2: 'p6' },
          { id: 'l3', type: 'line', p1: 'p6', p2: 'p7' }, { id: 'a3', type: 'arc', c: 'c3', p1: 'p7', p2: 'p0' },
        ].map((c) => ({ ...c, construction: false })),
        constraints: [],
      });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 50, thin: true, thinT: 2, thinDir: 'mid' }));
      const r0 = await k.rebuild(d, null, null);
      if (!r0.body?.bodies?.length) return { ok: false, detail: `no tube: ${JSON.stringify(r0.errors)}` };
      // (the outside of the long side at y = -31: a flat face)
      d.features.push(M.createFeature(d, 'smConvert', { face: { p: [0, 25, 31], n: [0, 0, 1], body: r0.body.bodies[0].id }, kFactor: 0.5 }));
      const r = await k.rebuild(d, null, null);
      const sh = r.body?.bodies?.find((b) => b.sheet)?.sheet;
      const want = (2 * 80 + 2 * 40 + 2 * Math.PI * 10) * 50, dA = sh ? (sh.flatArea - want) / want : NaN;
      const ok = sh?.lofted === 'developed' && Math.abs(dA) < 5e-4 && sh.pierces === 1;
      return ok ? { ok: true, detail: `unrolled and cut open: ${sh.flatArea.toFixed(1)} mm² for ${want.toFixed(1)} (${(100 * dA).toFixed(4)} %), one outline` }
        : { ok: false, detail: sh ? `${sh.lofted}, ${sh.flatArea} for ${want}, ${sh.pierces} outlines` : `not converted: ${JSON.stringify(r.errors)}` };
    } finally { k.dispose(); }
  },

  // Convert to Sheet Metal with a bend radius of its own (GitHub issue 16): an L bracket (2 mm, R4 inside) made R1 and
  // R10 keeps its flanges where they are (its outside 61 × 61, a hole in the upright at the same place); R10's bend is
  // R10 and its flat 2 × 49 + π/2 (10 + 0.44 × 2) long
  async 'convert-sheet-set-radius'() {
    const k = window.app.kernel, bad = [];
    const mk = (R, auto) => {
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const P = [['p0', 60, -1], ['p1', 5, -1], ['p2', -1, 5], ['p3', -1, 60], ['p4', 1, 60], ['p5', 1, 5], ['p6', 5, 1], ['p7', 60, 1], ['c', 5, 5]];
      Object.assign(s, { points: P.map(([id, x, y]) => ({ id, x, y })), constraints: [],
        curves: [{ id: 'l0', type: 'line', p1: 'p0', p2: 'p1' }, { id: 'a0', type: 'arc', c: 'c', p1: 'p2', p2: 'p1' }, { id: 'l1', type: 'line', p1: 'p2', p2: 'p3' }, { id: 'l2', type: 'line', p1: 'p3', p2: 'p4' },
          { id: 'l3', type: 'line', p1: 'p4', p2: 'p5' }, { id: 'a1', type: 'arc', c: 'c', p1: 'p5', p2: 'p6' }, { id: 'l4', type: 'line', p1: 'p6', p2: 'p7' }, { id: 'l5', type: 'line', p1: 'p7', p2: 'p0' }].map((x) => ({ ...x, construction: false })) });
      const s2 = M.createFeature(d, 'sketch', { plane: { ref: 'right' } });
      Object.assign(s2, { points: [{ id: 'q', x: -15, y: 40 }], curves: [{ id: 'h', type: 'circle', c: 'q', r: 3, construction: false }], constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 30 }), s2, M.createFeature(d, 'extrude', { sketch: s2.id, op: 'cut', end: 'through2' }));
      d.features.push(M.createFeature(d, 'smConvert', { face: { p: [40, -1, 15], n: [0, -1, 0] }, autoRadius: auto, radius: R, kFactor: 0.44 }));
      return d;
    };
    const box = (r) => { const V = r.body.vertices, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < V.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], V[i + j]); mx[j] = Math.max(mx[j], V[i + j]); } return [...mn, ...mx]; };
    for (const R of [1, 10]) {
      const r = await k.rebuild(mk(R, false), null, null);
      if (r.errors?.length) { bad.push(`R${R}: ${JSON.stringify(r.errors)}`); continue; }
      const b = box(r), want = [-1, -1, 0, 60, 60, 30];
      if (b.some((x, i) => Math.abs(x - want[i]) > 1e-3)) bad.push(`R${R}: outside ${b.map((x) => +x.toFixed(3))}`);
      // (the hole's wall 3 from its axis: still where it was)
      const m = await k.request('measure', { refs: [{ kind: 'vertex', p: [0, 40, 15] }, { kind: 'face', p: [0, 43, 15] }] });
      if (!(Math.abs(m.distance - 3) < 1e-6)) bad.push(`R${R}: the hole's wall ${m.distance} from where its axis was`);
      if (R === 10) {
        const q = 11 - 10 * Math.SQRT1_2, f = (await k.request('measure', { refs: [{ kind: 'face', p: [q, q, 15] }] })).items?.[0];
        if (!(Math.abs(f?.radius - 10) < 1e-6)) bad.push(`R10: the bend's inside ${JSON.stringify(f)}`);
        const fl = await k.request('sheetFlat', { bodyId: r.body.bodies[0].id }), L = Math.max(...fl.size), wantL = 98 + (Math.PI / 2) * (10 + 0.44 * 2);
        if (!(Math.abs(L - wantL) < 1e-6)) bad.push(`R10: flat ${L}, not ${wantL}`);
      }
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: 'R1 and R10 set: outside 61 × 61 × 30 and the hole kept, R10 inside, flat 115.090 long' };
  },

  // A modelled thread is drawn with smooth edges (GitHub issue 17): its helical edges with a point at least every
  // 0.12 rad of their turn, not 160 points over the whole thread (20 a turn on an M10 × 12 deep)
  async 'thread-edges-drawn'() {
    const k = window.app.kernel;
    const d = M.newDoc();
    const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    const pts = [[-40, -20], [40, -20], [40, 20], [-40, 20]];
    Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
    const s2 = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
    Object.assign(s2, { points: [{ id: 'q', x: -20, y: 0 }], curves: [{ id: 'k', type: 'circle', c: 'q', r: 4.25, construction: false }], constraints: [] });
    d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 12 }), s2, M.createFeature(d, 'extrude', { sketch: s2.id, op: 'cut', end: 'through2' }));
    d.features.push(M.createFeature(d, 'thread', { op: 'cut', face: { p: [-20 + 4.25, 6, 0] } }));
    const r = await k.rebuild(d, null, null);
    if (r.errors?.length) return { ok: false, detail: JSON.stringify(r.errors) };
    const turn = (P) => { let total = 0, most = 0; for (let i = 3; i + 3 < P.length; i += 3) { const a = [0, 1, 2].map((j) => P[i + j] - P[i - 3 + j]), b = [0, 1, 2].map((j) => P[i + 3 + j] - P[i + j]); const la = Math.hypot(...a), lb = Math.hypot(...b); if (la < 1e-12 || lb < 1e-12) continue; const t = Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)))); total += t; most = Math.max(most, t); } return { total, most }; };
    const helices = r.body.edges.filter((e) => e.type !== 'LINE').map((e) => ({ n: e.pts.length / 3, ...turn(e.pts) })).filter((x) => x.total > 7);
    const coarse = helices.filter((x) => x.most > 0.125);
    return helices.length && !coarse.length ? { ok: true, detail: `${helices.length} helical edges, ${Math.min(...helices.map((x) => x.n))}–${Math.max(...helices.map((x) => x.n))} points, sharpest step ${Math.max(...helices.map((x) => x.most)).toFixed(3)} rad` }
      : { ok: false, detail: `${helices.length} helical edges; coarse: ${JSON.stringify(coarse.slice(0, 3))}` };
  },

  // Faces to keep (GitHub issue 16): a Z section 2 mm thick, 20 mm high overall, made 3 mm thick from its top face with
  // its bottom face kept stays 20 high (without it, 21): the bottom flange thickens upwards, every flange is 3 mm, the
  // flat as worked out by hand (73.859; with R5 set as well 70.855)
  async 'convert-sheet-keep-faces'() {
    const k = window.app.kernel, bad = [];
    const zdoc = (t, keep, R) => {
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      const P = [['a', -30, 20], ['b', -2, 20], ['c1', -2, 16], ['b2', 2, 16], ['c', 2, 4], ['c2', 4, 4], ['d', 4, 2], ['e', 30, 2], ['f', 30, 0], ['g', 4, 0], ['h', 0, 4], ['i', 0, 16], ['j', -2, 18], ['k', -30, 18]];
      const C = [['l1', 'line', 'a', 'b'], ['o1', 'arc', 'b2', 'b', 'c1'], ['l2', 'line', 'b2', 'c'], ['i2', 'arc', 'c', 'd', 'c2'], ['l3', 'line', 'd', 'e'], ['l4', 'line', 'e', 'f'], ['l5', 'line', 'f', 'g'], ['o2', 'arc', 'h', 'g', 'c2'], ['l6', 'line', 'h', 'i'], ['i1', 'arc', 'i', 'j', 'c1'], ['l7', 'line', 'j', 'k'], ['l8', 'line', 'k', 'a']];
      Object.assign(s, { points: P.map(([id, x, y]) => ({ id, x, y })), constraints: [], curves: C.map(([id, type, p1, p2, c]) => ({ id, type, p1, p2, ...(c ? { c } : {}), construction: false })) });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 40 }));
      d.features.push(M.createFeature(d, 'smConvert', { face: { p: [-15, 20, 20], n: [0, 1, 0] }, autoThickness: false, thickness: t, autoRadius: R == null, radius: R ?? 2, kFactor: 0.44, keepFaces: keep }));
      return d;
    };
    const box = (r) => { const V = r.body.vertices, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < V.length; i += 3) for (let j = 0; j < 3; j++) { mn[j] = Math.min(mn[j], V[i + j]); mx[j] = Math.max(mx[j], V[i + j]); } return [...mn, ...mx]; };
    const keep = [{ p: [15, 0, 20], n: [0, -1, 0] }];
    for (const [kept, R, wantY, wantL] of [[keep, null, 0, 73.859], [keep, 5, 0, 70.855], [[], null, -1, 74.859]]) {
      const r = await k.rebuild(zdoc(3, kept, R), null, null), tag = `${kept.length ? 'kept' : 'not kept'}${R ? ` R${R}` : ''}`;
      if (r.errors?.length) { bad.push(`${tag}: ${JSON.stringify(r.errors)}`); continue; }
      const b = box(r);
      if (Math.abs(b[1] - wantY) > 1e-3 || Math.abs(b[4] - 20) > 1e-3) bad.push(`${tag}: height ${b[1]} to ${b[4]}`);
      const L = Math.max(...(await k.request('sheetFlat', { bodyId: r.body.bodies[0].id })).size);
      if (Math.abs(L - wantL) > 2e-3) bad.push(`${tag}: flat ${L}, not ${wantL}`);
      if (kept.length && !R) {
        const m = async (p, q) => (await k.request('measure', { refs: [{ kind: 'vertex', p }, { kind: 'face', p: q }] })).distance;
        const t1 = await m([20, 0, 20], [20, 3, 20]), t2 = await m([-20, 20, 20], [-20, 17, 20]), t3 = await m([2, 10, 20], [-1, 10, 20]);
        if ([t1, t2, t3].some((x) => Math.abs(x - 3) > 1e-6)) bad.push(`kept: flanges ${t1}, ${t2}, web ${t3} thick`);
      }
    }
    // (a face to keep behind the fixed face: refused, with what to do)
    const r = await k.rebuild(zdoc(3, [{ p: [-15, 18, 20], n: [0, -1, 0] }], null), null, null);
    if (!/behind the fixed face/.test(JSON.stringify(r.errors))) bad.push(`a kept face behind the fixed face: ${JSON.stringify(r.errors)}`);
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: '3 mm from 2 with its bottom kept: 20 high (21 without), every flange 3 mm, flats 73.859 and (R5) 70.855; a kept face behind the fixed one refused' };
  },

  // A radius set on a tray with closed corners, picked from outside (0.21.7 folded it apart): its flanges meet at the
  // corners, so they keep their own sizes, the tray grows at its bends, and it is one body
  async 'convert-sheet-radius-closed-corners'() {
    const k = window.app.kernel;
    const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
    await k.rebuild(tray, null, null);
    const step = new TextDecoder().decode(await k.request('export', { format: 'step' }));
    const d = M.newDoc();
    d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'tray.step', data: step }));
    d.features.push(M.createFeature(d, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0] }, autoRadius: false, radius: 4, kFactor: 0.44 }));
    const r = await k.rebuild(d, null, null), note = r.notes?.[d.features[1].id] || '';
    const V = r.body.vertices; let x = 0, y = 0; for (let i = 0; i < V.length; i += 3) { x = Math.max(x, V[i]); y = Math.max(y, V[i + 1]); }
    const ok = !r.errors?.length && r.body.bodies.length === 1 && /closed corners/.test(note) && Math.abs(x - 62.5) < 1e-2 && Math.abs(y - 22.5) < 1e-2;
    return ok ? { ok: true, detail: `one body, grown to ${x.toFixed(2)} × ${y.toFixed(2)} at its bends, the note says why` } : { ok: false, detail: `${JSON.stringify(r.errors)} · ${r.body.bodies.length} bodies · ${x} × ${y} · ${note}` };
  },

  async 'convert-sheet-corners'() {
    // (the part's own kernel, with its threads)
    const k = window.app.kernel, pool = { request: (type, data) => k.request(type, data) }, aff = null;
    const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
    const step = async (r) => new TextDecoder().decode(await pool.request('export', { format: 'step', bodyId: r.body.bodies[0].id }, aff));
    const shape = (r) => {
      const b = r.body.bodies.find((x) => x.sheet) || r.body.bodies[0], V = r.body.vertices, T = r.body.triangles;
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let k = b.triStart; k < b.triStart + b.triCount; k++) for (let j = 0; j < 3; j++) { const x = V[3 * T[k] + j]; min[j] = Math.min(min[j], x); max[j] = Math.max(max[j], x); }
      // (the volume from the mesh: the precise measure of these curved corners takes many seconds)
      let v6 = 0;
      for (let k = b.triStart; k < b.triStart + b.triCount; k += 3) {
        const [a, c, e] = [0, 1, 2].map((j) => 3 * T[k + j]);
        v6 += V[a] * (V[c + 1] * V[e + 2] - V[c + 2] * V[e + 1]) - V[a + 1] * (V[c] * V[e + 2] - V[c + 2] * V[e]) + V[a + 2] * (V[c] * V[e + 1] - V[c + 1] * V[e]);
      }
      return { id: b.id, faces: b.faceCount, min, max, sheet: b.sheet, volume: Math.abs(v6 / 6) };
    };
    // a STEP body converted from its base (the flat face at y = 0)
    const convert = async (text) => {
      const d = M.newDoc(); d.name = 'Converted';
      const imp = M.createFeature(d, 'import', { format: 'step', fileName: 'tray.step', data: text });
      d.features.push(imp);
      const r0 = await pool.request('rebuild', { doc: JSON.stringify(d) }, aff);
      const before = shape(r0), v0 = before.volume;
      const cf = M.createFeature(d, 'smConvert', { face: { p: [0, 0, 0], n: [0, -1, 0], body: before.id } });
      d.features.push(cf);
      const r = await pool.request('rebuild', { doc: JSON.stringify(d) }, aff);
      const after = shape(r);
      return { r, before, after, v0, v1: after.volume, corners: r.detected?.[cf.id]?.corners || 0 };
    };
    const inside = (a, b, tol) => a.min.every((x, k) => x >= b.min[k] - tol) && a.max.every((x, k) => x <= b.max[k] + tol);
    const r0 = await pool.request('rebuild', { doc: JSON.stringify(tray) }, aff);
    const tm = performance.now(), m0 = await pool.request('measure', { refs: [{ kind: 'body', id: r0.body.bodies[0].id }] }, aff);
    const measureMs = performance.now() - tm, v0 = (m0.items?.[0] || m0).volume;
    const c1 = await convert(await step(r0));
    const c2 = await convert(await step(c1.r));
    const same = (a, b) => a.min.every((x, k) => Math.abs(x - b.min[k]) < 1e-4) && a.max.every((x, k) => Math.abs(x - b.max[k]) < 1e-4);
    // (the tray's exact measure: 0.15 s here, 16 s when it went unspanned; GitHub's runner, many times slower, 4.5 s)
    const ok = measureMs < 10000 && Math.abs(v0 - 23759.4208) < 1e-3 && !c1.r.errors.length && !c2.r.errors.length && c1.after.sheet && c2.after.sheet
      && inside(c1.after, c1.before, 1e-3) && Math.abs(c1.v1 - c1.v0) / c1.v0 < 1e-5 && c1.after.faces === c1.before.faces && c1.corners === 4 && c2.corners === 4
      && c2.after.faces === c2.before.faces && same(c2.after, c2.before) && Math.abs(c2.v1 - c2.v0) / c2.v0 < 1e-5;
    return ok ? { ok: true, detail: `tray measured in ${Math.round(measureMs)} ms (${v0.toFixed(4)} mm³); converted: its ${c1.corners} corners as RazorCAD made them, ${c1.before.faces} → ${c1.after.faces} faces, inside the body, volume ${(100 * (c1.v1 - c1.v0) / c1.v0).toFixed(6)} %; converted again: the same to ${Math.abs(c2.v1 - c2.v0).toExponential(1)} mm³` }
      : { ok: false, detail: `measure ${Math.round(measureMs)} ms, ${v0}; corners ${c1.corners} / ${c2.corners}; errors ${JSON.stringify([...c1.r.errors, ...c2.r.errors])}; first: faces ${c1.before.faces} → ${c1.after.faces}, ${JSON.stringify([c1.before.min, c1.before.max])} → ${JSON.stringify([c1.after.min, c1.after.max].map((v) => v.map((x) => +x.toFixed(4))))}, volume ${c1.v0} → ${c1.v1}; again: faces ${c2.before.faces} → ${c2.after.faces}, volume ${c2.v0} → ${c2.v1}` };
  },

  // BOM mass and cost: a steel plate (60 × 40 × 5) and two aluminium blocks (20 × 20 × 15) with costs → masses from
  // the materials, totals 0.126 kg and 18.50; the window's column menu changes a column; on the drawing table the
  // column under a point is found, and a typed value is edited
  async 'bom-mass-cost'() {
    const a = window.app;
    const box = (name, w, d, h, material, cost) => {
      const p = M.newDoc(); p.name = name; p.material = material; p.customProps = [{ name: 'Cost', value: cost }];
      const s = M.createFeature(p, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      p.features.push(s, M.createFeature(p, 'extrude', { sketch: s.id, depth: h }));
      return p;
    };
    a.newAssembly(); await wait(300); closeModals();
    const asm = a.drawing;
    const pp = asm.addPart(box('Plate', 60, 40, 5, 'steel', '12.50'), null, null), pb = asm.addPart(box('Block', 20, 20, 15, 'al6061', '$3'), null, null);
    await asm.addComponent(pp); await asm.addComponent(pb); await asm.addComponent(pb);
    await until(() => asm.doc.components.every((c) => asm.geo(c)?.mesh), 30000);
    const B = await import('/js/bom.js');
    const cols = [{ key: 'item', title: 'ITEM', w: 12 }, { key: 'name', title: 'PART', w: 30 }, { key: 'qty', title: 'QTY', w: 11 }, { key: 'mass', title: 'MASS', w: 18 }, { key: 'totalMass', title: 'TOTAL MASS', w: 22 }, { key: 'cost', title: 'COST', w: 16 }, { key: 'totalCost', title: 'TOTAL COST', w: 22 }];
    asm.begin(); asm.doc.bomCols = JSON.parse(JSON.stringify(cols)); asm.change();
    const rows = B.bomRows(asm.doc), totals = B.bomTotals(rows, cols);
    const massOk = Math.abs(rows.find((r) => r.name === 'Plate').mass - 0.0936) < 1e-6 && Math.abs(rows.find((r) => r.name === 'Block').mass - 0.0162) < 1e-6;
    asm.showBOM();
    const win = document.querySelector('.modal-back:last-child table.bom')?.innerText || '';
    // the column menu: the MASS column shows the material instead
    const c2 = JSON.parse(JSON.stringify(asm.bomCols()));
    const menu = B.bomColumnMenu(c2, 3, B.bomSources(B.bomPropNames(asm.doc), c2), () => { asm.begin(); asm.doc.bomCols = c2; asm.change(); }, async () => null);
    menu.find((x) => x !== 'sep' && x.label === 'Shows ▸ Material').action();
    closeModals();
    const changed = asm.doc.bomCols[3].key === 'material' && asm.doc.bomCols[3].title === 'MATERIAL';
    asm.undo();
    const undone = asm.doc.bomCols[3].key === 'mass';
    // the drawing table
    const keep = a.ui.newDrawingSetup;
    a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'BOM mass', props: {}, sheet: null });
    try { await a.newDrawing(true); } finally { a.ui.newDrawingSetup = keep; }
    const ed = a.drawing;
    ed.addBOM();
    const ann = ed.doc.anns.find((x) => x.type === 'bom');
    ann.cols = [...JSON.parse(JSON.stringify(cols)), { key: 'text', title: 'NOTE', w: 20, values: {} }];
    const O = D2.annPos(ed.doc, ann), th = (ed.doc.settings?.textH || 3.5) * 0.85;
    const hit = D2.bomHit(ed.doc, ann, [O[0] + 12 + 30 + 11 + 2, O[1] + th * 2.2 * 1.5]);
    const keepP = a.ui.promptText;
    a.ui.promptText = async () => 'paint';
    try { await ed.editBomValue(ann, 7, hit.r); } finally { a.ui.promptText = keepP; }
    const texts = D2.annPrims(ed.doc, ann, {}).filter((p) => p.t === 'text').map((p) => p.text);
    const ok = massOk && totals[4] === '0.126' && totals[6] === '18.50' && totals[0] === 'TOTAL' && win.includes('0.126') && win.includes('18.50') && changed && undone
      && hit.col === 3 && hit.row === 1 && texts.includes('TOTAL') && texts.includes('18.50') && texts.includes('paint');
    return ok ? { ok: true, detail: `plate ${rows[0].mass} kg, block ${rows[1].mass} kg; totals ${totals[4]} kg, ${totals[6]}; column menu + undo; drawing table: column ${hit.col}, typed value` }
      : { ok: false, detail: `mass ${massOk} (${rows.map((r) => r.mass)}), totals ${JSON.stringify(totals)}, window ${win.slice(0, 160)}, changed ${changed}, undone ${undone}, hit ${JSON.stringify({ col: hit.col, row: hit.row })}, texts ${texts.join('|')}` };
  },

  // Compare With: a 60 × 40 × 10 plate against the same plate 2 mm thicker with a Ø10 hole through it and its
  // extrude renamed → 2 features added, the extrude changed (depth, name); added 4800 − π·25·2, removed π·25·10
  async 'compare-versions'() {
    const a = window.app, C = await import('/js/compare.js');
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    a.newDocument(); await wait(200);
    await a.macros.run(`const p = await rc.sketch('top', (s) => s.centerRect(0, 0, 60, 40)); await rc.extrude(p, 10);`, 'v1');
    const v1 = JSON.parse(JSON.stringify(a.doc));
    await a.macros.run(`await rc.set('Extrude1', { depth: 12, name: 'Plate' }); const h = await rc.sketch('top', (s) => s.circle(0, 0, 5)); await rc.cut(h, 12, { end: 'through2' });`, 'v2');
    const d = C.compareDocs(v1, a.doc);
    const r = await C.showCompare(a, v1, 'version 1');
    const text = document.querySelector('.compare')?.innerText || '';
    closeModals(); a.viewport.setPreview(null);
    const near = (x, y) => Math.abs(x - y) < 1e-3 * Math.max(1, y);
    const ok = d.added.length === 2 && d.removed.length === 0 && d.changed.length === 1 && d.changed[0].keys.sort().join() === 'depth,name'
      && !!r && near(r.added, 4800 - Math.PI * 25 * 2) && near(r.removed, Math.PI * 25 * 10) && near(r.volumeA, 24000) && !!r.mesh.add && !!r.mesh.remove
      && text.includes('renamed from Extrude1') && text.includes('added');
    return ok ? { ok: true, detail: `2 added, Plate changed (depth, name); added ${r.added.toFixed(2)} mm³, removed ${r.removed.toFixed(2)} mm³` }
      : { ok: false, detail: `diff ${JSON.stringify({ add: d.added.length, rem: d.removed.length, ch: d.changed.map((x) => x.keys) })}, kernel ${JSON.stringify(r && { added: r.added, removed: r.removed, a: r.volumeA, b: r.volumeB })}, text ${text.slice(0, 200)}` };
  },

  // IGES import (tests/data, written by tests/make_iges.py): a box of six trimmed planes and a cylinder (NURBS side,
  // planes trimmed by circles) sewn into solids, and a B-rep tetrahedron, each with the volume it should have
  async 'iges-import'() {
    const a = window.app, I = await import('/js/igesstep.js'), k = a.kernel;
    const want = { 'box_trimmed.igs': 20 * 30 * 40, 'cyl_trimmed.igs': Math.PI * 100 * 30, 'tetra_brep.igs': 1000 / 6 };
    const out = [];
    let ok = true;
    for (const [name, v] of Object.entries(want)) {
      const text = await (await fetch('/tests/data/' + name)).text();
      const t = I.igesToStep(text);
      const d = M.newDoc(); d.name = name;
      d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: name, data: t.step, name, sew: true }));
      const r = await k.rebuild(d, null, null);
      const bodies = r.body?.bodies || [];
      let vol = 0, kind = bodies.map((b) => b.kind).join(',');
      for (const b of bodies) { const m = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] }); vol += (m.items?.[0] || m).volume || 0; }
      const good = !r.errors.length && bodies.length === 1 && kind === 'solid' && Math.abs(vol - v) < 1e-3 * v;
      ok &&= good;
      out.push(`${name}: ${t.faces} faces / ${t.solids} solids → ${kind || 'nothing'} ${vol.toFixed(2)} mm³${good ? '' : ` (expected ${v.toFixed(2)}; ${r.errors.map(([, m]) => m).join('; ')}; skipped ${JSON.stringify(t.skipped)})`}`);
    }
    // (and as File ▸ Open does it: a new part with the import, sewn)
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    const box = await (await fetch('/tests/data/box_trimmed.igs')).text();
    await a.handleImport({ name: 'box_trimmed.igs', format: 'iges', data: box }, { asPart: true });
    const imp = a.doc.features.find((f) => f.type === 'import');
    const opened = !!imp?.sew && a.doc.name === 'box_trimmed' && (a.result.bodies || []).length === 1 && a.result.bodies[0].kind === 'solid';
    ok &&= opened;
    out.push(`opened as a part: ${opened}`);
    return { ok, detail: out.join(' | ') };
  },

  // a DXF with old-style (R12) polylines read back: RazorCAD's own flat pattern of the sheet-metal tray (its curved V
  // corners are written as POLYLINE … VERTEX … SEQEND): every outline curve is read, and they join into closed loops
  async 'dxf-r12-polylines'(parts) {
    const { KernelClient } = await import('/js/kernelclient.js'), { parseDXF, dxfShapes } = await import('/js/dxfimport.js');
    const { buildDXF, DEFAULT_MAPPING } = await import('/js/dxf.js');
    const k = new KernelClient();
    try {
      const r = await k.rebuild(JSON.parse(parts.find((p) => p.name === 'sheet-metal-tray').json), null, null);
      const f = await k.request('sheetFlat', { bodyId: r.body.bodies.find((b) => b.sheet).id });
      const text = buildDXF(f.ents.filter((e) => e.layer === 'OUTLINE' || e.layer === 'HOLES'), DEFAULT_MAPPING);
      const polylines = (text.match(/\nPOLYLINE\r?\n/g) || []).length;
      const shapes = dxfShapes(parseDXF(text));
      // (the pieces' ends: in a closed outline each end meets another piece's)
      const ends = [];
      for (const s of shapes) {
        const pts = s.line || (s.arc ? [0, 1].map((j) => { const a = ((j ? s.arc.a1 : s.arc.a0) * Math.PI) / 180; return [s.arc.c[0] + s.arc.r * Math.cos(a), s.arc.c[1] + s.arc.r * Math.sin(a)]; }) : null);
        if (pts) ends.push(pts[0], pts[pts.length - 1]);
      }
      const loose = ends.filter((p) => ends.filter((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6).length < 2).length;
      const ok = polylines > 0 && shapes.length > 0 && loose === 0;
      return ok ? { ok: true, detail: `${polylines} R12 polylines read: ${shapes.length} pieces, every end joined` } : { ok: false, detail: `${polylines} polylines, ${shapes.length} pieces, ${loose} loose ends` };
    } finally { k.dispose(); }
  },

  // DXF into a drawing: a small DXF (line, circle, arc, polyline with a bulge, text) placed on the sheet at full
  // size, drawn as lines / circles / curves / text; a big one is scaled down to a standard scale
  async 'dxf-into-drawing'() {
    const a = window.app, P = (await import('/js/platform.js')).platform;
    const ent = (type, codes) => `0\n${type}\n8\n0\n${codes.map(([c, v]) => `${c}\n${v}`).join('\n')}`;
    const dxf = (s) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${s.join('\n')}\n0\nENDSEC\n0\nEOF\n`;
    const small = dxf([ent('LINE', [[10, 0], [20, 0], [11, 100], [21, 0]]), ent('CIRCLE', [[10, 50], [20, 30], [40, 10]]), ent('ARC', [[10, 50], [20, 30], [40, 20], [50, 0], [51, 90]]),
      ent('LWPOLYLINE', [[90, 3], [70, 0], [10, 0], [20, 60], [42, 1], [10, 20], [20, 60], [10, 20], [20, 80]]), ent('TEXT', [[10, 0], [20, 90], [40, 5], [1, 'PLATE 1'], [50, 0]])]);
    const big = dxf([ent('LINE', [[10, 0], [20, 0], [11, 3000], [21, 2000]])]);
    const keep = P.openDXF;
    let text = small;
    P.openDXF = async () => ({ name: 'plate.dxf', text });
    let ed, a1, a2;
    try {
      const k2 = a.ui.newDrawingSetup;
      a.ui.newDrawingSetup = async () => ({ template: BUILTIN_TEMPLATES.find((t) => t.id === 'builtin:A3L'), name: 'DXF', props: {}, sheet: null });
      try { await a.newDrawing(); } finally { a.ui.newDrawingSetup = k2; }
      ed = a.drawing;
      a1 = await ed.insertDXF();
      text = big;
      a2 = await ed.insertDXF();
    } finally { P.openDXF = keep; }
    const prims = D2.annPrims(ed.doc, a1, {});
    const kinds = prims.reduce((m, p) => ({ ...m, [p.t]: (m[p.t] || 0) + 1 }), {});
    const xs = prims.flatMap((p) => (p.t === 'line' ? [p.a[0], p.b[0]] : p.t === 'circle' ? [p.c[0] - p.r, p.c[0] + p.r] : p.pts ? p.pts.map((q) => q[0]) : [p.p[0]]));
    const width = Math.max(...xs) - Math.min(...xs);
    const ok = a1.scale === 1 && kinds.line === 2 && kinds.circle === 1 && kinds.poly === 2 && kinds.text === 1 && prims.find((p) => p.t === 'text').text === 'PLATE 1' && Math.abs(width - 100) < 1e-6
      && a2.scale > 0 && a2.scale < 0.2 && ed.doc.anns.filter((x) => x.type === 'dxf').length === 2;
    return ok ? { ok: true, detail: `placed at 1:1 (${JSON.stringify(kinds)}, 100 mm wide); 3000 mm line at 1:${1 / a2.scale}` }
      : { ok: false, detail: `scale ${a1?.scale}, kinds ${JSON.stringify(kinds)}, width ${width}, big scale ${a2?.scale}` };
  },

  // fillets: radius set at each vertex (R2 at one end of a cube's top edge, R6 at the other: the top face stops
  // about r short of the edge at each end); setback corners (three R4 fillets meeting, blended from 8 mm: one solid,
  // a new corner, about the same volume)
  async 'fillet-vertex-setback'() {
    const k = window.app.kernel;
    const cube = () => {
      const d = M.newDoc();
      const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const pts = [[-20, -20], [20, -20], [20, 20], [-20, 20]];
      Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth: 40 }));
      return d;
    };
    const volOf = async (r) => { const m = await k.request('measure', { refs: [{ kind: 'body', id: r.body.bodies[0].id }] }); return (m.items?.[0] || m).volume; };
    // 1. radius at each vertex
    const d1 = cube();
    d1.features.push(M.createFeature(d1, 'fillet', { filletType: 'variable', radiusMode: 'vertices', radius: 3, edges: [{ p: [0, 40, 20] }], vertexRadii: [{ p: [-20, 40, 20], r: 2 }, { p: [20, 40, 20], r: 6 }] }));
    const r1 = await k.rebuild(d1, null, null);
    const fid = d1.features[2].id, vs = r1.info?.[fid]?.vertices || [];
    const V = r1.body?.vertices || [];
    // (the top face's edge near each end: the largest z of the top face's points there)
    const topZ = (x0) => { let z = -Infinity; for (let i = 0; i < V.length; i += 3) if (Math.abs(V[i + 1] - 40) < 1e-4 && Math.abs(V[i] - x0) < 1e-3 && V[i + 2] < 19.999) z = Math.max(z, V[i + 2]); return z; };
    const zl = topZ(-20), zr = topZ(20);
    const v1 = r1.body?.bodies?.length ? await volOf(r1) : 0, want = 64000 - (1 - Math.PI / 4) * 40 * (4 + 12 + 36) / 3;
    const vertexOk = !r1.errors.length && vs.length === 2 && Math.abs(v1 - want) < 0.02 * (64000 - want) + 2 && Math.abs(zl - 18) < 0.05 && Math.abs(zr - 14) < 0.05;
    // 2. setback corners
    const corner = [{ p: [0, 40, 20] }, { p: [20, 40, 0] }, { p: [20, 20, 20] }];
    const d2 = cube(); d2.features.push(M.createFeature(d2, 'fillet', { radius: 4, edges: corner }));
    const d3 = cube(); d3.features.push(M.createFeature(d3, 'fillet', { radius: 4, edges: corner, setback: 8 }));
    // (measured straight after each build: the kernel measures what it built last)
    const r2 = await k.rebuild(d2, null, null), v2 = await volOf(r2);
    const r3 = await k.rebuild(d3, null, null), v3 = r3.body?.bodies?.length ? await volOf(r3) : 0;
    const b2 = r2.body.bodies[0], b3 = r3.body?.bodies?.[0];
    const setbackOk = !r3.errors.length && r3.body.bodies.length === 1 && b3.kind === 'solid' && Math.abs(v3 - v2) < 0.01 * v2 && Math.abs(v3 - v2) > 0.01 && /1 corner/.test(r3.notes?.[d3.features[2].id] || '');
    return vertexOk && setbackOk ? { ok: true, detail: `vertex radii: ${vs.length} vertices, volume ${v1.toFixed(1)} (≈ ${want.toFixed(1)}), top face ends at z ${zl.toFixed(2)} / ${zr.toFixed(2)}; setback: ${b2.faceCount} → ${b3.faceCount} faces, volume ${v2.toFixed(1)} → ${v3.toFixed(1)}` }
      : { ok: false, detail: `vertex: errors ${JSON.stringify(r1.errors)}, vertices ${JSON.stringify(vs)}, vol ${v1} vs ${want}, z ${zl} / ${zr}; setback: note ${JSON.stringify(r3.notes)}, errors ${JSON.stringify(r3.errors)}, bodies ${r3.body?.bodies?.length}, kind ${b3?.kind}, faces ${b2.faceCount}/${b3?.faceCount}, vol ${v2} / ${v3}` };
  },

  // curvature control: a 3D spline set to C2 has the same curvature on both sides of every point it runs through
  // (the C1 one jumps); an end weight of 2 doubles the first handle; a loft through three profiles builds with C2,
  // C1 and smoothing, with about the same volume
  async 'curvature-splines'() {
    const S3 = await import('/js/sketch3dmodel.js'), k = window.app.kernel;
    const f = { pts: [[0, 0, 0], [20, 15, 0], [40, -5, 10], [60, 20, 0], [80, 0, 5]].map(([x, y, z], i) => ({ id: 'p' + i, x, y, z })), segs: [], rels: [] };
    const seg = (extra) => ({ id: 's', type: 'spline', pts: f.pts.map((p) => p.id), ...extra });
    const jumps = (s) => { const q = S3.splineGeom(f, s).pieces; let m = 0; for (let i = 1; i < q.length; i++) m = Math.max(m, Math.abs(S3.bezierCurvature(q[i - 1], 1).k - S3.bezierCurvature(q[i], 0).k)); return m; };
    const j1 = jumps(seg({})), j2 = jumps(seg({ smooth: 'c2' }));
    const h = (s) => { const q = S3.splineGeom(f, s).pieces[0]; return Math.hypot(...[0, 1, 2].map((i) => q[1][i] - q[0][i])); };
    const wOk = Math.abs(h(seg({ w0: 2 })) - 2 * h(seg({}))) < 1e-9;
    // lofts
    const loftDoc = (opts) => {
      const d = M.newDoc(), add = (t, p) => { const x = M.createFeature(d, t, p); d.features.push(x); return x; };
      const sq = (plane, w) => { const s = M.createFeature(d, 'sketch', { plane: { ref: plane } }); const pts = [[-w, -w], [w, -w], [w, w], [-w, w]]; Object.assign(s, { points: pts.map(([x, y], i) => ({ id: 'p' + (i + 1), x, y })), curves: pts.map((_, i) => ({ id: 'c' + (i + 1), type: 'line', p1: 'p' + (i + 1), p2: 'p' + ((i + 1) % 4 + 1), construction: false })), constraints: [] }); d.features.push(s); return s; };
      const p1 = add('plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 20 }), p2 = add('plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 40 });
      const a = sq('top', 20), b = sq(p1.id, 10), c = sq(p2.id, 20);
      add('loft', { profiles: [a.id, b.id, c.id], ...opts });
      return d;
    };
    const vols = [];
    let loftOk = true;
    for (const opts of [{}, { continuity: 'C1' }, { continuity: 'C1', smoothing: true }]) {
      const r = await k.rebuild(loftDoc(opts), null, null);
      const b = r.body?.bodies?.[0];
      if (r.errors.length || !b || b.kind !== 'solid') { loftOk = false; vols.push(`${JSON.stringify(opts)}: ${JSON.stringify(r.errors)}`); continue; }
      const m = await k.request('measure', { refs: [{ kind: 'body', id: b.id }] });
      vols.push((m.items?.[0] || m).volume);
    }
    loftOk &&= vols.every((v) => typeof v === 'number' && Math.abs(v - vols[0]) < 0.15 * vols[0]);
    const ok = j1 > 1e-4 && j2 < 1e-9 && wOk && loftOk;
    return ok ? { ok: true, detail: `curvature jump at the points: C1 ${j1.toExponential(2)}, C2 ${j2.toExponential(2)}; end weight ok; lofts ${vols.map((v) => Math.round(v)).join(' / ')} mm³` }
      : { ok: false, detail: `jumps C1 ${j1} C2 ${j2}, weight ${wOk}, lofts ${vols.join(' | ')}` };
  },

  // the browser version's notice: above the window, as wide as it (the text wraps), gone with ✕
  async 'web-notice'() {
    const a = window.app, root = document.getElementById('app');
    let kept = null;
    try { kept = localStorage.getItem('razorcad.webNoticeClosed'); localStorage.removeItem('razorcad.webNoticeClosed'); } catch { /* no storage */ }
    a.ui.showWebNotice();
    const n = document.getElementById('web-notice');
    const fits = !!n && n.getBoundingClientRect().width <= root.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1 && root.classList.contains('with-notice');
    n?.querySelector('.x').click();
    const gone = !document.getElementById('web-notice') && !root.classList.contains('with-notice');
    try { if (kept === null) localStorage.removeItem('razorcad.webNoticeClosed'); else localStorage.setItem('razorcad.webNoticeClosed', kept); } catch { /* no storage */ }
    // Many open tabs must not widen the app after closing the notice (and move the model off screen on zoom).
    const bar = document.getElementById('doc-title'), tabs = [];
    let bounded = false;
    try {
      for (let i = 0; i < 40; i++) {
        const tab = bar.querySelector('.doctab').cloneNode(true);
        tab.querySelector('span').textContent = `Layout regression part ${i + 1}`;
        bar.appendChild(tab); tabs.push(tab);
      }
      const view = document.getElementById('viewport').getBoundingClientRect();
      bounded = document.documentElement.scrollWidth <= innerWidth + 1 && view.right <= innerWidth + 1;
    } finally { tabs.forEach((tab) => tab.remove()); }
    return fits && gone && bounded ? { ok: true, detail: 'fits the window; closes; many tabs keep the viewport within the window' }
      : { ok: false, detail: `fits ${fits}, gone ${gone}, viewport bounded with many tabs ${bounded}` };
  },

  // no browser right-click menu over RazorCAD (the browser version): a right-click on a panel, the status bar or the
  // view is kept from the browser; a text field keeps its menu (cut, copy, paste); RazorCAD's own menu on a feature
  // in the tree still opens
  // a point at the midpoint of an arc: half way round it (a quarter arc of R50 from 0° to 90°: at 45°), also after
  // the arc's end moves; and the relation is offered for a point and an arc
  async 'sketch-arc-midpoint'() {
    const S = await import('/js/sketchmodel.js'), { solveSketch } = await import('/js/solver.js');
    const sk = S.newSketchData();
    const c = S.addPoint(sk, 0, 0), a = S.addPoint(sk, 50, 0), b = S.addPoint(sk, 0, 50), m = S.addPoint(sk, 10, 5);
    const arc = S.addArc(sk, c, a, b);
    S.addRel(sk, 'fix', [c], { x: 0, y: 0 }); S.addRel(sk, 'fix', [a], { x: 50, y: 0 });
    const fixB = S.addRel(sk, 'fix', [b], { x: 0, y: 50 });
    S.addRel(sk, 'midpoint', [m, arc]);
    const r1 = solveSketch(sk, (x) => +x);
    const M1 = { ...S.getPoint(sk, m) }, want = 50 / Math.SQRT2;
    const at45 = Math.abs(M1.x - want) < 1e-6 && Math.abs(M1.y - want) < 1e-6;
    // the end moved to 180°: the midpoint follows to 90°
    Object.assign(fixB, { x: -50, y: 0 });
    const r2 = solveSketch(sk, (x) => +x);
    const M2 = S.getPoint(sk, m);
    const at90 = Math.abs(M2.x) < 1e-6 && Math.abs(M2.y - 50) < 1e-6;
    // offered in the sketcher for a point and an arc
    const sketcher = window.app.sketcher, keep = sketcher.selectedItems;
    sketcher.selectedItems = () => [{ kind: 'point', id: m }, { kind: 'arc', id: arc }];
    let offered;
    try { offered = sketcher.applicableRelations().includes('midpoint'); } finally { sketcher.selectedItems = keep; }
    const ok = r1.ok && r2.ok && at45 && at90 && offered;
    return ok ? { ok: true, detail: `at 45° (${M1.x.toFixed(4)}, ${M1.y.toFixed(4)}); the arc's end moved, at 90°; offered for a point and an arc` }
      : { ok: false, detail: `solved ${r1.ok}/${r2.ok}, (${M1.x}, ${M1.y}) then (${M2.x}, ${M2.y}), offered ${offered}` };
  },

  // sketch pattern along a curve: a small circle on an arc of radius 50, four copies 20 apart along it (turned with it):
  // each copy's centre on the arc, 20 further along; past an open curve's end no more copies; along a line: the copies
  // go its way (45°)
  async 'sketch-pattern-parametric'() {
    const S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const sk = S.newSketchData();
    const origin = S.addPoint(sk, 0, 0), circle = S.addCircle(sk, origin, 2);
    const start = S.addPoint(sk, -10, 0), end = S.addPoint(sk, 100, 0), path = S.addLine(sk, start, end, true);
    const radius = S.addRel(sk, 'dim', [circle], { kind: 'radius', value: 2 });
    let count = 3;
    const ev = (x) => x === 'count' ? count : Number(x);
    const p = S.setSketchPattern(sk, { sources: [circle], path, n1: 'count', d1: '10' }, ev);
    const first = p.generated.curves[0], centre = () => S.getPoint(sk, S.getCurve(sk, first).c);
    if (p.made !== 2 || Math.abs(centre().x - 10) > 1e-6) return { ok: false, detail: 'Initial placement' };
    radius.value = 5;
    S.getPoint(sk, end).x = -10; S.getPoint(sk, end).y = 100;
    count = 5; p.d1 = '7';
    const r = V.solveSketch(sk, ev);
    if (!r.ok || r.bad.length || p.generated.curves.length !== 4 || p.generated.curves[0] !== first || Math.abs(S.getCurve(sk, first).r - 5) > 1e-6 || Math.abs(centre().y - 7) > 1e-6) return { ok: false, detail: 'Source dimension, path, expression count or spacing did not update' };
    count = 2; V.solveSketch(sk, ev);
    count = 5; V.solveSketch(sk, ev);
    if (p.generated.curves[0] !== first || p.made !== 4) return { ok: false, detail: 'IDs changed after resizing' };
    const reopened = JSON.parse(JSON.stringify(sk));
    const rr = V.solveSketch(reopened, ev);
    const a = window.app, doc = M.newDoc(), f = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    doc.equations = [{ name: 'count', expr: String(count) }];
    Object.assign(f, reopened); doc.features.push(f);
    const built = await a.kernel.rebuild(doc, null, null);
    const errors = [...built.errors];
    if (!rr.ok || errors.length) return { ok: false, detail: `Reopen / kernel rebuild: ${JSON.stringify(errors)}` };
    doc.equations[0].expr = '3';
    const resized = await a.kernel.rebuild(doc, null, null);
    if (resized.errors.length || resized.sketches[f.id]?.data.patterns[0].made !== 2) return { ok: false, detail: 'Changing the quantity equation did not rebuild the stored pattern' };
    S.deleteItems(sk, [circle]);
    return { ok: !sk.patterns.length && !sk.curves.some((c) => c.id === first), detail: 'Source dimension, path, quantity expression and spacing followed; stable IDs; save/reopen and kernel rebuild; source deletion removes copies' };
  },

  // a bolt hole Ø12.5 on PCD 250 (a horizontal centerline from the origin, 125 long) patterned 10 round the origin: the
  // copies are kept with the pattern, so the sketch is fully defined, they follow the hole and the PCD, and the count
  // can be changed later; and an airfoil's chord patterned brings the airfoil
  async 'sketch-pattern-circular'() {
    const S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const sk = S.newSketchData(), ev = Number;
    const c = S.addPoint(sk, 125, 0), hole = S.addCircle(sk, c, 6.25), cl = S.addLine(sk, 'O', c, true);
    S.addRel(sk, 'horizontal', [cl]);
    const pcd = S.addRel(sk, 'dim', ['O', c], { kind: 'distance', value: 125 }), dia = S.addRel(sk, 'dim', [hole], { kind: 'diameter', value: 12.5 });
    const p = S.setSketchPattern(sk, { kind: 'circular', sources: [hole], n: '10', total: '360', centre: 'O' }, ev);
    const at = (k) => S.getPoint(sk, S.getCurve(sk, p.generated.curves[k]).c);
    const near = (q, a, r) => Math.hypot(q.x - r * Math.cos((a * Math.PI) / 180), q.y - r * Math.sin((a * Math.PI) / 180)) < 1e-6;
    let r = V.solveSketch(sk, ev);
    const dof = V.analyzeSketch(sk, ev).dofDefined;
    if (!r.ok || p.made !== 9 || !near(at(0), 36, 125) || !near(at(8), 324, 125) || dof !== 0) return { ok: false, detail: `made ${p.made}, first at ${JSON.stringify(at(0))}, ${dof} freedoms` };
    pcd.value = 150; dia.value = 14; p.n = '8';
    r = V.solveSketch(sk, ev);
    const rr = S.getCurve(sk, p.generated.curves[6]).r;
    if (!r.ok || p.made !== 7 || !near(at(0), 45, 150) || Math.abs(rr - 7) > 1e-6) return { ok: false, detail: `after the change: made ${p.made}, first at ${JSON.stringify(at(0))}, radius ${rr}` };
    // an airfoil on a chord line, patterned 11 round: each copy of the chord carries its airfoil, which follows the
    // original's section; deleting the pattern takes them away
    const sa = S.newSketchData(), le = S.addPoint(sa, 0, 220), te = S.addPoint(sa, 155, 275), ch = S.addLine(sa, le, te, true);
    sa.airfoils = [{ id: 'af1', line: ch, spec: { kind: 'clarky', t: 13.8 }, sharpTE: true, flip: false, swap: false, noseR: 4.5, open: true }];
    const pa = S.setSketchPattern(sa, { kind: 'circular', sources: [ch], n: '11', total: '360', centre: 'O' }, ev);
    sa.airfoils[0].spec.t = 12;
    V.solveSketch(sa, ev);
    const foils = sa.airfoils.filter((a) => a.pattern === pa.id);
    if (foils.length !== 10 || !foils.every((a) => pa.generated.curves.includes(a.line) && a.spec.t === 12 && a.noseR === 4.5)) return { ok: false, detail: `airfoil copies: ${JSON.stringify(foils.map((a) => [a.line, a.spec.t]))}` };
    S.removeSketchPattern(sa, pa.id);
    if (sa.airfoils.length !== 1) return { ok: false, detail: `${sa.airfoils.length} airfoils left after removing the pattern` };
    return { ok: true, detail: '9 copies, fully defined; followed the PCD, the hole size and a count of 8; an airfoil patterned with its chord' };
  },

  async 'sketch-pattern-curved-updates'() {
    const S = await import('/js/sketchmodel.js'), V = await import('/js/solver.js');
    const sk = S.newSketchData(), o = S.addPoint(sk, 0, 0), a = S.addPoint(sk, 50, 0), b = S.addPoint(sk, 0, 50);
    const path = S.addArc(sk, o, a, b, true), centre = S.addPoint(sk, 50, 0), circle = S.addCircle(sk, centre, 2);
    const end = S.addPoint(sk, 54, 0), line = S.addLine(sk, centre, end, true);
    const p = S.setSketchPattern(sk, { sources: [circle, line], path, n1: '6', d1: '20', turn: true });
    if (p.made !== 3) return { ok: false, detail: 'Open end did not limit instances' };
    const first = p.generated.curves[0];
    S.getPoint(sk, a).x = 100; S.getPoint(sk, b).y = 100;
    S.getPoint(sk, centre).x = 100; S.getPoint(sk, end).x = 106;
    const r = V.solveSketch(sk, Number);
    if (!r.ok || p.made !== 5 || p.generated.curves[0] !== first) return { ok: false, detail: 'Path length edit did not regenerate instances' };
    for (let i = 0; i < p.made; i++) {
      const c = S.getCurve(sk, p.generated.curves[i * 2]), l = S.getCurve(sk, p.generated.curves[i * 2 + 1]);
      const q = S.getPoint(sk, c.c), tip = S.getPoint(sk, l.p2), angle = 20 * (i + 1) / 100;
      if (!l.construction || Math.hypot(q.x - 100 * Math.cos(angle), q.y - 100 * Math.sin(angle)) > 0.01 || Math.hypot(tip.x - q.x - 6 * Math.cos(angle), tip.y - q.y - 6 * Math.sin(angle)) > 0.03) return { ok: false, detail: 'Circle / construction-line source or tangent rotation did not update' };
    }
    p.path = ''; p.a1 = '0'; p.n1 = '2'; p.n2 = '3'; p.d2 = '8'; p.a2 = '90';
    const two = V.solveSketch(sk, Number);
    if (!two.ok || p.made !== 5) return { ok: false, detail: 'Second direction failed' };
    const splineSketch = S.newSketchData(), handles = [[0, 0], [20, 0], [20, 30], [40, 30]].map(([x, y]) => S.addPoint(splineSketch, x, y));
    const spline = S.addCtrlSpline(splineSketch, handles, 3, true), seed = S.addPoint(splineSketch, 0, 0), seedCircle = S.addCircle(splineSketch, seed, 2);
    const sp = S.setSketchPattern(splineSketch, { sources: [seedCircle], path: spline, n1: '3', d1: '10', turn: true });
    const copy = sp.generated.curves[0], before = { ...S.getPoint(splineSketch, S.getCurve(splineSketch, copy).c) };
    S.getPoint(splineSketch, handles[1]).y = 30;
    const moved = V.solveSketch(splineSketch, Number), after = S.getPoint(splineSketch, S.getCurve(splineSketch, copy).c);
    return { ok: moved.ok && sp.generated.curves[0] === copy && Math.hypot(after.x - before.x, after.y - before.y) > 1, detail: 'Arc and spline path edits, source circle / construction line, rotation, open ends and two-direction pattern followed' };
  },

  async 'sketch-pattern-panel'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true); await wait(300);
    const sk = a.sketcher;
    const origin = S.addPoint(sk.f, 0, 0), circle = S.addCircle(sk.f, origin, 3);
    const start = S.addPoint(sk.f, 0, -10), end = S.addPoint(sk.f, 100, -10), path = S.addLine(sk.f, start, end, true);
    sk.changed(); sk.sel = new Set([circle]);
    const before = sk.snapshotData();
    sk.linearPatternSel();
    if (document.querySelector('.modal-back') || !document.querySelector('#pm [data-pattern="d1"]') || !sk.patternPreview) return { ok: false, detail: `Missing docked panel / preview: ${sk.patternError}; sources ${JSON.stringify(sk.patternDraft?.sources)}` };
    const pathInput = document.querySelector('#pm [data-pattern="path"]');
    pathInput.value = path; pathInput.dispatchEvent(new Event('change'));
    const spacing = document.querySelector('#pm [data-pattern="d1"]');
    spacing.value = '12'; spacing.dispatchEvent(new Event('input'));
    if (sk.snapshotData() !== before) return { ok: false, detail: 'Preview changed the actual sketch' };
    a.cancelPM();
    if (sk.patternDraft || sk.snapshotData() !== before || a.mode !== 'sketch') return { ok: false, detail: 'Cancel modified or exited the sketch' };
    sk.sel.clear(); sk.linearPatternSel();
    const v = viewEvents();
    const onCircle = sk.frame.o.clone().addScaledVector(sk.frame.u, 3);
    await v.click(...v.toScreen(onCircle));
    if (!sk.patternDraft.sources.includes(circle)) return { ok: false, detail: 'Source could not be picked after opening the command' };
    const pick = [...document.querySelectorAll('#pm button')].find((b) => b.textContent === 'Pick a line or curve'); pick.click();
    const world = sk.frame.o.clone().addScaledVector(sk.frame.u, 50).addScaledVector(sk.frame.v, -10);
    const pos = v.toScreen(world); await v.click(...pos);
    if (sk.patternDraft.path !== path) return { ok: false, detail: 'Path could not be picked after opening the command' };
    await a.okPM();
    const id = sk.f.patterns?.[0]?.id;
    if (!id || a.mode !== 'sketch') return { ok: false, detail: 'Accept did not create a persistent pattern' };
    sk.undo();
    if (sk.f.patterns?.length) return { ok: false, detail: 'Undo left a pattern behind' };
    sk.redo();
    if (sk.f.patterns?.[0]?.id !== id) return { ok: false, detail: 'Redo lost the pattern' };
    sk.sel.clear(); sk.linearPatternSel(id);
    const n = document.querySelector('#pm [data-pattern="n1"]'); n.value = '4'; n.dispatchEvent(new Event('input'));
    for (const expr of ['125/6', '125/(6-1)']) {
      const spacing = document.querySelector('#pm [data-pattern="d1"]');
      spacing.value = expr; spacing.dispatchEvent(new Event('input'));
      if (sk.patternError || !sk.patternPreview) return { ok: false, detail: `Expression preview failed: ${expr}: ${sk.patternError}` };
    }
    n.value = '6'; n.dispatchEvent(new Event('input'));
    await a.okPM();
    const pattern = sk.f.patterns[0];
    const centres = pattern.generated.curves.map((id) => S.getPoint(sk.f, S.getCurve(sk.f, id).c));
    const ok = sk.f.patterns.length === 1 && pattern.made === 5 && pattern.d1 === '125/(6-1)' &&
      new Set(pattern.generated.points).size === pattern.generated.points.length &&
      centres.every((q, i) => Math.abs(q.x - 25 * (i + 1)) < 1e-8 && Math.abs(q.y) < 1e-8);
    return { ok, detail: 'Docked preview, selection, cancel/accept, undo/redo, repeated quantity and arithmetic spacing edits with distinct copies' };
  },

  async 'sketch-pattern-path'() {
    const S = await import('/js/sketchmodel.js');
    const bad = [], out = [];
    {
      const sk = S.newSketchData();
      const O = S.addPoint(sk, 0, 0), A = S.addPoint(sk, 50, 0), B = S.addPoint(sk, 0, 50);
      const arc = S.addArc(sk, O, A, B);
      const c0 = S.addPoint(sk, 50, 0), circ = S.addCircle(sk, c0, 2);
      const r = S.patternAlongCurve(sk, [circ], arc, { n: 4, d: 20, turn: true });
      const centres = r.ids.map((id) => S.getPoint(sk, S.getCurve(sk, id).c));
      const off = centres.map((q, k) => { const a = (20 * (k + 1)) / 50; return Math.hypot(q.x - 50 * Math.cos(a), q.y - 50 * Math.sin(a)); });
      const worst = Math.max(...off);
      if (r.made !== 3 || worst > 0.01) bad.push(`along the arc: ${r.made} copies, ${worst.toFixed(4)} mm off`); else out.push(`along the arc: 3 copies on it (within ${worst.toFixed(4)} mm)`);
      // (the arc is 78.5 long: 5 copies 20 apart only fit 3)
      const r2 = S.patternAlongCurve(sk, [circ], arc, { n: 6, d: 20 });
      if (r2.made !== 3) bad.push(`past the end: ${r2.made} copies (3 fit)`); else out.push('past its end: no more copies');
    }
    {
      const sk = S.newSketchData();
      const c0 = S.addPoint(sk, 0, 0), circ = S.addCircle(sk, c0, 2);
      const r = S.linearPattern(sk, [circ], { n1: 3, d1: 10, a1: 45 });
      const q = S.getPoint(sk, S.getCurve(sk, r[1]).c), e = Math.hypot(q.x - 20 * Math.SQRT1_2, q.y - 20 * Math.SQRT1_2);
      if (e > 1e-9) bad.push(`along 45°: ${e} off`); else out.push('along 45°: on the line');
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: out.join('; ') };
  },

  // Sketch Fillet where a line meets an arc, and where two arcs meet: the fillet is tangent to both (its centre r from
  // the line, R ± r from each arc's centre), the curves are cut back to it, and the sketch still solves
  async 'sketch-projected-fillet-endpoints'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    const doc = M.newDoc(), source = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const p = S.addPoint(source, 0, 15), q = S.addPoint(source, 0, 15);
    const c1 = S.addPoint(source, -20, 0), c2 = S.addPoint(source, 20, 0), e1 = S.addPoint(source, 5, 0), e2 = S.addPoint(source, -5, 0);
    const first = S.addArc(source, c1, e1, p), second = S.addArc(source, c2, q, e2);
    S.addRel(source, 'coincident', [p, q]);
    const target = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const frame = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
    const copied = [first, second].map((cid) => S.addProjected(target, S.projectCurve(frame, S.curve3D(source, S.getCurve(source, cid), frame)), { kind: 'sketch', fid: source.id, cid })[0]);
    S.mergePoints(target, S.getCurve(target, copied[1]).p1, S.getCurve(target, copied[0]).p2);
    doc.features.push(source, target);
    const initial = await a.kernel.rebuild(doc, null, null);
    if (initial.errors.length) return { ok: false, detail: 'Initial projection failed' };
    const initialData = initial.sketches[target.id].data;
    if (S.getCurve(initialData, copied[0]).p2 !== S.getCurve(initialData, copied[1]).p1) return { ok: false, detail: 'Matching projected endpoints were unnecessarily split' };
    S.blendCorner(source, p, 3); source.rev = M.newRev();
    const rebuilt = await a.kernel.rebuild(doc, null, null);
    if (rebuilt.errors.length) return { ok: false, detail: `Filleted source broke its projection: ${JSON.stringify(rebuilt.errors)}` };
    const data = rebuilt.sketches[target.id].data;
    const one = S.getCurve(data, copied[0]), two = S.getCurve(data, copied[1]);
    if (one.p2 === two.p1) return { ok: false, detail: 'Separated source endpoints still share a projected point' };
    for (const [id, curve, key] of [[first, one, 'p2'], [second, two, 'p1']]) {
      const expected = S.getPoint(source, S.getCurve(source, id)[key]), actual = S.getPoint(data, curve[key]);
      if (Math.hypot(expected.x - actual.x, expected.y - actual.y) > 1e-6) return { ok: false, detail: 'Projection did not follow the trimmed endpoint' };
    }
    return { ok: true, detail: 'Shared projected arc endpoints stay joined until a source fillet separates them; kernel rebuild preserves both links without conflicting targets' };
  },

  async 'sketch-hide-dependent-projections'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const doc = M.newDoc();
    const source = M.createFeature(doc, 'sketch', { plane: { ref: 'front' }, visible: true });
    const p = S.addPoint(source, 0, 0), q = S.addPoint(source, 10, 0), line = S.addLine(source, p, q);
    const dependent = M.createFeature(doc, 'sketch', { plane: { ref: 'front' }, visible: true });
    const copied = S.addProjected(dependent, [{ type: 'line', a: [0, 0], b: [10, 0] }], { kind: 'sketch', fid: source.id, cid: line })[0];
    const indirect = M.createFeature(doc, 'sketch', { plane: { ref: 'front' }, visible: true });
    S.addProjected(indirect, [{ type: 'line', a: [0, 0], b: [10, 0] }], { kind: 'sketch', fid: dependent.id, cid: copied });
    const independent = M.createFeature(doc, 'sketch', { plane: { ref: 'front' }, visible: true });
    S.addLine(independent, S.addPoint(independent, 0, 30), S.addPoint(independent, 10, 30));
    doc.features.push(source, dependent, indirect, independent);
    if (!M.referencesOf(doc, { type: 'plane', refs: [{ kind: 'sketch', sketch: source.id, curve: line }] }).has(source.id)) return { ok: false, detail: 'Reference-plane sketch dependency was not recognised' };
    await a.setDoc(doc); a.vis.sketches = true;
    const original = a.viewport.setSketches;
    let displayed = [];
    a.viewport.setSketches = function (list) { displayed = list; return original.call(this, list); };
    try {
      a.updateSketchDisplay();
      if (displayed.length !== 4) return { ok: false, detail: 'Expected all four sketches before editing' };
      await a.enterSketch(source, false);
      if (displayed.length !== 1 || displayed[0].polylines[0].pts[0][1] !== 30) return { ok: false, detail: 'Dependent or transitive projections remained visible, or independent references were hidden' };
      S.getPoint(source, q).x = 20; a.sketcher.changed();
      a.exitSketch(true); await a.rebuild(); a.updateSketchDisplay();
      const result = a.result.sketches.get(indirect.id)?.sketch;
      const c = result?.curves[0], end = c && S.getPoint(result, c.p2);
      if (displayed.length !== 4 || Math.abs(end?.x - 20) > 1e-6) return { ok: false, detail: 'Dependent projections did not return with rebuilt geometry' };
      await a.enterSketch(source, false);
      S.getPoint(source, q).x = 25; a.sketcher.changed();
      a.exitSketch(false); await a.rebuild(); a.updateSketchDisplay();
      return { ok: displayed.length === 4 && S.getPoint(source, q).x === 20, detail: 'Direct and transitive projections hidden while editing; independent references kept; rebuilt projections restored on save and cancel' };
    } finally { a.viewport.setSketches = original; }
  },

  async 'sketch-fillet-arcs-click'() {
    const a = window.app, S = await import('/js/sketchmodel.js');
    await a.newDocument?.(); closeModals();
    const f = M.createFeature(a.doc, 'sketch', { plane: { ref: 'front' } });
    a.doc.features.push(f); a.commit(); await a.enterSketch(f, true); await wait(300);
    const sk = a.sketcher;
    const p = S.addPoint(sk.f, 0, 15), q = S.addPoint(sk.f, 0, 15);
    const c1 = S.addPoint(sk.f, -20, 0), c2 = S.addPoint(sk.f, 20, 0), end1 = S.addPoint(sk.f, 5, 0), end2 = S.addPoint(sk.f, -5, 0);
    S.addArc(sk.f, c1, end1, p); S.addArc(sk.f, c2, q, end2);
    S.addRel(sk.f, 'coincident', [p, q]); sk.changed();
    sk.filletR = 3; sk.setTool('sfillet');
    sk.normalTo(false);
    a.viewport.camera.updateMatrixWorld(true);
    const v = viewEvents(), corner = sk.frame.o.clone().addScaledVector(sk.frame.v, 15);
    await v.click(...v.toScreen(corner));
    const count = () => sk.f.curves.filter((c) => c.type === 'arc').length;
    if (count() !== 3 || !sk.solveOk) return { ok: false, detail: `Clicking coincident arc endpoints did not create a valid fillet (${count()} arcs; ${sk.solveMsg || 'no solver error'})` };
    sk.undo(); if (count() !== 2) return { ok: false, detail: 'Undo did not restore both arcs' };
    sk.redo(); if (count() !== 3 || !sk.solveOk) return { ok: false, detail: 'Redo did not restore the fillet' };
    return { ok: true, detail: 'Pointer click creates an R3 arc fillet; undo restores two arcs and redo restores the solved fillet' };
  },

  async 'sketch-fillet-coincident-arcs'() {
    const S = await import('/js/sketchmodel.js'), { solveSketch } = await import('/js/solver.js');
    for (const variant of ['coincident', 'chain', 'origin', 'construction']) {
      const sk = S.newSketchData(), y = variant === 'origin' ? -15 : 0;
      const p = variant === 'origin' ? 'O' : S.addPoint(sk, 0, y + 15), q = S.addPoint(sk, 0, y + 15);
      const c1 = S.addPoint(sk, -20, y), c2 = S.addPoint(sk, 20, y), a = S.addPoint(sk, 5, y), b = S.addPoint(sk, -5, y);
      const first = S.addArc(sk, c1, a, p), second = S.addArc(sk, c2, q, b);
      if (variant === 'chain') {
        const mid = S.addPoint(sk, 0, y + 15);
        S.addRel(sk, 'coincident', [p, mid]); S.addRel(sk, 'coincident', [mid, q]);
      } else S.addRel(sk, 'coincident', [p, q]);
      if (variant === 'construction') S.addLine(sk, p, S.addPoint(sk, 0, 40), true);
      const before = JSON.stringify(sk);
      let failed = false;
      try { S.blendCorner(sk, q, 1000); } catch { failed = true; }
      if (!failed || JSON.stringify(sk) !== before) return { ok: false, detail: `${variant}: a failed fillet changed the sketch` };
      const ids = S.blendCorner(sk, q, 3), fillet = S.getCurve(sk, ids[3]);
      const solution = solveSketch(sk, Number);
      if (!solution.ok || solution.bad.length || Math.abs(S.radiusOf(sk, fillet) - 3) > 1e-6) return { ok: false, detail: `${variant}: fillet did not solve at R3` };
      for (const id of [first, second]) {
        const c = S.getCurve(sk, id), shared = [c.p1, c.p2].find((q) => [fillet.p1, fillet.p2].includes(q));
        if (!shared) return { ok: false, detail: `${variant}: disconnected fillet` };
        const p = S.getPoint(sk, shared), a = S.getPoint(sk, c.c), b = S.getPoint(sk, fillet.c);
        const u = [p.x - a.x, p.y - a.y], v = [p.x - b.x, p.y - b.y];
        if (Math.abs(u[0] * v[1] - u[1] * v[0]) / (Math.hypot(...u) * Math.hypot(...v)) > 1e-6) return { ok: false, detail: `${variant}: fillet is not tangent` };
      }
    }
    return { ok: true, detail: 'Two arcs joined by Coincident, a coincidence chain, the origin and a construction-line corner; R3, shared ends, tangency and no mutation on failure' };
  },

  async 'sketch-fillet-arcs'() {
    const S = await import('/js/sketchmodel.js'), { solveSketch } = await import('/js/solver.js');
    const out = [], bad = [];
    const check = (name, sk, ids, curves) => {
      const r0 = solveSketch(sk, (x) => +x);
      const arc = S.getCurve(sk, ids[3]), O = S.getPoint(sk, arc.c), R = S.radiusOf(sk, arc);
      const fits = curves.map((c) => {
        const cc = S.getCurve(sk, c);
        if (cc.type === 'line') { const a = S.getPoint(sk, cc.p1), b = S.getPoint(sk, cc.p2), L = Math.hypot(b.x - a.x, b.y - a.y); return Math.abs(Math.abs((b.x - a.x) * (a.y - O.y) - (a.x - O.x) * (b.y - a.y)) / L - R); }
        const C = S.getPoint(sk, cc.c), Rc = S.radiusOf(sk, cc), d = Math.hypot(O.x - C.x, O.y - C.y);
        return Math.min(Math.abs(d - (Rc + R)), Math.abs(d - Math.abs(Rc - R)));
      });
      const worst = Math.max(...fits);
      if (!r0.ok || Math.abs(R - 3) > 1e-6 || worst > 1e-6) bad.push(`${name}: solved ${r0.ok}, radius ${R}, ${worst} off tangent`);
      else out.push(`${name}: R${+R.toFixed(6)}, tangent to both`);
    };
    // a line from the corner at 45°, and an arc (centre (20, 0)) from (20, 20) round to the corner
    {
      const sk = S.newSketchData();
      const P = S.addPoint(sk, 0, 0), A = S.addPoint(sk, 30, 30), E = S.addPoint(sk, 20, 20), C = S.addPoint(sk, 20, 0);
      const L = S.addLine(sk, P, A), K = S.addArc(sk, C, E, P);
      let ids;
      try { ids = S.blendCorner(sk, P, 3); } catch (e) { bad.push('line and arc: ' + e.message); }
      if (ids) check('line and arc', sk, ids, [L, K]);
    }
    // two arcs meeting at a corner: centres (-20, 0) and (20, 0), both through (0, 15)
    {
      const sk = S.newSketchData();
      const R = Math.hypot(20, 15);
      const P = S.addPoint(sk, 0, 15), C1 = S.addPoint(sk, -20, 0), C2 = S.addPoint(sk, 20, 0);
      const E1 = S.addPoint(sk, -20 + R, 0), E2 = S.addPoint(sk, 20 - R, 0);
      const K1 = S.addArc(sk, C1, E1, P), K2 = S.addArc(sk, C2, P, E2);
      let ids;
      try { ids = S.blendCorner(sk, P, 3); } catch (e) { bad.push('two arcs: ' + e.message); }
      if (ids) check('two arcs', sk, ids, [K1, K2]);
    }
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: out.join('; ') };
  },

  // Z up: a 100 × 60 × 10 plate on the Top plane of a part shown Z up is 10 high along Z in its STEP file; read back
  // into a part shown Y up it stands on edge (10 along Z), into one shown Z up it lies flat again (10 along RazorCAD's
  // Y); the panels speak the user's axes: the Top plane is XY, a Move's ΔY is RazorCAD's −ΔZ, a direction "Z axis" is
  // RazorCAD's Y, and the triad's Z points along RazorCAD's Y
  async 'up-axis-z'() {
    const a = window.app, W = await import('/js/wcs.js');
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    const box = (r) => { const V = r.body.vertices, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < V.length; i += 3) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], V[i + c]); hi[c] = Math.max(hi[c], V[i + c]); } return hi.map((x, c) => +(x - lo[c]).toFixed(3)); };
    const bad = [], out = [];
    try {
      const d = M.newDoc(); d.name = 'Plate'; d.upAxis = 'z';
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      const P = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
      Object.assign(sk, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 10 }));
      const r = await k.rebuild(d, null, null);
      const own = box(r);
      const step = new TextDecoder().decode(await k.request('export', { format: 'step' }));
      const imp = async (up) => {
        const di = M.newDoc(); if (up === 'z') di.upAxis = 'z';
        di.features.push(M.createFeature(di, 'import', { format: 'step', fileName: 'plate.step', data: step, ...(up === 'z' ? { upAxis: 'z' } : {}) }));
        return box(await k.rebuild(di, null, null));
      };
      const intoY = await imp('y'), intoZ = await imp('z');
      if (own.join() !== '100,10,60' || intoY.join() !== '100,60,10' || intoZ.join() !== '100,10,60') bad.push(`boxes: own ${own}, into Y up ${intoY}, into Z up ${intoZ}`);
      else out.push('exported Z up and read back either way');
    } finally { k.dispose(); }
    // the panels
    await a.newDocument?.();
    closeModals();
    a.setUpAxis('z');
    const top = [...document.querySelectorAll('#tree .tn')].find((n) => n.dataset.fid === 'top')?.querySelector('.tsub')?.textContent;
    const mv = M.createFeature(a.doc, 'moveBody', {});
    a.doc.features.push(mv); a.commit();
    a.editFeature(mv.id); await wait(300);
    const row = [...document.querySelectorAll('#pm .pm-row')].find((x) => x.textContent.trim().startsWith('ΔY'));
    const inp = row?.querySelector('input');
    if (inp) { inp.value = '5'; inp.dispatchEvent(new Event('input')); inp.dispatchEvent(new Event('change')); }
    const f = a.pm?.feature;
    const moved = f && String(f.dz) === '-5' && Number(f.dy || 0) === 0;
    a.cancelPM();
    const zAxis = W.internalAxis('z'), yAxis = W.internalAxis('y'), tri = W.fromUser([0, 0, 1]);
    a.setUpAxis('y');
    // (and from the Origin's right-click menu in the tree)
    const originNode = () => [...document.querySelectorAll('#tree .tn')].find((n) => n.querySelector('.tl')?.textContent === 'Origin');
    originNode()?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 300 }));
    const items = [...document.querySelectorAll('#ctxmenu .mi')];
    items.find((x) => x.textContent.includes('Z up'))?.click();
    const viaMenu = a.doc.upAxis === 'z' && originNode()?.querySelector('.tsub')?.textContent === 'Z up';
    a.setUpAxis('y');
    const back = W.getUp();
    if (items.length !== 2 || !viaMenu) bad.push(`the Origin's menu: ${items.length} items, Z up from it ${viaMenu}`);
    if (top !== 'XY') bad.push(`Top plane shown as ${top}`);
    if (!moved) bad.push(`ΔY 5 stored as dy ${f?.dy}, dz ${f?.dz}`);
    if (zAxis !== 'y' || yAxis !== '-z' || tri.join() !== '0,1,0') bad.push(`axes: Z ${zAxis}, Y ${yAxis}, triad Z ${tri}`);
    if (back !== 'y') bad.push('not back to Y up');
    if (!bad.length) out.push('Top plane XY, ΔY kept as −ΔZ, Z axis is RazorCAD\'s Y; Z up from the Origin\'s right-click menu');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: out.join('; ') };
  },

  async 'loft-model-edges'() {
    const {run,fixture}=await import('/tests/loft-model-edges-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:native.results.filter(r=>!r.ok)};
    const d=fixture();d.doc.features.pop();const a=window.app;await a.setDoc(d.doc);closeModals();a.startFeature('surfLoft');await wait(120);
    const source=document.querySelector('[data-loft-profile-source]');if(!source)return {ok:false,detail:'No Model edges source selector'};
    source.value='edges';source.dispatchEvent(new Event('change'));
    if(a.pickMode()!=='edge')return {ok:false,detail:'Model-edge profiles still pick sketches'};
    for(let i=0;i<2;i++){
      const body=a.result.bodies.find(b=>b.id===d.sources[i].id),edge=a.result.body.edges.slice(body.edgeStart,body.edgeStart+body.edgeCount).find(e=>Math.abs(e.mid[0]-5)<1e-6&&e.mid[1]>7&&e.mid[1]<10);
      if(!edge)return {ok:false,detail:'The split boundary edge is missing'};
      const index=a.result.body.edges.indexOf(edge);a.applyModelPick({index,edge});
      const add=document.querySelector('[data-loft-model-finish]');if(!add||add.disabled)return {ok:false,detail:'Cannot finish a model-edge profile'};add.click();await wait(120);
    }
    if(a.pm.feature.profiles.length!==2||a.pm.feature.profiles.some(r=>r.kind!=='modelEdgeChain'))return {ok:false,detail:'Whole sketches were selected instead of model edges'};
    await a.okPM();await until(()=>!a.kernel.pending);
    if(a.result.errors.size||a.result.bodies.length!==3)return {ok:false,detail:'Model-edge loft could not be committed'};
    return {ok:true,detail:`${native.results.length} CAD checks; actual split-edge picks, separate profile confirmation and commit`};
  },

  async 'split-body-face'() {
    const {run,fixture}=await import('/tests/split-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:native.results.filter(r=>!r.ok)};
    const a=window.app,d=fixture('plane'),clean=JSON.parse(JSON.stringify(d.doc));await a.setDoc(d.doc);closeModals();
    const commands=a.ui.commandList();
    if(!commands.find(c=>c.k==='split body')?.aliases.includes('split')||!commands.find(c=>c.k==='split face')?.aliases.includes('split line'))return {ok:false,detail:'Legacy command aliases missing'};
    a.startFeature('split');await wait(120);
    if(a.pickMode()!=='body')return {ok:false,detail:'Split Body must start by picking bodies'};
    a.pmPickBody(d.source.id);
    if(!a.pm.feature.bodies.includes(d.source.id)||a.pm.feature.tool)return {ok:false,detail:'Surface target was mistaken for a tool'};
    document.querySelector('[data-split-slot="tool"]').click();
    if(a.pickMode()!=='anyface')return {ok:false,detail:'Tool slot did not change picking mode'};
    a.pmPick('plane','front');
    if(a.pm.feature.tool!=='front'||!a.pm.feature.bodies.includes(d.source.id))return {ok:false,detail:'Tool pick changed the targets'};
    await a.okPM();await until(()=>!a.kernel.pending);
    if(a.result.errors.size||a.result.bodies.length!==2)return {ok:false,detail:'Split Body was not committed as two surface bodies'};
    await a.setDoc(clean);
    a.startFeature('splitLine');await wait(120);
    if(a.pickMode()!=='faces')return {ok:false,detail:'Split Face must start by picking faces'};
    document.querySelector('[data-split-slot="tool"]').click();a.pmPick('sketch',d.sk.id);
    if(a.pm.feature.tool!==d.sk.id||a.pm.feature.faces.length)return {ok:false,detail:'Sketch tool was not assigned separately from target faces'};
    await a.cancelPM();
    return {ok:true,detail:`${native.results.length} CAD checks; separate target/tool slots, surface targets, tree selection and cancel`};
  },

  async 'exact-spline-surfaces'() {
    const { run } = await import('/tests/exact-spline-surfaces-cases.js');
    const result = await run({ threads: threadsPerKernel() });
    return { ok: result.ok, detail: result.ok ? `${result.results.length} exact spline surface checks: degrees 2–7, weights, reversed contours, planar borders and lofts with different span counts` : result.results.filter(r => !r.ok) };
  },

  // a control-point spline: the B-spline of its control points for degree 2 to 5 (against a plain de Boor
  // evaluation, to a hundred-thousandth of a mm); its control polygon is construction lines that take relations
  // (the first leg made horizontal); deleting the spline takes its polygon; a profile closed by a line extrudes to
  // the area under the curve
  async 'ctrl-spline'() {
    const S = await import('/js/sketchmodel.js'), { solveSketch } = await import('/js/solver.js');
    const Pc = [[0, 0], [15, 35], [45, 40], [70, 10], [95, 30], [120, 0]];
    // (a clamped B-spline with even knots, by de Boor)
    const deBoor = (P, p, u) => {
      const n = P.length, spans = n - p, U = [...Array(p + 1).fill(0), ...Array.from({ length: spans - 1 }, (_, i) => i + 1), ...Array(p + 1).fill(spans)];
      const x = Math.min(u, spans - 1e-12);
      let k = p; while (k < n - 1 && U[k + 1] <= x) k++;
      const d = Array.from({ length: p + 1 }, (_, j) => [...P[j + k - p]]);
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const i = j + k - p, a = (x - U[i]) / (U[i + p - r + 1] - U[i]);
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
      }
      return d[p];
    };
    const bad = [], out = [];
    // (degrees 6 and 7 need eight control points or more)
    const P9 = [[0, 0], [15, 35], [45, 40], [70, 10], [95, 30], [120, 0], [140, 25], [160, 45], [180, 5]];
    for (const deg of [2, 3, 4, 5, 6, 7]) {
      const Pd = deg > 5 ? P9 : Pc;
      const pcs = S.ctrlSplineBeziers(Pd, deg), pts = pcs.flatMap((g) => Array.from({ length: 21 }, (_, i) => S.bezierAt(g, i / 20)));
      const spans = Pd.length - deg;
      // (each curve point's distance to the de Boor curve: to the nearest of its finely divided pieces)
      const ref = Array.from({ length: 4001 }, (_, i) => deBoor(Pd, deg, (spans * i) / 4000));
      const segD = (q, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-30, t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2)); return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy); };
      let worst = 0;
      for (const q of pts) { let dmin = Infinity; for (let i = 1; i < ref.length; i++) dmin = Math.min(dmin, segD(q, ref[i - 1], ref[i])); worst = Math.max(worst, dmin); }
      const ends = Math.hypot(pts[0][0] - Pd[0][0], pts[0][1] - Pd[0][1]) + Math.hypot(pts[pts.length - 1][0] - Pd[Pd.length - 1][0], pts[pts.length - 1][1] - Pd[Pd.length - 1][1]);
      // (to a hundred-thousandth of a mm, and the reference's own chords)
      if (worst > 1e-4 || ends > 1e-9) bad.push(`degree ${deg}: ${worst.toFixed(6)} mm off, ends ${ends}`);
      else out.push(`degree ${deg}`);
    }
    // in a sketch: its polygon, a relation on it, a profile
    const sk = S.newSketchData();
    const ids = Pc.map(([x, y]) => S.addPoint(sk, x, y));
    const sp = S.addCtrlSpline(sk, ids, 3);
    const legs = sk.curves.filter((c) => c.ctrlOf === sp);
    const polyOk = legs.length === 5 && legs.every((c) => c.construction && c.type === 'line');
    S.addRel(sk, 'horizontal', [legs[0].id]);
    S.addRel(sk, 'fix', [ids[0]], { x: 0, y: 0 });
    const r = solveSketch(sk, (x) => +x);
    const legFlat = r.ok && Math.abs(S.getPoint(sk, ids[1]).y - S.getPoint(sk, ids[0]).y) < 1e-9;
    // the closing line, and the profile extruded 10: the area under the curve × 10
    S.addLine(sk, ids[5], ids[0]);
    const c = S.getCurve(sk, sp), q = S.curvePoints(sk, c);
    let A = 0;
    for (let i = 0; i < q.length; i++) { const u = q[i], v = q[(i + 1) % q.length]; A += u[0] * v[1] - v[0] * u[1]; }
    A = Math.abs(A / 2);
    const d = M.newDoc(); d.name = 'Spline profile';
    const f = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(f, { points: sk.points, curves: sk.curves, constraints: sk.constraints, nextSid: sk.nextSid });
    d.features.push(f, M.createFeature(d, 'extrude', { sketch: f.id, depth: 10 }));
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    let vol = null, errs = [];
    try {
      const rb = await k.rebuild(d, null, null);
      errs = rb.errors || [];
      if (rb.body?.bodies?.length) vol = ((await k.request('measure', { refs: [{ kind: 'body', id: rb.body.bodies[0].id }] })).items?.[0] || {}).volume;
    } finally { k.dispose(); }
    const volOk = vol != null && Math.abs(vol - A * 10) < 1e-3 * A * 10;
    // deleted: its polygon with it
    S.deleteItems(sk, [sp]);
    const polyGone = !sk.curves.some((x) => x.ctrlOf === sp);
    const ok = !bad.length && polyOk && legFlat && volOk && polyGone;
    return ok ? { ok: true, detail: `${out.join(', ')}: the B-spline of its control points; a polygon of 5 construction legs, the first made horizontal; extruded ${vol.toFixed(2)} mm³ (area ${A.toFixed(2)} × 10); deleted with its polygon` }
      : { ok: false, detail: `${bad.join('; ')}; polygon ${polyOk}, leg horizontal ${legFlat}, volume ${vol} for ${A * 10} (${JSON.stringify(errs)}), polygon gone ${polyGone}` };
  },

  // reference planes from more references: through an edge and a point; through two parallel edges; normal to an
  // edge at a distance along it; tangent to a cylinder (at an angle round it, and parallel to a plane, on either side);
  // and placed: moved along its normal, its axes turned, its normal reversed
  // reference planes from a sketch's entities: on the front plane a line along y (x 0, y 0 to 40) and a line along x
  // (y 10, x 30 to 60). Normal to the first line: its normal along y; through the first line and the second's end
  // point, and through both lines: the front plane (normal along z); the sketch changed (the first line's top end
  // moved to x 40): the normal plane turns with it
  async 'reference-along-path'() {
    const {run,fixture}=await import('/tests/path-location-cases.js'),S=await import('/js/sketchmodel.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const state=()=>document.querySelector('[data-datum-status]')?.dataset.datumStatus;
    const relation=async value=>{const s=document.querySelector('[data-datum-relation="0"]');s.value=value;s.dispatchEvent(new Event('change'));await settle();};
    const mode=async value=>{const s=document.querySelector('[data-datum-path-mode="0"]');s.value=value;s.dispatchEvent(new Event('change'));await settle();};
    const parameter=async(key,value)=>{const input=document.querySelector(`[data-datum-parameter="0:${key}"] input`);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const data=fixture(),{doc,sk}=data;doc.features.pop();await a.newDocument?.();closeModals();await a.setDoc(doc);a.selection=null;a.startFeature('plane');await settle();
    a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([Math.sqrt(50),Math.sqrt(50),0]);
    if(a.pm.feature.refs[0]?.curve!==data.curve)return {ok:false,detail:'Actual arc selection failed'};
    await relation('alongPath');await mode('distance');await parameter('distance','10*pi/6');
    if(![...document.querySelector('[data-datum-relation="0"]').options].some(o=>o.value==='coincident'))return {ok:false,detail:'Along path hid the other valid arc relations'};
    const id=a.pm.feature.id;let n=a.result.planes.get(id)?.n;
    if(state()!=='defined'||!n||n.distanceTo(new Vector3(-.5,Math.sqrt(3)/2,0))>1e-6)return {ok:false,detail:'Plane was not normal to the arc tangent'};
    if(a.result.planes.get(id).o.distanceTo(new Vector3(5*Math.sqrt(3),5,0))>1e-6)return {ok:false,detail:'Plane sketch origin was not placed on the curve'};
    await relation('coincident');if(state()!=='defined'||Math.abs(a.result.planes.get(id).n.z)<1-1e-7)return {ok:false,detail:'Switching back to the arc plane failed'};
    await relation('alongPath');if(state()!=='defined'||a.result.planes.get(id).n.distanceTo(n)>1e-6)return {ok:false,detail:'Switching back to along path lost the stored position'};
    const reverse=document.querySelector('[data-datum-path-reverse="0"]');reverse.checked=true;reverse.dispatchEvent(new Event('change'));await settle();
    n=a.result.planes.get(id).n;if(n.distanceTo(new Vector3(Math.sqrt(3)/2,-.5,0))>1e-6)return {ok:false,detail:'Reverse did not change distance origin and tangent direction'};
    if(!document.querySelector('[data-datum-path-info]').textContent.includes('Length:'))return {ok:false,detail:'Path length feedback missing'};
    await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(id);await settle();
    if(!document.querySelector('[data-datum-path-reverse="0"]').checked||document.querySelector('[data-datum-path-mode="0"]').value!=='distance')return {ok:false,detail:'Path settings lost on reopen'};
    await parameter('distance','100');await a.okPM();if(!a.pm||state()!=='conflict')return {ok:false,detail:'Outside-path plane was accepted'};
    a.cancelPM();await a.rebuild();
    const source=M.findFeature(a.doc,sk.id);await a.enterSketch(source,false);const c=S.getCurve(a.sketcher.f,data.curve);S.getPoint(a.sketcher.f,c.p1).x=20;S.getPoint(a.sketcher.f,c.p2).y=20;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    const p=[20*Math.cos(5*Math.PI/12),20*Math.sin(5*Math.PI/12),0],plane=a.result.planes.get(id);
    if(a.result.errors.size||Math.abs(plane.n.dot(new Vector3(...p).sub(plane.o)))>1e-6)return {ok:false,detail:'Source radius edit did not retain the physical arc distance'};
    const point=fixture('quintic','point');await a.setDoc(point.doc);a.editFeature(point.feature.id);await settle();
    await parameter('fraction','.371');if(Math.abs(a.result.points.get(point.feature.id).x-3.71)>2e-7)return {ok:false,detail:'Point used the spline parameter instead of arc length'};
    await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));
    if(a.result.errors.size||!M.referencesOf(a.doc,M.findFeature(a.doc,point.feature.id)).has(point.sk.id))return {ok:false,detail:'Point path dependency or reopening failed'};
    return {ok:true,detail:JSON.stringify({native,ui:'actual arc pick, along-path plane and point, distance expressions, reversal, length feedback, invalid acceptance guard, save/reopen/cancel and source edits'})};
  },

  async 'reference-plane-display-anchor'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),{Vector3}=await import('three'),{fixture}=await import('/tests/reference-datum-cases.js'),data=fixture(),{doc,sk,line,feature}=data;
    const source=S.getCurve(sk,line);Object.assign(S.getPoint(sk,source.p1),{x:100,y:30});Object.assign(S.getPoint(sk,source.p2),{x:300,y:30});
    feature.refs=[{kind:'sketch',sketch:sk.id,curve:line,relation:'coincident'},{kind:'plane',id:'front',relation:'angle',angle:45}];
    await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(feature.id);
    const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};await settle();
    const center=()=>{const group=a.viewport.planeGroup.children.find(g=>g.userData.planeId===feature.id),geometry=group.children[0].geometry;geometry.computeBoundingBox();return geometry.boundingBox.getCenter(new Vector3()).applyMatrix4(group.matrix);};
    const expected=new Vector3(200,30,0);
    for(const angle of [15,45,75]){
      const input=document.querySelector('[data-datum-parameter="1:angle"] input');input.value=String(angle);input.dispatchEvent(new Event('input',{bubbles:true}));await settle();
      const frame=a.result.planes.get(feature.id);if(!frame||center().distanceTo(expected)>1e-5)return {ok:false,detail:'Displayed plane moved off its defining line at '+angle};
      for(const p of [new Vector3(100,30,0),new Vector3(300,30,0)])if(Math.abs(p.sub(frame.o).dot(frame.n))>1e-7)return {ok:false,detail:'Geometric plane lost the reference line'};
      if(Math.abs(Math.abs(frame.n.z)-Math.cos(angle*Math.PI/180))>1e-7)return {ok:false,detail:'Geometric angle changed'};
    }
    const pivot=a.viewport.rotationPivot;a.viewport.rotationPivot=()=>new Vector3(900,-800,100);try{a.updatePlanes();if(center().distanceTo(expected)>1e-5)return {ok:false,detail:'Unrelated model center displaced the plane display'};}finally{a.viewport.rotationPivot=pivot;}
    await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(feature.id);await settle();if(center().distanceTo(expected)>1e-5)return {ok:false,detail:'Reopen lost display anchor'};a.cancelPM();await a.rebuild();
    return {ok:true,detail:'Plane rectangle stays centered on an offset defining line at 15/45/75 degrees, independently of model pivot; plane equations and saved sketch frame remain unchanged'};
  },

  async 'reference-entity-list'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),{fixture}=await import('/tests/reference-datum-cases.js');
    const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const pick=async(sketch,kind,id)=>{const select=document.querySelector('[data-datum-source]'),option=[...select.options].find(o=>o.dataset.datumSketch===sketch&&o.dataset['datum'+(kind==='curve'?'Curve':'Point')]===id);if(!option)throw new Error('Missing '+kind+' '+id);select.value=option.value;select.dispatchEvent(new Event('change'));await settle();};
    await a.newDocument?.();closeModals();
    for(const type of ['plane','axis','point']){
      const data=fixture(type),{doc,sk,feature,line}=data,spline=S.addCtrlSpline(sk,[[30,0],[35,0],[40,10],[45,10]].map(q=>S.addPoint(sk,...q)));
      const suppressed=M.createFeature(doc,'sketch',{suppressed:true});S.addLine(suppressed,S.addPoint(suppressed,0,0),S.addPoint(suppressed,10,0));doc.features.unshift(suppressed);
      const later=M.createFeature(doc,'sketch');S.addLine(later,S.addPoint(later,0,0),S.addPoint(later,10,0));doc.features.push(later);
      await a.setDoc(doc);a.editFeature(feature.id);await settle();
      if(document.querySelector(`[data-datum-sketch="${suppressed.id}"], [data-datum-sketch="${later.id}"]`))return {ok:false,detail:'Suppressed or later sketch offered'};
      if(!!document.querySelector(`[data-datum-curve="${spline}"]`)!==(type!=='axis'))return {ok:false,detail:'Incompatible spline list for '+type};
      await pick(sk.id,'curve',line);
      if(a.pm.feature.refs[0]?.curve!==line||document.querySelector('[data-datum-status]')?.dataset.datumStatus!=='defined'||!document.querySelector('[data-datum-pick="0"]').textContent.includes('Line1'))return {ok:false,detail:'List did not create named linked '+type+' reference'};
      const id=feature.id;await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(id);await settle();
      if(a.pm.feature.refs[0]?.curve!==line||M.findFeature(a.doc,sk.id).visible!==false)return {ok:false,detail:'Reopen lost stable reference or hidden source visibility'};
      if(type==='plane'){
        document.querySelector('[data-datum-pick="0"]').click();await pick(sk.id,'curve',spline);if(a.pm.feature.refs.length!==1||a.pm.feature.refs[0].curve!==spline)return {ok:false,detail:'Active slot did not replace with spline'};
        document.querySelector('[data-datum-pick="0"]').click();await pick(sk.id,'point','O');if(a.pm.feature.refs[0]?.point!=='O'||!document.querySelector('[data-datum-pick="0"]').textContent.includes('Origin'))return {ok:false,detail:'Origin point selection failed'};
      }
      a.cancelPM();await a.rebuild();
    }
    return {ok:true,detail:'Named curves and points grouped by sketch for planes, axes and points; spline compatibility, explicit slot replacement, hidden sources, suppression/order filtering and save/reopen'};
  },

  async 'reference-datum-workflows'() {
    const {run,fixture}=await import('/tests/reference-datum-cases.js');const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const state=()=>document.querySelector('[data-datum-status]')?.dataset.datumStatus;
    const relation=async(i,value)=>{const s=document.querySelector(`[data-datum-relation="${i}"]`);s.value=value;s.dispatchEvent(new Event('change'));await settle();};
    const parameter=async(i,key,value)=>{const input=document.querySelector(`[data-datum-parameter="${i}:${key}"] input`);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const data=fixture(),{doc,sk,points}=data;doc.features.pop();
    await a.newDocument?.();closeModals();await a.setDoc(doc);a.selection=null;a.startFeature('plane');await settle();
    if(state()!=='under'||document.querySelectorAll('[data-datum-pick]').length!==3)return {ok:false,detail:'Missing three slots or initial Under Defined status'};
    a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([5,0,0]);
    if(a.pm.feature.refs[0]?.curve!==data.line||state()!=='defined')return {ok:false,detail:'Actual hidden sketch line pick or normal plane preview failed: '+state()};
    await relation(0,'coincident');if(state()!=='under')return {ok:false,detail:'A plane through a line was incorrectly fully defined'};
    a.pmPick('plane','front');await settle();await relation(1,'angle');await parameter(1,'angle','30');
    if(state()!=='defined'||document.querySelector('[data-datum-solution]').disabled)return {ok:false,detail:'Two angular solutions were not exposed'};
    const id=a.pm.feature.id,first=a.result.planes.get(id).n.clone(),solution=document.querySelector('[data-datum-solution]');solution.value='1';solution.dispatchEvent(new Event('change'));await settle();
    const second=a.result.planes.get(id).n;if(first.distanceTo(second)<.1||Math.abs(second.z-Math.sqrt(3)/2)>1e-7)return {ok:false,detail:'Alternate solution failed its angular relation'};
    document.querySelector('[data-datum-remove="1"]').click();await settle();await a.okPM();
    if(!a.pm||state()!=='under')return {ok:false,detail:'An incomplete plane was accepted'};
    a.cancelPM();await a.rebuild();if(a.doc.features.some(f=>f.id===id)||M.findFeature(a.doc,sk.id).visible!==false)return {ok:false,detail:'Cancel changed source visibility or kept the new plane'};
    a.selection=null;a.startFeature('plane');await settle();
    for(const p of points){a.pmPick('point',p.id);await settle();}
    if(state()!=='defined'||a.pm.feature.refs.length!==3)return {ok:false,detail:'Three-point definition failed'};
    const original=JSON.stringify(a.pm.feature.refs);a.pmPick('plane','right');await settle();if(JSON.stringify(a.pm.feature.refs)!==original)return {ok:false,detail:'A fourth reference silently replaced a slot'};
    document.querySelector('[data-datum-pick="1"]').click();a.pmPick('plane','right');await settle();
    if(a.pm.feature.refs[1]?.id!=='right'||a.pm.feature.refs[0]?.id!==points[0].id)return {ok:false,detail:'Explicit slot replacement changed other references'};
    a.cancelPM();await a.rebuild();
    a.selection=null;a.startFeature('axis');await settle();a.pmPick('plane','front');a.pmPick('plane','right');await settle();
    if(state()!=='defined'||Math.abs(a.result.axes.get(a.pm.feature.id).d.y)<1-1e-7)return {ok:false,detail:'Axis did not use shared plane-reference slots'};
    const axisId=a.pm.feature.id;await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(axisId);await settle();
    await relation(0,'perpendicular');if(state()!=='under')return {ok:false,detail:'Free axis position was hidden'};
    a.cancelPM();await a.rebuild();if(M.findFeature(a.doc,axisId).refs[0].relation)return {ok:false,detail:'Cancel failed to restore axis relations'};
    a.selection=null;a.startFeature('point');await settle();const source=document.querySelector('[data-datum-field="pointType"]');source.value='references';source.dispatchEvent(new Event('change'));await settle();
    a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([5,0,0]);
    if(state()!=='defined'||Math.abs(a.result.points.get(a.pm.feature.id).x-5)>1e-7)return {ok:false,detail:'Reference point did not select a sketch midpoint'};
    await relation(0,'distance');await parameter(0,'distance','2+1');
    if(state()!=='defined'||Math.abs(a.result.points.get(a.pm.feature.id).x-3)>1e-7)return {ok:false,detail:'Reference distance expression failed'};
    const pointId=a.pm.feature.id;await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));
    if(a.result.errors.size||Math.abs(a.result.points.get(pointId).x-3)>1e-7||!M.referencesOf(a.doc,M.findFeature(a.doc,pointId)).has(sk.id))return {ok:false,detail:'Reopening lost point definition or dependencies'};
    const legacy=M.createFeature(a.doc,'axis',{axisType:'twoPlanes',planeA:'front',planeB:'right'});a.doc.features.push(legacy);await a.rebuild();const before=a.result.axes.get(legacy.id).d.clone();a.editFeature(legacy.id);await settle();
    if(state()!=='defined'||Math.abs(before.dot(a.result.axes.get(legacy.id).d))<1-1e-7)return {ok:false,detail:'Legacy axis upgrade changed geometry'};
    a.cancelPM();await a.rebuild();if(legacy.referenceDefinition)return {ok:false,detail:'Cancel persisted the legacy upgrade'};
    return {ok:true,detail:JSON.stringify({native,ui:'three shared slots, actual canvas selection, per-reference relations and expressions, underdefinition, alternate solutions, no silent replacement, accept/cancel, source visibility, legacy upgrade and reopen'})};
  },

  async 'plane-sketch-refs'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    try {
      const d = M.newDoc(); d.name = 'Sketch refs';
      const sk = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      Object.assign(sk, { points: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 0, y: 40 }, { id: 'c', x: 30, y: 10 }, { id: 'e', x: 60, y: 10 }],
        curves: [{ id: 'l1', type: 'line', p1: 'a', p2: 'b', construction: false }, { id: 'l2', type: 'line', p1: 'c', p2: 'e', construction: false }], constraints: [] });
      d.features.push(sk);
      const ref = (o) => ({ kind: 'sketch', sketch: sk.id, ...o });
      const planes = { normal: { refs: [ref({ curve: 'l1' })] }, lineAndPoint: { refs: [ref({ curve: 'l1' }), ref({ point: 'c' })], through: true }, twoLines: { refs: [ref({ curve: 'l1' }), ref({ curve: 'l2' })] } };
      const ids = {};
      for (const [name, props] of Object.entries(planes)) { const pf = M.createFeature(d, 'plane', props); d.features.push(pf); ids[name] = pf.id; }
      const r = await k.rebuild(d, null, null);
      const n = (name, rr = r) => rr.planes?.[ids[name]]?.n;
      const along = (v, i) => v && Math.abs(Math.abs(v[i]) - 1) < 1e-9;
      const ok1 = !r.errors.length && along(n('normal'), 1) && along(n('lineAndPoint'), 2) && along(n('twoLines'), 2);
      // (the line's top end moved: the line now runs to (40, 40), its direction (1, 1)/√2)
      sk.points[1].x = 40;
      const r2 = await k.rebuild(d, null, null);
      const n2 = n('normal', r2), turned = n2 && Math.abs(Math.abs(n2[0]) - Math.SQRT1_2) < 1e-9 && Math.abs(Math.abs(n2[1]) - Math.SQRT1_2) < 1e-9;
      const f = (v) => (v ? v.map((x) => +x.toFixed(4)).join(', ') : 'none');
      return { ok: ok1 && turned, detail: `normal to the line (${f(n('normal'))}); through the line and the point (${f(n('lineAndPoint'))}); through both lines (${f(n('twoLines'))}); the line moved: (${f(n2)})${r.errors.length ? ' ' + JSON.stringify(r.errors) : ''}` };
    } finally { k.dispose(); }
  },

  async 'plane-more-types'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    const rect = (d, plane, w, h, depth) => {
      const s = M.createFeature(d, 'sketch', { plane: { ref: plane } });
      const P = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
      Object.assign(s, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      d.features.push(s, M.createFeature(d, 'extrude', { sketch: s.id, depth }));
    };
    try {
      // a 20 × 20 × 20 box on the front plane (x, y from -10 to 10, z from 0 to 20) and a cylinder R10 on the top
      // plane round the y axis, 30 high, beside it
      const d = M.newDoc(); d.name = 'Planes';
      rect(d, 'front', 20, 20, 20);
      const cs = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
      Object.assign(cs, { points: [{ id: 'q0', x: 50, y: 0 }], curves: [{ id: 'k0', type: 'circle', c: 'q0', r: 10, construction: false }], constraints: [] });
      d.features.push(cs, M.createFeature(d, 'extrude', { sketch: cs.id, depth: 30, merge: false }));
      const r0 = await k.rebuild(d, null, null);
      if (r0.errors?.length) return { ok: false, detail: 'setup: ' + JSON.stringify(r0.errors) };
      // the cylinder's axis: where is it? (the top plane's sketch x is the model's x; its y is the model's -z or z)
      const cyl = r0.body.bodies.find((b) => b.faceCount === 3) || r0.body.bodies[1];
      const V = r0.body.vertices, T = r0.body.triangles;
      // (its axis: the middle of its box)
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let q = cyl.triStart; q < cyl.triStart + cyl.triCount; q++) { const x = V[3 * T[q]], z = V[3 * T[q] + 2]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const side = (x, y, z) => ({ kind: 'face', p: [x, y, z] });
      const planes = [
        ['lineAndPoint', { refs: [{ kind: 'edge', p: [0, 10, 20] }, { kind: 'vertex', p: [10, -10, 0] }], through: true }],
        ['twoLines', { refs: [{ kind: 'edge', p: [0, 10, 20] }, { kind: 'edge', p: [0, -10, 0] }] }],
        ['along', { refs: [{ kind: 'edge', p: [0, 10, 20] }], position: 'distance', along: 5 }],
        ['tangent0', { refs: [side(cx + 10, 15, cz)], around: 0 }],
        ['tangentFront', { refs: [side(cx + 10, 15, cz), { kind: 'plane', id: 'front' }] }],
        ['tangentFrontFlip', { refs: [side(cx + 10, 15, cz), { kind: 'plane', id: 'front' }], flip: true }],
        ['placed', { refs: [{ kind: 'plane', id: 'front' }, { kind: 'edge', p: [0, 10, 20] }], angle: 0, moveBy: 5, turn: 90, reverse: true }],
      ];
      const fids = {};
      for (const [name, props] of planes) { const pf = M.createFeature(d, 'plane', props); d.features.push(pf); fids[name] = pf.id; }
      const r = await k.rebuild(d, null, null);
      const P = (name) => r.planes?.[fids[name]];
      const near = (a, b, t = 1e-6) => a && b && a.every((x, i) => Math.abs(x - b[i]) < t);
      const dist = (fr, q) => (fr.n[0] * (q[0] - fr.o[0]) + fr.n[1] * (q[1] - fr.o[1]) + fr.n[2] * (q[2] - fr.o[2]));
      const errs = (r.errors || []).map((e) => `${Object.entries(fids).find(([, v]) => v === e[0])?.[0]}: ${e[1]}`);
      const checks = {
        // the plane holds the edge (y 10, z 20, along x) and the vertex (10, -10, 0)
        lineAndPoint: P('lineAndPoint') && [[-10, 10, 20], [10, 10, 20], [10, -10, 0]].every((q) => Math.abs(dist(P('lineAndPoint'), q)) < 1e-6),
        // both edges (y 10, z 20 and y -10, z 0, along x): the diagonal plane
        twoLines: P('twoLines') && [[-10, 10, 20], [10, 10, 20], [-10, -10, 0], [10, -10, 0]].every((q) => Math.abs(dist(P('twoLines'), q)) < 1e-6),
        // normal to the edge (along x), 5 from its start (an end at x = -10 or 10)
        along: P('along') && Math.abs(Math.abs(P('along').n[0]) - 1) < 1e-9 && Math.abs(Math.abs(P('along').o[0]) - 5) < 1e-6,
        // tangent to the cylinder (axis along y at (cx, cz), R10): at 0°, 10 from the axis along x
        // (the axis found from the cylinder's mesh: to a hundredth of a mm)
        tangent0: P('tangent0') && Math.abs(P('tangent0').n[1]) < 1e-9 && Math.abs(Math.abs(dist(P('tangent0'), [cx, 15, cz])) - 10) < 0.02,
        // parallel to the front plane: normal along z, 10 from the axis, the two sides 20 apart
        tangentFront: P('tangentFront') && Math.abs(Math.abs(P('tangentFront').n[2]) - 1) < 1e-9 && Math.abs(Math.abs(dist(P('tangentFront'), [cx, 15, cz])) - 10) < 0.02
          && P('tangentFrontFlip') && Math.abs(P('tangentFront').o[2] - P('tangentFrontFlip').o[2]) > 19.99,
        // at 0° to the front plane through the edge (z 20): moved 5 along its normal, axes turned 90°, normal reversed
        placed: P('placed') && Math.abs(Math.abs(P('placed').o[2] - 20) - 5) < 1e-6 && P('placed').n[2] * 1 < 0.999,
      };
      const ok = !errs.length && Object.values(checks).every(Boolean);
      return ok ? { ok: true, detail: `planes ${Object.keys(checks).join(', ')}: as they should be` } : { ok: false, detail: `${JSON.stringify(checks)} ${errs.join('; ')} tangent0 ${JSON.stringify(P('tangent0'))} axis ${cx}, ${cz}` };
    } finally { k.dispose(); }
  },

  // a loft with guide curves: two squares 40 × 40, 100 apart; a guide (an arc in the front plane from the middle of
  // one side of the bottom square, out to x = 40 half way up, to the same side of the top one) pulls that side out
  // (without it the loft is a straight block, x to 20); with a second guide on the other side, both sides bulge
  // control-point splines, more: closed (periodic) for degree 2 to 5 against a plain de Boor evaluation, smooth where
  // it comes round, extruded to the area inside it; weighted, degree 2 with ½√2 on the middle of three square
  // corners an exact quarter circle; a spline through points converted runs through the same points (ends kept);
  // control points inserted and removed keep the polygon whole and the weights in step
  async 'ctrl-spline-more'() {
    const S = await import('/js/sketchmodel.js');
    const bad = [], out = [];
    const segD = (q, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-30, t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2)); return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy); };
    const polyD = (q, R) => { let d = Infinity; for (let i = 1; i < R.length; i++) d = Math.min(d, segD(q, R[i - 1], R[i])); return d; };
    const sample = (pcs, k = 20) => pcs.flatMap((g) => Array.from({ length: k + 1 }, (_, i) => S.bezierAt(g, i / k)));
    // 1. closed: a periodic B-spline (the points wrapped round, knots 0, 1, 2 …), by de Boor
    const Pc = [[0, 0], [40, -10], [80, 5], [90, 45], [50, 60], [5, 40]];
    const periodic = (P, p, u) => {
      const n = P.length, Q = [...P, ...P.slice(0, p)], U = Array.from({ length: n + 2 * p + 1 }, (_, i) => i);
      const x = Math.min(u, n + p - 1e-12);
      const k = Math.floor(x);
      const d = Array.from({ length: p + 1 }, (_, j) => [...Q[j + k - p]]);
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const i = j + k - p, a = (x - U[i]) / (U[i + p - r + 1] - U[i]);
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
      }
      return d[p];
    };
    for (const deg of [2, 3, 4, 5]) {
      const pcs = S.ctrlSplineBeziers(Pc, deg, true), pts = sample(pcs);
      const ref = Array.from({ length: 4001 }, (_, i) => periodic(Pc, deg, deg + (Pc.length * i) / 4000));
      let worst = 0;
      for (const q of pts) worst = Math.max(worst, polyD(q, ref));
      // (it comes round: the last piece ends where the first starts, in the same direction)
      const g0 = pcs[0], g1 = pcs[pcs.length - 1];
      const gap = Math.hypot(g0.a[0] - g1.b[0], g0.a[1] - g1.b[1]);
      const t0 = Math.atan2(g0.c1[1] - g0.a[1], g0.c1[0] - g0.a[0]), t1 = Math.atan2(g1.b[1] - g1.c2[1], g1.b[0] - g1.c2[0]);
      const kink = Math.abs(Math.atan2(Math.sin(t0 - t1), Math.cos(t0 - t1)));
      if (worst > 1e-4 || gap > 1e-9 || kink > 1e-6) bad.push(`closed degree ${deg}: ${worst.toFixed(6)} mm off, gap ${gap}, kink ${kink}`);
      else out.push(`closed degree ${deg}`);
    }
    // ... in a sketch, extruded: the area inside it × 10
    const sk = S.newSketchData();
    const ids = Pc.map(([x, y]) => S.addPoint(sk, x, y));
    const sp = S.addCtrlSpline(sk, ids, 3, false, true);
    const legs = sk.curves.filter((c) => c.ctrlOf === sp).length;
    const q = S.curvePoints(sk, S.getCurve(sk, sp));
    let A = 0;
    for (let i = 0; i < q.length; i++) { const u = q[i], v = q[(i + 1) % q.length]; A += u[0] * v[1] - v[0] * u[1]; }
    A = Math.abs(A / 2);
    const d = M.newDoc(); d.name = 'Closed spline';
    const f = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    Object.assign(f, { points: sk.points, curves: sk.curves, constraints: sk.constraints, nextSid: sk.nextSid });
    d.features.push(f, M.createFeature(d, 'extrude', { sketch: f.id, depth: 10 }));
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient();
    let vol = null;
    try {
      const rb = await k.rebuild(d, null, null);
      if (rb.body?.bodies?.length) vol = ((await k.request('measure', { refs: [{ kind: 'body', id: rb.body.bodies[0].id }] })).items?.[0] || {}).volume;
      else bad.push(`closed: not extruded ${JSON.stringify(rb.errors)}`);
    } finally { k.dispose(); }
    if (legs !== 6) bad.push(`closed: ${legs} polygon legs (6 wanted)`);
    if (vol != null && Math.abs(vol - A * 10) > 1e-3 * A * 10) bad.push(`closed: volume ${vol} (area ${A} × 10)`);
    // 2. weighted: a quarter circle of radius 10
    const arc = S.ctrlSplineBeziers([[10, 0], [10, 10], [0, 10]], 2, false, [1, Math.SQRT1_2, 1]);
    const rr = sample(arc, 50).map(([x, y]) => Math.hypot(x, y));
    const rOff = Math.max(...rr.map((r) => Math.abs(r - 10)));
    if (rOff > 2e-5) bad.push(`weighted: radius off by ${rOff}`); else out.push(`weighted quarter circle (radius within ${rOff.toExponential(1)} mm)`);
    // 3. converted: through the same points, open (ends kept) and closed
    for (const closed of [false, true]) {
      const s2 = S.newSketchData();
      const Q = [[0, 0], [20, 15], [45, 10], [60, 30], [80, 20]];
      const qi = Q.map(([x, y]) => S.addPoint(s2, x, y));
      const cid = S.addSpline(s2, qi, closed);
      S.convertToCtrlSpline(s2, S.getCurve(s2, cid));
      const c = S.getCurve(s2, cid);
      const R = sample(S.splinePieces(s2, c), 4000);
      const off = Math.max(...Q.map((p) => polyD(p, R)));
      const endsKept = closed || (c.pts[0] === qi[0] && c.pts[c.pts.length - 1] === qi[4]);
      const legsC = s2.curves.filter((x) => x.ctrlOf === cid).length;
      if (!c.ctrl || off > 1e-4 || !endsKept || legsC !== (closed ? 5 : 4)) bad.push(`converted ${closed ? 'closed' : 'open'}: ctrl ${c.ctrl}, ${off.toFixed(6)} mm from its points, ends kept ${endsKept}, ${legsC} legs`);
      else out.push(`converted ${closed ? 'closed' : 'open'} (through its points to ${off.toExponential(1)} mm)`);
    }
    // 4. inserted and removed: the polygon whole, the weights in step
    const s3 = S.newSketchData();
    const p3 = [[0, 0], [10, 10], [20, 0], [30, 10]].map(([x, y]) => S.addPoint(s3, x, y));
    const c3 = S.getCurve(s3, S.addCtrlSpline(s3, p3, 3, false, false, [1, 2, 1, 1]));
    const ni = S.insertCtrlPoint(s3, c3, 1);
    const afterIns = c3.pts.length === 5 && c3.pts[2] === ni && c3.weights.join() === '1,2,1,1,1' && s3.curves.filter((x) => x.ctrlOf === c3.id).length === 4;
    S.removeCtrlPoint(s3, c3, p3[1]);
    const legs3 = s3.curves.filter((x) => x.ctrlOf === c3.id);
    const joined = legs3.some((l) => (l.p1 === p3[0] && l.p2 === ni) || (l.p1 === ni && l.p2 === p3[0]));
    const afterRem = c3.pts.length === 4 && !c3.weights && legs3.length === 3 && joined && !s3.points.some((p) => p.id === p3[1]);
    if (!afterIns || !afterRem) bad.push(`insert / remove: after insert ${afterIns} (${c3.pts.length} points), after remove ${afterRem} (${legs3.length} legs, joined ${joined}, weights ${c3.weights})`);
    else out.push('a control point inserted and removed');
    return bad.length ? { ok: false, detail: bad.join('; ') } : { ok: true, detail: `${out.join(', ')}; closed extruded ${vol.toFixed(2)} mm³ (area ${A.toFixed(2)} × 10)` };
  },

  // Convert to Sheet Metal, a flange flush against the material beside it (no relief): a 2 mm plate with a window,
  // a flange standing up off one edge of the window with its ends flush against the window's sides (as real parts
  // drawn elsewhere often are). It converts (ripped at the flange's ends, as it is made): one bend, the flat the
  // plate's size with the flange laid into the window, and folded it is the body again
  async 'convert-flush-flange'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      // fx: the flange's half width (30: flush with the window's sides; 29: a 1 mm relief at each end, to compare)
      const build = async (fx) => {
        const d = M.newDoc(); d.name = 'Flush flange';
        const rect = (sk, x0, y0, x1, y1) => {
          const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], b = sk.points.length;
          sk.points.push(...pts.map(([x, y], i) => ({ id: 'p' + (b + i), x, y })));
          sk.curves.push(...pts.map((_, i) => ({ id: 'c' + (b + i), type: 'line', p1: 'p' + (b + i), p2: 'p' + (b + (i + 1) % 4), construction: false })));
        };
        const sketch = (x0, y0, x1, y1) => { const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }); Object.assign(sk, { points: [], curves: [], constraints: [] }); rect(sk, x0, y0, x1, y1); d.features.push(sk); return sk; };
        // the plate (y 0 to 2), its window (x ±30, z ±20) and the flange in the window against its z = -20 edge
        const plate = sketch(-50, -50, 50, 50);
        d.features.push(M.createFeature(d, 'extrude', { sketch: plate.id, depth: 2 }));
        const win = sketch(-30, -20, 30, 20);
        d.features.push(M.createFeature(d, 'extrude', { sketch: win.id, op: 'cut', end: 'through2' }));
        const fl = sketch(-fx, 18, fx, 20);
        d.features.push(M.createFeature(d, 'extrude', { sketch: fl.id, depth: 20 }));
        const r0 = await k.rebuild(d, null, null);
        const v0 = (await k.request('measure', { refs: [{ kind: 'body', id: r0.body.bodies[0].id }] })).items?.[0]?.volume;
        d.features.push(M.createFeature(d, 'smConvert', { face: { p: [40, 0, 40], n: [0, -1, 0] } }));
        const r = await k.rebuild(d, null, null);
        const sb = r.body?.bodies?.find((b) => b.sheet);
        if (!sb) return { errors: r.errors };
        const v1 = (await k.request('measure', { refs: [{ kind: 'body', id: sb.id }] })).items?.[0]?.volume;
        const flat = await k.request('sheetFlat', { bodyId: sb.id, flip: false });
        // the cut lines along each side of the window (the window's edge, then the rip on along the flange and its
        // bend, one line each): lines on one line of the flat, end to end, none twice (a slot would be two lines)
        const holes = flat.ents.filter((e) => e.type === 'LINE' && e.layer === 'HOLES');
        const key = (e) => { const v = [e.b[0] - e.a[0], e.b[1] - e.a[1]], L = Math.hypot(...v); const n = [-v[1] / L, v[0] / L]; const c = n[0] * e.a[0] + n[1] * e.a[1]; return `${Math.abs(n[0]).toFixed(3)},${Math.abs(n[1]).toFixed(3)},${Math.abs(c).toFixed(3)}`; };
        const groups = new Map();
        for (const e of holes) { const k = key(e); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
        // (the window's sides: the lines that come in twos, its edge and the rip)
        const sides = [...groups.values()].filter((g) => g.length === 2).map((g) => {
          const v = [g[0].b[0] - g[0].a[0], g[0].b[1] - g[0].a[1]], L = Math.hypot(...v), u = [v[0] / L, v[1] / L];
          const ts = g.flatMap((e) => [e.a, e.b].map((p) => p[0] * u[0] + p[1] * u[1]));
          const span = Math.max(...ts) - Math.min(...ts), sum = g.reduce((t, e) => t + Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]), 0);
          return { span, sum };
        });
        return { errors: r.errors, bends: sb.sheet.bends, dv: v1 - v0, size: flat.size.map((x) => +x.toFixed(3)).sort((x, y) => x - y), sides };
      };
      const flush = await build(30), relief = await build(29);
      if (!flush.bends) return { ok: false, detail: `not converted: ${JSON.stringify(flush.errors)}` };
      // (the sharp corner made a bend of radius 2 adds the same volume per mm of flange width either way)
      const per = (o, w) => o.dv / w;
      const ripped = flush.sides.length === 2 && flush.sides.every((x) => Math.abs(x.sum - x.span) < 1e-3 && x.span > 30);
      const ok = !flush.errors.length && flush.bends === 1 && flush.size.join() === '100,100' && ripped && Math.abs(per(flush, 60) - per(relief, 58)) < 0.005 * Math.abs(per(relief, 58));
      return { ok, detail: `${flush.bends} bend; flat ${flush.size.join(' × ')}; cut along each side of the window (its edge and the rip, end to end, one line each) ${flush.sides.map((x) => `${x.sum.toFixed(3)} of ${x.span.toFixed(3)}`).join(' and ')} mm; folded volume ${per(flush, 60).toFixed(3)} mm³ more per mm of flange (with reliefs ${per(relief, 58).toFixed(3)}: the bend made round)` };
    } finally { k.dispose(); }
  },

  // A variable fillet with points along its edges: on a slot shape's top edge (lines and arcs, one run of edges) a
  // point a quarter of the way along one line with a radius of 6 (the rest 2). The point is marked where it should
  // be, the fillet is big there (a slice of the body around the point has less left than one around the mirror
  // point), and a point out of range is refused
  async 'fillet-edge-points'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const build = async (pt, slab, z = 10) => {
        const d = M.newDoc(); d.name = 'Fillet points';
        const sk = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
        // a slot: centres x ±30, radius 10 (sketch y = -z)
        Object.assign(sk, { points: [{ id: 'a', x: -30, y: -10 }, { id: 'b', x: 30, y: -10 }, { id: 'c', x: 30, y: 10 }, { id: 'e', x: -30, y: 10 }, { id: 'c1', x: 30, y: 0 }, { id: 'c2', x: -30, y: 0 }],
          curves: [{ id: 'l1', type: 'line', p1: 'a', p2: 'b', construction: false }, { id: 'k1', type: 'arc', c: 'c1', p1: 'b', p2: 'c', construction: false },
            { id: 'l2', type: 'line', p1: 'c', p2: 'e', construction: false }, { id: 'k2', type: 'arc', c: 'c2', p1: 'e', p2: 'a', construction: false }], constraints: [] });
        d.features.push(sk, M.createFeature(d, 'extrude', { sketch: sk.id, depth: 20 }));
        // the top line at z = +10 (sketch y -10), its middle at (0, 20, 10)
        const fl = M.createFeature(d, 'fillet', { filletType: 'variable', radiusMode: 'vertices', radius: 2, edges: [{ p: [0, 20, z] }], edgePoints: [{ edge: 0, ...pt }] });
        d.features.push(fl);
        // (a slice x0 .. x0 + 6 of the body kept: everything else cut away)
        if (slab != null) {
          for (const [x0, x1] of [[-60, slab], [slab + 6, 60]]) {
            const c = M.createFeature(d, 'sketch', { plane: { ref: 'top' } });
            Object.assign(c, { points: [{ id: 'p0', x: x0, y: -30 }, { id: 'p1', x: x1, y: -30 }, { id: 'p2', x: x1, y: 30 }, { id: 'p3', x: x0, y: 30 }],
              curves: [0, 1, 2, 3].map((i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
            d.features.push(c, M.createFeature(d, 'extrude', { sketch: c.id, op: 'cut', end: 'through2' }));
          }
        }
        const r = await k.rebuild(d, null, null);
        const b = r.body?.bodies?.[0];
        const vol = b ? (await k.request('measure', { refs: [{ kind: 'body', id: b.id }] })).items?.[0]?.volume : null;
        return { r, vol, info: r.info?.[fl.id], err: r.errors.filter((e) => e[0] === fl.id).map((e) => e[1]) };
      };
      // (both lines: the run of edges goes one of them its own way and the other against it)
      const out = [], fails = [];
      for (const z of [10, -10]) {
        const one = await build({ t: 25, r: 6 }, null, z);
        const m = one.info?.points?.[0];
        if (!m) { fails.push(`z ${z}: no point reported ${JSON.stringify(one.err)}`); continue; }
        // the point: on the line, y = 20, a quarter of the way along it (x ±15)
        const onLine = Math.abs(m[1] - 20) < 1e-3 && Math.abs(m[2] - z) < 1e-3 && Math.abs(Math.abs(m[0]) - 15) < 1e-3;
        const here = await build({ t: 25, r: 6 }, m[0] - 3, z), there = await build({ t: 25, r: 6 }, -m[0] - 3, z);
        const ok1 = onLine && !one.err.length && here.vol < there.vol - 10;
        (ok1 ? out : fails).push(`line z ${z}: point at (${m.map((x) => +x.toFixed(3)).join(', ')}), slice there ${here.vol?.toFixed(2)} mm³, at the mirror point ${there.vol?.toFixed(2)}`);
      }
      const one = await build({ t: 25, r: 6 }), plain = await build({ t: 25, r: 2 }), bad = await build({ t: 120, r: 6 });
      // (15 mm from the start of the 60 mm line: the same as 25 %)
      const mm = await build({ t: 15, unit: 'mm', r: 6 });
      const same = Math.abs(mm.vol - one.vol) < 1e-6 * one.vol;
      const ok = !fails.length && one.vol < plain.vol - 20 && bad.err.length > 0 && same;
      return { ok, detail: `${[...out, ...fails].join('; ')}; body ${one.vol?.toFixed(1)} (all R2: ${plain.vol?.toFixed(1)}); 15 mm from the start: ${same ? 'the same as 25 %' : mm.vol}; 120 %: ${bad.err.length ? 'refused' : 'taken'}` };
    } finally { k.dispose(); }
  },

  // The example part of the manual's tutorial rebuilds as the tutorial says: no errors, the guided loft (one guide
  // curve), the fillet with its point along the edge, the tray with its four corners closed, two bodies (one sheet)
  async 'example-part'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const d = M.exampleDoc();
      const r = await k.rebuild(d, null, null);
      const id = (type) => d.features.find((f) => f.type === type).id;
      const notes = [r.notes[id('loft')], r.notes[id('fillet')], r.notes[id('smFlange')]];
      const bodies = r.body?.bodies || [];
      const ok = !r.errors.length && notes[0] === '2 profiles, 1 guide curve' && /1 point along/.test(notes[1] || '') && notes[2] === '4 corners closed'
        && bodies.length === 2 && bodies.filter((b) => b.sheet).length === 1;
      return { ok, detail: `${bodies.length} bodies (${bodies.filter((b) => b.sheet).length} sheet metal); ${notes.join('; ')}${r.errors.length ? '; errors ' + JSON.stringify(r.errors) : ''}` };
    } finally { k.dispose(); }
  },

  // A new Edge-Flange's flanges meet corner to corner where they meet: each runs square up to the other's inside
  // face, not mitred and not one overlapping the other, the bends in plain V cuts from the corner point. The tray's
  // four flanges with the defaults close their four corners, the same body as with corner 'square' set and neither
  // the mitred one's nor the overlap's, its faces whole (1.5 and 3 thick)
  async 'flange-corner-default'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
      const edges = tray.features[2].edges;
      const vol = (r) => {
        const b = r.body?.bodies?.[0], V = r.body?.vertices, T = r.body?.triangles;
        if (!b) return NaN;
        let v6 = 0;
        for (let q = b.triStart; q < b.triStart + b.triCount; q += 3) {
          const [a, c, e] = [0, 1, 2].map((j) => 3 * T[q + j]);
          v6 += V[a] * (V[c + 1] * V[e + 2] - V[c + 2] * V[e + 1]) - V[a + 1] * (V[c] * V[e + 2] - V[c + 2] * V[e]) + V[a + 2] * (V[c] * V[e + 1] - V[c + 1] * V[e]);
        }
        return Math.abs(v6 / 6);
      };
      const build = async (props, t = 0) => {
        const d = JSON.parse(JSON.stringify(tray)); d.features = d.features.slice(0, 2);
        if (t) Object.assign(d.features[1], { thickness: t, radius: t });
        const f = M.createFeature(d, 'smFlange', { edges: t ? edges.map((e) => ({ p: [e.p[0], t, e.p[2]] })) : edges, length: 20, ...props });
        d.features.push(f);
        const r = await k.rebuild(d, null, null);
        return { f, r, v: vol(r), note: r.notes?.[f.id] || '' };
      };
      const def = await build({}), sq = await build({ corner: 'square', cornerGap: 0.5 }), butt = await build({ corner: 'butt', cornerGap: 0.5 }), over = await build({ corner: 'closed', cornerGap: 0.5 });
      // square ends: the wall on the edge x = 60 (inside face x = 58.5) ends square at z = 40 − 1.5 − 0.5 / √2 (the default gap 0.5), short of
      // the other wall's inside face by the gap's share, its inside edge the gap from the other's; the outside corner open
      const V = def.r.body.vertices, T = def.r.body.triangles, zEnd = 40 - 1.5 - 0.5 / Math.SQRT2;
      const end = def.r.body.faceGroups.find((g) => {
        if (g.surf?.t !== 'PLANE' || Math.abs(Math.abs(g.surf.n[2]) - 1) > 1e-6) return false;
        const xs = [], zs = [];
        for (let q = g.start; q < g.start + g.count; q++) { xs.push(V[3 * T[q]]); zs.push(V[3 * T[q] + 2]); }
        return zs.every((z) => Math.abs(z - zEnd) < 1e-4) && Math.abs(Math.min(...xs) - 58.5) < 1e-4 && Math.abs(Math.max(...xs) - 60) < 1e-4;
      });
      // every face whole, and none of nothing: base 2, walls 4 × 3, wall ends 8, bends 8, the bends' V cut ends 8 (also
      // 3 thick, where a corner's run-on of the wall once came out a ten-millionth off and split the wall's end face)
      const nf = (x) => { const c = {}; for (const g of x.r.body.faceGroups) c[g.surf?.t] = (c[g.surf?.t] || 0) + 1; return `${x.r.body.faceGroups.length} (${c.PLANE} planes, ${c.CYLINDER} cylinders, ${c.OTHER} other)`; };
      const thick = await build({}, 3), want = '38 (22 planes, 8 cylinders, 8 other)';
      const ok = def.f.corner === 'square' && def.f.cornerGap === 0.5 && !def.r.errors.length && /4 corners closed/.test(def.note) && !!end && nf(def) === want && nf(thick) === want
        && Math.abs(def.v - sq.v) < 1e-6 * sq.v && Math.abs(def.v - butt.v) > 1e-5 * butt.v && Math.abs(def.v - over.v) > 1e-4 * over.v;
      return { ok, detail: `default corner '${def.f.corner}', ${def.note || JSON.stringify(def.r.errors)}; wall end square at z ${zEnd.toFixed(4)}: ${end ? 'yes' : 'no'}; faces ${nf(def)}, 3 thick ${nf(thick)}; volume ${def.v.toFixed(3)} (square ${sq.v.toFixed(3)}, mitred ${butt.v.toFixed(3)}, overlap ${over.v.toFixed(3)})` };
    } finally { k.dispose(); }
  },

  // Edge-Flange corners at other angles than 90° (the walls of a tray's 120° flanges passed through each other at its
  // corners): leaning in (120°) or out (60°), mitred, each wall is cut back or run on to the mitre (|x| − |z| = 20 at
  // the tray's corners, by symmetry): no wall face across it, the nearest the gap / 2 from it, and the flat pattern
  // still made; corner to corner and overlap close the four corners too
  async 'flange-corner-angled'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
      const edges = tray.features[2].edges, gap = 0.5;
      const build = async (props) => {
        const d = JSON.parse(JSON.stringify(tray)); d.features = d.features.slice(0, 2);
        const f = M.createFeature(d, 'smFlange', { edges, length: 20, cornerGap: gap, ...props });
        d.features.push(f);
        const r = await k.rebuild(d, null, null);
        // the walls' plane faces (clear of the bends): how many lie across the mitre, and the nearest to it
        const V = r.body?.vertices, T = r.body?.triangles;
        // (and the bends: none across it, and they meet at the base's corner point, the gap opening from there; nothing
        // of the walls in the gap)
        let across = 0, near = Infinity, bendsAcross = 0, inGap = 0, bendsNear = Infinity;
        // (and every plane face either a face of the sheet or a cut square to it, as a laser cuts: none bevelled)
        const nrm = (g) => { const [i, j, l] = [0, 1, 2].map((o) => 3 * T[g.start + o]); const u = [0, 1, 2].map((c) => V[j + c] - V[i + c]), v = [0, 1, 2].map((c) => V[l + c] - V[i + c]); const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], m = Math.hypot(...n); return { n: n.map((c) => c / m), a: m / 2 }; };
        const planes = (r.body?.faceGroups || []).filter((g) => g.surf?.t === 'PLANE' && g.count >= 3).map((g) => ({ g, n: nrm(g).n, area: (() => { let a = 0; for (let q = g.start; q < g.start + g.count; q += 3) a += nrm({ start: q }).a; return a; })() }));
        const sheetNs = planes.filter((x) => x.area > 100).map((x) => x.n), dt = (a, b) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
        const bevelled = planes.filter((x) => !sheetNs.some((n) => dt(n, x.n) > 1 - 1e-4 || dt(n, x.n) < 1e-4)).length;
        for (const g of r.body?.faceGroups || []) {
          const ds = [], ys = [];
          for (let q = g.start; q < g.start + g.count; q++) { const i = 3 * T[q]; ys.push(Math.abs(V[i + 1])); ds.push((20 - (Math.abs(V[i]) - Math.abs(V[i + 2]))) / Math.SQRT2); }
          if (g.surf?.t !== 'PLANE') { if (Math.min(...ds) < -1e-6 && Math.max(...ds) > 1e-6) bendsAcross++; bendsNear = Math.min(bendsNear, ...ds.map(Math.abs)); continue; }
          for (const [k, dd] of ds.entries()) if (Math.abs(dd) < gap / 2 - 1e-3 && ys[k] > 1.5 + 1e-6) inGap++;
          if (Math.max(...ys) < 8) continue;
          if (Math.min(...ds) < -1e-6 && Math.max(...ds) > 1e-6) across++;
          near = Math.min(near, ...ds.map(Math.abs));
        }
        const flat = r.body?.bodies?.[0] && !r.errors?.length ? await k.request('sheetFlat', { bodyId: r.body.bodies[0].id, flip: false }).then(() => true, () => false) : false;
        return { r, note: r.notes?.[f.id] || '', across, near, bendsAcross, bendsNear, inGap, flat, bevelled, txt: `${props.angle}° ${props.corner}${props.offset ? ` offset ${props.offset}` : ''}: ${r.notes?.[f.id] || JSON.stringify(r.errors)}, ${across} across, nearest ${near.toFixed(4)}, bends across ${bendsAcross}, bends to the mitre ${bendsNear.toFixed(4)}, in the gap ${inGap}, bevelled ${bevelled}, flat ${flat}` };
      };
      const lean = await build({ angle: 120, corner: 'butt' }), out = await build({ angle: 60, corner: 'butt' });
      const off = await build({ angle: 120, corner: 'butt', position: 'inside', offset: 2, length: 30, sameSide: true });
      const sq = await build({ angle: 120, corner: 'square' }), over = await build({ angle: 120, corner: 'closed' });
      const mitred = (x) => !x.r.errors?.length && /4 corners closed/.test(x.note) && x.across === 0 && Math.abs(x.near - gap / 2) < 1e-3 && x.bendsAcross === 0 && x.bendsNear < 1e-3 && x.inGap === 0 && x.bevelled === 0 && x.flat;
      const ok = mitred(lean) && mitred(out) && mitred(off) && !sq.r.errors?.length && /4 corners closed/.test(sq.note) && sq.across === 0 && sq.bendsAcross === 0 && sq.bevelled === 0 && sq.flat && !over.r.errors?.length && /4 corners closed/.test(over.note) && over.bevelled === 0 && over.flat;
      return { ok, detail: [lean, out, off, sq, over].map((x) => x.txt).join('; ') };
    } finally { k.dispose(); }
  },
  async 'loft-guides'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const square = (d, plane, hole = false) => {
        const s = M.createFeature(d, 'sketch', { plane });
        const P = [[-20, -20], [20, -20], [20, 20], [-20, 20]];
        Object.assign(s, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
        // (a round hole of radius 8 in the middle)
        if (hole) s.curves.push({ id: 'h', type: 'circle', c: 'O', r: 8, construction: false });
        d.features.push(s);
        return s.id;
      };
      // (an arc through (sx, 0), (sx + 20 sgn, 50), (sx, 100) in the front plane)
      const guide = (d, sgn) => {
        const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
        const cx = sgn * -32.5;
        Object.assign(s, { points: [{ id: 'g0', x: cx, y: 50 }, { id: 'g1', x: 20 * sgn, y: sgn > 0 ? 0 : 100 }, { id: 'g2', x: 20 * sgn, y: sgn > 0 ? 100 : 0 }],
          curves: [{ id: 'ga', type: 'arc', c: 'g0', p1: 'g1', p2: 'g2', construction: false }], constraints: [] });
        d.features.push(s);
        return s.id;
      };
      const build = async (nGuides, { hole = false, thin = false } = {}) => {
        const d = M.newDoc(); d.name = 'Guided loft';
        // the squares on planes square to the front plane: the top plane, and that plane moved 100 up
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 });
        d.features.push(pl);
        const a = square(d, { ref: 'top' }, hole), b = square(d, { ref: pl.id }, hole);
        const gs = [];
        if (nGuides >= 1) gs.push(guide(d, 1));
        if (nGuides >= 2) gs.push(guide(d, -1));
        d.features.push(M.createFeature(d, 'loft', { profiles: [a, b], guides: gs, ...(thin ? { thin: true, thinT: 2, thinDir: 'one' } : {}) }));
        const r = await k.rebuild(d, null, null);
        const bb = r.body?.bodies?.[0];
        if (!bb) return { errors: r.errors };
        const ms = (await k.request('measure', { refs: [{ kind: 'body', id: bb.id }] })).items?.[0] || {};
        const V = r.body.vertices, T = r.body.triangles;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let q = bb.triStart; q < bb.triStart + bb.triCount; q++) { const x = V[3 * T[q]], y = V[3 * T[q] + 1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        return { x0, x1, y0, y1, vol: ms.volume, area: ms.area, note: r.notes?.[d.features[d.features.length - 1].id], errors: r.errors };
      };
      const plain = await build(0), one = await build(1), two = await build(2);
      const ok1 = plain.x1 < 20.5 && one.x1 > 39 && one.x1 < 41 && one.x0 > -21 && two.x1 > 39 && two.x0 < -39 && Math.abs(two.y1 - two.y0 - 100) < 0.5;
      // a hole: it moves with the outline (one guide moves the whole section 20 out at mid-height: a hole left in
      // the middle would break out of the far side), so the whole hole is taken out, a little over π r² × 100
      const holed = await build(1, { hole: true });
      const removed = one.vol - holed.vol, cyl = Math.PI * 64 * 100;
      const ok2 = !holed.errors?.length && removed > 0.99 * cyl && removed < 1.12 * cyl;
      // a thin loft (2 mm walls inward) with both guides: the inside follows the outline, so the walls stay about
      // 2 mm (volume about 2 mm × half the surface; walls left where they were would be up to 20 mm thick)
      const thin = await build(2, { thin: true });
      const ratio = thin.vol / ((2 * thin.area) / 2);
      const ok3 = !thin.errors?.length && thin.x1 > 39 && ratio > 0.85 && ratio < 1.1;
      const f = (o) => (o.errors?.length && o.x1 == null ? JSON.stringify(o.errors) : `x ${o.x0?.toFixed(2)} to ${o.x1?.toFixed(2)}`);
      return ok1 && ok2 && ok3 ? { ok: true, detail: `no guide: ${f(plain)}; one guide: ${f(one)} (pulled out to it); two guides: ${f(two)}; a hole moves with it (${(removed / cyl).toFixed(3)} × π r² h taken out); thin with two guides: walls ${(ratio * 2).toFixed(2)} mm on average` }
        : { ok: false, detail: `no guide: ${f(plain)}; one: ${f(one)}; two: ${f(two)} (y ${two.y0}–${two.y1}); hole ${holed.errors?.length ? JSON.stringify(holed.errors) : (removed / cyl).toFixed(3)}; thin ${thin.errors?.length ? JSON.stringify(thin.errors) : `${f(thin)} ratio ${ratio.toFixed(3)}`}` };
    } finally { k.dispose(); }
  },

  // A lofted surface with guide curves (rails): two open straight profiles 40 wide, 100 apart, and two arcs through
  // their ends bulging 20 out at mid-height: the surface spreads out to the arcs (80 wide half way) and fills the area
  // they bound (40 × 100 and two circular segments: about 6753 mm²); without the guides it stays 40 wide. A closed
  // one (circles of radius 20) with one guide bulges out to it on that side only; ruled sides with guides: a message
  async 'surface-loft-guides'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const prof = (d, plane, closed) => {
        const s = M.createFeature(d, 'sketch', { plane });
        if (closed) Object.assign(s, { points: [], curves: [{ id: 'c', type: 'circle', c: 'O', r: 20, construction: false }], constraints: [] });
        else Object.assign(s, { points: [{ id: 'p0', x: -20, y: 0 }, { id: 'p1', x: 20, y: 0 }], curves: [{ id: 'l', type: 'line', p1: 'p0', p2: 'p1', construction: false }], constraints: [] });
        d.features.push(s);
        return s.id;
      };
      // (an arc through (20 sgn, 0), (40 sgn, 50), (20 sgn, 100) in the front plane)
      const guide = (d, sgn) => {
        const s = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
        Object.assign(s, { points: [{ id: 'g0', x: sgn * -32.5, y: 50 }, { id: 'g1', x: 20 * sgn, y: sgn > 0 ? 0 : 100 }, { id: 'g2', x: 20 * sgn, y: sgn > 0 ? 100 : 0 }],
          curves: [{ id: 'ga', type: 'arc', c: 'g0', p1: 'g1', p2: 'g2', construction: false }], constraints: [] });
        d.features.push(s);
        return s.id;
      };
      const build = async (closed, nGuides, extra = {}) => {
        const d = M.newDoc(); d.name = 'Guided surface';
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 });
        d.features.push(pl);
        const a = prof(d, { ref: 'top' }, closed), b = prof(d, { ref: pl.id }, closed);
        const gs = [];
        if (nGuides >= 1) gs.push(guide(d, 1));
        if (nGuides >= 2) gs.push(guide(d, -1));
        const f = M.createFeature(d, 'surfLoft', { profiles: [a, b], guides: gs, ...extra });
        d.features.push(f);
        const r = await k.rebuild(d, null, null);
        const bb = r.body?.bodies?.[0];
        if (!bb) return { errors: r.errors };
        const ms = (await k.request('measure', { refs: [{ kind: 'body', id: bb.id }] })).items?.[0] || {};
        const V = r.body.vertices, T = r.body.triangles;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let q = bb.triStart; q < bb.triStart + bb.triCount; q++) { const x = V[3 * T[q]], y = V[3 * T[q] + 1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        return { x0, x1, y0, y1, area: ms.area, note: r.notes?.[f.id], errors: r.errors };
      };
      const plain = await build(false, 0), two = await build(false, 2), tube = await build(true, 1), ruled = await build(false, 2, { ruled: true });
      const want = 4000 + 2 * ((72.5 * 72.5) / 2) * (2 * Math.asin(50 / 72.5) - Math.sin(2 * Math.asin(50 / 72.5)));
      const ok = plain.x1 < 20.5 && plain.x0 > -20.5 && two.x1 > 39.5 && two.x1 < 40.5 && two.x0 < -39.5 && two.x0 > -40.5 && Math.abs(two.y1 - two.y0 - 100) < 0.5
        && Math.abs(two.area - want) < 0.01 * want && two.note === '2 profiles, 2 guide curves'
        && tube.x1 > 39.5 && tube.x1 < 40.5 && tube.x0 > -20.5 && tube.x0 < -19.5 && /untick/.test(JSON.stringify(ruled.errors || []));
      const f = (o) => (o.errors?.length && o.x1 == null ? JSON.stringify(o.errors) : `x ${o.x0?.toFixed(2)} to ${o.x1?.toFixed(2)}, area ${o.area?.toFixed(1)}`);
      return { ok, detail: `no guide: ${f(plain)}; two guides: ${f(two)} (bounded by them: ${want.toFixed(1)}); closed with one guide: ${f(tube)}; ruled with guides: ${JSON.stringify(ruled.errors || [])}` };
    } finally { k.dispose(); }
  },

  // A loft profile with a spline (Bézier pieces) that runs the other way round from the other profile (the same shape
  // drawn on a plane facing the other way): turned round to match, its pieces' control points swap too, so the loft
  // is the same as with both running the same way
  async 'loft-bezier-reversed'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      // (a 40 × 40 square whose far side is a spline through (0, 30); mirror: drawn with y the other way, for a plane
      // whose normal is reversed, so that it is the same shape in the model, running the other way round)
      const prof = (d, plane, mirror) => {
        const s = M.createFeature(d, 'sketch', { plane });
        const P = [[-20, -20], [20, -20], [20, 20], [0, 30], [-20, 20]];
        const L = (id, p1, p2) => ({ id, type: 'line', p1, p2, construction: false });
        Object.assign(s, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y: mirror ? -y : y })), curves: [L('c0', 'p0', 'p1'), L('c1', 'p1', 'p2'), { id: 'sp', type: 'spline', pts: ['p2', 'p3', 'p4'], construction: false }, L('c3', 'p4', 'p0')], constraints: [] });
        d.features.push(s);
        return s.id;
      };
      const build = async (rev) => {
        const d = M.newDoc();
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 60, reverse: rev }); d.features.push(pl);
        const a = prof(d, { ref: 'top' }, false), b = prof(d, { ref: pl.id }, rev);
        d.features.push(M.createFeature(d, 'loft', { profiles: [a, b], name: rev ? 'Rev' : 'Same' }));
        const r = await k.rebuild(d, null, null);
        const bb = r.body?.bodies?.[0];
        if (!bb) return { errors: r.errors };
        return { vol: ((await k.request('measure', { refs: [{ kind: 'body', id: bb.id }] })).items?.[0] || {}).volume, errors: r.errors };
      };
      const same = await build(false), rev = await build(true);
      const ok = !same.errors?.length && !rev.errors?.length && same.vol > 60 * 1600 && Math.abs(rev.vol - same.vol) < 1e-6 * same.vol;
      return { ok, detail: `both running the same way ${same.vol?.toFixed(3)} mm³, the second the other way round ${rev.vol?.toFixed(3)} mm³${rev.errors?.length ? ' ' + JSON.stringify(rev.errors) : ''}` };
    } finally { k.dispose(); }
  },

  // A guided loft follows its guide closely: two 40 × 40 squares 100 apart and an S-shaped guide (two arcs bulging
  // 12 out and 12 in) through a corner of each: sampled guide points lie within 0.15 mm of the loft's surface, as meshed
  // (it drifted 0.28 mm with 6 sections between the profiles). Also measure analytic guide points against
  // the actual BRep faces: mesh proximity alone cannot establish guide interpolation.
  async 'loft-cad-guide-constraints'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), d = M.newDoc();
    const plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 }); d.features.push(plane);
    const profiles = [];
    for (const ref of ['top', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref } });
      const points = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, y]) => S.addPoint(sk, x, y));
      points.forEach((id, i) => S.addLine(sk, id, points[(i + 1) % 4])); d.features.push(sk); profiles.push(sk.id);
    }
    const guide = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    S.addCtrlSpline(guide, [[20, 0], [40, 100 / 3], [0, 200 / 3], [20, 100]].map(([x, y]) => S.addPoint(guide, x, y)), 3);
    d.features.push(guide);
    const loft = M.createFeature(d, 'loft', { profiles, guides: [guide.id], guideMethod: 'constrained' }); d.features.push(loft);
    let r = await a.kernel.rebuild(d, null, null);
    if (r.errors.length || !r.body?.bodies?.length) return { ok: false, detail: JSON.stringify(r.errors) };
    let worst = 0;
    for (let j = 0; j < 101; j++) {
      const t = (j + 0.29) / 101, u = 1 - t;
      const p = [20 * u ** 3 + 120 * u * u * t + 20 * t ** 3, 100 * t, 0];
      const m = await a.kernel.request('measure', { refs: [{ kind: 'point', p }, { kind: 'face', p }] });
      if (!Number.isFinite(m.distance)) return { ok: false, detail: 'Constrained CAD face measurement unavailable' };
      worst = Math.max(worst, m.distance);
    }
    if (worst > 1e-4) return { ok: false, detail: `CAD constraints miss the cubic guide by ${worst} mm` };
    const t = 0.23, u = 1 - t, nativePoint = [20 * u ** 3 + 120 * u * u * t + 20 * t ** 3, 100 * t, 0];
    const nativeEdge = await a.kernel.request('measure', { refs: [{ kind: 'point', p: nativePoint }, { kind: 'edge', p: nativePoint }] });
    if (!Number.isFinite(nativeEdge.distance) || nativeEdge.distance > 1e-8 || !r.notes[loft.id]?.includes('CAD guide constraints')) return { ok: false, detail: 'The guide was not retained as a native CAD edge' };
    loft.thin = true; r = await a.kernel.rebuild(d, null, null);
    if (!r.errors.some(([, message]) => message.includes('without Thin Feature'))) return { ok: false, detail: 'Unsupported constrained thin loft silently fell back to approximation' };
    loft.thin = false;
    const circles = JSON.parse(JSON.stringify(d));
    for (const id of profiles) { const sk = circles.features.find((f) => f.id === id); sk.points = []; sk.curves = []; S.addCircle(sk, 'O', 20); }
    r = await a.kernel.rebuild(circles, null, null);
    if (r.errors.length || !r.body?.bodies?.length) return { ok: false, detail: `Circular sections / seam guide: ${JSON.stringify(r.errors)}` };
    const seam = await a.kernel.request('measure', { refs: [{ kind: 'point', p: nativePoint }, { kind: 'edge', p: nativePoint }] });
    if (!Number.isFinite(seam.distance) || seam.distance > 1e-8) return { ok: false, detail: 'Circular patch seams did not retain the native guide' };
    const diagonal = JSON.parse(JSON.stringify(circles)), q = Math.SQRT1_2;
    diagonal.features.find((f) => f.id === guide.id).plane = { ref: 'face', frame: { o: [0, 0, 0], u: [q, 0, q], v: [0, 1, 0], n: [-q, 0, q] } };
    r = await a.kernel.rebuild(diagonal, null, null);
    if (r.errors.length) return { ok: false, detail: `Splitting native circular profile edges: ${JSON.stringify(r.errors)}` };
    const rotated = [nativePoint[0] * q, nativePoint[1], nativePoint[0] * q];
    const splitArc = await a.kernel.request('measure', { refs: [{ kind: 'point', p: rotated }, { kind: 'edge', p: rotated }] });
    if (!Number.isFinite(splitArc.distance) || splitArc.distance > 1e-8) return { ok: false, detail: 'Guide contacts inside circular arcs were not preserved as native edges' };
    const open = JSON.parse(JSON.stringify(d));
    for (const id of profiles) { const sk = open.features.find((f) => f.id === id); sk.points = []; sk.curves = []; S.addLine(sk, S.addPoint(sk, -20, 0), S.addPoint(sk, 20, 0)); }
    const left = M.createFeature(open, 'sketch', { plane: { ref: 'front' } });
    S.addCtrlSpline(left, [[-20, 0], [-40, 100 / 3], [0, 200 / 3], [-20, 100]].map(([x, y]) => S.addPoint(left, x, y)), 3);
    open.features.splice(-1, 0, left); const surface = open.features.at(-1); surface.type = 'surfLoft'; surface.guides.push(left.id);
    r = await a.kernel.rebuild(open, null, null);
    if (r.errors.length || !r.body?.bodies?.some((b) => b.kind === 'surface')) return { ok: false, detail: `Open surface / two constrained guides: ${JSON.stringify(r.errors)}` };
    return { ok: true, detail: `Native cubic guide constraints: independent CAD deviation ${worst.toExponential(3)} mm; native shared edges, circular seams / split arcs, open surface with two guides and explicit unsupported-thin rejection` };
  },

  async 'surface-cad-guide-constraints'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), d = M.newDoc();
    const plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 }); d.features.push(plane);
    const profiles = [];
    for (const ref of ['top', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref } });
      S.addLine(sk, S.addPoint(sk, -20, 0), S.addPoint(sk, 20, 0)); d.features.push(sk); profiles.push(sk.id);
    }
    const right = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
    S.addCtrlSpline(right, [[20, 0], [30, 100 / 3], [10, 200 / 3], [20, 100]].map(([x, y]) => S.addPoint(right, x, y)), 3); d.features.push(right);
    // A guide in a perpendicular plane makes the result genuinely nonplanar.
    const left = M.createFeature(d, 'sketch', { plane: { ref: 'face', frame: { o: [-20, 0, 0], u: [0, 0, 1], v: [0, 1, 0], n: [-1, 0, 0] } } });
    S.addCtrlSpline(left, [[0, 0], [8, 100 / 3], [-8, 200 / 3], [0, 100]].map(([x, y]) => S.addPoint(left, x, y)), 3); d.features.push(left);
    const surface = M.createFeature(d, 'surfLoft', { profiles, guides: [right.id, left.id], guideMethod: 'constrained' }); d.features.push(surface);
    let r = await a.kernel.rebuild(d, null, null);
    if (r.errors.length || !r.body?.bodies?.every((b) => b.kind === 'surface')) return { ok: false, detail: `Nonplanar surface: ${JSON.stringify(r.errors)}` };
    let worst = 0;
    for (let j = 0; j < 31; j++) {
      const t = (j + 0.31) / 31, u = 1 - t;
      const points = [[20 * u ** 3 + 90 * u * u * t + 30 * u * t * t + 20 * t ** 3, 100 * t, 0], [-20, 100 * t, 24 * u * u * t - 24 * u * t * t]];
      for (const p of points) {
        const m = await a.kernel.request('measure', { refs: [{ kind: 'point', p }, { kind: 'edge', p }] });
        if (!Number.isFinite(m.distance)) return { ok: false, detail: 'Surface guide is not a native CAD edge' };
        worst = Math.max(worst, m.distance);
      }
    }
    if (worst > 1e-4) return { ok: false, detail: `Nonplanar guide deviation ${worst} mm` };
    // Closed profiles produce an uncapped surface shell, rather than accidentally making a solid.
    const closed = JSON.parse(JSON.stringify(d)); closed.features.pop();
    for (const id of profiles) { const sk = closed.features.find((f) => f.id === id); sk.points = []; sk.curves = []; S.addCircle(sk, 'O', 20); }
    const tube = M.createFeature(closed, 'surfLoft', { profiles, guides: [right.id], guideMethod: 'constrained' }); closed.features.push(tube);
    r = await a.kernel.rebuild(closed, null, null);
    if (r.errors.length || !r.body?.bodies?.length || r.body.bodies.some((b) => b.kind !== 'surface')) return { ok: false, detail: `Closed-profile surface: ${JSON.stringify(r.errors)}` };
    const body = r.body.bodies[0], measured = await a.kernel.request('measure', { refs: [{ kind: 'body', id: body.id }] });
    if (measured.items[0].solid || !(measured.items[0].area > 0)) return { ok: false, detail: 'Closed-profile loft was capped into a solid' };
    // Exercise the actual surface panel and cancel, preserving the stored construction method.
    await a.newDocument?.(); closeModals(); await a.setDoc(closed); a.editFeature(tube.id); await a.rebuild();
    const method = [...document.querySelectorAll('#pm select')].find((s) => [...s.options].some((o) => o.value === 'constrained'));
    if (!method || method.value !== 'constrained') return { ok: false, detail: 'Surface panel did not restore the CAD guide construction method' };
    method.value = 'adaptive'; method.dispatchEvent(new Event('change')); a.cancelPM(); await a.rebuild();
    if (a.doc.features.find((f) => f.id === tube.id).guideMethod !== 'constrained') return { ok: false, detail: 'Cancel lost the surface guide construction method' };
    return { ok: true, detail: `Nonplanar open surface / two native spline guides (${worst.toExponential(3)} mm), uncapped circular surface, panel method selection and cancel` };
  },

  async 'extrusion-draft'() {
    const {run,fixture}=await import('/tests/extrusion-draft-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const d=fixture();await a.setDoc(d.doc);a.editFeature(d.feature.id);const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};await settle();
    const labels=()=>[...document.querySelectorAll('#pm label, #pm .pm-label, #pm span')].map((x)=>x.textContent.trim());
    if(!labels().some((t)=>t.startsWith('Draft angle')))return {ok:false,detail:'No Draft angle in the Extrude panel'};
    if(labels().some((t)=>t.startsWith('Draft outward')))return {ok:false,detail:'Draft outward shown without a draft angle'};
    a.pm.feature.draft=5;a.ui.renderPM();await settle();
    if(!labels().some((t)=>t.startsWith('Draft outward')))return {ok:false,detail:'Draft outward not offered with a draft angle'};
    await a.okPM();await settle();
    const body=a.result?.bodies?.[0],m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0],T=Math.tan(5*Math.PI/180),want=10/3*(400+20*(20-20*T)+(20-20*T)**2);
    if(!m||Math.abs(m.volume-want)>1e-4)return {ok:false,detail:`Drafted extrusion's volume ${m?.volume} (expected ${want})`};
    return {ok:true,detail:`${native.results.length} kernel cases (inward, outward, reversed, offset start, circle, hole, cuts, rejections); the panel's Draft fields`};
  },

  async 'extrusion-sides-and-intersect'() {
    const {run,fixture}=await import('/tests/extrusion-sides-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const d=fixture({end:'upToSurface',toPlane:'front'},'circle');await a.setDoc(d.doc);a.editFeature(d.feature.id);const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};await settle();
    const labels=()=>[...document.querySelectorAll('#pm label, #pm .pm-label, #pm span')].map((x)=>x.textContent.trim()),field=(key)=>document.querySelector(`[data-feature-field="${key}"]`);
    if(!labels().some((t)=>t.startsWith('Second side')))return {ok:false,detail:'No Second side in the Extrude panel'};
    a.pm.feature.side2=true;a.pm.feature.depth2=3;a.ui.renderPM();await settle();
    const end2=field('end2');if(!end2)return {ok:false,detail:'No end condition for the second side'};
    end2.value='upToSurface';end2.dispatchEvent(new Event('change'));await settle();
    const pick=document.querySelector('[data-extrude-surface-pick="toPlane2"]');if(!pick)return {ok:false,detail:'No surface pick for the second side'};
    pick.click();a.pmPick('plane','top');await settle();
    if(a.pm.feature.toPlane2!=='top'||a.pm.feature.toPlane!=='front')return {ok:false,detail:`Second side pick: toPlane2 ${a.pm.feature.toPlane2}, toPlane ${a.pm.feature.toPlane}`};
    a.pmPick('plane','front');await settle();
    // (the second side's end on the first side's side of the profile: refused)
    if(![...a.result.errors].some(([id])=>id===d.feature.id))return {ok:false,detail:'Both sides to the same side were not refused'};
    end2.value='blind';end2.dispatchEvent(new Event('change'));await settle();
    const op=document.querySelector('[data-solid-operation]');if(!op||![...op.options].some((o)=>o.value==='intersect'))return {ok:false,detail:'No Intersect operation'};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||Math.abs(m.volume-4*Math.PI*13)>1e-4)return {ok:false,detail:`Two-sided extrusion's volume ${m?.volume} (expected ${4*Math.PI*13}), errors ${JSON.stringify([...a.result.errors])}`};
    const angled=native.results.filter((r)=>r.slope!=null).map((r)=>`${r.name} ${(r.volume/r.expected-1).toExponential(1)}`).join(', ');
    return {ok:true,detail:`${native.results.length} kernel cases (second side ends, drafts to and from angled planes, Intersect; angled, against the integrated volumes: ${angled}); the panel's Second Side and Intersect`};
  },

  async 'loft-split-face-profiles'() {
    const {run,fixture}=await import('/tests/loft-face-cases.js'),native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();
    const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture('loft',true);d.feature.profiles=[];
    const S=await import('/js/sketchmodel.js'),rail=S.getCurve(d.guide,d.feature.guides[0].curves[0]);
    const cornerA=S.addPoint(d.guide,8,20),cornerB=S.addPoint(d.guide,8,0);
    S.addLine(d.guide,rail.p2,cornerA);S.addLine(d.guide,cornerA,cornerB);S.addLine(d.guide,cornerB,rail.p1);
    await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    if(!a.faceProfilePicking())return {ok:false,detail:'Loft does not accept model faces'};
    const vp=a.viewport;
    vp.setStandardView('front',false);await settle();
    // (the view still, so the point is clicked where it is shown: on a slow machine it can still be moving here)
    {let last='',same=0;await until(()=>{const k=[...vp.camera.position.toArray(),vp.camera.zoom,...vp.controls.target.toArray()].map(x=>x.toFixed(6)).join();same=k===last?same+1:0;last=k;return same>=3;},5000,60);}
    const events=viewEvents(),point=vp.camera.position.clone().set(4,0,20);
    await events.click(...events.toScreen(point));await settle();
    if(a.pm.feature.profiles[0]?.kind!=='modelFace'||a.pm.feature.profiles[0]?.body!==d.faces[1].id)return {ok:false,detail:'Canvas click selected the unsplit sketch behind the face'};
    for(const p of [[4,0,0]]) {
      const i=vp.faceIndexNear(p);
      if(i<0)return {ok:false,detail:'Split profile face missing in viewport'};
      a.addFaceProfile({hit:{face:i,point:{toArray:()=>p}}});await settle();
    }
    if(a.pm.feature.profiles.length!==2||a.pm.feature.profiles.some(r=>r.kind!=='modelFace'))return {ok:false,detail:'Split face profiles not added'};
    if(!document.querySelector('[data-loft-list="profiles"]')?.textContent.includes('Model face'))return {ok:false,detail:'Face profiles not listed'};
    a.pm.loftSlot='guides';if(a.faceProfilePicking())return {ok:false,detail:'Guide selection accepts faces'};
    a.pm.loftSlot='profiles';await a.okPM();await settle();
    const body=a.result.bodies.find(b=>M.bodyOwner(b.id)===d.feature.id),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||Math.abs(m?.volume-400)>1e-4)return {ok:false,detail:{profiles:a.doc.features.find(f=>f.id===d.feature.id)?.profiles,errors:[...a.result.errors]}};
    a.editFeature(d.feature.id);await settle();
    document.querySelector('[data-loft-slot="guides"]').click();await settle();
    const chain=document.querySelector('[data-loft-chain="guides"]');
    if(!chain)return {ok:false,detail:'Guides lack their own chain selection control'};
    chain.checked=false;chain.dispatchEvent(new Event('change'));await settle();
    if(a.pm.loftChain===false||a.pm.loftGuideChain!==false)return {ok:false,detail:'Guide and profile chain controls are coupled'};
    a.pm.feature.guides=[];a.ui.renderPM();a.updateSketchDisplay();vp.setStandardView('iso',false);await settle();
    await events.click(...events.toScreen(vp.camera.position.clone().set(5,0,10)));await settle();
    if(a.pm.loftDraft?.curves.length!==1)return {ok:false,detail:'Could not select just one rail from a closed sketch outline'};
    a.finishLoftSelection();await settle();
    const chosen=a.pm.feature.guides;
    if(chosen.length!==1||chosen[0].curves.length!==1||chosen[0].curves[0]!==rail.id)return {ok:false,detail:{message:'The guide selection expanded to the whole outline',chosen}};
    a.cancelPM();await settle();
    return {ok:!a.result.errors.size&&Math.abs(m?.volume-400)<1e-4,detail:{native,volume:m?.volume,profiles:a.doc.features.find(f=>f.id===d.feature.id)?.profiles,errors:[...a.result.errors]}};
  },

  async 'profile-faces-and-second-draft'() {
    const {run,base}=await import('/tests/profile-face-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const {fixture}=await import('/tests/extrusion-sides-cases.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const labels=()=>[...document.querySelectorAll('#pm label, #pm .pm-label, #pm span')].map((x)=>x.textContent.trim());
    // (the second side's own draft: offered with a second side)
    const d=fixture({draft:5});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    if(labels().some((t)=>t.startsWith('Second side drafted on its own')))return {ok:false,detail:'Second side draft offered without a second side'};
    a.pm.feature.side2=true;a.pm.feature.depth2=3;a.ui.renderPM();await settle();
    if(!labels().some((t)=>t.startsWith('Second side drafted on its own')))return {ok:false,detail:'No draft of its own for the second side'};
    a.pm.feature.draft2Own=true;a.ui.renderPM();await settle();
    if(!labels().some((t)=>t.startsWith('Second side draft angle')))return {ok:false,detail:'No second side draft angle'};
    a.cancelPM?.();await settle();
    // (a model face clicked while choosing profiles)
    const b=base('extrude',{depth:5});b.feature.profiles=[];await a.setDoc(b.doc);a.editFeature(b.feature.id);await settle();
    if(!a.faceProfilePicking())return {ok:false,detail:'Extrude profile picking does not take model faces'};
    const vp=a.viewport,i=vp.faceIndexNear([0,5,20]);if(i<0)return {ok:false,detail:'Top face not found in the view'};
    a.addFaceProfile({hit:{face:i,point:{toArray:()=>[0,5,20]}}});await settle();
    if(a.pm.feature.profiles.length!==1||a.pm.feature.profiles[0].kind!=='modelFace')return {ok:false,detail:`Profiles after the face pick: ${JSON.stringify(a.pm.feature.profiles)}`};
    if(!document.querySelector('[data-loft-list="profiles"]')?.textContent.includes('Model face'))return {ok:false,detail:'The face profile is not listed as a model face'};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||Math.abs(m.volume-10000)>1e-4)return {ok:false,detail:`Face extrusion's volume ${m?.volume} (expected 10000), errors ${JSON.stringify([...a.result.errors])}`};
    return {ok:true,detail:`${native.results.length} kernel cases (faces extruded, cut, drafted, up to a plane, with a hole, revolved; second side and Two sides drafted on their own); the panel's second-side draft and a face picked as a profile`};
  },

  async 'revolve-up-to'() {
    const {run,fixture}=await import('/tests/revolve-upto-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture();await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const field=(key)=>document.querySelector(`[data-feature-field="${key}"]`),extent=field('extent');
    if(!extent||![...extent.options].some((o)=>o.value==='upToSurface'))return {ok:false,detail:'No Up To Surface extent for Revolve'};
    extent.value='upToSurface';extent.dispatchEvent(new Event('change'));await settle();
    if(!document.querySelector('[data-revolve-end-pick="toPlane"]'))return {ok:false,detail:'No end surface pick for Revolve'};
    if(a.pickMode()!=='face')return {ok:false,detail:`Pick mode for the end surface: ${a.pickMode()}`};
    a.pmPick('plane','right');await settle();
    if(a.pm.feature.toPlane!=='right')return {ok:false,detail:`End surface after the tree pick: ${a.pm.feature.toPlane}`};
    document.querySelector('[data-profile-axis]')?.click();await settle();
    if(a.pickMode()!=='revaxis')return {ok:false,detail:`Pick mode after Select axis: ${a.pickMode()}`};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||Math.abs(m.volume-750*Math.PI/4)>1e-4)return {ok:false,detail:`Revolve up to Right: volume ${m?.volume} (expected ${750*Math.PI/4}), errors ${JSON.stringify([...a.result.errors])}`};
    return {ok:true,detail:`${native.results.length} kernel cases (up to vertices either way, planes through the axis, a plane beside it trimming it, surface revolve; rejections); the panel's Up To Surface and its pick`};
  },

  async 'surface-extrude-controls'() {
    const {run,fixture}=await import('/tests/surface-extrude-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const labels=()=>[...document.querySelectorAll('#pm label, #pm .pm-label, #pm span, #pm .pm-section-title, #pm summary, #pm .title')].map((x)=>x.textContent.trim());
    const d=fixture();await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    for(const t of ['Start from','Along','Draft angle'])if(!labels().some((x)=>x.startsWith(t)))return {ok:false,detail:`No ${t} in the Surface Extrude panel`};
    const field=(key)=>document.querySelector(`[data-feature-field="${key}"]`),end=field('end');
    if(!end||![...end.options].some((o)=>o.value==='upToSurface'))return {ok:false,detail:'No Up To Surface for Surface Extrude'};
    end.value='upToSurface';end.dispatchEvent(new Event('change'));await settle();
    if(a.pickMode()!=='face')return {ok:false,detail:`Pick mode for the end surface: ${a.pickMode()}`};
    a.pmPick('plane','front');await settle();
    if(a.pm.feature.toPlane!=='front')return {ok:false,detail:`End surface after the tree pick: ${a.pm.feature.toPlane}`};
    const edges=document.querySelector('[data-planar-edges]');if(!edges)return {ok:false,detail:'No Select model edges for Surface Extrude'};
    edges.click();await settle();if(a.pickMode()!=='edge')return {ok:false,detail:`Pick mode for model edges: ${a.pickMode()}`};
    await a.okPM();await settle();
    const body=a.result?.bodies?.filter((b)=>b.kind==='surface').at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||Math.abs(m.area-800)>1e-4)return {ok:false,detail:`Surface up to Front: area ${m?.area} (expected 800), errors ${JSON.stringify([...a.result.errors])}`};
    return {ok:true,detail:`${native.results.length} kernel cases (starts, ends up to vertices and planes, angled trims, drafts, own direction, model edges and faces, surface revolve of an edge; rejections); the panel's Start, Along, Draft, Up To Surface and model edge picking`};
  },

  async 'sweep-scale-twist-faces-edges'() {
    const {run}=await import('/tests/sweep-law-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const {fixture}=await import('/tests/sweep-options-cases.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const labels=()=>[...document.querySelectorAll('#pm label, #pm .pm-label, #pm span, #pm button')].map((x)=>x.textContent.trim());
    const d=fixture('sweep','perpendicular',0);await a.setDoc(d.doc);a.editFeature(d.sweep.id);await settle();
    if(!labels().some((t)=>t.startsWith('End scale')))return {ok:false,detail:'No End scale in the Sweep panel'};
    if(labels().some((t)=>t==='Scale'))return {ok:false,detail:'Scale law shown with an end scale of 1'};
    a.pm.feature.scaleEnd=2;a.pm.feature.twistAngle=30;a.ui.renderPM();await settle();
    if(!labels().some((t)=>t==='Scale')||!labels().some((t)=>t==='Twist'))return {ok:false,detail:`Scale / Twist laws not offered: ${labels().join(' | ')}`};
    a.pm.feature.orientation='surface';a.ui.renderPM();await settle();
    const support=document.querySelector('[data-sweep-support]');if(!support)return {ok:false,detail:'No face pick for Square to faces'};
    support.click();await settle();if(a.pickMode()!=='faces')return {ok:false,detail:`Pick mode for the faces: ${a.pickMode()}`};
    const edges=document.querySelector('[data-planar-edges]');if(!edges)return {ok:false,detail:'No model edge pick for the path'};
    edges.click();await settle();if(a.pickMode()!=='edge')return {ok:false,detail:`Pick mode for the path edges: ${a.pickMode()}`};
    a.pm.feature.orientation='perpendicular';a.pm.feature.twistAngle=0;await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||Math.abs(m.volume-14000)>1e-3)return {ok:false,detail:`Scaled sweep: volume ${m?.volume} (expected 14000), errors ${JSON.stringify([...a.result.errors])}`};
    const curved=native.results.filter((r)=>/arc/.test(r.name)).map((r)=>`${r.name} ${r.rel.toExponential(1)}`).join(', ');
    return {ok:true,detail:`${native.results.length} kernel cases (scale evenly and eased, by length along a line and an arc: ${curved}; eased twist, square to faces, model edge paths; rejections); the panel's End scale, laws, face and edge picks`};
  },

  async 'loft-attach-holes-thin'() {
    const {run,fixture}=await import('/tests/loft-attach-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const S=await import('/js/sketchmodel.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const poly=(sk,pts)=>{const ids=pts.map(q=>S.addPoint(sk,...q));const lines=ids.map((id,i)=>S.addLine(sk,id,ids[(i+1)%ids.length]));return {ids,lines};};
    const d=fixture([sk=>({...poly(sk,[[-15,-15],[15,-15],[15,15],[-15,15]]),h:[S.addCircle(sk,S.addPoint(sk,-8,0),2),S.addCircle(sk,S.addPoint(sk,8,0),2)]}),sk=>({...poly(sk,[[-15,-15],[15,-15],[15,15],[-15,15]]),h:[S.addCircle(sk,S.addPoint(sk,-8,8),2),S.addCircle(sk,S.addPoint(sk,8,-8),2)]})]);
    await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const start=document.querySelector('[data-loft-connector-point="1"]');if(!start||![...start.options].some((o)=>o.value==='@curve'))return {ok:false,detail:'No start inside a curve in the connector panel'};
    if(!document.querySelector('[data-loft-hole-order="1:0"]'))return {ok:false,detail:'No hole pairing in the connector panel'};
    if(!document.querySelector('[data-loft-hole-start="1:0"]')&&!document.querySelector('[data-loft-hole-angle="1:0"]'))return {ok:false,detail:'No hole start in the connector panel'};
    start.value='@curve';start.dispatchEvent(new Event('change'));await settle();
    if(!document.querySelector('[data-loft-connector-curve="1"]'))return {ok:false,detail:'No curve choice for a start inside a curve'};
    const at=document.querySelector('[data-loft-connector-at="1"]');if(!at)return {ok:false,detail:'No position along the curve'};
    const ctrl=Object.values(a.pm.feature.loftCorrespondence||{}).find((c)=>c.curve);if(!ctrl||ctrl.at!==50)return {ok:false,detail:`Start inside a curve not stored: ${JSON.stringify(a.pm.feature.loftCorrespondence)}`};
    // (a start inside one profile's curve only: the counts differ and the loft says how to match them)
    if(![...a.result.errors].some(([id,m])=>id===d.feature.id&&/attach a connector inside a curve/.test(m)))return {ok:false,detail:`Mismatched counts not explained: ${JSON.stringify([...a.result.errors])}`};
    a.cancelPM?.();await settle();
    return {ok:true,detail:`${native.results.length} kernel cases (a point inside an edge matching a triangle to a square, holes paired and started by hand, a Thin loft started by hand, CAD guide constraints with a hole; rejections); the panel's start inside a curve, hole pairing and hole starts`};
  },

  async 'patch-pass-through-and-reach'() {
    const {run}=await import('/tests/patch-through-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const {fixture}=await import('/tests/surface-patch-cases.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture({continuity:'G1'});await a.setDoc(d.doc);a.editFeature(d.patch.id);await settle();
    const text=document.querySelector('#pm')?.textContent||'';
    for(const t of ['Pass Through','Add a curve it passes through','Add points it passes through'])if(!text.includes(t))return {ok:false,detail:`No ${t} in the Filled Surface panel`};
    if(!document.querySelector('[data-patch-edge-reach="0"]'))return {ok:false,detail:'No tangent reach on a G1 edge'};
    a.cancelPM?.();await settle();
    return {ok:true,detail:`${native.results.length} kernel cases (through points, a curve and a sketch's points; tangent reach against plain tangency; rejections); the panel's Pass Through lists and the edges' reach`};
  },

  async 'fillet-chamfer-options'() {
    const {run,fixture}=await import('/tests/blend-options-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture('fillet',{radius:2});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const button=document.querySelector('[data-face-edges]');if(!button)return {ok:false,detail:'No Add a face’s edges for Fillet'};
    button.click();await settle();if(a.pickMode()!=='faces')return {ok:false,detail:`Pick mode for a face's edges: ${a.pickMode()}`};
    const vp=a.viewport,i=vp.faceIndexNear([0,0,20]);if(i<0)return {ok:false,detail:'Top face not in the view'};
    await a.addFaceEdges({hit:{face:i,point:{toArray:()=>[0,0,20]}}});await settle();
    if(a.pm.feature.edges.length!==4)return {ok:false,detail:`Edges after the face pick: ${a.pm.feature.edges.length}`};
    if(!document.querySelector('[data-edge-size="0"]'))return {ok:false,detail:'No size of its own on an edge row'};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0];
    if(a.result.errors.size||!m||m.volume>=8000)return {ok:false,detail:`Top face filleted: volume ${m?.volume}, errors ${JSON.stringify([...a.result.errors])}`};
    return {ok:true,detail:`${native.results.length} kernel cases (edges of their own size, chord width, full round, vertex chamfers; rejections); the panel's face edges pick and edge sizes`};
  },

  async 'shell-walls-and-hollow'() {
    const {run,fixture}=await import('/tests/shell-options-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture();await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const pick=document.querySelector('[data-shell-thick]');if(!pick)return {ok:false,detail:'No wall thickness pick in the Shell panel'};
    pick.click();await settle();if(a.pickMode()!=='faces'||!a.pm.shellThickPick)return {ok:false,detail:`Pick mode for walls: ${a.pickMode()}`};
    a.cancelPM?.();await settle();
    return {ok:true,detail:`${native.results.length} kernel cases (walls of their own thickness, hollow bodies; rejections); the panel's wall pick`};
  },

  async 'hole-ends-slots-curved'() {
    const {run,fixture}=await import('/tests/hole-options-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture({depth:10});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const end=[...document.querySelectorAll('#pm select')].find((s)=>[...s.options].some((o)=>o.value==='upToNext'));if(!end)return {ok:false,detail:'No Up To Next for Hole'};
    end.value='upToSurface';end.dispatchEvent(new Event('change'));await settle();
    const pick=document.querySelector('[data-hole-end-pick="toPlane"]');if(!pick)return {ok:false,detail:'No end surface pick for Hole'};
    pick.click();await settle();if(a.pickMode()!=='face')return {ok:false,detail:`Pick mode for the end surface: ${a.pickMode()}`};
    a.pmPick('plane','front');await settle();if(a.pm.feature.toPlane!=='front')return {ok:false,detail:`End surface after the tree pick: ${a.pm.feature.toPlane}`};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0],want=8000-Math.PI*3.3*3.3*20;
    if(a.result.errors.size||!m||Math.abs(m.volume-want)>1e-6)return {ok:false,detail:`Hole up to Front: volume ${m?.volume} (expected ${want}), errors ${JSON.stringify([...a.result.errors])}`};
    return {ok:true,detail:`${native.results.length} kernel cases (up to next, a surface, an offset, a vertex; drill point angle; far-side countersinks; a curved face; slots; rejections); the panel's ends and their pick`};
  },

  async 'pattern-options'() {
    const {run,fixture}=await import('/tests/pattern-options-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture('lpattern',{dir1:'x',dist1:20,count1:3});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
    const skip=document.querySelector('[data-feature-text="skip"]');if(!skip)return {ok:false,detail:'No instances to skip in the Linear Pattern panel'};
    skip.value='2';skip.dispatchEvent(new Event('change'));await settle();
    if(a.pm.feature.skip!=='2')return {ok:false,detail:`Skip not stored: ${a.pm.feature.skip}`};
    const text=document.querySelector('#pm')?.textContent||'';
    for(const t of ['Symmetric','From the first to the last'])if(!text.includes(t))return {ok:false,detail:`No ${t} in the Linear Pattern panel`};
    await a.okPM();await settle();
    const body=a.result?.bodies?.at(-1),m=body&&(await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]})).items[0],want=200*200*5-2*Math.PI*20;
    if(a.result.errors.size||!m||Math.abs(m.volume-want)>1e-6)return {ok:false,detail:`Pattern skipping 2: volume ${m?.volume} (expected ${want})`};
    return {ok:true,detail:`${native.results.length} kernel cases (total length, symmetric, second direction for the feature only, skips, circular rings, table driven; rejections); the panel's skip and spacing`};
  },

  async 'sheet-bend-tables-partial-flanges'() {
    const {run,fixture}=await import('/tests/sheet-options-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture();await a.setDoc(d.doc);a.editFeature(d.base.id);await settle();
    const text=()=>document.querySelector('#pm')?.textContent||'';
    if(!text().includes('Bend calculation'))return {ok:false,detail:'No Bend calculation in the Base Flange panel'};
    a.pm.feature.bendCalc='bd';a.ui.renderPM();await settle();
    if(!text().includes('Bend deduction'))return {ok:false,detail:'No Bend deduction field'};
    a.cancelPM?.();await settle();a.editFeature(d.feature.id);await settle();
    if(!text().includes('Along the edge'))return {ok:false,detail:'No flange width choice in the Edge Flange panel'};
    a.cancelPM?.();await settle();
    return {ok:true,detail:`${native.results.length} kernel cases (bend allowance and deduction against the K-factor's flat, partial flanges centred and offset, swapped ends; rejections); the panels' bend calculation and flange width`};
  },

  async 'plastic-features'() {
    const {run,fixture}=await import('/tests/plastic-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    for(const [type,title] of [['boss','Boss'],['snapHook','Beam and Hook'],['lipGroove','Lip / Groove'],['vent','Slots']]){
      const d=fixture(type,{});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
      if(!(document.querySelector('#pm')?.textContent||'').includes(title))return {ok:false,detail:`No ${title} in the ${type} panel`};
      a.cancelPM?.();await settle();
    }
    return {ok:true,detail:`${native.results.length} kernel cases (bosses with draft, holes and ribs, snap hooks, a lip and a groove on a rim, a vent; rejections); the four panels`};
  },

  async 'delete-resize-fillet-and-defeature'() {
    const {run,fixture}=await import('/tests/defeature-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    for(const [type,title] of [['editFillet','Fillet / Chamfer Faces'],['defeature','Take Out']]){
      const d=fixture([],{type,options:{}});await a.setDoc(d.doc);a.editFeature(d.feature.id);await settle();
      if(!(document.querySelector('#pm')?.textContent||'').includes(title))return {ok:false,detail:`No ${title} in the ${type} panel`};
      a.cancelPM?.();await settle();
    }
    return {ok:true,detail:`${native.results.length} kernel cases (rounds, chamfers, a concave round, ring rounds at a boss deleted or resized; defeaturing holes and rounds by size); the two panels`};
  },

  async 'equation-curves'() {
    const {run}=await import('/tests/equation-curve-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} cases (explicit points, fully defined, a closed parametric loop, a failing equation refused, extruded loops following a variable)`}:{ok:false,detail:native};
  },

  async 'sketch-pictures'() {
    const M=await import('/js/model.js'),S=await import('/js/sketchmodel.js'),{packFeature}=await import('/js/kernelclient.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const cv=document.createElement('canvas');cv.width=40;cv.height=20;const g=cv.getContext('2d');g.fillStyle='#c00';g.fillRect(0,0,40,20);
    const doc=M.newDoc(),sk=M.createFeature(doc,'sketch',{plane:{ref:'front'}});S.addCircle(sk,'O',5);
    sk.pictures=[{id:'pic1',name:'red.png',src:cv.toDataURL('image/png'),x:10,y:5,w:80,h:40,angle:30,opacity:0.5}];
    doc.features.push(sk,M.createFeature(doc,'extrude',{sketch:sk.id,depth:5}));
    if(packFeature(sk).pictures)return {ok:false,detail:'The picture would go to the kernel'};
    await a.setDoc(doc);await settle();
    if(a.result.errors.size||!a.result.bodies?.length)return {ok:false,detail:'A sketch with a picture did not build',errors:[...a.result.errors]};
    a.editSketch(sk.id);await settle();
    const m=a.sketcher.picGroup?.children?.[0];
    if(!m||m.geometry.parameters.width!==80||m.geometry.parameters.height!==40||Math.abs(m.position.x-10)>1e-9||Math.abs(m.rotation.z-Math.PI/6)>1e-9||m.material.opacity!==0.5)return {ok:false,detail:'The picture is not shown on the sketch as set',m:!!m};
    // (scaled by a line 20 long on it that is really 50: ×2.5 about the line's start)
    const s2=S.scalePicture(a.sketcher.f.pictures[0],{x:0,y:0},{x:20,y:0},50);
    if(Math.abs(s2.w-200)>1e-9||Math.abs(s2.h-100)>1e-9||Math.abs(s2.x-25)>1e-9||Math.abs(s2.y-12.5)>1e-9)return {ok:false,detail:'Scaling by a line',s2};
    // (sketch undo keeps the picture whole)
    const f=a.sketcher.f;f.pictures[0]={...s2};a.sketcher.changed();await settle();a.sketcher.undo();await settle();
    const back=a.sketcher.f.pictures?.[0];
    if(!back||back.w!==80||!back.src?.startsWith('data:image/png'))return {ok:false,detail:'Undo lost the picture',back};
    a.exitSketch?.(true);await settle();
    return {ok:true,detail:'a picture on a sketch: kept out of the kernel, shown at its place, size, angle and opacity; scaled by a line of known length; undo keeps it'};
  },

  async 'linked-sketch-blocks'() {
    const {run}=await import('/tests/sketch-block-cases.js'),native=await run();
    if(!native.ok)return {ok:false,detail:native};
    return {ok:true,detail:`${native.results.length} cases (inserted turned with one rigid relation, three freedoms, dragged whole, updated with the block keeping a relation to it, exploded, a one-point block)`};
  },

  async 'library-features'() {
    const {run,source,cube}=await import('/tests/library-feature-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const src=source();await a.setDoc(src.doc);await settle();
    const menu=a.ui.featureMenu(src.cut).map(x=>x.label);if(!menu.includes('Save as Library Feature…'))return {ok:false,detail:'No Save as Library Feature in the feature menu'};
    const keep=a.ui.promptText;a.ui.promptText=async()=>'Pocket test';let lib;
    try{lib=await a.saveLibraryFeature(src.pocket,'Pocket');}finally{a.ui.promptText=keep;}
    const saved=(a.ui.prefs.libraryFeatures||[]).find(x=>x.name==='Pocket test');
    if(!lib||!saved||saved.items.length!==3)return {ok:false,detail:'The library feature was not kept in the settings',lib};
    await a.setDoc(cube());await settle();
    const out=a.placeLibraryFeature({lib:saved,values:{dep:'4'},angle:0},{ref:'face',frame:{o:[0,0,20],u:[1,0,0],v:[0,1,0],n:[0,0,1]}});await settle();
    a.ui.prefs.libraryFeatures=a.ui.prefs.libraryFeatures.filter(x=>x!==saved);a.ui.savePrefs();
    if(!out||out.ids.length!==3||a.result.errors.size)return {ok:false,detail:'Inserting in the app failed',errors:[...a.result.errors]};
    return {ok:true,detail:`${native.results.length} kernel cases (kept with its sketch and variable; inserted turned and deeper; two copies with variables of their own; a reference outside refused); saved and inserted in the app`};
  },

  async 'pipe-and-cable-routing'() {
    const {run,fixture}=await import('/tests/routing-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const d=fixture('pipeRoute',{size:'50'});await a.setDoc(d.doc);await settle();
    const list=await a.kernel.request('cutList',{});
    if(list.length!==3||!list.every(m=>/DN50/.test(m.label)))return {ok:false,detail:'The straight pipes are not on the cut list',list};
    // (a spool drawing of a route with a tee: one isometric view, the cut list, the fittings table)
    {const {sketchFixture}=await import('/tests/routing-cases.js');const e=sketchFixture('pipeRoute',{size:'50'});await a.setDoc(e.doc);await settle();
     const keep=a.ui.newDrawingSetup;a.ui.newDrawingSetup=async()=>({template:BUILTIN_TEMPLATES.find((t)=>t.id==='builtin:A3L'),name:'Spool',props:{},sheet:null});
     let ed;try{ed=await a.spoolDrawing();}finally{a.ui.newDrawingSetup=keep;}
     const views=ed?.doc.views||[],tb=ed?.doc.anns.find(x=>x.type==='table'),cl=ed?.doc.anns.find(x=>x.type==='cutlist');
     if(views.length!==1||views[0].orient!=='iso'||!cl||!tb||JSON.stringify(tb.rows)!==JSON.stringify([['FITTING','QTY'],['Tee DN50','1']]))return {ok:false,detail:'The spool drawing is not as it should be: '+JSON.stringify({views:views.map(v=>v.orient),tb:tb?.rows,cl:!!cl,ed:!!ed})};
     await until(()=>ed.geos.get(views[0].id)?.edges?.length,60000,250);
     await a.newDocument?.();closeModals();await settle();}
    for(const [type,title] of [['pipeRoute','Pipe'],['cable','Cable']]){
      const e=fixture(type,{});await a.setDoc(e.doc);a.editFeature(e.feature.id);await settle();
      if(!(document.querySelector('#pm')?.textContent||'').includes(title))return {ok:false,detail:`No ${title} in the ${type} panel`};
      a.cancelPM?.();await settle();
    }
    return {ok:true,detail:`${native.results.length} kernel cases (elbows, bends, flanges, a custom tube at 45°, too short and branching routes refused, a cable and a bundle of wires); the pipes on the cut list; a spool drawing; the two panels`};
  },

  async '3d-annotations-and-step-ap242'() {
    const A=await import('/js/annotations3d.js'),S=await import('/js/sketchmodel.js');
    const a=window.app;await a.newDocument?.();closeModals();const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const doc=M.newDoc(),sk=M.createFeature(doc,'sketch',{plane:{ref:'front'}});const P=[[-10,-10],[10,-10],[10,10],[-10,10]].map(q=>S.addPoint(sk,...q));P.forEach((id,i)=>S.addLine(sk,id,P[(i+1)%4]));
    doc.features.push(sk,M.createFeature(doc,'extrude',{sketch:sk.id,depth:20}));
    doc.annotations=[{id:'an1',kind:'gdt',symbol:'flatness',tol:0.02,datums:'',p:[0,0,20],at:[5,5,30]},{id:'an2',kind:'dim',value:20,plus:0.1,minus:0.05,p:[0,0,0],q:[0,0,20],at:[15,0,10]},{id:'an3',kind:'note',text:'Deburr – 0.5 × 45°',p:[10,0,10],at:[20,5,10]},{id:'an4',kind:'datum',letter:'A',p:[0,0,0],at:[-5,-5,-5]}];
    await a.setDoc(doc);await settle();
    const shown=[...document.querySelectorAll('#labels .annot3d')].map(x=>x.textContent);
    if(shown.length!==4||!shown.includes('20 +0.1/−0.05')||!shown.some(t=>t.includes('⏥'))||!shown.includes('A'))return {ok:false,detail:'The annotations are not shown',shown};
    if(document.querySelectorAll('#labels .annot3d-leaders line').length!==5)return {ok:false,detail:'Leaders'};
    const text=new TextDecoder().decode(await a.stepBytes());
    const okSchema=/FILE_SCHEMA\s*\(\s*\(\s*'AP242/i.test(text),props=(text.match(/PROPERTY_DEFINITION\('PMI /g)||[]).length;
    const note=text.includes("Deburr \\X2\\2013\\X0\\ 0.5 \\X2\\00D7\\X0\\ 45\\X2\\00B0\\X0\\");
    if(!okSchema||props!==4||!note)return {ok:false,detail:`STEP: schema ${okSchema}, ${props} annotations, note text ${note}`,head:text.slice(0,600)};
    // (made with the command: a dimension between two clicked points, its value measured)
    {const keepP=a.ui.promptFields,keepF=a.faceAt;const pts=[[0,0,0],[0,0,20]];let k=0;
     a.ui.promptFields=async()=>({value:'',plus:'0.2',minus:'0.2'});a.faceAt=()=>({hit:{point:{toArray:()=>pts[k++]}}});
     try{await a.startAnnotation('dim');a.annotateClick({});a.annotateClick({});}finally{a.ui.promptFields=keepP;a.faceAt=keepF;}
     const d=a.doc.annotations.at(-1);if(!d||d.kind!=='dim'||d.value!==20||d.plus!==0.2||a.pm)return {ok:false,detail:'The command did not make the dimension',d};}
    // (a part without annotations: no annotation properties)
    a.doc.annotations=[];const plain=new TextDecoder().decode(await a.stepBytes());
    if(/PROPERTY_DEFINITION\('PMI /.test(plain)||!/FILE_SCHEMA/.test(plain))return {ok:false,detail:'A part without annotations got some in its STEP file'};
    return {ok:true,detail:'a flatness frame, a toleranced dimension, a note and a datum shown with leaders; the STEP export (AP242) has the four as properties of the part (texts encoded); without annotations none'};
  },

  async 'tolerance-stack-up'() {
    const {stackUp}=await import('/js/stackup.js');
    // (a housing 50 +0.1/−0 holding two parts 20 ± 0.05 and 29.8 ± 0.05: the end gap)
    const rows=[{name:'Housing',nominal:50,plus:0.1,minus:0,dir:1},{name:'A',nominal:20,plus:0.05,minus:0.05,dir:-1},{name:'B',nominal:29.8,plus:0.05,minus:0.05,dir:-1}];
    const r=stackUp(rows,{min:0.15,max:''}),near=(x,y)=>Math.abs(x-y)<1e-12;
    const ok=near(r.nominal,0.2)&&near(r.mean,0.25)&&near(r.worst.min,0.1)&&near(r.worst.max,0.4)&&near(r.rss.min,0.25-0.05*Math.sqrt(3))&&near(r.rss.max,0.25+0.05*Math.sqrt(3))&&r.shares.every(s=>near(s.share,1/3))&&!r.pass.worst&&r.pass.rss;
    if(!ok)return {ok:false,detail:r};
    const a=window.app;await a.newDocument?.();closeModals();
    const dlg=a.ui.showStackUp();a.doc.stackups[0].rows=rows.map(x=>({...x}));a.doc.stackups[0].req={min:'0.15',max:''};dlg.render();
    const text=dlg.box.textContent;closeModals();
    if(!/Worst case: 0\.1 to 0\.4/.test(text)||!/✘ outside the requirement/.test(text)||!/33\.3 %/.test(text))return {ok:false,detail:'The dialog does not show the results',text};
    return {ok:true,detail:'worst case 0.1 to 0.4 (fails a 0.15 minimum), RSS 0.163 to 0.337 (passes), equal shares; the dialog shows them, kept in the part'};
  },

  async 'core-and-cavity'() {
    const {run}=await import('/tests/mold-cases.js'),native=await run({threads:threadsPerKernel()});
    return native.ok?{ok:true,detail:`${native.results.length} kernel cases (parted at the largest section, at a height, by a parting surface, with shrinkage, without the part; a plane off the part refused; a side core; runners and a sprue)`}:{ok:false,detail:native};
  },

  async 'extrusion-start-controls'() {
    const {run,fixture,base}=await import('/tests/extrusion-start-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app;await a.newDocument?.();closeModals();const d=fixture();await a.setDoc(d.doc);a.editFeature(d.feature.id);const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};await settle();
    const field=key=>document.querySelector(`[data-feature-field="${key}"]`),start=field('startFrom');start.value='surface';start.dispatchEvent(new Event('change'));await settle();
    document.querySelector('[data-extrude-surface-pick="startPlane"]').click();a.pmPick('plane',d.plane.id);await settle();if(a.pm.feature.startPlane!==d.plane.id||a.pm.feature.toPlane)return {ok:false,detail:'Start picker overwrote end'};
    const end=field('end');end.value='upToSurface';end.dispatchEvent(new Event('change'));await settle();document.querySelector('[data-extrude-surface-pick="toPlane"]').click();a.pmPick('plane','front');await settle();
    if(a.pm.feature.startPlane!==d.plane.id||a.pm.feature.toPlane!=='front')return {ok:false,detail:'End picker overwrote start'};
    const id=d.feature.id;await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(id);await settle();if(a.pm.feature.startPlane!==d.plane.id||a.pm.feature.toPlane!=='front')return {ok:false,detail:'Reopen lost independent bounds'};a.cancelPM();await a.rebuild();
    const faced=fixture({startFrom:'surface',merge:false});base(faced);await a.setDoc(faced.doc);a.editFeature(faced.feature.id);await settle();document.querySelector('[data-extrude-surface-pick="startPlane"]').click();a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);a.viewport.camera.updateMatrixWorld(true);const {Vector3}=await import('three'),v=viewEvents();await v.click(...v.toScreen(new Vector3(4,4,20)));await settle();
    if(!a.pm.feature.startFace||a.pm.feature.toFace)return {ok:false,detail:'Canvas face pick did not bind the start independently'};a.cancelPM();await a.rebuild();
    return {ok:true,detail:{native,ui:'Independent start/end plane slots, real start face pick and persistence'}};
  },

  async 'standard-feature-workflows'() {
    const {run,fixture,withBase}=await import('/tests/standard-feature-cases.js');const S=await import('/js/sketchmodel.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const field=key=>document.querySelector(`[data-feature-field="${key}"]`);
    const expr=async(label,value)=>{const row=[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent.trim()===label),input=row?.querySelector('input');if(!input)throw new Error('Missing '+label);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    for(const type of ['revolve','surfExtrude','surfRevolve']){
      const data=fixture({type,open:type!=='revolve'});data.doc.features.pop();
      S.addLine(data.sk,S.addPoint(data.sk,0,-5),S.addPoint(data.sk,0,15),true);
      await a.newDocument?.();closeModals();await a.setDoc(data.doc);a.selection={kind:'feature',id:data.sk.id};a.startFeature(type);await a.rebuild();await settle();
      if(a.pm.feature.profiles.length)return {ok:false,detail:type+': arbitrary whole sketch was chosen'};
      const id=a.pm.feature.id;a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([15,5,0]);
      if(a.pm.feature.profiles.length!==1||typeof a.pm.feature.profiles[0]==='string')return {ok:false,detail:type+': profile/curve pick failed'};
      if(type!=='surfExtrude'){
        document.querySelector('[data-profile-axis]').click();if(a.pickMode()!=='revaxis')return {ok:false,detail:'Axis picker did not activate'};
        await click([0,5,0]);if(a.pm.feature.axis!=='sketchLine'||!a.pm.feature.axisSketch?.curve)return {ok:false,detail:'Actual sketch axis pick failed'};
        field('end').value='twoSides';field('end').dispatchEvent(new Event('change',{bubbles:true}));await settle();await expr('Angle','60');await expr('Second angle','30');
      }else{field('end').value='twoSides';field('end').dispatchEvent(new Event('change',{bubbles:true}));await settle();await expr('Second depth','5');}
      if(type==='revolve'){const operation=document.querySelector('[data-solid-operation]');operation.value='new';operation.dispatchEvent(new Event('change',{bubbles:true}));await settle();}
      await a.okPM();if(a.result.errors.size)return {ok:false,detail:type+': '+JSON.stringify([...a.result.errors])};
      const b=a.result.body.bodies.at(-1),m=(await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]})).items[0];
      const value=type==='revolve'?m.volume:m.area,expected=type==='revolve'?750*Math.PI:type==='surfExtrude'?150:75*Math.PI;
      if(m.solid!==(type==='revolve')||Math.abs(value-expected)/expected>2e-5)return {ok:false,detail:type+': unexpected geometry '+JSON.stringify(m)};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size)return {ok:false,detail:type+': save/reopen failed'};
      a.editFeature(id);field('end').value='midplane';field('end').dispatchEvent(new Event('change',{bubbles:true}));await settle();a.cancelPM();await a.rebuild();
      if(M.findFeature(a.doc,id).end!=='twoSides'||a.result.errors.size)return {ok:false,detail:type+': cancel failed'};
    }
    const legacy=fixture({legacy:true});legacy.feature.angle=400;await a.setDoc(legacy.doc);a.editFeature(legacy.feature.id);await a.rebuild();
    if(field('extent')?.value!=='full')return {ok:false,detail:'Legacy clamped revolve did not migrate to Full'};
    await a.okPM();if(a.result.errors.size)return {ok:false,detail:'Legacy revolve edit failed'};
    let legacyVolume=0;for(const b of a.result.body.bodies)legacyVolume+=(await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]})).items[0].volume;
    if(Math.abs(legacyVolume-(3000*Math.PI+280*Math.PI**2))>1e-3)return {ok:false,detail:'Legacy revolve geometry changed on edit'};
    const cut=fixture();withBase(cut);await a.setDoc(cut.doc);a.editFeature(cut.feature.id);await a.rebuild();
    const operation=document.querySelector('[data-solid-operation]');operation.value='cut';operation.dispatchEvent(new Event('change',{bubbles:true}));await settle();
    const scope=[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent.trim()==='All bodies')?.querySelector('input');
    scope.checked=false;scope.dispatchEvent(new Event('change',{bubbles:true}));await settle();document.querySelector('[data-feature-scope]').click();
    if(a.pickMode()!=='body')return {ok:false,detail:'Cut scope is intercepted by the axis/profile picker'};
    a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([24,5,0]);
    if(a.pm.feature.scope.length!==1)return {ok:false,detail:'Cut target body selection failed'};
    await a.okPM();if(a.result.errors.size)return {ok:false,detail:'Scoped revolve cut failed'};
    let volume=0;for(const b of a.result.body.bodies)volume+=(await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]})).items[0].volume;
    if(Math.abs(volume-3250*Math.PI)>1e-3)return {ok:false,detail:'Scoped cut volume is wrong: '+volume};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'actual profile/axis picks, shared two-sided controls, operation, scoped body picking, save/reopen and cancel'})};
  },

  async 'profile-subregion-selection'() {
    const {run,fixture}=await import('/tests/profile-cell-cases.js'),native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:native};
    const a=window.app,{Vector3}=await import('three');await a.newDocument?.();closeModals();const {doc,sk}=fixture('circle');await a.setDoc(doc);a.selection=null;a.startFeature('surfPlanar');a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);
    const click=async x=>{a.viewport.camera.updateMatrixWorld(true);const v=viewEvents();await v.click(...v.toScreen(new Vector3(x,0,0)));await wait(180);await until(()=>!a.kernel.pending);};await click(-5);await click(5);
    if(a.pm.feature.profiles.length!==2||a.pm.feature.profiles.some(r=>!r.face)||a.result.errors.size)return {ok:false,detail:'Shared circle/line boundaries did not select two independent cells'};
    const id=a.pm.feature.id;await a.okPM();await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(id);await wait(180);await until(()=>!a.kernel.pending);if(a.pm.feature.profiles.length!==2||a.result.errors.size)return {ok:false,detail:'Reopen lost cell identity'};
    a.pm.feature.profiles=[];a.preview(true);await wait(180);await until(()=>!a.kernel.pending);if(document.querySelector('[data-pm-note]'))return {ok:false,detail:'Failed selection retained the previous green success note'};a.cancelPM();await a.rebuild();
    return {ok:true,detail:{native,ui:'Actual independent picks for two cells sharing the same source curve IDs and save/reopen'}};
  },

  async 'planar-surface-selection'() {
    const {run,fixture,edgeFixture}=await import('/tests/planar-surface-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending&&!a.pm?.patchChainBusy);};
    const area=async()=>{const b=a.result.body.bodies.at(-1),m=await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]});return m.items[0].area;};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const data=fixture();data.doc.features.pop();await a.newDocument?.();closeModals();await a.setDoc(data.doc);
    a.selection={kind:'feature',id:data.sk.id};a.startFeature('surfPlanar');await a.rebuild();await settle();
    if(a.pm.feature.profiles.length)return {ok:false,detail:'A whole multi-profile sketch was selected automatically'};
    const id=a.pm.feature.id;
    a.viewport.setStandardView('top',false);a.viewport.zoomToFit(null,false);await wait(160);
    await click([5,0,0]);
    if(a.pm.feature.profiles.length!==1||typeof a.pm.feature.profiles[0]==='string')return {ok:false,detail:'Canvas region selection failed'};
    await a.okPM();if(a.result.errors.size||Math.abs(await area()-200)>1e-4)return {ok:false,detail:'Unselected sketch region was included'};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size||Math.abs(await area()-200)>1e-4)return {ok:false,detail:'Selected region failed save/reopen'};
    a.editFeature(id);await a.rebuild();
    document.querySelector('[data-loft-action="remove"]').click();await settle();
    let checkbox=document.querySelector('[data-loft-chain]');checkbox.checked=false;checkbox.dispatchEvent(new Event('change',{bubbles:true}));
    for(const p of [[10,0,0],[0,0,5],[-10,0,0],[0,0,-5]])await click(p);
    if(a.pm.loftDraft?.curves.length!==4)return {ok:false,detail:'Individual sketch entities did not accumulate'};
    document.querySelector('[data-loft-finish]').click();await settle();await a.okPM();
    if(a.result.errors.size||Math.abs(await area()-200)>1e-4)return {ok:false,detail:'Individual closed contour failed: '+JSON.stringify([...a.result.errors])};
    a.editFeature(id);document.querySelector('[data-loft-action="remove"]').click();await settle();a.cancelPM();await a.rebuild();
    if(a.result.errors.size||M.findFeature(a.doc,id).profiles.length!==1)return {ok:false,detail:'Profile edit cancel failed'};
    const legacy=fixture({legacy:true});await a.setDoc(legacy.doc);a.editFeature(legacy.planar.id);await a.rebuild();await a.okPM();
    if(a.result.errors.size||Math.abs(await area()-(200+9*Math.PI))>1e-4)return {ok:false,detail:'Legacy whole-sketch edit changed the surface'};
    const model=edgeFixture();model.planar.edges=[];await a.setDoc(model.doc);a.editFeature(model.planar.id);await a.rebuild();
    document.querySelector('[data-planar-edges]').click();if(a.pickMode()!=='edge')return {ok:false,detail:'Model edge picker unavailable'};
    checkbox=document.querySelector('[data-patch-chain]');checkbox.checked=false;checkbox.dispatchEvent(new Event('change',{bubbles:true}));
    a.viewport.setStandardView('trimetric',false);a.viewport.zoomToFit(null,false);await wait(160);
    for(const p of [[10,10,0],[0,10,5],[-10,10,0],[0,10,-5]])await click(p);
    if(a.pm.feature.edges.length!==4)return {ok:false,detail:'Model boundary edge picking failed: '+a.pm.feature.edges.length};
    await a.okPM();if(a.result.errors.size||Math.abs(await area()-200)>1e-4)return {ok:false,detail:'Selected model boundary failed'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'multi-region source, actual region and entity picks, save/reopen, cancel, legacy migration and model edge picks'})};
  },

  async 'surface-patch-chain-selection'() {
    const {runChains,fixture}=await import('/tests/surface-patch-cases.js');
    const native=await runChains({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,{doc,patch}=fixture(),settle=async()=>{await wait(180);await until(()=>!a.kernel.pending&&!a.pm?.patchChainBusy);};
    patch.edges=[];await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(patch.id);await a.rebuild();
    a.viewport.setStandardView('top',false);a.viewport.zoomToFit(null,false);await wait(160);
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const checkbox=()=>document.querySelector('[data-patch-chain]');
    if(!checkbox()?.checked)return {ok:false,detail:'New Patch chain checkbox is missing or off'};
    await click([10,0,0]);if(a.pm.feature.edges.length!==4)return {ok:false,detail:'One click did not select the inner loop: '+a.pm.feature.edges.length};
    a.pm.feature.edges[0].continuity='G2';a.ui.renderPM();
    checkbox().checked=false;checkbox().dispatchEvent(new Event('change',{bubbles:true}));
    await click([0,0,5]);if(a.pm.feature.edges.length!==3)return {ok:false,detail:'Single-edge mode did not remove just one edge'};
    checkbox().checked=true;checkbox().dispatchEvent(new Event('change',{bubbles:true}));
    await click([0,0,5]);if(a.pm.feature.edges.length!==4||!a.pm.feature.edges.some(e=>e.continuity==='G2'))return {ok:false,detail:'Chain completion duplicated edges or lost continuity'};
    await click([10,0,0]);if(a.pm.feature.edges.length!==0)return {ok:false,detail:'Clicking the selected chain did not remove it'};
    checkbox().checked=false;checkbox().dispatchEvent(new Event('change',{bubbles:true}));
    for(const p of [[10,0,0],[0,0,5],[-10,0,0],[0,0,-5]])await click(p);
    if(a.pm.feature.edges.length!==4)return {ok:false,detail:'Individual edge selection failed'};
    await a.okPM();if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(M.findFeature(a.doc,patch.id).chainSelection!==false)return {ok:false,detail:'Checkbox did not persist'};
    a.editFeature(patch.id);checkbox().checked=true;checkbox().dispatchEvent(new Event('change',{bubbles:true}));a.cancelPM();await a.rebuild();
    if(M.findFeature(a.doc,patch.id).chainSelection!==false)return {ok:false,detail:'Cancel did not restore chain selection'};
    return {ok:true,detail:JSON.stringify({native,ui:'actual chain and individual picks, no duplicates, continuity preservation, serialization and cancel'})};
  },

  async 'surface-patch-continuity'() {
    const {run,fixture}=await import('/tests/surface-patch-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,{doc,patch}=fixture(),settle=async()=>{await wait(160);await until(()=>!a.kernel.pending);};
    await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(patch.id);await a.rebuild();
    const field=()=>document.querySelector('[data-patch-continuity]');
    if(field()?.value!=='G0')return {ok:false,detail:'Patch default continuity is missing'};
    field().value='G2';field().dispatchEvent(new Event('change',{bubbles:true}));await settle();
    const support=document.querySelector('[data-patch-support]');if(!support)return {ok:false,detail:'Patch support selector missing'};support.click();
    if(a.pickMode()!=='faces')return {ok:false,detail:'Patch cannot select support faces'};
    a.viewport.setStandardView('trimetric',false);a.viewport.zoomToFit(null,false);await wait(160);
    const {Vector3}=await import('three'),ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(20,0,0)));await settle();
    if(a.pm.feature.supportFaces.length!==1||!a.pm.feature.supportFaces[0].body)return {ok:false,detail:'Canvas patch support selection failed'};
    document.querySelector('[data-patch-edges]').click();if(a.pickMode()!=='edge')return {ok:false,detail:'Cannot return to patch boundary selection'};
    const edge=document.querySelector('[data-patch-edge="0"]');edge.value='G0';edge.dispatchEvent(new Event('change',{bubbles:true}));await settle();await a.okPM();
    if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));const saved=M.findFeature(a.doc,patch.id);
    if(a.result.errors.size||saved.continuity!=='G2'||saved.edges[0].continuity!=='G0'||saved.supportFaces.length!==1)return {ok:false,detail:'Mixed patch settings failed to serialize'};
    a.editFeature(patch.id);field().value='G1';field().dispatchEvent(new Event('change',{bubbles:true}));await settle();a.cancelPM();await a.rebuild();
    if(M.findFeature(a.doc,patch.id).continuity!=='G2'||a.result.errors.size)return {ok:false,detail:'Patch cancel failed'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'G0/G1/G2, per-edge overrides, actual support-face selection, cancel and save/reopen'})};
  },

  async 'surface-differential-analysis'() {
    // (the fixture worker started once more if it dies without a word, as on a busy CI runner now and then: its
    // module not loaded, or the kernel stopped; a result or an error it reports is never retried)
    const start = () => {
      const worker = new Worker('/tests/surface-continuity.worker.js', { type: 'module' });
      let timer;
      return new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Differential fixture worker timed out')), 60000);
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
        worker.onerror = (e) => { e.preventDefault?.(); reject(Object.assign(new Error(e.message || 'The fixture worker stopped without a result'), { load: true })); };
      }).finally(() => { clearTimeout(timer); worker.terminate(); });
    };
    {
      const r = await start().catch((e) => (e.load ? start() : Promise.reject(e)));
      const near = (a, b) => Math.abs(a - b) < 1e-7;
      const ok = near(r.cylinderAcross, 0.05) && near(r.cylinderAlong, 0) && near(r.sphereY, 0.05) && near(r.sphereZ, 0.05) && near(r.plane, 0)
        && near(r.equal.angle, 0) && near(r.equal.curvatureError, 0) && near(r.unequal.angle, 0) && near(r.unequal.curvatureError, 0.01)
        && near(r.offset, 0.02) && r.equal.positionError < 1e-7
        && near(r.mixedOnly.angle, 0) && near(r.mixedOnly.curvatureError, 0.05) && r.tiltedDiagonal.every((k) => near(k, 0.025))
        && near(r.offsetParametric, 0.02) && near(r.equalParametric.angle, 0) && near(r.equalParametric.curvatureError, 0) && r.equalParametric.positionError < 1e-7;
      return { ok, detail: JSON.stringify(r) };
    }
  },

  async 'surface-guide-continuity'() {
    const a = window.app, S = await import('/js/sketchmodel.js'), d = M.newDoc();
    const plane = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 }); d.features.push(plane);
    const profiles = [];
    for (const ref of ['top', plane.id]) {
      const sk = M.createFeature(d, 'sketch', { plane: { ref } });
      S.addLine(sk, S.addPoint(sk, -20, 0), S.addPoint(sk, 20, 0)); d.features.push(sk); profiles.push(sk.id);
    }
    const guide = M.createFeature(d, 'sketch', { plane: { ref: 'face', frame: { o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], n: [-1, 0, 0] } } });
    S.addCtrlSpline(guide, [[0, 0], [6, 100 / 3], [6, 200 / 3], [0, 100]].map(([x, y]) => S.addPoint(guide, x, y)), 3); d.features.push(guide);
    const surface = M.createFeature(d, 'surfLoft', { profiles, guides: [guide.id], guideMethod: 'constrained' }); d.features.push(surface);
    const notes = [];
    for (const mode of ['C0', 'G1', 'G2']) {
      surface.guideContinuity = mode;
      const r = await a.kernel.rebuild(d, null, null);
      if (r.errors.length) return { ok: false, detail: `${mode}: ${JSON.stringify(r.errors)}; completed checks: ${notes.join(' | ')}` };
      const note = r.notes[surface.id] || '', angle = Number(note.match(/normal mismatch ([\d.]+) deg/)?.[1]);
      if (!note.includes(`${mode}, 1 seams`) || !Number.isFinite(angle) || (mode === 'C0' ? angle < 2 : angle > 0.5)) return { ok: false, detail: `Unexpected differential check: ${note}` };
      if(mode==='G2'&&!(Number(note.match(/curvature mismatch ([\d.e+\-]+) 1\/mm/)?.[1])<=0.001))return {ok:false,detail:`Unverified G2 curvature: ${note}`};
      notes.push(note);
    }
    surface.guideContinuity = 'G3';
    const unsupported = await a.kernel.rebuild(d, null, null);
    if (!unsupported.errors.some(([, message]) => message.includes('Select C0, G1 or G2'))) return { ok: false, detail: 'An unknown continuity silently fell back to another mode' };
    surface.guideContinuity = 'G2';
    await a.newDocument?.(); closeModals(); await a.setDoc(d); a.editFeature(surface.id); await a.rebuild();
    const selector = [...document.querySelectorAll('#pm select')].find((s) => [...s.options].some((o) => o.value === 'G1'));
    if (!selector || selector.value !== 'G2' || ![...selector.options].some((o) => o.value === 'G2')) return { ok: false, detail: 'Guide continuity selector did not restore G2' };
    selector.value = 'C0'; selector.dispatchEvent(new Event('change')); a.cancelPM(); await a.rebuild();
    if (a.doc.features.find((f) => f.id === surface.id).guideContinuity !== 'G2') return { ok: false, detail: 'Cancel did not restore G2 guide continuity' };
    const solid = JSON.parse(JSON.stringify(a.doc));
    for (const id of profiles) {
      const sk = solid.features.find((f) => f.id === id); sk.points = []; sk.curves = [];
      const points = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, y]) => S.addPoint(sk, x, y));
      points.forEach((p, i) => S.addLine(sk, p, points[(i + 1) % 4]));
    }
    const solidGuide = solid.features.find((f) => f.id === guide.id); solidGuide.plane = { ref: 'front' };
    solidGuide.points.forEach((p) => { p.x += 20; });
    const boss = solid.features.find((f) => f.id === surface.id); boss.type = 'loft'; boss.op = 'add'; boss.merge = true; boss.guideContinuity='G1';
    const built = await a.kernel.rebuild(solid, null, null);
    if (built.errors.length || !built.body?.bodies?.some((b) => b.kind === 'solid') || !built.notes[boss.id]?.includes('G1, 1 seams')) return { ok: false, detail: `Solid G1 loft: ${JSON.stringify(built.errors)}` };
    boss.guideContinuity='G2';
    const curved=await a.kernel.rebuild(solid,null,null);
    if(curved.errors.length||!curved.body?.bodies?.some((b)=>b.kind==='solid')||!curved.notes[boss.id]?.includes('G2, 1 seams'))return {ok:false,detail:`Solid G2 loft: ${JSON.stringify(curved.errors)}`};
    const health=await a.kernel.stats();
    if(!health.freeing||!health.stackReset)return {ok:false,detail:`Kernel lifetime hooks missing: ${JSON.stringify(health)}`};
    return { ok: true, detail: notes.join(' | ')+` | solid G2, lifetime/stack checks (${health.build}, ${health.threads} threads)` };
  },

  async 'shell-valid-cavity'() {
    const {run,fixture}=await import('/tests/shell-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,{doc,shell}=fixture({fillet:1,faces:[]});
    await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(shell.id);await a.rebuild();await until(()=>!a.kernel.pending);
    a.viewport.setStandardView('trimetric',false);a.viewport.zoomToFit(null,false);await wait(150);
    const {vp,toScreen,click}=viewEvents(),THREE=await import('/vendor/three.module.js');
    vp.camera.updateMatrixWorld(true);
    await click(...toScreen(new THREE.Vector3(0,30,0)));await wait(120);await until(()=>!a.kernel.pending);
    if(a.pm.feature.faces.length!==1||a.result.errors.size)return {ok:false,detail:'Could not select and shell the filleted solid: '+JSON.stringify([...a.result.errors])};
    await a.okPM();
    const volume=async()=>{const m=await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.body.bodies[0].id}]});return m.items[0].volume;};
    const expected=15552-40*(1-Math.PI/4);
    if(Math.abs(await volume()-expected)>1e-4)return {ok:false,detail:'The selected solid remained full'};
    a.editFeature(shell.id);await a.rebuild();await until(()=>!a.kernel.pending);
    const row=[...document.querySelectorAll('#pm .pm-row')].find((r)=>r.querySelector('label')?.textContent==='Thickness'),input=row?.querySelector('input');
    if(!input)return {ok:false,detail:'Shell thickness input missing'};
    input.value='3';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await wait(120);await until(()=>!a.kernel.pending);
    const edited=22428-40*(1-Math.PI/4);
    if(a.result.errors.size||Number(M.findFeature(a.doc,shell.id).thickness)!==3)return {ok:false,detail:'Thickness edit failed'};
    await a.okPM();
    if(Math.abs(await volume()-edited)>1e-4)return {ok:false,detail:'Confirmed thickness edit failed to update the cavity'};
    a.editFeature(shell.id);await a.rebuild();await until(()=>!a.kernel.pending);
    const next=[...document.querySelectorAll('#pm .pm-row')].find((r)=>r.querySelector('label')?.textContent==='Thickness')?.querySelector('input');
    next.value='4';next.dispatchEvent(new Event('input',{bubbles:true}));next.dispatchEvent(new Event('change',{bubbles:true}));await wait(120);await until(()=>!a.kernel.pending);
    a.cancelPM();await a.rebuild();await until(()=>!a.kernel.pending);
    if(Number(M.findFeature(a.doc,shell.id).thickness)!==3||Math.abs(await volume()-edited)>1e-4)return {ok:false,detail:'Cancel failed to restore the shell'};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));
    if(a.result.errors.size||Math.abs(await volume()-edited)>1e-4)return {ok:false,detail:'Saved shell did not rebuild'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'face selection, thickness editing, cancel and serialization'})};
  },

  async 'loft-end-guides-and-walls'() {
    const {run,guidedFixture,thinTangentFixture}=await import('/tests/loft-end-options-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(160);await until(()=>!a.kernel.pending);};
    const {doc,loft,guide}=guidedFixture({thin:true});await a.newDocument?.();closeModals();await a.setDoc(doc);
    if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    a.editFeature(loft.id);await a.rebuild();
    const direction=[...document.querySelectorAll('#pm select')].find(s=>[...s.options].some(o=>o.value==='mid'));
    if(!direction)return {ok:false,detail:'Thin direction control is missing'};
    direction.value='mid';direction.dispatchEvent(new Event('change',{bubbles:true}));await settle();await a.okPM();
    if(a.result.errors.size||M.findFeature(a.doc,loft.id).thinDir!=='mid')return {ok:false,detail:'Guided Thin direction edit failed: '+JSON.stringify([...a.result.errors])};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size)return {ok:false,detail:'Guided Thin save/reopen failed'};
    await a.enterSketch(M.findFeature(a.doc,guide.id),false);a.sketcher.f.points[1].y=20;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:'Guide edit failed: '+JSON.stringify([...a.result.errors])};
    const note=a.result.notes.get(loft.id)||'',error=Number(note.match(/Adaptive guides: CAD contact ([\d.e+\-]+)/)?.[1]);
    if(!(error<=1e-4))return {ok:false,detail:'Edited guide was not verified on the final CAD shape'};
    a.editFeature(loft.id);const input=[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent==='Thickness')?.querySelector('input');
    if(!input)return {ok:false,detail:'Thin thickness control missing'};
    input.value='1.2';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();a.cancelPM();await a.rebuild();
    if(Number(M.findFeature(a.doc,loft.id).thinT)!==1||a.result.errors.size)return {ok:false,detail:'Guided Thin cancel failed'};
    const tangent=thinTangentFixture();await a.setDoc(tangent.doc);if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    const roles=M.findFeature(a.doc,tangent.loft.id).startFaces.map(r=>r.loftLoop).sort();
    if(JSON.stringify(roles)!=='[0,1]')return {ok:false,detail:'Inner and outer support identities are missing'};
    await a.enterSketch(M.findFeature(a.doc,tangent.profiles[0].id),false);a.sketcher.f.curves[0].r=20.5;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:'Shared inner/outer support edit failed: '+JSON.stringify([...a.result.errors])};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size)return {ok:false,detail:'Edited inner/outer supports did not serialize'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'guided Thin direction, guide editing, cancel/save/reopen and G1 inner/outer support regeneration'})};
  },

  async 'loft-end-conditions'() {
    const {run,fixture,tangentFixture}=await import('/tests/loft-end-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(160);await until(()=>!a.kernel.pending);};
    const field=key=>document.querySelector(`[data-loft-end-field="${key}"]`);
    const volume=async()=>{const b=a.result.body.bodies.at(-1),m=await a.kernel.request('measure',{refs:[{kind:'body',id:b.id}]});return m.items[0].volume;};
    for(const type of ['loft','surfLoft']){
      const {doc,loft}=fixture({type});await a.newDocument?.();closeModals();await a.setDoc(doc);const initial=type==='loft'?await volume():0;
      a.editFeature(loft.id);await a.rebuild();
      if(field('startCondition')?.value!=='normal'||field('endCondition')?.value!=='normal')return {ok:false,detail:type+': endpoint panel did not restore'};
      field('startCondition').value='direction';field('startCondition').dispatchEvent(new Event('change',{bubbles:true}));await settle();
      if(!field('startDirection'))return {ok:false,detail:type+': missing direction selector'};
      const influence=[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent==='Influence')?.querySelector('input');
      influence.value='1 + 1';influence.dispatchEvent(new Event('input',{bubbles:true}));influence.dispatchEvent(new Event('change',{bubbles:true}));await settle();await a.okPM();
      if(a.result.errors.size||M.findFeature(a.doc,loft.id).startStrength!=='1 + 1')return {ok:false,detail:type+': influence expression failed'};
      if(type==='loft'&&Math.abs(await volume()-initial)<1)return {ok:false,detail:'Influence did not change the loft geometry'};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size)return {ok:false,detail:type+': save/reopen failed'};
      a.editFeature(loft.id);field('startCondition').value='none';field('startCondition').dispatchEvent(new Event('change',{bubbles:true}));await settle();a.cancelPM();await a.rebuild();
      if(M.findFeature(a.doc,loft.id).startCondition!=='direction')return {ok:false,detail:type+': cancel failed'};
      const tangent=tangentFixture({cone:true,type});tangent.loft.startFaces=[];await a.setDoc(tangent.doc);a.editFeature(tangent.loft.id);await a.rebuild();
      document.querySelector('[data-loft-end-faces="startFaces"]').click();
      if(a.pickMode()!=='faces'||a.loftPicking())return {ok:false,detail:type+': face selection is blocked by contour selection'};
      a.viewport.setStandardView('trimetric',false);a.viewport.zoomToFit(null,false);await wait(160);
      const {Vector3}=await import('three'),ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);
      await ev.click(...ev.toScreen(new Vector3(25,-25,0)));await settle();
      if(a.pm.feature.startFaces.length!==1||!a.pm.feature.startFaces[0].body)return {ok:false,detail:type+': canvas support selection failed'};
      await a.okPM();if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
      const saved=M.findFeature(a.doc,tangent.loft.id),owner=M.bodyOwner(saved.startFaces[0].body);
      if(!M.referencesOf(a.doc,saved).has(owner))return {ok:false,detail:'Support dependency was not recorded'};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size)return {ok:false,detail:type+': saved G1 support failed'};
      const support=M.findFeature(a.doc,tangent.supportSketch.id);await a.enterSketch(support,false);a.sketcher.f.curves[0].r=34;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
      if(a.result.errors.size)return {ok:false,detail:type+': support edit failed: '+JSON.stringify([...a.result.errors])};
      a.editFeature(tangent.loft.id);
      if(![...field('startCondition').options].some(o=>o.value==='curvature'))return {ok:false,detail:type+': G2 option missing'};
      field('startCondition').value='curvature';field('startCondition').dispatchEvent(new Event('change',{bubbles:true}));await settle();
      if(a.pm.loftEndSlot!=='startFaces'||!document.querySelector('[data-loft-end-faces="startFaces"]'))return {ok:false,detail:type+': G2 support selector missing'};
      await a.okPM();if(a.result.errors.size||!a.result.notes.get(tangent.loft.id)?.includes('G2 curvature mismatch'))return {ok:false,detail:type+': G2 edit failed: '+JSON.stringify([...a.result.errors])};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));if(a.result.errors.size||M.findFeature(a.doc,tangent.loft.id).startCondition!=='curvature')return {ok:false,detail:type+': G2 save/reopen failed'};
      a.editFeature(tangent.loft.id);field('startCondition').value='tangent';field('startCondition').dispatchEvent(new Event('change',{bubbles:true}));await settle();a.cancelPM();await a.rebuild();
      if(M.findFeature(a.doc,tangent.loft.id).startCondition!=='curvature')return {ok:false,detail:type+': G2 cancel failed'};
      a.editFeature(tangent.loft.id);document.querySelector('[data-loft-slot="profiles"]').click();
      if(!a.loftPicking())return {ok:false,detail:type+': cannot return to profile selection'};
      a.cancelPM();await a.rebuild();
    }
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'solid and surface: direction, influence expression, cancel, serialization, canvas G1 support selection and dependencies'})};
  },

  async 'sweep-orientation-and-twist'() {
    const {run,fixture}=await import('/tests/sweep-options-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app;
    const twistInput=()=>[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent==='Twist angle')?.querySelector('input');
    const settle=async()=>{await wait(150);await until(()=>!a.kernel.pending);};
    for(const type of ['sweep','surfSweep']){
      const {doc,sweep}=fixture(type);await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(sweep.id);await a.rebuild();
      const orientation=()=>document.querySelector('[data-sweep-field="orientation"]');
      if(orientation()?.value!=='perpendicular'||!twistInput())return {ok:false,detail:type+': missing orientation or twist controls'};
      const input=twistInput();input.value='45 + 45';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await settle();await a.okPM();
      if(a.result.errors.size||M.findFeature(a.doc,sweep.id).twistAngle!=='45 + 45')return {ok:false,detail:type+': twist expression did not confirm'};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));
      if(a.result.errors.size)return {ok:false,detail:type+': serialized twist failed'};
      const probe=[0,100,-5],contact=await a.kernel.request('measure',{refs:[{kind:'point',p:probe},{kind:'face',p:probe}]});
      if(contact.distance>1e-4)return {ok:false,detail:type+': saved rotation is wrong'};
      a.editFeature(sweep.id);orientation().value='parallel';orientation().dispatchEvent(new Event('change',{bubbles:true}));await settle();
      if(twistInput())return {ok:false,detail:type+': twist remains available with Parallel'};
      await a.okPM();
      if(a.result.errors.size)return {ok:false,detail:type+': Parallel failed'};
      const p=[5,100,0],m=await a.kernel.request('measure',{refs:[{kind:'point',p},{kind:'face',p}]});
      if(m.distance>1e-4)return {ok:false,detail:type+': Parallel did not preserve the profile'};
      a.editFeature(sweep.id);orientation().value='perpendicular';orientation().dispatchEvent(new Event('change',{bubbles:true}));await settle();
      if(!twistInput())return {ok:false,detail:type+': switching back did not restore twist'};
      a.cancelPM();await a.rebuild();
      if(M.findFeature(a.doc,sweep.id).orientation!=='parallel')return {ok:false,detail:type+': cancel failed to restore orientation'};
    }
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'solid and surface: expression, serialization, orientation switch, hidden twist and cancel'})};
  },

  async 'sweep-canvas-selection'() {
    const {run,fixture}=await import('/tests/sweep-selection-cases.js'),S=await import('/js/sketchmodel.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,settle=async()=>{await wait(180);await until(()=>!a.kernel.pending);};
    const {Vector3}=await import('three'),click=async p=>{const ev=viewEvents();ev.vp.camera.updateMatrixWorld(true);await ev.click(...ev.toScreen(new Vector3(...p)));await settle();};
    const slot=name=>document.querySelector(`[data-sweep-slot="${name}"]`).click();
    for(const type of ['sweep','surfSweep']){
      const data=fixture({type,open:type==='surfSweep',shared:true}),{doc,profile,path}=data;
      doc.features.pop();const first=path.curves[0],end=first.p2,mid=S.addPoint(path,0,50);first.p2=mid;S.addLine(path,mid,end);
      await a.newDocument?.();closeModals();await a.setDoc(doc);a.selection={kind:'feature',id:profile.id};a.startFeature(type);await settle();
      const id=a.pm.feature.id;
      if(type==='sweep'&&a.pm.feature.profile)return {ok:false,detail:'Sweep chose an arbitrary region from a multi-profile sketch'};
      a.viewport.setStandardView('top',false);a.viewport.zoomToFit(null,false);await wait(160);
      await click(type==='sweep'?[2,0,2]:[2,0,0]);
      if(typeof a.pm.feature.profile!=='object'||!a.pm.feature.profile)return {ok:false,detail:type+': actual profile click failed'};
      slot('path');let chain=document.querySelector('[data-sweep-chain="path"]');chain.checked=false;chain.dispatchEvent(new Event('change'));await settle();
      a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([0,25,0]);await click([0,75,0]);
      if(a.pm.loftDraft?.curves.length!==2)return {ok:false,detail:type+': manual path selection failed'};
      slot('guide');if(a.pm.sweepSlot!=='path'||a.pm.loftDraft?.curves.length!==2)return {ok:false,detail:'Switch discarded an unfinished contour'};
      document.querySelector('[data-sweep-finish="path"]').click();await settle();slot('guide');await click([7.5,50,0]);
      if(a.pm.feature.path?.curves.length!==2||a.pm.feature.guide?.sketch!==path.id)return {ok:false,detail:type+': distinct path and guide from same sketch failed'};
      const guideMode=document.querySelector('[data-sweep-field="guideMode"]');guideMode.value='contact';guideMode.dispatchEvent(new Event('change'));await settle();
      const savedPath=JSON.stringify(a.pm.feature.path);if(a.setSweepReference(path.id,'guide')!==false||JSON.stringify(a.pm.feature.path)!==savedPath)return {ok:false,detail:'Overlapping whole source was accepted'};
      await a.okPM();if(a.result.errors.size)return {ok:false,detail:type+': '+JSON.stringify([...a.result.errors])};
      const feature=M.findFeature(a.doc,id),refs=M.referencesOf(a.doc,feature);if(!refs.has(profile.id)||!refs.has(path.id))return {ok:false,detail:'Contour dependencies missing'};
      const m=(await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.body.bodies.at(-1).id}]})).items[0],value=type==='sweep'?m.volume:m.area,expected=type==='sweep'?Math.PI*100*175/3:1500;
      if(m.solid!==(type==='sweep')||Math.abs(value-expected)/expected>2e-5)return {ok:false,detail:type+': wrong selected geometry '+JSON.stringify(m)};
      await a.setDoc(JSON.parse(JSON.stringify(a.doc)));a.editFeature(id);await settle();slot('path');
      if(document.querySelector('[data-sweep-chain="path"]').checked)return {ok:false,detail:'Per-role chain setting was not restored'};
      slot('guide');if(!document.querySelector('[data-sweep-chain="guide"]').checked)return {ok:false,detail:'Guide inherited the path chain setting'};
      document.querySelector('[data-sweep-clear="guide"]').click();await settle();if(!document.querySelector('[data-sweep-field="orientation"]'))return {ok:false,detail:'Single-path options did not return'};
      a.cancelPM();await a.rebuild();if(!M.findFeature(a.doc,id).guide||a.result.errors.size)return {ok:false,detail:'Cancel/reopen lost selected inputs'};
    }
    const cut=fixture(),base=M.createFeature(cut.doc,'sketch',{plane:{ref:'top'}});S.addCircle(base,'O',20);
    const solid=M.createFeature(cut.doc,'extrude',{sketch:base.id,depth:100});cut.doc.features.unshift(base,solid);
    await a.setDoc(cut.doc);a.editFeature(cut.sweep.id);await settle();
    const operation=document.querySelector('[data-solid-operation]');operation.value='cut';operation.dispatchEvent(new Event('change'));await settle();
    const all=[...document.querySelectorAll('#pm .pm-row')].find(r=>r.querySelector('label')?.textContent.trim()==='All bodies')?.querySelector('input');
    all.checked=false;all.dispatchEvent(new Event('change'));await settle();document.querySelector('[data-feature-scope]').click();
    if(a.pickMode()!=='body')return {ok:false,detail:'Sweep profile picking intercepted cut targets'};
    a.viewport.setStandardView('front',false);a.viewport.zoomToFit(null,false);await wait(160);await click([18,50,0]);
    if(a.pm.feature.scope.length!==1)return {ok:false,detail:'Sweep cut target canvas selection failed'};
    slot('guide');if(a.pickMode()!=='loftContour')return {ok:false,detail:'Sweep selector did not resume after body picking'};
    await a.okPM();if(a.result.errors.size)return {ok:false,detail:'Scoped sweep cut failed: '+JSON.stringify([...a.result.errors])};
    const cutVolume=(await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.body.bodies.at(-1).id}]})).items[0].volume;
    if(Math.abs(cutVolume-(40000*Math.PI-Math.PI*100*175/3))>0.001)return {ok:false,detail:'Wrong scoped cut volume: '+cutVolume};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'actual canvas roles, manual connected entities, same-sketch path/guide, overlap rejection, independent chain settings, dependencies, reopen, cancel and scoped cut'})};
  },

  async 'surface-sweep-path-guide'() {
    const {run,fixture}=await import('/tests/surface-sweep-guide-cases.js');
    const native=await run({threads:threadsPerKernel()});if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,{doc,sweep,guide}=fixture();await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(sweep.id);await a.rebuild();
    const guideSelect=document.querySelector('[data-sweep-field="guide"]'),mode=document.querySelector('[data-sweep-field="guideMode"]');
    if(guideSelect?.value!==guide.id||mode?.value!=='contact')return {ok:false,detail:'Surface sweep guide panel did not restore its inputs'};
    const tags=[...document.querySelectorAll('[data-loft-label]')].map((e)=>e.textContent);
    if(!['Profile','Path','Guide'].every((s)=>tags.includes(s)))return {ok:false,detail:'Surface sweep input labels missing'};
    guideSelect.focus();a.pmPick('sketch',guide.id);
    if(a.pm.feature.path!==sweep.path||a.pm.feature.profile!==sweep.profile)return {ok:false,detail:'Guide picking overwrote path or profile'};
    mode.value='orientation';mode.dispatchEvent(new Event('change'));await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    a.cancelPM();await a.rebuild();if(M.findFeature(a.doc,sweep.id).guideMode!=='contact')return {ok:false,detail:'Cancel did not restore the surface guide mode'};
    await a.setDoc(JSON.parse(JSON.stringify(a.doc)));
    await a.enterSketch(M.findFeature(a.doc,guide.id),false);a.sketcher.f.points[1].x=15;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    const measured=await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.body.bodies[0].id}]});
    if(measured.items[0].solid||Math.abs(measured.items[0].area-2000)>0.001)return {ok:false,detail:'Guide edit did not regenerate an open surface'};
    a.editFeature(sweep.id);const input=document.querySelector('[data-sweep-field="guide"]');input.value='';input.dispatchEvent(new Event('change'));await a.okPM();
    if(a.result.errors.size||M.findFeature(a.doc,sweep.id).guide)return {ok:false,detail:'Removing the surface guide failed'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'selection, cancel, serialization, editing and clearing'})};
  },

  async 'sweep-path-guide'() {
    const {run,fixture}=await import('/tests/sweep-guide-cases.js');
    const native=await run({threads:threadsPerKernel()});
    if(!native.ok)return {ok:false,detail:JSON.stringify(native)};
    const a=window.app,{doc,sweep,guide}=fixture();
    await a.newDocument?.();closeModals();await a.setDoc(doc);a.editFeature(sweep.id);await a.rebuild();
    const tags=[...document.querySelectorAll('[data-loft-label]')].map((e)=>e.textContent);
    if(!['Profile','Path','Guide'].every((name)=>tags.includes(name)))return {ok:false,detail:'Sweep input labels are missing from the view'};
    const selector=document.querySelector('[data-sweep-field="guide"]');
    const mode=document.querySelector('[data-sweep-field="guideMode"]');
    if(!selector||selector.value!==guide.id||!mode||mode.value!=='contact')return {ok:false,detail:'Guide panel did not restore the selected guide and mode'};
    if([...selector.options].some((o)=>o.value===sweep.path||o.value===sweep.profile))return {ok:false,detail:'Guide selector offers the profile or path'};
    if(!M.referencesOf(a.doc,M.findFeature(a.doc,sweep.id)).has(guide.id)||!M.sketchesUsedBy(sweep).includes(guide.id))return {ok:false,detail:'Guide dependency is missing'};
    selector.focus();a.pmPick('sketch',guide.id);
    if(a.pm.feature.path!==sweep.path||a.pm.feature.profile!==sweep.profile||a.pm.feature.guide!==guide.id)return {ok:false,detail:'Tree guide selection replaced another sweep input'};
    mode.value='orientation';mode.dispatchEvent(new Event('change'));await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:JSON.stringify([...a.result.errors])};
    a.cancelPM();await a.rebuild();
    if(M.findFeature(a.doc,sweep.id).guideMode!=='contact')return {ok:false,detail:'Cancel failed to restore the guide mode'};
    const saved=JSON.parse(JSON.stringify(a.doc));await a.setDoc(saved);
    await a.enterSketch(M.findFeature(a.doc,guide.id),false);
    a.sketcher.f.points[1].x=15;a.sketcher.changed();a.exitSketch(true);await a.rebuild();
    if(a.result.errors.size)return {ok:false,detail:'Guide edit failed: '+JSON.stringify([...a.result.errors])};
    const body=a.result.body.bodies[0],measured=await a.kernel.request('measure',{refs:[{kind:'body',id:body.id}]});
    const expected=Math.PI*100*(25+75+225)/3;
    if(Math.abs(measured.items[0].volume-expected)/expected>2e-5)return {ok:false,detail:'Guide edit did not regenerate the section size'};
    a.editFeature(sweep.id);document.querySelector('[data-sweep-field="guide"]').value='';document.querySelector('[data-sweep-field="guide"]').dispatchEvent(new Event('change'));
    await a.okPM();
    if(M.findFeature(a.doc,sweep.id).guide||a.result.errors.size)return {ok:false,detail:'Clearing the guide failed to restore the ordinary sweep'};
    return {ok:true,detail:JSON.stringify({cases:native.results,health:native.health,ui:'selection, cancel, serialization, guide editing and clearing'})};
  },

  async 'loft-guide-edit-regeneration'() {
    const {run}=await import('/tests/loft-edit-cases.js');
    const r=await run();
    return {ok:r.ok,detail:JSON.stringify({results:r.results,health:r.health})};
  },

  async 'loft-g2-difficult-guides'() {
    const {run}=await import('/tests/loft-g2-cases.js');
    const r=await run({threads:threadsPerKernel(),requireLifetime:true});
    return {ok:r.ok,detail:JSON.stringify(r)};
  },

  async 'loft-guide-accuracy'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const square = (d, plane) => { const s = M.createFeature(d, 'sketch', { plane }); const P = [[-20, -20], [20, -20], [20, 20], [-20, 20]]; Object.assign(s, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] }); d.features.push(s); return s.id; };
      const R = (25 * 25 + 12 * 12) / 24, c = R - 12;
      const d = M.newDoc();
      const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 100 }); d.features.push(pl);
      const a = square(d, { ref: 'top' }), b = square(d, { ref: pl.id });
      const gs = M.createFeature(d, 'sketch', { plane: { ref: 'front' } });
      Object.assign(gs, { points: [{ id: 'q0', x: 20, y: 0 }, { id: 'q1', x: 20, y: 50 }, { id: 'q2', x: 20, y: 100 }, { id: 'o1', x: 20 - c, y: 25 }, { id: 'o2', x: 20 + c, y: 75 }],
        curves: [{ id: 'a1', type: 'arc', c: 'o1', p1: 'q0', p2: 'q1', construction: false }, { id: 'a2', type: 'arc', c: 'o2', p1: 'q2', p2: 'q1', construction: false }], constraints: [] });
      d.features.push(gs, M.createFeature(d, 'loft', { profiles: [a, b], guides: [gs.id] }));
      const r = await k.rebuild(d, null, null);
      if (r.errors.length) return { ok: false, detail: JSON.stringify(r.errors) };
      const V = r.body.vertices, T = r.body.triangles, P3 = (i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]];
      const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      // (a point's distance to a triangle: the nearest point of it)
      const near = (p, A, B, C) => {
        const ab = sub(B, A), ac = sub(C, A), ap = sub(p, A), d1 = dot(ab, ap), d2 = dot(ac, ap);
        if (d1 <= 0 && d2 <= 0) return A;
        const bp = sub(p, B), d3 = dot(ab, bp), d4 = dot(ac, bp);
        if (d3 >= 0 && d4 <= d3) return B;
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [A[0] + ab[0] * v, A[1] + ab[1] * v, A[2] + ab[2] * v]; }
        const cp = sub(p, C), d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) return C;
        const vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [A[0] + ac[0] * w, A[1] + ac[1] * w, A[2] + ac[2] * w]; }
        const va = d3 * d6 - d5 * d4;
        if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [B[0] + (C[0] - B[0]) * w, B[1] + (C[1] - B[1]) * w, B[2] + (C[2] - B[2]) * w]; }
        const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
        return [A[0] + ab[0] * v + ac[0] * w, A[1] + ab[1] * v + ac[1] * w, A[2] + ab[2] * v + ac[2] * w];
      };
      let worst = 0, worstCAD = 0;
      for (let y = 1; y < 100; y++) {
        const p = [y <= 50 ? 20 - c + Math.sqrt(R * R - (y - 25) ** 2) : 20 + c - Math.sqrt(R * R - (y - 75) ** 2), y, 0];
        let best = Infinity;
        for (let q = 0; q < T.length; q += 3) best = Math.min(best, Math.hypot(...sub(near(p, P3(T[q]), P3(T[q + 1]), P3(T[q + 2])), p)));
        worst = Math.max(worst, best);
        const measured = await k.request('measure', { refs: [{ kind: 'point', p }, { kind: 'face', p }] });
        if (!Number.isFinite(measured.distance)) return { ok: false, detail: 'Could not measure an analytic guide point against the BRep surface' };
        worstCAD = Math.max(worstCAD, measured.distance);
      }
      if (worst >= 0.15 || worstCAD >= 0.01) return { ok: false, detail: `Guide deviation: CAD ${worstCAD}, mesh ${worst}` };
      const scaleChecks = [];
      for (const scale of [0.1, 10]) {
        const scaled = JSON.parse(JSON.stringify(d));
        for (const f of scaled.features) {
          for (const p of f.points || []) { p.x *= scale; p.y *= scale; }
          if (f.type === 'plane') f.offset *= scale;
        }
        // Reverse source edge order without changing the actual arcs.
        scaled.features.find((f) => f.id === gs.id).curves.reverse();
        const built = await k.rebuild(scaled, null, null);
        if (built.errors.length) {
          // A difficult large model may exhaust bounded refinement. It must reject the fit explicitly,
          // rather than return a successful loft which misses its guide beyond the requested tolerance.
          if (scale === 10 && built.errors.length === 1 && built.errors[0][1].includes('could not be followed within 0.01 mm')) {
            scaleChecks.push('10×: out-of-tolerance fit explicitly rejected'); continue;
          }
          return { ok: false, detail: `Scale ${scale}: ${JSON.stringify(built.errors)}` };
        }
        let deviation = 0;
        for (let j = 0; j < 51; j++) {
          const y = (j + 0.37) * 100 / 51;
          const p = [(y <= 50 ? 20 - c + Math.sqrt(R * R - (y - 25) ** 2) : 20 + c - Math.sqrt(R * R - (y - 75) ** 2)) * scale, y * scale, 0];
          const m = await k.request('measure', { refs: [{ kind: 'point', p }, { kind: 'face', p }] });
          if (!Number.isFinite(m.distance)) return { ok: false, detail: `Scale ${scale}: CAD measurement unavailable` };
          deviation = Math.max(deviation, m.distance);
        }
        if (deviation >= 0.01) return { ok: false, detail: `Scale ${scale}: deviation ${deviation} exceeded 0.01 mm` };
        scaleChecks.push(`${scale}×: ${deviation.toFixed(6)} mm`);
      }
      // A guide displaced 0.02 mm from both sections used to pass the size-dependent contact test.
      const missed = JSON.parse(JSON.stringify(d));
      for (const p of missed.features.find((f) => f.id === gs.id).points) p.x += 0.02;
      const bad = await k.rebuild(missed, null, null);
      if (!bad.errors.some(([, message]) => message.includes("doesn't touch"))) return { ok: false, detail: 'A guide with a CAD gap was silently accepted' };
      // Independently evaluate a cubic Bezier guide instead of relying only on circular-arc test cases.
      const S = await import('/js/sketchmodel.js'), splineDoc = JSON.parse(JSON.stringify(d));
      const source = splineDoc.features.find((f) => f.id === gs.id); source.points = []; source.curves = [];
      S.addCtrlSpline(source, [[20, 0], [30, 100 / 3], [10, 200 / 3], [20, 100]].map(([x, y]) => S.addPoint(source, x, y)), 3);
      const splineBuilt = await k.rebuild(splineDoc, null, null);
      if (splineBuilt.errors.length) return { ok: false, detail: `Bezier guide: ${JSON.stringify(splineBuilt.errors)}` };
      let splineDeviation = 0;
      for (let j = 0; j < 51; j++) {
        const t = (j + 0.37) / 51, u = 1 - t;
        const p = [20 * u ** 3 + 90 * u * u * t + 30 * u * t * t + 20 * t ** 3, 100 * t, 0];
        const m = await k.request('measure', { refs: [{ kind: 'point', p }, { kind: 'face', p }] });
        if (!Number.isFinite(m.distance)) return { ok: false, detail: 'Bezier guide measurement unavailable' };
        splineDeviation = Math.max(splineDeviation, m.distance);
      }
      if (splineDeviation >= 0.01) return { ok: false, detail: `Bezier guide deviates by ${splineDeviation} mm` };
      return { ok: true, detail: `99 analytic S-guide samples: maximum CAD deviation ${worstCAD.toFixed(6)} mm (mesh ${worst.toFixed(6)} mm); ${scaleChecks.join('; ')}; Bezier ${splineDeviation.toFixed(6)} mm; reversed edge order and a nonintersecting guide checked` };
    } finally { k.dispose(); }
  },

  // Lofted Surface: a closed sketch profile is closed whatever its curves (a closed spline lofted to a circle); open and
  // closed profiles together: the message names the closed one and the open one, with how far apart its ends are
  async 'surface-loft-closed-check'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const run = async (shapeA) => {
        const d = M.newDoc();
        const pl = M.createFeature(d, 'plane', { refs: [{ kind: 'plane', id: 'top' }], offset: 50 }); d.features.push(pl);
        const a = M.createFeature(d, 'sketch', { plane: { ref: 'top' }, name: 'Outline' });
        if (shapeA === 'spline') Object.assign(a, { points: [[20, 0], [0, 25], [-20, 0], [0, -25]].map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: [{ id: 's', type: 'spline', pts: ['p0', 'p1', 'p2', 'p3'], closed: true, construction: false }], constraints: [] });
        else Object.assign(a, { points: [{ id: 'p0', x: -20, y: 0 }, { id: 'p1', x: 0, y: 25 }, { id: 'p2', x: 20, y: 0 }], curves: [{ id: 'l0', type: 'line', p1: 'p0', p2: 'p1', construction: false }, { id: 'l1', type: 'line', p1: 'p1', p2: 'p2', construction: false }], constraints: [] });
        const b = M.createFeature(d, 'sketch', { plane: { ref: pl.id }, name: 'Ring' });
        Object.assign(b, { points: [], curves: [{ id: 'c', type: 'circle', c: 'O', r: 18, construction: false }], constraints: [] });
        d.features.push(a, b, M.createFeature(d, 'surfLoft', { profiles: [a.id, b.id] }));
        const r = await k.rebuild(d, null, null);
        return { bodies: r.body?.bodies?.length || 0, errors: r.errors.map((e) => e[1]).join(' ') };
      };
      const closed = await run('spline'), mixed = await run('open');
      const ok = closed.bodies === 1 && !closed.errors && /Ring is closed but Outline is open \(its ends are 40\.00 mm apart\)/.test(mixed.errors);
      return { ok, detail: `closed spline to a circle: ${closed.bodies} surface${closed.errors ? ' ' + closed.errors : ''}; open with closed: "${mixed.errors}"` };
    } finally { k.dispose(); }
  },

  // Patterns of more than one feature, of faces and of bodies: a 100 × 60 × 10 block with hole A (Ø10) and hole B (Ø8);
  // a Linear Pattern (2 along X, 12 apart) of hole A with hole B as a further feature copies both; of hole B's wall
  // picked as a face, hole B (the feature that made it); of a separate pin body, the pin copied whole as a new body
  async 'pattern-sources'() {
    const { KernelClient } = await import('/js/kernelclient.js'), k = new KernelClient({ threads: threadsPerKernel() });
    try {
      const sketch = (d, curves, points) => { const s = M.createFeature(d, 'sketch', { plane: { ref: 'top' } }); Object.assign(s, { points, curves, constraints: [] }); d.features.push(s); return s.id; };
      const circle = (d, x, r) => sketch(d, [{ id: 'c', type: 'circle', c: 'o', r, construction: false }], [{ id: 'o', x, y: 0 }]);
      const base = () => {
        const d = M.newDoc();
        const P = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
        const s0 = sketch(d, P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), P.map(([x, y], i) => ({ id: 'p' + i, x, y })));
        d.features.push(M.createFeature(d, 'extrude', { sketch: s0, depth: 10 }));
        const A = M.createFeature(d, 'extrude', { sketch: circle(d, -30, 5), op: 'cut', end: 'through2', depth: 10 });
        const B = M.createFeature(d, 'extrude', { sketch: circle(d, 30, 4), op: 'cut', end: 'through2', depth: 10 });
        d.features.push(A, B);
        return { d, A, B };
      };
      const vol = async (r) => { let v = 0; for (const b of r.body.bodies) v += ((await k.request('measure', { refs: [{ kind: 'body', id: b.id }] })).items?.[0] || {}).volume || 0; return v; };
      const pat = (d, props) => { const f = M.createFeature(d, 'lpattern', { dir1: 'x', dist1: 12, count1: 2, ...props }); d.features.push(f); return f; };
      const block = 100 * 60 * 10, hA = Math.PI * 25 * 10, hB = Math.PI * 16 * 10;
      // 1. hole A and, as a further feature, hole B
      let { d, A, B } = base();
      let f = pat(d, { feature: A.id, features: [B.id] });
      let r = await k.rebuild(d, null, null);
      const v1 = await vol(r), n1 = r.notes?.[f.id];
      // 2. hole B's wall picked as a face (no feature chosen)
      ({ d, A, B } = base());
      pat(d, { feature: null, faces: [{ p: [34, 5, 0] }] });
      r = await k.rebuild(d, null, null);
      const v2 = await vol(r), e2 = r.errors;
      // 3. a separate pin (Ø6, 20 high) copied whole
      ({ d } = base());
      const pin = M.createFeature(d, 'extrude', { sketch: circle(d, 0, 3), depth: 20, merge: false });
      d.features.push(pin);
      r = await k.rebuild(d, null, null);
      const pinBody = r.body.bodies.find((b) => String(b.id).startsWith(pin.id))?.id;
      pat(d, { feature: null, bodies: [pinBody] });
      r = await k.rebuild(d, null, null);
      const n3 = r.body.bodies.length, v3 = await vol(r);
      const near = (v, w) => Math.abs(v - w) < 1e-3 * w;
      const ok = near(v1, block - 2 * hA - 2 * hB) && n1 === '2 features patterned' && !e2.length && near(v2, block - hA - 2 * hB)
        && n3 === 3 && near(v3, block - hA - hB + 2 * Math.PI * 9 * 20);
      return { ok, detail: `two features: ${v1.toFixed(1)} mm³ (${n1}); a face's feature: ${v2.toFixed(1)} mm³${e2.length ? ' ' + JSON.stringify(e2) : ''}; a body: ${n3} bodies, ${v3.toFixed(1)} mm³` };
    } finally { k.dispose(); }
  },

  async 'no-browser-menu'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); else { a.newDocument(); closeModals(); } }
    const right = (target) => {
      const r = target.getBoundingClientRect();
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + Math.min(5, r.width / 2), clientY: r.top + Math.min(5, r.height / 2) });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const kept = { tree: right(document.getElementById('tree')), status: right(document.getElementById('statusbar')), view: right(a.viewport.canvas) };
    const field = document.createElement('input');
    document.body.appendChild(field);
    const fieldFree = !right(field);
    field.remove();
    a.ui.closeContext?.();
    const node = document.querySelector('#tree .tn[data-id]') || document.querySelector('#tree .tn');
    const opened = node ? (right(node), !document.getElementById('ctxmenu').hidden) : null;
    a.ui.closeContext?.();
    const ok = Object.values(kept).every(Boolean) && fieldFree && opened !== false;
    return ok ? { ok: true, detail: `kept from the browser: ${Object.keys(kept).join(', ')}; a text field keeps its menu; the tree's own menu opens${opened === null ? ' (no tree item)' : ''}` }
      : { ok: false, detail: `kept ${JSON.stringify(kept)}, field free ${fieldFree}, tree menu ${opened}` };
  },

  // the view's mouse buttons: Shift + right-drag pans, middle-drag turns, a plain right-drag changes nothing
  async 'view-mouse-buttons'() {
    const a = window.app;
    if (a.mode === 'drawing') { const i = a.tabs.findIndex((t) => t.kind !== 'drawing'); if (i >= 0) await a.activateTab(i); }
    const { vp, fire, R } = viewEvents();
    const st = () => JSON.stringify([vp.controls.target.toArray().map((v) => +v.toFixed(4)), vp.camera.quaternion.toArray().map((v) => +v.toFixed(5))]);
    const drag = async (button, mods = {}) => {
      const b = { button, buttons: button === 2 ? 2 : 4, ...mods }, x = R.left + R.width / 2, y = R.top + R.height / 2;
      fire('pointerdown', x, y, b);
      for (let i = 1; i <= 6; i++) { fire('pointermove', x + i * 10, y + i * 5, b); await wait(16); }
      fire('pointerup', x + 60, y + 30, { ...b, buttons: 0 }); await wait(80);
    };
    const s0 = st(); await drag(2, { shiftKey: true }); const s1 = st();
    await drag(2); const s2 = st();
    await drag(1); const s3 = st();
    const [t0, q0] = JSON.parse(s0), [t1, q1] = JSON.parse(s1), [, q3] = JSON.parse(s3);
    const pans = JSON.stringify(t0) !== JSON.stringify(t1) && JSON.stringify(q0) === JSON.stringify(q1);
    const still = s1 === s2, turns = JSON.stringify(q3) !== JSON.stringify(q1);
    a.ui.closeContext?.();
    return pans && still && turns ? { ok: true, detail: 'pan / no-op / rotate' } : { ok: false, detail: `pan ${pans}, plain right-drag unchanged ${still}, middle rotates ${turns}` };
  },



  // a big STEP import's bodies meshed in the pool's free kernels too (kernel.worker.js meshHelped): 12 copies of the
  // test tray in one file; a part kernel reading it from the store shares the meshing out, and its mesh is exactly
  // the one a kernel makes alone (every vertex, triangle, face and edge, and the faces' surfaces)
  async 'import-mesh-helpers'() {
    const a = window.app, was = window.RAZORCAD_WEB, { KernelClient } = await import('/js/kernelclient.js');
    const tray = JSON.parse(await (await fetch('/tests/parts/sheet-metal-tray.rcad')).text());
    const kernels = [];
    try {
      window.RAZORCAD_WEB = { ...(was || {}), kernel: 'test-' + Math.random().toString(36).slice(2) };
      const r0 = await a.kernel.request('rebuild', { doc: JSON.stringify(tray) });
      const id = r0.body?.bodies?.[0]?.id;
      if (!id) throw new Error('the tray: no body');
      const many = JSON.parse(JSON.stringify(tray));
      many.features.push(M.createFeature(many, 'moveBody', { bodies: [id], copy: true, copies: 11, dx: 400 }));
      const r1 = await a.kernel.request('rebuild', { doc: JSON.stringify(many) });
      if (r1.body?.bodies?.length !== 12) throw new Error(`12 trays: ${r1.body?.bodies?.length} bodies (${JSON.stringify(r1.errors)})`);
      let step = new TextDecoder().decode(await a.kernel.request('export', { format: 'step' }));
      if (step.length < 2e6) step = step.replace('ISO-10303-21;', 'ISO-10303-21;\n/* ' + 'RazorCAD test padding\n'.repeat(100000) + ' */');
      const d = M.newDoc(); d.name = 'Many trays';
      d.features.push(M.createFeature(d, 'import', { format: 'step', fileName: 'trays.step', data: step }));
      const build = async (helped, meshHelp = null) => {
        const k = new KernelClient({ threads: threadsPerKernel() }); kernels.push(k); await k.ready;
        if (helped) a.wireKernel(k);
        let stored = false; k.onStored = () => { stored = true; };
        const t0 = performance.now();
        const r = await k.request('rebuild', { doc: JSON.stringify(d), meshHelp });
        return { r, ms: Math.round(performance.now() - t0), stored: () => stored };
      };
      // (read from the file and kept; then read from the store, by a kernel alone and by one with helpers)
      const b0 = await build(false);
      for (let i = 0; i < 200 && !b0.stored(); i++) await wait(100);
      if (!b0.stored()) return { ok: false, detail: 'the import was not kept' };
      // (helpers made to help, whatever the times)
      const alone = await build(false), helped = await build(true, 'always');
      const A = alone.r.body, H = helped.r.body, bad = [];
      if (!A || !H) return { ok: false, detail: 'no mesh' };
      const n = helped.r.timing.meshHelpers;
      if (!(n > 0)) bad.push(`no kernel helped (${n})`);
      const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
      if (!same(A.vertices, H.vertices)) bad.push(`vertices ${A.vertices.length} / ${H.vertices.length}`);
      if (!same(A.normals, H.normals)) bad.push('normals differ');
      if (!same(A.triangles, H.triangles)) bad.push(`triangles ${A.triangles.length} / ${H.triangles.length}`);
      const fg = (b) => JSON.stringify(b.faceGroups.map((g) => [g.start, g.count, g.surf ?? null, g.look ?? null]));
      if (fg(A) !== fg(H)) bad.push(`faces ${A.faceGroups.length} / ${H.faceGroups.length}`);
      if (JSON.stringify(A.edges) !== JSON.stringify(H.edges)) bad.push(`edges ${A.edges.length} / ${H.edges.length}`);
      // (meshKey names the kernel that meshed a body: not part of its mesh)
      const bodiesOf = (b) => JSON.stringify(b.bodies.map(({ meshKey, ...x }) => x));
      if (bodiesOf(A) !== bodiesOf(H)) bad.push('bodies differ');
      const detail = `${(step.length / 1e6).toFixed(1)} MB STEP, 12 bodies, ${A.faceGroups.length} faces: meshed in ${n + 1} kernels, the same mesh (${A.triangles.length / 3} triangles, ${A.edges.length} edges); mesh ${alone.r.timing.mesh} ms alone, ${helped.r.timing.mesh} ms helped`;
      return !bad.length ? { ok: true, detail } : { ok: false, detail: bad.join('; ') + ' — ' + detail };
    } finally {
      kernels.forEach((k) => k.dispose());
      if (was === undefined) delete window.RAZORCAD_WEB; else window.RAZORCAD_WEB = was;
    }
  },

  // (convertSheetVariants: the corner variants, and the hem and two bodies, each in a test of its own)
  'convert-sheet-variants'() { return convertSheetVariants('corners'); },
  'convert-sheet-others'() { return convertSheetVariants('others'); },

  // (importStore: a STEP, and an STL, each in a test of its own)
  'import-store-step'() { return importStore('STEP'); },
  'import-store-stl'() { return importStore('STL'); },

  // Section View from a face, and its arrow: with a flat face selected it starts on that face's plane (offset 0);
  // dragging the arrow moves the cut along the normal (the offset box follows, the view does not turn); clicking
  // another flat face moves the section onto it; OK keeps the cut and takes the arrow away
  async 'section-from-face'() {
    const a = window.app;
    const text = await (await fetch('/tests/parts/plate-features.rcad')).text();
    await a.openFromFile({ content: text, name: 'Section test.rcad', path: null });
    for (let i = 0; i < 80 && !a.result?.bodies?.length; i++) await wait(100);
    const { vp, fire, R, toScreen } = viewEvents();
    const faceWith = (k) => { for (let i = 0; i < 1000; i++) { const f = vp.faceInfo(i); if (!f) return null; if (f.planar && f.normal.getComponent(k) > 0.99) return f; } return null; };
    try {
      const side = faceWith(0);
      a.selection = { kind: 'face', face: side };
      a.startSection();
      const s = a.sectionState;
      let started = a.pm?.kind === 'section' && s.plane === 'custom' && s.custom.n.x > 0.999 && Math.abs(vp.section.constant - side.d) < 1e-6 && !!vp._secArrow;
      // (a rebuild with the panel open: its edge highlights once read the panel's feature, which it has none of)
      try { await a.refresh(); } catch (e) { started = false; console.error('rebuild with Section View open: ' + e.message); }
      // drag the arrow 150 px back into the part, seen from the front
      vp.setStandardView('front', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld(); vp._secArrow.place();
      const n = a.sectionFrame().n, wpp = vp.worldPerPixel(), g = vp._secArrow.group;
      const [x, y] = toScreen(g.position.clone().addScaledVector(n, 40 * wpp)), [tx, ty] = toScreen(g.position.clone().addScaledVector(n, 100 * wpp));
      const L = Math.hypot(tx - x, ty - y), u = [(tx - x) / L, (ty - y) / L];
      const q0 = vp.camera.quaternion.clone(), b = { button: 0, buttons: 1 };
      fire('pointerdown', x, y, b);
      for (let k = 1; k <= 10; k++) { fire('pointermove', x - u[0] * 15 * k, y - u[1] * 15 * k, b); await wait(5); }
      fire('pointerup', x - u[0] * 150, y - u[1] * 150, { ...b, buttons: 0 }); await wait(50);
      const step = 10 ** Math.ceil(Math.log10(wpp)), want = -150 * wpp;
      const field = document.querySelector('#pm .sec-offset input')?.value;
      const dragOff = s.offset;
      const dragged = Math.abs(s.offset - want) <= step && Math.abs(vp.section.constant - (side.d + s.offset)) < 1e-6 && q0.angleTo(vp.camera.quaternion) < 1e-9 && Number(field) === s.offset;
      // seen end on (looking along the arrow, from the side it points to): 100 px up the screen moves it toward the viewer
      vp.setStandardView('right', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld(); vp._secArrow.place();
      const [ex, ey] = toScreen(g.position), wpp2 = vp.worldPerPixel(), step2 = 10 ** Math.ceil(Math.log10(wpp2)), off1 = s.offset;
      fire('pointerdown', ex, ey, b);
      for (let k = 1; k <= 10; k++) { fire('pointermove', ex, ey - 10 * k, b); await wait(5); }
      fire('pointerup', ex, ey - 100, { ...b, buttons: 0 }); await wait(50);
      const endOn = Math.abs(s.offset - off1 - 100 * wpp2) <= step2;
      // click the top face: the section moves onto it
      vp.setStandardView('iso', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld();
      let at = null;
      for (let fx = 0.2; fx < 0.8 && !at; fx += 0.02) for (let fy = 0.2; fy < 0.8 && !at; fy += 0.02) {
        const e = { clientX: R.left + R.width * fx, clientY: R.top + R.height * fy }, p = a.pickAt(e);
        if (p?.kind === 'face' && vp.faceInfo(p.hit.face).normal.y > 0.99 && !vp.sectionArrowAt(e)) at = [e.clientX, e.clientY, vp.faceInfo(p.hit.face).d];
      }
      if (at) { fire('pointerdown', at[0], at[1], b); fire('pointerup', at[0], at[1], { ...b, buttons: 0 }); await wait(50); }
      const moved = !!at && s.custom.n.y > 0.999 && s.offset === 0 && Math.abs(vp.section.constant - at[2]) < 1e-6;
      await a.okPM();
      const kept = !a.pm && !!vp.section && !vp._secArrow;
      const ok = started && dragged && endOn && moved && kept;
      return ok ? { ok: true, detail: `started on the side face (x = ${side.d}); arrow dragged 150 px: offset ${dragOff} mm (${want.toFixed(2)} by the drag), the view unchanged; end on, up the screen moves it toward the viewer; clicked the top face: cut at y = ${at[2]}; OK: cut kept, arrow gone` }
        : { ok: false, detail: `started ${started}, dragged ${dragged} (offset ${dragOff}, want ${want.toFixed(2)}, field ${field}), end on ${endOn} (${s.offset}), moved ${moved}, kept ${kept}` };
    } finally {
      a.clearSection();
      a.dirty = false;
      await a.closeTab(a.tabIndex);
    }
  },

  // Section View with two planes (a quarter cut): Section 1 on the front plane and Section 2 on the right plane, both
  // at 0: only what both cut away is gone (a point in front of both), what only one cuts away is still there; both
  // capped; nothing cut away picked; the arrow moves the section last changed (Section 2) only; unticked, one plane
  async 'section-planes'() {
    const a = window.app;
    const text = await (await fetch('/tests/parts/plate-features.rcad')).text();
    await a.openFromFile({ content: text, name: 'Quarter test.rcad', path: null });
    for (let i = 0; i < 80 && !a.result?.bodies?.length; i++) await wait(100);
    const { vp, fire, R, toScreen } = viewEvents();
    try {
      a.selection = null;
      a.startSection();
      const s = a.sectionState;
      Object.assign(s, { plane: 'front', offset: 0, flip: false });
      Object.assign(s.more[0], { on: true, plane: 'right', offset: 0, flip: false });
      s.active = 1;
      a.applySection(); a.ui.renderPM();
      const two = vp.sectionPlanes().length === 2 && vp.bodyMat.clipIntersection === true && vp.capGroup?.children.length >= 6;
      // (front plane: z, right plane: x; the plate lies in x, z)
      const V3 = vp.camera.position.constructor;
      const both = !vp._sectionKeeps(new V3(30, 6, 20)), onlyOne = vp._sectionKeeps(new V3(30, 6, -20)) && vp._sectionKeeps(new V3(-30, 6, 20));
      let picks = 0, cutAway = 0;
      vp.setStandardView('iso', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld();
      for (let fx = 0.1; fx < 0.95; fx += 0.05) for (let fy = 0.1; fy < 0.95; fy += 0.05) {
        const h = vp.pickBody({ clientX: R.left + R.width * fx, clientY: R.top + R.height * fy });
        if (h) { picks++; if (!vp._sectionKeeps(h.point)) cutAway++; }
      }
      // the arrow: on Section 2's plane; dragged, it moves Section 2 only
      vp.setStandardView('top', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld(); vp._secArrow.place();
      const g = vp._secArrow.group, n = a.sectionFrame(s.more[0]).n, wpp = vp.worldPerPixel();
      const onRight = Math.abs(g.position.x) < 1e-6;
      const [x, y] = toScreen(g.position.clone().addScaledVector(n, 40 * wpp)), [tx, ty] = toScreen(g.position.clone().addScaledVector(n, 100 * wpp));
      const L = Math.hypot(tx - x, ty - y), u = [(tx - x) / L, (ty - y) / L], b = { button: 0, buttons: 1 };
      fire('pointerdown', x, y, b);
      for (let k = 1; k <= 10; k++) { fire('pointermove', x - u[0] * 10 * k, y - u[1] * 10 * k, b); await wait(5); }
      fire('pointerup', x - u[0] * 100, y - u[1] * 100, { ...b, buttons: 0 }); await wait(50);
      const moved = s.more[0].offset < -1 && s.offset === 0;
      const field = document.querySelector('#pm .sec-group[data-sec="1"] .sec-offset input')?.value;
      // unticked: one plane again
      s.more[0].on = false; a.applySection();
      const one = vp.sectionPlanes().length === 1 && vp.bodyMat.clipIntersection === false;
      const ok = two && both && onlyOne && picks > 0 && !cutAway && onRight && moved && Number(field) === s.more[0].offset && one;
      return ok ? { ok: true, detail: `two planes: only what both cut away gone, both capped; ${picks} picks, none cut away; the arrow moved Section 2 to ${s.more[0].offset} mm (Section 1 stayed at 0); unticked: one plane` }
        : { ok: false, detail: `two ${two} (caps ${vp.capGroup?.children.length}), both cut ${both}, one cut kept ${onlyOne}, picks ${picks} (cut away ${cutAway}), arrow on Section 2 ${onRight}, moved ${moved} (${s.more[0].offset}, ${s.offset}, field ${field}), one plane ${one}` };
    } finally {
      const s = a.sectionState;
      s.more.forEach((q) => { q.on = false; q.offset = 0; }); s.active = 0;
      if (a.pm?.kind === 'section') a.cancelPM();
      if (vp.section) a.clearSection();
      a.dirty = false;
      await a.closeTab(a.tabIndex);
    }
  },

  // a section view saved with the part: saved with the cut on (two planes, one picked from a face), the file opens
  // with the same cut; the model's key leaves it out; a tab keeps its own cut (another part's tab has none, and
  // coming back puts it on again); an assembly saved with a cut opens with it too
  async 'section-saved'() {
    const a = window.app, { platform } = await import('/js/platform.js'), keep = platform.saveText, THREE = await import('three');
    const text = await (await fetch('/tests/parts/plate-features.rcad')).text();
    let saved = null;
    platform.saveText = async (name, t) => { saved = t; return null; };
    const opened = [];
    try {
      await a.openFromFile({ content: text, name: 'Section saved.rcad', path: null });
      opened.push(a.tabIndex);
      for (let i = 0; i < 80 && !a.result?.bodies?.length; i++) await wait(100);
      a.selection = null;
      a.startSection();
      const s = a.sectionState;
      Object.assign(s, { plane: 'custom', custom: { o: new THREE.Vector3(1, 2, 3), n: new THREE.Vector3(0, 0, 1), name: 'Selected face' }, offset: 4.5, flip: true });
      Object.assign(s.more[0], { on: true, plane: 'right', offset: -7, flip: false });
      a.applySection(); a.okPM();
      await a.saveFile();
      const file = saved && JSON.parse(saved), fs = file?.section;
      const inFile = fs?.plane === 'custom' && fs.offset === 4.5 && fs.flip === true && fs.custom?.o?.join() === '1,2,3' && fs.more?.[0]?.on === true && fs.more[0].offset === -7;
      const { section: _s, ...plain } = M.stripThumbnail(JSON.parse(saved));
      const keySame = (await a.docKey(M.stripThumbnail(file))) === (await a.docKey(plain));
      // opened again (in a tab of its own): the same cut
      a.clearSection();
      await a.openFromFile({ content: saved, name: 'Section saved again.rcad', path: null });
      opened.push(a.tabIndex);
      const r = a.sectionState, vp = a.viewport;
      const back = !!vp.section && vp.sectionPlanes().length === 2 && r.plane === 'custom' && r.custom.o.z === 3 && r.offset === 4.5 && r.flip && r.more[0].on && r.more[0].offset === -7 && a.pm?.kind !== 'section';
      // another part in a tab: no cut there; back to this tab: the cut again
      const here = a.tabIndex;
      a.newDocument(); closeModals();
      opened.push(a.tabIndex);
      const noneThere = !vp.section;
      await a.activateTab(here);
      const tabBack = !!vp.section && vp.sectionPlanes().length === 2 && a.sectionState.offset === 4.5;
      // an assembly saved with a cut
      const ed = a.newAssembly(); await wait(300); closeModals();
      opened.push(a.tabIndex);
      Object.assign(a.sectionState, { plane: 'top', custom: null, offset: 2, flip: false }); a.sectionState.more.forEach((q) => { q.on = false; });
      a.applySection();
      await ed.save();
      const asmFile = saved && JSON.parse(saved);
      const asmSaved = asmFile?.section?.plane === 'top' && asmFile.section.offset === 2;
      a.clearSection();
      a.openAssemblyTab(asmFile, null); await wait(300);
      opened.push(a.tabIndex);
      const asmBack = !!vp.section && a.sectionState.plane === 'top' && a.sectionState.offset === 2;
      const ok = inFile && keySame && back && noneThere && tabBack && asmSaved && asmBack;
      return ok ? { ok: true, detail: `saved with the part (two planes, one from a face at offset 4.5, flipped), opened with the same cut; the model's key the same; another tab has none, back again it has; an assembly saved and opened with its cut` }
        : { ok: false, detail: `in the file ${inFile} (${JSON.stringify(fs)?.slice(0, 160)}), key same ${keySame}, opened with it ${back}, none in another tab ${noneThere}, back in the tab ${tabBack}, assembly saved ${asmSaved}, opened ${asmBack}` };
    } finally {
      platform.saveText = keep;
      const s = a.sectionState;
      s.more.forEach((q) => { q.on = false; q.offset = 0; }); Object.assign(s, { plane: 'front', custom: null, offset: 0, flip: false, active: 0 });
      if (a.pm?.kind === 'section') a.cancelPM();
      if (a.viewport.section) a.clearSection();
      for (const i of opened.sort((x, y) => y - x)) {
        if (!a.tabs[i]) continue;
        if (a.tabs[i].kind === 'drawing') a.tabs[i].drawing.dirty = false; else if (i === a.tabIndex) a.dirty = false; else a.tabs[i].dirty = false;
        await a.closeTab(i);
      }
    }
  },

  // Section View in an assembly: two blocks with a hole, cut on the front plane: the components clipped (faces and
  // edges), a cap for the part, nothing cut away picked; a click on a block's top face moves the cut onto it; OK keeps
  // the cut (the assembly still shown: nothing built into the view), the button opens the panel again, ✗ removes it
  async 'section-assembly'() {
    const a = window.app, vp = a.viewport;
    const part = M.newDoc(); part.name = 'Block';
    const sk = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
    const pts = [[0, 0], [40, 0], [40, 30], [0, 30]];
    Object.assign(sk, { points: pts.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: pts.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
    const hsk = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
    Object.assign(hsk, { points: [{ id: 'q0', x: 20, y: 15 }], curves: [{ id: 'k0', type: 'circle', c: 'q0', r: 6, construction: false }], constraints: [] });
    part.features.push(sk, M.createFeature(part, 'extrude', { sketch: sk.id, depth: 20 + Math.random() }), hsk, M.createFeature(part, 'extrude', { sketch: hsk.id, op: 'cut', end: 'through2' }));
    const asm = { kind: 'assembly', version: 1, name: 'Section test', nextId: 4, parts: [{ id: 'pt1', name: 'Block', path: null, doc: part }], components: [
      { id: 'c1', part: 'pt1', name: 'Block<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false },
      { id: 'c2', part: 'pt1', name: 'Block<2>', config: null, pos: [50, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false }], mates: [], configs: [], explodes: [] };
    await a.openFromFile({ content: JSON.stringify(asm), name: 'Section test.rasm', path: null });
    const ed = a.tabs[a.tabIndex].drawing;
    for (let w = 0; w < 150 && !(ed.parts?.size && [...ed.parts.values()].every((x) => x.mesh)); w++) await wait(100);
    const { fire, R } = viewEvents();
    try {
      ed.toggleSection();
      Object.assign(a.sectionState, { plane: 'front', offset: -15, flip: false });
      a.applySection(); a.ui.renderPM();
      const panel = a.pm?.kind === 'section' && !document.querySelector('#pm').hidden && /Section View/.test(document.querySelector('#pm').innerText);
      const clipped = [...ed.display.mats.values()].every((m) => m.clippingPlanes?.length === 1) && ed.display.edgeMat.clippingPlanes?.length === 1;
      const caps = vp.capGroup?.children.length >= 3;
      // nothing cut away is picked: every hit kept by the cut
      let picks = 0, cutAway = 0;
      for (let fx = 0.1; fx < 0.95; fx += 0.05) for (let fy = 0.1; fy < 0.95; fy += 0.05) {
        const h = ed.display.pick({ clientX: R.left + R.width * fx, clientY: R.top + R.height * fy });
        if (h) { picks++; if (!vp._sectionKeeps(h.point)) cutAway++; }
      }
      // a click on a block's top face (y = the block's height)
      vp.setStandardView('iso', false); vp.zoomToFit(null, false); vp.camera.updateMatrixWorld();
      let at = null;
      for (let fx = 0.15; fx < 0.9 && !at; fx += 0.02) for (let fy = 0.15; fy < 0.9 && !at; fy += 0.02) {
        const e = { clientX: R.left + R.width * fx, clientY: R.top + R.height * fy }, r = !vp.sectionArrowAt(e) && ed.entityAt(e, true);
        const w = r?.kind === 'plane' && ed.worldRef(r);
        if (w?.n && w.n[1] > 0.99) at = [e.clientX, e.clientY, w.p[1]];
      }
      if (at) { fire('pointerdown', at[0], at[1], { button: 0, buttons: 1 }); fire('pointerup', at[0], at[1], { button: 0, buttons: 0 }); await wait(60); }
      const moved = !!at && a.sectionState.plane === 'custom' && a.sectionState.custom.n.y > 0.99 && Math.abs(vp.section.constant - at[2]) < 1e-6;
      await a.okPM();
      const kept = !a.pm && !!vp.section && !vp._secArrow && !!vp.asmView && ed.display.batches.size > 0 && a.mode === 'drawing';
      ed.toggleSection();
      const reopened = a.pm?.kind === 'section' && a.sectionState.plane === 'custom' && !!vp._secArrow;
      a.cancelPM();
      const removed = !a.pm && !vp.section && [...ed.display.mats.values()].every((m) => !m.clippingPlanes?.length);
      const ok = panel && clipped && caps && picks > 0 && !cutAway && moved && kept && reopened && removed;
      return ok ? { ok: true, detail: `panel shown; components clipped, capped; ${picks} picks, none cut away; a top face clicked: cut at y = ${at[2].toFixed(2)}; OK kept it, the button opened the panel again, ✗ removed it` }
        : { ok: false, detail: `panel ${panel}, clipped ${clipped}, caps ${caps}, picks ${picks} (cut away ${cutAway}), moved ${moved} (${!!at}), kept ${kept}, reopened ${reopened}, removed ${removed}` };
    } finally {
      if (a.pm?.kind === 'section') a.cancelPM();
      if (vp.section) a.clearSection();
      ed.dirty = false;
      await a.closeTab(a.tabIndex);
    }
  },
  // GitHub issue 34: a section view's cut faces in the colour each part is shown in (its appearance, else its
  // material's), hatched over that by its material (steel: lines in pairs; aluminium: crossed at twice the spacing);
  // a part on its own likewise
  async 'section-caps-part-colours'() {
    const a = window.app, vp = a.viewport;
    const block = (name, material, appearances, x0 = 0) => {
      const part = M.newDoc(); part.name = name; part.material = material; if (appearances) part.appearances = appearances;
      const sk = M.createFeature(part, 'sketch', { plane: { ref: 'top' } });
      const pts = [[x0, 0], [x0 + 40, 0], [x0 + 40, 30], [x0, 30]];
      Object.assign(sk, { points: pts.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: pts.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      part.features.push(sk, M.createFeature(part, 'extrude', { sketch: sk.id, depth: 20 + Math.random() }));
      return part;
    };
    const red = [{ id: 'ap1', name: 'Red', target: 'part', look: { preset: 'color', color: '#cc2222' } }];
    const caps = () => (vp.capGroup?.children || []).filter((o) => o.material?.uniforms?.uBase).map((o) => ({ hex: o.material.uniforms.uBase.value.getHex(), hatch: o.userData.hatch }));
    const asm = { kind: 'assembly', version: 1, name: 'Section colours', nextId: 4, parts: [{ id: 'pt1', name: 'Steel', path: null, doc: block('Steel', 'g350', red) }, { id: 'pt2', name: 'Alu', path: null, doc: block('Alu', 'al6061') }], components: [
      { id: 'c1', part: 'pt1', name: 'Steel<1>', config: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false },
      { id: 'c2', part: 'pt2', name: 'Alu<1>', config: null, pos: [50, 0, 0], rot: [0, 0, 0, 1], fixed: true, hidden: false }], mates: [], configs: [], explodes: [] };
    await a.openFromFile({ content: JSON.stringify(asm), name: 'Section colours.rasm', path: null });
    const ed = a.tabs[a.tabIndex].drawing;
    for (let w = 0; w < 150 && !(ed.parts?.size === 2 && [...ed.parts.values()].every((x) => x.mesh)); w++) await wait(100);
    let inAsm, inPart, partMat;
    try {
      ed.toggleSection();
      Object.assign(a.sectionState, { plane: 'front', offset: -15, flip: false });
      a.applySection(); await a.okPM();
      inAsm = caps();
    } finally {
      if (a.pm?.kind === 'section') a.cancelPM();
      if (vp.section) a.clearSection();
      ed.dirty = false;
      await a.closeTab(a.tabIndex);
    }
    // a part on its own: its appearance's colour, its material's hatching (and the material changed: the hatching too)
    await a.setDoc(block('Steel part', 'stainless', red)); await a.rebuild();
    try {
      a.startSection();
      Object.assign(a.sectionState, { plane: 'front', offset: -15, flip: false });
      a.applySection(); await a.okPM();
      inPart = caps();
      a.doc.material = 'pine'; a.pushBody(); a.applyAppearances();
      partMat = caps();
    } finally {
      if (a.pm?.kind === 'section') a.cancelPM();
      if (vp.section) a.clearSection();
    }
    const has = (list, hex, hatch) => list.some((c) => c.hex === hex && c.hatch === hatch);
    const ok = inAsm.length === 2 && has(inAsm, 0xcc2222, 1) && has(inAsm, 0xd5dbe2, 3) && inPart.length === 1 && has(inPart, 0xcc2222, 1) && has(partMat, 0xcc2222, 5);
    const show = (l) => l.map((c) => `#${c.hex.toString(16).padStart(6, '0')}/${c.hatch}`).join(' ');
    return ok ? { ok: true, detail: `assembly: ${show(inAsm)}; part: ${show(inPart)}, made pine: ${show(partMat)}` }
      : { ok: false, detail: `assembly ${show(inAsm)} (want #cc2222/1 #d5dbe2/3); part ${show(inPart)} (want #cc2222/1); pine ${show(partMat)} (want #cc2222/5)` };
  },

  // Mirror: what it copies (bodies, features, sketches, reference geometry) and the plane it is about, clicked. A plate
  // with two top corners filleted, mirrored about Top: as features (Extrude, Fillet, picked in either order) the copy's
  // corners are rounded and the original's other corners are not (a mirrored fillet used to round them); a mirror of
  // only the fillet, whose edges are not there, fails instead of rounding them. As bodies, a fillet added above the
  // mirror later comes to the copy too; with Merge one body. A mirrored sketch lies on the other side and extrudes the
  // mirrored way; a mirrored plane is the mirror image. Section View: a cylinder cuts through its axis, a plane
  // clicked in the tree cuts from it, and there is no list to choose a plane from.
  async 'mirror-bodies-features-sketches-refs'() {
    const a = window.app, fails = [];
    const settle = async () => { await wait(50); for (let i = 0; i < 400 && a.kernel.pending; i++) await wait(50); await wait(50); };
    const plate = (y0) => {
      const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
      const P = [[-100, y0], [100, y0], [100, 80], [-100, 80]];
      Object.assign(sk, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
      const ex = M.createFeature(doc, 'extrude', { sketch: sk.id, depth: 5 });
      doc.features.push(sk, ex);
      const fl = M.createFeature(doc, 'fillet', { radius: 10, edges: [{ p: [-100, 80, 2.5] }, { p: [100, 80, 2.5] }] });
      doc.features.push(fl);
      return { doc, sk, ex, fl };
    };
    const faces = () => a.result.bodies.filter((b) => b.kind === 'solid').map((b) => b.faceCount).sort();
    const meshBox = () => { const V = a.viewport.mesh.vertices, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < V.length; i++) { min[i % 3] = Math.min(min[i % 3], V[i]); max[i % 3] = Math.max(max[i % 3], V[i]); } return { min, max }; };
    const run = async (doc) => { await a.setDoc(doc); await a.rebuild(); await settle(); };
    // features, the fillet picked first: tree order still
    let t = plate(5);
    t.doc.features.push(M.createFeature(t.doc, 'mirror', { what: 'features', feature: t.fl.id, features: [t.ex.id], plane: 'top' }));
    await run(t.doc);
    if (a.result.errors.length || faces().join() !== '8,8') fails.push(`features: ${faces()} faces (want 8,8) ${a.result.errors.map((e) => e[1])}`);
    // the fillet only: its mirrored edges are not there
    t = plate(5);
    const m0 = M.createFeature(t.doc, 'mirror', { what: 'features', feature: t.fl.id, plane: 'top' });
    t.doc.features.push(m0);
    await run(t.doc);
    if (!a.result.errors.get(m0.id) || faces().join() !== '8') fails.push(`fillet only: error ${a.result.errors.get(m0.id)}, faces ${faces()} (want an error, 8)`);
    // bodies, then a fillet added above the mirror with the rollback bar
    t = plate(5);
    const mb = M.createFeature(t.doc, 'mirror', { what: 'bodies', bodies: [t.ex.id], plane: 'top' });
    t.doc.features.push(mb);
    await run(t.doc);
    a.setRollback(mb.id); await settle();
    M.insertFeature(a.doc, M.createFeature(a.doc, 'fillet', { radius: 6, edges: [{ p: [-100, 5, 2.5] }, { p: [100, 5, 2.5] }] }));
    a.commit(); await a.rebuild(); await settle();
    a.setRollback(null); await settle();
    const names = a.result.bodies.map((b) => b.name);
    if (a.result.errors.length || faces().join() !== '10,10' || names[1] !== `${names[0]} (2)`) fails.push(`bodies + fillet above: ${faces()} faces (want 10,10), names ${names}`);
    // bodies merged (overlapping a little at the plane)
    t = plate(-2);
    t.doc.features.push(M.createFeature(t.doc, 'mirror', { what: 'bodies', bodies: [t.ex.id], merge: true, plane: 'top' }));
    await run(t.doc);
    if (a.result.bodies.length !== 1 || faces().join() !== '10') fails.push(`merged: ${a.result.bodies.length} bodies, ${faces()} faces (want 1 body, 10 faces)`);
    // started with nothing selected: bodies, the plate ticked, the first click the plane (Top clicked in the tree)
    t = plate(5);
    await run(t.doc);
    a.selection = null; a.startFeature('mirror'); await settle();
    const f = a.pm.feature, first = `${f.what} ${f.bodies} ${a.pm.mirrorPlanePick}`;
    a.treePickPlane('top'); await settle();
    const shown = document.querySelector('#pm [data-mirror-plane]')?.textContent;
    await a.okPM(); await settle();
    if (first !== `bodies ${t.ex.id} true` || f.plane !== 'top' || shown !== 'Top Plane' || a.result.bodies.length !== 2) fails.push(`started: ${first}, plane ${f.plane} shown "${shown}", ${a.result.bodies.length} bodies`);
    // a flat face clicked for the plane: the plate's top edge face (y = 80 between the fillets)
    a.selection = null; a.startFeature('mirror'); await settle();
    const g = a.pm.feature, vp = a.viewport;
    let gi = -1;
    for (let i = 0; i < vp.mesh.faceGroups.length; i++) { const fi = vp.faceInfo(i); if (fi.planar && fi.normal.y > 0.99 && fi.center.y > 79) gi = i; }
    if (gi >= 0) {
      const face = vp.faceInfo(gi);
      g.bodies = [t.ex.id]; g.planeFace = { p: face.center.toArray(), n: face.normal.toArray() }; a.pm.mirrorPlanePick = false;
      await a.rebuild(); await settle();
      // (the plate, 5..80, mirrored about its top face: the copy goes up to 155)
      if (a.result.errors.get(g.id) || Math.abs(meshBox().max[1] - 155) > 0.01) fails.push(`about a face: ${a.result.errors.get(g.id) || ''} top at ${meshBox().max[1]} (want 155)`);
    } else fails.push('no top face found to mirror about');
    a.cancelPM(); await settle();
    // sketches: a sketch selected, Mirror, Right; the mirrored sketch extruded
    const doc = M.newDoc(), sk = M.createFeature(doc, 'sketch', { plane: { ref: 'front' } });
    const P = [[20, 0], [60, 0], [60, 30], [20, 30]];
    Object.assign(sk, { points: P.map(([x, y], i) => ({ id: 'p' + i, x, y })), curves: P.map((_, i) => ({ id: 'c' + i, type: 'line', p1: 'p' + i, p2: 'p' + ((i + 1) % 4), construction: false })), constraints: [] });
    const pl = M.createFeature(doc, 'plane', { refs: [{ kind: 'plane', id: 'right' }], offset: 30, referenceDefinition: false });
    doc.features.push(sk, pl);
    await run(doc);
    a.selection = { kind: 'feature', id: sk.id }; a.startFeature('mirror'); await settle();
    const ms = a.pm.feature;
    a.treePickPlane('right'); await settle(); await a.okPM(); await settle();
    const link = a.doc.features.find((x) => x.mirrorOf?.src === sk.id);
    if (!link || link.parent !== ms.id || ms.what !== 'sketches') fails.push(`sketch: ${ms.what}, link ${link?.name} under ${link?.parent}`);
    else {
      const e2 = M.createFeature(a.doc, 'extrude', { sketch: link.id, depth: 4 });
      M.insertFeature(a.doc, e2); a.commit(); await a.rebuild(); await settle();
      const { min: mn, max: mx } = meshBox();
      if (a.result.errors.length || Math.abs(mn[0] + 60) > 0.01 || Math.abs(mx[0] + 20) > 0.01 || Math.abs(mn[2]) > 0.01 || Math.abs(mx[2] - 4) > 0.01) fails.push(`mirrored sketch extruded: ${mn} to ${mx} (want x -60..-20, z 0..4) ${a.result.errors.map((e) => e[1])}`);
    }
    // reference geometry: the plane x = 30 mirrored about Right
    a.selection = null; a.startFeature('mirror'); await settle();
    const mr = a.pm.feature; mr.what = 'refs';
    a.treePickPlane('right'); await settle(); a.treePickFeature(pl.id); await settle(); await a.okPM(); await settle();
    const pLink = a.doc.features.find((x) => x.mirrorOf?.src === pl.id), pf = pLink && a.result.planes.get(pLink.id);
    if (!pf || Math.abs(pf.o.x + 30) > 1e-6 || Math.abs(pf.n.x + 1) > 1e-6) fails.push(`mirrored plane: ${pf ? `o ${pf.o.toArray()} n ${pf.n.toArray()}` : 'none'}`);
    // deleting the sketch mirror takes its mirrored sketch with it
    const ask = window.confirm; window.confirm = () => true; // (its extrusion will show an error: yes)
    try { a.deleteFeature(ms.id); } finally { window.confirm = ask; }
    await settle();
    if (a.doc.features.some((x) => x.mirrorOf?.mirror === ms.id)) fails.push('the mirrored sketch stayed after its mirror was deleted');
    // Section View: a cylinder through its axis, a plane clicked in the tree, no list of planes
    const cd = M.newDoc(), cs = M.createFeature(cd, 'sketch', { plane: { ref: 'top' } });
    Object.assign(cs, { points: [{ id: 'c', x: 30, y: 10 }], curves: [{ id: 'k', type: 'circle', c: 'c', r: 25, construction: false }], constraints: [] });
    const cpl = M.createFeature(cd, 'plane', { refs: [{ kind: 'plane', id: 'front' }], offset: 7, referenceDefinition: false });
    cd.features.push(cs, M.createFeature(cd, 'extrude', { sketch: cs.id, depth: 60 }), cpl);
    await run(cd);
    let cyl = -1;
    for (let i = 0; i < vp.mesh.faceGroups.length; i++) if (!vp.faceInfo(i).planar) cyl = i;
    try {
      const face = vp.faceInfo(cyl);
      a.select({ kind: 'face', face, point: face.center.toArray() });
      a.startSection(); await settle();
      const c = a.sectionState.custom, o = c?.o, n = c?.n;
      // (the axis: x 30, z -10, along y; the plane has it in it)
      if (!c || Math.abs(o.x - 30) > 1e-3 || Math.abs(o.z + 10) > 1e-3 || Math.abs(n.y) > 1e-6) fails.push(`section on the cylinder: o ${o?.toArray()} n ${n?.toArray()}`);
      a.treePickFeature(cpl.id); await settle();
      if (Math.abs(a.sectionState.custom?.o.z - 7) > 1e-6 || document.querySelector('#pm [data-sec-from]')?.textContent !== cpl.name) fails.push(`section from the tree: ${a.sectionState.custom?.name}`);
      if (document.querySelectorAll('#pm .sec-group select').length) fails.push('the section panel still has a list of planes');
    } finally {
      if (a.pm?.kind === 'section') a.cancelPM();
      if (vp.section) a.clearSection();
    }
    return fails.length ? { ok: false, detail: fails.join('; ') } : { ok: true, detail: 'features, bodies (with a fillet added above, merged), sketches and planes mirrored; the plane clicked; sections from a cylinder and the tree' };
  },

  // turning the view about the cursor: zoomed in off the part's centre, a middle-drag started on the part turns
  // about the point under the cursor (it stays there, and a dot shows it while dragging), one started over empty
  // space about that spot at the part's depth; the arrow keys still turn about the part's centre
  // Woodworking: timber in Structural Member by market (the Type list holds what the standard has; your own sizes saved),
  // Timber Section in a sketch (a click, a sized rectangle, one undo step), a hole centred on a board staying centred
  // as the board changes (wider from one side, narrower than where it was, turned at an angle), timber materials
  async 'woodworking-timber'() {
    const a=window.app,S=await import('/js/sketchmodel.js'),{Vector3}=await import('three'),bad=[];
    const settle=async()=>{await wait(180);await until(()=>!a.kernel.pending,60000,20);};
    const keep={prompt:a.ui.promptFields,sizes:a.ui.prefs?.profileSizes,market:a.ui.prefs?.timberMarket};
    a.ui.setTimberMarket('Timber NZ');
    const volume=async()=>(await a.kernel.request('measure',{refs:[{kind:'body',id:a.result.bodies.at(-1).id}]})).items[0].volume;
    const pick=(value)=>[...document.querySelectorAll('#pm select')].find((s)=>[...s.options].some((o)=>o.value===value));
    const choose=async(s,v)=>{s.value=v;s.dispatchEvent(new Event('change'));await settle();};
    const near=(x,y,e=1e-6)=>Math.abs(x-y)<e;
    try {
      {
        const d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}}),p=[[0,0],[1000,0]].map((q)=>S.addPoint(sk,...q));
        S.addLine(sk,p[0],p[1]);
        const f=M.createFeature(d,'structMember',{standard:'Timber NZ',ptype:'timber',size:'90x45',path:sk.id,paths:[sk.id]});d.features.push(sk,f);
        await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();
        if(a.result.errors.size||!near(await volume(),90*45*1000,1e-3))bad.push(`90x45 member: ${await volume()}, ${JSON.stringify([...a.result.errors])}`);
        a.editFeature(f.id);await settle();
        const types=[...pick('timber').options].map((o)=>o.value).join();
        if(types!=='timber,round')bad.push(`Timber's types: ${types}`);
        await choose(pick('AS/NZS'),'AS/NZS');
        if(a.pm.feature.ptype!=='shs'||!a.pm.feature.size)bad.push(`To AS/NZS: ${a.pm.feature.ptype} ${a.pm.feature.size}`);
        await choose(pick('Timber'),'Timber');
        const f2=a.pm.feature;
        if(f2.standard!=='Timber NZ'||f2.ptype!=='timber'||f2.size!=='90x45'||f2.corner!=='butt1'||f2.trim!=='cope'||f2.material!=='pine')bad.push(`Back to Timber: ${JSON.stringify([f2.standard,f2.ptype,f2.size,f2.corner,f2.trim,f2.material])}`);
        const sizes=()=>[...pick('Timber NZ')?.closest('.pm-group,.pm-section,#pm')?.querySelectorAll('select')||[]].flatMap((x)=>[...x.options].map((o)=>o.value));
        if(!sizes().includes('290x45')||sizes().includes('120x35')||sizes().some((x)=>x.startsWith('2x4')))bad.push('New Zealand sizes');
        await choose(pick('Timber AU'),'Timber AU');
        if(f2.standard!=='Timber AU'||!sizes().includes('120x35')||sizes().includes('300x50'))bad.push(`Australia: ${f2.standard}`);
        await choose(pick('Timber US'),'Timber US');
        if(a.ui.timberMarket()!=='Timber US')bad.push('The market is not remembered');
        const twoBy=sizes().find((x)=>x.startsWith('2x4 '));
        if(twoBy!=='2x4 (1-1/2 x 3-1/2 in)'||sizes().includes('90x45'))bad.push(`United States: ${twoBy}`);
        await choose(pick(twoBy),twoBy);
        await a.okPM();await settle();
        if(!near(await volume(),88.9*38.1*1000,1e-3))bad.push(`2x4: ${await volume()}`);
        a.editFeature(f.id);await settle();
        await choose(pick('custom'),'custom');
        a.pm.feature.dims={b:'100',t:'30'};a.ui.renderPM();
        a.ui.promptFields=async()=>({name:'Slab'});
        document.querySelector('[data-profile-save]')?.click();await settle();
        const held=a.ui.prefs.profileSizes?.find((x)=>x.name==='Slab');
        if(held?.ptype!=='timber'||held.dims.b!=='100')bad.push(`Saved size: ${JSON.stringify(held)}`);
        if(pick('Slab')?.value!=='Slab')bad.push('Saved size not shown as the one in use');
        a.pm.feature.dims={b:'1',t:'1'};a.ui.renderPM();
        await choose(pick('Slab'),'Slab');
        if(a.pm.feature.dims.b!=='100'||a.pm.feature.dims.t!=='30')bad.push(`Saved size chosen: ${JSON.stringify(a.pm.feature.dims)}`);
        a.cancelPM?.();await settle();
      }
      {
        await a.newDocument?.();closeModals();await a.setDoc(M.newDoc());await settle();
        a.select({kind:'plane',id:'front'});await a.startSketch();await until(()=>a.mode==='sketch',5000,50);
        const sk=a.sketcher,cv=a.viewport.canvas.getBoundingClientRect(),at=(dx,dy)=>({button:0,clientX:cv.left+cv.width/2+dx,clientY:cv.top+cv.height/2+dy,ctrlKey:false,shiftKey:false,metaKey:false});
        const click=(p)=>{sk.pointerMove(at(...p));sk.pointerDown(at(...p));sk.pointerUp(at(...p));};
        a.ui.setTimberMarket('Timber NZ');
        const offered={};a.ui.promptFields=async(t,i,fields)=>{offered.sizes=fields[1].options.map((o)=>o[0]);const size=document.createElement('select');fields[0].onChange('Timber US',{size});offered.us=[...size.options].map((o)=>o.value);return {market:'Timber NZ',size:'90x45',lay:'edge'};};
        await sk.timberSection();
        if(sk.tool!=='timber'||!offered.sizes.includes('290x45')||!offered.sizes.includes('Slab')||!offered.us.includes('2x4 (1-1/2 x 3-1/2 in)')||offered.us.includes('290x45'))bad.push(`Timber Section: tool ${sk.tool}, ${offered.sizes?.length} sizes, ${offered.us?.length} US`);
        sk.pointerMove(at(-120,0));const ghost=sk.timberPreview()[0],side=ghost&&Math.abs(ghost[1][0]-ghost[0][0]);
        if(!(side>44.9&&side<45.1))bad.push(`Outline at the mouse: ${JSON.stringify(ghost)}`);
        const h0=sk.hist.length;click([-120,0]);
        if(sk.hist.length!==h0+1)bad.push(`Undo steps for one section: ${sk.hist.length-h0}`);
        click([120,0]);await settle();
        const lines=sk.f.curves.filter((c)=>c.type==='line'&&!c.construction),dims=sk.f.constraints.filter((c)=>c.type==='dim');
        if(lines.length!==8||dims.length!==4)bad.push(`Two sections: ${lines.length} lines, ${dims.length} dims`);
        const xs=sk.f.points.map((q)=>q.x),ys=sk.f.points.map((q)=>q.y),rc=lines.slice(0,4).flatMap((c)=>[c.p1,c.p2]).map((id)=>S.getPoint(sk.f,id));
        const w=Math.max(...rc.map((q)=>q.x))-Math.min(...rc.map((q)=>q.x)),h=Math.max(...rc.map((q)=>q.y))-Math.min(...rc.map((q)=>q.y));
        if(!near(w,45,1e-6)||!near(h,90,1e-6))bad.push(`Section on edge: ${w} x ${h} (${xs.length} points, ${ys.length})`);
        sk.setTool('select');await a.exitSketch(true);await settle();
      }
      {
        const corners=[[0,0],[300,0],[300,90],[0,90]],d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'front'}}),p=corners.map((q)=>S.addPoint(sk,...q));
        p.forEach((id,i)=>S.addLine(sk,id,p[(i+1)%4]));
        const ex=M.createFeature(d,'extrude',{sketch:sk.id,depth:45}),hole=M.createFeature(d,'hole',{faces:[{p:[100,20,45],n:[0,0,1]}],centred:'across',end:'through'});
        d.features.push(sk,ex,hole);
        await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();await settle();
        const placed=()=>M.findFeature(a.doc,hole.id).faces[0].p,set=async(pts)=>{const s=M.findFeature(a.doc,sk.id);s.points.forEach((q,i)=>{q.x=pts[i][0];q.y=pts[i][1];});await a.rebuild();await settle();};
        if(a.result.errors.size)bad.push(`Hole: ${JSON.stringify([...a.result.errors])}`);
        if(!near(placed()[0],100)||!near(placed()[1],45))bad.push(`Across the width: ${placed()}`);
        await set([[0,0],[300,0],[300,150],[0,150]]);
        if(!near(placed()[0],100)||!near(placed()[1],75))bad.push(`Board widened: ${placed()}`);
        await set([[0,0],[300,0],[300,40],[0,40]]);
        if(a.result.errors.size||!near(placed()[0],100)||!near(placed()[1],20))bad.push(`Board narrowed past it: ${placed()}, ${JSON.stringify([...a.result.errors])}`);
        const c=Math.cos(Math.PI/6),s=Math.sin(Math.PI/6);
        await set([[0,0],[300,0],[300,90],[0,90]].map(([x,y])=>[x*c-y*s,x*s+y*c]));
        const [x,y]=placed(),off=-x*s+y*c;
        if(a.result.errors.size||!near(off,45,1e-3))bad.push(`Board at an angle: ${off} across it (${x}, ${y})`);
        await set([[0,0],[300,0],[300,90],[0,90]]);
        a.editFeature(hole.id);await settle();
        await choose(pick('both'),'both');
        const disabled=()=>[...document.querySelectorAll('#pm [data-hole-pos] input')].filter((i)=>i.disabled).length;
        if(!near(a.pm.feature.faces[0].p[0],150)||!near(a.pm.feature.faces[0].p[1],45)||disabled()!==2)bad.push(`Each way: ${a.pm.feature.faces[0].p}, ${disabled()} fixed`);
        await choose(pick('both'),'across');
        if(disabled()!==1)bad.push(`Across: ${disabled()} fixed`);
        const vp=a.viewport,rc=vp.canvas.getBoundingClientRect();vp.setStandardView('front',false);vp.zoomToFit(null,false);vp.camera.updateMatrixWorld(true);const q=vp.project(new Vector3(250,15,45));
        a.handleClick({clientX:rc.left+q.x,clientY:rc.top+q.y,button:0,ctrlKey:false,shiftKey:false,altKey:false,preventDefault(){},stopPropagation(){}});await settle();
        const added=a.pm.feature.faces[1]?.p;
        if(!added||!near(added[0],250,5)||!near(added[1],45))bad.push(`Clicked hole: ${added}`);
        await a.okPM();await settle();
        const want=300*90*45-2*Math.PI*3.3*3.3*45;
        if(!near(await volume(),want,1e-3))bad.push(`Volume: ${await volume()}, expected ${want}`);
      }
      // Timber frames: Timber Member's start, joists on edge, butted corners and T-joints with nothing overlapping, a
      // brace cut on the face it meets with its angle on the cut list, a line running on through a joint, a 3D sketch
      {
        const build=async(d,...fs)=>{d.features.push(...fs);await a.newDocument?.();closeModals();await a.setDoc(d);await a.rebuild();await settle();if(a.result.errors.size)bad.push(`Frame: ${JSON.stringify([...a.result.errors])}`);return a.kernel.request('cutList',{});};
        const sum=(l)=>l.reduce((t,m)=>t+m.volume,0);
        const line=(sk,q,r)=>{const [i,j]=[q,r].map((x)=>S.addPoint(sk,...x));S.addLine(sk,i,j);};
        const tm=(sk,o={})=>({path:sk.id,paths:[sk.id],standard:'Timber NZ',ptype:'timber',size:'190x45',corner:'butt1',trim:'cope',material:'pine',...o});
        let d=M.newDoc(),sk=M.createFeature(d,'sketch',{plane:{ref:'top'}});
        const c=[[0,0],[2000,0],[2000,1000],[0,1000]].map((q)=>S.addPoint(sk,...q));
        c.forEach((id,i)=>S.addLine(sk,id,c[(i+1)%4]));line(sk,[1000,0],[1000,1000]);
        let f=M.createFeature(d,'structMember',tm(sk)),list=await build(d,sk,f);
        if(list.length!==5||!near(sum(list),(2045*1045-1955*955+955*45)*190,1e-2))bad.push(`Floor frame: ${list.length} members, ${sum(list)} mm³`);
        const {Box3}=await import('three'),vp=a.viewport,box=new Box3().setFromBufferAttribute(vp.bodyInfo(0).geometry.getAttribute('position'));
        if(!near(box.max.y-box.min.y,190,1e-3))bad.push(`A joist stands ${box.max.y-box.min.y} high`);
        if(a.bodyById(list[0].id)?.material?.id!=='pine'||!list[0].label.startsWith('Timber 190x45')||!list[0].timber)bad.push(`A member: ${a.bodyById(list[0].id)?.material?.id}, ${list[0].label}`);
        d=M.newDoc();sk=M.createFeature(d,'sketch',{plane:{ref:'front'}});
        line(sk,[0,0],[1000,0]);line(sk,[0,0],[0,1000]);line(sk,[500,0],[0,500]);
        f=M.createFeature(d,'structMember',tm(sk,{size:'90x45'}));list=await build(d,sk,f);
        const brace=list.find((m)=>m.angles.every((x)=>x>1));
        if(!brace||!near(brace.angles[0],45,0.01)||!near(brace.angles[1],45,0.01))bad.push(`Brace: ${JSON.stringify(list.map((m)=>m.angles))}`);
        d=M.newDoc();sk=M.createFeature(d,'sketch',{plane:{ref:'top'}});
        const q=[[0,0],[500,0],[1000,0],[500,500]].map((x)=>S.addPoint(sk,...x));
        S.addLine(sk,q[0],q[1]);S.addLine(sk,q[1],q[2]);S.addLine(sk,q[1],q[3]);
        f=M.createFeature(d,'structMember',tm(sk,{size:'90x45'}));list=await build(d,sk,f);
        if(list.length!==3||!near(sum(list),(1000+477.5)*90*45,1e-2))bad.push(`Three lines at a point: ${list.length}, ${sum(list)} mm³, expected ${(1000+477.5)*90*45}`);
        d=M.newDoc();const s3=M.createFeature(d,'sketch3d');
        s3.pts=[[0,0,0],[0,2000,0],[1500,2600,0],[3000,2000,0],[3000,0,0],[1500,2600,2000]].map(([x,y,z],i)=>({id:'p'+(i+1),x,y,z}));
        s3.segs=[[1,2],[2,3],[3,4],[4,5],[3,6]].map(([x,y],i)=>({id:'s'+(i+1),a:'p'+x,b:'p'+y}));
        f=M.createFeature(d,'structMember',tm(s3,{size:'140x45'}));list=await build(d,s3,f);
        if(list.length!==5||list.some((m)=>!(m.volume>0)))bad.push(`3D frame: ${list.length} members`);
        // (the part is pine once it holds nothing else; steel in the part keeps the part's material, and Weld Bead leaves timber out)
        await a.setDoc(M.newDoc());await settle();
        const dk=a.doc,sb=M.createFeature(dk,'sketch',{plane:{ref:'top'}});line(sb,[0,0],[500,0]);dk.features.push(sb);await a.rebuild();await settle();
        a.startFeature('structMember',null,{timber:true});await settle();
        if(a.pm?.feature?.standard!=='Timber NZ'||a.pm.feature.size!=='90x45'||a.pm.feature.material!=='pine')bad.push(`Timber Member: ${a.pm?.feature?.standard} ${a.pm?.feature?.size}`);
        await a.okPM();await settle();
        if(a.doc.material!=='pine')bad.push(`Part material: ${a.doc.material}`);
        const wb=M.createFeature(a.doc,'weldBead',{bodies:[]});a.doc.features.push(wb);await a.rebuild();await settle();
        if(!/two or more/.test(a.result.errors.get(wb.id)||''))bad.push(`Weld Bead on timber: ${a.result.errors.get(wb.id)}`);
        a.doc.features.pop();await a.rebuild();await settle();
      }
      // The Timber Works tab: its own tools, Timber Member gone from Fast Structure, Timber Section opening a sketch first
      {
        const defs=a.ui.commandDefs(),labels=(t)=>(defs[t]||[]).map((x)=>x.label);
        const tab=a.ui.toolbarTabs().find((t)=>t.id==='timber');
        if(tab?.label!=='Timber Works')bad.push(`The tab: ${tab?.label}`);
        for(const l of ['Sketch','3D Sketch','Timber Member','Timber Section','Extrude','Hole','Trim/Extend','Cut List'])if(!labels('timber').includes(l))bad.push(`Timber Works has no ${l}`);
        if(labels('weldments').includes('Timber Member'))bad.push('Timber Member still on Fast Structure');
        if(!labels('sketch').includes('Timber Section'))bad.push('Timber Section left the Sketch tab');
        await a.setDoc(M.newDoc());await settle();
        a.select({kind:'plane',id:'top'});
        let asked=0;a.ui.promptFields=async()=>{asked++;return null;};
        a.ui.setCmTab('timber');
        await defs.timber.find((x)=>x.label==='Timber Section').action();await settle();
        if(a.mode!=='sketch'||!asked)bad.push(`Timber Section outside a sketch: mode ${a.mode}, asked ${asked}`);
        await a.exitSketch(true);await settle();
        if(a.ui.cmTab!=='timber')bad.push(`After the sketch the ribbon is on ${a.ui.cmTab}`);
        a.ui.setCmTab('features');
      }
      for(const [id,rho] of [['pine',0.5],['oak',0.75],['plywood',0.6],['mdf',0.75]])if(M.materialById(id)?.density!==rho)bad.push(`Material ${id}: ${M.materialById(id)?.density}`);
    } finally {
      a.ui.promptFields=keep.prompt;
      if(a.ui.prefs){if(keep.sizes)a.ui.prefs.profileSizes=keep.sizes;else delete a.ui.prefs.profileSizes;if(keep.market)a.ui.prefs.timberMarket=keep.market;else delete a.ui.prefs.timberMarket;a.ui.savePrefs();}
    }
    return {ok:!bad.length,detail:bad.join('; ')||'timber by market, saved sizes, Timber Section, timber frames from sketches and a 3D sketch, holes that stay centred, timber materials'};
  },

  async 'rotate-about-cursor'() {
    const a = window.app;
    const text = await (await fetch('/tests/parts/plate-features.rcad')).text();
    await a.openFromFile({ content: text, name: 'Rotate test.rcad', path: null });
    for (let i = 0; i < 80 && !a.result?.bodies?.length; i++) await wait(100);
    const { vp, fire, R, toScreen } = viewEvents();
    try {
      // (from a view of its own, not the one the test before left: zoomed in off the middle, less if the part then
      // fills the view)
      let on = null, off = null;
      for (const zoom of [4, 2.5, 1.5]) {
        vp.setStandardView('trimetric', false);
        vp.zoomToFit(null, false);
        vp.controls.zoomAt(zoom, R.left + R.width * 0.7, R.top + R.height * 0.4);
        // a spot on the part far from the middle of the view, and one over empty space
        on = null; off = null;
        for (let fx = 0.1; fx < 0.95; fx += 0.05) {
          for (let fy = 0.1; fy < 0.95; fy += 0.05) {
            const x = R.left + R.width * fx, y = R.top + R.height * fy, far = Math.hypot(fx - 0.5, fy - 0.5);
            const slot = vp.pickBody({ clientX: x, clientY: y }) ? 'on' : 'off';
            const cur = slot === 'on' ? on : off;
            if (!cur || far > cur.far) { if (slot === 'on') on = { x, y, far }; else off = { x, y, far }; }
          }
        }
        if (on && off) break;
      }
      if (!on || !off) return { ok: false, detail: `no spot found on the part (${!!on}) or off it (${!!off})` };
      const turn = async ({ x, y }) => {
        const p = vp.pivotAt({ clientX: x, clientY: y }), b = { button: 1, buttons: 4 };
        const q0 = vp.camera.quaternion.clone();
        fire('pointerdown', x, y, b);
        for (let i = 1; i <= 8; i++) { fire('pointermove', x + i * 15, y - i * 8, b); await wait(10); }
        const dot = !!vp._pivotDot?.visible;
        fire('pointerup', x + 120, y - 64, { ...b, buttons: 0 }); await wait(30);
        const [sx, sy] = toScreen(p);
        return { stays: Math.hypot(sx - x, sy - y), dot, gone: !vp._pivotDot?.visible, turned: q0.angleTo(vp.camera.quaternion) > 0.1 };
      };
      const r1 = await turn(on), r2 = await turn(off);
      // the arrow keys: about the part's centre
      const c = vp.rotationPivot(), [cx, cy] = toScreen(c);
      vp.controls.key({ key: 'ArrowLeft' });
      const [kx, ky] = toScreen(c), keyStays = Math.hypot(kx - cx, ky - cy);
      const ok = [r1, r2].every((r) => r.stays < 0.5 && r.dot && r.gone && r.turned) && keyStays < 0.5;
      return ok ? { ok: true, detail: `on the part: the point stays under the cursor (${r1.stays.toFixed(3)} px); empty space: ${r2.stays.toFixed(3)} px; the pivot shown while dragging; arrow keys about the centre` }
        : { ok: false, detail: `on the part ${JSON.stringify(r1)}; empty space ${JSON.stringify(r2)}; arrow key moved the centre ${keyStays.toFixed(2)} px` };
    } finally {
      a.dirty = false;
      await a.closeTab(a.tabIndex);
    }
  },
};

// Drawings against stored output: these test parts drawn in the standard views by the kernel (hidden lines
// removed), each view as the count of each kind of line (visible / hidden / tangent…, line / circle / arc /
// curve) and its extent; sheet metal also as its flat pattern.
const DRAWING_PARTS = ['plate-features', 'holes', 'revolve-pattern', 'shell-box', 'sheet-metal', 'sweep-loft'];
async function drawingResult(doc) {
  const Dm = await import('/js/drawing.js');
  const O = Dm.ORIENTATIONS;
  const views = ['front', 'top', 'right', 'iso'].map((k) => ({ id: k, dir: O[k].dir, up: O[k].up, section: null }));
  if (doc.features.some((f) => f.type?.startsWith('sm'))) views.push({ id: 'flat', flat: true, body: null, dir: [0, 0, 1], up: [0, 1, 0] });
  const t0 = performance.now();
  const res = await window.app.kernel.request('drawingViews', { doc: JSON.stringify(doc), views });
  const out = {};
  for (const r of res) {
    if (r.error) { out[r.id] = { error: r.error }; continue; }
    const counts = {};
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const pt = (p) => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; };
    for (const { k, g } of r.edges || []) {
      const key = `${k}:${g.t}`;
      counts[key] = (counts[key] || 0) + 1;
      if (k !== 'v' && k !== 't') continue;
      if (g.t === 'l') { pt(g.a); pt(g.b); } else if (g.t === 'c') { pt([g.c[0] - g.r, g.c[1] - g.r]); pt([g.c[0] + g.r, g.c[1] + g.r]); }
      else if (g.t === 'a') {
        // (an arc: its ends and the quadrant points it passes, not its whole circle)
        const span = ((g.a1 - g.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), at = (t) => [g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)];
        pt(at(g.a0)); pt(at(g.a0 + span));
        for (let q = Math.ceil(g.a0 / (Math.PI / 2)) * (Math.PI / 2); q < g.a0 + span; q += Math.PI / 2) pt(at(q));
      } else if (g.pts) g.pts.forEach(pt);
    }
    out[r.id] = { counts: Object.fromEntries(Object.entries(counts).sort()), size: Number.isFinite(x0) ? [r6(x1 - x0), r6(y1 - y0)] : null };
  }
  out.ms = Math.round(performance.now() - t0);
  return out;
}

// The UI tests' names, in the order they run.
export const uiTests = () => Object.keys(UI);

// share (when the run is split over several pages, run_tests.py --jobs): { parts: false } leaves out the parts and
// drawings, { ui: [names] } runs only these UI tests
export async function run(parts, only = null, share = {}) {
  const out = { parts: {}, ui: {}, drawings: {} };
  closeModals();
  for (const p of share.parts === false ? [] : parts) {
    if (only && !only.includes(p.name)) continue;
    try { out.parts[p.name] = await partResult(JSON.parse(p.json)); } catch (e) { out.parts[p.name] = { crash: String(e?.message || e) }; }
  }
  for (const p of share.parts === false ? [] : parts) {
    if (!DRAWING_PARTS.includes(p.name) || (only && !only.includes(p.name) && !only.includes('drawings'))) continue;
    try { out.drawings[p.name] = await drawingResult(JSON.parse(p.json)); } catch (e) { out.drawings[p.name] = { crash: String(e?.message || e) }; }
  }
  for (const [name, fn] of Object.entries(UI)) {
    if (only && !only.includes(name)) continue;
    if (share.ui && !share.ui.includes(name)) continue;
    // (a test that ended on a drawing or assembly tab leaves the 3D view hidden, and a part set over that has no view:
    // which test follows which depends on how the tests are shared out)
    if (window.app?.mode === 'drawing') { await window.app.newDocument?.(); closeModals(); await until(() => !window.app.kernel.pending, 30000, 20); await wait(150); await until(() => !window.app.kernel.pending, 30000, 20); }
    // (no marks on the model left by the test before: each test sees only its own)
    for (const k of [...(window.app?.viewport?._marks?.keys() || [])]) window.app.viewport.setPointMarks(k, null);
    const t0 = performance.now();
    try { out.ui[name] = await fn(parts); } catch (e) { out.ui[name] = { ok: false, detail: 'crashed: ' + (e?.stack || e) }; }
    out.ui[name].ms = Math.round(performance.now() - t0);
  }
  return out;
}
