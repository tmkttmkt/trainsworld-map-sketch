const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const geomSource = fs.readFileSync(path.join(__dirname, 'geometry.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(__dirname, 'ui.js'), 'utf8');
const sketchSource = fs.readFileSync(path.join(__dirname, 'sketch.js'), 'utf8');

const geom = require('./geometry.js');
const uiMod = require('./ui.js');

function createClassList() {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach(c => set.add(c)),
    remove: (...cs) => cs.forEach(c => set.delete(c)),
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return !!force;
    },
    contains: c => set.has(c),
    toArray: () => Array.from(set)
  };
}

function setup(opts = {}) {
  const api = opts.api !== undefined ? opts.api : true;
  const initialHandlers = opts.handlers || {
    dragPan: true,
    dragRotate: false,
    boxZoom: true,
    doubleClickZoom: true,
    scrollZoom: true
  };

  class MockElement {
    constructor(tag = 'div', attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.style = {};
      this.listeners = [];
      this.children = [];
      this.attrs = { ...attrs };
      this.classList = createClassList();
      this.parentNode = null;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this._rect = { left: 10, top: 20, right: 810, bottom: 620, width: 800, height: 600 };
    }
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      this.listeners.push({ type, fn, capture });
    }
    removeEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
    }
    append(...nodes) {
      for (const n of nodes) {
        n.parentNode = this;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] !== undefined ? this.attrs[k] : null; }
    setPointerCapture(id) { this.capturedId = id; }
    hasPointerCapture(id) { return this.capturedId === id; }
    releasePointerCapture() { this.capturedId = null; }
    getBoundingClientRect() { return { ...this._rect }; }
    fire(type, extra = {}) {
      const ev = {
        type,
        button: 0,
        pointerId: 1,
        clientX: 20,
        clientY: 30,
        target: this,
        defaultPrevented: false,
        stopped: false,
        stoppedImmediate: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.stoppedImmediate = true; this.stopped = true; },
        ...extra
      };
      for (const l of [...this.listeners]) {
        if (l.type === type) {
          l.fn(ev);
          if (ev.stoppedImmediate) break;
        }
      }
      return ev;
    }
    attachShadow() { shadow.parentNode = this; return shadow; }
  }

  const toolBtns = ['freehand', 'polyline', 'curve', 'eraser', 'same-colour'].map(t =>
    new MockElement('button', { 'data-tool': t })
  );
  const swatches = uiMod.PRESET_COLOURS.map(c =>
    new MockElement('button', { 'data-colour': c.hex })
  );

  const singleFields = {
    '.panel': new MockElement('div'),
    '.collapse-btn': new MockElement('button'),
    '.status': new MockElement('p'),
    '.toggle': new MockElement('button'),
    '.undo': new MockElement('button'),
    '.clear': new MockElement('button'),
    '.tools-section': new MockElement('div'),
    '.stroke-section': new MockElement('div'),
    '.eraser-section': new MockElement('div'),
    '.multi-section': new MockElement('div'),
    '.path-section': new MockElement('div'),
    '.edit-hint': new MockElement('p'),
    '.colour-input': Object.assign(new MockElement('input'), { value: '#ff5349' }),
    '.colour-code': new MockElement('span'),
    '.width-input': Object.assign(new MockElement('input'), { value: '4' }),
    '.width-value': new MockElement('span'),
    '.eraser-input': Object.assign(new MockElement('input'), { value: '14' }),
    '.eraser-value': new MockElement('span'),
    '.multi-count': new MockElement('span'),
    '.multi-commit': new MockElement('button'),
    '.multi-back': new MockElement('button'),
    '.multi-cancel': new MockElement('button'),
    '.path-count': new MockElement('span'),
    '.path-apply': new MockElement('button'),
    '.path-cancel': new MockElement('button')
  };

  const shadow = Object.assign(new MockElement('#shadow-root'), {
    mode: 'closed',
    activeElement: null,
    innerHTML: '',
    querySelector: sel => singleFields[sel] || null,
    querySelectorAll: sel => {
      if (sel === '.tool-btn') return toolBtns;
      if (sel === '.swatch') return swatches;
      return [];
    }
  });
  shadow.append(...Object.values(singleFields), ...toolBtns, ...swatches);

  const root = new MockElement('html');
  const mapContainer = new MockElement('div');
  const canvasContainer = new MockElement('div');
  const canvas = new MockElement('canvas');
  mapContainer.append(canvasContainer);
  canvasContainer.append(canvas);
  root.append(mapContainer);

  let offsetX = 0;
  let offsetY = 0;
  let scale = 1;
  let marks = 0;
  let accept = true;
  let confirmations = 0;
  const panCalls = [];
  const mapEventHandlers = {};

  function makeHandler(initial) {
    let enabled = !!initial;
    return {
      isEnabled: () => enabled,
      enable: () => { enabled = true; },
      disable: () => { enabled = false; }
    };
  }

  const mapHandlers = {
    dragPan: makeHandler(initialHandlers.dragPan),
    dragRotate: makeHandler(initialHandlers.dragRotate),
    boxZoom: makeHandler(initialHandlers.boxZoom),
    doubleClickZoom: makeHandler(initialHandlers.doubleClickZoom),
    scrollZoom: makeHandler(initialHandlers.scrollZoom)
  };

  const map = {
    ...mapHandlers,
    getCanvas: () => canvas,
    getCanvasContainer: () => canvasContainer,
    getContainer: () => mapContainer,
    getZoom: () => 12,
    unproject: ([x, y]) => ({ lng: (x - offsetX) / (1000 * scale), lat: (y - offsetY) / (1000 * scale) }),
    project: ([lng, lat]) => ({ x: lng * 1000 * scale + offsetX, y: lat * 1000 * scale + offsetY }),
    panBy: (delta, options) => {
      panCalls.push({ delta, options });
      offsetX -= delta[0];
      offsetY -= delta[1];
    },
    on: (name, fn) => {
      mapEventHandlers[name] = mapEventHandlers[name] || [];
      mapEventHandlers[name].push(fn);
    }
  };

  const winListeners = [];
  const docListeners = [];

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    tw: { map },
    trainsworld: api ? { markModded: () => { marks += 1; } } : {},
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      for (let i = winListeners.length - 1; i >= 0; i--) {
        const l = winListeners[i];
        if (l.type === type && l.fn === fn && l.capture === capture) winListeners.splice(i, 1);
      }
    }
  };

  const documentObj = {
    hidden: false,
    documentElement: root,
    createElement: tag => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
    querySelectorAll: () => [],
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      docListeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      for (let i = docListeners.length - 1; i >= 0; i--) {
        const l = docListeners[i];
        if (l.type === type && l.fn === fn && l.capture === capture) docListeners.splice(i, 1);
      }
    }
  };

  const ctx = {
    window: windowObj,
    document: documentObj,
    confirm: () => { confirmations += 1; return accept; },
    setInterval() { throw new Error('unexpected wait'); },
    clearInterval() {},
    WeakSet,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    Error
  };
  vm.createContext(ctx);
  vm.runInContext(geomSource, ctx);
  vm.runInContext(uiSource, ctx);
  vm.runInContext(sketchSource, ctx);

  const host = root.children.find(c => c.getAttribute('data-tw-map-sketch') === 'panel');
  const svg = canvasContainer.children.find(c => c.tagName === 'SVG');

  // Simulated DOM capture+target+bubble dispatch from window -> mapContainer -> target
  function dispatchThroughDom(target, type, extra = {}) {
    const pathNodes = [];
    let cur = target;
    while (cur) { pathNodes.push(cur); cur = cur.parentNode; }
    pathNodes.push(documentObj, windowObj);
    const insideShadow = pathNodes.includes(shadow);
    if (insideShadow && type === 'keydown') shadow.activeElement = target;

    const ev = {
      type,
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      target,
      defaultPrevented: false,
      stopped: false,
      stoppedImmediate: false,
      composedPath() {
        // Outside a closed root, internals are hidden and target is the host.
        return insideShadow && this.target === host ? pathNodes.slice(pathNodes.indexOf(host)) : pathNodes;
      },
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stoppedImmediate = true; this.stopped = true; },
      ...extra
    };

    const chain = [...pathNodes].reverse(); // window -> document -> ... -> target
    function retarget(node) {
      ev.currentTarget = node;
      ev.target = insideShadow && node !== shadow && !shadow.contains(node) ? host : target;
    }
    // Capture phase
    for (const node of chain) {
      retarget(node);
      const list = node === windowObj ? winListeners : node === documentObj ? docListeners : node.listeners;
      for (const l of [...list]) {
        if (l.type === type && l.capture) {
          l.fn(ev);
          if (ev.stoppedImmediate) return ev;
        }
      }
      if (ev.stopped) return ev;
    }
    // Bubble/target phase
    for (const node of pathNodes) {
      retarget(node);
      const list = node === windowObj ? winListeners : node === documentObj ? docListeners : node.listeners;
      for (const l of [...list]) {
        if (l.type === type && !l.capture) {
          l.fn(ev);
          if (ev.stoppedImmediate) return ev;
        }
      }
      if (ev.stopped) return ev;
    }
    return ev;
  }

  return {
    fields: singleFields,
    toolBtns: Object.fromEntries(toolBtns.map(b => [b.getAttribute('data-tool'), b])),
    swatches: Object.fromEntries(swatches.map(b => [b.getAttribute('data-colour'), b])),
    host,
    window: windowObj,
    document: documentObj,
    createElement: tag => new MockElement(tag),
    shadow,
    svg,
    canvas,
    mapContainer,
    mapHandlers,
    panCalls,
    fireMapEvent(name) { (mapEventHandlers[name] || []).forEach(fn => fn()); },
    dispatchThroughDom,
    fireWindow(type, extra = {}) {
      const ev = { type, key: '', preventDefault() {}, ...extra };
      for (const l of [...winListeners]) {
        if (l.type === type) l.fn(ev);
      }
    },
    setOffset(nx, ny = 0) { offsetX = nx; offsetY = ny; },
    setScale(s) { scale = s; },
    marks: () => marks,
    confirmations: () => confirmations,
    reject() { accept = false; }
  };
}

