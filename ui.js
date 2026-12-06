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
    '#debug',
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
    const pw = Math.min(Math.max(1, vw - PANEL_MARGIN * 2), Math.max(1, Number(panelSize && panelSize.width) || 268));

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

    const baseLeft = Math.max(0, vw - pw - PANEL_MARGIN);
    let baseTop = Math.max(bounds.top + OBSTACLE_GAP, PANEL_MARGIN);
    let minimumTop = PANEL_MARGIN;

    // Ensure panel always sits below top-edge bars (#topbar / .map-sky) overlapping our horizontal band
    for (const r of validObstacles) {
      const horizOverlap = baseLeft < r.right && (baseLeft + pw) > r.left;
      if (horizOverlap && r.stackBelow) minimumTop = Math.max(minimumTop, r.bottom + OBSTACLE_GAP);
      if (horizOverlap && (r.stackBelow || r.top <= bounds.top + 80) && r.bottom > baseTop - OBSTACLE_GAP) {
        baseTop = Math.max(baseTop, r.bottom + OBSTACLE_GAP);
      }
    }

    // Keep one right-hand column. Only move vertically, never to an obstacle's left.
    let shiftedTop = baseTop;
    for (let pass = 0; pass <= validObstacles.length; pass++) {
      const box = { left: baseLeft, top: shiftedTop, right: baseLeft + pw, bottom: shiftedTop + 40 };
      let pushed = false;
      for (const r of validObstacles) {
        if (rectsOverlap(box, r)) {
          shiftedTop = Math.max(shiftedTop, r.bottom + OBSTACLE_GAP);
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    return {
      left: baseLeft,
      // An unusually tall debug readout must not clamp us back over it.
      top: Math.max(minimumTop, clamp(shiftedTop, PANEL_MARGIN, vh - 40 - PANEL_MARGIN))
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
      .panel.collapsed {
        width: fit-content;
        padding: 6px 8px;
        gap: 0;
      }
      .panel.collapsed > :not(.header) { display: none; }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        border-bottom: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        padding-bottom: 5px;
      }
      .panel.collapsed .header {
        border-bottom: none;
        padding-bottom: 0;
        gap: 8px;
      }
      .language { width: auto; max-width: 95px; }
      .panel.collapsed .language { display: none; }
      .title {
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.01em;
        white-space: nowrap;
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
        flex-shrink: 0;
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
      select {
        font-family: inherit;
        font-size: 12px;
        height: 26px;
        padding: 0 6px;
        border-radius: 0;
        border: 1px solid var(--rule, rgba(75, 64, 58, 0.22));
        background: var(--bg, #fbf7f0);
        color: var(--text, #4b403a);
        width: 100%;
      }
      .check-row {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        cursor: pointer;
      }
      .check-row input[type="checkbox"] {
        margin: 0;
        accent-color: var(--accent, #d9788e);
      }
      .plan-summary {
        margin: 0;
        font-size: 11px;
        color: var(--text, #4b403a);
        line-height: 1.35;
        white-space: pre-line;
      }
      .plan-warning {
        margin: 0;
        font-size: 11px;
        color: var(--bad, #b23a3a);
        line-height: 1.35;
        white-space: pre-line;
      }
      .hidden { display: none !important; }
    `;
  }

  function createPanel(doc, win, i18n) {
    const host = doc.createElement('div');
    host.setAttribute('data-tw-map-sketch', 'panel');
    host.style.cssText = 'position:fixed;right:12px;top:56px;z-index:2147483640;pointer-events:none;display:none';
    host.style.display = 'none';
    host.style.pointerEvents = 'none';
    const shadow = host.attachShadow({ mode: 'closed' });

    const swatchHtml = PRESET_COLOURS.map(c =>
      `<button type="button" class="swatch" data-colour="${c.hex}" title="${c.label} (${c.hex})" style="background:${c.hex}"></button>`
    ).join('');

    shadow.innerHTML = `<style>${buildStyles()}</style>
      <div class="panel">
        <div class="header">
          <span class="title">Map Sketch</span>
          <select class="language" aria-label="Language / 言語"><option value="ja">日本語</option><option value="en">English</option></select>
          <button type="button" class="collapse-btn" title="折り畳み切替" data-i18n-title="折り畳み切替" aria-expanded="true">−</button>
        </div>
        <p class="status" data-i18n="地図を待機中">地図を待機中</p>
        <div class="row primary-row">
          <button type="button" class="undo" disabled data-i18n="元に戻す">元に戻す</button>
          <button type="button" class="clear" disabled data-i18n="全消去">全消去</button>
        </div>
          <div class="section tools-section">
            <div class="label"><span data-i18n="ツール">ツール</span></div>
            <div class="row tool-row">
              <button type="button" class="tool-btn" data-tool="freehand" aria-pressed="false" data-i18n="フリーハンド">フリーハンド</button>
              <button type="button" class="tool-btn" data-tool="polyline" aria-pressed="false" data-i18n="折れ線">折れ線</button>
              <button type="button" class="tool-btn" data-tool="curve" aria-pressed="false" data-i18n="曲線">曲線</button>
              <button type="button" class="tool-btn" data-tool="eraser" aria-pressed="false" data-i18n="消しゴム">消しゴム</button>
              <button type="button" class="tool-btn" data-tool="same-colour" aria-pressed="false" data-i18n="まとめ消し">まとめ消し</button>
              <button type="button" class="tool-btn" data-tool="plan-convert" aria-pressed="false" data-i18n="計画にする">計画にする</button>
            </div>
          </div>
        <div class="body">
          <div class="section stroke-section hidden">
            <div class="label"><span data-i18n="線の色">線の色</span><span class="colour-code">#ff5349</span></div>
            <div class="swatches">
              ${swatchHtml}
              <input type="color" class="colour-input" value="#ff5349" title="任意の色を選択" data-i18n-title="任意の色を選択">
            </div>
            <div class="label"><span data-i18n="線の太さ">線の太さ</span><span class="width-value">4 px</span></div>
            <input type="range" class="width-input" min="1" max="24" step="1" value="4">
          </div>
          <div class="section eraser-section hidden">
            <div class="label"><span data-i18n="消しゴム半径">消しゴム半径</span><span class="eraser-value">14 px</span></div>
            <input type="range" class="eraser-input" min="4" max="48" step="1" value="14">
          </div>
          <div class="section multi-section hidden">
            <div class="label"><span data-i18n="複数点描画">複数点描画</span><span class="multi-count">0 点</span></div>
            <div class="row">
              <button type="button" class="multi-commit" disabled data-i18n="確定">確定</button>
              <button type="button" class="multi-back" disabled data-i18n="1点戻す">1点戻す</button>
              <button type="button" class="multi-cancel" disabled data-i18n="取消">取消</button>
            </div>
          </div>
          <div class="section path-section hidden">
            <div class="label"><span data-i18n="まとめ消し">まとめ消し</span><span class="path-count">0 本</span></div>
            <p class="hint path-hint" data-i18n="つながった同色の線が対象">つながった同色の線が対象</p>
            <div class="row">
              <button type="button" class="path-apply danger" disabled data-i18n="消去を適用">消去を適用</button>
              <button type="button" class="path-cancel" disabled data-i18n="解除">解除</button>
            </div>
          </div>
          <div class="section plan-section hidden">
            <div class="label"><span data-i18n="計画にする">計画にする</span><span class="plan-count">0 本</span></div>
            <div class="label"><span data-i18n="交通種別">交通種別</span></div>
            <select class="plan-kind">
              <option value="regular" data-i18n="通常鉄道">通常鉄道</option>
              <option value="tram" data-i18n="軌道鉄道">軌道鉄道</option>
              <option value="hsr" data-i18n="高速鉄道">高速鉄道</option>
              <option value="busway" data-i18n="BRT（専用走行路）">BRT（専用走行路）</option>
            </select>
            <label class="check-row">
              <input type="checkbox" class="plan-single">
              <span class="plan-single-label" data-i18n="単線（既定: 複線）">単線（既定: 複線）</span>
            </label>
            <div class="label"><span data-i18n="設計速度">設計速度</span></div>
            <select class="plan-design">
              <option value="60">60 km/h</option>
              <option value="80">80 km/h</option>
              <option value="100">100 km/h</option>
              <option value="120">120 km/h</option>
              <option value="160" selected>160 km/h</option>
            </select>
            <p class="hint plan-speed-note" data-i18n="曲線の曲がり具合を決める目安。実際の走行速度を保証するものではない。">曲線の曲がり具合を決める目安。実際の走行速度を保証するものではない。</p>
            <label class="check-row">
              <input type="checkbox" class="plan-ramp" checked>
              <span data-i18n="立体交差（不成立時は停止）">立体交差（不成立時は停止）</span>
            </label>
            <label class="check-row">
              <input type="checkbox" class="plan-erase">
              <span data-i18n="変換後に原画を消去">変換後に原画を消去</span>
            </label>
            <p class="hint"><span data-i18n="追加前プレビュー: 白縁の青い破線">追加前プレビュー: 白縁の青い破線</span><br><span data-i18n="地上: 破線 / 高架: 長い破線 / 地下: 点線">地上: 破線 / 高架: 長い破線 / 地下: 点線</span></p>
            <p class="plan-summary" data-i18n="線をクリックしてプレビュー">線をクリックしてプレビュー</p>
            <p class="plan-warning hidden"></p>
            <div class="row">
              <button type="button" class="plan-commit" disabled data-i18n="計画線を追加">計画線を追加</button>
              <button type="button" class="plan-repreview" disabled data-i18n="再プレビュー">再プレビュー</button>
              <button type="button" class="plan-cancel" disabled data-i18n="解除">解除</button>
            </div>
          </div>
          <p class="hint edit-hint hidden" data-i18n="右ドラッグで地図移動 / ホイールでズーム">右ドラッグで地図移動 / ホイールでズーム</p>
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
      language: q('.language'),
      status: q('.status'),
      undo: q('.undo'),
      clear: q('.clear'),
      toolsSection: q('.tools-section'),
      strokeSection: q('.stroke-section'),
      eraserSection: q('.eraser-section'),
      multiSection: q('.multi-section'),
      pathSection: q('.path-section'),
      planSection: q('.plan-section'),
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
      pathCancel: q('.path-cancel'),
      planCount: q('.plan-count'),
      planKind: q('.plan-kind'),
      planSingle: q('.plan-single'),
      planSingleLabel: q('.plan-single-label'),
      planDesign: q('.plan-design'),
      planRamp: q('.plan-ramp'),
      planErase: q('.plan-erase'),
      planSummary: q('.plan-summary'),
      planWarning: q('.plan-warning'),
      planCommit: q('.plan-commit'),
      planRepreview: q('.plan-repreview'),
      planCancel: q('.plan-cancel')
    };

    function localizePanel() {
      host.setAttribute('lang', i18n.language);
      for (const el of qAll('[data-i18n]')) el.textContent = i18n.text(el.getAttribute('data-i18n'));
      for (const el of qAll('[data-i18n-title]')) el.setAttribute('title', i18n.text(el.getAttribute('data-i18n-title')));
      for (const sw of els.swatches) {
        const colour = PRESET_COLOURS.find(c => c.hex === sw.getAttribute('data-colour'));
        if (colour) sw.setAttribute('title', `${i18n.text(colour.label)} (${colour.hex})`);
      }
      if (els.language) els.language.value = i18n.language;
    }
    localizePanel();
    if (els.language) els.language.addEventListener('change', () => i18n.setLanguage(els.language.value));
    i18n.subscribe(() => { localizePanel(); reposition(); });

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
    let panelAvailable = false;
    let resizeBound = false;

    function isTitleScreen() {
      const root = doc.documentElement;
      return !!(root && root.classList && root.classList.contains('choosing'));
    }

    function isUiHidden() {
      const root = doc.documentElement;
      return !!(root && root.classList && root.classList.contains('ui-hidden'));
    }

    function isVisible() {
      return panelAvailable && !isTitleScreen() && !isUiHidden();
    }

    function setAvailable(next) {
      panelAvailable = !!next;
      syncVisibility();
      if (isVisible()) reposition();
    }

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
            rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, stackBelow: sel === '#debug' });
          }
        }
      }
      return rects;
    }

    function syncVisibility() {
      const visible = isVisible();
      host.style.display = visible ? '' : 'none';
      host.style.pointerEvents = visible ? 'auto' : 'none';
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
      host.style.left = 'auto';
      host.style.top = `${anchor.top / zoom}px`;
      host.style.right = `${PANEL_MARGIN / zoom}px`;
    }

    let resizeObserver = null;
    let mutationObserver = null;
    let onEnvironmentChange = null;
    let debugRoot = null;
    let debugNode = null;
    let debugResizeObserver = null;
    let debugMutationObserver = null;
    let debugDiscoveryObserver = null;
    let discoveryBody = null;
    let layoutPending = false;

    function scheduleLayout() {
      if (layoutPending) return;
      if (typeof win.requestAnimationFrame !== 'function') {
        reposition();
        return;
      }
      layoutPending = true;
      win.requestAnimationFrame(() => {
        layoutPending = false;
        reposition();
      });
    }

    function bindDebugObservers() {
      const byId = id => typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
      const nextRoot = byId('debug-root');
      const nextNode = byId('debug');
      if (nextRoot === debugRoot && nextNode === debugNode) return;
      debugRoot = nextRoot;
      debugNode = nextNode;
      if (debugResizeObserver) debugResizeObserver.disconnect();
      if (debugMutationObserver) debugMutationObserver.disconnect();
      if (!debugResizeObserver && typeof win.ResizeObserver === 'function') {
        debugResizeObserver = new win.ResizeObserver(scheduleLayout);
      }
      if (!debugMutationObserver && typeof win.MutationObserver === 'function') {
        debugMutationObserver = new win.MutationObserver(records => {
          if (records.some(r => r.type === 'childList')) bindDebugObservers();
          if (records.some(r => r.type === 'attributes')) scheduleLayout();
        });
      }
      for (const node of new Set([debugRoot, debugNode])) {
        if (!node) continue;
        if (debugResizeObserver) debugResizeObserver.observe(node);
        if (debugMutationObserver) {
          debugMutationObserver.observe(node, {
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden'],
            childList: node === debugRoot
          });
        }
      }
      scheduleLayout();
    }

    function bindDebugDiscovery() {
      if (!debugDiscoveryObserver && typeof win.MutationObserver === 'function') {
        // React mounts #debug directly in #debug-root. Watch only root children,
        // never its frequently changing perfText or the entire document subtree.
        debugDiscoveryObserver = new win.MutationObserver(bindDebugDiscovery);
      }
      if (debugDiscoveryObserver && discoveryBody !== doc.body) {
        debugDiscoveryObserver.disconnect();
        debugDiscoveryObserver.observe(doc.documentElement, { childList: true });
        if (doc.body) debugDiscoveryObserver.observe(doc.body, { childList: true });
        discoveryBody = doc.body;
      }
      bindDebugObservers();
    }

    function handleRootMutation() {
      if (typeof onEnvironmentChange === 'function') {
        onEnvironmentChange();
      }
      reposition();
    }

    function bindEnvironmentObserver(callback) {
      onEnvironmentChange = typeof callback === 'function' ? callback : null;
      bindDebugDiscovery();
      if (!mutationObserver && typeof win.MutationObserver === 'function' && doc.documentElement) {
        mutationObserver = new win.MutationObserver(handleRootMutation);
        try {
          mutationObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-shade', 'class', 'style']
          });
        } catch (_) {}
      }
      syncVisibility();
    }

    function bindLayoutObservers(containerGetter) {
      getMapContainer = containerGetter;
      if (!resizeBound && typeof win.addEventListener === 'function') {
        win.addEventListener('resize', reposition);
        resizeBound = true;
      }
      if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
        try { resizeObserver.disconnect(); } catch (_) {}
        resizeObserver = null;
      }
      if (typeof win.ResizeObserver === 'function') {
        resizeObserver = new win.ResizeObserver(reposition);
        const mc = getMapContainer();
        if (mc) {
          try { resizeObserver.observe(mc); } catch (_) {}
        }
      }
      bindEnvironmentObserver(onEnvironmentChange);
      reposition();
    }

    function setSectionHidden(el, hidden) {
      if (!el || !el.classList) return;
      el.classList.toggle('hidden', !!hidden);
    }

    function syncState(state) {
      const editing = !!state.editing;
      const tool = state.tool || 'none';
      const committing = !!(state.plan && state.plan.status === 'committing');
      if (els.undo) {
        els.undo.disabled = !state.ready || !state.canUndo || committing;
      }
      if (els.clear) {
        els.clear.disabled = !state.ready || !state.hasStrokes || committing;
      }

      setSectionHidden(els.toolsSection, false);
      setSectionHidden(els.editHint, !editing);

      const isDrawTool = tool === 'freehand' || tool === 'polyline' || tool === 'curve';
      setSectionHidden(els.strokeSection, !editing || !isDrawTool);
      setSectionHidden(els.eraserSection, !editing || tool !== 'eraser');
      setSectionHidden(els.multiSection, !editing || (tool !== 'polyline' && tool !== 'curve'));
      setSectionHidden(els.pathSection, !editing || tool !== 'same-colour');
      setSectionHidden(els.planSection, !editing || tool !== 'plan-convert');

      for (const btn of els.toolBtns) {
        btn.disabled = !state.ready || committing;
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
      if (els.multiCount) els.multiCount.textContent = i18n.text(i18n.message('{count} 点', { count: multiPts }));
      if (els.multiCommit) els.multiCommit.disabled = multiPts < 2;
      if (els.multiBack) els.multiBack.disabled = multiPts < 1;
      if (els.multiCancel) els.multiCancel.disabled = multiPts < 1;

      const pathCount = Number(state.pathPreviewCount) || 0;
      if (els.pathCount) els.pathCount.textContent = i18n.text(i18n.message('{count} 本', { count: pathCount }));
      if (els.pathApply) els.pathApply.disabled = pathCount < 1;
      if (els.pathCancel) els.pathCancel.disabled = pathCount < 1;

      if (state.plan) {
        const p = state.plan;
        const planBusy = p.status === 'previewing' || p.status === 'committing';
        if (els.planCount) els.planCount.textContent = i18n.text(i18n.message('{count} 本', { count: Number(p.selectedCount) || 0 }));
        if (els.planKind) {
          els.planKind.value = p.kind || 'regular';
          els.planKind.disabled = p.status === 'committing';
        }
        if (els.planSingle) {
          els.planSingle.checked = !!p.single;
          els.planSingle.disabled = !p.allowSingle || p.status === 'committing';
        }
        if (els.planSingleLabel) {
          els.planSingleLabel.textContent = i18n.text(p.allowSingle ? '単線（既定: 複線）' : '複線固定（本体仕様）');
        }
        if (els.planDesign) {
          const speeds = Array.isArray(p.designSpeeds) ? p.designSpeeds : [60, 80, 100, 120, 160];
          const speedsKey = speeds.join(',');
          if (els.planDesign.getAttribute('data-speeds') !== speedsKey && typeof doc.createElement === 'function' && typeof els.planDesign.replaceChildren === 'function') {
            const opts = speeds.map(v => {
              const o = doc.createElement('option');
              o.value = String(v);
              o.textContent = `${v} km/h`;
              return o;
            });
            els.planDesign.replaceChildren(...opts);
            els.planDesign.setAttribute('data-speeds', speedsKey);
          }
          els.planDesign.value = String(p.design || speeds[speeds.length - 1]);
          els.planDesign.disabled = p.status === 'committing';
        }
        if (els.planRamp) {
          els.planRamp.checked = !!p.ramp;
          els.planRamp.disabled = p.status === 'committing';
        }
        if (els.planErase) {
          els.planErase.checked = !!p.eraseOriginal;
          els.planErase.disabled = p.status === 'committing';
        }
        if (els.planSummary) {
          els.planSummary.textContent = i18n.text(p.summaryText || '線をクリックしてプレビュー');
        }
        if (els.planWarning) {
          const warn = i18n.text(p.warningText || '');
          els.planWarning.textContent = warn;
          setSectionHidden(els.planWarning, !warn);
        }
        if (els.planCommit) {
          els.planCommit.disabled = p.status !== 'ready_to_commit';
        }
        if (els.planRepreview) {
          els.planRepreview.disabled = planBusy || (Number(p.selectedCount) || 0) < 1;
        }
        if (els.planCancel) {
          els.planCancel.disabled = p.status === 'committing' || ((Number(p.selectedCount) || 0) < 1 && p.status === 'idle');
        }
      }

      reposition();
    }

    return {
      els,
      setCollapsed,
      isCollapsed: () => collapsed,
      isTitleScreen,
      isUiHidden,
      isVisible,
      setAvailable,
      reposition,
      bindEnvironmentObserver,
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
