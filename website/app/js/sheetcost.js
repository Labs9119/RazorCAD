// Sheet metal: the stock sheets flat patterns are cut from (a flat bigger than every one is flagged: split it, or
// cut it from coil), and a cost estimate of a sheet metal part from what making it takes: the material it is cut
// from, the cut length and the pierces (a laser's time), the bends (a press brake's) and a setup each part.
// Both are kept in the settings (Settings ▸ Sheet Metal).

export const STOCK_DEFAULT = [[1200, 2400], [1500, 3000]];
export const COST_DEFAULT = { perKg: 0, perM: 0, perPierce: 0, perBend: 0, setup: 0, gross: true, currency: '$' };

// the stock sheets [[w, l]] (each w ≤ l), smallest first
export function stockSheets(prefs) {
  const s = Array.isArray(prefs?.stockSheets) ? prefs.stockSheets : STOCK_DEFAULT;
  return s.map(([a, b]) => [Math.min(+a, +b), Math.max(+a, +b)]).filter(([a, b]) => a > 0 && b > 0).sort((x, y) => x[0] * x[1] - y[0] * y[1]);
}
export const sheetMargin = (prefs) => (Number.isFinite(+prefs?.sheetMargin) ? Math.max(0, +prefs.sheetMargin) : 0);

// "1200 x 2400, 1500 x 3000" ⇄ [[1200, 2400], [1500, 3000]]
export const sheetsText = (list) => list.map(([a, b]) => `${+a} x ${+b}`).join(', ');
export function parseSheets(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;]+/)) {
    if (!part.trim()) continue;
    const m = part.trim().match(/^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)$/i);
    if (!m) return null;
    out.push([Math.min(+m[1], +m[2]), Math.max(+m[1], +m[2])]);
  }
  return out;
}

// The smallest stock sheet a flat of size [x, y] fits on (either way round), margin clear all round:
// { fits, sheet: [w, l] | null, largest }
export function fitSheet(size, sheets, margin = 0) {
  const a = Math.min(size[0], size[1]) + 2 * margin, b = Math.max(size[0], size[1]) + 2 * margin;
  const fit = sheets.find(([w, l]) => a <= w + 1e-6 && b <= l + 1e-6) || null;
  return { fits: !!fit, sheet: fit, largest: sheets.at(-1) || null };
}
export function fitText(size, sheets, margin = 0) {
  if (!sheets.length) return null;
  const r = fitSheet(size, sheets, margin), f = (n) => +(+n).toFixed(1);
  if (r.fits) return { ok: true, text: `Fits a ${f(r.sheet[0])} × ${f(r.sheet[1])} sheet` };
  return { ok: false, text: `⚠ Bigger than the largest stock sheet (${f(r.largest[0])} × ${f(r.largest[1])}${margin ? `, ${f(margin)} margin` : ''}): split it into parts, or cut it from coil` };
}

export function costRates(prefs) { return { ...COST_DEFAULT, ...(prefs?.sheetCost || {}) }; }
export const hasRates = (r) => ['perKg', 'perM', 'perPierce', 'perBend', 'setup'].some((k) => +r[k] > 0);

// The cost of one part. info: the body's sheet summary (sheetInfo: t, bends, flatSize, flatArea, cutLength,
// pierces); density g/cm³. Material by the flat's area (net) or the rectangle round it (gross: what is cut from the
// sheet). Returns { lines: [[label, quantity text, cost]], total, massKg }
export function partCost(info, density, rates) {
  const r = { ...COST_DEFAULT, ...rates }, d = density || 7.85;
  const area = r.gross ? info.flatSize[0] * info.flatSize[1] : info.flatArea;
  const massKg = (area * info.t * d) / 1e6;
  const cutM = (info.cutLength || 0) / 1000;
  const lines = [
    ['Material', `${+massKg.toFixed(3)} kg (${r.gross ? 'the flat\'s rectangle' : 'the flat'} × ${+(+info.t).toFixed(3)} mm × ${+d.toFixed(3)} g/cm³)`, massKg * r.perKg],
    ['Cutting', `${+cutM.toFixed(3)} m`, cutM * r.perM],
    ['Pierces', `${info.pierces || 0}`, (info.pierces || 0) * r.perPierce],
    ['Bends', `${info.bends || 0}`, (info.bends || 0) * r.perBend],
    ['Setup', '1', +r.setup || 0],
  ];
  return { lines, total: lines.reduce((s, l) => s + l[2], 0), massKg };
}

const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// rows: [{ name, qty, info, density }] → CSV text, a row each and a total
export function costCSV(rows, rates) {
  const r = { ...COST_DEFAULT, ...rates };
  const head = ['Part', 'Quantity', 'Thickness (mm)', 'Flat X (mm)', 'Flat Y (mm)', 'Mass (kg)', 'Cut length (m)', 'Pierces', 'Bends', `Material (${r.currency})`, `Cutting (${r.currency})`, `Pierces (${r.currency})`, `Bends (${r.currency})`, `Setup (${r.currency})`, `Each (${r.currency})`, `Total (${r.currency})`];
  const out = [head.map(csvCell).join(',')];
  let sum = 0;
  for (const row of rows) {
    const c = partCost(row.info, row.density, r), q = row.qty || 1, i = row.info;
    sum += c.total * q;
    out.push([row.name, q, i.t, +i.flatSize[0].toFixed(2), +i.flatSize[1].toFixed(2), +c.massKg.toFixed(4), +((i.cutLength || 0) / 1000).toFixed(4), i.pierces || 0, i.bends || 0, ...c.lines.map((l) => +l[2].toFixed(2)), +c.total.toFixed(2), +(c.total * q).toFixed(2)].map(csvCell).join(','));
  }
  out.push(['Total', '', '', '', '', '', '', '', '', '', '', '', '', '', '', +sum.toFixed(2)].map(csvCell).join(','));
  return out.join('\r\n') + '\r\n';
}

// The blank of a drawn (deep drawn) round part: its area stays the same as it is drawn (the thickness kept), so the
// blank's diameter is from the part's volume / thickness, or for a plain cup (diameter d, height h, bottom corner
// radius r: all to the middle of the wall) D = √(d² + 4dh − 1.72dr − 0.56r²). trim: added all round, for the
// earing trimmed off. Draws: the first one takes the blank down by the limiting draw ratio (D / d at most, about 2
// for mild steel, 1.8 to 2.2 by material), each redraw by the redraw ratio (about 1.25).
export const blankFromVolume = (V, t, trim = 0) => Math.sqrt((4 * V) / (Math.PI * t)) + 2 * trim;
export function blankForCup(d, h, r = 0, trim = 0) {
  const x = d * d + 4 * d * h - 1.72 * d * r - 0.56 * r * r;
  return (x > 0 ? Math.sqrt(x) : NaN) + 2 * trim;
}
// the diameters after each draw (the last d), or [] when the blank is not bigger than the part
export function drawStages(D, d, ldr = 2, redraw = 1.25) {
  if (!(D > d) || !(ldr > 1) || !(redraw > 1)) return D > 0 && d > 0 ? [d] : [];
  const out = [];
  let cur = D / ldr;
  if (cur <= d) return [d];
  out.push(cur);
  while (out.length < 20) { cur /= redraw; if (cur <= d) { out.push(d); break; } out.push(cur); }
  return out;
}