// 1. Existing baseline contract
test('drawing is opt-in, follows map movement, and returns input to the game', () => {
  const s = setup();
  assert.equal(s.svg.style.pointerEvents, 'none');
  s.reject();
  s.fields['.toggle'].fire('click');
  assert.equal(s.marks(), 0);

  const t = setup();
  t.fields['.toggle'].fire('click');
  assert.equal(t.marks(), 1);
  assert.equal(t.svg.style.pointerEvents, 'auto');

  t.svg.fire('pointerdown', { clientX: 20, clientY: 30 });
  t.svg.fire('pointermove', { clientX: 30, clientY: 40 });
  t.svg.fire('pointerup');
  assert.equal(t.svg.children[0].attrs.points, '10,10 20,20');

  t.setOffset(5, 0);
  t.fireMapEvent('move');
  assert.equal(t.svg.children[0].attrs.points, '15,10 25,20');

  t.fields['.toggle'].fire('click');
  assert.equal(t.svg.style.pointerEvents, 'none');
  t.fields['.undo'].fire('click');
  assert.equal(t.svg.children.length, 0);
});

test('drawing cannot start without the mod registration API', () => {
  const s = setup({ api: false });
  s.fields['.toggle'].fire('click');
  assert.equal(s.svg.style.pointerEvents, 'none');
  assert.match(s.fields['.status'].textContent, /API/);
});

