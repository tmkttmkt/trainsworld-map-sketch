const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const geomSource = fs.readFileSync(path.join(__dirname, 'geometry.js'), 'utf8');
const planSource = fs.readFileSync(path.join(__dirname, 'plan.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(__dirname, 'ui.js'), 'utf8');
const sketchSource = fs.readFileSync(path.join(__dirname, 'sketch.js'), 'utf8');

const geom = require('./geometry.js');
const planMod = require('./plan.js');
const uiMod = require('./ui.js');

// Ground-metre fixtures around the equator, independent of screen zoom.
const joinGeo = ([x, y]) => [x / 111195.0802335329, y / 111195.0802335329];
function joinStroke(id, pts) {
  return { id, sourceId:id, colour:'#16a6c7', widthPx:4, metersPerPixel:20, geometry:pts.map(joinGeo) };
}
const joinLeft = [[-1500,100],[-1000,0],[-500,0],[90,0],[95,0],[100,0]];
const joinRight = [[40,100],[45,99],[60,95],[80,80],[400,0],[900,-60],[1600,-60]];

test('near endpoints of selected separate strokes become one midpoint without a backward connector', () => {
  const strokes=[joinStroke('left',joinLeft),joinStroke('right',joinRight)];
  const original=JSON.stringify(strokes);
  for(const s of strokes) { for(const p of s.geometry) Object.freeze(p); Object.freeze(s.geometry); Object.freeze(s); }
  const ids=geom.findConnectedSameColourPath(strokes,'left');
  assert.deepEqual(ids,['left','right']);
  const result=planMod.assembleOrderedPath(strokes,ids);
  assert.equal(result.joinAdjustments.length,1);
  const j=result.joinAdjustments[0];
  const expected=joinGeo([70,50]);
  assert.ok(Math.hypot(j.midpoint[0]-expected[0],j.midpoint[1]-expected[1])*111195.0802335329<0.001);
  assert.ok(j.removed>2,'dense end samples are trimmed as well as the two endpoints');
  assert.ok(result.points.every((p,i,a)=>!i||p[0]>=a[i-1][0]),'the connector never doubles back');
  assert.deepEqual(result.points.slice(0,3),strokes[0].geometry.slice(0,3));
  assert.deepEqual(result.points.slice(-3),strokes[1].geometry.slice(-3));
  assert.deepEqual(result.points[0],strokes[0].geometry[0]);
  assert.deepEqual(result.points.at(-1),strokes[1].geometry.at(-1));
  assert.ok(result.sourcePoints.some(p=>p[0]===strokes[0].geometry.at(-1)[0]));
  assert.ok(planMod.measureBidirectionalErrorM(result.sourcePoints,result.points).maxErrorM>30,'reported deviation must include the removed original hook');
  assert.equal(JSON.stringify(strokes),original,'source drawings are never edited');
});

test('the same local shape inside one stroke is not smoothed by join cleanup',()=>{
  const stroke=joinStroke('single',[...joinLeft,...joinRight]);
  const result=planMod.assembleOrderedPath([stroke],['single']);
  assert.deepEqual(result.points,stroke.geometry);
  assert.deepEqual(result.sourcePoints,stroke.geometry);
  assert.deepEqual(result.joinAdjustments,[]);
});

test('join cleanup is independent of individual stroke direction',()=>{
  const a=joinStroke('left',joinLeft),b=joinStroke('right',joinRight);
  const forward=planMod.assembleOrderedPath([a,b],['left','right']);
  const backwards=planMod.assembleOrderedPath([a,{...b,geometry:b.geometry.slice().reverse()}],['left','right']);
  assert.deepEqual(backwards.points,forward.points);
  const reverse=planMod.assembleOrderedPath([a,b],['right','left']);
  assert.deepEqual(reverse.points.slice().reverse(),forward.points);
});

test('coincident endpoints and distant unselected strokes retain their geometry',()=>{
  const a=joinStroke('a',[[0,0],[100,0]]),b=joinStroke('b',[[100,0],[200,0]]);
  const result=planMod.assembleOrderedPath([a,b],['a','b']);
  assert.deepEqual(result.points,[[0,0],[100,0],[200,0]].map(joinGeo));
  assert.deepEqual(result.joinAdjustments,[]);
  const far=joinStroke('far',[[2000,0],[3000,0]]);
  const ids=geom.findConnectedSameColourPath([a,far],'a');
  assert.deepEqual(ids,['a']);
  assert.deepEqual(planMod.assembleOrderedPath([a,far],ids).points,a.geometry);
});

test('a chain of short strokes keeps its outer endpoints and finite local joins',()=>{
  const strokes=[joinStroke('a',[[0,0],[100,0]]),joinStroke('b',[[95,2],[110,3]]),joinStroke('c',[[108,2],[500,0]])];
  const result=planMod.assembleOrderedPath(strokes,['a','b','c']);
  assert.deepEqual(result.points[0],strokes[0].geometry[0]);
  assert.deepEqual(result.points.at(-1),strokes[2].geometry.at(-1));
  assert.equal(result.joinAdjustments.length,2);
  assert.ok(result.points.every(p=>p.every(Number.isFinite)));
});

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
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.children.push(n);
      }
    }
    insertBefore(node, before) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.splice(this.children.indexOf(before), 0, node);
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      }
      this.parentNode = null;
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
    focus(options) {
      this.focusOptions = options;
      const inShadow = shadow.contains(this);
      documentObj.activeElement = inShadow ? host : this;
      shadow.activeElement = inShadow ? this : null;
    }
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

  const toolBtns = ['freehand', 'polyline', 'curve', 'eraser', 'same-colour', 'plan-convert'].map(t =>
    new MockElement('button', { 'data-tool': t })
  );
  const swatches = uiMod.PRESET_COLOURS.map(c =>
    new MockElement('button', { 'data-colour': c.hex })
  );

  const singleFields = {
    '.panel': new MockElement('div'),
    '.collapse-btn': new MockElement('button'),
    '.status': new MockElement('p'),
    '.undo': new MockElement('button'),
    '.clear': new MockElement('button'),
    '.tools-section': new MockElement('div'),
    '.stroke-section': new MockElement('div'),
    '.eraser-section': new MockElement('div'),
    '.multi-section': new MockElement('div'),
    '.path-section': new MockElement('div'),
    '.plan-section': new MockElement('div'),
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
    '.path-cancel': new MockElement('button'),
    '.plan-count': new MockElement('span'),
    '.plan-kind': Object.assign(new MockElement('select'), { value: 'regular' }),
    '.plan-single': Object.assign(new MockElement('input'), { checked: false }),
    '.plan-single-label': new MockElement('span'),
    '.plan-design': Object.assign(new MockElement('select'), { value: '160' }),
    '.plan-ramp': Object.assign(new MockElement('input'), { checked: true }),
    '.plan-erase': Object.assign(new MockElement('input'), { checked: false }),
    '.plan-summary': new MockElement('p'),
    '.plan-warning': new MockElement('p'),
    '.plan-commit': new MockElement('button'),
    '.plan-repreview': new MockElement('button'),
    '.plan-cancel': new MockElement('button')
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
  const body = new MockElement('body');
  root.append(body);
  if (opts.choosing) root.classList.add('choosing');
  if (opts.uiHidden) root.classList.add('ui-hidden');
  const mapContainer = new MockElement('div');
  const canvasContainer = new MockElement('div');
  const canvas = new MockElement('canvas');
  mapContainer.append(canvasContainer);
  canvasContainer.append(canvas);
  body.append(mapContainer);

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
  if (!opts.noMapOff) {
    map.off = (name, fn) => {
      mapEventHandlers[name] = (mapEventHandlers[name] || []).filter(listener => listener !== fn);
    };
  }

  const winListeners = [];
  const docListeners = [];
  const mutationObservers = [];
  const resizeObservers = [];
  const animationFrames = [];
  const obstacleNodes = new Map();
  let obstacleQueries = 0;

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.connected = false;
      this.observations = new Map();
      mutationObservers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.connected = true;
      this.observations.set(target, options);
    }
    disconnect() {
      this.connected = false;
      this.observations.clear();
    }
  }

  class MockResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = new Set(); resizeObservers.push(this); }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  }

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    requestAnimationFrame: cb => {
      // Most input regressions run a display frame immediately; batching tests opt into manual frames.
      if (cb.name === 'drawFrame' && !opts.manualFrames) cb();
      else animationFrames.push(cb);
    },
    getComputedStyle: node => ({ zoom: String(opts.zoom || 1), display: 'block', visibility: 'visible', opacity: '1', ...node.style }),
    tw: { ...(opts.noMap ? {} : { map }), ...(opts.client ? { client: opts.client } : {}) },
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
    body,
    activeElement: body,
    createElement: tag => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
    getElementById(id) {
      const find = node => node.getAttribute('id') === id ? node : node.children.map(find).find(Boolean);
      return find(root) || null;
    },
    querySelectorAll(sel) { obstacleQueries++; return obstacleNodes.get(sel) || []; },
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

  const timers = new Map();
  let nextTimerId = 1;
  const intervals = new Map();
  let nextIntervalId = 1;
  const ctx = {
    window: windowObj,
    document: documentObj,
    confirm: () => { confirmations += 1; return accept; },
    setInterval(fn, ms) {
      if (!opts.allowInterval) throw new Error('unexpected wait');
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    Promise,
    Uint8Array,
    Float32Array,
    Float64Array,
    WeakSet,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Error
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'i18n.js'), 'utf8'), ctx);
  vm.runInContext(geomSource, ctx);
  vm.runInContext(planSource, ctx);
  vm.runInContext(uiSource, ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'connection.js'), 'utf8'), ctx);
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
    getSvg: () => canvasContainer.children.find(c => c.tagName === 'SVG') || null,
    map,
    canvas,
    mapContainer,
    root,
    body,
    setObstacles: (sel, nodes) => obstacleNodes.set(sel, nodes),
    obstacleQueryCount: () => obstacleQueries,
    mutationObservers,
    resizeObservers,
    triggerMutation(record) {
      for (const obs of [...mutationObservers]) {
        const matches = [...obs.observations].some(([target, options]) => {
          if (record.target !== target && !(options.subtree && target.contains(record.target))) return false;
          if (!options[record.type]) return false;
          return record.type !== 'attributes' || !options.attributeFilter || options.attributeFilter.includes(record.attributeName);
        });
        if (matches) obs.cb([record]);
      }
    },
    triggerResize(node) {
      for (const obs of resizeObservers) if (obs.targets.has(node)) obs.cb([{ target: node }]);
    },
    flushLayout() {
      const pending = animationFrames.splice(0);
      for (const cb of pending) cb();
      assert.equal(animationFrames.length, 0, 'layout must not queue itself');
    },
    pressNativeKey(key) {
      const target = shadow.activeElement || documentObj.activeElement;
      const ev = dispatchThroughDom(target, 'keydown', { key });
      // Model the button default action omitted by ordinary synthetic dispatch.
      if (!ev.defaultPrevented && key === 'Enter' && target.tagName === 'BUTTON' && !target.disabled) {
        dispatchThroughDom(target, 'click');
      }
      return ev;
    },
    mapHandlers,
    panCalls,
    fireMapEvent(name) { (mapEventHandlers[name] || []).forEach(fn => fn()); },
    mapEventListenerCount: name => (mapEventHandlers[name] || []).length,
    dispatchThroughDom,
    triggerRootMutation() {
      for (const obs of [...mutationObservers]) {
        if (obs.connected && obs.target === root) obs.cb([{ type: 'attributes', target: root }]);
      }
    },
    tickIntervals(times = 1) {
      for (let i = 0; i < times; i++) {
        for (const [, entry] of [...intervals.entries()]) entry.fn();
      }
    },
    activeIntervalCount: () => intervals.size,
    fireWindow(type, extra = {}) {
      const ev = { type, key: '', preventDefault() {}, ...extra };
      for (const l of [...winListeners]) {
        if (l.type === type) l.fn(ev);
      }
    },
    setOffset(nx, ny = 0) { offsetX = nx; offsetY = ny; },
    setScale(s) { scale = s; },
    setUiZoom(s) { opts.zoom = s; },
    marks: () => marks,
    confirmations: () => confirmations,
    reject() { accept = false; },
    fireAllTimeouts() {
      const list = Array.from(timers.entries());
      timers.clear();
      for (const [, t] of list) t.fn();
    },
    pendingTimeoutDelays: () => Array.from(timers.values(), timer => timer.ms),
    pendingTimeoutCount: () => timers.size
  };
}

function assertNoToolActive(t) {
  for (const btn of Object.values(t.toolBtns)) {
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  }
}

// 1. Existing baseline contract
test('TW-000019: all tools are directly available, default game input passes, cancelled or failed selection stays normal', () => {
  const t = setup();
  const gameClicks = [];
  t.window.addEventListener('click', () => gameClicks.push('click'));
  t.dispatchThroughDom(t.canvas, 'click');
  assert.deepEqual(gameClicks, ['click']);
  assert.equal(t.marks(), 0);
  assert.equal(t.confirmations(), 0);
  assertNoToolActive(t);
  assert.equal(t.fields['.tools-section'].classList.contains('hidden'), false);
  assert.doesNotMatch(t.shadow.innerHTML, /描画開始|描画終了|class="toggle"|data-tool="none"/);
  t.reject();
  t.toolBtns.curve.fire('click');
  assert.equal(t.svg.style.pointerEvents, 'none');
  assertNoToolActive(t);
  assert.equal(t.marks(), 0);
  for (const fail of [undefined, () => false, () => { throw new Error('no API'); }]) {
    const s = setup();
    s.window.trainsworld.markModded = fail;
    s.toolBtns.eraser.fire('click');
    assert.equal(s.svg.style.pointerEvents, 'none');
    assertNoToolActive(s);
    assert.equal(s.mapHandlers.dragPan.isEnabled(), true);
  }
  const s = setup();
  s.toolBtns.curve.fire('click');
  assert.equal(s.svg.style.pointerEvents, 'auto');
  s.toolBtns.eraser.fire('click');
  assert.equal(s.toolBtns.eraser.getAttribute('aria-pressed'), 'true');
  assert.equal(s.confirmations(), 1);
  s.toolBtns.eraser.fire('click');
  assertNoToolActive(s);
  assert.equal(s.svg.style.pointerEvents, 'none');
});

