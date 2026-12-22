// Collect Files, the part shared by parts and assemblies: the files to copy listed with their new names (a prefix /
// suffix for all, or a name of your own for any one) and the folder, in one dialog; the drawings of the files copied
// too, pointed at the copies, and (if asked) each copied drawing as a PDF beside it.
//
// An item (one file to write): { kind: 'part' | 'assembly' | 'drawing', name: its name now (no extension), ext,
// from: the file it was read from (or null), doc (drawings: the drawing), custom: a name of the user's own or null,
// final: the name it is written under (no extension), set by collectPlan }.
import { platform } from './platform.js';
import { docJSON, stripThumbnail, fileStem } from './model.js';
import { icon } from './icons.js';
import { masterFeature, masterImports, dirOf, relPath, fromRel } from './bodiestoparts.js';

const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
const sameFile = (a, b) => !!a && !!b && norm(a) === norm(b);
const escH = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// A name made safe for a Windows file name ('' stays '').
export function safeName(s) {
  let b = String(s ?? '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120);
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(b)) b += '_';
  return b;
}

// Each item's final name: its own name if given, else prefix + name + suffix (made unique with " (2)" …). Returns the
// items whose own names clash with another's (same name and type), for the dialog to point out.
export function nameItems(items, prefix = '', suffix = '') {
  const used = new Map(), clash = new Set();
  // (names of the user's own first: the automatic ones step round them)
  for (const it of items) {
    if (!it.custom) continue;
    it.final = safeName(it.custom) || 'Part';
    const k = (it.final + it.ext).toLowerCase();
    if (used.has(k)) { clash.add(it); clash.add(used.get(k)); } else used.set(k, it);
  }
  for (const it of items) {
    if (it.custom) continue;
    const b = safeName(`${prefix || ''}${it.name}${suffix || ''}`) || 'Part';
    let n = b, k = 2;
    while (used.has((n + it.ext).toLowerCase())) n = `${b} (${k++})`;
    it.final = n;
    used.set((n + it.ext).toLowerCase(), it);
  }
  return clash;
}

// The drawings that use any of the files (items with from), as items: those open in a tab (as they are now, unsaved
// changes too) and those in the files' folders and the folders under them (desktop).
export async function findDrawings(app, items) {
  const froms = items.map((it) => it.from).filter(Boolean);
  if (!froms.length) return [];
  const found = new Map();
  const uses = (d) => (d?.models || []).some((m) => froms.some((f) => sameFile(m.path, f)));
  for (const t of app.tabs || []) {
    const ed = t.kind === 'drawing' ? t.drawing : null;
    if (!ed || ed.doc?.kind === 'assembly' || !Array.isArray(ed.doc?.models) || ed.doc.isTemplate || !uses(ed.doc)) continue;
    found.set(ed.filePath ? norm(ed.filePath) : ed, { kind: 'drawing', name: ed.filePath ? fileStem(ed.filePath) : ed.doc.name || 'Drawing', ext: '.rdrw', from: ed.filePath || null, doc: JSON.parse(JSON.stringify(ed.doc)), open: true, custom: null });
  }
  for (const f of froms) {
    let files = [];
    try { files = await platform.whereUsed(f); } catch { files = []; }
    for (const x of files) {
      if (!/\.rdrw$/i.test(x.path) || found.has(norm(x.path))) continue;
      try {
        const text = await platform.readText(x.path);
        if (text) found.set(norm(x.path), { kind: 'drawing', name: fileStem(x.path), ext: '.rdrw', from: x.path, doc: stripThumbnail(JSON.parse(text)), custom: null });
      } catch { /* not readable: left out */ }
    }
  }
  return [...found.values()];
}

// The file names a set of items (with final names) is written as.
const fileNames = (list, pdfs) => list.flatMap((it) => [it.final + it.ext, ...(it.kind === 'drawing' && pdfs ? [it.final + '.pdf'] : [])]);
const inFolder = (folder, name) => `${String(folder).replace(/[\\/]+$/, '')}${String(folder).includes('/') && !String(folder).includes('\\') ? '/' : '\\'}${name}`;
// What stands in the way of writing them into the folder: own (names that are the files being copied, or files open
// here: never written over) and there (other files already in it).
async function inTheWay(app, folder, list, pdfs) {
  const names = fileNames(list, pdfs), there = new Set((await platform.namesIn?.(folder, names)) || []);
  const mine = [...list.map((it) => it.from), ...(app.tabs || []).map((t) => (t.kind === 'drawing' ? t.drawing?.filePath : t.filePath)), app.filePath].filter(Boolean);
  const own = names.filter((n) => mine.some((p) => sameFile(p, inFolder(folder, n))));
  return { own, there: names.filter((n) => there.has(n) && !own.includes(n)) };
}
const some = (names) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