// 2. TW-000009: Capture interception, wheel pass-through, right-drag pan, handler restoration
test('TW-000009: blocks game capture/click/contextmenu in edit mode, allows wheel and host UI, restores only previously enabled handlers', () => {
  const t = setup({
    handlers: { dragPan: true, dragRotate: false, boxZoom: true, doubleClickZoom: false, scrollZoom: true }
  });

  const gameReceived = [];
  for (const ev of ['mousedown', 'click', 'dblclick', 'contextmenu', 'pointerdown', 'wheel', 'touchstart']) {
    t.mapContainer.addEventListener(ev, () => gameReceived.push(ev), { capture: true });
  }

  // Before editing: events pass through to game
  t.dispatchThroughDom(t.canvas, 'mousedown');
  t.dispatchThroughDom(t.canvas, 'click');
  assert.deepEqual(gameReceived, ['mousedown', 'click']);
  gameReceived.length = 0;

  // Enter edit mode
  t.fields['.toggle'].fire('click');
  assert.equal(t.mapHandlers.dragPan.isEnabled(), false);
  assert.equal(t.mapHandlers.boxZoom.isEnabled(), false);
  assert.equal(t.mapHandlers.dragRotate.isEnabled(), false);
  assert.equal(t.mapHandlers.doubleClickZoom.isEnabled(), false);
  assert.equal(t.mapHandlers.scrollZoom.isEnabled(), true);

  // Blocked events never reach mapContainer capture listener
  for (const ev of ['mousedown', 'click', 'dblclick', 'contextmenu', 'pointerdown', 'touchstart']) {
    const dispatched = t.dispatchThroughDom(t.canvas, ev, { button: ev === 'contextmenu' ? 2 : 0 });
    assert.equal(dispatched.defaultPrevented, true, `${ev} should be prevented`);
  }
  assert.deepEqual(gameReceived, []);

  // Wheel passes through for zoom
  t.dispatchThroughDom(t.canvas, 'wheel');
  assert.deepEqual(gameReceived, ['wheel']);

  // Panel host events are not blocked
  const hostEv = t.dispatchThroughDom(t.host, 'click');
  assert.equal(hostEv.defaultPrevented, false);

  // Exit edit mode: restore only originally enabled handlers (never enable dragRotate or doubleClickZoom)
  t.fields['.toggle'].fire('click');
  assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
  assert.equal(t.mapHandlers.boxZoom.isEnabled(), true);
  assert.equal(t.mapHandlers.dragRotate.isEnabled(), false);
  assert.equal(t.mapHandlers.doubleClickZoom.isEnabled(), false);
  assert.equal(t.mapHandlers.scrollZoom.isEnabled(), true);

  // After exit: game receives clicks again
  gameReceived.length = 0;
  t.dispatchThroughDom(t.canvas, 'click');
  assert.deepEqual(gameReceived, ['click']);
});

test('TW-000009: right-drag pans map via panBy and safely interrupts active left-drag drawing without connecting stray line', () => {
  const t = setup();
  t.fields['.toggle'].fire('click');

  // Start left drawing
  t.dispatchThroughDom(t.svg, 'pointerdown', { button: 0, pointerId: 1, clientX: 50, clientY: 60 });
  t.dispatchThroughDom(t.svg, 'pointermove', { button: 0, pointerId: 1, clientX: 70, clientY: 80 });

  // Right mouse interrupts drawing and begins panning
  t.dispatchThroughDom(t.svg, 'pointerdown', { button: 2, pointerId: 2, clientX: 100, clientY: 100 });
  t.dispatchThroughDom(t.svg, 'pointermove', { button: 2, pointerId: 2, clientX: 130, clientY: 120 });
  t.dispatchThroughDom(t.svg, 'pointerup', { button: 2, pointerId: 2, clientX: 130, clientY: 120 });

  assert.equal(t.panCalls.length, 1);
  assert.deepEqual(Array.from(t.panCalls[0].delta), [-30, -20]);
  assert.deepEqual({ ...t.panCalls[0].options }, { animate: false });

  // Stroke was finalized at 2 points before pan, not extended to (130,120)
  const polylines = t.svg.children.filter(c => c.tagName === 'POLYLINE');
  assert.equal(polylines.length, 1);
  const pts = polylines[0].attrs.points.split(' ');
  assert.equal(pts.length, 2);

  // Blur / pointercancel never leaves interaction stuck
  t.dispatchThroughDom(t.svg, 'pointerdown', { button: 0, pointerId: 3, clientX: 200, clientY: 200 });
  t.fireWindow('blur');
  t.dispatchThroughDom(t.svg, 'pointermove', { button: 0, pointerId: 3, clientX: 250, clientY: 250 });
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE').length, 1);
});