test('TW-000019: Escape cancels a draft or selected path before returning to normal, leaving game Undo available afterwards', () => {
  const t = setup();
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 30, clientY: 40 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 100, clientY: 40 });
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assert.equal(t.fields['.multi-count'].textContent, '0 点');
  assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');
  assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true }).defaultPrevented, false);
  t.toolBtns.freehand.fire('click');
  drawLine(t);
  t.toolBtns['same-colour'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  assert.equal(t.fields['.path-apply'].disabled, false);
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assert.equal(t.fields['.path-apply'].disabled, true);
  assert.equal(t.toolBtns['same-colour'].getAttribute('aria-pressed'), 'true');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assertNoToolActive(t);
});

test('TW-000019: Escape works with tool-button focus after map input, while panel editors and button activation stay native', () => {
  const t = setup();
  t.toolBtns.polyline.fire('click');
  // Explicitly returning to a panel button must still allow native activation.
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 30, clientY: 40 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 100, clientY: 40 });
  for (const key of ['Enter', ' ']) {
    t.toolBtns.polyline.focus();
    assert.equal(t.dispatchThroughDom(t.toolBtns.polyline, 'keydown', { key }).defaultPrevented, false);
    assert.equal(t.fields['.multi-count'].textContent, '2 点');
  }
  for (const editor of [t.fields['.colour-input'], t.fields['.plan-kind'], t.createElement('div')]) {
    if (editor.tagName === 'DIV') {
      editor.setAttribute('contenteditable', 'true');
      t.shadow.append(editor);
    }
    const ev = t.dispatchThroughDom(editor, 'keydown', { key: 'Escape' });
    assert.equal(ev.defaultPrevented, false);
    assert.equal(t.fields['.multi-count'].textContent, '2 点');
    assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  }
  const cancel = t.dispatchThroughDom(t.toolBtns.polyline, 'keydown', { key: 'Escape' });
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(t.fields['.multi-count'].textContent, '0 点');
  assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  const exit = t.dispatchThroughDom(t.toolBtns.polyline, 'keydown', { key: 'Escape' });
  assert.equal(exit.defaultPrevented, true);
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');
  t.toolBtns.freehand.fire('click');
  drawLine(t);
  t.dispatchThroughDom(t.toolBtns.freehand, 'keydown', { key: 'Escape' });
  assertNoToolActive(t);
  assert.equal(committedLines(t).length, 1);
});

test('TW-000021: focused tool -> three map points -> Enter commits once without native tool re-click or lost draft', () => {
  for (const tool of ['polyline', 'curve']) {
    const t = setup();
    t.toolBtns[tool].focus();
    t.dispatchThroughDom(t.toolBtns[tool], 'click');
    assert.equal(t.shadow.activeElement, t.toolBtns[tool]);
    for (const [x, y] of [[30, 40], [80, 90], [150, 40]]) {
      t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: x, clientY: y });
      t.dispatchThroughDom(t.svg, 'pointerup', { clientX: x, clientY: y });
    }
    assert.equal(t.fields['.multi-count'].textContent, '3 点');
    assert.equal(committedLines(t).length, 0);
    const enter = t.pressNativeKey('Enter');
    assert.equal(committedLines(t).length, 1);
    assert.equal(t.fields['.multi-count'].textContent, '0 点');
    assert.equal(t.toolBtns[tool].getAttribute('aria-pressed'), 'true');
    assert.equal(enter.defaultPrevented, true);
    assert.equal(t.document.activeElement, t.canvas);
    assert.equal(t.shadow.activeElement, null);
    assert.equal(t.canvas.focusOptions.preventScroll, true);
    t.pressNativeKey('Enter');
    assert.equal(committedLines(t).length, 1);
    t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true });
    assert.equal(committedLines(t).length, 0, 'one drawing is one Undo');
    assert.match(t.fields['.status'].textContent, /Enter または確定/);
  }
});

test('TW-000021: explicit native editor/button Enter remains native with a draft after map focus transfer', () => {
  for (const action of ['.multi-back', '.multi-cancel', '.multi-commit']) {
    const t = setup();
    t.toolBtns.polyline.focus();
    t.toolBtns.polyline.fire('click');
    for (const x of [30, 80, 150]) {
      t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: x, clientY: 40 });
      t.dispatchThroughDom(t.svg, 'pointerup', { clientX: x, clientY: 40 });
    }
    const gameKeys = [];
    t.mapContainer.addEventListener('keydown', ev => gameKeys.push(ev.key));
    for (const tag of ['input', 'select', 'textarea', 'div']) {
      const editor = t.createElement(tag);
      if (tag === 'div') editor.setAttribute('contenteditable', 'true');
      t.shadow.append(editor);
      editor.focus();
      const ev = t.pressNativeKey('Enter');
      assert.equal(ev.defaultPrevented, false);
      assert.equal(ev.stopped, true, 'native key must not reach the game');
      assert.equal(t.fields['.multi-count'].textContent, '3 点');
      assert.equal(committedLines(t).length, 0);
    }
    t.fields[action].focus();
    assert.equal(t.pressNativeKey('Enter').defaultPrevented, false);
    assert.equal(t.fields['.multi-count'].textContent, action === '.multi-back' ? '2 点' : '0 点');
    assert.equal(committedLines(t).length, action === '.multi-commit' ? 1 : 0);
    assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(gameKeys, []);
  }
});

function mountDebug(t, bottom = 180) {
  const debugRoot = t.createElement('div');
  debugRoot.setAttribute('id', 'debug-root');
  const debug = t.createElement('pre');
  debug.setAttribute('id', 'debug');
  debug._rect = { left: 900, top: 88, right: 1280, bottom, width: 380, height: bottom - 88 };
  debugRoot.append(debug);
  t.body.append(debugRoot);
  t.setObstacles('#debug', [debug]);
  t.triggerMutation({ type: 'childList', target: t.body });
  t.flushLayout();
  return { debugRoot, debug };
}

test('TW-000021: real #debug selector uses visible zoomed rectangles, stays below tall readout, and preserves right edge', () => {
  assert.ok(uiMod.OBSTACLE_SELECTORS.includes('#debug'));
  for (const zoom of [0.75, 1, 1.5, 2]) {
    const t = setup({ zoom });
    t.host._rect.width = 268 * zoom;
    // A CSS-zoomed debug rectangle starts below the old top-edge heuristic.
    const { debug } = mountDebug(t, 240 * zoom);
    debug._rect.top = 100 * zoom;
    debug._rect.height = debug._rect.bottom - debug._rect.top;
    t.triggerResize(debug);
    t.flushLayout();
    assert.equal(Number.parseFloat(t.host.style.top) * zoom, debug._rect.bottom + 8);
    assert.equal(Number.parseFloat(t.host.style.right) * zoom, 12);
    assert.equal(t.host.style.left, 'auto');
    debug._rect.bottom = 950;
    debug._rect.height = 950 - debug._rect.top;
    t.triggerResize(debug);
    t.flushLayout();
    assert.equal(Number.parseFloat(t.host.style.top) * zoom, 958, 'never clamp back into debug');
    assert.equal(t.host.style.display, '');
    assert.doesNotMatch(t.shadow.innerHTML, /overflow\s*:|overflow-y\s*:|max-height\s*:/i);
    for (const [property, value] of [['display', 'none'], ['visibility', 'hidden'], ['opacity', '0']]) {
      debug.style[property] = value;
      t.triggerMutation({ type: 'attributes', target: debug, attributeName: 'style' });
      t.flushLayout();
      assert.equal(Number.parseFloat(t.host.style.top) * zoom, 28);
      delete debug.style[property];
    }
    t.triggerMutation({ type: 'attributes', target: debug, attributeName: 'style' });
    t.flushLayout();
    assert.equal(Number.parseFloat(t.host.style.top) * zoom, 958);
    const nextZoom = zoom === 2 ? 1 : 2;
    t.setUiZoom(nextZoom);
    t.host._rect.width = 268 * nextZoom;
    debug._rect.bottom = 240 * nextZoom;
    debug._rect.height = debug._rect.bottom - debug._rect.top;
    t.triggerRootMutation();
    assert.equal(Number.parseFloat(t.host.style.top) * nextZoom, debug._rect.bottom + 8);
    assert.equal(Number.parseFloat(t.host.style.right) * nextZoom, 12);
  }
});

test('TW-000021: debug late mount, height changes, hide/show, replacement and removal follow bounded observers, not perfText churn', () => {
  const t = setup();
  const initialTop = t.host.style.top;
  const { debugRoot, debug } = mountDebug(t);
  assert.equal(t.host.style.top, '188px');
  debug._rect.bottom = 320;
  debug._rect.height = 232;
  t.triggerResize(debug);
  t.triggerResize(debugRoot);
  const beforeFrame = t.obstacleQueryCount();
  t.flushLayout();
  assert.equal(t.obstacleQueryCount() - beforeFrame, uiMod.OBSTACLE_SELECTORS.length, 'one layout per frame');
  assert.equal(t.host.style.top, '328px');
  debug._rect.bottom = 130;
  debug._rect.height = 42;
  t.triggerResize(debug);
  t.flushLayout();
  assert.equal(t.host.style.top, '138px');
  const beforeText = t.obstacleQueryCount();
  for (let i = 0; i < 40; i++) {
    t.triggerMutation({ type: 'characterData', target: debug });
    t.triggerMutation({ type: 'childList', target: debug });
  }
  t.flushLayout();
  assert.equal(t.obstacleQueryCount(), beforeText, 'perfText must not trigger queries or layout');
  for (const obs of t.mutationObservers) {
    for (const options of obs.observations.values()) {
      assert.ok(!options.subtree && !options.characterData, 'no broad subtree/text observer');
    }
  }
  debug.remove();
  t.setObstacles('#debug', []);
  t.triggerMutation({ type: 'childList', target: debugRoot });
  t.flushLayout();
  assert.equal(t.host.style.top, initialTop);
  const replacement = t.createElement('pre');
  replacement.setAttribute('id', 'debug');
  replacement._rect = { ...debug._rect, bottom: 220, height: 132 };
  debugRoot.append(replacement);
  t.setObstacles('#debug', [replacement]);
  t.triggerMutation({ type: 'childList', target: debugRoot });
  t.flushLayout();
  assert.equal(t.host.style.top, '228px');
  const afterReplace = t.obstacleQueryCount();
  t.triggerResize(debug);
  t.flushLayout();
  assert.equal(t.obstacleQueryCount(), afterReplace, 'detached debug is no longer observed');
  replacement._rect.height = 0;
  t.triggerResize(replacement);
  t.flushLayout();
  assert.equal(t.host.style.top, initialTop);
  replacement._rect.height = 132;
  t.triggerResize(replacement);
  t.flushLayout();
  assert.equal(t.host.style.top, '228px');
  debugRoot.remove();
  t.setObstacles('#debug', []);
  t.triggerMutation({ type: 'childList', target: t.body });
  t.flushLayout();
  assert.equal(t.host.style.top, initialTop);
  assert.equal(t.activeIntervalCount(), 0);
  assert.equal(t.pendingTimeoutCount(), 0);
  const delayedRoot = t.createElement('div');
  delayedRoot.setAttribute('id', 'debug-root');
  t.body.append(delayedRoot);
  t.triggerMutation({ type: 'childList', target: t.body });
  t.flushLayout();
  assert.equal(t.host.style.top, initialTop);
  debug._rect.bottom = 260;
  debug._rect.height = 172;
  delayedRoot.append(debug);
  t.setObstacles('#debug', [debug]);
  t.triggerMutation({ type: 'childList', target: delayedRoot });
  t.flushLayout();
  assert.equal(t.host.style.top, '268px');
});

