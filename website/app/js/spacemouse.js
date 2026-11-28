// 3D mice (a SpaceMouse and the like; GitHub issue 24): the view panned, zoomed and turned while the cap is pushed,
// pulled, tilted or twisted, as with the mouse (cadcontrols.js); its buttons fit the view. The Windows app reads the
// device on its desktop side (spacemouse.py: the app's browser can't ask for a device); the browser version through
// WebHID (Chrome or Edge asks which device the first time). Off until Settings ▸ Display ▸ 3D mouse turns it on.
//
// Its axes as the devices send them (counts, about ±350 at full push): t = [x right, y toward you, z down],
// r = [tilt forward, tilt sideways, twist].
import { platform } from './platform.js';

const FILTERS = [{ vendorId: 0x256f }, { vendorId: 0x046d }];
const DEAD = 12;     // (counts: a cap at rest reads a little off zero)
const FULL = 350;    // (counts at full push)
const SPEEDS = { slow: 0.5, normal: 1, fast: 2 };

// One input report (WebHID: its id and data) into st, as spacemouse.py's parse_report
export function parseReport(id, dv, st) {
  const i16 = (k) => (dv.byteLength >= 2 * k + 2 ? dv.getInt16(2 * k, true) : 0);
  if (id === 1) { st.t = [i16(0), i16(1), i16(2)]; if (dv.byteLength >= 12) st.r = [i16(3), i16(4), i16(5)]; }
  else if (id === 2) st.r = [i16(0), i16(1), i16(2)];
  else if (id === 3) st.buttons = dv.byteLength >= 4 ? dv.getUint32(0, true) : dv.byteLength ? dv.getUint8(0) : 0;
  else return false;
  return true;
}

// The view moved by st over dt seconds: at full push about 700 pixels a second of pan, 2.5 times zoom and 90° of turn.
// speed: the setting's factor; reverse: the camera moves as the cap does (the model the other way)
export function moveView(c, st, dt, speed = 1, reverse = false, at = null) {
  const v = (x) => (Math.abs(x) <= DEAD ? 0 : (x - Math.sign(x) * DEAD) / (FULL - DEAD));
  const [tx, ty, tz] = st.t.map(v), [rx, ry, rz] = st.r.map(v), k = (reverse ? -1 : 1) * speed * dt;
  if (!(tx || ty || tz || rx || ry || rz)) return false;
  if (tx || tz) c.pan(tx * 700 * k, tz * 700 * k);
  if (ty) c.zoomAt(Math.exp(-ty * Math.log(2.5) * k), at?.x, at?.y);
  if (rx || rz) c.rotateScreen(rz * (Math.PI / 2) * k, rx * (Math.PI / 2) * k);
  if (ry) c.roll(-ry * (Math.PI / 2) * k);
  return true;
}

export class SpaceMouse {
  constructor(app) {
    this.app = app;
    this.st = { t: [0, 0, 0], r: [0, 0, 0], buttons: 0 };
    this.name = null;
    this.source = null; // 'desktop' | 'webhid'
    this.raf = null;
  }
  prefs() { return this.app.ui.prefs || {}; }
  supported() { return !!(platform.desktop || navigator.hid); }
  // Started when turned on: the desktop side's device, or a WebHID device allowed before. The name, or null.
  async start() {
    if (this.name) return this.name;
    if (platform.desktop) {
      this.name = await platform.spaceMouseStart().catch(() => null);
      if (this.name) this.source = 'desktop';
    } else if (navigator.hid) {
      const d = (await navigator.hid.getDevices().catch(() => [])).find((x) => FILTERS.some((f) => f.vendorId === x.vendorId));
      if (d) await this.useHid(d);
    }
    if (this.name) this.loop();
    return this.name;
  }
  // The browser version: a device chosen (Chrome or Edge asks; a click is needed for that)
  async choose() {
    if (!navigator.hid) return null;
    const [d] = await navigator.hid.requestDevice({ filters: FILTERS });
    if (!d) return null;
    await this.useHid(d);
    this.loop();
    return this.name;
  }
  async useHid(d) {
    if (!d.opened) await d.open();
    d.oninputreport = (e) => parseReport(e.reportId, e.data, this.st);
    this.hid = d;
    this.name = d.productName || '3D mouse';
    this.source = 'webhid';
  }
  stop() {
    cancelAnimationFrame(this.raf); this.raf = null;
    if (this.hid) { this.hid.oninputreport = null; this.hid.close().catch(() => {}); this.hid = null; }
    this.name = null; this.source = null;
    this.st = { t: [0, 0, 0], r: [0, 0, 0], buttons: 0 };
  }
  // Each frame: the latest axes (the desktop side asked a few times a second at most while the cap rests) moving the
  // view in front, and a button let go fitting it
  loop() {
    cancelAnimationFrame(this.raf);
    let last = performance.now(), asked = 0, buttons = 0;
    const frame = async (now) => {
      this.raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (this.source === 'desktop' && !this.asking && now - asked > 30) {
        this.asking = true; asked = now;
        try {
          const s = await platform.spaceMouseState();
          if (s && !s.name) { this.app.status('The 3D mouse was unplugged.'); this.stop(); return; }
          if (s) Object.assign(this.st, { t: s.t, r: s.r, buttons: s.buttons });
        } catch { /* (asked again next frame) */ } finally { this.asking = false; }
      }
      const vp = this.app.viewport, c = vp?.controls;
      if (!c || document.querySelector('.modal-back')) return;
      const r = vp.canvas.getBoundingClientRect();
      const p = this.prefs();
      if (moveView(c, this.st, dt, SPEEDS[p.spaceMouseSpeed] || 1, !!p.spaceMouseReverse, { x: r.left + r.width / 2, y: r.top + r.height / 2 })) vp.requestRender?.();
      // (a button let go: the view fitted)
      if (buttons && !this.st.buttons) vp.zoomToFit?.();
      buttons = this.st.buttons;
    };
    this.raf = requestAnimationFrame(frame);
  }
}