// 3. TW-000010: Theme CSS tokens and non-overlapping placement
test('TW-000010: placement avoids topbar, map-sky, and right-side obstacles and clamps to viewport', () => {
  const viewport = { width: 1280, height: 720 };
  const mapRect = { left: 0, top: 44, right: 1280, bottom: 720, width: 1280, height: 676 };
  const obstacles = [
    { left: 0, top: 0, right: 1280, bottom: 44 },       // #topbar
    { left: 980, top: 48, right: 1268, bottom: 108 }    // .map-sky
  ];
  const pos = uiMod.computePanelPlacement(viewport, mapRect, obstacles, { width: 268, height: 220 });
  assert.ok(pos.top >= 116, `expected panel below .map-sky (108+8), got ${pos.top}`);
  assert.ok(pos.left >= 12 && pos.left + 268 <= 1268);

  // Small viewport clamps cleanly
  const small = uiMod.computePanelPlacement({ width: 320, height: 400 }, null, [], { width: 268, height: 220 });
  assert.ok(small.left >= 12 && small.left + 268 <= 320);
  assert.ok(small.top >= 12 && small.top + 220 <= 400);

  // Shadow DOM CSS references TW theme tokens
  const t = setup();
  assert.match(t.shadow.innerHTML, /var\(--bg/);
  assert.match(t.shadow.innerHTML, /var\(--text/);
  assert.match(t.shadow.innerHTML, /var\(--accent/);
  assert.match(t.shadow.innerHTML, /var\(--ui/);
});

// 4. TW-000011: Per-stroke colour and width, existing strokes immutable on setting change
test('TW-000011: colour normalization and per-stroke colour/width isolation', () => {
  assert.equal(geom.normalizeColour('#F0A'), '#ff00aa');
  assert.equal(geom.normalizeColour(' #3498DB '), '#3498db');
  assert.equal(geom.normalizeColour('invalid'), '#ff5349');

  const t = setup();
  t.fields['.toggle'].fire('click');

  // Stroke 1: default #ff5349, width 4
  t.svg.fire('pointerdown', { clientX: 20, clientY: 30 });
  t.svg.fire('pointermove', { clientX: 60, clientY: 30 });
  t.svg.fire('pointerup');

  // Change colour and width
  t.swatches['#3498db'].fire('click');
  t.fields['.width-input'].value = '12';
  t.fields['.width-input'].fire('input', { target: t.fields['.width-input'] });

  // Stroke 2: #3498db, width 12
  t.svg.fire('pointerdown', { clientX: 20, clientY: 80 });
  t.svg.fire('pointermove', { clientX: 60, clientY: 80 });
  t.svg.fire('pointerup');

  const lines = t.svg.children.filter(c => c.tagName === 'POLYLINE');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].attrs.stroke, '#ff5349');
  assert.equal(lines[0].attrs['stroke-width'], '4');
  assert.equal(lines[1].attrs.stroke, '#3498db');
  assert.equal(lines[1].attrs['stroke-width'], '12');
});

// 5. TW-000012: Partial eraser splits sparse segments, preserves untouched strokes, single-step undo
test('TW-000012: partial eraser splits middle of sparse line, leaves untouched stroke by reference, and undoes in one step', () => {
  const idGen = geom.createIdGenerator('s');
  const linearMap = {
    project: ([x, y]) => ({ x, y }),
    unproject: ([x, y]) => ({ lng: x, lat: y })
  };

  const s1 = geom.createStroke(idGen, {
    colour: '#ff5349',
    widthPx: 4,
    metersPerPixel: 2,
    geometry: [[0, 50], [200, 50]]
  });
  const s2 = geom.createStroke(idGen, {
    colour: '#3498db',
    widthPx: 6,
    metersPerPixel: 2,
    geometry: [[0, 180], [200, 180]]
  });

  // Erase vertically across middle of s1 (x=100, y=30..70, radius=10 => Reff=12 => cuts [88, 112])
  const res = geom.eraseStrokesWithCapsule([s1, s2], linearMap, [100, 30], [100, 70], 10, idGen);
  assert.equal(res.changed, true);
  assert.equal(res.strokes.length, 3);

  // Two fragments from s1 with inherited colour/width/mpp and new unique ids
  const fragA = res.strokes[0];
  const fragB = res.strokes[1];
  assert.notEqual(fragA.id, s1.id);
  assert.notEqual(fragB.id, s1.id);
  assert.notEqual(fragA.id, fragB.id);
  assert.equal(fragA.colour, '#ff5349');
  assert.equal(fragA.widthPx, 4);
  assert.equal(fragA.metersPerPixel, 2);
  assert.ok(Math.abs(fragA.geometry[0][0] - 0) < 1e-6);
  assert.ok(Math.abs(fragA.geometry[1][0] - 88) < 1e-3);
  assert.ok(Math.abs(fragB.geometry[0][0] - 112) < 1e-3);
  assert.ok(Math.abs(fragB.geometry[1][0] - 200) < 1e-6);

  // Untouched stroke s2 is exact same object reference (no coordinate re-unproject drift)
  assert.strictEqual(res.strokes[2], s2);

  // End-to-end UI eraser + Undo test
  const t = setup();
  t.fields['.toggle'].fire('click');
  t.svg.fire('pointerdown', { clientX: 20, clientY: 70 });
  t.svg.fire('pointermove', { clientX: 220, clientY: 70 });
  t.svg.fire('pointerup');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE').length, 1);

  t.toolBtns.eraser.fire('click');
  t.svg.fire('pointerdown', { clientX: 120, clientY: 50 });
  t.svg.fire('pointermove', { clientX: 120, clientY: 90 });
  t.svg.fire('pointerup');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE').length, 2);

  // Single undo restores original single stroke
  t.fields['.undo'].fire('click');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE').length, 1);
});

// 6. TW-000013: Zoom-independent endpoint-connected same-colour path erase
test('TW-000013: same-colour path follows endpoint continuation only, ignores X-crossing/different colour, resolves T-branch deterministically, stops on loop', () => {
  // 1 degree lat ~= 111,195 m. 0.0001 deg ~= 11.12 m.
  // Use mpp=1, widthPx=4 => w_m=4, T_m = (4+4)/2 + 6*1 = 10 m.
  const make = (id, colour, geometry, widthPx = 4, mpp = 1) => ({
    id, colour, widthPx, metersPerPixel: mpp, geometry
  });

  // Chain A -> B -> C (straight east, gap ~2m <= 10m)
  const a = make('s-1', '#ff5349', [[0.0000, 0], [0.0010, 0]]);
  const b = make('s-2', '#ff5349', [[0.00102, 0], [0.0020, 0]]);
  const c = make('s-3', '#ff5349', [[0.00202, 0], [0.0030, 0]]);
  // Different colour touching C's end
  const diffColour = make('s-4', '#3498db', [[0.00302, 0], [0.0040, 0]]);
  // X-crossing same colour crossing middle of B (no endpoint near B's ends)
  const xCross = make('s-5', '#ff5349', [[0.0015, -0.001], [0.0015, 0.001]]);
  // T-branch at B's end turning 35 deg north (still <= 60 deg, but C is 0 deg so C must win!)
  const tBranch = make('s-6', '#ff5349', [[0.00202, 0], [0.0028, 0.00056]]);
  // Distant same colour
  const distant = make('s-7', '#ff5349', [[0.0100, 0], [0.0110, 0]]);

  const all = [a, b, c, diffColour, xCross, tBranch, distant];
  const pathIds = geom.findConnectedSameColourPath(all, 's-2');
  assert.deepEqual(pathIds, ['s-1', 's-2', 's-3']);

  // Closed loop of 8 gentle-turning segments (each turn 45 deg <= 60 deg)
  const oct = [];
  const R = 0.001;
  for (let i = 0; i < 8; i++) {
    const a0 = (i * Math.PI) / 4;
    const a1 = ((i + 1) * Math.PI) / 4;
    oct.push(make(`loop-${i}`, '#2ecc71', [
      [R * Math.cos(a0), R * Math.sin(a0)],
      [R * Math.cos(a1), R * Math.sin(a1)]
    ]));
  }
  const loopPath = geom.findConnectedSameColourPath(oct, 'loop-0');
  assert.equal(loopPath.length, 8);
  assert.equal(new Set(loopPath).size, 8);

  // Two-step UI preview + zoom invariance + apply + undo
  const t = setup();
  t.fields['.toggle'].fire('click');
  // Draw two connected red strokes and one blue stroke
  t.svg.fire('pointerdown', { clientX: 20, clientY: 50 });
  t.svg.fire('pointermove', { clientX: 70, clientY: 50 });
  t.svg.fire('pointerup');
  t.svg.fire('pointerdown', { clientX: 72, clientY: 50 });
  t.svg.fire('pointermove', { clientX: 120, clientY: 50 });
  t.svg.fire('pointerup');
  t.swatches['#3498db'].fire('click');
  t.svg.fire('pointerdown', { clientX: 122, clientY: 50 });
  t.svg.fire('pointermove', { clientX: 170, clientY: 50 });
  t.svg.fire('pointerup');

  t.toolBtns['same-colour'].fire('click');
  // Click on first red stroke at zoom scale 1 -> preview highlights 2 strokes, does not delete yet
  t.svg.fire('pointerdown', { clientX: 40, clientY: 50 });
  assert.equal(t.fields['.path-count'].textContent, '2 本');
  assert.equal(t.fields['.path-apply'].disabled, false);
  const highlights = t.svg.children.filter(c => c.attrs['data-role'] === 'path-highlight');
  assert.equal(highlights.length, 2);

  // Change zoom scale to 0.25 (zoomed far out) and re-click: same 2 strokes selected (zoom-independent)
  t.setScale(0.25);
  t.fireMapEvent('move');
  t.svg.fire('pointerdown', { clientX: 10 + 30 * 0.25, clientY: 20 + 30 * 0.25 });
  assert.equal(t.fields['.path-count'].textContent, '2 本');

  // Apply erases only the 2 red strokes, leaves blue stroke
  t.fields['.path-apply'].fire('click');
  const remaining = t.svg.children.filter(c => c.tagName === 'POLYLINE');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].attrs.stroke, '#3498db');

  // Undo restores both erased strokes in one step
  t.fields['.undo'].fire('click');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE').length, 3);
});