test('TW-000019/TW-000022: right edge stays fixed without inner scroll, collapse shrinks to header bar while preserving state and Escape', async () => {
  for (const width of [320, 1280]) {
    for (const height of [180, 720]) {
      const pos = uiMod.computePanelPlacement({ width, height },
        { left: 0, top: 44, right: width / 2, bottom: height, width: width / 2, height: height - 44 },
        [{ left: width - 300, right: width, top: 40, bottom: height - 40 }],
        { width: 268, height: 600 });
      assert.equal(width - (pos.left + 268), 12);
      assert.ok(pos.top >= 12 && pos.top <= height - 52);
    }
  }
  for (const zoom of [0.75, 1, 1.5, 2]) {
    const t = setup({ zoom });
    const assertRight = () => {
      assert.equal(t.host.style.left, 'auto');
      assert.equal(Number.parseFloat(t.host.style.right) * zoom, 12);
    };
    assertRight();
    assert.match(t.shadow.innerHTML, /\.panel\.collapsed\s*>\s*:not\(\.header\)\s*\{\s*display:\s*none;\s*\}/);
    assert.match(t.shadow.innerHTML, /\.panel\.collapsed\s*\{[^}]*width:\s*fit-content;/);
    t.toolBtns['plan-convert'].fire('click');
    assertRight();
    t.fields['.collapse-btn'].fire('click');
    assertRight();
    assert.equal(t.fields['.panel'].classList.contains('collapsed'), true);
    assert.equal(t.fields['.collapse-btn'].getAttribute('aria-expanded'), 'false');
    assert.equal(t.fields['.collapse-btn'].textContent, '+');
    assert.equal(t.toolBtns['plan-convert'].getAttribute('aria-pressed'), 'true');
    t.fields['.collapse-btn'].fire('click');
    assert.equal(t.fields['.panel'].classList.contains('collapsed'), false);
    assert.equal(t.fields['.collapse-btn'].getAttribute('aria-expanded'), 'true');
    assert.equal(t.fields['.collapse-btn'].textContent, '−');
    t.window.innerWidth = 320;
    t.window.innerHeight = 180;
    t.fireWindow('resize');
    assertRight();
    assert.equal(Number.parseFloat(t.fields['.panel'].style.maxWidth) * zoom, 296);
    assert.equal(t.fields['.panel'].style.maxHeight, undefined);
    assert.equal(t.fields['.panel'].style.overflowY, undefined);
    assert.equal(t.fields['.panel'].style.overflow, undefined);
    assert.doesNotMatch(t.shadow.innerHTML, /overflow\s*:|overflow-y\s*:|max-height\s*:/i);
  }

  // Collapse preserves tool, colour/width, strokes, draft, and plan preview; Escape still works while collapsed.
  const t = setup();
  const twMock = attachMockTwPlanApi(t);
  t.toolBtns.freehand.fire('click');
  t.swatches['#3498db'].fire('click');
  t.fields['.width-input'].value = '10';
  t.fields['.width-input'].fire('input', { target: t.fields['.width-input'] });
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 90 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 90, clientY: 90 });
  assert.equal(t.fields['.multi-count'].textContent, '2 点');

  t.fields['.collapse-btn'].fire('click');
  assert.equal(t.fields['.panel'].classList.contains('collapsed'), true);
  assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  assert.equal(t.svg.style.pointerEvents, 'auto');
  assert.equal(t.fields['.colour-code'].textContent, '#3498db');
  assert.equal(t.fields['.width-value'].textContent, '10 px');
  assert.equal(committedLines(t).length, 1);
  assert.equal(t.fields['.multi-count'].textContent, '2 点');

  t.fields['.collapse-btn'].fire('click');
  assert.equal(t.fields['.panel'].classList.contains('collapsed'), false);
  assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  assert.equal(t.fields['.colour-code'].textContent, '#3498db');
  assert.equal(t.fields['.width-value'].textContent, '10 px');
  assert.equal(committedLines(t).length, 1);
  assert.equal(t.fields['.multi-count'].textContent, '2 点');

  // Escape from collapsed state cancels draft first, then deactivates tool.
  t.fields['.collapse-btn'].focus();
  t.fields['.collapse-btn'].fire('click');
  assert.equal(t.dispatchThroughDom(t.fields['.collapse-btn'], 'keydown', { key: 'Escape' }).defaultPrevented, true);
  assert.equal(t.fields['.multi-count'].textContent, '0 点');
  assert.equal(t.toolBtns.polyline.getAttribute('aria-pressed'), 'true');
  assert.equal(t.dispatchThroughDom(t.fields['.collapse-btn'], 'keydown', { key: 'Escape' }).defaultPrevented, true);
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');

  // Plan preview also survives collapse/expand and clears on Escape while collapsed.
  t.fields['.collapse-btn'].fire('click');
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  t.fields['.collapse-btn'].fire('click');
  assert.equal(twMock.dropCount(), 0);
  assert.equal(t.fields['.plan-commit'].disabled, false);
  assert.equal(t.toolBtns['plan-convert'].getAttribute('aria-pressed'), 'true');
  t.fields['.collapse-btn'].fire('click');
  assert.equal(t.fields['.plan-commit'].disabled, false);
  t.fields['.collapse-btn'].fire('click');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assert.equal(twMock.dropCount(), 1);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.equal(t.toolBtns['plan-convert'].getAttribute('aria-pressed'), 'true');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  assertNoToolActive(t);
});

test('TW-000019: pending plan commit blocks tool changes, re-click toggle, Escape, Undo and clear until its single edit resolves', async () => {
  const t = setup();
  let resolveEdit;
  const tw = attachMockTwPlanApi(t, { onEdit: () => new Promise(resolve => { resolveEdit = resolve; }) });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 70, 40);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 45, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  t.fields['.plan-commit'].fire('click');
  assert.equal(tw.editCalls.length, 1);
  for (const btn of Object.values(t.toolBtns)) assert.equal(btn.disabled, true);
  t.toolBtns['plan-convert'].fire('click');
  t.toolBtns.eraser.fire('click');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' });
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true });
  t.fields['.undo'].fire('click');
  t.fields['.clear'].fire('click');
  t.fields['.plan-commit'].fire('click');
  assert.equal(t.toolBtns['plan-convert'].getAttribute('aria-pressed'), 'true');
  assert.equal(committedLines(t).length, 1);
  assert.equal(tw.editCalls.length, 1);
  resolveEdit({ ok: true });
  await flushMicrotasks();
  assert.equal(t.toolBtns['plan-convert'].disabled, false);
  t.toolBtns['plan-convert'].fire('click');
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');
  assert.equal(committedLines(t).length, 1);
});

test('drawing is opt-in, follows map movement, and returns input to the game', () => {
  const s = setup();
  assert.equal(s.svg.style.pointerEvents, 'none');
  s.reject();
  s.toolBtns.freehand.fire('click');
  assert.equal(s.marks(), 0);

  const t = setup();
  t.toolBtns.freehand.fire('click');
  assert.equal(t.marks(), 1);
  assert.equal(t.svg.style.pointerEvents, 'auto');

  t.svg.fire('pointerdown', { clientX: 20, clientY: 30 });
  t.svg.fire('pointermove', { clientX: 30, clientY: 40 });
  t.svg.fire('pointerup');
  assert.equal(t.svg.children[0].attrs.points, '10,10 20,20');

  t.setOffset(5, 0);
  t.fireMapEvent('move');
  assert.equal(t.svg.children[0].attrs.points, '15,10 25,20');

  t.toolBtns.freehand.fire('click');
  assert.equal(t.svg.style.pointerEvents, 'none');
  t.fields['.undo'].fire('click');
  assert.equal(t.svg.children.length, 0);
});

test('drawing cannot start without the mod registration API', () => {
  const s = setup({ api: false });
  s.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');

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
  t.toolBtns.freehand.fire('click');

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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');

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
  t.toolBtns.freehand.fire('click');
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

  for (const key of ['a', '+']) {
    assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key }).defaultPrevented, false);
  }
  assert.deepEqual(gameKeys.map(k => k[0]), ['a', '+']);
  t.toolBtns.freehand.fire('click');
  gameKeys.length = 0;
  assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual(gameKeys, [['z', false]]);
  // Rebinding does not leave a stale key listener behind.
  t.toolBtns.freehand.fire('click');
  t.toolBtns.freehand.fire('click');
  t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Enter' });
  assert.deepEqual(gameKeys, [['z', false], ['Enter', false]]);
});

test('TW-000009/15 regression: multi-point keys are consumed in capture, including empty drafts, while unrelated keys pass', () => {
  for (const mode of ['polyline', 'curve']) {
    const t = setup();
    const gameKeys = [];
    t.window.addEventListener('keydown', e => gameKeys.push(e.key));
    t.toolBtns.freehand.fire('click');
    t.toolBtns[mode].fire('click');
    for (const key of ['Enter', 'Backspace']) {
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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(nativeNodes[0], 'keydown', { key: 'z', ctrlKey: true });
  assert.deepEqual(gameKeys, ['z']);
});

test('TW-000015 regression: complete double-click sequences create neither duplicate final vertices nor zero-length strokes', () => {
  for (const mode of ['polyline', 'curve']) {
    for (const jitter of [0, 1]) {
      const t = setup();
      t.toolBtns.freehand.fire('click');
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
  t.toolBtns.freehand.fire('click');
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
  t.toolBtns.polyline.fire('click');
  game = 'E';
  t.toolBtns.freehand.fire('click');
  assert.equal(markedGames.has('E'), true);
  assert.equal(t.confirmations(), 1);
  assert.equal(committedLines(t).length, 3);
});

test('MOD regression: missing/throwing/refusing API prevents new strokes, active commits, and editing entry without losing consent', () => {
  const failures = [undefined, () => { throw new Error('unavailable'); }, () => false];
  for (const failure of failures) {
    const t = setup();
    t.toolBtns.freehand.fire('click');
    drawLine(t);
    t.window.trainsworld.markModded = failure;
    drawLine(t, 20, 80, 100, 80);
    assert.equal(committedLines(t).length, 1);
    t.toolBtns.freehand.fire('click');
    t.toolBtns.freehand.fire('click');
    assert.equal(t.svg.style.pointerEvents, 'none');
    assert.match(t.fields['.status'].textContent, /MOD登録/);
    assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
    t.window.trainsworld.markModded = () => {};
    t.toolBtns.freehand.fire('click');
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

// ============================================================================
// TW-000017: Plan-line conversion unit & DOM/API mock regression tests
// ============================================================================

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

function attachMockTwPlanApi(t, opts = {}) {
  const M_PER_DEG = 111195;
  let anchorState = { version: 1, originX: 0, originY: 0 };
  const worldState = {
    version: 1,
    edges: [{ id: 'e1' }],
    nodes: new Map([['n1', {}]]),
    save: { stations: [{ id: 'st1' }], lines: [{ id: 'l1' }] }
  };
  let frameNo = 100;
  let money = { game: 1, cash: 100 };
  const previewCalls = [];
  const editCalls = [];
  const editContexts = [];
  let dropCount = 0;

  function lngLatToPack(lng, lat) {
    return [lng * M_PER_DEG, lat * M_PER_DEG];
  }
  function packToLocal(x, y, a) {
    return [x - a.originX, y - a.originY];
  }
  function toLngLat(localX, localY, a) {
    return [(localX + a.originX) / M_PER_DEG, (localY + a.originY) / M_PER_DEG];
  }

  function defaultPreviewHandler(ask, cb) {
    const a = { ...anchorState };
    const allPack = [
      [ask.from.x, ask.from.y],
      ...ask.pis.map(p => [p.x, p.y]),
      [ask.to.x, ask.to.y]
    ];
    const pts = [];
    for (let i = 0; i < allPack.length; i++) {
      const [lx, ly] = packToLocal(allPack[i][0], allPack[i][1], a);
      const h = opts.heights && opts.heights[i] !== undefined ? opts.heights[i] : 0;
      pts.push(lx, ly, h);
    }
    const marks = [];
    if (opts.flatMarkPack) {
      const [mx, my] = packToLocal(opts.flatMarkPack[0], opts.flatMarkPack[1], a);
      marks.push(mx, my, opts.flatMarkCode !== undefined ? opts.flatMarkCode : 0.1);
    }
    cb({
      ok: true,
      cost: 12000,
      lengthM: 500,
      issues: [],
      pts: new Float32Array(pts),
      marks: new Float32Array(marks),
      anchor: a
    });
  }

  t.window.tw.lngLatToPack = lngLatToPack;
  t.window.tw.toLngLat = toLngLat;
  t.window.tw.anchor = () => ({ ...anchorState });
  t.window.tw.frame = () => frameNo;
  t.window.tw.world = { peek: () => worldState };
  t.window.tw.moneyState = { peek: () => money };
  t.window.tw.client = {
    preview(ask, cb) {
      previewCalls.push({ ask, cb });
      if (opts.onPreview) {
        return opts.onPreview(ask, cb, { anchorState, packToLocal, previewCalls });
      }
      defaultPreviewHandler(ask, cb);
    },
    dropPreview() {
      dropCount += 1;
    },
    edit(payload, early, game) {
      editCalls.push(payload);
      editContexts.push({ early, game, arity:arguments.length });
      if (opts.onEdit) return opts.onEdit(payload, editCalls, { early, game });
      return { ok: true };
    }
  };

  return {
    previewCalls,
    editCalls,
    editContexts,
    dropCount: () => dropCount,
    worldState,
    setMoney(next) { money = { ...money, ...next }; },
    setAnchor(next) { anchorState = { ...anchorState, ...next }; },
    setFrame(f) { frameNo = f; },
    packToLocal,
    lngLatToPack
  };
}

test('TW-000017 unit: manifest v4.0.1 load order and 4 track kinds RouteAsk contract', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '4.0.1');
  const scripts = manifest.content_scripts[0].js;
  assert.ok(scripts.includes('i18n.js'));
  assert.ok(scripts.indexOf('i18n.js') < scripts.indexOf('ui.js'));
  assert.ok(scripts.includes('plan.js'));
  assert.ok(scripts.indexOf('plan.js') < scripts.indexOf('sketch.js'));

  assert.equal(planMod.designRadiusMeters(160), Math.ceil((160 / 3.6) ** 2 / 1.1));
  assert.equal(planMod.designRadiusMeters(320), Math.ceil((320 / 3.6) ** 2 / 1.1));

  const dummyPack = (lng, lat) => [lng * 1000, lat * 1000];
  const pts = [[0, 0], [0.005, 0], [0.01, 0]];

  // Regular: double default, single toggleable
  const regDefault = planMod.buildRouteAsk(pts, { kind: 'regular' }, dummyPack);
  assert.equal(regDefault.hsr, false);
  assert.equal(regDefault.tram, false);
  assert.equal(regDefault.busway, false);
  assert.equal(regDefault.street, false);
  assert.equal(regDefault.single, false);
  assert.equal(regDefault.quad, false);
  assert.equal(regDefault.through, false);
  assert.equal(regDefault.design, 160);
  assert.equal(regDefault.ramp, true);
  assert.deepEqual(regDefault.from, { kind: 'free', x: 0, y: 0, level: 0 });
  assert.deepEqual(regDefault.to, { kind: 'free', x: 10, y: 0, level: 0 });
  assert.deepEqual(regDefault.pis, [{ x: 5, y: 0, level: 0 }]);

  const regSingle = planMod.buildRouteAsk(pts, { kind: 'regular', single: true, design: 100, ramp: false }, dummyPack);
  assert.equal(regSingle.single, true);
  assert.equal(regSingle.design, 100);
  assert.equal(regSingle.ramp, false);

  // Tram: single toggleable, tram:true, street:false
  const tramSingle = planMod.buildRouteAsk(pts, { kind: 'tram', single: true, design: 50 }, dummyPack);
  assert.equal(tramSingle.tram, true);
  assert.equal(tramSingle.street, false);
  assert.equal(tramSingle.single, true);
  assert.equal(tramSingle.design, 50);

  // HSR: single forced false even if requested true
  const hsrAsk = planMod.buildRouteAsk(pts, { kind: 'hsr', single: true, design: 250 }, dummyPack);
  assert.equal(hsrAsk.hsr, true);
  assert.equal(hsrAsk.single, false);
  assert.equal(hsrAsk.design, 250);

  // BRT (busway): single forced false, busway:true, street:false
  const brtAsk = planMod.buildRouteAsk(pts, { kind: 'busway', single: true, design: 40 }, dummyPack);
  assert.equal(brtAsk.busway, true);
  assert.equal(brtAsk.street, false);
  assert.equal(brtAsk.single, false);
  assert.equal(brtAsk.design, 40);
});

test('TW-000017 unit: path orientation, closed loop stop, RDP/adaptive subdivision, bidirectional error, and marks check', () => {
  // Two strokes with reversed second stroke align cleanly
  const s1 = { id: 'a', colour: '#ff5349', geometry: [[0, 0], [0.002, 0]] };
  const s2 = { id: 'b', colour: '#ff5349', geometry: [[0.004, 0], [0.00201, 0]] };
  const assembled = planMod.assembleOrderedPath([s1, s2], ['a', 'b']);
  assert.equal(assembled.isClosedLoop, false);
  assert.equal(assembled.isTooShort, false);
  assert.ok(assembled.points[0][0] < 0.0001);
  assert.ok(assembled.points[assembled.points.length - 1][0] > 0.0039);

  // Closed loop (<10m start-end) is detected
  const loop = {
    id: 'loop-1',
    colour: '#ff5349',
    geometry: [[0, 0], [0.002, 0], [0.002, 0.002], [0, 0.002], [0.00002, 0.00002]]
  };
  const loopRes = planMod.assembleOrderedPath([loop], ['loop-1']);
  assert.equal(loopRes.isClosedLoop, true);

  // Bidirectional error catches large shortcuts (reverse distance)
  const uShape = [[0, 0], [0, 0.002], [0.002, 0.002], [0.002, 0]];
  const shortcut = [[0, 0], [0.002, 0]];
  const biErr = planMod.measureBidirectionalErrorM(uShape, shortcut);
  assert.ok(biErr.maxErrorM > 150, `expected >150m error for U-shape shortcut, got ${biErr.maxErrorM}`);

  // Approximate curved path stays within MAX_PIS and converges
  const curvePts = [];
  for (let i = 0; i <= 120; i++) {
    const t = i / 120;
    curvePts.push([t * 0.02, Math.sin(t * Math.PI * 2) * 0.003]);
  }
  const approx = planMod.approximatePathToControlPoints(curvePts, { kind: 'regular', design: 120 });
  assert.ok(approx.controlGeoPts.length >= 2);
  assert.ok(approx.controlGeoPts.length - 2 <= planMod.MAX_PIS);
  assert.ok(approx.rounds <= planMod.MAX_REFINE_ROUNDS);

  // Marks inspection: code < 0.5 blocks only when ramp is true
  const marks = [{ lng: 0.001, lat: 0, code: 0.1 }, { lng: 0.002, lat: 0, code: 1.0 }];
  const rampOn = planMod.inspectPreviewMarks(marks, true);
  assert.equal(rampOn.blocked, true);
  assert.equal(rampOn.count, 1);
  const rampOff = planMod.inspectPreviewMarks(marks, false);
  assert.equal(rampOff.blocked, false);
  assert.equal(rampOff.count, 1);
});

test('TW-000017 mock: 4 track kinds preview->single edit commit, original preservation by default, optional erase with Undo', async () => {
  const t = setup();
  const twMock = attachMockTwPlanApi(t, { heights: [0, 8, -6] });
  t.toolBtns.freehand.fire('click');

  // Draw a straight horizontal stroke (~5.5km in mock projection: 0.05 deg)
  drawLine(t, 20, 40, 70, 40);
  assert.equal(committedLines(t).length, 1);

  t.toolBtns['plan-convert'].fire('click');

  // Test Tram with single track enabled
  t.fields['.plan-kind'].value = 'tram';
  t.fields['.plan-kind'].fire('change', { target: t.fields['.plan-kind'] });
  assert.equal(t.fields['.plan-single'].disabled, false);
  t.fields['.plan-single'].checked = true;
  t.fields['.plan-single'].fire('change', { target: t.fields['.plan-single'] });

  // Click stroke to preview
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  await flushMicrotasks();

  assert.equal(twMock.previewCalls.length, 1);
  assert.equal(twMock.previewCalls[0].ask.tram, true);
  assert.equal(twMock.previewCalls[0].ask.single, true);
  assert.equal(t.fields['.plan-commit'].disabled, false);

  // Height-band preview polylines rendered
  const previewLines = t.svg.children.filter(c => c.attrs['data-role'] === 'plan-preview');
  assert.ok(previewLines.length >= 1);

  // Commit once: original stroke preserved by default (eraseOriginal is false)
  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(twMock.editCalls.length, 1);
  assert.equal(twMock.editCalls[0].op, 'route');
  assert.equal(twMock.editCalls[0].tram, true);
  assert.equal(twMock.editCalls[0].single, true);
  assert.equal(committedLines(t).length, 1);

  // Switch to BRT (busway): single must be forced false & disabled
  t.fields['.plan-kind'].value = 'busway';
  t.fields['.plan-kind'].fire('change', { target: t.fields['.plan-kind'] });
  assert.equal(t.fields['.plan-single'].disabled, true);
  assert.equal(t.fields['.plan-single'].checked, false);

  // Enable eraseOriginal, re-select, commit, then Undo restores original stroke
  t.fields['.plan-erase'].checked = true;
  t.fields['.plan-erase'].fire('change', { target: t.fields['.plan-erase'] });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();

  assert.equal(twMock.editCalls.length, 2);
  assert.equal(twMock.editCalls[1].busway, true);
  assert.equal(twMock.editCalls[1].street, false);
  assert.equal(twMock.editCalls[1].single, false);
  assert.equal(committedLines(t).length, 0);

  // Undo restores the erased original stroke in one step
  t.fields['.undo'].fire('click');
  assert.equal(committedLines(t).length, 1);
});

test('TW-000017 mock: real PreviewAnswer.pts error triggers bounded adaptive re-preview and allows valid candidate commit with reference deviation', async () => {
  // Case A: First preview returns a shortcut far from original; second preview follows PIs closely -> converges
  const t1 = setup();
  let callIdx = 0;
  const tw1 = attachMockTwPlanApi(t1, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      callIdx += 1;
      const a = { ...anchorState };
      if (callIdx === 1) {
        // Return a bad shortcut shifted north by 500m
        const p0 = packToLocal(ask.from.x, ask.from.y, a);
        const p1 = packToLocal(ask.to.x, ask.to.y, a);
        cb({
          ok: true,
          cost: 1000,
          lengthM: 200,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 500, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
        return;
      }
      // Second call follows from -> pis -> to accurately
      const pts = [];
      const seq = [[ask.from.x, ask.from.y], ...ask.pis.map(p => [p.x, p.y]), [ask.to.x, ask.to.y]];
      for (const [px, py] of seq) {
        const [lx, ly] = packToLocal(px, py, a);
        pts.push(lx, ly, 0);
      }
      cb({ ok: true, cost: 1500, lengthM: 300, issues: [], pts: new Float32Array(pts), marks: new Float32Array([]) });
    }
  });
  t1.toolBtns.freehand.fire('click');
  t1.toolBtns.polyline.fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 60, clientY: 40 });
  t1.fields['.multi-commit'].fire('click');

  t1.toolBtns['plan-convert'].fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  await flushMicrotasks();
  assert.equal(tw1.previewCalls.length, 2);
  assert.equal(t1.fields['.plan-commit'].disabled, false);

  // Case B (TW-000018 spec): Preview ALWAYS returns valid ok:true with 500m-off shortcut -> still allows commit with reference deviation, no red warning/problem marker
  const t2 = setup();
  const tw2 = attachMockTwPlanApi(t2, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      const a = { ...anchorState };
      const p0 = packToLocal(ask.from.x, ask.from.y, a);
      const p1 = packToLocal(ask.to.x, ask.to.y, a);
      cb({
        ok: true,
        cost: 1000,
        lengthM: 200,
        issues: [],
        pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 500, 0, p1[0], p1[1], 0]),
        marks: new Float32Array([])
      });
    }
  });
  t2.toolBtns.freehand.fire('click');
  drawLine(t2, 20, 40, 80, 40);
  t2.toolBtns['plan-convert'].fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.ok(tw2.previewCalls.length <= 1 + planMod.MAX_PREVIEW_REFINE_ROUNDS);
  assert.equal(t2.fields['.plan-commit'].disabled, false);
  assert.match(t2.fields['.plan-summary'].textContent, /原画との最大ずれ .*参考/);
  assert.equal(t2.fields['.plan-warning'].textContent, '');
  const problemMarkers = t2.svg.children.filter(c => c.attrs['data-role'] === 'plan-problem-marker');
  assert.equal(problemMarkers.length, 0);
});

