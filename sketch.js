(() => {
  'use strict';
  if (window.__twMapSketch) return;
  window.__twMapSketch = true;

  const mods = window.__twMapSketchModules || {};
  const geom = mods.geometry;
  const planMod = mods.plan;
  const uiMod = mods.ui;
  if (!geom || !planMod || !uiMod) {
    throw new Error('Map Sketch modules (geometry.js / plan.js / ui.js) must be loaded before sketch.js');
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
  const mapEventBindings = new WeakMap();

  let ready = false;
  let editing = false;
  let consentGranted = false;
  let tool = 'none';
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

  // Plan-line conversion state
  let planConfig = planMod.normalizePlanConfig({
    kind: 'regular',
    single: false,
    design: 160,
    ramp: true,
    eraseOriginal: false
  });
  let planState = 'idle'; // 'idle' | 'previewing' | 'ready_to_commit' | 'blocked_preview' | 'committing'
  let planPreviewGen = 0;
  let planPreviewReqSeq = 0;
  let activePlanReq = null;
  // Only our submitted/held preview may be dropped from the shared Newest queue.
  let planPreviewClient = null;
  let planSelectedIds = [];
  let planAssembled = null;
  let planRouteAsk = null;
  let planPreviewPtsGeo = [];
  let planMarkers = [];
  let planFingerprint = null;
  let planSummaryText = '線をクリックしてプレビュー';
  let planWarningText = '';

  // Saved map handler states before entering editing mode
  let savedHandlers = null;
  let captureBound = false;
  const handledEvents = typeof WeakSet === 'function' ? new WeakSet() : null;

  function setStatus(text) {
    if (els.status) els.status.textContent = text;
  }

  function syncUi() {
    const spec = planMod.getTrackKindSpec(planConfig.kind);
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
      pathPreviewCount: previewPathIds.length,
      plan: {
        status: planState,
        kind: planConfig.kind,
        single: planConfig.single,
        allowSingle: spec.allowSingle,
        design: planConfig.design,
        designSpeeds: spec.designSpeeds,
        ramp: planConfig.ramp,
        eraseOriginal: planConfig.eraseOriginal,
        selectedCount: planSelectedIds.length,
        summaryText: planSummaryText,
        warningText: planWarningText
      }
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
    const previewSet = new Set(tool === 'plan-convert' ? planSelectedIds : previewPathIds);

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

    // Plan-line conversion preview (reprojected from geographic coords on every map move)
    if (editing && tool === 'plan-convert') {
      if (planPreviewPtsGeo.length >= 2) {
        const segments = planMod.splitPreviewPointsByHeight(planPreviewPtsGeo);
        for (const seg of segments) {
          const ptsAttr = seg.points.map(p => {
            const q = map.project(p);
            return `${q.x},${q.y}`;
          }).join(' ');
          const line = document.createElementNS(SVG_NS, 'polyline');
          line.setAttribute('data-role', 'plan-preview');
          line.setAttribute('data-height-band', seg.band);
          line.setAttribute('points', ptsAttr);
          line.setAttribute('fill', 'none');
          if (seg.band === 'elevated') {
            line.setAttribute('stroke', '#ff9800');
            line.setAttribute('stroke-width', '6');
            line.setAttribute('stroke-dasharray', '10 4');
          } else if (seg.band === 'tunnel') {
            line.setAttribute('stroke', '#9c27b0');
            line.setAttribute('stroke-width', '5');
            line.setAttribute('stroke-dasharray', '4 4');
          } else {
            line.setAttribute('stroke', '#00bcd4');
            line.setAttribute('stroke-width', '5');
          }
          line.setAttribute('stroke-opacity', '0.9');
          line.setAttribute('stroke-linecap', 'round');
          line.setAttribute('stroke-linejoin', 'round');
          svg.append(line);
        }
      }
      for (const m of planMarkers) {
        const q = map.project([m.lng, m.lat]);
        const marker = document.createElementNS(SVG_NS, 'circle');
        const isProblem = m.kind === 'problem';
        marker.setAttribute('data-role', isProblem ? 'plan-problem-marker' : 'plan-crossing-marker');
        marker.setAttribute('cx', String(q.x));
        marker.setAttribute('cy', String(q.y));
        marker.setAttribute('r', isProblem ? '8' : '6');
        marker.setAttribute('fill', isProblem ? '#d32f2f' : '#f59e0b');
        marker.setAttribute('stroke', '#ffffff');
        marker.setAttribute('stroke-width', isProblem ? '2' : '1.5');
        svg.append(marker);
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

  function cancelActiveInteraction() {
    if (interaction === 'none') return;
    const pid = activePointerId;
    releaseCaptureSafe(pid);
    if (interaction === 'erasing' && pendingUndoBase) {
      strokes = pendingUndoBase;
    }
    activeStroke = null;
    pendingUndoBase = null;
    eraseChanged = false;
    eraserLastScreen = null;
    eraserHoverScreen = null;
    panLastScreen = null;
    interaction = 'none';
    activePointerId = null;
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

  function dropRemotePreview() {
    const client = planPreviewClient;
    planPreviewClient = null;
    if (!client) return;
    try {
      if (typeof client.dropPreview === 'function') {
        client.dropPreview();
      }
    } catch (_) {}
  }

  function cancelActivePlanPreview() {
    if (activePlanReq) {
      const req = activePlanReq;
      activePlanReq = null;
      req.cancel();
    }
  }

  function clearPlanPreview(options = {}) {
    const dropRemote = options.dropRemote !== false;
    const keepSelection = !!options.keepSelection;
    planPreviewGen += 1;
    cancelActivePlanPreview();
    if (dropRemote) dropRemotePreview();
    planState = 'idle';
    planRouteAsk = null;
    planPreviewPtsGeo = [];
    planMarkers = [];
    planFingerprint = null;
    planWarningText = '';
    if (!keepSelection) {
      planSelectedIds = [];
      planAssembled = null;
      planSummaryText = '線をクリックしてプレビュー';
    }
    render();
    syncUi();
  }

  function getPlanApi() {
    const tw = window.tw;
    if (!tw || !tw.client) return null;
    if (typeof tw.client.preview !== 'function') return null;
    if (typeof tw.client.edit !== 'function') return null;
    if (typeof tw.lngLatToPack !== 'function') return null;
    if (typeof tw.toLngLat !== 'function') return null;
    if (typeof tw.anchor !== 'function') return null;
    return tw;
  }

  function requestSinglePreview(tw, routeAsk, gen) {
    return new Promise((resolve, reject) => {
      const reqId = ++planPreviewReqSeq;
      let settled = false;
      let localTimerId = null;

      function clearOwnTimer() {
        if (localTimerId !== null) {
          clearTimeout(localTimerId);
          localTimerId = null;
        }
      }

      function finish(fn, arg) {
        if (settled) return;
        settled = true;
        clearOwnTimer();
        if (activePlanReq && activePlanReq.reqId === reqId) {
          activePlanReq = null;
        }
        fn(arg);
      }

      if (activePlanReq && activePlanReq.reqId !== reqId) {
        const prev = activePlanReq;
        activePlanReq = null;
        prev.cancel();
      }

      if (gen !== planPreviewGen) {
        finish(resolve, { stale: true });
        return;
      }

      activePlanReq = {
        reqId,
        gen,
        cancel() {
          finish(resolve, { stale: true });
        }
      };

      localTimerId = setTimeout(() => {
        localTimerId = null;
        if (settled) return;
        if (gen !== planPreviewGen) {
          finish(resolve, { stale: true });
          return;
        }
        dropRemotePreview();
        finish(reject, {
          code: 'timeout',
          message: 'プレビューがタイムアウトした（8秒）。再プレビューを試すこと。'
        });
      }, planMod.PREVIEW_TIMEOUT_MS);

      function onAnswer(answer) {
        if (settled) return;
        if (gen !== planPreviewGen) {
          finish(resolve, { stale: true });
          return;
        }
        try {
          // Synchronously capture current anchor() inside the callback and project pts/marks to geo coords.
          const anchorSnap = tw.anchor();
          const geoAnswer = planMod.convertPreviewAnswerToGeo(answer, anchorSnap, tw.toLngLat);
          finish(resolve, { stale: false, geoAnswer });
        } catch (err) {
          finish(reject, {
            code: 'error',
            message: `プレビュー結果の座標変換に失敗した: ${err && err.message ? err.message : String(err)}`
          });
        }
      }

      try {
        const client = tw.client;
        planPreviewClient = client;
        const ret = client.preview(routeAsk, onAnswer);
        if (ret && typeof ret.then === 'function') {
          ret.then(
            res => { if (res !== undefined) onAnswer(res); },
            err => {
              if (settled) return;
              if (gen !== planPreviewGen) {
                finish(resolve, { stale: true });
                return;
              }
              finish(reject, {
                code: 'error',
                message: `プレビュー計算でエラーが発生した: ${err && err.message ? err.message : String(err)}`
              });
            }
          );
        }
      } catch (err) {
        finish(reject, {
          code: 'error',
          message: `プレビュー要求の送信に失敗した: ${err && err.message ? err.message : String(err)}`
        });
      }
    });
  }

  function checkPlanFingerprintUnchanged(tw, expectedFp, selectedIds, activeConfig) {
    const currentFp = planMod.computePlanFingerprint({
      tw,
      strokes,
      strokeIds: selectedIds,
      config: activeConfig
    });
    return planMod.fingerprintsMatch(expectedFp, currentFp);
  }

  function blockPlanForStateChange(message) {
    dropRemotePreview();
    planState = 'blocked_preview';
    planRouteAsk = null;
    planPreviewPtsGeo = [];
    planMarkers = [];
    planFingerprint = null;
    planSummaryText = '計算中に状態変化を検知';
    planWarningText = message || 'プレビュー計算中にゲーム状態・原画・設定が変化したため確定を禁止した。再プレビューを実行すること。';
    setStatus('計算中に状態変化を検知したため停止。再プレビューが必要。');
    render();
    syncUi();
  }

  async function runPlanPreviewForSelection(strokeIds) {
    if (planState === 'committing') return;
    planPreviewGen += 1;
    const myGen = planPreviewGen;
    cancelActivePlanPreview();
    dropRemotePreview();

    planSelectedIds = Array.isArray(strokeIds) ? strokeIds.slice() : [];
    planRouteAsk = null;
    planPreviewPtsGeo = [];
    planMarkers = [];
    planFingerprint = null;
    planWarningText = '';

    if (!planSelectedIds.length) {
      planState = 'idle';
      planAssembled = null;
      planSummaryText = '線をクリックしてプレビュー';
      setStatus('計画にする: 対象となる線をクリック。');
      render();
      syncUi();
      return;
    }

    const assembled = planMod.assembleOrderedPath(strokes, planSelectedIds);
    planAssembled = assembled;

    if (assembled.isTooShort) {
      planState = 'blocked_preview';
      planSummaryText = '経路が短すぎるため変換不可';
      planWarningText = '経路長が10m未満のため計画線へ変換できない。';
      setStatus('計画にする: 経路が短すぎるため停止。');
      render();
      syncUi();
      return;
    }

    if (assembled.isClosedLoop) {
      planState = 'blocked_preview';
      planMarkers = [{
        lng: assembled.points[0][0],
        lat: assembled.points[0][1],
        kind: 'problem',
        label: '閉ループ始終点'
      }];
      planSummaryText = '閉ループのため変換停止';
      planWarningText = '始点と終点が10m未満の閉ループは非対応。一部を消しゴムで切ってから再実行する。';
      setStatus('計画にする: 閉ループのため停止。');
      render();
      syncUi();
      return;
    }

    const tw = getPlanApi();
    if (!tw) {
      planState = 'blocked_preview';
      planSummaryText = '変換APIが利用できない';
      planWarningText = '計画にする用のAPI（window.tw.client / 座標変換）が存在しないため変換できない。';
      setStatus('計画にする用のAPIが利用できない。');
      render();
      syncUi();
      return;
    }

    const spec = planMod.getTrackKindSpec(planConfig.kind);
    const activeConfig = planMod.normalizePlanConfig(planConfig);
    const initialFingerprint = planMod.computePlanFingerprint({
      tw,
      strokes,
      strokeIds: planSelectedIds,
      config: activeConfig
    });

    planState = 'previewing';
    planSummaryText = `${spec.label}: プレビュー計算中...`;
    setStatus('計画線プレビューを計算中...');
    render();
    syncUi();

    const approx = planMod.approximatePathToControlPoints(assembled.points, activeConfig);
    let ctrlIndices = approx.controlIndices.slice();
    let ctrlGeoPts = approx.controlGeoPts.slice();
    let geomRetries = 0;
    let refineRounds = 0;
    let lastGeoAnswer = null;
    let lastErrorInfo = null;
    let bestEligible = null;

    try {
      while (true) {
        if (myGen !== planPreviewGen) return;
        const routeAsk = planMod.buildRouteAsk(ctrlGeoPts, activeConfig, tw.lngLatToPack);
        const res = await requestSinglePreview(tw, routeAsk, myGen);
        if (res.stale || myGen !== planPreviewGen) return;

        const midFpCheck = checkPlanFingerprintUnchanged(tw, initialFingerprint, planSelectedIds, activeConfig);
        if (!midFpCheck.match) {
          blockPlanForStateChange();
          return;
        }

        const geoAns = res.geoAnswer;
        lastGeoAnswer = geoAns;

        if (!geoAns.ok) {
          if (planMod.isRetryableGeomIssue(geoAns.issues) && geomRetries < planMod.MAX_PREVIEW_GEOM_RETRIES) {
            const thinned = planMod.thinControlPointForGeomIssue(assembled.points, ctrlIndices, activeConfig);
            if (thinned) {
              ctrlIndices = thinned.controlIndices;
              ctrlGeoPts = thinned.controlGeoPts;
              geomRetries += 1;
              continue;
            }
          }
          break;
        }

        if (!geoAns.ptsGeo || geoAns.ptsGeo.length < 2) {
          break;
        }

        const errInfo = planMod.measureBidirectionalErrorM(assembled.points, geoAns.ptsGeo);
        const marksInfo = planMod.inspectPreviewMarks(geoAns.marksGeo, activeConfig.ramp);
        lastErrorInfo = errInfo;

        if (!marksInfo.blocked) {
          if (!bestEligible || errInfo.maxErrorM < bestEligible.errorInfo.maxErrorM) {
            bestEligible = {
              geoAnswer: geoAns,
              routeAsk,
              errorInfo: errInfo,
              marksInfo
            };
          }
        }

        if (errInfo.maxErrorM <= spec.tolM) {
          break;
        }

        if (refineRounds < planMod.MAX_PREVIEW_REFINE_ROUNDS && (ctrlIndices.length - 2) < planMod.MAX_PIS) {
          const inserted = planMod.insertFarthestControlPoint(assembled.points, ctrlIndices, geoAns.ptsGeo, activeConfig);
          if (inserted) {
            ctrlIndices = inserted.controlIndices;
            ctrlGeoPts = inserted.controlGeoPts;
            refineRounds += 1;
            continue;
          }
        }
        break;
      }
    } catch (err) {
      if (myGen !== planPreviewGen) return;
      planState = 'blocked_preview';
      planRouteAsk = null;
      planPreviewPtsGeo = [];
      planMarkers = [];
      planFingerprint = null;
      planSummaryText = 'プレビュー取得に失敗';
      planWarningText = err && err.message ? err.message : 'プレビュー取得に失敗した。';
      setStatus('計画線プレビューに失敗した。');
      render();
      syncUi();
      return;
    }

    if (myGen !== planPreviewGen) return;

    const preFinalFpCheck = checkPlanFingerprintUnchanged(tw, initialFingerprint, planSelectedIds, activeConfig);
    if (!preFinalFpCheck.match) {
      blockPlanForStateChange();
      return;
    }

    if (!bestEligible) {
      planPreviewPtsGeo = lastGeoAnswer && Array.isArray(lastGeoAnswer.ptsGeo) ? lastGeoAnswer.ptsGeo : [];

      if (!lastGeoAnswer || !lastGeoAnswer.ok || planPreviewPtsGeo.length < 2) {
        const issueText = lastGeoAnswer && lastGeoAnswer.issues && lastGeoAnswer.issues.length
          ? lastGeoAnswer.issues.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ')
          : '経路を生成できない';
        planState = 'blocked_preview';
        planRouteAsk = null;
        planFingerprint = null;
        planSummaryText = `${spec.label}: プレビュー不成立`;
        planWarningText = `計画線を生成できないため確定不可（${issueText}）。`;
        setStatus('計画線プレビュー不成立。設定や経路を見直して再プレビューすること。');
        render();
        syncUi();
        return;
      }

      const lastMarksInfo = planMod.inspectPreviewMarks(lastGeoAnswer.marksGeo, activeConfig.ramp);
      const lenM = Math.round(lastGeoAnswer.lengthM > 0 ? lastGeoAnswer.lengthM : assembled.totalLengthM);
      const maxErrM = lastErrorInfo ? lastErrorInfo.maxErrorM : Infinity;
      const errText = Number.isFinite(maxErrM) ? ` / 原画との最大ずれ ${maxErrM.toFixed(1)}m（参考）` : '';

      planState = 'blocked_preview';
      planRouteAsk = null;
      planFingerprint = null;
      planMarkers = lastMarksInfo.flatCrossings.map(m => ({
        lng: m.lng,
        lat: m.lat,
        kind: 'problem',
        label: '平面交差フォールバック'
      }));
      planSummaryText = `${spec.label} / 長さ ${lenM}m${errText}`;
      planWarningText = `立体交差が成立せず平面交差（${lastMarksInfo.count}箇所）へフォールバックしたため確定を停止した。立体交差をOFFにするか条件を見直して再プレビューすること。`;
      setStatus('立体交差不成立のため確定を停止した。');
      render();
      syncUi();
      return;
    }

    const finalFpCheck = checkPlanFingerprintUnchanged(tw, initialFingerprint, planSelectedIds, activeConfig);
    if (!finalFpCheck.match) {
      blockPlanForStateChange();
      return;
    }

    const chosenGeo = bestEligible.geoAnswer;
    const chosenErr = bestEligible.errorInfo;
    const chosenMarks = bestEligible.marksInfo;
    const lenM = Math.round(chosenGeo.lengthM > 0 ? chosenGeo.lengthM : assembled.totalLengthM);
    const maxErrM = chosenErr && Number.isFinite(chosenErr.maxErrorM) ? chosenErr.maxErrorM : 0;

    planPreviewPtsGeo = chosenGeo.ptsGeo;
    planFingerprint = initialFingerprint;
    planState = 'ready_to_commit';
    planRouteAsk = bestEligible.routeAsk;
    planMarkers = chosenMarks.flatCrossings.map(m => ({
      lng: m.lng,
      lat: m.lat,
      kind: 'crossing',
      label: '平面交差'
    }));
    const trackText = activeConfig.single ? '単線' : '複線';
    const costText = Number.isFinite(chosenGeo.cost) ? ` / 費用 ${Math.round(chosenGeo.cost)}` : '';
    planSummaryText = `${spec.label} (${trackText} / 設計${activeConfig.design}km/h) / 長さ ${lenM}m / 原画との最大ずれ ${maxErrM.toFixed(1)}m（参考）${costText}\n必要なら追加後に計画線の形状を調整できる。`;
    planWarningText = chosenMarks.count > 0
      ? `注意: 平面交差が ${chosenMarks.count} 箇所含まれる（立体交差OFF）。`
      : '';
    setStatus('プレビュー完了。「計画線を追加」で確定し、ツールを解除すると通常操作で形状を調整できる。');
    render();
    syncUi();
  }

  async function commitPlanRoute() {
    if (planState !== 'ready_to_commit' || !planRouteAsk) return false;
    if (!ensureModMarked()) {
      planWarningText = 'MOD登録が確認できないため計画線を追加できない。';
      syncUi();
      return false;
    }
    const tw = getPlanApi();
    if (!tw) {
      planState = 'blocked_preview';
      planRouteAsk = null;
      planFingerprint = null;
      planWarningText = '計画線追加APIが利用できないため確定できない。原画は保持されている。';
      render();
      syncUi();
      return false;
    }

    const activeConfig = planMod.normalizePlanConfig(planConfig);
    const fpCheck = checkPlanFingerprintUnchanged(tw, planFingerprint, planSelectedIds, activeConfig);
    if (!fpCheck.match) {
      planState = 'blocked_preview';
      planRouteAsk = null;
      planFingerprint = null;
      planWarningText = 'プレビュー後にゲーム状態・原画・設定が変化したため確定を中止した。再プレビューを実行すること。';
      setStatus('状態変化を検知したため確定を中止。再プレビューが必要。');
      render();
      syncUi();
      return false;
    }

    const askToSend = planRouteAsk;
    const selectedSnapshot = planSelectedIds.slice();
    const shouldErase = !!planConfig.eraseOriginal;

    planState = 'committing';
    planPreviewGen += 1;
    cancelActivePlanPreview();
    setStatus('計画線を追加中...');
    syncUi();

    try {
      // edit() does not drain the shared preview queue. Release ours before
      // sending, so a later edit answer cannot drop a new game-tool preview.
      dropRemotePreview();
      const editResult = await Promise.resolve(tw.client.edit({ op: 'route', ...askToSend }));
      if (editResult === false || (editResult && typeof editResult === 'object' && editResult.ok === false)) {
        throw new Error(editResult && editResult.error ? String(editResult.error) : '計画線追加が拒否された');
      }
      if (!editResult || typeof editResult !== 'object' || editResult.ok !== true) {
        dropRemotePreview();
        planState = 'blocked_preview';
        planRouteAsk = null;
        planFingerprint = null;
        planSummaryText = '計画線追加の結果不明';
        planWarningText = '計画線追加の応答が不明（無回答または形式外）だったため成功とみなさず原画を保持した。二重追加を防ぐため地図上の計画線を確認してから必要に応じて再プレビューすること。';
        setStatus('計画線追加の結果が不明なため原画を保持した。二重送信に注意し地図を確認すること。');
        render();
        syncUi();
        return false;
      }

      if (shouldErase && selectedSnapshot.length > 0) {
        const idSet = new Set(selectedSnapshot);
        const base = geom.cloneStrokes(strokes);
        const next = strokes.filter(s => !idSet.has(s.id));
        if (next.length !== strokes.length) {
          pushUndo(base);
          strokes = next;
        }
      }

      dropRemotePreview();
      planState = 'idle';
      planSelectedIds = [];
      planAssembled = null;
      planRouteAsk = null;
      planPreviewPtsGeo = [];
      planMarkers = [];
      planFingerprint = null;
      planSummaryText = '計画線を追加した。次の線をクリックしてプレビュー可能。';
      planWarningText = '';
      setStatus('計画線を追加した。ツールを解除するとゲームのCtrl+Zで元に戻せる。');
      render();
      syncUi();
      return true;
    } catch (err) {
      planState = 'blocked_preview';
      planRouteAsk = null;
      planFingerprint = null;
      planWarningText = `計画線追加に失敗または拒否された（${err && err.message ? err.message : String(err)}）。原画は保持されている。`;
      setStatus('計画線追加に失敗したため原画を保持した。');
      render();
      syncUi();
      return false;
    }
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
    if (!editing || !panel.isVisible()) return false;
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
    // Capture prevents the browser's pointer default from focusing MapLibre's
    // canvas. Explicitly return focus to the map so Enter cannot re-click the
    // selected tool button and discard its draft. Panel keys remain native.
    if (canvas && typeof canvas.focus === 'function') canvas.focus({ preventScroll: true });
    if (tool !== 'same-colour' && tool !== 'plan-convert' && !ensureModMarked()) return;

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
        setStatus(`まとめ消し: つながった同色の線 ${previewPathIds.length} 本を選択中。「消去を適用」で確定。`);
      } else {
        setStatus('まとめ消し: つながった同色の線が対象。対象となる線をクリック。');
      }
      render();
      syncUi();
      return;
    }

    if (tool === 'plan-convert') {
      if (planState === 'committing') return;
      const scr = screenPoint(e);
      const hit = geom.pickStrokeAtScreenPoint(strokes, map, scr);
      const ids = hit ? geom.findConnectedSameColourPath(strokes, hit.id) : [];
      runPlanPreviewForSelection(ids);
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
    if (!editing || !panel.isVisible()) return;
    // A closed shadow retargets input events to the host outside the root.
    // Keep native editing/default actions; the shadow bubble guard stops game keys.
    const inPanel = isInsideHost(e);
    const target = inPanel && els.shadow ? els.shadow.activeElement || e.target : e.target;
    if (isNativeEditor(target)) return;

    const key = String(e.key).toLowerCase();
    const command = e.ctrlKey || e.metaKey;
    if (command && !e.altKey && (key === 'z' || key === 'y')) {
      consumeKey(e);
      if (planState === 'committing') return;
      // No sketch redo exists. Reserve it too, even with an empty undo stack.
      if (key === 'z' && !e.shiftKey) performUndo();
      return;
    }
    if (command || e.altKey) return;
    if (e.key === 'Escape') {
      consumeKey(e);
      if (planState === 'committing') return;
      if (interaction !== 'none') {
        cancelActiveInteraction();
        render();
        syncUi();
      } else if (multiPoints.length > 0) {
        cancelMultiPoint();
      } else if (previewPathIds.length > 0) {
        clearPathPreview();
      } else if (planSelectedIds.length > 0 || planState !== 'idle') {
        clearPlanPreview({ dropRemote: true });
      } else {
        setTool('none');
      }
      return;
    }
    // Escape also works while a tool button retains focus. Enter/Space and
    // other panel-button keys keep their native activation/default action.
    if (inPanel) return;
    if (tool === 'polyline' || tool === 'curve') {
      if (e.key === 'Enter') {
        consumeKey(e);
        commitMultiPoint();
      } else if (e.key === 'Backspace') {
        consumeKey(e);
        undoMultiPoint();
      }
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
    if (t === 'polyline') return 'クリックで点を追加。Enter または確定で完成。';
    if (t === 'curve') return 'クリックで通過点を追加。Enter または確定で曲線を完成。';
    if (t === 'eraser') return '左ドラッグでなぞった部分を消去。右ドラッグで地図移動。';
    if (t === 'same-colour') return 'まとめ消し: つながった同色の線が対象。線をクリックしてプレビューし適用。';
    if (t === 'plan-convert') return '計画にする: つながった同色の線をクリックしてプレビューを確認後、計画線を追加。';
    return '編集中。';
  }

  function onToolButtonClick(nextTool) {
    if (!ready || !panel.isVisible() || planState === 'committing') return;
    if (tool === nextTool) {
      setTool('none');
    } else {
      setTool(nextTool);
    }
  }

  function setTool(nextTool) {
    if (planState === 'committing' || !['none', 'freehand', 'polyline', 'curve', 'eraser', 'same-colour', 'plan-convert'].includes(nextTool)) return;
    if (nextTool !== 'none' && (!ready || !panel.isVisible())) return;
    if (tool === nextTool) return;
    if (nextTool !== 'none' && !editing) {
      if (!window.trainsworld || typeof window.trainsworld.markModded !== 'function') {
        setStatus('MOD登録APIがないためツールを使えない。');
        syncUi();
        return;
      }
      if (!consentGranted && !confirm('このMODを使うとゲームのセーブにMOD使用が記録され、ランキング対象外になる可能性がある。実験用の別セーブを開いている場合のみ続行する。')) {
        syncUi();
        return;
      }
      consentGranted = true;
      if (!ensureModMarked()) {
        syncUi();
        return;
      }
    }
    if (interaction !== 'none') finishActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
    eraserHoverScreen = null;
    tool = nextTool;
    setEditing(tool !== 'none');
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
    if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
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
      setStatus('通常操作。ツールを選ぶと使え、同じツールをもう一度押すと解除。');
    }
    render();
    syncUi();
  }

  function deactivateForHidden() {
    const hadTransient = interaction !== 'none' || multiPoints.length > 0 || !!multiHoverGeo ||
      previewPathIds.length > 0 || planSelectedIds.length > 0 ||
      (planState !== 'idle' && planState !== 'committing') || tool !== 'none' || editing;
    cancelActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
    else dropRemotePreview(); // Input is released even while edit() is pending.
    eraserHoverScreen = null;
    tool = 'none';
    if (editing) {
      setEditing(false);
    } else {
      unbindCaptureGuards();
      restoreMapHandlers();
      if (svg) svg.style.pointerEvents = 'none';
    }
    if (hadTransient) {
      render();
      syncUi();
    }
  }

  function performUndo() {
    if (planState === 'committing') return;
    if (interaction !== 'none') finishActiveInteraction();
    clearPathPreview();
    if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
    if (!undoStack.length) return;
    strokes = undoStack.pop();
    idGen.syncFromStrokes(strokes);
    render();
    syncUi();
  }

  function performClear() {
    if (planState === 'committing') return;
    if (interaction !== 'none') finishActiveInteraction();
    cancelMultiPoint();
    clearPathPreview();
    if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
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

  if (els.undo) els.undo.addEventListener('click', performUndo);
  if (els.clear) els.clear.addEventListener('click', performClear);

  for (const btn of els.toolBtns) {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute && btn.getAttribute('data-tool');
      if (next) onToolButtonClick(next);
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

  function updatePlanConfigAndRepreview(patch) {
    if (planState === 'committing') return;
    planConfig = planMod.normalizePlanConfig({ ...planConfig, ...patch });
    if (planSelectedIds.length > 0) {
      runPlanPreviewForSelection(planSelectedIds);
    } else {
      syncUi();
    }
  }

  if (els.planKind) {
    els.planKind.addEventListener('change', e => {
      const val = e && e.target ? e.target.value : els.planKind.value;
      const spec = planMod.getTrackKindSpec(val);
      updatePlanConfigAndRepreview({
        kind: spec.id,
        single: spec.allowSingle ? planConfig.single : false,
        design: spec.defaultDesign
      });
    });
  }

  if (els.planSingle) {
    els.planSingle.addEventListener('change', e => {
      const checked = e && e.target ? !!e.target.checked : !!els.planSingle.checked;
      updatePlanConfigAndRepreview({ single: checked });
    });
  }

  if (els.planDesign) {
    els.planDesign.addEventListener('change', e => {
      const val = Number(e && e.target ? e.target.value : els.planDesign.value);
      updatePlanConfigAndRepreview({ design: val });
    });
  }

  if (els.planRamp) {
    els.planRamp.addEventListener('change', e => {
      const checked = e && e.target ? !!e.target.checked : !!els.planRamp.checked;
      updatePlanConfigAndRepreview({ ramp: checked });
    });
  }

  if (els.planErase) {
    els.planErase.addEventListener('change', e => {
      const checked = e && e.target ? !!e.target.checked : !!els.planErase.checked;
      planConfig = planMod.normalizePlanConfig({ ...planConfig, eraseOriginal: checked });
      syncUi();
    });
  }

  if (els.planCommit) els.planCommit.addEventListener('click', () => { commitPlanRoute(); });
  if (els.planRepreview) {
    els.planRepreview.addEventListener('click', () => {
      if (planSelectedIds.length > 0 && planState !== 'committing') {
        runPlanPreviewForSelection(planSelectedIds);
      }
    });
  }
  if (els.planCancel) {
    els.planCancel.addEventListener('click', () => {
      if (planState !== 'committing') clearPlanPreview({ dropRemote: true });
    });
  }

  function getValidMap() {
    const candidate = window.tw && window.tw.map;
    if (!candidate || typeof candidate.project !== 'function' || typeof candidate.unproject !== 'function') {
      return null;
    }
    if (typeof candidate.getCanvas !== 'function' || typeof candidate.getCanvasContainer !== 'function') {
      return null;
    }
    const c = candidate.getCanvas();
    const cc = candidate.getCanvasContainer();
    if (!c || !cc || cc.isConnected === false) return null;
    return candidate;
  }

  function detachMap() {
    deactivateForHidden();
    const listeners = mapEventBindings.get(map);
    if (listeners && typeof map.off === 'function') {
      for (const [ev, listener] of listeners) map.off(ev, listener);
      mapEventBindings.delete(map);
    }
    ready = false;
    map = null;
    canvas = null;
    mapContainer = null;
    if (svg) {
      svg.style.pointerEvents = 'none';
      if (typeof svg.remove === 'function') {
        try { svg.remove(); } catch (_) {}
      }
      svg = null;
    }
    panel.setAvailable(false);
  }

  function attach(candidate = getValidMap()) {
    if (!candidate) return false;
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
      if (!editing || !panel.isVisible() || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerDown(e);
    });
    svg.addEventListener('pointermove', e => {
      if (!editing || !panel.isVisible() || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerMove(e);
    });
    svg.addEventListener('pointerup', e => {
      if (!editing || !panel.isVisible() || markHandled(e)) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      handlePointerUp(e);
    });
    svg.addEventListener('pointercancel', handlePointerCancel);

    if (!mapEventBindings.has(candidate)) {
      const listeners = new Map();
      mapEventBindings.set(candidate, listeners);
      for (const ev of ['move', 'resize']) {
        const listener = () => {
          // Maps without off() keep one dormant binding, reused on reattach.
          // Ignore detached maps and callbacks retained after off().
          if (!ready || map !== candidate || mapEventBindings.get(candidate) !== listeners) return;
          render();
          if (ev === 'resize') panel.reposition();
        };
        listeners.set(ev, listener);
        candidate.on(ev, listener);
      }
    }

    ready = true;
    setStatus('通常操作。ツールを選ぶと使え、同じツールをもう一度押すと解除。');
    panel.setAvailable(true);
    panel.bindLayoutObservers(() => mapContainer);
    render();
    syncUi();
    return true;
  }

  let waitTimer = null;
  function stopWaitTimer() {
    if (waitTimer !== null) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  }

  function ensureWaitTimer() {
    if (waitTimer !== null || ready) return;
    waitTimer = setInterval(() => {
      syncEnvironment();
    }, 1000);
  }

  let syncingEnv = false;
  function syncEnvironment() {
    if (syncingEnv) return;
    syncingEnv = true;
    try {
      const candidate = getValidMap();
      if (ready && candidate !== map) {
        detachMap();
      }
      if (!ready && candidate) {
        attach(candidate);
      }
      panel.setAvailable(ready);
      if (!panel.isVisible()) {
        deactivateForHidden();
      } else if (ready) {
        syncUi();
      }
      if (!ready && !panel.isTitleScreen()) {
        ensureWaitTimer();
      } else {
        stopWaitTimer();
      }
    } finally {
      syncingEnv = false;
    }
  }

  panel.bindEnvironmentObserver(syncEnvironment);
  syncEnvironment();
})();