// 7. TW-000015: Multi-point polyline and Catmull-Rom smooth curve
test('TW-000015: multi-point polyline and smooth curve support add, step-back, cancel, commit, and partial erase', () => {
  const t = setup();
  t.fields['.toggle'].fire('click');

  // Polyline with 3 points, step back 1, add 1, commit
  t.toolBtns.polyline.fire('click');
  t.svg.fire('pointerdown', { clientX: 20, clientY: 40 });
  t.svg.fire('pointerdown', { clientX: 80, clientY: 40 });
  t.svg.fire('pointerdown', { clientX: 80, clientY: 100 });
  assert.equal(t.fields['.multi-count'].textContent, '3 点');
  t.fields['.multi-back'].fire('click');
  assert.equal(t.fields['.multi-count'].textContent, '2 点');
  t.svg.fire('pointerdown', { clientX: 120, clientY: 80 });
  t.fields['.multi-commit'].fire('click');
  assert.equal(t.fields['.multi-count'].textContent, '0 点');

  let committed = t.svg.children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id']);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].attrs.points.split(' ').length, 3);

  // Smooth curve with 3 control points -> sampled into > 3 points and passes through control points
  t.toolBtns.curve.fire('click');
  t.svg.fire('pointerdown', { clientX: 20, clientY: 160 });
  t.svg.fire('pointerdown', { clientX: 100, clientY: 120 });
  t.svg.fire('pointerdown', { clientX: 180, clientY: 160 });
  t.fields['.multi-commit'].fire('click');

  committed = t.svg.children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id']);
  assert.equal(committed.length, 2);
  const curvePts = committed[1].attrs.points.split(' ');
  assert.ok(curvePts.length > 10, `expected smooth curve samples, got ${curvePts.length}`);

  // Cancel discards draft
  t.svg.fire('pointerdown', { clientX: 30, clientY: 200 });
  t.svg.fire('pointerdown', { clientX: 90, clientY: 200 });
  t.fields['.multi-cancel'].fire('click');
  assert.equal(t.fields['.multi-count'].textContent, '0 点');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id']).length, 2);

  // Partial eraser works consistently on committed curve
  t.toolBtns.eraser.fire('click');
  t.svg.fire('pointerdown', { clientX: 100, clientY: 100 });
  t.svg.fire('pointermove', { clientX: 100, clientY: 140 });
  t.svg.fire('pointerup');
  assert.equal(t.svg.children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id']).length, 3);
});

function committedLines(t) {
  return t.svg.children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id'] && !c.attrs['data-role']);
}

function drawLine(t, x1 = 20, y1 = 40, x2 = 100, y2 = 40) {
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: x1, clientY: y1 });
  t.dispatchThroughDom(t.svg, 'pointermove', { clientX: x2, clientY: y2 });
  t.dispatchThroughDom(t.svg, 'pointerup');
}