test('TW-000017 mock: ramp ON blocks flat crossing fallback with red marker; ramp OFF allows commit with warning', async () => {
  const t = setup();
  const twMock = attachMockTwPlanApi(t, {
    flatMarkPack: [4000, 2000],
    flatMarkCode: 0.1
  });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');

  // Default ramp is ON -> blocked!
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /平面交差/);
  assert.equal(t.svg.children.filter(c => c.attrs['data-role'] === 'plan-problem-marker').length, 1);

  // Switch ramp OFF -> re-preview runs and allows commit with crossing notice marker
  t.fields['.plan-ramp'].checked = false;
  t.fields['.plan-ramp'].fire('change', { target: t.fields['.plan-ramp'] });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  assert.match(t.fields['.plan-warning'].textContent, /注意/);
  assert.equal(t.svg.children.filter(c => c.attrs['data-role'] === 'plan-crossing-marker').length, 1);

  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(twMock.editCalls.length, 1);
  assert.equal(twMock.editCalls[0].ramp, false);
});

test('TW-000017 mock: closed loop stops before preview; Geom:RadiusTooSmall retries at most twice then blocks', async () => {
  const t = setup();
  const twMock = attachMockTwPlanApi(t);
  t.toolBtns.freehand.fire('click');
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 60, clientY: 40 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 60, clientY: 80 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t.fields['.multi-commit'].fire('click');

  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  await flushMicrotasks();
  assert.equal(twMock.previewCalls.length, 0);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /閉ループ/);
  assert.equal(committedLines(t).length, 1);

  // Geom:RadiusTooSmall retry cap (max 2 retries => max 3 calls)
  const t2 = setup();
  const tw2 = attachMockTwPlanApi(t2, {
    onPreview(_ask, cb) {
      cb({ ok: false, issues: ['Geom:RadiusTooSmall'], pts: [], marks: [] });
    }
  });
  t2.toolBtns.freehand.fire('click');
  t2.toolBtns.polyline.fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 40, clientY: 80 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 60, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 80, clientY: 80 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 100, clientY: 40 });
  t2.fields['.multi-commit'].fire('click');

  t2.toolBtns['plan-convert'].fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 30, clientY: 60 });
  await flushMicrotasks();
  assert.equal(tw2.previewCalls.length, 3);
  assert.equal(t2.fields['.plan-commit'].disabled, true);
});