// Where each file copied goes: [{ from, to }].
export const copyPaths = (items, folder) => items.filter((it) => it.from).map((it) => ({ from: it.from, to: inFolder(folder, it.final + it.ext) }));

// Bodies to Parts links in a copy (doc, read from `from`): those to files copied with it lead to the copies. A master's
// links to parts not copied are left out of the copy, or updating from it would change the original parts. (A part that
// came from a master not copied keeps its link: it only reads from it.) Returns how many links were left out.
export function relinkCopy(doc, from, copies, folder) {
  const was = (x) => (x?.rel && from ? fromRel(dirOf(from), x.rel) : x?.path) || null;
  const copyOf = (x) => copies.find((c) => sameFile(c.from, was(x)) || sameFile(c.from, x?.path))?.to || null;
  const point = (x, to) => { x.path = to; x.rel = relPath(folder, to); };
  let cut = 0;
  const f = masterFeature(doc);
  if (f) {
    f.links = (f.links || []).filter((l) => { const to = copyOf(l); if (to) point(l, to); else cut++; return !!to; });
    if (f.assembly) { const to = copyOf(f.assembly); if (to) point(f.assembly, to); else { f.assembly = null; cut++; } }
  }
  for (const g of masterImports(doc)) {
    if (!g.master) continue;
    const to = copyOf(g.master);
    if (to) point(g.master, to); else { g.master.path = was(g.master); g.master.rel = null; }
  }
  return cut;
}

// Work out what is written: the drawings found, the folder and each file's name. opts (a macro or test: no dialog):
// { folder, prefix, suffix, drawings, pdfs, rename: { name now: new name }, replace: write over files there }. Otherwise the Collect Files dialog.
// Returns { folder, drawings: [items], pdfs } with every item's final name set, or null (cancelled).
export async function collectPlan(app, items, opts, hint) {
  let drawings = [];
  if (!opts || opts.drawings) {
    try { drawings = await (app.withProgress ? app.withProgress('Looking for drawings…', () => findDrawings(app, items)) : findDrawings(app, items)); } catch { drawings = []; }
  }
  if (opts) {
    for (const it of [...items, ...drawings]) if (opts.rename?.[it.name]) it.custom = opts.rename[it.name];
    nameItems([...items, ...(opts.drawings ? drawings : [])], opts.prefix, opts.suffix);
    const folder = opts.folder || (await platform.pickFolder());
    if (folder) {
      const way = await inTheWay(app, folder, [...items, ...(opts.drawings ? drawings : [])], !!opts.pdfs);
      if (way.own.length) throw new Error(`Collect Files would write over the files being copied: ${some(way.own)}`);
      if (way.there.length && !opts.replace) throw new Error(`Already in the folder: ${some(way.there)} (replace: true writes over them)`);
    }
    return folder ? { folder, drawings: opts.drawings ? drawings : [], pdfs: !!opts.pdfs } : null;
  }
  return collectDialog(app, items, drawings, hint);
}