test('TW-000009 regression: capture owns Undo/Redo even with no history and releases ordinary keys and all keys on exit', () => {
  const t = setup();
  const gameKeys = [];
  // Same ordering as the reported P1: game window bubble listener exists first.
  t.window.addEventListener('keydown', e => gameKeys.push([e.key, e.defaultPrevented]));
  const capturedByGame = [];
  t.document.addEventListener('keydown', e => capturedByGame.push(e.key), { capture: true });
  t.fields['.toggle'].fire('click');
  drawLine(t);
  assert.equal(committedLines(t).length, 1);
  const undo = t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true });
  assert.equal(undo.defaultPrevented, true);
  assert.equal(committedLines(t).length, 0);
  assert.deepEqual(gameKeys, []);
  assert.deepEqual(capturedByGame, []);

  for (const shortcut of [
    { key: 'z', ctrlKey: true }, { key: 'Z', metaKey: true },
    { key: 'z', ctrlKey: true, shiftKey: true }, { key: 'Z', metaKey: true, shiftKey: true },
    { key: 'y', ctrlKey: true }
  ]) {
    assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', shortcut).defaultPrevented, true);
  }
  assert.deepEqual(gameKeys, []);
  assert.deepEqual(capturedByGame, []);

  for (const key of ['a', '+', 'Escape']) {
    assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key }).defaultPrevented, false);
  }
  assert.deepEqual(gameKeys.map(k => k[0]), ['a', '+', 'Escape']);
  t.fields['.toggle'].fire('click');
  gameKeys.length = 0;
  assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual(gameKeys, [['z', false]]);
  // Rebinding does not leave a stale key listener behind.
  t.fields['.toggle'].fire('click');
  t.fields['.toggle'].fire('click');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Enter' });
  assert.deepEqual(gameKeys, [['z', false], ['Enter', false]]);
});

test('TW-000009/15 regression: multi-point keys are consumed in capture, including empty drafts, while unrelated keys pass', () => {
  for (const mode of ['polyline', 'curve']) {
    const t = setup();
    const gameKeys = [];
    t.window.addEventListener('keydown', e => gameKeys.push(e.key));
    t.fields['.toggle'].fire('click');
    t.toolBtns[mode].fire('click');
    for (const key of ['Enter', 'Backspace', 'Escape']) {
      assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key }).defaultPrevented, true);
    }
    const point = (clientX, clientY) => t.dispatchThroughDom(t.svg, 'pointerdown', { clientX, clientY });
    point(20, 40); point(80, 40); point(100, 60);
    t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Backspace' });
    assert.equal(t.fields['.multi-count'].textContent, '2 点');
    t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Enter' });
    assert.equal(committedLines(t).length, 1);
    point(20, 80);
    t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
    assert.equal(t.fields['.multi-count'].textContent, '0 点');
    assert.deepEqual(gameKeys, []);
    t.dispatchThroughDom(t.canvas, 'keydown', { key: 'x' });
    assert.deepEqual(gameKeys, ['x']);
  }
});

