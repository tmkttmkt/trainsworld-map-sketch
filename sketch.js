(() => {
  'use strict';
  if (window.__twMapSketch) return;
  window.__twMapSketch = true;

  const mods = window.__twMapSketchModules || {};
  const geom = mods.geometry;
  const uiMod = mods.ui;
  if (!geom || !uiMod) {
    throw new Error('Map Sketch modules (geometry.js / ui.js) must be loaded before sketch.js');
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_UNDO = 50;
  const MAP_HANDLER_NAMES = ['dragPan', 'dragRotate', 'boxZoom', 'doubleClickZoom'];
  const INTERCEPT_EVENTS = [
    'pointerdown', 'pointermove', 'pointerup',
    'mousedown', 'mousemove', 'mouseup',
    'click', 'dblclick', 'contextmenu', 'auxclick',
    'touchstart', 'touchmove', 'touchend'
  ];

  const panel = uiMod.createPanel(document, window);
  const { els } = panel;

  const idGen = geom.createIdGenerator('s');
  let map = null;
  let canvas = null;
  let mapContainer = null;
  let svg = null;

  let ready = false;
  let editing = false;
  let consentGranted = false;
  let tool = 'freehand';
  let currentColour = geom.DEFAULT_COLOUR;
  let currentWidthPx = geom.DEFAULT_WIDTH_PX;
  let eraserRadiusPx = 14;

  let strokes = [];
  let undoStack = [];

  // Exclusive interaction state: 'none' | 'drawing' | 'erasing' | 'panning'
  let interaction = 'none';
  let activePointerId = null;
  let activeStroke = null;
  let pendingUndoBase = null;
  let eraseChanged = false;
  let eraserLastScreen = null;
  let eraserHoverScreen = null;
  let panLastScreen = null;

  // Multi-point drawing state (polyline / curve)
  let multiPoints = [];
  let multiHoverGeo = null;
  let multiPointAddedOnDown = false;

  // Same-colour path erase preview state
  let previewPathIds = [];

  // Saved map handler states before entering editing mode
  let savedHandlers = null;
  let captureBound = false;
  const handledEvents = typeof WeakSet === 'function' ? new WeakSet() : null;

  function setStatus(text) {
    if (els.status) els.status.textContent = text;
  }

  function syncUi() {
    panel.syncState({
      ready,
      editing,
      tool,
      colour: currentColour,
      widthPx: currentWidthPx,
      eraserRadiusPx,
      canUndo: undoStack.length > 0,
      hasStrokes: strokes.length > 0,
      multiPointCount: multiPoints.length,
      pathPreviewCount: previewPathIds.length
    });
  }

  function pushUndo(snapshot) {
    if (!snapshot) return;
    undoStack.push(snapshot);
    if (undoStack.length > MAX_UNDO) {
      undoStack.shift();
    }
  }

  function screenPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function geoPointFromScreen(scr) {
    const ll = map.unproject(scr);
    return [ll.lng, ll.lat];
  }

  function geoPoint(e) {
    return geoPointFromScreen(screenPoint(e));
  }

  function releaseCaptureSafe(pointerId) {
    if (!svg || pointerId === null || pointerId === undefined) return;
    try {
      if (typeof svg.hasPointerCapture === 'function' && svg.hasPointerCapture(pointerId)) {
        svg.releasePointerCapture(pointerId);
      }
    } catch (_) {}
  }

  function setCaptureSafe(pointerId) {
    if (!svg || pointerId === null || pointerId === undefined) return;
    try {
      if (typeof svg.setPointerCapture === 'function') {
        svg.setPointerCapture(pointerId);
      }
    } catch (_) {}
  }

  function buildMultiGeometry(geoPts, mode) {
    if (mode !== 'curve' || geoPts.length <= 2) {
      return geoPts.map(geom.clonePoint);
    }
    const screenPts = geoPts.map(p => {
      const q = map.project(p);
      return [q.x, q.y];
    });
    const sampledScreen = geom.sampleCatmullRom(screenPts, 12);
    return sampledScreen.map(pt => {
      const ll = map.unproject(pt);
      return [ll.lng, ll.lat];
    });
  }

  function render() {
    if (!map || !svg) return;
    svg.replaceChildren();
    const previewSet = new Set(previewPathIds);

    for (const stroke of strokes) {
      if (!stroke.geometry || stroke.geometry.length < 2) continue;
      const ptsAttr = stroke.geometry.map(p => {
        const q = map.project(p);
        return `${q.x},${q.y}`;
      }).join(' ');

      if (previewSet.has(stroke.id)) {
        const halo = document.createElementNS(SVG_NS, 'polyline');
        halo.setAttribute('data-role', 'path-highlight');
        halo.setAttribute('data-stroke-id', stroke.id);
        halo.setAttribute('points', ptsAttr);
        halo.setAttribute('fill', 'none');
        halo.setAttribute('stroke', '#ffffff');
        halo.setAttribute('stroke-opacity', '0.85');
        halo.setAttribute('stroke-width', String(stroke.widthPx + 6));
        halo.setAttribute('stroke-linecap', 'round');
        halo.setAttribute('stroke-linejoin', 'round');
        halo.setAttribute('stroke-dasharray', '6 4');
        svg.append(halo);
      }

      const path = document.createElementNS(SVG_NS, 'polyline');
      path.setAttribute('data-stroke-id', stroke.id);
      path.setAttribute('points', ptsAttr);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', stroke.colour);
      path.setAttribute('stroke-width', String(stroke.widthPx));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
    }

    // Active freehand stroke preview
    if (activeStroke && activeStroke.geometry.length >= 2) {
      const ptsAttr = activeStroke.geometry.map(p => {
        const q = map.project(p);
        return `${q.x},${q.y}`;
      }).join(' ');
      const path = document.createElementNS(SVG_NS, 'polyline');
      path.setAttribute('data-role', 'active-stroke');
      path.setAttribute('points', ptsAttr);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', activeStroke.colour);
      path.setAttribute('stroke-width', String(activeStroke.widthPx));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
    }

    // Multi-point preview (polyline / curve)
    if (editing && (tool === 'polyline' || tool === 'curve') && multiPoints.length > 0) {
      const previewGeo = multiHoverGeo && interaction !== 'panning'
        ? [...multiPoints, multiHoverGeo]
        : multiPoints;
      if (previewGeo.length >= 2) {
        const renderedGeo = buildMultiGeometry(previewGeo, tool);
        const ptsAttr = renderedGeo.map(p => {
          const q = map.project(p);
          return `${q.x},${q.y}`;
        }).join(' ');
        const previewLine = document.createElementNS(SVG_NS, 'polyline');
        previewLine.setAttribute('data-role', 'multi-preview');
        previewLine.setAttribute('points', ptsAttr);
        previewLine.setAttribute('fill', 'none');
        previewLine.setAttribute('stroke', currentColour);
        previewLine.setAttribute('stroke-width', String(currentWidthPx));
        previewLine.setAttribute('stroke-opacity', '0.75');
        previewLine.setAttribute('stroke-dasharray', '6 4');
        previewLine.setAttribute('stroke-linecap', 'round');
        previewLine.setAttribute('stroke-linejoin', 'round');
        svg.append(previewLine);
      }
      for (const pt of multiPoints) {
        const q = map.project(pt);
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('data-role', 'multi-point');
        dot.setAttribute('cx', String(q.x));
        dot.setAttribute('cy', String(q.y));
        dot.setAttribute('r', String(Math.max(4, currentWidthPx * 0.6)));
        dot.setAttribute('fill', currentColour);
        dot.setAttribute('stroke', '#ffffff');
        dot.setAttribute('stroke-width', '1.5');
        svg.append(dot);
      }
    }

    // Eraser cursor ring
    if (editing && tool === 'eraser' && eraserHoverScreen && interaction !== 'panning') {
      const ring = document.createElementNS(SVG_NS, 'circle');
      ring.setAttribute('data-role', 'eraser-cursor');
      ring.setAttribute('cx', String(eraserHoverScreen[0]));
      ring.setAttribute('cy', String(eraserHoverScreen[1]));
      ring.setAttribute('r', String(eraserRadiusPx));
      ring.setAttribute('fill', 'none');
      ring.setAttribute('stroke', '#ffffff');
      ring.setAttribute('stroke-width', '2');
      ring.setAttribute('stroke-dasharray', '4 3');
      svg.append(ring);
    }
  }

  function finishActiveInteraction(e) {
    const pid = e && e.pointerId !== undefined ? e.pointerId : activePointerId;
    if (interaction === 'drawing') {
      releaseCaptureSafe(pid);
      if (activeStroke && activeStroke.geometry.length >= 2 && ensureModMarked()) {
        pushUndo(pendingUndoBase);
        strokes.push(activeStroke);
      }
      activeStroke = null;
      pendingUndoBase = null;
      interaction = 'none';
      activePointerId = null;
      render();
      syncUi();
      return;
    }
    if (interaction === 'erasing') {
      releaseCaptureSafe(pid);
      if (eraseChanged && pendingUndoBase) {
        pushUndo(pendingUndoBase);
      }
      pendingUndoBase = null;
      eraseChanged = false;
      eraserLastScreen = null;
      interaction = 'none';
      activePointerId = null;
      render();
      syncUi();
      return;
    }
    if (interaction === 'panning') {
      releaseCaptureSafe(pid);
      panLastScreen = null;
      interaction = 'none';
      activePointerId = null;
      render();
      return;
    }
  }

  function commitMultiPoint() {
    if (multiPoints.length < 2) return false;
    if (!multiPoints.some(p => p[0] !== multiPoints[0][0] || p[1] !== multiPoints[0][1])) return false;
    if (!ensureModMarked()) return false;
    const base = geom.cloneStrokes(strokes);
    const geometry = buildMultiGeometry(multiPoints, tool);
    const mpp = geom.computeMetersPerPixel(map, multiPoints[0]);
    const stroke = geom.createStroke(idGen, {
      colour: currentColour,
      widthPx: currentWidthPx,
      metersPerPixel: mpp,
      geometry,
      kind: tool === 'curve' ? 'curve' : 'polyline'
    });
    pushUndo(base);
    strokes.push(stroke);
    multiPoints = [];
    multiHoverGeo = null;
    render();
    syncUi();
    return true;
  }

  function undoMultiPoint() {
    if (!multiPoints.length) return;
    multiPoints.pop();
    if (!multiPoints.length) multiHoverGeo = null;
    render();
    syncUi();
  }

  function cancelMultiPoint() {
    if (!multiPoints.length && !multiHoverGeo) return;
    multiPoints = [];
    multiHoverGeo = null;
    render();
    syncUi();
  }

  function clearPathPreview() {
    if (!previewPathIds.length) return;
    previewPathIds = [];
    render();
    syncUi();
  }

  function applyPathErase() {
    if (!previewPathIds.length) return false;
    const idSet = new Set(previewPathIds);
    const base = geom.cloneStrokes(strokes);
    const next = strokes.filter(s => !idSet.has(s.id));
    if (next.length !== strokes.length) {
      pushUndo(base);
      strokes = next;
    }
    previewPathIds = [];
    render();
    syncUi();
    return true;
  }

  function disableMapHandlers() {
    if (!map || savedHandlers) return;
    savedHandlers = {};
    for (const name of MAP_HANDLER_NAMES) {
      const h = map[name];
      if (!h || typeof h.isEnabled !== 'function' || typeof h.disable !== 'function') continue;
      const wasEnabled = !!h.isEnabled();
      savedHandlers[name] = wasEnabled;
      if (wasEnabled) {
        h.disable();
      }
    }
  }

  function restoreMapHandlers() {
    if (!map || !savedHandlers) return;
    for (const name of MAP_HANDLER_NAMES) {
      if (!savedHandlers[name]) continue;
      const h = map[name];
      if (h && typeof h.enable === 'function') {
        h.enable();
      }
    }
    savedHandlers = null;
  }

  function isInsideHost(e) {
    if (!els.host) return false;
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path) && path.includes(els.host)) return true;
    }
    if (e.target === els.host) return true;
    if (typeof els.host.contains === 'function' && e.target && els.host.contains(e.target)) return true;
    return false;
  }

  function isInsideMap(e) {
    if (!mapContainer) return false;
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path) && (path.includes(mapContainer) || path.includes(svg) || path.includes(canvas))) {
        return true;
      }
    }
    if (e.target === mapContainer || e.target === svg || e.target === canvas) return true;
    if (typeof mapContainer.contains === 'function' && e.target && mapContainer.contains(e.target)) return true;
    if (typeof mapContainer.getBoundingClientRect === 'function' && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      const r = mapContainer.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      }
    }
    return false;
  }

  function shouldIntercept(e) {
    if (!editing) return false;
    if (isInsideHost(e)) return false;
    if (interaction !== 'none') return true;
    return isInsideMap(e);
  }

  function handlePointerDown(e) {
    if (!editing) return;
    // Right mouse button: interrupt active draw/erase and pan map
    if (e.button === 2) {
      if (interaction === 'drawing' || interaction === 'erasing') {
        finishActiveInteraction(e);
      }
      multiHoverGeo = null;
      interaction = 'panning';
      activePointerId = e.pointerId;
      panLastScreen = screenPoint(e);
      setCaptureSafe(e.pointerId);
      render();
      return;
    }

    if (e.button !== 0) return;
    if (tool !== 'same-colour' && !ensureModMarked()) return;

    if (tool === 'freehand') {
      if (interaction !== 'none') finishActiveInteraction(e);
      const pt = geoPoint(e);
      pendingUndoBase = geom.cloneStrokes(strokes);
      activeStroke = geom.createStroke(idGen, {
        colour: currentColour,
        widthPx: currentWidthPx,
        metersPerPixel: geom.computeMetersPerPixel(map, pt),
        geometry: [pt],
        kind: 'freehand'
      });
      interaction = 'drawing';
      activePointerId = e.pointerId;
      setCaptureSafe(e.pointerId);
      render();
      return;
    }

    if (tool === 'polyline' || tool === 'curve') {
      multiPointAddedOnDown = false;
      const pt = geoPoint(e);
      // The second pointerdown of a double click is not another vertex.
      // Also handle synthetic events without a click count and exact repeated clicks.
      const last = multiPoints[multiPoints.length - 1];
      if (last) {
        const q = map.project(last);
        const scr = screenPoint(e);
        if (e.detail >= 2 || Math.hypot(q.x - scr[0], q.y - scr[1]) < 1e-6) return;
      }
      multiPoints.push(pt);
      multiPointAddedOnDown = true;
      multiHoverGeo = pt;
      render();
      syncUi();
      return;
    }

    if (tool === 'eraser') {
      if (interaction !== 'none') finishActiveInteraction(e);
      const scr = screenPoint(e);
      pendingUndoBase = geom.cloneStrokes(strokes);
      eraseChanged = false;
      eraserLastScreen = scr;
      eraserHoverScreen = scr;
      const res = geom.eraseStrokesWithCapsule(strokes, map, scr, scr, eraserRadiusPx, idGen);
      if (res.changed) {
        strokes = res.strokes;
        eraseChanged = true;
      }
      interaction = 'erasing';
      activePointerId = e.pointerId;
      setCaptureSafe(e.pointerId);
      render();
      syncUi();
      return;
    }

    if (tool === 'same-colour') {
      const scr = screenPoint(e);
      const hit = geom.pickStrokeAtScreenPoint(strokes, map, scr);
      previewPathIds = hit ? geom.findConnectedSameColourPath(strokes, hit.id) : [];
      if (previewPathIds.length > 0) {
        setStatus(`同色経路 ${previewPathIds.length} 本を選択中。「消去を適用」で確定。`);
      } else {
        setStatus('同色経路消し: 対象となる線をクリック。');
      }
      render();
      syncUi();
      return;
    }
  }

  function handlePointerMove(e) {
    if (!editing) return;
    if (interaction === 'panning') {
      const cur = screenPoint(e);
      if (panLastScreen && typeof map.panBy === 'function') {
        const dx = panLastScreen[0] - cur[0];
        const dy = panLastScreen[1] - cur[1];
        if (dx !== 0 || dy !== 0) {
          map.panBy([dx, dy], { animate: false });
        }
      }
      panLastScreen = cur;
      render();
      return;
    }

    if (interaction === 'drawing' && activeStroke) {
      activeStroke.geometry.push(geoPoint(e));
      render();
      return;
    }

    if (interaction === 'erasing') {
      const scr = screenPoint(e);
      eraserHoverScreen = scr;
      if (eraserLastScreen) {
        const res = geom.eraseStrokesWithCapsule(strokes, map, eraserLastScreen, scr, eraserRadiusPx, idGen);
        if (res.changed) {
          strokes = res.strokes;
          eraseChanged = true;
        }
      }
      eraserLastScreen = scr;
      render();
      return;
    }

    if (tool === 'eraser') {
      eraserHoverScreen = screenPoint(e);
      render();
      return;
    }

    if ((tool === 'polyline' || tool === 'curve') && multiPoints.length > 0) {
      multiHoverGeo = geoPoint(e);
      render();
      return;
    }
  }

  function handlePointerUp(e) {
    if (!editing) return;
    if (interaction !== 'none') {
      finishActiveInteraction(e);
    }
  }

  function handlePointerCancel(e) {
    if (interaction !== 'none') {
      finishActiveInteraction(e);
    }
  }

  function markHandled(e) {
    if (!handledEvents || !e || typeof e !== 'object') return false;
    if (handledEvents.has(e)) return true;
    handledEvents.add(e);
    return false;
  }

  function onWindowCapture(e) {
    if (!shouldIntercept(e)) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    else if (typeof e.stopPropagation === 'function') e.stopPropagation();

    if (markHandled(e)) return;

    if (e.type === 'pointerdown') {
      handlePointerDown(e);
    } else if (e.type === 'pointermove') {
      handlePointerMove(e);
    } else if (e.type === 'pointerup') {
      handlePointerUp(e);
    } else if (e.type === 'click' && e.detail === 2 && multiPointAddedOnDown &&
               (tool === 'polyline' || tool === 'curve')) {
      // PointerEvent.detail can be zero. The click count is reliable here:
      // remove the second down's vertex, including small double-click jitter.
      multiPointAddedOnDown = false;
      undoMultiPoint();
    } else if (e.type === 'dblclick') {
      if ((tool === 'polyline' || tool === 'curve') && multiPoints.length >= 2) {
        commitMultiPoint();
      }
    }
  }

  function onWindowKeyDown(e) {
    if (!editing) return;
    // A closed shadow retargets input events to the host outside the root.
    // Keep native editing/default actions; the shadow bubble guard stops game keys.
    const inPanel = isInsideHost(e);
    const target = inPanel && els.shadow ? els.shadow.activeElement || e.target : e.target;
    if (isNativeEditor(target)) return;

    const key = String(e.key).toLowerCase();
    const command = e.ctrlKey || e.metaKey;
    if (command && !e.altKey && (key === 'z' || key === 'y')) {
      consumeKey(e);
      // No sketch redo exists. Reserve it too, even with an empty undo stack.
      if (key === 'z' && !e.shiftKey) performUndo();
      return;
    }
    // Enter/Space on panel buttons must retain native button activation.
    if (inPanel || command || e.altKey) return;
    if (tool === 'polyline' || tool === 'curve') {
      if (e.key === 'Enter') {
        consumeKey(e);
        commitMultiPoint();
      } else if (e.key === 'Backspace') {
        consumeKey(e);
        undoMultiPoint();
      } else if (e.key === 'Escape') {
        consumeKey(e);
        cancelMultiPoint();
      }
    } else if (tool === 'same-colour' && e.key === 'Escape' && previewPathIds.length > 0) {
      consumeKey(e);
      clearPathPreview();
    }
  }

  function isNativeEditor(target) {
    for (let node = target; node && node !== els.host; node = node.parentNode) {
      const tag = String(node.tagName || '').toUpperCase();
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || node.isContentEditable) return true;
      const editable = node.getAttribute && node.getAttribute('contenteditable');
      if (editable !== null && editable !== undefined) return String(editable).toLowerCase() !== 'false';
    }
    return false;
  }

  function consumeKey(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onPanelKeyDown(e) {
    // Let inputs/selects/contenteditable and buttons receive the event first.
    // Do not preventDefault: arrows, selection, text undo, and Enter remain native.
    if (editing) e.stopPropagation();
  }

  function onWindowBlur() {
    if (interaction !== 'none') finishActiveInteraction();
    eraserHoverScreen = null;
    multiHoverGeo = null;
    render();
  }

  function onVisibilityChange() {
    if (document.hidden && interaction !== 'none') {
      finishActiveInteraction();
    }
  }

  function bindCaptureGuards() {
    if (captureBound) return;
    if (typeof window.addEventListener === 'function') {
      for (const ev of INTERCEPT_EVENTS) {
        window.addEventListener(ev, onWindowCapture, { capture: true });
      }
      window.addEventListener('pointercancel', handlePointerCancel, { capture: true });
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    }
    els.shadow.addEventListener('keydown', onPanelKeyDown);
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    captureBound = true;
  }

  function unbindCaptureGuards() {
    if (!captureBound) return;
    if (typeof window.removeEventListener === 'function') {
      for (const ev of INTERCEPT_EVENTS) {
        window.removeEventListener(ev, onWindowCapture, { capture: true });
      }
      window.removeEventListener('pointercancel', handlePointerCancel, { capture: true });
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
    }
    els.shadow.removeEventListener('keydown', onPanelKeyDown);
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    captureBound = false;
  }

  function statusForTool(t) {
    if (t === 'freehand') return '左ドラッグで描画。右ドラッグで地図移動。';
    if (t === 'polyline') return 'クリックで折れ線を追加。確定またはダブルクリックで完了。';
    if (t === 'curve') return 'クリックで通過点を追加し平滑曲線を描画。確定で完了。';
    if (t === 'eraser') return '左ドラッグでなぞった部分を消去。右ドラッグで地図移動。';
    if (t === 'same-colour') return '同色経路消し: 線をクリックしてプレビューし適用。';
    return '編集中。';
  }

  function setTool(nextTool) {
    if (interaction !== 'none') finishActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    eraserHoverScreen = null;
    tool = nextTool;
    if (editing) setStatus(statusForTool(tool));
    render();
    syncUi();
  }

  function setEditing(enabled) {
    const next = !!enabled;
    if (editing === next) return;
    if (interaction !== 'none') finishActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    eraserHoverScreen = null;
    editing = next;
    if (svg) svg.style.pointerEvents = editing ? 'auto' : 'none';
    if (editing) {
      disableMapHandlers();
      bindCaptureGuards();
      setStatus(statusForTool(tool));
    } else {
      unbindCaptureGuards();
      restoreMapHandlers();
      setStatus('描画はこのタブを閉じると消える。');
    }
    render();
    syncUi();
  }

  function performUndo() {
    if (interaction !== 'none') finishActiveInteraction();
    clearPathPreview();
    if (!undoStack.length) return;
    strokes = undoStack.pop();
    idGen.syncFromStrokes(strokes);
    render();
    syncUi();
  }

  function performClear() {
    if (interaction !== 'none') finishActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    if (!strokes.length) return;
    if (!confirm('描画した線をすべて消す？')) return;
    pushUndo(geom.cloneStrokes(strokes));
    strokes = [];
    render();
    syncUi();
  }

  // Bind panel UI events
  function ensureModMarked() {
    if (!consentGranted) return false;
    const api = window.trainsworld;
    if (!api || typeof api.markModded !== 'function') {
      setStatus('MOD登録APIがないため描画できない。');
      return false;
    }
    try {
      // The game's API is idempotent and latches the mark for subsequent games.
      // Revalidate at operation boundaries, never on every pointermove.
      if (api.markModded('Map Sketch') === false) throw new Error('MOD registration refused');
      return true;
    } catch (_) {
      setStatus('MOD登録に失敗したため描画できない。');
      return false;
    }
  }

  if (els.toggle) {
    els.toggle.addEventListener('click', () => {
      if (!editing) {
        if (!window.trainsworld || typeof window.trainsworld.markModded !== 'function') {
          setStatus('MOD登録APIがないため開始できない。');
          return;
        }
        if (!consentGranted && !confirm('このMODを使うとゲームのセーブにMOD使用が記録され、ランキング対象外になる可能性がある。実験用の別セーブを開いている場合のみ続行する。')) {
          return;
        }
        consentGranted = true;
        if (!ensureModMarked()) return;
      }
      setEditing(!editing);
    });
  }

  if (els.undo) els.undo.addEventListener('click', performUndo);
  if (els.clear) els.clear.addEventListener('click', performClear);

  for (const btn of els.toolBtns) {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute && btn.getAttribute('data-tool');
      if (next) setTool(next);
    });
  }

  for (const sw of els.swatches) {
    sw.addEventListener('click', () => {
      const c = sw.getAttribute && sw.getAttribute('data-colour');
      if (c) {
        currentColour = geom.normalizeColour(c);
        render();
        syncUi();
      }
    });
  }

  if (els.colourInput) {
    els.colourInput.addEventListener('input', e => {
      const val = e && e.target ? e.target.value : els.colourInput.value;
      currentColour = geom.normalizeColour(val);
      render();
      syncUi();
    });
  }

  if (els.widthInput) {
    els.widthInput.addEventListener('input', e => {
      const val = e && e.target ? e.target.value : els.widthInput.value;
      currentWidthPx = geom.clampWidthPx(val);
      render();
      syncUi();
    });
  }

  if (els.eraserInput) {
    els.eraserInput.addEventListener('input', e => {
      const val = Number(e && e.target ? e.target.value : els.eraserInput.value);
      if (Number.isFinite(val)) {
        eraserRadiusPx = Math.max(4, Math.min(48, Math.round(val)));
        render();
        syncUi();
      }
    });
  }

  if (els.multiCommit) els.multiCommit.addEventListener('click', commitMultiPoint);
  if (els.multiBack) els.multiBack.addEventListener('click', undoMultiPoint);
  if (els.multiCancel) els.multiCancel.addEventListener('click', cancelMultiPoint);
  if (els.pathApply) els.pathApply.addEventListener('click', applyPathErase);
  if (els.pathCancel) els.pathCancel.addEventListener('click', clearPathPreview);

  function attach() {
    const candidate = window.tw && window.tw.map;
    if (!candidate || typeof candidate.project !== 'function' || typeof candidate.unproject !== 'function') {
      return false;
    }
    map = candidate;
    canvas = map.getCanvas();
    const canvasContainer = map.getCanvasContainer();
    mapContainer = typeof map.getContainer === 'function' ? map.getContainer() : canvasContainer;

    svg = document.createElementNS(SVG_NS, 'svg');
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:10;pointer-events:none;touch-action:none';
    svg.style.pointerEvents = 'none';
    canvasContainer.append(svg);

    // Direct SVG fallback listeners (for synthetic/mock dispatch directly on svg without window capture)
    svg.addEventListener('pointerdown', e => {
      if (!editing || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerDown(e);
    });
    svg.addEventListener('pointermove', e => {
      if (!editing || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerMove(e);
    });
    svg.addEventListener('pointerup', e => {
      if (!editing || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerUp(e);
    });
    svg.addEventListener('pointercancel', handlePointerCancel);

    for (const ev of ['move', 'resize']) {
      map.on(ev, () => {
        render();
        if (ev === 'resize') panel.reposition();
      });
    }

    ready = true;
    if (els.toggle) els.toggle.disabled = false;
    setStatus('描画はこのタブを閉じると消える。');
    panel.bindLayoutObservers(() => mapContainer);
    syncUi();
    return true;
  }

  if (!attach()) {
    let tries = 0;
    const timer = setInterval(() => {
      if (attach()) {
        clearInterval(timer);
      } else if (++tries >= 60) {
        clearInterval(timer);
        setStatus('地図を取得できない。?debug=1 を確認し、ゲームを開いて再読込する。');
      }
    }, 1000);
  }
})();