function collectDialog(app, items, drawings, hint) {
  const last = app.ui.prefs?.collect || {};
  const st = { folder: null, prefix: '', suffix: '', drawings: last.drawings !== false, pdfs: last.pdfs !== false };
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const box = document.createElement('div');
    box.className = 'dw-form collect-files';
    box.innerHTML = `${hint ? `<div class="pm-hint" style="margin-bottom:8px">${escH(hint)}</div>` : ''}
      <div style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="width:88px">Folder</span>
        <input type="text" class="cf-folder" readonly placeholder="Choose the folder to copy into" style="flex:1;min-width:260px">
        <button class="cf-browse">Browse…</button></div>
      <div style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="width:88px">Before names</span><input type="text" class="cf-prefix" style="width:120px">
        <span style="margin-left:12px">After names</span><input type="text" class="cf-suffix" style="width:120px"></div>
      <label style="display:block;margin:6px 0 2px"><input type="checkbox" class="cf-dr"> Drawings of them too <span class="cf-drn pm-hint"></span></label>
      <label style="display:block;margin:2px 0 8px"><input type="checkbox" class="cf-pdf"> Each drawing as a PDF too</label>
      <div class="cf-list" style="max-height:44vh;overflow:auto;border:1px solid var(--border, #ccc);border-radius:4px"></div>
      <div class="pm-hint cf-msg" style="margin-top:6px"></div>`;
    const q = (s) => box.querySelector(s);
    q('.cf-dr').checked = st.drawings; q('.cf-pdf').checked = st.pdfs;
    q('.cf-drn').textContent = drawings.length ? `(${drawings.length} found)` : '(none found in their folders)';
    const kindIcon = { part: 'part', assembly: 'assembly', drawing: 'drawing' };
    const shown = () => [...items, ...(st.drawings ? drawings : [])];
    let collectBtn = null;
    // (what is in the way in the folder, for the names as they are: looked up again when they change)
    let way = null, wayKey = null, timer = 0;
    const keyNow = () => JSON.stringify([st.folder, st.pdfs, fileNames(shown(), st.pdfs)]);
    const look = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const key = keyNow();
        let w = null;
        try { w = await inTheWay(app, st.folder, shown(), st.pdfs); } catch { w = { own: [], there: [] }; }
        if (key !== keyNow()) return; // (typed on meanwhile: looked up again then)
        way = w; wayKey = key; refresh();
      }, 120);
    };
    const refresh = () => {
      const list = shown(), clash = nameItems(list, st.prefix, st.suffix);
      for (const inp of box.querySelectorAll('.cf-new')) {
        const it = list[+inp.dataset.i];
        if (it && document.activeElement !== inp) inp.value = it.final;
        if (it) { inp.classList.toggle('cf-own', !!it.custom); inp.style.fontWeight = it.custom ? '600' : ''; } // (a name of its own: bold)
        inp.style.outline = it && clash.has(it) ? '2px solid #d33' : '';
      }
      const known = st.folder && !clash.size && wayKey === keyNow(), own = known ? way.own : [], there = known ? way.there : [];
      if (st.folder && !clash.size && !known) look();
      const msg = !st.folder ? 'Choose the folder first (Browse…).' : clash.size ? 'Two files would have the same name: give one another name.' : own.length ? `${some(own)}: the file being copied (or one open here) is there under that name. Choose another folder, or give the copies other names.` : there.length ? `Already in ${st.folder}: ${some(there)}. Collect replaces ${there.length === 1 ? 'it' : 'them'}.` : `${list.length} file${list.length === 1 ? '' : 's'}${st.drawings && st.pdfs && drawings.length ? ` and ${drawings.length} PDF${drawings.length === 1 ? '' : 's'}` : ''} into ${st.folder}.`;
      q('.cf-msg').textContent = msg;
      q('.cf-msg').style.color = clash.size || own.length || there.length ? '#d33' : '';
      if (collectBtn) {
        collectBtn.disabled = !st.folder || clash.size > 0 || !known || own.length > 0;
        collectBtn.textContent = there.length ? `Replace ${there.length} and Collect` : 'Collect';
      }
    };
    const renderList = () => {
      const list = shown();
      nameItems(list, st.prefix, st.suffix);
      const rows = list.map((it, i) => `<tr>
          <td style="padding:2px 6px">${icon(kindIcon[it.kind] || 'part')}</td>
          <td style="padding:2px 6px;white-space:nowrap" title="${escH(it.from || 'not saved as a file yet')}">${escH(it.name)}${escH(it.ext)}${it.open ? ' <span class="pm-hint">(open)</span>' : ''}</td>
          <td style="padding:2px 6px">→</td>
          <td style="padding:2px 6px;white-space:nowrap"><input type="text" class="cf-new" data-i="${i}" style="width:220px" title="Type a name of its own; empty: back to the name above with the text before and after"><span class="pm-hint">${escH(it.ext)}${it.kind === 'drawing' && st.pdfs ? ' + .pdf' : ''}</span></td></tr>`).join('');
      q('.cf-list').innerHTML = `<table style="border-collapse:collapse;width:100%"><thead><tr><th></th><th style="text-align:left;padding:2px 6px">Name now</th><th></th><th style="text-align:left;padding:2px 6px">New name</th></tr></thead><tbody>${rows}</tbody></table>`;
      for (const inp of box.querySelectorAll('.cf-new')) {
        inp.oninput = () => { const it = shown()[+inp.dataset.i]; if (it) { it.custom = inp.value.trim() || null; refresh(); } };
        inp.onblur = () => refresh();
      }
      refresh();
    };
    q('.cf-browse').onclick = async () => { const f = await platform.pickFolder(); if (f) { st.folder = f; q('.cf-folder').value = platform.desktop ? f : 'Downloads (the browser saves each file there)'; refresh(); } };
    q('.cf-prefix').oninput = () => { st.prefix = q('.cf-prefix').value; refresh(); };
    q('.cf-suffix').oninput = () => { st.suffix = q('.cf-suffix').value; refresh(); };
    q('.cf-dr').onchange = () => { st.drawings = q('.cf-dr').checked; renderList(); };
    q('.cf-pdf').onchange = () => { st.pdfs = q('.cf-pdf').checked; renderList(); };
    const dlg = app.ui.modal('Collect Files', 'save', box, [
      { label: 'Collect', primary: true, action: () => {
        const list = shown();
        if (!st.folder || nameItems(list, st.prefix, st.suffix).size || wayKey !== keyNow() || way.own.length) { refresh(); return false; }
        if (app.ui.prefs) { app.ui.prefs.collect = { drawings: st.drawings, pdfs: st.pdfs }; app.ui.savePrefs?.(); }
        finish({ folder: st.folder, drawings: st.drawings ? drawings : [], pdfs: st.pdfs });
      } },
      { label: 'Cancel', action: () => finish(null) },
    ]);
    collectBtn = dlg.body.parentElement.querySelector('.modal-f button.primary');
    renderList();
    const obs = new MutationObserver(() => { if (!document.contains(dlg.body)) { obs.disconnect(); finish(null); } });
    obs.observe(document.getElementById('modal-root'), { childList: true });
  });
}