test('TW-000017 mock: stale preview discarded, timeout calls dropPreview, anchor shift preserves SVG reprojection', async () => {
  const t = setup();
  const pending = [];
  const twMock = attachMockTwPlanApi(t, {
    onPreview(ask, cb, helpers) {
      pending.push({ ask, cb, helpers });
    }
  });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');

  // Start preview #1
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(pending.length, 1);

  // Change speed before #1 completes -> starts preview #2 and drops #1
  t.fields['.plan-design'].value = '100';
  t.fields['.plan-design'].fire('change', { target: t.fields['.plan-design'] });
  await flushMicrotasks();
  assert.equal(pending.length, 2);
  assert.ok(twMock.dropCount() >= 1);

  // Stale #1 resolves late -> must be ignored!
  const stale = pending[0];
  stale.cb({
    ok: true,
    cost: 99999,
    lengthM: 100,
    issues: [],
    pts: new Float32Array([stale.ask.from.x, stale.ask.from.y, 0, stale.ask.to.x, stale.ask.to.y, 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, true);

  // Now #2 resolves with current anchor -> ready to commit
  const fresh = pending[1];
  const a2 = { ...fresh.helpers.anchorState };
  const p0 = fresh.helpers.packToLocal(fresh.ask.from.x, fresh.ask.from.y, a2);
  const p1 = fresh.helpers.packToLocal(fresh.ask.to.x, fresh.ask.to.y, a2);
  fresh.cb({
    ok: true,
    cost: 5000,
    lengthM: 300,
    issues: [],
    pts: new Float32Array([p0[0], p0[1], 0, p1[0], p1[1], 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);

  const beforePts = t.svg.children.find(c => c.attrs['data-role'] === 'plan-preview').attrs.points;
  // Mutate anchor far away (simulating far pan anchor().version change) and fire map move
  twMock.setAnchor({ version: 99, originX: 500000, originY: -300000 });
  t.fireMapEvent('move');
  const afterPts = t.svg.children.find(c => c.attrs['data-role'] === 'plan-preview').attrs.points;
  assert.equal(afterPts, beforePts);

  // Timeout test: trigger re-preview and fire 8000ms timeout
  const dropsBefore = twMock.dropCount();
  t.fields['.plan-repreview'].fire('click');
  await flushMicrotasks();
  assert.equal(t.pendingTimeoutCount(), 1);
  t.fireAllTimeouts();
  await flushMicrotasks();
  assert.ok(twMock.dropCount() > dropsBefore);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /タイムアウト/);
  assert.equal(committedLines(t).length, 1);
});

test('TW-000017 mock: world.version change blocks commit, double-click prevents double edit, edit failure & missing API preserve strokes', async () => {
  // 1. World version change blocks commit without calling client.edit
  const t = setup();
  const twMock = attachMockTwPlanApi(t);
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);

  twMock.worldState.version += 1;
  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(twMock.editCalls.length, 0);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /再プレビュー/);

  // 2. Rapid double-click on commit sends client.edit only once
  let resolveEdit;
  const t2 = setup();
  const tw2 = attachMockTwPlanApi(t2, {
    onEdit() {
      return new Promise(resolve => { resolveEdit = resolve; });
    }
  });
  t2.toolBtns.freehand.fire('click');
  drawLine(t2, 20, 40, 80, 40);
  t2.toolBtns['plan-convert'].fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  t2.fields['.plan-commit'].fire('click');
  t2.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw2.editCalls.length, 1);
  resolveEdit({ ok: true });
  await flushMicrotasks();

  // 3. Edit failure & markModded failure preserve strokes untouched even when eraseOriginal is ON
  const t3 = setup();
  attachMockTwPlanApi(t3, {
    onEdit() { return Promise.reject(new Error('sim rejected')); }
  });
  t3.toolBtns.freehand.fire('click');
  drawLine(t3, 20, 40, 80, 40);
  t3.toolBtns['plan-convert'].fire('click');
  t3.fields['.plan-erase'].checked = true;
  t3.fields['.plan-erase'].fire('change', { target: t3.fields['.plan-erase'] });
  t3.dispatchThroughDom(t3.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  t3.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(committedLines(t3).length, 1);
  assert.match(t3.fields['.plan-warning'].textContent, /原画は保持/);

  // 4. Missing window.tw.client blocks cleanly and preserves strokes
  const t4 = setup();
  t4.toolBtns.freehand.fire('click');
  drawLine(t4, 20, 40, 80, 40);
  t4.toolBtns['plan-convert'].fire('click');
  t4.dispatchThroughDom(t4.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t4.fields['.plan-commit'].disabled, true);
  assert.match(t4.fields['.plan-warning'].textContent, /API/);
  assert.equal(committedLines(t4).length, 1);

  // 5. markModded failure before commit blocks edit and preserves strokes
  const t5 = setup();
  const tw5 = attachMockTwPlanApi(t5);
  t5.toolBtns.freehand.fire('click');
  drawLine(t5, 20, 40, 80, 40);
  t5.toolBtns['plan-convert'].fire('click');
  t5.dispatchThroughDom(t5.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  t5.window.trainsworld.markModded = () => false;
  t5.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw5.editCalls.length, 0);
  assert.equal(committedLines(t5).length, 1);
});

test('TW-000017 regression: stale response A after B starts does not clear B timeout, and cancel safely settles pending preview', async () => {
  const t = setup();
  const pending = [];
  const twMock = attachMockTwPlanApi(t, {
    onPreview(ask, cb, helpers) {
      let rejectPromise;
      const p = new Promise((_resolve, reject) => { rejectPromise = reject; });
      pending.push({ ask, cb, helpers, rejectPromise });
      return p;
    }
  });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');

  // Start preview A
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(pending.length, 1);
  assert.equal(t.pendingTimeoutCount(), 1);

  // Start preview B before A responds -> cancels A's timer and starts B's own timer
  t.fields['.plan-design'].value = '100';
  t.fields['.plan-design'].fire('change', { target: t.fields['.plan-design'] });
  await flushMicrotasks();
  assert.equal(pending.length, 2);
  assert.equal(t.pendingTimeoutCount(), 1);

  // Delayed response from stale A arrives AFTER B started (both callback & late rejection)
  const reqA = pending[0];
  reqA.cb({
    ok: true,
    cost: 1000,
    lengthM: 200,
    issues: [],
    pts: new Float32Array([reqA.ask.from.x, reqA.ask.from.y, 0, reqA.ask.to.x, reqA.ask.to.y, 0]),
    marks: new Float32Array([])
  });
  reqA.rejectPromise(new Error('late stale rejection'));
  await flushMicrotasks();

  // B's timer MUST still be active and commit must still be disabled
  assert.equal(t.pendingTimeoutCount(), 1);
  assert.equal(t.fields['.plan-commit'].disabled, true);

  // B never responds -> B's timeout fires cleanly and calls dropPreview
  const dropsBefore = twMock.dropCount();
  t.fireAllTimeouts();
  await flushMicrotasks();
  assert.equal(t.pendingTimeoutCount(), 0);
  assert.ok(twMock.dropCount() > dropsBefore);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /タイムアウト/);
  assert.equal(committedLines(t).length, 1);

  // Cancel while preview C is in-flight clears timer and ignores delayed C response
  t.fields['.plan-repreview'].fire('click');
  await flushMicrotasks();
  assert.equal(pending.length, 3);
  assert.equal(t.pendingTimeoutCount(), 1);

  t.fields['.plan-cancel'].fire('click');
  await flushMicrotasks();
  assert.equal(t.pendingTimeoutCount(), 0);
  assert.equal(t.fields['.plan-commit'].disabled, true);

  const reqC = pending[2];
  reqC.cb({
    ok: true,
    cost: 1000,
    lengthM: 200,
    issues: [],
    pts: new Float32Array([reqC.ask.from.x, reqC.ask.from.y, 0, reqC.ask.to.x, reqC.ask.to.y, 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, true);
});

test('TW-000017 regression: mid-preview world/frame change blocks commit instead of re-approving, and {kind,lon,lat} frame compares by value', async () => {
  // Unit: {kind, lon, lat} object returned freshly each call compares equal by value
  const fakeTw = {
    world: { peek: () => ({ version: 3, edges: [], nodes: new Map(), save: { stations: [], lines: [] } }) },
    frame: () => ({ kind: 'mercator', lon: 132.455, lat: 34.385 })
  };
  const sampleStrokes = [{ id: 's1', colour: '#ff5349', geometry: [[0, 0], [0.01, 0]] }];
  const fp1 = planMod.computePlanFingerprint({ tw: fakeTw, strokes: sampleStrokes, strokeIds: ['s1'], config: { kind: 'regular' } });
  const fp2 = planMod.computePlanFingerprint({ tw: fakeTw, strokes: sampleStrokes, strokeIds: ['s1'], config: { kind: 'regular' } });
  assert.equal(planMod.fingerprintsMatch(fp1, fp2).match, true);

  fakeTw.frame = () => ({ kind: 'mercator', lon: 135.502, lat: 34.693 });
  const fp3 = planMod.computePlanFingerprint({ tw: fakeTw, strokes: sampleStrokes, strokeIds: ['s1'], config: { kind: 'regular' } });
  const diffRes = planMod.fingerprintsMatch(fp1, fp3);
  assert.equal(diffRes.match, false);
  assert.ok(diffRes.diffs.includes('frame'));

  // Mock A: world.version changes WHILE preview is in-flight -> must block and require re-preview
  const t1 = setup();
  const pending1 = [];
  const tw1 = attachMockTwPlanApi(t1, {
    onPreview(ask, cb, helpers) {
      pending1.push({ ask, cb, helpers });
    }
  });
  // Return fresh {kind, lon, lat} object on every tw.frame() call like main.ts:1023
  let currentFrame = { kind: 'local', lon: 132.455, lat: 34.385 };
  t1.window.tw.frame = () => ({ ...currentFrame });

  t1.toolBtns.freehand.fire('click');
  drawLine(t1, 20, 40, 80, 40);
  t1.toolBtns['plan-convert'].fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(pending1.length, 1);

  // World mutates mid-preview before callback arrives
  tw1.worldState.version += 1;
  const p1 = pending1[0];
  const a1 = { ...p1.helpers.anchorState };
  const s0 = p1.helpers.packToLocal(p1.ask.from.x, p1.ask.from.y, a1);
  const s1 = p1.helpers.packToLocal(p1.ask.to.x, p1.ask.to.y, a1);
  p1.cb({
    ok: true,
    cost: 4000,
    lengthM: 300,
    issues: [],
    pts: new Float32Array([s0[0], s0[1], 0, s1[0], s1[1], 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();

  assert.equal(t1.fields['.plan-commit'].disabled, true);
  assert.match(t1.fields['.plan-warning'].textContent, /再プレビュー/);
  t1.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw1.editCalls.length, 0);

  // Re-preview with stable world & fresh equal {kind,lon,lat} frame objects -> succeeds and commits
  t1.fields['.plan-repreview'].fire('click');
  await flushMicrotasks();
  assert.equal(pending1.length, 2);
  const p2 = pending1[1];
  const a2 = { ...p2.helpers.anchorState };
  const q0 = p2.helpers.packToLocal(p2.ask.from.x, p2.ask.from.y, a2);
  const q1 = p2.helpers.packToLocal(p2.ask.to.x, p2.ask.to.y, a2);
  p2.cb({
    ok: true,
    cost: 4000,
    lengthM: 300,
    issues: [],
    pts: new Float32Array([q0[0], q0[1], 0, q1[0], q1[1], 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();
  assert.equal(t1.fields['.plan-commit'].disabled, false);

  // Mock B: frame {kind,lon,lat} changes mid-preview -> blocked
  t1.fields['.plan-repreview'].fire('click');
  await flushMicrotasks();
  assert.equal(pending1.length, 3);
  currentFrame = { kind: 'local', lon: 139.767, lat: 35.681 };
  const p3 = pending1[2];
  const a3 = { ...p3.helpers.anchorState };
  const r0 = p3.helpers.packToLocal(p3.ask.from.x, p3.ask.from.y, a3);
  const r1 = p3.helpers.packToLocal(p3.ask.to.x, p3.ask.to.y, a3);
  p3.cb({
    ok: true,
    cost: 4000,
    lengthM: 300,
    issues: [],
    pts: new Float32Array([r0[0], r0[1], 0, r1[0], r1[1], 0]),
    marks: new Float32Array([])
  });
  await flushMicrotasks();
  assert.equal(t1.fields['.plan-commit'].disabled, true);
  assert.match(t1.fields['.plan-warning'].textContent, /再プレビュー/);
});

test('TW-000017 regression: client.edit ambiguous/undefined responses are not treated as success, preserve strokes, and prevent double-submit', async () => {
  for (const ambiguousResult of [undefined, null, {}, { ok: null }, true]) {
    const t = setup();
    const twMock = attachMockTwPlanApi(t, {
      onEdit() {
        return Promise.resolve(ambiguousResult);
      }
    });
    t.toolBtns.freehand.fire('click');
    drawLine(t, 20, 40, 80, 40);
    t.toolBtns['plan-convert'].fire('click');
    // Turn eraseOriginal ON to prove ambiguous response does NOT erase original strokes
    t.fields['.plan-erase'].checked = true;
    t.fields['.plan-erase'].fire('change', { target: t.fields['.plan-erase'] });
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
    await flushMicrotasks();
    assert.equal(t.fields['.plan-commit'].disabled, false);

    t.fields['.plan-commit'].fire('click');
    await flushMicrotasks();
    assert.equal(twMock.editCalls.length, 1);
    assert.equal(committedLines(t).length, 1);
    assert.equal(t.fields['.plan-commit'].disabled, true);
    assert.match(t.fields['.plan-warning'].textContent, /不明/);

    // Clicking commit again must NOT send a duplicate edit
    t.fields['.plan-commit'].fire('click');
    await flushMicrotasks();
    assert.equal(twMock.editCalls.length, 1);
  }
});

test('TW-000018 regression: rough sketch with 22.8m (>20m) valid preview enables commit, shows reference deviation, preserves original, and sends single edit', async () => {
  const t = setup();
  const twMock = attachMockTwPlanApi(t, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      const a = { ...anchorState };
      const p0 = packToLocal(ask.from.x, ask.from.y, a);
      const p1 = packToLocal(ask.to.x, ask.to.y, a);
      // Midpoint shifted by 22.8m (> regular tolM 20m)
      cb({
        ok: true,
        cost: 480000,
        lengthM: 41503,
        issues: [],
        pts: new Float32Array([
          p0[0], p0[1], 0,
          (p0[0] + p1[0]) * 0.5, p0[1] + 22.8, 0,
          p1[0], p1[1], 0
        ]),
        marks: new Float32Array([])
      });
    }
  });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();

  assert.equal(t.fields['.plan-commit'].disabled, false);
  assert.match(t.fields['.plan-summary'].textContent, /41503m/);
  assert.match(t.fields['.plan-summary'].textContent, /原画との最大ずれ 22\.8m（参考）/);
  assert.match(t.fields['.plan-summary'].textContent, /追加後に計画線の形状を調整/);
  assert.equal(t.fields['.plan-warning'].textContent, '');
  assert.equal(t.svg.children.filter(c => c.attrs['data-role'] === 'plan-problem-marker').length, 0);

  // Single edit commit preserves original stroke by default
  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(twMock.editCalls.length, 1);
  assert.equal(twMock.editCalls[0].op, 'route');
  assert.equal(committedLines(t).length, 1);
});

test('TW-000018 regression: subsequent refinement failure, error degradation, or ramp-ON flat fallback preserves best prior eligible candidate and matching RouteAsk', async () => {
  // Case A: Preview #1 returns valid ok:true with 30m error; Preview #2+ fail with Geom:RadiusTooSmall -> adopts #1
  const t1 = setup();
  let call1 = 0;
  const tw1 = attachMockTwPlanApi(t1, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      call1 += 1;
      if (call1 === 1) {
        const a = { ...anchorState };
        const p0 = packToLocal(ask.from.x, ask.from.y, a);
        const p1 = packToLocal(ask.to.x, ask.to.y, a);
        cb({
          ok: true,
          cost: 22000,
          lengthM: 1200,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 30, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
        return;
      }
      cb({ ok: false, issues: ['Geom:RadiusTooSmall'], pts: [], marks: [] });
    }
  });
  t1.toolBtns.freehand.fire('click');
  t1.toolBtns.polyline.fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 40, clientY: 40 });
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 60, clientY: 40 });
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 80, clientY: 40 });
  t1.fields['.multi-commit'].fire('click');

  t1.toolBtns['plan-convert'].fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();

  assert.ok(tw1.previewCalls.length >= 2);
  assert.equal(t1.fields['.plan-commit'].disabled, false);
  assert.equal(t1.fields['.plan-warning'].textContent, '');
  assert.match(t1.fields['.plan-summary'].textContent, /1200m/);

  t1.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw1.editCalls.length, 1);
  // Sent RouteAsk must match Preview #1 (not failed Preview #2+)
  assert.deepEqual(tw1.editCalls[0].pis, tw1.previewCalls[0].ask.pis);

  // Case B: Preview #1 has 25m error (eligible), Preview #2 degrades to 60m, Preview #3 has 5m error BUT ramp-ON flat crossing fallback -> adopts #1
  const t2 = setup();
  let call2 = 0;
  const tw2 = attachMockTwPlanApi(t2, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      call2 += 1;
      const a = { ...anchorState };
      const p0 = packToLocal(ask.from.x, ask.from.y, a);
      const p1 = packToLocal(ask.to.x, ask.to.y, a);
      if (call2 === 1) {
        cb({
          ok: true,
          cost: 15000,
          lengthM: 900,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 25, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
        return;
      }
      if (call2 === 2) {
        cb({
          ok: true,
          cost: 16000,
          lengthM: 950,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 60, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
        return;
      }
      // 5m error (<= tolM 20m) but flat crossing fallback with ramp ON -> NOT eligible!
      cb({
        ok: true,
        cost: 17000,
        lengthM: 910,
        issues: [],
        pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 5, 0, p1[0], p1[1], 0]),
        marks: new Float32Array([(p0[0] + p1[0]) * 0.5, p0[1], 0.1])
      });
    }
  });
  t2.toolBtns.freehand.fire('click');
  t2.toolBtns.polyline.fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 35, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 65, clientY: 40 });
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 80, clientY: 40 });
  t2.fields['.multi-commit'].fire('click');

  t2.toolBtns['plan-convert'].fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();

  assert.equal(tw2.previewCalls.length, 3);
  assert.equal(t2.fields['.plan-commit'].disabled, false);
  assert.match(t2.fields['.plan-summary'].textContent, /900m/);
  assert.match(t2.fields['.plan-summary'].textContent, /25\.0m（参考）/);
  assert.equal(t2.fields['.plan-warning'].textContent, '');
  assert.equal(t2.svg.children.filter(c => c.attrs['data-role'] === 'plan-problem-marker').length, 0);

  t2.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw2.editCalls.length, 1);
  assert.deepEqual(tw2.editCalls[0].pis, tw2.previewCalls[0].ask.pis);
});

