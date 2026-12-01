const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, 'sketch.js'), 'utf8');

function setup(api = true) {
  class Element {
    constructor() { this.style = {}; this.listeners = {}; this.children = []; this.attrs = {}; }
    addEventListener(k, fn) { this.listeners[k] = fn; }
    append(child) { this.children.push(child); }
    replaceChildren() { this.children = []; }
    setAttribute(k, v) { this.attrs[k] = v; }
    setPointerCapture() { this.captured = true; }
    hasPointerCapture() { return !!this.captured; }
    releasePointerCapture() { this.captured = false; }
    getBoundingClientRect() { return { left: 10, top: 20 }; }
    fire(type, extra = {}) { this.listeners[type]({button: 0, pointerId: 1, preventDefault(){}, stopPropagation(){}, ...extra}); }
    attachShadow() { return shadow; }
  }
  const fields = Object.fromEntries(['status','toggle','undo','clear'].map(k => ['.' + k, new Element()]));
  const shadow = { querySelector: k => fields[k], innerHTML: '' };
  const root = new Element(), container = new Element(), canvas = new Element();
  let offset = 0, marks = 0, accept = true;
  const handlers = {};
  const map = { getCanvas: () => canvas, getCanvasContainer: () => container,
    unproject: ([x,y]) => ({ lng: x-offset, lat: y }), project: ([x,y]) => ({ x: x+offset, y }),
    on: (name, fn) => { handlers[name] = fn; } };
  const window = { tw: {map}, trainsworld: api ? {markModded: () => marks++} : {} };
  const document = {documentElement: root, createElement: () => new Element(), createElementNS: () => new Element()};
  vm.runInNewContext(source, {window, document, confirm: () => accept, setInterval(){throw Error('unexpected wait')}, clearInterval(){}});
  return { fields, svg: container.children[0], handlers, setOffset(n){offset=n}, marks:()=>marks, reject(){accept=false} };
}

test('drawing is opt-in, follows map movement, and returns input to the game', () => {
  const s = setup();
  assert.equal(s.svg.style.pointerEvents, 'none');
  s.reject(); s.fields['.toggle'].fire('click');
  assert.equal(s.marks(), 0);
  const t = setup(); t.fields['.toggle'].fire('click');
  assert.equal(t.marks(), 1); assert.equal(t.svg.style.pointerEvents, 'auto');
  t.svg.fire('pointerdown', {clientX: 20, clientY: 30});
  t.svg.fire('pointermove', {clientX: 30, clientY: 40});
  t.svg.fire('pointerup');
  assert.equal(t.svg.children[0].attrs.points, '10,10 20,20');
  t.setOffset(5); t.handlers.move();
  assert.equal(t.svg.children[0].attrs.points, '15,10 25,20');
  t.fields['.toggle'].fire('click');
  assert.equal(t.svg.style.pointerEvents, 'none');
  t.fields['.undo'].fire('click'); assert.equal(t.svg.children.length, 0);
});

test('drawing cannot start without the mod registration API', () => {
  const s = setup(false); s.fields['.toggle'].fire('click');
  assert.equal(s.svg.style.pointerEvents, 'none');
  assert.match(s.fields['.status'].textContent, /API/);
});