// The drawings (items with final names) written into the folder, each using the copies (copies: [{ from, to, doc }];
// parts not copied left where they were), and with pdfs each as a PDF of the same name. Files written are added to
// out ([{ name, path }]). Returns { drawings, pdfs, outside } (outside: names of parts not copied that they still use).
export async function writeDrawings(app, { folder, drawings, copies, out, pdfs = false }) {
  let nd = 0, np = 0;
  const outside = new Set();
  for (const it of drawings) {
    const doc = JSON.parse(JSON.stringify(it.doc));
    for (const m of doc.models || []) {
      const c = copies.find((x) => sameFile(m.path, x.from));
      if (c) { m.path = c.to; m.doc = JSON.parse(JSON.stringify(c.doc)); m.name = fileStem(c.to); }
      else if (m.path) outside.add(fileStem(m.path));
    }
    const name = it.final + '.rdrw';
    doc.name = it.final;
    const path = await platform.saveInto(folder, name, new TextEncoder().encode(docJSON(doc, null, 1)));
    if (!path) throw new Error(`${name} could not be written`);
    out.push({ name, path });
    nd++;
    if (pdfs) {
      app.status?.(`Collect Files: ${it.final}.pdf…`);
      const { DrawingEditor } = await import('./drawingeditor.js');
      const ed = new DrawingEditor(app, doc, path);
      try {
        const bytes = await ed.pdfBytes();
        const pdf = it.final + '.pdf';
        const p = await platform.saveInto(folder, pdf, bytes);
        if (p) { out.push({ name: pdf, path: p }); np++; }
      } finally { ed.dispose(); }
    }
  }
  return { drawings: nd, pdfs: np, outside: [...outside] };
}

// What Collect Files wrote, for the status bar.
// cut: Bodies to Parts links left out of the copies (relinkCopy).
export function collectSummary(out, d, folder, cut = 0) {
  const extra = d ? `${d.drawings ? `, ${d.drawings} drawing${d.drawings === 1 ? '' : 's'}` : ''}${d.pdfs ? ` and ${d.pdfs} PDF${d.pdfs === 1 ? '' : 's'}` : ''}${d.outside?.length ? ` (still using ${d.outside.slice(0, 3).join(', ')}${d.outside.length > 3 ? '…' : ''} where they were)` : ''}` : '';
  return `Collect Files: ${out.length} file${out.length === 1 ? '' : 's'} written${extra}${platform.desktop ? ` to ${folder}` : ''}.${cut ? ` ${cut} link${cut === 1 ? '' : 's'} to parts not copied left out of the copies, so they can't change the originals.` : ''}`;
}
