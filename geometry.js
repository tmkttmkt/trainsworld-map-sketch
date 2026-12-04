(() => {
  'use strict';

  const DEFAULT_COLOUR = '#ff5349';
  const DEFAULT_WIDTH_PX = 4;
  const MIN_WIDTH_PX = 1;
  const MAX_WIDTH_PX = 24;
  const MIN_FRAGMENT_PX = 2;
  const DEFAULT_PATH_ALPHA = 6;
  const DEFAULT_MAX_TURN_DEG = 60;
  const EARTH_RADIUS_M = 6371008.8;

  function normalizeColour(value) {
    if (typeof value !== 'string') return DEFAULT_COLOUR;
    const trimmed = value.trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
    if (/^#[0-9a-f]{3}$/.test(trimmed)) {
      return '#' + trimmed[1] + trimmed[1] + trimmed[2] + trimmed[2] + trimmed[3] + trimmed[3];
    }
    return DEFAULT_COLOUR;
  }

  function clampWidthPx(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return DEFAULT_WIDTH_PX;
    return Math.min(MAX_WIDTH_PX, Math.max(MIN_WIDTH_PX, Math.round(num * 10) / 10));
  }

  function clonePoint(p) {
    return [Number(p[0]), Number(p[1])];
  }

  function cloneStroke(stroke) {
    return {
      id: stroke.id,
      sourceId: stroke.sourceId || stroke.id,
      endpointBlocks: cloneEndpointBlocks(stroke.endpointBlocks),
      colour: stroke.colour,
      widthPx: stroke.widthPx,
      metersPerPixel: stroke.metersPerPixel,
      kind: stroke.kind || 'freehand',
      geometry: stroke.geometry.map(clonePoint)
    };
  }

  function cloneEndpointBlocks(blocks = {}) {
    return { start: [...(blocks.start || [])], end: [...(blocks.end || [])] };
  }

  function cloneStrokes(strokes) {
    return strokes.map(cloneStroke);
  }

  function haversineMeters(a, b) {
    const lon1 = a[0] * Math.PI / 180;
    const lat1 = a[1] * Math.PI / 180;
    const lon2 = b[0] * Math.PI / 180;
    const lat2 = b[1] * Math.PI / 180;
    const dLat = lat2 - lat1;
    const dLon = lon2 - lon1;
    const sinLat = Math.sin(dLat / 2);
    const sinLon = Math.sin(dLon / 2);
    const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function geoDeltaMeters(origin, target) {
    const latRad = ((origin[1] + target[1]) * 0.5) * Math.PI / 180;
    const dx = (target[0] - origin[0]) * Math.PI / 180 * EARTH_RADIUS_M * Math.cos(latRad);
    const dy = (target[1] - origin[1]) * Math.PI / 180 * EARTH_RADIUS_M;
    return [dx, dy];
  }

  function computeMetersPerPixel(map, lngLat) {
    if (map && typeof map.project === 'function' && typeof map.unproject === 'function' && Array.isArray(lngLat)) {
      try {
        const p = map.project(lngLat);
        const q = map.unproject([p.x + 10, p.y]);
        const d = haversineMeters(lngLat, [q.lng, q.lat]);
        if (Number.isFinite(d) && d > 0) return d / 10;
      } catch (_) {
        // Fallback below
      }
    }
    const lat = Array.isArray(lngLat) && Number.isFinite(lngLat[1]) ? lngLat[1] : 0;
    const zoom = map && typeof map.getZoom === 'function' ? Number(map.getZoom()) : 12;
    const z = Number.isFinite(zoom) ? zoom : 12;
    const mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);
    return Number.isFinite(mpp) && mpp > 0 ? mpp : 1;
  }

  function createIdGenerator(prefix = 's') {
    let seq = 0;
    return {
      next() {
        seq += 1;
        return `${prefix}-${seq}`;
      },
      syncFromStrokes(strokes) {
        for (const s of strokes || []) {
          if (typeof s.id === 'string' && s.id.startsWith(prefix + '-')) {
            const n = Number(s.id.slice(prefix.length + 1));
            if (Number.isInteger(n) && n > seq) seq = n;
          }
        }
      }
    };
  }

  function createStroke(idGen, { colour, widthPx, metersPerPixel, geometry, kind = 'freehand' }) {
    const cleanGeom = (geometry || []).map(clonePoint);
    const id = typeof idGen === 'string' ? idGen : idGen.next();
    return {
      id,
      sourceId: id,
      endpointBlocks: { start: [], end: [] },
      colour: normalizeColour(colour),
      widthPx: clampWidthPx(widthPx),
      metersPerPixel: Number.isFinite(metersPerPixel) && metersPerPixel > 0 ? metersPerPixel : 1,
      kind,
      geometry: cleanGeom
    };
  }

  // Smooth curve through control points using centripetal Catmull-Rom spline in local projected coords.
  function sampleCatmullRom(points, segmentsPerSpan = 12) {
    if (!Array.isArray(points) || points.length <= 2) {
      return (points || []).map(clonePoint);
    }
    const n = points.length;
    const steps = Math.max(2, Math.floor(segmentsPerSpan));
    const result = [clonePoint(points[0])];

    function distAlpha(a, b) {
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return Math.pow(Math.max(d, 1e-9), 0.5);
    }

    function interp(p0, p1, p2, p3, t0, t1, t2, t3, t) {
      const a1x = (t1 - t) / (t1 - t0) * p0[0] + (t - t0) / (t1 - t0) * p1[0];
      const a1y = (t1 - t) / (t1 - t0) * p0[1] + (t - t0) / (t1 - t0) * p1[1];
      const a2x = (t2 - t) / (t2 - t1) * p1[0] + (t - t1) / (t2 - t1) * p2[0];
      const a2y = (t2 - t) / (t2 - t1) * p1[1] + (t - t1) / (t2 - t1) * p2[1];
      const a3x = (t3 - t) / (t3 - t2) * p2[0] + (t - t2) / (t3 - t2) * p3[0];
      const a3y = (t3 - t) / (t3 - t2) * p2[1] + (t - t2) / (t3 - t2) * p3[1];

      const b1x = (t2 - t) / (t2 - t0) * a1x + (t - t0) / (t2 - t0) * a2x;
      const b1y = (t2 - t) / (t2 - t0) * a1y + (t - t0) / (t2 - t0) * a2y;
      const b2x = (t3 - t) / (t3 - t1) * a2x + (t - t1) / (t3 - t1) * a3x;
      const b2y = (t3 - t) / (t3 - t1) * a2y + (t - t1) / (t3 - t1) * a3y;

      const cx = (t2 - t) / (t2 - t1) * b1x + (t - t1) / (t2 - t1) * b2x;
      const cy = (t2 - t) / (t2 - t1) * b1y + (t - t1) / (t2 - t1) * b2y;
      return [cx, cy];
    }

    for (let i = 0; i < n - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const p0 = i > 0 ? points[i - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
      const p3 = i + 2 < n ? points[i + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];

      const t0 = 0;
      const t1 = t0 + distAlpha(p0, p1);
      const t2 = t1 + distAlpha(p1, p2);
      const t3 = t2 + distAlpha(p2, p3);

      for (let s = 1; s <= steps; s++) {
        if (s === steps) {
          result.push(clonePoint(p2));
        } else {
          const t = t1 + (t2 - t1) * (s / steps);
          result.push(interp(p0, p1, p2, p3, t0, t1, t2, t3, t));
        }
      }
    }
    return result;
  }

  // Intersect ray/segment P(t) = P0 + t*(P1-P0) with circle (C, R). Returns [t0, t1] or null.
  function intersectLineCircle(p0, d, center, r) {
    const fx = p0[0] - center[0];
    const fy = p0[1] - center[1];
    const a = d[0] * d[0] + d[1] * d[1];
    const r2 = r * r;
    if (a < 1e-12) {
      return (fx * fx + fy * fy <= r2) ? [0, 1] : null;
    }
    const b = 2 * (fx * d[0] + fy * d[1]);
    const c = fx * fx + fy * fy - r2;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(Math.max(0, disc));
    const t0 = (-b - sqrtDisc) / (2 * a);
    const t1 = (-b + sqrtDisc) / (2 * a);
    return [t0, t1];
  }

  // Intersect segment P(t) = P0 + t*d with capsule defined by segment A->B and radius R.
  // Because a capsule is convex, the intersection with a line is a single interval [tIn, tOut] or null.
  function intersectSegmentCapsule(p0, p1, a, b, r) {
    const d = [p1[0] - p0[0], p1[1] - p0[1]];
    let tMin = Infinity;
    let tMax = -Infinity;

    function mergeInterval(iv) {
      if (!iv) return;
      if (iv[0] < tMin) tMin = iv[0];
      if (iv[1] > tMax) tMax = iv[1];
    }

    mergeInterval(intersectLineCircle(p0, d, a, r));

    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abLen = Math.hypot(abx, aby);
    if (abLen > 1e-9) {
      mergeInterval(intersectLineCircle(p0, d, b, r));

      // Oriented rectangle: 0 <= (P(t)-A)·u <= abLen AND -r <= (P(t)-A)·n <= r
      const ux = abx / abLen;
      const uy = aby / abLen;
      const nx = -uy;
      const ny = ux;

      const s0 = (p0[0] - a[0]) * ux + (p0[1] - a[1]) * uy;
      const sd = d[0] * ux + d[1] * uy;
      const w0 = (p0[0] - a[0]) * nx + (p0[1] - a[1]) * ny;
      const wd = d[0] * nx + d[1] * ny;

      let rectMin = -Infinity;
      let rectMax = Infinity;
      let valid = true;

      function clipBand(v0, vd, lo, hi) {
        if (Math.abs(vd) < 1e-12) {
          if (v0 < lo || v0 > hi) valid = false;
          return;
        }
        let i0 = (lo - v0) / vd;
        let i1 = (hi - v0) / vd;
        if (i0 > i1) { const tmp = i0; i0 = i1; i1 = tmp; }
        if (i0 > rectMin) rectMin = i0;
        if (i1 < rectMax) rectMax = i1;
        if (rectMin > rectMax) valid = false;
      }

      clipBand(s0, sd, 0, abLen);
      if (valid) clipBand(w0, wd, -r, r);
      if (valid) mergeInterval([rectMin, rectMax]);
    }

    if (tMin > tMax) return null;
    const clampedIn = Math.max(0, tMin);
    const clampedOut = Math.min(1, tMax);
    if (clampedIn > clampedOut) return null;
    // Ignore grazing single-point touch at boundary with zero length unless whole segment is inside
    if (clampedOut - clampedIn < 1e-9 && !(tMin <= 0 && tMax >= 1)) return null;
    return [clampedIn, clampedOut];
  }

  function screenPolylineLength(pts) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    return len;
  }

  // Partially erase strokes against screen-space capsule A->B with eraserRadiusPx.
  // Unchanged strokes are returned by exact reference to avoid coordinate drift.
  function eraseStrokesWithCapsule(strokes, map, screenA, screenB, eraserRadiusPx, idGen, minFragmentPx = MIN_FRAGMENT_PX) {
    const nextStrokes = [];
    let changed = false;
    // A newly cut endpoint must not snap back to any pre-existing stroke across
    // the erased gap. Stable source ids survive later splits/Undo. Strokes drawn
    // after this cut are absent from the block list and can explicitly bridge it.
    const cutBlocks = [...new Set(strokes.map(s => s.sourceId || s.id))];

    for (const stroke of strokes) {
      const geom = stroke.geometry;
      if (!geom || geom.length < 2) {
        changed = true;
        continue;
      }
      const projected = geom.map(pt => {
        const q = map.project(pt);
        return [q.x, q.y];
      });
      const rEff = eraserRadiusPx + stroke.widthPx * 0.5;

      let strokeHit = false;
      const segKeep = [];

      for (let i = 0; i < projected.length - 1; i++) {
        const p0 = projected[i];
        const p1 = projected[i + 1];
        const hit = intersectSegmentCapsule(p0, p1, screenA, screenB, rEff);
        if (!hit) {
          segKeep.push([[0, 1]]);
          continue;
        }
        strokeHit = true;
        const [tIn, tOut] = hit;
        const keeps = [];
        if (tIn > 1e-6) keeps.push([0, tIn]);
        if (tOut < 1 - 1e-6) keeps.push([tOut, 1]);
        segKeep.push(keeps);
      }

      if (!strokeHit) {
        nextStrokes.push(stroke);
        continue;
      }

      changed = true;
      const fragments = [];
      let curGeo = [];
      let curScr = [];
      let curStartPosition = 0;
      let curEndPosition = 0;

      function pushVertex(geoPt, scrPt) {
        if (curScr.length > 0) {
          const prev = curScr[curScr.length - 1];
          if (Math.hypot(scrPt[0] - prev[0], scrPt[1] - prev[1]) < 1e-6) return;
        }
        curGeo.push(geoPt);
        curScr.push(scrPt);
      }

      function flushFragment() {
        if (curGeo.length >= 2 && screenPolylineLength(curScr) >= minFragmentPx) {
          const inherited = stroke.endpointBlocks || {};
          fragments.push({
            geometry: curGeo,
            endpointBlocks: {
              start: [...(curStartPosition === 0 ? inherited.start || [] : cutBlocks)],
              end: [...(curEndPosition === geom.length - 1 ? inherited.end || [] : cutBlocks)]
            }
          });
        }
        curGeo = [];
        curScr = [];
      }

      function pointAt(segIdx, t) {
        if (t <= 1e-9) {
          return { geo: clonePoint(geom[segIdx]), scr: projected[segIdx] };
        }
        if (t >= 1 - 1e-9) {
          return { geo: clonePoint(geom[segIdx + 1]), scr: projected[segIdx + 1] };
        }
        const p0 = projected[segIdx];
        const p1 = projected[segIdx + 1];
        const sx = p0[0] + (p1[0] - p0[0]) * t;
        const sy = p0[1] + (p1[1] - p0[1]) * t;
        const ll = map.unproject([sx, sy]);
        return { geo: [ll.lng, ll.lat], scr: [sx, sy] };
      }

      for (let i = 0; i < segKeep.length; i++) {
        const keeps = segKeep[i];
        if (keeps.length === 0) {
          flushFragment();
          continue;
        }
        for (let k = 0; k < keeps.length; k++) {
          const [t0, t1] = keeps[k];
          if (t0 > 1e-6) {
            flushFragment();
          }
          const a = pointAt(i, t0);
          const b = pointAt(i, t1);
          if (!curGeo.length) curStartPosition = i + t0;
          curEndPosition = i + t1;
          pushVertex(a.geo, a.scr);
          pushVertex(b.geo, b.scr);
          if (t1 < 1 - 1e-6) {
            flushFragment();
          }
        }
      }
      flushFragment();

      for (const fragment of fragments) {
        nextStrokes.push({
          id: idGen.next(),
          sourceId: stroke.sourceId || stroke.id,
          endpointBlocks: fragment.endpointBlocks,
          colour: stroke.colour,
          widthPx: stroke.widthPx,
          metersPerPixel: stroke.metersPerPixel,
          kind: stroke.kind || 'freehand',
          geometry: fragment.geometry
        });
      }
    }

    return { strokes: nextStrokes, changed };
  }

  function endpointPoint(stroke, end) {
    return end === 'start' ? stroke.geometry[0] : stroke.geometry[stroke.geometry.length - 1];
  }

  // Unit tangent vector in local meters at stroke endpoint.
  // direction === 'out': pointing outward beyond the endpoint.
  // direction === 'in': pointing inward into the stroke from the endpoint.
  function endpointTangent(stroke, end, direction) {
    const g = stroke.geometry;
    if (!g || g.length < 2) return null;
    const mpp = stroke.metersPerPixel > 0 ? stroke.metersPerPixel : 1;
    const widthM = stroke.widthPx * mpp;
    const targetDist = Math.max(widthM * 2, 12 * mpp);

    const endPt = end === 'start' ? g[0] : g[g.length - 1];
    let accum = 0;
    let refPt = end === 'start' ? g[g.length - 1] : g[0];

    if (end === 'start') {
      for (let i = 0; i < g.length - 1; i++) {
        const segLen = haversineMeters(g[i], g[i + 1]);
        if (accum + segLen >= targetDist && segLen > 1e-9) {
          const frac = (targetDist - accum) / segLen;
          refPt = [
            g[i][0] + (g[i + 1][0] - g[i][0]) * frac,
            g[i][1] + (g[i + 1][1] - g[i][1]) * frac
          ];
          break;
        }
        accum += segLen;
      }
    } else {
      for (let i = g.length - 1; i > 0; i--) {
        const segLen = haversineMeters(g[i], g[i - 1]);
        if (accum + segLen >= targetDist && segLen > 1e-9) {
          const frac = (targetDist - accum) / segLen;
          refPt = [
            g[i][0] + (g[i - 1][0] - g[i][0]) * frac,
            g[i][1] + (g[i - 1][1] - g[i][1]) * frac
          ];
          break;
        }
        accum += segLen;
      }
    }

    const [dx, dy] = direction === 'out'
      ? geoDeltaMeters(refPt, endPt)
      : geoDeltaMeters(endPt, refPt);
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return null;
    return [dx / len, dy / len];
  }

  function angleBetweenDeg(u, v) {
    if (!u || !v) return 180;
    const dot = Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]));
    return Math.acos(dot) * 180 / Math.PI;
  }

  // Zoom-independent endpoint-connected same-colour single-path trace.
  function findConnectedSameColourPath(strokes, seedId, options = {}) {
    const alpha = Number.isFinite(options.alpha) ? options.alpha : DEFAULT_PATH_ALPHA;
    const maxTurnDeg = Number.isFinite(options.maxTurnDeg) ? options.maxTurnDeg : DEFAULT_MAX_TURN_DEG;

    const byId = new Map();
    for (const s of strokes || []) {
      if (s && s.id && s.geometry && s.geometry.length >= 2) byId.set(s.id, s);
    }
    const seed = byId.get(seedId);
    if (!seed) return [];

    const targetColour = normalizeColour(seed.colour);
    const visited = new Set([seed.id]);
    const path = [seed.id];

    function pickNext(currentStroke, exitEnd) {
      const exitPt = endpointPoint(currentStroke, exitEnd);
      const outTan = endpointTangent(currentStroke, exitEnd, 'out');
      if (!outTan) return null;
      const w1 = currentStroke.widthPx * currentStroke.metersPerPixel;

      let best = null;
      for (const cand of strokes) {
        if (!cand || visited.has(cand.id) || !cand.geometry || cand.geometry.length < 2) continue;
        if (normalizeColour(cand.colour) !== targetColour) continue;

        const w2 = cand.widthPx * cand.metersPerPixel;
        const maxMpp = Math.max(currentStroke.metersPerPixel, cand.metersPerPixel);
        const thresholdM = (w1 + w2) * 0.5 + alpha * maxMpp;

        for (const enterEnd of ['start', 'end']) {
          const exitBlocks = currentStroke.endpointBlocks && currentStroke.endpointBlocks[exitEnd];
          const enterBlocks = cand.endpointBlocks && cand.endpointBlocks[enterEnd];
          if ((exitBlocks && exitBlocks.includes(cand.sourceId || cand.id)) ||
              (enterBlocks && enterBlocks.includes(currentStroke.sourceId || currentStroke.id))) continue;
          const enterPt = endpointPoint(cand, enterEnd);
          const distM = haversineMeters(exitPt, enterPt);
          if (distM > thresholdM) continue;

          const inTan = endpointTangent(cand, enterEnd, 'in');
          const turnDeg = angleBetweenDeg(outTan, inTan);
          if (turnDeg > maxTurnDeg + 1e-9) continue;

          const nextExitEnd = enterEnd === 'start' ? 'end' : 'start';
          const candidate = { stroke: cand, nextExitEnd, turnDeg, distM, id: cand.id };
          if (!best) {
            best = candidate;
          } else {
            const angleDiff = candidate.turnDeg - best.turnDeg;
            if (angleDiff < -1e-6) {
              best = candidate;
            } else if (Math.abs(angleDiff) <= 1e-6) {
              const distDiff = candidate.distM - best.distM;
              if (distDiff < -1e-6) {
                best = candidate;
              } else if (Math.abs(distDiff) <= 1e-6 && candidate.id.localeCompare(best.id) < 0) {
                best = candidate;
              }
            }
          }
        }
      }
      return best;
    }

    function traceDirection(startEnd) {
      let cur = seed;
      let curEnd = startEnd;
      const collected = [];
      while (true) {
        const next = pickNext(cur, curEnd);
        if (!next) break;
        visited.add(next.stroke.id);
        collected.push(next.stroke.id);
        cur = next.stroke;
        curEnd = next.nextExitEnd;
      }
      return collected;
    }

    const forward = traceDirection('end');
    const backward = traceDirection('start');
    return [...backward.reverse(), ...path, ...forward];
  }

  // Hit-test nearest stroke in screen space for clicking (same-colour path selection).
  function pickStrokeAtScreenPoint(strokes, map, screenPt, extraTolerancePx = 6) {
    let best = null;
    for (const stroke of strokes || []) {
      const geom = stroke.geometry;
      if (!geom || geom.length < 2) continue;
      const tol = stroke.widthPx * 0.5 + extraTolerancePx;
      let minDist = Infinity;
      for (let i = 0; i < geom.length - 1; i++) {
        const a = map.project(geom[i]);
        const b = map.project(geom[i + 1]);
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        let t = 0;
        if (len2 > 1e-9) {
          t = ((screenPt[0] - a.x) * vx + (screenPt[1] - a.y) * vy) / len2;
          t = Math.max(0, Math.min(1, t));
        }
        const cx = a.x + vx * t;
        const cy = a.y + vy * t;
        const d = Math.hypot(screenPt[0] - cx, screenPt[1] - cy);
        if (d < minDist) minDist = d;
      }
      if (minDist <= tol) {
        if (!best || minDist < best.dist - 1e-6 || (Math.abs(minDist - best.dist) <= 1e-6 && stroke.id.localeCompare(best.stroke.id) < 0)) {
          best = { stroke, dist: minDist };
        }
      }
    }
    return best ? best.stroke : null;
  }

  function buildMultiGeometry(map, geoPts, mode) {
    if (mode !== 'curve' || geoPts.length <= 2) {
      return geoPts.map(clonePoint);
    }
    const screenPts = geoPts.map(p => {
      const q = map.project(p);
      return [q.x, q.y];
    });
    const sampledScreen = sampleCatmullRom(screenPts, 12);
    return sampledScreen.map(pt => {
      const ll = map.unproject(pt);
      return [ll.lng, ll.lat];
    });
  }

  const api = {
    buildMultiGeometry,
    DEFAULT_COLOUR,
    DEFAULT_WIDTH_PX,
    MIN_WIDTH_PX,
    MAX_WIDTH_PX,
    MIN_FRAGMENT_PX,
    DEFAULT_PATH_ALPHA,
    DEFAULT_MAX_TURN_DEG,
    normalizeColour,
    clampWidthPx,
    clonePoint,
    cloneStroke,
    cloneStrokes,
    haversineMeters,
    geoDeltaMeters,
    computeMetersPerPixel,
    createIdGenerator,
    createStroke,
    sampleCatmullRom,
    intersectSegmentCapsule,
    eraseStrokesWithCapsule,
    findConnectedSameColourPath,
    pickStrokeAtScreenPoint
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.geometry = api;
  }
})();