test('TW-000009 regression: closed-shadow native inputs retain key targets/defaults without reaching game or sketch Undo', () => {
  const t = setup();
  const gameKeys = [];
  const outsideTargets = [];
  t.window.addEventListener('keydown', e => gameKeys.push(e.key));
  t.window.addEventListener('keydown', e => {
    outsideTargets.push(e.target);
    assert.equal(e.composedPath().includes(t.shadow), false);
  }, { capture: true });
  t.fields['.toggle'].fire('click');
  drawLine(t);
  t.toolBtns.polyline.fire('click');
  const nativeNodes = ['input', 'textarea', 'select', 'div'].map(tag => t.createElement(tag));
  nativeNodes[3].setAttribute('contenteditable', 'true');
  const nestedEditable = t.createElement('span');
  nativeNodes[3].append(nestedEditable);
  t.shadow.append(...nativeNodes);
  nativeNodes.push(nestedEditable, t.fields['.width-input']);
  const keys = [
    { key: 'z', ctrlKey: true }, { key: 'z', ctrlKey: true, shiftKey: true },
    { key: 'y', ctrlKey: true }, { key: 'Enter' }, { key: 'Backspace' },
    { key: 'Escape' }, { key: 'ArrowRight' }, { key: 'a' }
  ];
  for (const node of nativeNodes) {
    let atTarget = 0;
    node.addEventListener('keydown', () => { atTarget += 1; });
    for (const key of keys) {
      const ev = t.dispatchThroughDom(node, 'keydown', key);
      assert.equal(ev.defaultPrevented, false, `${node.tagName}: native ${key.key} must remain enabled`);
    }
    assert.equal(atTarget, keys.length);
  }
  assert.equal(outsideTargets.length, nativeNodes.length * keys.length);
  assert.ok(outsideTargets.every(target => target === t.host));
  assert.deepEqual(gameKeys, []);
  assert.equal(committedLines(t).length, 1);
  // Enter on a panel button is also a native activation, not a multi-point commit.
  const buttonKey = t.dispatchThroughDom(t.fields['.multi-cancel'], 'keydown', { key: 'Enter' });
  assert.equal(buttonKey.defaultPrevented, false);
  assert.deepEqual(gameKeys, []);
  t.fields['.toggle'].fire('click');
  t.dispatchThroughDom(nativeNodes[0], 'keydown', { key: 'z', ctrlKey: true });
  assert.deepEqual(gameKeys, ['z']);
});

test('TW-000015 regression: complete double-click sequences create neither duplicate final vertices nor zero-length strokes', () => {
  for (const mode of ['polyline', 'curve']) {
    for (const jitter of [0, 1]) {
      const t = setup();
      t.fields['.toggle'].fire('click');
      t.toolBtns[mode].fire('click');
      function click(x, y, count = 1) {
        t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: x, clientY: y, detail: 0 });
        t.dispatchThroughDom(t.svg, 'pointerup', { clientX: x, clientY: y });
        t.dispatchThroughDom(t.svg, 'click', { clientX: x, clientY: y, detail: count });
      }
      function doubleClick(x, y) {
        click(x, y);
        click(x + jitter, y + jitter, 2);
        t.dispatchThroughDom(t.svg, 'dblclick', { clientX: x + jitter, clientY: y + jitter, detail: 2 });
      }
      doubleClick(20, 40);
      assert.equal(committedLines(t).length, 0);
      assert.equal(t.fields['.undo'].disabled, true);
      assert.equal(t.fields['.multi-count'].textContent, '1 点');
      doubleClick(80, 40);
      assert.equal(committedLines(t).length, 1);
      assert.equal(committedLines(t)[0].attrs.points, '10,20 70,20');
      assert.equal(t.fields['.multi-count'].textContent, '0 点');
      t.fields['.undo'].fire('click');
      assert.equal(committedLines(t).length, 0);
    }
  }
});

