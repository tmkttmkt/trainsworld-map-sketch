(() => {
  'use strict';
  const EDIT_WAIT_MS = 8000;
  // Experimental MAIN-world/debug API adapter, not a stable host contract.
  function createConnection(host, planMod, getGeneration, timers = { setTimeout, clearTimeout }) {
    const { setTimeout, clearTimeout } = timers;
    let planPreviewClient = null, activePlanReq = null, planPreviewReqSeq = 0;
    const edits = new Set();
    // moneyState.game is the worker load count (protocol.ts / clockMain.restart), not a save wrapper identity.
    function context(tw = host.tw) {
      if (!tw) return null;
      let frame, game = null;
      try {
        const value = typeof tw.frame === 'function' ? tw.frame() : null;
        frame = JSON.stringify(value && typeof value === 'object' ? [value.kind, value.lon, value.lat] : value);
      } catch (_) { frame = null; }
      try {
        const value = tw.moneyState && typeof tw.moneyState.peek === 'function' ? tw.moneyState.peek()?.game : null;
        if (Number.isSafeInteger(value) && value >= 0) game = value;
      } catch (_) {} // Older debug surfaces may not expose a readable load count.
      return { tw, client: tw.client, map: tw.map, world: tw.world, game, frame };
    }
    function isCurrent(c) {
      const now = context();
      return !!now && !!c && now.tw === c.tw && now.client === c.client &&
        now.map === c.map && now.world === c.world && now.game === c.game && now.frame === c.frame;
    }
    function editBlock(tw, ids) {
      return [...edits].find(r => {
        const unresolved = r.status === 'pending' || r.status === 'unknown';
        const reservedSource = unresolved || (r.status === 'success' && r.detached);
        return (unresolved && r.context.client === tw.client) ||
          (reservedSource && ids.some(id => r.ids.includes(id)));
      });
    }
    // Timeout releases the caller, never the submission reservation. No retry/cancellation is inferred.
    function submitEdit(tw, ask, ids) {
      if (editBlock(tw, ids)) return { wait: Promise.resolve({ status: 'reserved' }) };
      const record = { status: 'pending', ids: ids.slice(), context: context(tw), detached: false };
      edits.add(record);
      let release, timer;
      record.wait = new Promise(resolve => { release = resolve; });
      record.detach = () => {
        if (record.detached) return;
        record.detached = true;
        if (record.status === 'pending') record.status = 'unknown';
        clearTimeout(timer);
        release({ status: 'unknown', record });
      };
      timer = setTimeout(record.detach, EDIT_WAIT_MS);
      function settle(value, error) {
        clearTimeout(timer);
        if (!isCurrent(record.context)) record.detached = true;
        const rejected = value === false || (value && value.ok === false);
        // A rejected transport can have applied the edit before losing its answer.
        record.status = error ? 'unknown' : rejected ? 'failure' : value && value.ok === true ? 'success' : 'unknown';
        record.error = error || (rejected && value.error);
        release({ status: record.status, record, error: record.error });
        if (record.status === 'failure' || (record.status === 'success' && !record.detached)) edits.delete(record);
      }
      dropRemotePreview();
      try {
        const payload = { op: 'route', ...ask };
        // Bind to the observed load, including the loaded -> moneyState publication gap.
        // ClockClient.edit's normal (non-early) path rejects a mismatched worker load count.
        const answer = record.context.game === null
          ? tw.client.edit(payload)
          : tw.client.edit(payload, false, record.context.game);
        Promise.resolve(answer).then(v => settle(v), e => settle(null, e));
      }
      catch (error) { settle(null, error); }
      return record;
    }
    function hasModApi() { return !!host.trainsworld && typeof host.trainsworld.markModded === 'function'; }
    function markModded() {
      if (!hasModApi()) return 'missing';
      try { return host.trainsworld.markModded('Map Sketch') === false ? 'failed' : 'ok'; }
      catch (_) { return 'failed'; }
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

    function getPlanApi() {
      const tw = host.tw;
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

        if (gen !== getGeneration()) {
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
          if (gen !== getGeneration()) {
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
          if (gen !== getGeneration()) {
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
              message: { key: 'プレビュー結果の座標変換に失敗した: {error}', params: { error: err && err.message ? err.message : String(err) } }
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
                if (gen !== getGeneration()) {
                  finish(resolve, { stale: true });
                  return;
                }
                finish(reject, {
                  code: 'error',
                  message: { key: 'プレビュー計算でエラーが発生した: {error}', params: { error: err && err.message ? err.message : String(err) } }
                });
              }
            );
          }
        } catch (err) {
          finish(reject, {
            code: 'error',
            message: { key: 'プレビュー要求の送信に失敗した: {error}', params: { error: err && err.message ? err.message : String(err) } }
          });
        }
      });
    }

    function getValidMap() {
      const candidate = host.tw && host.tw.map;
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

    return { getPlanApi, getValidMap, hasModApi, markModded, requestSinglePreview,
      dropRemotePreview, cancelActivePlanPreview, submitEdit, editBlock, context, isCurrent };
  }
  const api = { createConnection, EDIT_WAIT_MS };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.connection = api;
  }
})();
