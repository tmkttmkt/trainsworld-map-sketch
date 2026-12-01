(() => {
  'use strict';
  if (window.__twMapSketch) return;
  window.__twMapSketch = true;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:12px;top:12px;z-index:2147483647';
  const shadow = host.attachShadow({mode: 'closed'});
  shadow.innerHTML = `<style>
    .panel{font:14px system-ui;background:#202831;color:white;padding:10px;border-radius:8px;box-shadow:0 2px 8px #0008;max-width:270px}
    button{margin:3px;padding:6px;cursor:pointer} p{margin:5px 3px;line-height:1.4}
  </style><div class="panel"><b>Map Sketch (試作)</b><p class="status">地図を待機中</p><button class="toggle" disabled>描画開始</button><button class="undo" disabled>最後の線を消す</button><button class="clear" disabled>全消去</button></div>`;
  document.documentElement.append(host);
  const status = shadow.querySelector('.status');
  const toggle = shadow.querySelector('.toggle');
  const undo = shadow.querySelector('.undo');
  const clear = shadow.querySelector('.clear');
  let map, canvas, svg, lines = [], current = null, drawing = false, marked = false;
  const ns = 'http://www.w3.org/2000/svg';
  function render() {
    if (!map || !svg) return;
    svg.replaceChildren();
    for (const line of lines) {
      if (!line.length) continue;
      const path = document.createElementNS(ns, 'polyline');
      path.setAttribute('points', line.map(p => { const q = map.project(p); return `${q.x},${q.y}`; }).join(' '));
      path.setAttribute('fill', 'none'); path.setAttribute('stroke', '#ff5349');
      path.setAttribute('stroke-width', '4'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
    }
  }
  function point(e) {
    const rect = canvas.getBoundingClientRect();
    const ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
    return [ll.lng, ll.lat];
  }
  function end(e) {
    if (!current) return;
    if (e && svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    if (current.length < 2) lines.pop();
    current = null; render();
  }
  function setDrawing(enabled) {
    drawing = enabled; end(); svg.style.pointerEvents = enabled ? 'auto' : 'none';
    toggle.textContent = enabled ? '描画終了' : '描画開始';
    status.textContent = enabled ? '地図をドラッグして描画。終了後は地図操作に戻る。' : '描画はこのタブを閉じると消える。';
  }
  toggle.addEventListener('click', () => {
    if (!drawing && !marked) {
      if (!window.trainsworld || typeof window.trainsworld.markModded !== 'function') {
        status.textContent = 'MOD登録APIがないため開始できない。'; return;
      }
      if (!confirm('このMODを使うとゲームのセーブにMOD使用が記録され、ランキング対象外になる可能性がある。実験用の別セーブを開いている場合のみ続行する。')) return;
      window.trainsworld.markModded('Map Sketch'); marked = true;
    }
    setDrawing(!drawing);
  });
  undo.addEventListener('click', () => { end(); lines.pop(); render(); });
  clear.addEventListener('click', () => { end(); if (lines.length && confirm('描画した線をすべて消す？')) { lines = []; render(); } });
  function attach() {
    const candidate = window.tw && window.tw.map;
    if (!candidate || typeof candidate.project !== 'function' || typeof candidate.unproject !== 'function') return false;
    map = candidate; canvas = map.getCanvas();
    const container = map.getCanvasContainer();
    svg = document.createElementNS(ns, 'svg');
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:10;pointer-events:none;touch-action:none';
    svg.style.pointerEvents = 'none';
    container.append(svg);
    svg.addEventListener('pointerdown', e => { if (!drawing || e.button !== 0) return; e.preventDefault(); e.stopPropagation(); current = [point(e)]; lines.push(current); svg.setPointerCapture(e.pointerId); });
    svg.addEventListener('pointermove', e => { if (!current) return; e.preventDefault(); e.stopPropagation(); current.push(point(e)); render(); });
    svg.addEventListener('pointerup', e => { e.preventDefault(); e.stopPropagation(); end(e); });
    svg.addEventListener('pointercancel', end);
    for (const event of ['move', 'resize']) map.on(event, render);
    toggle.disabled = undo.disabled = clear.disabled = false;
    status.textContent = '描画はこのタブを閉じると消える。';
    return true;
  }
  if (!attach()) {
    let tries = 0;
    const timer = setInterval(() => {
      if (attach()) clearInterval(timer);
      else if (++tries >= 60) { clearInterval(timer); status.textContent = '地図を取得できない。?debug=1 を確認し、ゲームを開いて再読込する。'; }
    }, 1000);
  }
})();
