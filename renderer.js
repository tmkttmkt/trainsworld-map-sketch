(() => {
  'use strict';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Committed strokes are immutable. Only the transient layer changes on pointer movement.
  function createRenderer(document, requestFrame, geom, planMod) {
    const cache = new Map();
    let surface = null, dynamic = [], viewDirty = true;
    let queued = false, readState = null, previousOrder = [];
    function drawFrame() {
      queued = false;
      if (readState) draw(readState());
    }
    function draw(state) {
      const { map, svg, strokes, tool, planSelectedIds, previewPathIds, activeStroke, editing, multiPoints, multiHoverGeo, interaction, currentColour, currentWidthPx, planPreviewPtsGeo, planMarkers, eraserHoverScreen, eraserRadiusPx } = state;
      if (!map || !svg) return;
      if (surface !== svg) {
        cache.clear(); dynamic = []; previousOrder = []; surface = svg; viewDirty = true;
      }
      for (const node of dynamic) node.remove();
      dynamic = [];
      const previewSet = new Set(tool === 'plan-convert' ? planSelectedIds : previewPathIds);
      const ids = new Set(strokes.map(s => s.id));
      for (const [id, entry] of cache) {
        if (!ids.has(id)) { entry.path.remove(); if (entry.halo) entry.halo.remove(); cache.delete(id); }
      }
      for (const stroke of strokes) {
        if (!stroke.geometry || stroke.geometry.length < 2) continue;
        let entry = cache.get(stroke.id);
        if (!entry) {
          const path = document.createElementNS(SVG_NS, 'polyline');
          path.setAttribute('data-stroke-id', stroke.id);
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke-linecap', 'round');
          path.setAttribute('stroke-linejoin', 'round');
          entry = { path, stroke: null, halo: null, points: '' };
          cache.set(stroke.id, entry); svg.append(path);
        }
        if (viewDirty || entry.stroke !== stroke) {
          entry.points = stroke.geometry.map(p => { const q = map.project(p); return `${q.x},${q.y}`; }).join(' ');
          entry.path.setAttribute('points', entry.points);
          entry.path.setAttribute('stroke', stroke.colour);
          entry.path.setAttribute('stroke-width', String(stroke.widthPx));
          entry.stroke = stroke;
        }
        if (previewSet.has(stroke.id)) {
          if (!entry.halo) {
            entry.halo = document.createElementNS(SVG_NS, 'polyline');
            entry.halo.setAttribute('data-role', 'path-highlight');
            entry.halo.setAttribute('data-stroke-id', stroke.id);
            entry.halo.setAttribute('fill', 'none');
            entry.halo.setAttribute('stroke', '#ffffff');
            entry.halo.setAttribute('stroke-opacity', '0.85');
            entry.halo.setAttribute('stroke-linecap', 'round');
            entry.halo.setAttribute('stroke-linejoin', 'round');
            entry.halo.setAttribute('stroke-dasharray', '6 4');
            svg.insertBefore(entry.halo, entry.path);
          }
          entry.halo.setAttribute('points', entry.points);
          entry.halo.setAttribute('stroke-width', String(stroke.widthPx + 6));
        } else if (entry.halo) { entry.halo.remove(); entry.halo = null; }
      }
      // Restore painter order after an erase/Undo changes membership; keep ordinary frames untouched.
      const order = strokes.map(s => s.id);
      if (order.length !== previousOrder.length || order.some((id, i) => id !== previousOrder[i])) {
        for (const id of order) {
          const entry = cache.get(id);
          if (entry) { if (entry.halo) svg.append(entry.halo); svg.append(entry.path); }
        }
        previousOrder = order;
      }
      viewDirty = false;
      const appendDynamic = node => { dynamic.push(node); svg.append(node); };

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
        appendDynamic(path);
      }

      // Multi-point preview (polyline / curve)
      if (editing && (tool === 'polyline' || tool === 'curve') && multiPoints.length > 0) {
        const previewGeo = multiHoverGeo && interaction !== 'panning'
          ? [...multiPoints, multiHoverGeo]
          : multiPoints;
        if (previewGeo.length >= 2) {
          const renderedGeo = geom.buildMultiGeometry(map, previewGeo, tool);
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
          appendDynamic(previewLine);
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
          appendDynamic(dot);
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
            // A pending conversion must remain distinct from the game's plan lines.
            const dash = seg.band === 'elevated' ? '14 5' : seg.band === 'tunnel' ? '3 6' : '8 6';
            const outline = document.createElementNS(SVG_NS, 'polyline');
            outline.setAttribute('data-role', 'plan-preview-outline');
            outline.setAttribute('points', ptsAttr);
            outline.setAttribute('fill', 'none');
            outline.setAttribute('stroke', '#ffffff');
            outline.setAttribute('stroke-width', '8');
            outline.setAttribute('stroke-dasharray', dash);
            outline.setAttribute('stroke-linecap', 'round');
            outline.setAttribute('stroke-linejoin', 'round');
            appendDynamic(outline);
            line.setAttribute('stroke', '#29a8df');
            line.setAttribute('stroke-width', '4');
            line.setAttribute('stroke-dasharray', dash);
            line.setAttribute('stroke-linecap', 'round');
            line.setAttribute('stroke-linejoin', 'round');
            appendDynamic(line);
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
          appendDynamic(marker);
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
        appendDynamic(ring);
      }
    }

    return {
      request(read, reproject = false) {
        readState = read;
        viewDirty = viewDirty || reproject;
        if (!queued) { queued = true; requestFrame(drawFrame); }
      }
    };
  }
  const api = { createRenderer };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.renderer = api;
  }
})();