test('TW-000018 regression: genuine preview failure, ramp-ON flat fallback without eligible candidate, and timeout/world-change after eligible candidate still block commit', async () => {
  // 1. Genuine preview failure (ok:false, non-retryable) -> blocked
  const t1 = setup();
  const tw1 = attachMockTwPlanApi(t1, {
    onPreview(_ask, cb) {
      cb({ ok: false, issues: ['Route:NoPath'], pts: [], marks: [] });
    }
  });
  t1.toolBtns.freehand.fire('click');
  drawLine(t1, 20, 40, 80, 40);
  t1.toolBtns['plan-convert'].fire('click');
  t1.dispatchThroughDom(t1.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t1.fields['.plan-commit'].disabled, true);
  assert.match(t1.fields['.plan-warning'].textContent, /Route:NoPath/);
  t1.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(tw1.editCalls.length, 0);

  // 2. Ramp ON + flat crossing fallback with no eligible candidate -> blocked with red marker
  const t2 = setup();
  const tw2 = attachMockTwPlanApi(t2, {
    flatMarkPack: [4000, 2000],
    flatMarkCode: 0.2
  });
  t2.toolBtns.freehand.fire('click');
  drawLine(t2, 20, 40, 80, 40);
  t2.toolBtns['plan-convert'].fire('click');
  t2.dispatchThroughDom(t2.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t2.fields['.plan-commit'].disabled, true);
  assert.match(t2.fields['.plan-warning'].textContent, /平面交差/);
  assert.equal(t2.svg.children.filter(c => c.attrs['data-role'] === 'plan-problem-marker').length, 1);
  assert.equal(tw2.editCalls.length, 0);

  // 3. Eligible candidate in round #1 followed by timeout in round #2 -> MUST NOT turn timeout into success
  const t3 = setup();
  let call3 = 0;
  const tw3 = attachMockTwPlanApi(t3, {
    onPreview(ask, cb, { anchorState, packToLocal }) {
      call3 += 1;
      if (call3 === 1) {
        const a = { ...anchorState };
        const p0 = packToLocal(ask.from.x, ask.from.y, a);
        const p1 = packToLocal(ask.to.x, ask.to.y, a);
        cb({
          ok: true,
          cost: 12000,
          lengthM: 800,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 30, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
      }
      // Call #2 intentionally never calls cb -> triggers timeout
    }
  });
  t3.toolBtns.freehand.fire('click');
  t3.toolBtns.polyline.fire('click');
  t3.dispatchThroughDom(t3.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t3.dispatchThroughDom(t3.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  t3.dispatchThroughDom(t3.svg, 'pointerdown', { clientX: 80, clientY: 40 });
  t3.fields['.multi-commit'].fire('click');
  t3.toolBtns['plan-convert'].fire('click');
  t3.dispatchThroughDom(t3.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(tw3.previewCalls.length, 2);
  t3.fireAllTimeouts();
  await flushMicrotasks();
  assert.equal(t3.fields['.plan-commit'].disabled, true);
  assert.match(t3.fields['.plan-warning'].textContent, /タイムアウト/);

  // 4. Eligible candidate in round #1 followed by world.version mutation before round #2 completes -> MUST block
  const t4 = setup();
  let call4 = 0;
  let pending4 = null;
  const tw4 = attachMockTwPlanApi(t4, {
    onPreview(ask, cb, helpers) {
      call4 += 1;
      if (call4 === 1) {
        const a = { ...helpers.anchorState };
        const p0 = helpers.packToLocal(ask.from.x, ask.from.y, a);
        const p1 = helpers.packToLocal(ask.to.x, ask.to.y, a);
        cb({
          ok: true,
          cost: 12000,
          lengthM: 800,
          issues: [],
          pts: new Float32Array([p0[0], p0[1], 0, (p0[0] + p1[0]) * 0.5, p0[1] + 30, 0, p1[0], p1[1], 0]),
          marks: new Float32Array([])
        });
        return;
      }
      pending4 = { ask, cb, helpers };
    }
  });
  t4.toolBtns.freehand.fire('click');
  t4.toolBtns.polyline.fire('click');
  t4.dispatchThroughDom(t4.svg, 'pointerdown', { clientX: 20, clientY: 40 });
  t4.dispatchThroughDom(t4.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  t4.dispatchThroughDom(t4.svg, 'pointerdown', { clientX: 80, clientY: 40 });
  t4.fields['.multi-commit'].fire('click');
  t4.toolBtns['plan-convert'].fire('click');
  t4.dispatchThroughDom(t4.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.ok(pending4);
  tw4.worldState.version += 1;
  pending4.cb({ ok: false, issues: ['Geom:RadiusTooSmall'], pts: [], marks: [] });
  await flushMicrotasks();
  assert.equal(t4.fields['.plan-commit'].disabled, true);
  assert.match(t4.fields['.plan-warning'].textContent, /再プレビュー/);
  assert.equal(tw4.editCalls.length, 0);
});

// ============================================================================
// TW-000020: Short tool names, re-click toggle, title/no-map hide, no scroll
// ============================================================================

test('TW-000020: all 6 tools toggle off on second click with game input restored, switch directly to another tool, and use updated tool labels', () => {
  const t = setup();
  const gameClicks = [];
  const gameKeys = [];
  t.window.addEventListener('click', () => gameClicks.push('click'));
  t.window.addEventListener('keydown', e => gameKeys.push(e.key));

  // Updated user-facing names and no "none" button
  assert.equal(t.toolBtns.none, undefined);
  assert.doesNotMatch(t.shadow.innerHTML, /data-tool="none"|通常操作<\/button>|同色経路消し|計画線変換/);
  assert.match(t.shadow.innerHTML, /data-tool="same-colour"[^>]*>まとめ消し</);
  assert.match(t.shadow.innerHTML, /data-tool="plan-convert"[^>]*>計画にする</);
  assert.match(t.shadow.innerHTML, /つながった同色の線が対象/);

  const allTools = ['freehand', 'polyline', 'curve', 'eraser', 'same-colour', 'plan-convert'];
  for (const name of allTools) {
    t.toolBtns[name].fire('click');
    assert.equal(t.toolBtns[name].getAttribute('aria-pressed'), 'true', `${name} should activate`);
    assert.equal(t.svg.style.pointerEvents, 'auto');
    assert.equal(t.mapHandlers.dragPan.isEnabled(), false);

    // Same button second click deactivates and restores normal game input
    t.toolBtns[name].fire('click');
    assertNoToolActive(t);
    assert.equal(t.svg.style.pointerEvents, 'none');
    assert.equal(t.mapHandlers.dragPan.isEnabled(), true);

    gameClicks.length = 0;
    gameKeys.length = 0;
    t.dispatchThroughDom(t.canvas, 'click');
    const keyEv = t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true });
    assert.deepEqual(gameClicks, ['click']);
    assert.equal(keyEv.defaultPrevented, false);
    assert.deepEqual(gameKeys, ['z']);
  }

  // Direct switch between different tools without deactivating first
  t.toolBtns['same-colour'].fire('click');
  assert.match(t.fields['.status'].textContent, /つながった同色の線が対象/);
  t.toolBtns['plan-convert'].fire('click');
  assert.equal(t.toolBtns['same-colour'].getAttribute('aria-pressed'), 'false');
  assert.equal(t.toolBtns['plan-convert'].getAttribute('aria-pressed'), 'true');
  assert.equal(t.svg.style.pointerEvents, 'auto');
  assert.equal(t.confirmations(), 1);
});

test('TW-000020: panel stays hidden on title/no-map/ui-hidden, auto-shows after >60s wait, and safely cancels transients while preserving committed strokes on hide', async () => {
  // Case A: Initial title screen (choosing class) with map present -> hidden immediately, no polling, auto-shows when choosing removed
  const tTitle = setup({ choosing: true });
  assert.equal(tTitle.host.style.display, 'none');
  assert.equal(tTitle.host.style.pointerEvents, 'none');
  assert.equal(tTitle.activeIntervalCount(), 0);
  tTitle.toolBtns.freehand.fire('click');
  assertNoToolActive(tTitle);
  assert.equal(tTitle.svg.style.pointerEvents, 'none');

  tTitle.root.classList.remove('choosing');
  tTitle.triggerRootMutation();
  assert.equal(tTitle.host.style.display, '');
  assert.equal(tTitle.host.style.pointerEvents, 'auto');

  // Case B: Initial title screen + no map -> hidden with no polling; opens after >60s wait without fixed 60s timeout cutoff
  const tWait = setup({ choosing: true, noMap: true, allowInterval: true });
  assert.equal(tWait.host.style.display, 'none');
  assert.equal(tWait.activeIntervalCount(), 0);
  // Leave title screen before map is ready -> starts lightweight wait timer
  tWait.root.classList.remove('choosing');
  tWait.triggerRootMutation();
  assert.equal(tWait.host.style.display, 'none');
  assert.equal(tWait.activeIntervalCount(), 1);
  // Exceed 60 seconds (65 ticks) before map appears -> must NOT give up
  tWait.tickIntervals(65);
  assert.equal(tWait.activeIntervalCount(), 1);
  assert.equal(tWait.host.style.display, 'none');
  // Map finally becomes available -> auto-attaches, displays panel, stops polling
  tWait.window.tw.map = tWait.map;
  tWait.tickIntervals(1);
  assert.equal(tWait.host.style.display, '');
  assert.equal(tWait.host.style.pointerEvents, 'auto');
  assert.equal(tWait.activeIntervalCount(), 0);
  assert.ok(tWait.getSvg());

  // Case C: Active game -> draw committed stroke, start transient gesture/draft/preview -> return to title -> hides, releases input, cancels transients, preserves committed stroke
  const t = setup({ allowInterval: true });
  assert.equal(t.activeIntervalCount(), 0);
  const twMock = attachMockTwPlanApi(t);
  const gameClicks = [];
  const gameKeys = [];
  t.window.addEventListener('click', () => gameClicks.push('click'));
  t.window.addEventListener('keydown', e => gameKeys.push(e.key));

  // Commit 1 stroke
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  assert.equal(committedLines(t).length, 1);

  // Start an uncommitted freehand drag, then return to title
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 90 });
  t.dispatchThroughDom(t.svg, 'pointermove', { clientX: 80, clientY: 90 });
  t.root.classList.add('choosing');
  t.triggerRootMutation();
  assert.equal(t.host.style.display, 'none');
  assert.equal(t.host.style.pointerEvents, 'none');
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');
  assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
  assert.equal(committedLines(t).length, 1); // uncommitted drag cancelled, committed stroke preserved
  t.dispatchThroughDom(t.canvas, 'click');
  const keyOnTitle = t.dispatchThroughDom(t.canvas, 'keydown', { key: 'z', ctrlKey: true });
  assert.deepEqual(gameClicks, ['click']);
  assert.equal(keyOnTitle.defaultPrevented, false);
  assert.deepEqual(gameKeys, ['z']);

  // Return to game -> panel reappears with committed stroke intact
  t.root.classList.remove('choosing');
  t.triggerRootMutation();
  assert.equal(t.host.style.display, '');
  assert.equal(committedLines(t).length, 1);

  // Start multi-point draft, then return to title -> draft cancelled
  t.toolBtns.polyline.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 120 });
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 80, clientY: 120 });
  assert.equal(t.fields['.multi-count'].textContent, '2 点');
  t.root.classList.add('choosing');
  t.triggerRootMutation();
  assert.equal(t.fields['.multi-count'].textContent, '0 点');
  assert.equal(committedLines(t).length, 1);

  // Return to game, start plan preview, then hide via ui-hidden -> preview dropped, tool deactivated, input released
  t.root.classList.remove('choosing');
  t.triggerRootMutation();
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  const dropsBefore = twMock.dropCount();
  t.root.classList.add('ui-hidden');
  t.triggerRootMutation();
  assert.equal(t.host.style.display, 'none');
  assertNoToolActive(t);
  assert.equal(t.svg.style.pointerEvents, 'none');
  assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
  assert.ok(twMock.dropCount() > dropsBefore);
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.equal(committedLines(t).length, 1);

  // Un-hide ui-hidden -> panel reappears
  t.root.classList.remove('ui-hidden');
  t.triggerRootMutation();
  assert.equal(t.host.style.display, '');

  // Map becomes unavailable -> hides and releases input, then auto-reattaches when map returns
  t.toolBtns.eraser.fire('click');
  t.window.tw.map = null;
  t.triggerRootMutation();
  assert.equal(t.host.style.display, 'none');
  assertNoToolActive(t);
  assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
  assert.equal(t.activeIntervalCount(), 1);
  t.window.tw.map = t.map;
  t.tickIntervals(1);
  assert.equal(t.host.style.display, '');
  assert.equal(t.activeIntervalCount(), 0);
  assert.equal(t.getSvg().children.filter(c => c.tagName === 'POLYLINE' && c.attrs['data-stroke-id']).length, 1);
});

