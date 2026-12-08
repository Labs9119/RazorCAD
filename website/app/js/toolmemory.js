// The settings each tool was last used with (GitHub issue 28): when a new feature is accepted, its options (end
// conditions, directions, sizes, ticks: Reverse Direction, Blind or Through All, the depth…) are kept for its kind
// (an Extrude and an Extrude Cut each their own), and the next new one of that kind starts with them. Kept in the
// settings, so across parts and sessions; Settings ▸ General turns it off or forgets them.
//
// Not kept: what a feature is made on or from (sketches, faces, edges, bodies, planes, axes: anything picked in the
// model, which means nothing in the next one), values written as expressions (their names may not be in the next
// part), and end conditions that need something picked (Up To Surface…).
import * as M from './model.js';

// keys of things picked in the model, whatever their value
const REFS = new Set(['sketch', 'profile', 'profiles', 'path', 'guide', 'guides', 'plane', 'axis', 'feature', 'features', 'tool', 'body', 'bodies',
  'main', 'cloud', 'line', 'face', 'faces', 'edge', 'edges', 'vertex', 'refs', 'scope', 'op', 'name', 'id', 'type', 'suppressed', 'parent',
  'axisSketch', 'axisEdge', 'axisFace', 'startPlane', 'startFace', 'pointType', 'axisType', 'referenceDefinition', 'curves', 'points', 'constraints',
  // (what the sketch or the bodies there decide: a thin wall from open curves, merging, the bodies a cut reaches)
  'thin', 'merge', 'scopeAll']);
// an end condition that needs something picked
const PICKED_END = /^(upTo(?!Next$)|offset|to[A-Z])/;
const NUM = /^-?\d+(\.\d+)?(e-?\d+)?$/i;

export const memoryKey = (type, op) => `${type}${op ? ':' + op : ''}`;

// The options of a feature f worth keeping for its kind: { key: value }
export function settingsOf(f) {
  const base = M.createFeature(M.newDoc(), f.type, {}), out = {};
  for (const [k, d] of Object.entries(base)) {
    if (REFS.has(k) || !(k in f)) continue;
    let v = f[k];
    if (d === null || typeof d === 'object') continue; // (references and lists of them)
    if (typeof d === 'number') {
      if (typeof v === 'string' && NUM.test(v.trim())) v = +v;
      if (typeof v !== 'number' || !Number.isFinite(v)) continue; // (an expression: left as it comes)
    } else if (typeof d === 'boolean') { if (typeof v !== 'boolean') continue; }
    else if (typeof d === 'string') {
      if (typeof v !== 'string') { if (typeof v === 'number' && Number.isFinite(v)) { out[k] = v; } continue; }
      if (/^f\d+(\b|$)/.test(v) || v.includes(':')) continue; // (a feature's id, a region of a sketch)
      if (/^end2?$/.test(k) && PICKED_END.test(v)) continue;
    } else continue;
    out[k] = v;
  }
  return out;
}

export class ToolMemory {
  constructor(ui) { this.ui = ui; }
  on() { return this.ui.prefs?.rememberTools !== false; }
  // the settings for a new feature of this kind (and op), or {}
  recall(type, op) {
    if (!this.on()) return {};
    const m = this.ui.prefs?.toolMemory?.[memoryKey(type, op)];
    return m && typeof m === 'object' ? { ...m } : {};
  }
  remember(f, op) {
    if (!this.on() || !f?.type) return;
    let s;
    try { s = settingsOf(f); } catch { return; }
    const p = (this.ui.prefs ||= {});
    p.toolMemory = { ...(p.toolMemory || {}), [memoryKey(f.type, op)]: s };
    this.ui.savePrefs();
  }
  forget() { if (this.ui.prefs?.toolMemory) { delete this.ui.prefs.toolMemory; this.ui.savePrefs(); } }
  // Named settings of a tool, saved on purpose ("Wall 2 mm, through"): { name: settings }, kept whether or not the
  // last settings are remembered; Forget Them leaves them.
  presets(type, op) { const m = this.ui.prefs?.toolPresets?.[memoryKey(type, op)]; return m && typeof m === 'object' ? m : {}; }
  savePreset(f, op, name) {
    name = String(name || '').trim();
    if (!name || !f?.type) return false;
    const p = (this.ui.prefs ||= {}), key = memoryKey(f.type, op);
    p.toolPresets = { ...(p.toolPresets || {}), [key]: { ...this.presets(f.type, op), [name]: settingsOf(f) } };
    this.ui.savePrefs();
    return true;
  }
  deletePreset(type, op, name) {
    const p = this.ui.prefs, key = memoryKey(type, op);
    if (!p?.toolPresets?.[key]?.[name]) return;
    const m = { ...p.toolPresets[key] };
    delete m[name];
    if (Object.keys(m).length) p.toolPresets[key] = m; else delete p.toolPresets[key];
    if (!Object.keys(p.toolPresets).length) delete p.toolPresets;
    this.ui.savePrefs();
  }
  // a preset's settings put on the feature f (only those its kind still has)
  applyPreset(f, op, name) {
    const s = this.presets(f.type, op)[name];
    if (!s) return false;
    const base = settingsOf({ ...M.createFeature(M.newDoc(), f.type, {}), ...s });
    Object.assign(f, base);
    return true;
  }
  count() { return Object.keys(this.ui.prefs?.toolMemory || {}).length; }
}