test('TW-000012/13 regression: erased gaps cannot snap closed at mismatched zoom; original ends and newly drawn bridges still connect', () => {
  const ids = geom.createIdGenerator('gap');
  const metresPerDegree = geom.haversineMeters([0, 0], [1, 0]);
  let zoomScale = 20;
  const map = {
    project: ([x, y]) => ({ x: x * metresPerDegree * zoomScale, y: y * metresPerDegree * zoomScale }),
    unproject: ([x, y]) => ({ lng: x / (metresPerDegree * zoomScale), lat: y / (metresPerDegree * zoomScale) })
  };
  const make = (fromM, toM) => geom.createStroke(ids, {
    colour: '#f00', widthPx: 4, metersPerPixel: 1,
    geometry: [[fromM / metresPerDegree, 0], [toM / metresPerDegree, 0]]
  });
  const original = make(0, 400);
  const neighbour = make(400, 500);
  const before = geom.cloneStrokes([original, neighbour]);
  const cut = geom.eraseStrokesWithCapsule([original, neighbour], map, [4000, -20], [4000, 20], 4, ids);
  assert.equal(cut.strokes.length, 3);
  let [left, right] = cut.strokes;
  // Actual erased gap is 0.6m, much smaller than the original connection tolerance (10m).
  assert.ok(geom.haversineMeters(left.geometry.at(-1), right.geometry[0]) < 1);
  assert.deepEqual(geom.findConnectedSameColourPath(cut.strokes, left.id), [left.id]);
  assert.deepEqual(geom.findConnectedSameColourPath(cut.strokes, right.id), [right.id, neighbour.id]);
  assert.strictEqual(cut.strokes[2], neighbour);
  for (zoomScale of [0.5, 1, 50]) {
    assert.deepEqual(geom.findConnectedSameColourPath(cut.strokes, left.id), [left.id]);
  }
  // Snapshots preserve boundary metadata, independently of the original arrays.
  const cloned = geom.cloneStrokes(cut.strokes);
  assert.deepEqual(cloned[0].endpointBlocks, left.endpointBlocks);
  assert.notStrictEqual(cloned[0].endpointBlocks.end, left.endpointBlocks.end);
  // A subsequent trim keeps the root provenance, so splitting again cannot heal the gap.
  zoomScale = 20;
  const recut = geom.eraseStrokesWithCapsule(cloned, map, [3990, 0], [3990, 0], 4, ids);
  [left, right] = recut.strokes;
  assert.equal(left.sourceId, original.id);
  assert.deepEqual(geom.findConnectedSameColourPath(recut.strokes, left.id), [left.id]);
  const bridge = geom.createStroke(ids, {
    colour: '#ff0000', widthPx: 4, metersPerPixel: 0.05,
    geometry: [left.geometry.at(-1), right.geometry[0]]
  });
  assert.deepEqual(geom.findConnectedSameColourPath([...recut.strokes, bridge], left.id),
    [left.id, bridge.id, right.id, neighbour.id]);
  assert.deepEqual(geom.findConnectedSameColourPath(before, original.id), [original.id, neighbour.id]);
});

test('MOD regression: idempotent API is rechecked at gesture/commit/start boundaries after game changes, never each move', () => {
  const t = setup();
  const markedGames = new Set();
  let game = 'A';
  let calls = 0;
  t.window.trainsworld.markModded = name => {
    assert.equal(name, 'Map Sketch');
    calls += 1;
    markedGames.add(game);
  };
  t.fields['.toggle'].fire('click');
  assert.equal(t.confirmations(), 1);
  assert.equal(calls, 1);
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  const afterDown = calls;
  for (let x = 30; x <= 100; x += 10) {
    t.dispatchThroughDom(t.svg, 'pointermove', { clientX: x, clientY: 40 });
  }
  assert.equal(calls, afterDown);
  game = 'B'; // Same API and map object, switched while a gesture is active.
  t.dispatchThroughDom(t.svg, 'pointerup');
  assert.equal(markedGames.has('B'), true);
  game = 'C'; // Switched while editing remains enabled.
  drawLine(t, 20, 80, 100, 80);
  assert.equal(markedGames.has('C'), true);
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 120 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 100, clientY: 120 });
  game = 'D';
  t.fields['.multi-commit'].fire('click');
  assert.equal(markedGames.has('D'), true);
  t.fields['.toggle'].fire('click');
  game = 'E';
  t.fields['.toggle'].fire('click');
  assert.equal(markedGames.has('E'), true);
  assert.equal(t.confirmations(), 1);
  assert.equal(committedLines(t).length, 3);
});

test('MOD regression: missing/throwing/refusing API prevents new strokes, active commits, and editing entry without losing consent', () => {
  const failures = [undefined, () => { throw new Error('unavailable'); }, () => false];
  for (const failure of failures) {
    const t = setup();
    t.fields['.toggle'].fire('click');
    drawLine(t);
    t.window.trainsworld.markModded = failure;
    drawLine(t, 20, 80, 100, 80);
    assert.equal(committedLines(t).length, 1);
    t.fields['.toggle'].fire('click');
    t.fields['.toggle'].fire('click');
    assert.equal(t.svg.style.pointerEvents, 'none');
    assert.match(t.fields['.status'].textContent, /MOD登録/);
    assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
    t.window.trainsworld.markModded = () => {};
    t.fields['.toggle'].fire('click');
    assert.equal(t.svg.style.pointerEvents, 'auto');
    // Fail between freehand down and up: discard the unregistered draft.
    t.dispatchThroughDom(t.svg, 'pointerdown');
    t.dispatchThroughDom(t.svg, 'pointermove', { clientX: 100, clientY: 40 });
    t.window.trainsworld.markModded = failure;
    t.dispatchThroughDom(t.svg, 'pointerup');
    assert.equal(committedLines(t).length, 1);
    // Fail between multi-point entry and commit: do not commit or add Undo.
    t.window.trainsworld.markModded = () => {};
    t.toolBtns.polyline.fire('click');
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 120 });
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 100, clientY: 120 });
    t.window.trainsworld.markModded = failure;
    t.fields['.multi-commit'].fire('click');
    assert.equal(committedLines(t).length, 1);
    assert.equal(t.fields['.multi-count'].textContent, '2 点');
    assert.equal(t.confirmations(), 1);
  }
});