test('TW-000020 regression: ordinary tools and title/theme/ui-hidden mutations never drop an unowned game preview', () => {
  for (const initial of [{}, { choosing: true }, { uiHidden: true }, { noMap: true, allowInterval: true }]) {
    let gameDrops = 0;
    const t = setup({ ...initial, client: { dropPreview() { gameDrops++; } } });
    assert.equal(gameDrops, 0, 'initial environment sync must leave the game preview alone');
    if (!initial.choosing && !initial.uiHidden && !initial.noMap) {
      t.toolBtns.freehand.fire('click');
      drawLine(t);
      t.toolBtns.eraser.fire('click');
      t.fields['.undo'].fire('click');
      t.fields['.clear'].fire('click');
      t.toolBtns['plan-convert'].fire('click'); // Selecting the tool does not request a preview.
      t.fields['.plan-cancel'].fire('click');
      t.toolBtns['plan-convert'].fire('click');
    }
    const clicks = [];
    const keys = [];
    t.window.addEventListener('click', () => clicks.push('click'));
    t.window.addEventListener('keydown', e => keys.push(e.key));
    for (const hidden of ['choosing', 'ui-hidden']) {
      t.root.classList.add(hidden);
      t.triggerRootMutation();
      t.root.classList.toggle('dark');
      t.triggerRootMutation();
      t.root.style.zoom = '1.25';
      t.triggerRootMutation();
      t.dispatchThroughDom(t.canvas, 'click');
      assert.equal(t.dispatchThroughDom(t.canvas, 'keydown', { key: 'Escape' }).defaultPrevented, false);
      t.root.classList.remove(hidden);
      t.triggerRootMutation();
    }
    assert.equal(gameDrops, 0, 'no extension request means no shared queue cancellation');
    assert.deepEqual(clicks, ['click', 'click']);
    assert.deepEqual(keys, ['Escape', 'Escape']);
  }
});

test('TW-000020 regression: hiding cancels a held or pending extension preview exactly once on its originating client', async () => {
  for (const pending of [false, true]) {
    const t = setup();
    let answerLater;
    const tw = attachMockTwPlanApi(t, pending ? { onPreview(_ask, cb) { answerLater = cb; } } : {});
    t.toolBtns.freehand.fire('click');
    drawLine(t, 20, 40, 80, 40);
    t.toolBtns['plan-convert'].fire('click');
    assert.equal(tw.dropCount(), 0);
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
    await flushMicrotasks();
    assert.equal(tw.previewCalls.length, 1);
    assert.equal(t.fields['.plan-commit'].disabled, pending);
    assert.equal(t.pendingTimeoutCount(), pending ? 1 : 0);

    // Replacing the API must not redirect cancellation to another client's queue.
    let replacementDrops = 0;
    if (pending) t.window.tw.client = { dropPreview() { replacementDrops++; } };
    t.root.classList.add('ui-hidden');
    t.triggerRootMutation();
    await flushMicrotasks();
    assert.equal(tw.dropCount(), 1, 'clearPlanPreview and setEditing must share one ownership release');
    assert.equal(replacementDrops, 0);
    assert.equal(t.pendingTimeoutCount(), 0);
    assertNoToolActive(t);
    if (answerLater) {
      answerLater({ ok: true, pts: new Float32Array([0, 0, 0, 1, 1, 0]), marks: new Float32Array() });
      await flushMicrotasks();
    }
    t.fireAllTimeouts();
    for (let i = 0; i < 3; i++) {
      t.root.classList.toggle('dark');
      t.triggerRootMutation();
      t.root.style.zoom = String(1 + i / 10);
      t.triggerRootMutation();
    }
    assert.equal(tw.dropCount(), 1, 'stale callbacks, timers and unrelated mutations must not drop again');
    assert.equal(replacementDrops, 0);
    assert.equal(t.fields['.plan-commit'].disabled, true);
    assert.equal(committedLines(t).length, 1);
  }
});

test('TW-000020 regression: edit releases its preview before sending and its late answer leaves a subsequent game preview alone', async () => {
  for (const outcome of ['success', 'ambiguous', 'failure']) {
    const t = setup();
    let resolveEdit;
    let rejectEdit;
    let gamePreviewActive = false;
    let gameDrops = 0;
    let dropsAtEdit;
    const tw = attachMockTwPlanApi(t, { onEdit() {
      dropsAtEdit = tw.dropCount();
      return new Promise((resolve, reject) => { resolveEdit = resolve; rejectEdit = reject; });
    } });
    const drop = t.window.tw.client.dropPreview;
    t.window.tw.client.dropPreview = () => {
      if (gamePreviewActive) gameDrops++;
      drop();
    };
    t.toolBtns.freehand.fire('click');
    drawLine(t, 20, 40, 80, 40);
    t.toolBtns['plan-convert'].fire('click');
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
    await flushMicrotasks();
    t.fields['.plan-commit'].fire('click');
    t.fields['.plan-commit'].fire('click');
    assert.equal(dropsAtEdit, 1, 'owned preview must be released before edit, which does not clear Newest');
    assert.equal(tw.editCalls.length, 1);
    t.root.classList.add('ui-hidden');
    t.triggerRootMutation();
    assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
    assertNoToolActive(t);
    gamePreviewActive = true; // Game input is now released; the shared queue can belong to the game.
    if (outcome === 'failure') rejectEdit(new Error('refused'));
    else resolveEdit(outcome === 'success' ? { ok: true } : undefined);
    await flushMicrotasks();
    t.root.style.zoom = '1.5';
    t.triggerRootMutation();
    assert.equal(tw.dropCount(), 1);
    assert.equal(gameDrops, 0, 'late extension cleanup must not cancel the game preview');
    assert.equal(tw.editCalls.length, 1);
    assert.equal(committedLines(t).length, 1);
    assert.equal(t.fields['.plan-commit'].disabled, true);
  }
});

test('TW-000020 regression: map detach/reattach binds move/resize once, with off or without off, and ignores old maps', () => {
  for (const noMapOff of [false, true]) {
    const t = setup({ noMapOff, allowInterval: true });
    const replacementListeners = {};
    const replacement = {
      ...t.map,
      on(ev, fn) { (replacementListeners[ev] ||= []).push(fn); },
      off(ev, fn) { replacementListeners[ev] = (replacementListeners[ev] || []).filter(l => l !== fn); }
    };
    let renders = 0;
    t.toolBtns.freehand.fire('click');
    drawLine(t, 20, 40, 80, 40);
    t.toolBtns.freehand.fire('click');
    const project = t.map.project;
    t.map.project = (...args) => { renders++; return project(...args); };
    replacement.project = t.map.project;
    let placements = 0;
    const getRect = t.host.getBoundingClientRect.bind(t.host);
    t.host.getBoundingClientRect = () => { placements++; return getRect(); };
    function expectEvent(fire, ev, expected) {
      renders = 0;
      placements = 0;
      fire(ev);
      assert.equal(renders, expected * 2, `${ev} projection count (noMapOff=${noMapOff})`);
      assert.equal(placements, ev === 'resize' ? expected : 0, `${ev} placement count`);
    }
    for (let i = 0; i < 3; i++) {
      for (const ev of ['move', 'resize']) {
        assert.equal(t.mapEventListenerCount(ev), 1);
        expectEvent(t.fireMapEvent, ev, 1);
      }
      t.window.tw.map = null;
      t.triggerRootMutation();
      for (const ev of ['move', 'resize']) {
        assert.equal(t.mapEventListenerCount(ev), noMapOff ? 1 : 0);
        expectEvent(t.fireMapEvent, ev, 0);
      }
      t.window.tw.map = t.map;
      t.tickIntervals();
    }
    t.window.tw.map = replacement;
    t.triggerRootMutation();
    for (const ev of ['move', 'resize']) {
      expectEvent(t.fireMapEvent, ev, 0);
      expectEvent(name => replacementListeners[name].forEach(fn => fn()), ev, 1);
    }
    t.window.tw.map = t.map;
    t.triggerRootMutation();
    for (const ev of ['move', 'resize']) {
      assert.equal(t.mapEventListenerCount(ev), 1);
      expectEvent(t.fireMapEvent, ev, 1);
      expectEvent(name => replacementListeners[name].forEach(fn => fn()), ev, 0);
    }
  }
});
async function pendingPlanCommit(t, options = {}) {
  let resolveEdit, rejectEdit;
  const api = attachMockTwPlanApi(t, {
    onEdit: () => new Promise((resolve, reject) => { resolveEdit = resolve; rejectEdit = reject; })
  });
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');
  if (options.erase) { t.fields['.plan-erase'].checked = true; t.fields['.plan-erase'].fire('change'); }
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, false);
  t.fields['.plan-commit'].fire('click');
  assert.equal(api.editCalls.length, 1);
  return { api, resolveEdit, rejectEdit };
}

test('TW-000022: edit deadline restores Escape, tools, Undo and game input without permitting re-preview/resubmission', async () => {
  const t = setup();
  const pending = await pendingPlanCommit(t, { erase: true });
  assert.deepEqual(t.pendingTimeoutDelays(), [8000]);
  t.fireAllTimeouts();
  await flushMicrotasks();
  assert.equal(committedLines(t).length, 1, 'deadline is not evidence of successful edit');
  assert.match(t.fields['.plan-warning'].textContent, /結果.*不明/);
  t.fields['.plan-repreview'].fire('click');
  t.fields['.plan-commit'].fire('click');
  await flushMicrotasks();
  assert.equal(pending.api.editCalls.length, 1);
  t.dispatchThroughDom(t.svg, 'keydown', { key: 'Escape' });
  t.dispatchThroughDom(t.svg, 'keydown', { key: 'Escape' });
  assertNoToolActive(t);
  assert.equal(t.mapHandlers.dragPan.isEnabled(), true);
  const ev = t.dispatchThroughDom(t.canvas, 'pointerdown');
  assert.equal(ev.stopped, false, 'ordinary game input is released');
  t.toolBtns.freehand.fire('click');
  drawLine(t, 20, 80, 80, 80);
  assert.equal(committedLines(t).length, 2);
  t.fields['.undo'].fire('click');
  assert.equal(committedLines(t).length, 1);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
  await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.equal(pending.api.previewCalls.length, 1, 'unresolved edit survives clearing selection and tool changes');
  assert.equal(pending.api.editCalls.length, 1);
});

test('TW-000022: late outcomes never erase originals or disturb a new client preview', async () => {
  for (const outcome of ['success', 'failure', 'rejection', 'ambiguous']) {
    const t = setup();
    const pending = await pendingPlanCommit(t, { erase: true });
    const oldClient = t.window.tw.client;
    t.fireAllTimeouts(); await flushMicrotasks();
    t.toolBtns.freehand.fire('click');
    drawLine(t, 20, 80, 80, 80);
    const next = attachMockTwPlanApi(t);
    t.toolBtns['plan-convert'].fire('click');
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 80 });
    await flushMicrotasks();
    const preview = t.svg.children.find(n => n.attrs['data-role'] === 'plan-preview');
    const summary = t.fields['.plan-summary'].textContent;
    const drops = next.dropCount();
    if (outcome === 'rejection') pending.rejectEdit(new Error('connection lost'));
    else pending.resolveEdit(outcome === 'success' ? { ok: true } : outcome === 'failure' ? { ok: false } : undefined);
    await flushMicrotasks();
    assert.equal(committedLines(t).length, 2);
    assert.equal(t.svg.children.find(n => n.attrs['data-role'] === 'plan-preview'), preview);
    assert.equal(t.fields['.plan-summary'].textContent, summary);
    assert.equal(t.fields['.plan-commit'].disabled, false);
    assert.equal(next.dropCount(), drops);
    t.fields['.plan-cancel'].fire('click');
    t.window.tw.client = oldClient;
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 });
    await flushMicrotasks();
    assert.equal(t.fields['.plan-commit'].disabled, outcome !== 'failure', 'only explicit failure permits retry of the source');
    assert.equal(pending.api.editCalls.length, 1);
  }
});

test('TW-000022: game/frame/client switch before deadline detaches edit and preserves new drawings on late success', async () => {
  for (const change of ['client', 'frame', 'map', 'game', 'hidden']) {
    const t = setup();
    const pending = await pendingPlanCommit(t, { erase: true });
    if (change === 'client') attachMockTwPlanApi(t);
    if (change === 'frame') pending.api.setFrame(101);
    if (change === 'map') t.window.tw.map = { ...t.map };
    if (change === 'game') {
      pending.api.worldState.save = { ...pending.api.worldState.save };
      pending.api.setMoney({ game: 2 }); // Same network, client, store and frame; a new load generation.
    }
    if (change === 'hidden') t.root.classList.add('ui-hidden');
    t.triggerRootMutation(); await flushMicrotasks();
    if (change === 'hidden') { t.root.classList.remove('ui-hidden'); t.triggerRootMutation(); }
    t.toolBtns.freehand.fire('click');
    const svg = t.getSvg();
    t.dispatchThroughDom(svg, 'pointerdown', { clientX: 20, clientY: 80 });
    t.dispatchThroughDom(svg, 'pointermove', { clientX: 80, clientY: 80 });
    t.dispatchThroughDom(svg, 'pointerup', { clientX: 80, clientY: 80 });
    const linesBefore = svg.children.filter(n => n.attrs['data-stroke-id'] && !n.attrs['data-role']);
    assert.equal(linesBefore.length, 2);
    pending.resolveEdit({ ok: true }); await flushMicrotasks();
    assert.deepEqual(svg.children.filter(n => n.attrs['data-stroke-id'] && !n.attrs['data-role']), linesBefore);
    assert.equal(pending.api.editCalls.length, 1);
  }
});

test('TW-000022: client replacement with identical fingerprint requires fresh preview before edit', async () => {
  const t = setup();
  attachMockTwPlanApi(t);
  t.toolBtns.freehand.fire('click'); drawLine(t, 20, 40, 80, 40);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 50, clientY: 40 }); await flushMicrotasks();
  const next = attachMockTwPlanApi(t);
  t.fields['.plan-commit'].fire('click'); await flushMicrotasks();
  assert.equal(next.editCalls.length, 0);
  assert.match(t.fields['.plan-warning'].textContent, /再プレビュー/);
});

