(() => {
  'use strict';

  const EARTH_RADIUS_M = 6371008.8;
  const CLOSED_LOOP_MIN_M = 10;
  const MIN_PATH_LENGTH_M = 10;
  const SAMPLE_STEP_M = 15;
  const MAX_SAMPLE_POINTS = 1000;
  const MAX_REFINE_ROUNDS = 12;
  const MAX_PIS = 48;
  const MAX_RELAX_PASSES = 16;
  const MAX_PREVIEW_GEOM_RETRIES = 2;
  const MAX_PREVIEW_REFINE_ROUNDS = 6;
  const PREVIEW_TIMEOUT_MS = 8000;
  const FLAT_CROSSING_CODE_THRESHOLD = 0.5;

  const TRACK_KINDS = {
    regular: {
      id: 'regular',
      label: '通常鉄道',
      hsr: false,
      tram: false,
      busway: false,
      street: false,
      allowSingle: true,
      defaultSingle: false,
      minRadiusM: 25,
      vCapKmh: 160,
      designSpeeds: [60, 80, 100, 120, 160],
      defaultDesign: 160,
      tolM: 20
    },
    tram: {
      id: 'tram',
      label: '軌道鉄道',
      hsr: false,
      tram: true,
      busway: false,
      street: false,
      allowSingle: true,
      defaultSingle: false,
      minRadiusM: 18,
      vCapKmh: 75,
      designSpeeds: [30, 40, 50, 60, 75],
      defaultDesign: 75,
      tolM: 12
    },
    hsr: {
      id: 'hsr',
      label: '高速鉄道',
      hsr: true,
      tram: false,
      busway: false,
      street: false,
      allowSingle: false,
      defaultSingle: false,
      minRadiusM: 50,
      vCapKmh: 320,
      designSpeeds: [160, 200, 250, 320],
      defaultDesign: 320,
      tolM: 35
    },
    busway: {
      id: 'busway',
      label: 'BRT',
      hsr: false,
      tram: false,
      busway: true,
      street: false,
      allowSingle: false,
      defaultSingle: false,
      minRadiusM: 12,
      vCapKmh: 60,
      designSpeeds: [30, 40, 50, 60],
      defaultDesign: 60,
      tolM: 12
    }
  };

  const TRACK_KIND_ORDER = ['regular', 'tram', 'hsr', 'busway'];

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

  function getTrackKindSpec(kind) {
    return TRACK_KINDS[kind] || TRACK_KINDS.regular;
  }

  function normalizePlanConfig(config = {}) {
    const spec = getTrackKindSpec(config.kind);
    const reqDesign = Number(config.design);
    const design = spec.designSpeeds.includes(reqDesign) ? reqDesign : spec.defaultDesign;
    const single = spec.allowSingle ? !!config.single : false;
    const ramp = config.ramp !== undefined ? !!config.ramp : true;
    const eraseOriginal = !!config.eraseOriginal;
    return {
      kind: spec.id,
      single,
      design,
      ramp,
      eraseOriginal
    };
  }

  function designRadiusMeters(kmh) {
    const v = Number(kmh);
    if (!Number.isFinite(v) || v <= 0) return 25;
    const mps = v / 3.6;
    return Math.ceil((mps * mps) / 1.1);
  }

  function normalizeXY(v) {
    if (Array.isArray(v) && v.length >= 2 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1]))) {
      return [Number(v[0]), Number(v[1])];
    }
    if (v && typeof v === 'object' && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))) {
      return [Number(v.x), Number(v.y)];
    }
    return null;
  }

  function normalizeLngLat(v) {
    if (Array.isArray(v) && v.length >= 2 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1]))) {
      return [Number(v[0]), Number(v[1])];
    }
    if (v && typeof v === 'object') {
      const lng = v.lng !== undefined ? Number(v.lng) : Number(v.lon);
      const lat = Number(v.lat);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return [lng, lat];
      }
    }
    return null;
  }

  function computeGeoOrigin(geoPts) {
    if (!geoPts || !geoPts.length) return [0, 0];
    let sumLng = 0;
    let sumLat = 0;
    for (const p of geoPts) {
      sumLng += p[0];
      sumLat += p[1];
    }
    return [sumLng / geoPts.length, sumLat / geoPts.length];
  }

  function geoToLocalM(pt, origin) {
    const latRad = origin[1] * Math.PI / 180;
    const x = (pt[0] - origin[0]) * Math.PI / 180 * EARTH_RADIUS_M * Math.cos(latRad);
    const y = (pt[1] - origin[1]) * Math.PI / 180 * EARTH_RADIUS_M;
    return [x, y];
  }

  function localMToGeo(pt, origin) {
    const latRad = origin[1] * Math.PI / 180;
    const cosLat = Math.max(1e-6, Math.cos(latRad));
    const lng = origin[0] + (pt[0] / (EARTH_RADIUS_M * cosLat)) * 180 / Math.PI;
    const lat = origin[1] + (pt[1] / EARTH_RADIUS_M) * 180 / Math.PI;
    return [lng, lat];
  }

  // Assemble ordered strokes from findConnectedSameColourPath into a single oriented [lng, lat][] path.
  function assembleOrderedPath(strokes, orderedIds) {
    const byId = new Map();
    for (const s of strokes || []) {
      if (s && s.id && Array.isArray(s.geometry) && s.geometry.length >= 2) {
        byId.set(s.id, s);
      }
    }
    const list = [];
    for (const id of orderedIds || []) {
      const s = byId.get(id);
      if (s) list.push(s);
    }
    if (!list.length) {
      return {
        strokeIds: [],
        points: [],
        sourcePoints: [],
        joinAdjustments: [],
        totalLengthM: 0,
        startEndDistM: 0,
        isClosedLoop: false,
        isTooShort: true
      };
    }

    const oriented = [];
    if (list.length === 1) {
      oriented.push(list[0].geometry.map(p => [Number(p[0]), Number(p[1])]));
    } else {
      const g0 = list[0].geometry;
      const g1 = list[1].geometry;
      const g0s = g0[0];
      const g0e = g0[g0.length - 1];
      const g1s = g1[0];
      const g1e = g1[g1.length - 1];
      const combos = [
        { rev0: false, rev1: false, d: haversineMeters(g0e, g1s) },
        { rev0: false, rev1: true, d: haversineMeters(g0e, g1e) },
        { rev0: true, rev1: false, d: haversineMeters(g0s, g1s) },
        { rev0: true, rev1: true, d: haversineMeters(g0s, g1e) }
      ];
      combos.sort((a, b) => a.d - b.d);
      const best = combos[0];
      const p0 = g0.map(p => [Number(p[0]), Number(p[1])]);
      const p1 = g1.map(p => [Number(p[0]), Number(p[1])]);
      oriented.push(best.rev0 ? p0.reverse() : p0);
      oriented.push(best.rev1 ? p1.reverse() : p1);

      for (let i = 2; i < list.length; i++) {
        const prevEnd = oriented[oriented.length - 1][oriented[oriented.length - 1].length - 1];
        const gi = list[i].geometry.map(p => [Number(p[0]), Number(p[1])]);
        const dStart = haversineMeters(prevEnd, gi[0]);
        const dEnd = haversineMeters(prevEnd, gi[gi.length - 1]);
        oriented.push(dEnd < dStart ? gi.reverse() : gi);
      }
    }

    function flatten(segments) {
      const points = [];
      for (const seg of segments) {
        for (const pt of seg) {
          if (!points.length || haversineMeters(points[points.length - 1], pt) >= 0.5) {
            points.push(pt.slice());
          }
        }
      }
      const exactEnd = segments[segments.length - 1].at(-1);
      if (points.length >= 2) points[points.length - 1] = exactEnd.slice();
      else if (points.length === 1 && haversineMeters(points[0], exactEnd) > 1e-6) points.push(exactEnd.slice());
      return points;
    }

    const sourcePoints = flatten(oriented);
    const joinAdjustments = [];
    // These neighbours have already passed the endpoint distance/direction and
    // erase-boundary checks in findConnectedSameColourPath. Joining their two
    // distinct endpoints literally can create a short backward connector.
    // Move only their end caps to one midpoint; keep the original strokes intact.
    for (let i = 1; i < oriented.length; i++) {
      const left = oriented[i - 1], right = oriented[i];
      const a = left.at(-1), b = right[0];
      const gapM = haversineMeters(a, b);
      if (gapM < 0.5) continue;
      const deltaLng = ((b[0] - a[0] + 540) % 360) - 180;
      const midpoint = [((a[0] + deltaLng * 0.5 + 540) % 360) - 180, (a[1] + b[1]) * 0.5];
      left.pop();
      let rightStart = 1;
      let removed = 2;
      // Dense freehand samples inside the gap-sized end cap would otherwise
      // recreate the same hook around the midpoint. Preserve each segment's
      // far end (including an earlier join) and all geometry outside that cap.
      while (left.length > 1 && haversineMeters(left.at(-1), midpoint) < gapM) { left.pop(); removed++; }
      while (rightStart < right.length - 1 && haversineMeters(right[rightStart], midpoint) < gapM) { rightStart++; removed++; }
      left.push(midpoint.slice());
      right.splice(0, rightStart, midpoint.slice());
      joinAdjustments.push({ between: [list[i - 1].id, list[i].id], endpoints: [a.slice(), b.slice()], midpoint, gapM, removed });
    }
    const points = flatten(oriented);

    let totalLengthM = 0;
    for (let i = 1; i < points.length; i++) {
      totalLengthM += haversineMeters(points[i - 1], points[i]);
    }
    const startEndDistM = points.length >= 2
      ? haversineMeters(points[0], points[points.length - 1])
      : 0;
    const isClosedLoop = points.length >= 3 && totalLengthM >= CLOSED_LOOP_MIN_M && startEndDistM < CLOSED_LOOP_MIN_M;
    const isTooShort = points.length < 2 || totalLengthM < MIN_PATH_LENGTH_M;

    return {
      strokeIds: list.map(s => s.id),
      points,
      sourcePoints,
      joinAdjustments,
      totalLengthM,
      startEndDistM,
      isClosedLoop,
      isTooShort
    };
  }

  function polylineLengthM(ptsM) {
    let total = 0;
    for (let i = 1; i < ptsM.length; i++) {
      total += Math.hypot(ptsM[i][0] - ptsM[i - 1][0], ptsM[i][1] - ptsM[i - 1][1]);
    }
    return total;
  }

  function resamplePolylineM(ptsM, stepM = SAMPLE_STEP_M, maxPts = MAX_SAMPLE_POINTS) {
    if (!ptsM || ptsM.length <= 2) return (ptsM || []).map(p => [p[0], p[1]]);
    const totalLen = polylineLengthM(ptsM);
    if (totalLen < 1e-6) return [[ptsM[0][0], ptsM[0][1]]];
    const effStep = Math.max(stepM, totalLen / Math.max(1, maxPts - 1));
    const out = [[ptsM[0][0], ptsM[0][1]]];
    let carry = 0;
    for (let i = 1; i < ptsM.length; i++) {
      const a = ptsM[i - 1];
      const b = ptsM[i];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1e-9) continue;
      let dist = effStep - carry;
      while (dist <= segLen && out.length < maxPts - 1) {
        const t = dist / segLen;
        out.push([a[0] + dx * t, a[1] + dy * t]);
        dist += effStep;
      }
      carry = segLen - (dist - effStep);
    }
    const last = ptsM[ptsM.length - 1];
    const tail = out[out.length - 1];
    if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > 1e-6) {
      out.push([last[0], last[1]]);
    }
    return out;
  }

  function pointToSegmentDistSq(p, a, b) {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-12) {
      const dx = p[0] - a[0];
      const dy = p[1] - a[1];
      return dx * dx + dy * dy;
    }
    let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = a[0] + vx * t;
    const cy = a[1] + vy * t;
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    return dx * dx + dy * dy;
  }

  function pointToPolylineDistM(p, polyM) {
    if (!polyM || !polyM.length) return Infinity;
    if (polyM.length === 1) return Math.hypot(p[0] - polyM[0][0], p[1] - polyM[0][1]);
    let bestSq = Infinity;
    for (let i = 0; i < polyM.length - 1; i++) {
      const d2 = pointToSegmentDistSq(p, polyM[i], polyM[i + 1]);
      if (d2 < bestSq) bestSq = d2;
    }
    return Math.sqrt(bestSq);
  }

  function rdpSimplifyIndices(ptsM, epsilonM) {
    if (!ptsM || ptsM.length <= 2) {
      return ptsM && ptsM.length === 2 ? [0, 1] : [0];
    }
    const keep = new Uint8Array(ptsM.length);
    keep[0] = 1;
    keep[ptsM.length - 1] = 1;
    const epsSq = epsilonM * epsilonM;
    const stack = [[0, ptsM.length - 1]];

    while (stack.length) {
      const [start, end] = stack.pop();
      if (end - start <= 1) continue;
      const a = ptsM[start];
      const b = ptsM[end];
      let maxSq = -1;
      let maxIdx = -1;
      for (let i = start + 1; i < end; i++) {
        const d2 = pointToSegmentDistSq(ptsM[i], a, b);
        if (d2 > maxSq) {
          maxSq = d2;
          maxIdx = i;
        }
      }
      if (maxSq > epsSq && maxIdx !== -1) {
        keep[maxIdx] = 1;
        stack.push([start, maxIdx], [maxIdx, end]);
      }
    }

    const indices = [];
    for (let i = 0; i < keep.length; i++) {
      if (keep[i]) indices.push(i);
    }
    return indices;
  }

  // Lightweight circular-arc evaluator for a sequence of PI control points in ground metres.
  function evaluatePiPolylineM(ctrlPtsM, minRadiusM, designRadiusM) {
    if (!ctrlPtsM || ctrlPtsM.length <= 2) {
      return {
        polylineM: (ctrlPtsM || []).map(p => [p[0], p[1]]),
        violations: []
      };
    }

    const n = ctrlPtsM.length;
    const legs = [];
    for (let i = 0; i < n - 1; i++) {
      const dx = ctrlPtsM[i + 1][0] - ctrlPtsM[i][0];
      const dy = ctrlPtsM[i + 1][1] - ctrlPtsM[i][1];
      const len = Math.hypot(dx, dy);
      legs.push({
        dx,
        dy,
        len,
        ux: len > 1e-9 ? dx / len : 0,
        uy: len > 1e-9 ? dy / len : 0
      });
    }

    const out = [[ctrlPtsM[0][0], ctrlPtsM[0][1]]];
    const violations = [];
    const effDesignR = Math.max(minRadiusM, designRadiusM);

    for (let i = 1; i < n - 1; i++) {
      const inLeg = legs[i - 1];
      const outLeg = legs[i];
      const pi = ctrlPtsM[i];
      if (inLeg.len < 1e-6 || outLeg.len < 1e-6) {
        violations.push({ index: i, radiusM: 0, requiredMinR: minRadiusM });
        continue;
      }

      const dot = Math.max(-1, Math.min(1, inLeg.ux * outLeg.ux + inLeg.uy * outLeg.uy));
      const theta = Math.acos(dot);
      if (theta < 1e-3) {
        out.push([pi[0], pi[1]]);
        continue;
      }
      if (theta > Math.PI - 0.05) {
        violations.push({ index: i, radiusM: 0, requiredMinR: minRadiusM });
        out.push([pi[0], pi[1]]);
        continue;
      }

      const tanHalf = Math.tan(theta * 0.5);
      const tAvail = 0.48 * Math.min(inLeg.len, outLeg.len);
      const rMaxAvail = tAvail / Math.max(tanHalf, 1e-6);
      const radius = Math.min(effDesignR, rMaxAvail);
      if (rMaxAvail < minRadiusM) {
        violations.push({ index: i, radiusM: rMaxAvail, requiredMinR: minRadiusM });
      }
      const t = Math.min(tAvail, radius * tanHalf);
      const tin = [pi[0] - inLeg.ux * t, pi[1] - inLeg.uy * t];
      const tout = [pi[0] + outLeg.ux * t, pi[1] + outLeg.uy * t];

      // Determine turn sign (cross product > 0 => left turn, < 0 => right turn)
      const cross = inLeg.ux * outLeg.uy - inLeg.uy * outLeg.ux;
      const sign = cross >= 0 ? 1 : -1;
      // Normal pointing toward circle center from tin
      const nx = -inLeg.uy * sign;
      const ny = inLeg.ux * sign;
      const cx = tin[0] + nx * radius;
      const cy = tin[1] + ny * radius;
      const startAngle = Math.atan2(tin[1] - cy, tin[0] - cx);
      const sweep = theta * sign;
      const steps = Math.max(4, Math.min(16, Math.ceil((radius * theta) / 15)));

      for (let s = 0; s <= steps; s++) {
        const ang = startAngle + sweep * (s / steps);
        out.push([cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius]);
      }
      // Ensure exact tout
      out[out.length - 1] = tout;
    }

    out.push([ctrlPtsM[n - 1][0], ctrlPtsM[n - 1][1]]);
    return { polylineM: out, violations };
  }

  function measureBidirectionalErrorM(origGeo, approxGeo) {
    if (!origGeo || origGeo.length < 2 || !approxGeo || approxGeo.length < 2) {
      return {
        maxErrorM: Infinity,
        forwardMaxM: Infinity,
        reverseMaxM: Infinity,
        worstPointGeo: origGeo && origGeo[0] ? origGeo[0] : null,
        worstSide: 'orig'
      };
    }
    const origin = computeGeoOrigin(origGeo);
    const origM = origGeo.map(p => geoToLocalM(p, origin));
    const approxM = approxGeo.map(p => geoToLocalM(p, origin));
    return measureBidirectionalErrorLocalM(origM, approxM, origin);
  }

  function measureBidirectionalErrorLocalM(origM, approxM, origin) {
    const origSamples = resamplePolylineM(origM, SAMPLE_STEP_M, MAX_SAMPLE_POINTS);
    const approxSamples = resamplePolylineM(approxM, SAMPLE_STEP_M, MAX_SAMPLE_POINTS);

    let forwardMaxM = 0;
    let forwardWorstM = origSamples[0];
    for (const p of origSamples) {
      const d = pointToPolylineDistM(p, approxM);
      if (d > forwardMaxM) {
        forwardMaxM = d;
        forwardWorstM = p;
      }
    }

    let reverseMaxM = 0;
    let reverseWorstM = approxSamples[0];
    for (const p of approxSamples) {
      const d = pointToPolylineDistM(p, origM);
      if (d > reverseMaxM) {
        reverseMaxM = d;
        reverseWorstM = p;
      }
    }

    const isReverseWorst = reverseMaxM > forwardMaxM;
    const maxErrorM = isReverseWorst ? reverseMaxM : forwardMaxM;
    const worstLocal = isReverseWorst ? reverseWorstM : forwardWorstM;
    return {
      maxErrorM,
      forwardMaxM,
      reverseMaxM,
      worstPointGeo: origin && worstLocal ? localMToGeo(worstLocal, origin) : null,
      worstSide: isReverseWorst ? 'approx' : 'orig'
    };
  }

  function relaxMinRadiusIndices(origM, indices, minRadiusM, designRadiusM) {
    let cur = indices.slice();
    let passes = 0;
    while (passes < MAX_RELAX_PASSES && cur.length > 2) {
      const ctrlM = cur.map(idx => origM[idx]);
      const ev = evaluatePiPolylineM(ctrlM, minRadiusM, designRadiusM);
      if (!ev.violations.length) break;
      ev.violations.sort((a, b) => a.radiusM - b.radiusM);
      const dropPos = ev.violations[0].index;
      if (dropPos <= 0 || dropPos >= cur.length - 1) break;
      cur.splice(dropPos, 1);
      passes += 1;
    }
    return { indices: cur, passes };
  }

  function pickFarthestOriginalIndex(origM, indices, targetPolyM, minSpacingM = 1) {
    const used = new Set(indices);
    let bestIdx = -1;
    let bestDist = -1;
    for (let i = 1; i < origM.length - 1; i++) {
      if (used.has(i)) continue;
      // Avoid zero-leg insertions right on top of an existing control point
      let tooClose = false;
      for (const ci of indices) {
        const dCtrl = Math.hypot(origM[i][0] - origM[ci][0], origM[i][1] - origM[ci][1]);
        if (dCtrl < minSpacingM) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const d = pointToPolylineDistM(origM[i], targetPolyM);
      if (d > bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return { index: bestIdx, distM: bestDist };
  }

  function approximatePathToControlPoints(geoPts, config = {}) {
    const norm = normalizePlanConfig(config);
    const spec = getTrackKindSpec(norm.kind);
    const tolM = spec.tolM;
    const minRadiusM = spec.minRadiusM;
    const designR = designRadiusMeters(norm.design);

    if (!geoPts || geoPts.length < 2) {
      return {
        controlIndices: [],
        controlGeoPts: [],
        approxGeoPts: [],
        maxErrorM: Infinity,
        rounds: 0,
        relaxedPasses: 0,
        converged: false,
        tolM
      };
    }

    const origin = computeGeoOrigin(geoPts);
    const origM = geoPts.map(p => geoToLocalM(p, origin));

    // Initial RDP simplification with 0.6 * tolM; widen epsilon if exceeding MAX_PIS
    let eps = 0.6 * tolM;
    let indices = rdpSimplifyIndices(origM, eps);
    let widenTries = 0;
    while (indices.length - 2 > MAX_PIS && widenTries < 12) {
      eps *= 1.5;
      indices = rdpSimplifyIndices(origM, eps);
      widenTries += 1;
    }
    // Hard cap fallback
    if (indices.length - 2 > MAX_PIS) {
      const capped = [indices[0]];
      const step = (indices.length - 1) / (MAX_PIS + 1);
      for (let k = 1; k <= MAX_PIS; k++) {
        capped.push(indices[Math.round(k * step)]);
      }
      capped.push(indices[indices.length - 1]);
      indices = [...new Set(capped)].sort((a, b) => a - b);
    }

    const initialRelax = relaxMinRadiusIndices(origM, indices, minRadiusM, designR);
    indices = initialRelax.indices;
    let totalRelaxed = initialRelax.passes;

    let ev = evaluatePiPolylineM(indices.map(i => origM[i]), minRadiusM, designR);
    let err = measureBidirectionalErrorLocalM(origM, ev.polylineM, origin);
    let rounds = 0;

    while (
      rounds < MAX_REFINE_ROUNDS &&
      (indices.length - 2) < MAX_PIS &&
      err.maxErrorM > tolM
    ) {
      const pick = pickFarthestOriginalIndex(origM, indices, ev.polylineM, Math.max(5, minRadiusM * 0.25));
      if (pick.index === -1 || pick.distM <= tolM * 0.25) break;

      const candidate = [...indices, pick.index].sort((a, b) => a - b);
      const relaxed = relaxMinRadiusIndices(origM, candidate, minRadiusM, designR);
      totalRelaxed += relaxed.passes;

      // Stop if relaxation dropped the exact point we just tried to insert (no progress)
      if (relaxed.indices.length === indices.length && relaxed.indices.every((v, k) => v === indices[k])) {
        break;
      }
      const nextEv = evaluatePiPolylineM(relaxed.indices.map(i => origM[i]), minRadiusM, designR);
      const nextErr = measureBidirectionalErrorLocalM(origM, nextEv.polylineM, origin);
      rounds += 1;

      if (nextErr.maxErrorM < err.maxErrorM - 0.1) {
        indices = relaxed.indices;
        ev = nextEv;
        err = nextErr;
      } else {
        break;
      }
    }

    return {
      controlIndices: indices,
      controlGeoPts: indices.map(i => geoPts[i]),
      approxGeoPts: ev.polylineM.map(p => localMToGeo(p, origin)),
      maxErrorM: err.maxErrorM,
      forwardMaxM: err.forwardMaxM,
      reverseMaxM: err.reverseMaxM,
      worstPointGeo: err.worstPointGeo,
      rounds,
      relaxedPasses: totalRelaxed,
      converged: err.maxErrorM <= tolM && ev.violations.length === 0,
      tolM
    };
  }

  // Adaptive subdivision step driven by the REAL client.preview polyline (in geo coords).
  function insertFarthestControlPoint(origGeo, controlIndices, previewGeoPts, config = {}) {
    if (!origGeo || origGeo.length < 3 || !previewGeoPts || previewGeoPts.length < 2) {
      return null;
    }
    if ((controlIndices.length - 2) >= MAX_PIS) return null;
    const norm = normalizePlanConfig(config);
    const spec = getTrackKindSpec(norm.kind);
    const origin = computeGeoOrigin(origGeo);
    const origM = origGeo.map(p => geoToLocalM(p, origin));
    const previewM = previewGeoPts.map(p => geoToLocalM(p, origin));

    const pick = pickFarthestOriginalIndex(origM, controlIndices, previewM, Math.max(5, spec.minRadiusM * 0.25));
    if (pick.index === -1) return null;
    const nextIndices = [...controlIndices, pick.index].sort((a, b) => a - b);
    return {
      controlIndices: nextIndices,
      controlGeoPts: nextIndices.map(i => origGeo[i]),
      insertedIndex: pick.index
    };
  }

  // Thin out the tightest / shortest-leg interior PI when client.preview reports Geom:RadiusTooSmall / ZeroLeg / Reversal.
  function thinControlPointForGeomIssue(origGeo, controlIndices, config = {}) {
    if (!origGeo || !controlIndices || controlIndices.length <= 2) return null;
    const norm = normalizePlanConfig(config);
    const spec = getTrackKindSpec(norm.kind);
    const designR = designRadiusMeters(norm.design);
    const origin = computeGeoOrigin(origGeo);
    const ctrlM = controlIndices.map(i => geoToLocalM(origGeo[i], origin));
    const ev = evaluatePiPolylineM(ctrlM, spec.minRadiusM, designR);

    let dropPos = -1;
    if (ev.violations.length > 0) {
      ev.violations.sort((a, b) => a.radiusM - b.radiusM);
      dropPos = ev.violations[0].index;
    } else {
      // Pick interior corner with smallest achievable radius (sharpest turn / shortest leg)
      let worstScore = Infinity;
      for (let i = 1; i < ctrlM.length - 1; i++) {
        const a = ctrlM[i - 1];
        const b = ctrlM[i];
        const c = ctrlM[i + 1];
        const lenIn = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const lenOut = Math.hypot(c[0] - b[0], c[1] - b[1]);
        const minLeg = Math.min(lenIn, lenOut);
        if (minLeg < 1e-6) {
          dropPos = i;
          break;
        }
        const dot = Math.max(-1, Math.min(1,
          ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (lenIn * lenOut)
        ));
        const theta = Math.acos(dot);
        const tanHalf = Math.tan(Math.max(1e-3, theta * 0.5));
        const rEst = (0.48 * minLeg) / tanHalf;
        if (rEst < worstScore) {
          worstScore = rEst;
          dropPos = i;
        }
      }
    }

    if (dropPos <= 0 || dropPos >= controlIndices.length - 1) return null;
    const nextIndices = controlIndices.slice();
    nextIndices.splice(dropPos, 1);
    return {
      controlIndices: nextIndices,
      controlGeoPts: nextIndices.map(i => origGeo[i]),
      removedPos: dropPos
    };
  }

  function isRetryableGeomIssue(issues) {
    if (!Array.isArray(issues) || !issues.length) return false;
    return issues.some(item => {
      const s = typeof item === 'string' ? item : JSON.stringify(item || '');
      return /RadiusTooSmall|ZeroLeg|Reversal/i.test(s);
    });
  }

  function buildRouteAsk(controlGeoPts, config, lngLatToPackFn) {
    if (!Array.isArray(controlGeoPts) || controlGeoPts.length < 2) {
      throw new Error('At least 2 control points are required');
    }
    if (typeof lngLatToPackFn !== 'function') {
      throw new Error('lngLatToPack function is required');
    }
    const norm = normalizePlanConfig(config);
    const spec = getTrackKindSpec(norm.kind);
    const packPts = controlGeoPts.map(pt => {
      const xy = normalizeXY(lngLatToPackFn(pt[0], pt[1]));
      if (!xy) throw new Error('Invalid pack coordinate from lngLatToPack');
      return xy;
    });

    const first = packPts[0];
    const last = packPts[packPts.length - 1];
    const pis = packPts.slice(1, -1).map(([x, y]) => ({ x, y, level: 0 }));

    return {
      from: { kind: 'free', x: first[0], y: first[1], level: 0 },
      to: { kind: 'free', x: last[0], y: last[1], level: 0 },
      pis,
      single: norm.single,
      quad: false,
      through: false,
      design: norm.design,
      hsr: spec.hsr,
      tram: spec.tram,
      busway: spec.busway,
      street: spec.street,
      ramp: norm.ramp
    };
  }

  // Convert PreviewAnswer.pts ([localX, localY, heightM] stride-3) and marks ([localX, localY, code] stride-3)
  // synchronously using the anchor snapshot captured inside the preview callback.
  function convertPreviewAnswerToGeo(answer, anchor, toLngLatFn) {
    if (!answer || typeof answer !== 'object') {
      return { ok: false, ptsGeo: [], marksGeo: [], cost: 0, lengthM: 0, issues: ['Empty preview answer'] };
    }
    if (typeof toLngLatFn !== 'function') {
      throw new Error('toLngLat function is required');
    }

    const ptsGeo = [];
    const rawPts = answer.pts;
    if (rawPts && typeof rawPts.length === 'number') {
      if (rawPts.length > 0 && Array.isArray(rawPts[0])) {
        for (const item of rawPts) {
          if (!item || item.length < 2) continue;
          const ll = normalizeLngLat(toLngLatFn(Number(item[0]), Number(item[1]), anchor));
          if (ll) ptsGeo.push([ll[0], ll[1], Number(item[2]) || 0]);
        }
      } else {
        for (let i = 0; i + 2 < rawPts.length; i += 3) {
          const ll = normalizeLngLat(toLngLatFn(Number(rawPts[i]), Number(rawPts[i + 1]), anchor));
          if (ll) ptsGeo.push([ll[0], ll[1], Number(rawPts[i + 2]) || 0]);
        }
      }
    }

    const marksGeo = [];
    const rawMarks = answer.marks;
    if (rawMarks && typeof rawMarks.length === 'number') {
      if (rawMarks.length > 0 && Array.isArray(rawMarks[0])) {
        for (const item of rawMarks) {
          if (!item || item.length < 3) continue;
          const ll = normalizeLngLat(toLngLatFn(Number(item[0]), Number(item[1]), anchor));
          if (ll) marksGeo.push({ lng: ll[0], lat: ll[1], code: Number(item[2]) });
        }
      } else {
        for (let i = 0; i + 2 < rawMarks.length; i += 3) {
          const ll = normalizeLngLat(toLngLatFn(Number(rawMarks[i]), Number(rawMarks[i + 1]), anchor));
          if (ll) marksGeo.push({ lng: ll[0], lat: ll[1], code: Number(rawMarks[i + 2]) });
        }
      }
    }

    return {
      ok: !!answer.ok,
      cost: Number.isFinite(Number(answer.cost)) ? Number(answer.cost) : 0,
      lengthM: Number.isFinite(Number(answer.lengthM)) ? Number(answer.lengthM) : 0,
      issues: Array.isArray(answer.issues) ? answer.issues.slice() : [],
      ptsGeo,
      marksGeo
    };
  }

  function inspectPreviewMarks(marksGeo, ramp) {
    const flatCrossings = (marksGeo || []).filter(m =>
      m && Number.isFinite(m.code) && m.code < FLAT_CROSSING_CODE_THRESHOLD
    );
    const blocked = !!ramp && flatCrossings.length > 0;
    return {
      blocked,
      reason: blocked ? 'flat_crossing_fallback' : null,
      flatCrossings,
      count: flatCrossings.length
    };
  }

  function classifyHeightBand(heightM) {
    const h = Number(heightM) || 0;
    if (h >= 0.5) return 'elevated';
    if (h <= -0.5) return 'tunnel';
    return 'ground';
  }

  function splitPreviewPointsByHeight(ptsGeo) {
    if (!Array.isArray(ptsGeo) || ptsGeo.length < 2) return [];
    const segments = [];
    for (let i = 0; i < ptsGeo.length - 1; i++) {
      const a = ptsGeo[i];
      const b = ptsGeo[i + 1];
      const avgH = ((Number(a[2]) || 0) + (Number(b[2]) || 0)) * 0.5;
      const band = classifyHeightBand(avgH);
      const lastSeg = segments[segments.length - 1];
      if (lastSeg && lastSeg.band === band) {
        lastSeg.points.push([b[0], b[1]]);
      } else {
        segments.push({ band, points: [[a[0], a[1]], [b[0], b[1]]] });
      }
    }
    return segments;
  }

  function hashGeometry(strokes, strokeIds) {
    const byId = new Map();
    for (const s of strokes || []) {
      if (s && s.id) byId.set(s.id, s);
    }
    let h = 2166136261 >>> 0;
    function mixStr(str) {
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
    }
    for (const id of strokeIds || []) {
      const s = byId.get(id);
      mixStr(String(id));
      mixStr('|');
      if (!s || !Array.isArray(s.geometry)) {
        mixStr('missing;');
        continue;
      }
      mixStr(String(s.colour || ''));
      mixStr(':');
      for (const p of s.geometry) {
        mixStr(Number(p[0]).toFixed(7));
        mixStr(',');
        mixStr(Number(p[1]).toFixed(7));
        mixStr(';');
      }
    }
    return h.toString(16).padStart(8, '0');
  }

  function readCollectionSize(col) {
    if (!col) return null;
    if (typeof col.size === 'number') return col.size;
    if (typeof col.length === 'number') return col.length;
    if (typeof col === 'object') return Object.keys(col).length;
    return null;
  }

  function computePlanFingerprint({ tw, strokes, strokeIds, config }) {
    const norm = normalizePlanConfig(config);
    let world = null;
    if (tw && tw.world && typeof tw.world.peek === 'function') {
      try {
        world = tw.world.peek();
      } catch (_) {
        world = null;
      }
    }
    let frameVal = null;
    if (tw && typeof tw.frame === 'function') {
      try {
        const frame = tw.frame();
        // Snapshot values: frame() may return either a fresh or a mutable object.
        frameVal = frame && typeof frame === 'object'
          ? { kind: frame.kind, lon: frame.lon, lat: frame.lat }
          : frame;
      } catch (_) {
        frameVal = null;
      }
    }
    const ids = Array.isArray(strokeIds) ? strokeIds.slice() : [];
    return {
      worldVersion: world && world.version !== undefined ? world.version : null,
      edgesLen: world && world.edges ? readCollectionSize(world.edges) : null,
      nodesSize: world && world.nodes ? readCollectionSize(world.nodes) : null,
      stationsLen: world && world.save && world.save.stations ? readCollectionSize(world.save.stations) : null,
      linesLen: world && world.save && world.save.lines ? readCollectionSize(world.save.lines) : null,
      frame: frameVal,
      strokeIdsKey: ids.join(','),
      geometryHash: hashGeometry(strokes, ids),
      configKey: `${norm.kind}|${norm.single ? 1 : 0}|${norm.design}|${norm.ramp ? 1 : 0}`
    };
  }

  function framesMatch(a, b) {
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      return a.kind === b.kind && a.lon === b.lon && a.lat === b.lat;
    }
    return a === b;
  }

  function fingerprintsMatch(a, b) {
    if (!a || !b) return { match: false, diffs: ['missing'] };
    const keys = [
      'worldVersion', 'edgesLen', 'nodesSize', 'stationsLen', 'linesLen',
      'frame', 'strokeIdsKey', 'geometryHash', 'configKey'
    ];
    const diffs = [];
    for (const k of keys) {
      const equal = k === 'frame' ? framesMatch(a[k], b[k]) : a[k] === b[k];
      if (!equal) diffs.push(k);
    }
    return { match: diffs.length === 0, diffs };
  }

  const api = {
    CLOSED_LOOP_MIN_M,
    MIN_PATH_LENGTH_M,
    SAMPLE_STEP_M,
    MAX_SAMPLE_POINTS,
    MAX_REFINE_ROUNDS,
    MAX_PIS,
    MAX_RELAX_PASSES,
    MAX_PREVIEW_GEOM_RETRIES,
    MAX_PREVIEW_REFINE_ROUNDS,
    PREVIEW_TIMEOUT_MS,
    FLAT_CROSSING_CODE_THRESHOLD,
    TRACK_KINDS,
    TRACK_KIND_ORDER,
    getTrackKindSpec,
    normalizePlanConfig,
    designRadiusMeters,
    assembleOrderedPath,
    resamplePolylineM,
    rdpSimplifyIndices,
    evaluatePiPolylineM,
    measureBidirectionalErrorM,
    approximatePathToControlPoints,
    insertFarthestControlPoint,
    thinControlPointForGeomIssue,
    isRetryableGeomIssue,
    buildRouteAsk,
    convertPreviewAnswerToGeo,
    inspectPreviewMarks,
    classifyHeightBand,
    splitPreviewPointsByHeight,
    hashGeometry,
    computePlanFingerprint,
    fingerprintsMatch
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.plan = api;
  }
})();
