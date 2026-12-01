(() => {
  'use strict';

  const PRESET_COLOURS = [
    { hex: '#ff5349', label: '赤' },
    { hex: '#e67e22', label: '橙' },
    { hex: '#f1c40f', label: '黄' },
    { hex: '#2ecc71', label: '緑' },
    { hex: '#1abc9c', label: '青緑' },
    { hex: '#3498db', label: '青' },
    { hex: '#9b59b6', label: '紫' },
    { hex: '#34495e', label: '濃灰' }
  ];

  const OBSTACLE_SELECTORS = [
    '#topbar',
    '.map-sky',
    '.guide',
    '.map-zoom',
    '.trouble',
    '.blueprint-bar',
    '.tool-bar'
  ];

  const PANEL_MARGIN = 12;
  const OBSTACLE_GAP = 8;

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function clamp(v, lo, hi) {
    if (hi < lo) return lo;
    return Math.max(lo, Math.min(hi, v));
  }

  function computePanelPlacement(viewport, mapRect, obstacles, panelSize) {
    const vw = Math.max(1, Number(viewport && viewport.width) || 1280);
    const vh = Math.max(1, Number(viewport && viewport.height) || 720);
    const pw = Math.max(160, Number(panelSize && panelSize.width) || 260);
    const ph = Math.max(40, Number(panelSize && panelSize.height) || 120);

    const bounds = mapRect && mapRect.width > 0 && mapRect.height > 0
      ? {
          left: Math.max(0, mapRect.left),
          top: Math.max(0, mapRect.top),
          right: Math.min(vw, mapRect.right),
          bottom: Math.min(vh, mapRect.bottom)
        }
      : { left: 0, top: 0, right: vw, bottom: vh };

    const validObstacles = (obstacles || []).filter(r =>
      r && Number.isFinite(r.left) && Number.isFinite(r.top) &&
      Number.isFinite(r.right) && Number.isFinite(r.bottom) &&
      (r.right - r.left) > 1 && (r.bottom - r.top) > 1
    );

    const baseLeft = clamp(bounds.right - pw - PANEL_MARGIN, PANEL_MARGIN, vw - pw - PANEL_MARGIN);
    let baseTop = Math.max(bounds.top + OBSTACLE_GAP, PANEL_MARGIN);

    // Ensure panel always sits below top-edge bars (#topbar / .map-sky) overlapping our horizontal band
    for (const r of validObstacles) {
      const horizOverlap = baseLeft < r.right && (baseLeft + pw) > r.left;
      if (horizOverlap && r.top <= bounds.top + 80 && r.bottom > baseTop - OBSTACLE_GAP) {
        baseTop = Math.max(baseTop, r.bottom + OBSTACLE_GAP);
      }
    }

    const candidates = [{ left: baseLeft, top: baseTop }];
    // Push down below any overlapping obstacle on the right column
    let shiftedTop = baseTop;
    for (let pass = 0; pass < 4; pass++) {
      const box = { left: baseLeft, top: shiftedTop, right: baseLeft + pw, bottom: shiftedTop + ph };
      let pushed = false;
      for (const r of validObstacles) {
        if (rectsOverlap(box, r)) {
          shiftedTop = r.bottom + OBSTACLE_GAP;
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    candidates.push({ left: baseLeft, top: shiftedTop });

    // Also try placing to the left of right-side obstacles
    for (const r of validObstacles) {
      if (r.right >= baseLeft && r.left > pw + PANEL_MARGIN) {
        candidates.push({ left: r.left - pw - OBSTACLE_GAP, top: baseTop });
      }
    }

    for (const c of candidates) {
      const left = clamp(c.left, PANEL_MARGIN, vw - pw - PANEL_MARGIN);
      const top = clamp(c.top, PANEL_MARGIN, vh - ph - PANEL_MARGIN);
      const box = { left, top, right: left + pw, bottom: top + ph };
      if (!validObstacles.some(r => rectsOverlap(box, r))) {
        return { left: Math.round(left), top: Math.round(top) };
      }
    }

    return {
      left: Math.round(clamp(baseLeft, PANEL_MARGIN, vw - pw - PANEL_MARGIN)),
      top: Math.round(clamp(baseTop, PANEL_MARGIN, vh - ph - PANEL_MARGIN))
    };
  }

  function buildStyles() {
    return `
      :host {
        all: initial;
        color: var(--text, #4b403a);
        font-family: var(--font, "Nunito", "Zen Maru Gothic", system-ui, sans-serif);
        font-size: 12px;
        line-height: 1.35;
        zoom: var(--ui, 1);
      }
      * { box-sizing: border-box; }
      .panel {
        width: 268px;
        max-width: calc(100vw - 24px);
        background: var(--bg, #fbf7f0);
        color: var(--text, #4b403a);
        border: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        border-radius: 0;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        user-select: none;
      }
      .panel.collapsed .body { display: none; }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        border-bottom: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        padding-bottom: 5px;
      }
      .title {
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.01em;
      }
      .status {
        margin: 0;
        font-size: 12px;
        color: var(--muted, rgba(75, 64, 58, 0.72));
        line-height: 1.35;
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }
      .section {
        display: flex;
        flex-direction: column;
        gap: 5px;
        border-top: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        padding-top: 6px;
      }
      .label {
        font-size: 11px;
        font-weight: 700;
        color: var(--muted, rgba(75, 64, 58, 0.72));
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      button {
        font-family: inherit;
        font-size: 12px;
        font-weight: 700;
        height: 28px;
        padding: 0 8px;
        border-radius: 0;
        border: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        background: var(--bg, #fbf7f0);
        color: var(--text, #4b403a);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      button:hover:not(:disabled) {
        background: var(--shade, rgba(75, 64, 58, 0.06));
      }
      button.on, button[aria-pressed="true"] {
        background: var(--tint, rgba(217, 120, 142, 0.18));
        border-color: var(--accent, #d9788e);
      }
      button.danger {
        border-color: var(--bad, #b23a3a);
        color: var(--bad, #b23a3a);
      }
      button:disabled {
        opacity: 0.45;
        border-color: var(--rule, rgba(75, 64, 58, 0.22));
        cursor: default;
      }
      .collapse-btn {
        width: 24px;
        height: 24px;
        padding: 0;
        font-size: 14px;
      }
      .swatches {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }
      .swatch {
        width: 22px;
        height: 22px;
        padding: 0;
        border: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
      }
      .swatch.on {
        outline: 2px solid var(--accent, #d9788e);
        outline-offset: 1px;
        border-color: var(--bg, #fbf7f0);
      }
      .colour-input {
        width: 26px;
        height: 22px;
        padding: 0;
        border: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        background: transparent;
        cursor: pointer;
      }
      .colour-code {
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11px;
        color: var(--muted, rgba(75, 64, 58, 0.72));
      }
      input[type="range"] {
        width: 100%;
        accent-color: var(--accent, #d9788e);
        margin: 0;
      }
      .hint {
        font-size: 11px;
        color: var(--muted, rgba(75, 64, 58, 0.72));
        margin: 0;
      }
      .hidden { display: none !important; }
    `;
  }

  function createPanel(doc, win) {
    const host = doc.createElement('div');
    host.setAttribute('data-tw-map-sketch', 'panel');
    host.style.cssText = 'position:fixed;left:12px;top:56px;z-index:2147483640;pointer-events:auto';
    const shadow = host.attachShadow({ mode: 'closed' });

    const swatchHtml = PRESET_COLOURS.map(c =>
      `<button type="button" class="swatch" data-colour="${c.hex}" title="${c.label} (${c.hex})" style="background:${c.hex}"></button>`
    ).join('');

    shadow.innerHTML = `<style>${buildStyles()}</style>
      <div class="panel">
        <div class="header">
          <span class="title">Map Sketch</span>
          <button type="button" class="collapse-btn" title="折り畳み切替" aria-expanded="true">−</button>
        </div>
        <p class="status">地図を待機中</p>
        <div class="row primary-row">
          <button type="button" class="toggle" disabled>描画開始</button>
          <button type="button" class="undo" disabled>元に戻す</button>
          <button type="button" class="clear" disabled>全消去</button>
        </div>
        <div class="body">
          <div class="section tools-section hidden">
            <div class="label"><span>ツール</span></div>
            <div class="row tool-row">
              <button type="button" class="tool-btn" data-tool="freehand" aria-pressed="true">フリーハンド</button>
              <button type="button" class="tool-btn" data-tool="polyline" aria-pressed="false">折れ線</button>
              <button type="button" class="tool-btn" data-tool="curve" aria-pressed="false">曲線</button>
              <button type="button" class="tool-btn" data-tool="eraser" aria-pressed="false">消しゴム</button>
              <button type="button" class="tool-btn" data-tool="same-colour" aria-pressed="false">同色経路消し</button>
            </div>
          </div>
          <div class="section stroke-section hidden">
            <div class="label"><span>線の色</span><span class="colour-code">#ff5349</span></div>
            <div class="swatches">
              ${swatchHtml}
              <input type="color" class="colour-input" value="#ff5349" title="任意の色を選択">
            </div>
            <div class="label"><span>線の太さ</span><span class="width-value">4 px</span></div>
            <input type="range" class="width-input" min="1" max="24" step="1" value="4">
          </div>
          <div class="section eraser-section hidden">
            <div class="label"><span>消しゴム半径</span><span class="eraser-value">14 px</span></div>
            <input type="range" class="eraser-input" min="4" max="48" step="1" value="14">
          </div>
          <div class="section multi-section hidden">
            <div class="label"><span>複数点描画</span><span class="multi-count">0 点</span></div>
            <div class="row">
              <button type="button" class="multi-commit" disabled>確定</button>
              <button type="button" class="multi-back" disabled>1点戻す</button>
              <button type="button" class="multi-cancel" disabled>取消</button>
            </div>
          </div>
          <div class="section path-section hidden">
            <div class="label"><span>同色経路プレビュー</span><span class="path-count">0 本</span></div>
            <div class="row">
              <button type="button" class="path-apply danger" disabled>消去を適用</button>
              <button type="button" class="path-cancel" disabled>解除</button>
            </div>
          </div>
          <p class="hint edit-hint hidden">右ドラッグで地図移動 / ホイールでズーム</p>
        </div>
      </div>`;

    doc.documentElement.append(host);

    const panelEl = shadow.querySelector('.panel');
    const q = sel => shadow.querySelector(sel);
    const qAll = sel => shadow.querySelectorAll ? Array.from(shadow.querySelectorAll(sel)) : [];

    const els = {
      host,
      shadow,
      panel: panelEl,
      collapseBtn: q('.collapse-btn'),
      status: q('.status'),
      toggle: q('.toggle'),
      undo: q('.undo'),
      clear: q('.clear'),
      toolsSection: q('.tools-section'),
      strokeSection: q('.stroke-section'),
      eraserSection: q('.eraser-section'),
      multiSection: q('.multi-section'),
      pathSection: q('.path-section'),
      editHint: q('.edit-hint'),
      toolBtns: qAll('.tool-btn'),
      swatches: qAll('.swatch'),
      colourInput: q('.colour-input'),
      colourCode: q('.colour-code'),
      widthInput: q('.width-input'),
      widthValue: q('.width-value'),
      eraserInput: q('.eraser-input'),
      eraserValue: q('.eraser-value'),
      multiCount: q('.multi-count'),
      multiCommit: q('.multi-commit'),
      multiBack: q('.multi-back'),
      multiCancel: q('.multi-cancel'),
      pathCount: q('.path-count'),
      pathApply: q('.path-apply'),
      pathCancel: q('.path-cancel')
    };

    let collapsed = false;
    function setCollapsed(next) {
      collapsed = !!next;
      if (panelEl && panelEl.classList) {
        panelEl.classList.toggle('collapsed', collapsed);
      }
      if (els.collapseBtn) {
        els.collapseBtn.textContent = collapsed ? '+' : '−';
        els.collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      }
      reposition();
    }

    if (els.collapseBtn) {
      els.collapseBtn.addEventListener('click', () => setCollapsed(!collapsed));
    }

    let getMapContainer = () => null;

    function collectObstacles() {
      if (typeof doc.querySelectorAll !== 'function') return [];
      const rects = [];
      for (const sel of OBSTACLE_SELECTORS) {
        let nodes = [];
        try { nodes = doc.querySelectorAll(sel); } catch (_) { continue; }
        for (const node of nodes) {
          if (!node || typeof node.getBoundingClientRect !== 'function') continue;
          if (typeof win.getComputedStyle === 'function') {
            const st = win.getComputedStyle(node);
            if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) continue;
          }
          const r = node.getBoundingClientRect();
          if (r && r.width > 1 && r.height > 1) {
            rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
          }
        }
      }
      return rects;
    }

    function syncVisibility() {
      const root = doc.documentElement;
      const hidden = !!(root && root.classList && root.classList.contains('ui-hidden'));
      host.style.display = hidden ? 'none' : '';
    }

    function reposition() {
      syncVisibility();
      if (host.style.display === 'none') return;
      const viewport = {
        width: Number(win.innerWidth) || 1280,
        height: Number(win.innerHeight) || 720
      };
      const mc = getMapContainer();
      const mapRect = mc && typeof mc.getBoundingClientRect === 'function' ? mc.getBoundingClientRect() : null;
      const computedZoom = typeof win.getComputedStyle === 'function'
        ? Number.parseFloat(win.getComputedStyle(host).zoom) : 1;
      const zoom = Number.isFinite(computedZoom) && computedZoom > 0 ? computedZoom : 1;
      if (panelEl) panelEl.style.maxWidth = `${Math.max(1, (viewport.width - PANEL_MARGIN * 2) / zoom)}px`;
      const obstacles = collectObstacles();
      const widthRect = host.getBoundingClientRect();
      const anchor = computePanelPlacement(viewport, mapRect, obstacles, {
        width: widthRect.width || 268 * zoom, height: 40
      });
      if (panelEl) {
        panelEl.style.maxHeight = `${Math.max(40, (viewport.height - anchor.top - PANEL_MARGIN) / zoom)}px`;
        panelEl.style.overflowY = 'auto';
      }
      const panelRect = host && typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const panelSize = {
        width: (panelRect && panelRect.width > 0) ? panelRect.width : 268,
        height: (panelRect && panelRect.height > 0) ? panelRect.height : (collapsed ? 86 : 280)
      };
      const pos = computePanelPlacement(viewport, mapRect, obstacles, panelSize);
      host.style.left = `${pos.left / zoom}px`;
      host.style.top = `${pos.top / zoom}px`;
      host.style.right = 'auto';
    }

    let resizeObserver = null;
    let mutationObserver = null;
    function bindLayoutObservers(containerGetter) {
      getMapContainer = containerGetter;
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('resize', reposition);
      }
      if (typeof win.ResizeObserver === 'function') {
        resizeObserver = new win.ResizeObserver(reposition);
        const mc = getMapContainer();
        if (mc) {
          try { resizeObserver.observe(mc); } catch (_) {}
        }
      }
      if (typeof win.MutationObserver === 'function' && doc.documentElement) {
        mutationObserver = new win.MutationObserver(reposition);
        try {
          mutationObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-shade', 'class', 'style']
          });
        } catch (_) {}
      }
      reposition();
    }

    function setSectionHidden(el, hidden) {
      if (!el || !el.classList) return;
      el.classList.toggle('hidden', !!hidden);
    }

    function syncState(state) {
      const editing = !!state.editing;
      const tool = state.tool || 'freehand';
      if (els.toggle) {
        els.toggle.textContent = editing ? '描画終了' : '描画開始';
        els.toggle.setAttribute('aria-pressed', editing ? 'true' : 'false');
        if (els.toggle.classList) els.toggle.classList.toggle('on', editing);
      }
      if (els.undo) {
        els.undo.disabled = !state.ready || !state.canUndo;
      }
      if (els.clear) {
        els.clear.disabled = !state.ready || !state.hasStrokes;
      }

      setSectionHidden(els.toolsSection, !editing);
      setSectionHidden(els.editHint, !editing);

      const isDrawTool = tool === 'freehand' || tool === 'polyline' || tool === 'curve';
      setSectionHidden(els.strokeSection, !editing || !isDrawTool);
      setSectionHidden(els.eraserSection, !editing || tool !== 'eraser');
      setSectionHidden(els.multiSection, !editing || (tool !== 'polyline' && tool !== 'curve'));
      setSectionHidden(els.pathSection, !editing || tool !== 'same-colour');

      for (const btn of els.toolBtns) {
        const active = btn.getAttribute && btn.getAttribute('data-tool') === tool;
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        if (btn.classList) btn.classList.toggle('on', active);
      }

      for (const sw of els.swatches) {
        const active = sw.getAttribute && sw.getAttribute('data-colour') === state.colour;
        if (sw.classList) sw.classList.toggle('on', active);
      }
      if (els.colourInput && els.colourInput.value !== state.colour) {
        els.colourInput.value = state.colour;
      }
      if (els.colourCode) els.colourCode.textContent = state.colour;
      if (els.widthInput) els.widthInput.value = String(state.widthPx);
      if (els.widthValue) els.widthValue.textContent = `${state.widthPx} px`;
      if (els.eraserInput) els.eraserInput.value = String(state.eraserRadiusPx);
      if (els.eraserValue) els.eraserValue.textContent = `${state.eraserRadiusPx} px`;

      const multiPts = Number(state.multiPointCount) || 0;
      if (els.multiCount) els.multiCount.textContent = `${multiPts} 点`;
      if (els.multiCommit) els.multiCommit.disabled = multiPts < 2;
      if (els.multiBack) els.multiBack.disabled = multiPts < 1;
      if (els.multiCancel) els.multiCancel.disabled = multiPts < 1;

      const pathCount = Number(state.pathPreviewCount) || 0;
      if (els.pathCount) els.pathCount.textContent = `${pathCount} 本`;
      if (els.pathApply) els.pathApply.disabled = pathCount < 1;
      if (els.pathCancel) els.pathCancel.disabled = pathCount < 1;

      reposition();
    }

    return {
      els,
      setCollapsed,
      isCollapsed: () => collapsed,
      reposition,
      bindLayoutObservers,
      syncState
    };
  }

  const api = {
    PRESET_COLOURS,
    OBSTACLE_SELECTORS,
    computePanelPlacement,
    createPanel
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.ui = api;
  }
})();