test('TW-000022: frozen erase input is unchanged, unchanged strokes share identity and cut metadata survives snapshots', () => {
  function freeze(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  }
  const t = setup();
  const gen = geom.createIdGenerator();
  const strokes = [
    geom.createStroke(gen, { colour: '#112233', widthPx: 4, geometry: [[0, 0], [100, 0]] }),
    geom.createStroke(gen, { colour: '#112233', widthPx: 4, geometry: [[0, 100], [100, 100]] })
  ];
  const before = JSON.stringify(strokes); freeze(strokes);
  const erased = geom.eraseStrokesWithCapsule(strokes, t.map, [50, 0], [50, 0], 8, gen);
  assert.equal(JSON.stringify(strokes), before);
  assert.equal(erased.strokes.at(-1), strokes[1]);
  assert.equal(erased.strokes.length, 3);
  assert.ok(erased.strokes[0].endpointBlocks.end.length);
  const snapshot = erased.strokes.slice(); freeze(erased.strokes);
  geom.eraseStrokesWithCapsule(erased.strokes, t.map, [20, 0], [20, 0], 5, gen);
  assert.deepEqual(snapshot, erased.strokes);
});

test('TW-000022: 120 x 100-point strokes retain SVG nodes, coalesce 100 input events and reproject once per view frame', () => {
  const t = setup({ manualFrames: true });
  t.toolBtns.freehand.fire('click');
  for (let line = 0; line < 120; line++) {
    t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 20, clientY: 40 + line * 3 });
    for (let point = 1; point < 100; point++) t.dispatchThroughDom(t.svg, 'pointermove', { clientX: 20 + point, clientY: 40 + line * 3 });
    t.dispatchThroughDom(t.svg, 'pointerup');
  }
  t.flushLayout();
  const nodes = committedLines(t);
  assert.equal(nodes.length, 120);
  let projected = 0, created = 0;
  const project = t.map.project;
  t.map.project = p => { projected++; return project(p); };
  const create = t.document.createElementNS;
  t.document.createElementNS = (...args) => { created++; return create(...args); };
  t.toolBtns.eraser.fire('click');
  for (let i = 0; i < 100; i++) t.dispatchThroughDom(t.svg, 'pointermove', { clientX: 200 + i, clientY: 200 });
  assert.equal(projected, 0); assert.equal(created, 0);
  t.flushLayout();
  assert.equal(projected, 0, 'static points need no projection for cursor movement');
  assert.equal(created, 1, '100 movements create one current cursor ring');
  assert.deepEqual(committedLines(t), nodes);
  projected = 0; created = 0;
  t.setOffset(25, 10);
  for (let i = 0; i < 40; i++) { t.fireMapEvent('move'); t.fireMapEvent('resize'); }
  assert.equal(projected, 0);
  t.flushLayout();
  assert.equal(projected, 12000, '80 view events produce one projection pass');
  assert.equal(created, 1, 'only the transient cursor is recreated');
  assert.deepEqual(committedLines(t), nodes);
  assert.equal(nodes[0].attrs.points.split(' ')[0], '35,30');
  t.toolBtns.freehand.fire('click'); t.flushLayout();
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX: 200, clientY: 500 });
  projected = 0; created = 0;
  for (let i = 0; i < 100; i++) t.dispatchThroughDom(t.svg, 'pointermove', { clientX: 200 + i, clientY: 500 });
  t.flushLayout();
  assert.equal(projected, 101, 'only the current stroke is projected once');
  assert.equal(created, 1);
  t.dispatchThroughDom(t.svg, 'pointerup'); t.flushLayout();
  t.fields['.undo'].fire('click'); t.flushLayout();
  assert.deepEqual(committedLines(t), nodes, 'Undo preserves survivor nodes and order');
});
test('TW-000022: unknown source reservation survives client replacement and partial erasure; late success still forbids duplicate source', async () => {
  const t = setup();
  const pending = await pendingPlanCommit(t);
  t.fireAllTimeouts(); await flushMicrotasks();
  const next = attachMockTwPlanApi(t);
  t.fields['.plan-repreview'].fire('click'); await flushMicrotasks();
  assert.equal(next.previewCalls.length, 0, 'replacing client cannot bypass source reservation');
  pending.resolveEdit({ ok:true }); await flushMicrotasks();
  t.toolBtns.eraser.fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX:50, clientY:40 });
  t.dispatchThroughDom(t.svg, 'pointerup', { clientX:50, clientY:40 });
  assert.equal(committedLines(t).length, 2);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg, 'pointerdown', { clientX:25, clientY:40 }); await flushMicrotasks();
  assert.equal(t.fields['.plan-commit'].disabled, true);
  assert.match(t.fields['.plan-warning'].textContent, /重複/);
  assert.equal(next.previewCalls.length, 0, 'fragments retain original source identity');
});

test('TW-000022: transport throw, rejection and empty response reserve edits across tool/config changes', async () => {
  for (const onEdit of [() => { throw new Error('lost'); }, () => Promise.reject(new Error('lost')), () => undefined]) {
    const t = setup();
    const api = attachMockTwPlanApi(t, { onEdit });
    t.toolBtns.freehand.fire('click'); drawLine(t,20,40,80,40);
    t.toolBtns['plan-convert'].fire('click');
    t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
    t.fields['.plan-commit'].fire('click'); await flushMicrotasks();
    t.toolBtns.polyline.fire('click');
    t.toolBtns['plan-convert'].fire('click');
    t.fields['.plan-design'].value='100'; t.fields['.plan-design'].fire('change');
    t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
    t.fields['.plan-commit'].fire('click');
    assert.equal(api.editCalls.length,1);
    assert.equal(api.previewCalls.length,1);
    assert.equal(committedLines(t).length,1);
  }
});
function answerMockRoute({ ask, cb, helpers }) {
  const points = [ask.from, ...ask.pis, ask.to].flatMap(p => {
    const [x,y] = helpers.packToLocal(p.x,p.y,helpers.anchorState);
    return [x,y,0];
  });
  cb({ ok:true, cost:0, lengthM:100, issues:[], pts:new Float64Array(points), marks:[] });
}

function cashTick(api, cash) {
  // clockClient.toWorld creates a new save wrapper for each taken state.
  api.worldState.save = { ...api.worldState.save, cash };
  api.setMoney({ cash });
}

test('TW-000022 review: ordinary cash/state ticks preserve pending and ready previews; own edit state preserves normal success and optional erase', async () => {
  for (const erase of [false,true]) {
    const t = setup();
    let preview, resolveEdit;
    const api = attachMockTwPlanApi(t, {
      onPreview(ask,cb,helpers) { preview = { ask,cb,helpers }; },
      onEdit() { return new Promise(resolve => { resolveEdit=resolve; }); }
    });
    t.toolBtns.freehand.fire('click'); drawLine(t,20,40,80,40);
    t.toolBtns['plan-convert'].fire('click');
    if (erase) { t.fields['.plan-erase'].checked=true; t.fields['.plan-erase'].fire('change'); }
    t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40});
    await flushMicrotasks();
    const originalSave = api.worldState.save;
    const version = api.worldState.version;
    cashTick(api,99);
    assert.notEqual(api.worldState.save,originalSave);
    assert.equal(api.worldState.version,version);
    answerMockRoute(preview); await flushMicrotasks();
    assert.equal(t.fields['.plan-commit'].disabled,false,'cash tick during preview keeps candidate valid');
    const readyLine = t.svg.children.find(n => n.attrs['data-role']==='plan-preview');
    cashTick(api,98); t.triggerRootMutation();
    assert.equal(t.fields['.plan-commit'].disabled,false);
    assert.equal(t.svg.children.find(n => n.attrs['data-role']==='plan-preview'),readyLine);
    t.fields['.plan-commit'].fire('click');
    assert.equal(api.editCalls.length,1,'completed preview survives another cash tick at confirmation');
    assert.deepEqual(api.editContexts[0],{ early:false,game:1,arity:3 });
    // An edit normally changes network state as well as rebuilding its save wrapper.
    api.worldState.version++;
    api.worldState.edges = [...api.worldState.edges,{id:'own-new-edge'}];
    cashTick(api,97); t.triggerRootMutation();
    resolveEdit({ok:true}); await flushMicrotasks();
    assert.match(t.fields['.plan-summary'].textContent,/計画線を追加した/);
    assert.equal(t.fields['.plan-warning'].textContent,'');
    assert.equal(committedLines(t).length,erase ? 0 : 1);
    if (erase) { t.fields['.undo'].fire('click'); assert.equal(committedLines(t).length,1); }
  }
});

test('TW-000022 review: same-content game loads invalidate pending or ready previews with client, world and frame retained', async () => {
  for (const phase of ['pending','ready']) {
    const t=setup(); let preview;
    const api=attachMockTwPlanApi(t,{onPreview(ask,cb,helpers) { preview={ask,cb,helpers}; }});
    t.toolBtns.freehand.fire('click'); drawLine(t,20,40,80,40);
    t.toolBtns['plan-convert'].fire('click');
    t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
    if (phase==='ready') { answerMockRoute(preview); await flushMicrotasks(); assert.equal(t.fields['.plan-commit'].disabled,false); }
    const worldBefore=JSON.stringify(api.worldState);
    api.worldState.save={...api.worldState.save};
    api.setMoney({game:2});
    assert.equal(JSON.stringify(api.worldState),worldBefore,'a load can have identical network contents and version');
    if (phase==='pending') { answerMockRoute(preview); await flushMicrotasks(); }
    t.fields['.plan-commit'].fire('click'); await flushMicrotasks();
    assert.equal(api.editCalls.length,0);
    assert.match(t.fields['.plan-warning'].textContent,/再プレビュー/);
    assert.equal(committedLines(t).length,1);
  }
});

test('TW-000022 review: late outcomes after same-client game load protect newly drawn originals and retain unknown reservations', async () => {
  for (const outcome of ['success','failure','rejection','ambiguous']) {
    const t=setup(); const pending=await pendingPlanCommit(t,{erase:true});
    t.fireAllTimeouts(); await flushMicrotasks();
    cashTick(pending.api,90); pending.api.setMoney({game:2}); t.triggerRootMutation();
    t.toolBtns.freehand.fire('click'); drawLine(t,20,80,80,80);
    const before=committedLines(t);
    if (outcome==='rejection') pending.rejectEdit(new Error('lost'));
    else pending.resolveEdit(outcome==='success' ? {ok:true} : outcome==='failure' ? {ok:false} : undefined);
    await flushMicrotasks();
    assert.deepEqual(committedLines(t),before);
    assert.equal(pending.api.editCalls.length,1);
    t.toolBtns['plan-convert'].fire('click');
    t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
    assert.equal(t.fields['.plan-commit'].disabled,outcome!=='failure');
    assert.equal(pending.api.editCalls.length,1,'no outcome triggers an automatic resend');
  }
});

test('TW-000022 review: optional load count is a value snapshot, with a tick-safe fallback when debug moneyState is unavailable', () => {
  const {createConnection}=require('./connection.js');
  const t=setup(); const api=attachMockTwPlanApi(t);
  const connection=createConnection(t.window,planMod,()=>0);
  const known=connection.context();
  cashTick(api,12);
  assert.equal(connection.isCurrent(known),true);
  // Even a mutable money snapshot must not mutate the captured load count.
  t.window.tw.moneyState.peek().game++;
  assert.equal(connection.isCurrent(known),false);
  for (const moneyState of [undefined,{peek:()=>null},{peek:()=>{throw new Error('unavailable');}}]) {
    t.window.tw.moneyState=moneyState;
    const fallback=connection.context();
    cashTick(api,11);
    assert.equal(connection.isCurrent(fallback),true,'missing metadata must not compare ephemeral save references');
    t.window.tw.client={...t.window.tw.client};
    assert.equal(connection.isCurrent(fallback),false,'connection exchange remains detectable without metadata');
  }
  t.window.tw.moneyState={peek:()=>({game:0,cash:10})};
  const zero=connection.context();
  assert.equal(zero.game,0);
  t.window.tw.moneyState={peek:()=>({game:1,cash:10})};
  assert.equal(connection.isCurrent(zero),false);
});
test('TW-000022 review: missing debug moneyState permits ordinary tick/preview but never releases an unresolved edit reservation', async () => {
  const t=setup();
  const api=attachMockTwPlanApi(t,{onEdit:()=>new Promise(()=>{})});
  delete t.window.tw.moneyState;
  t.toolBtns.freehand.fire('click'); drawLine(t,20,40,80,40);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
  cashTick(api,99);
  t.fields['.plan-commit'].fire('click');
  assert.equal(api.editCalls.length,1,'missing load count must not block ordinary playback on every state');
  assert.deepEqual(api.editContexts[0],{ early:undefined,game:undefined,arity:1 });
  t.fireAllTimeouts(); await flushMicrotasks();
  t.toolBtns.freehand.fire('click'); drawLine(t,20,80,80,80);
  assert.equal(committedLines(t).length,2);
  t.toolBtns['plan-convert'].fire('click');
  t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
  t.fields['.plan-commit'].fire('click');
  assert.equal(api.editCalls.length,1);
  assert.equal(t.fields['.plan-commit'].disabled,true);
});
test('TW-000022 review: worker load advancing before money publication receives the observed generation and rejects the stale route once', async () => {
  const t=setup();
  // clockClient can have received loaded(game=2) before its state publishes moneyState.game=2.
  const workerGame=2;
  const api=attachMockTwPlanApi(t,{onEdit(_payload,_calls,context) {
    return {ok:context.game===workerGame}; // clock.worker.ts's normal edit generation gate.
  }});
  t.toolBtns.freehand.fire('click'); drawLine(t,20,40,80,40);
  t.toolBtns['plan-convert'].fire('click');
  t.fields['.plan-erase'].checked=true; t.fields['.plan-erase'].fire('change');
  t.dispatchThroughDom(t.svg,'pointerdown',{clientX:50,clientY:40}); await flushMicrotasks();
  t.fields['.plan-commit'].fire('click'); await flushMicrotasks();
  assert.deepEqual(api.editContexts,[{early:false,game:1,arity:3}]);
  assert.equal(api.editCalls.length,1);
  assert.match(t.fields['.plan-warning'].textContent,/明示的に拒否/);
  assert.equal(committedLines(t).length,1);
});
