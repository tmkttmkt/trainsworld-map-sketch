(() => {
  'use strict';
  // Japanese source messages act as stable IDs. Keep interpolation until display time,
  // so language changes also update pending previews and in-flight operation messages.
  const EN = {
  "地図を待機中": "Waiting for the map",
  "折り畳み切替": "Collapse or expand",
  "元に戻す": "Undo",
  "全消去": "Clear all",
  "ツール": "Tools",
  "フリーハンド": "Freehand",
  "折れ線": "Polyline",
  "曲線": "Curve",
  "消しゴム": "Eraser",
  "まとめ消し": "Group erase",
  "計画にする": "Convert to plan",
  "線の色": "Line colour",
  "任意の色を選択": "Choose a custom colour",
  "線の太さ": "Line width",
  "消しゴム半径": "Eraser radius",
  "複数点描画": "Point-based drawing",
  "確定": "Finish",
  "1点戻す": "Back one point",
  "取消": "Cancel",
  "つながった同色の線が対象": "Select a connected same-colour path",
  "消去を適用": "Apply erase",
  "解除": "Deselect",
  "交通種別": "Transport type",
  "通常鉄道": "Regular railway",
  "軌道鉄道": "Tram",
  "高速鉄道": "High-speed railway",
  "BRT（専用走行路）": "BRT (dedicated busway)",
  "単線（既定: 複線）": "Single track (default: double)",
  "複線固定（本体仕様）": "Double track only (game rule)",
  "設計速度": "Design speed",
  "曲線の曲がり具合を決める目安。実際の走行速度を保証するものではない。": "Guides curve geometry; does not guarantee operating speed.",
  "立体交差（不成立時は停止）": "Grade separation (block if infeasible)",
  "変換後に原画を消去": "Erase sketch after adding",
  "追加前プレビュー: 白縁の青い破線": "Pending preview: blue dashes, white outline",
  "地上: 破線 / 高架: 長い破線 / 地下: 点線": "Ground: dashes / Elevated: long dashes / Tunnel: dots",
  "線をクリックしてプレビュー": "Click a sketch to preview",
  "計画線を追加": "Add plan",
  "再プレビュー": "Preview again",
  "右ドラッグで地図移動 / ホイールでズーム": "Right-drag to pan / Scroll to zoom",
  "赤": "Red",
  "橙": "Orange",
  "黄": "Yellow",
  "緑": "Green",
  "青緑": "Teal",
  "青": "Blue",
  "紫": "Purple",
  "濃灰": "Dark grey",
  "{count} 点": "Points: {count}",
  "{count} 本": "Strokes: {count}",
  "計算中に状態変化を検知": "State changed during calculation",
  "プレビュー計算中にゲーム状態・原画・設定が変化したため確定を禁止した。再プレビューを実行すること。": "The game, sketch or settings changed during preview. Generate a new preview before adding.",
  "計算中に状態変化を検知したため停止。再プレビューが必要。": "Stopped because the state changed. A new preview is required.",
  "計画にする: 対象となる線をクリック。": "Convert to plan: click a sketch.",
  "経路が短すぎるため変換不可": "Path too short to convert",
  "経路長が10m未満のため計画線へ変換できない。": "Paths shorter than 10 m cannot be converted.",
  "計画にする: 経路が短すぎるため停止。": "Convert to plan: stopped because the path is too short.",
  "閉ループ始終点": "Closed-loop endpoints",
  "閉ループのため変換停止": "Conversion stopped: closed loop",
  "始点と終点が10m未満の閉ループは非対応。一部を消しゴムで切ってから再実行する。": "Closed loops with endpoints less than 10 m apart are unsupported. Erase a section, then try again.",
  "計画にする: 閉ループのため停止。": "Convert to plan: stopped because the path forms a closed loop.",
  "送信済み編集の結果が不明、または同じ原画の追加が確認済みであるため、重複追加を禁止している。原画は保持されている。": "Duplicate addition is blocked: an edit is unresolved or this sketch was already added. The sketch is retained.",
  "変換APIが利用できない": "Conversion API unavailable",
  "計画にする用のAPI（window.tw.client / 座標変換）が存在しないため変換できない。": "The conversion API (window.tw.client / coordinates) is unavailable.",
  "計画にする用のAPIが利用できない。": "The conversion API is unavailable.",
  "{kind}: プレビュー計算中...": "{kind}: generating preview...",
  "計画線プレビューを計算中...": "Generating plan preview...",
  "プレビュー取得に失敗": "Preview failed",
  "プレビュー取得に失敗した。": "Failed to retrieve the preview.",
  "計画線プレビューに失敗した。": "Plan preview failed.",
  "経路を生成できない": "Unable to generate a route",
  "{kind}: プレビュー不成立": "{kind}: no valid preview",
  "計画線を生成できないため確定不可（{issue}）。": "Cannot add the plan because no valid route could be generated ({issue}).",
  "計画線プレビュー不成立。設定や経路を見直して再プレビューすること。": "No valid preview. Adjust the settings or path, then preview again.",
  " / 原画との最大ずれ {error}m（参考）": " / Max. sketch deviation {error} m (reference)",
  "平面交差フォールバック": "Fallback to level crossing",
  "{kind} / 長さ {length}m{deviation}": "{kind} / Length {length} m{deviation}",
  "立体交差が成立せず平面交差（{count}箇所）へフォールバックしたため確定を停止した。立体交差をOFFにするか条件を見直して再プレビューすること。": "Adding is blocked: grade separation fell back to {count} level crossings. Turn off grade separation or adjust the path and preview again.",
  "立体交差不成立のため確定を停止した。": "Adding blocked: grade separation is infeasible.",
  "平面交差": "Level crossing",
  "単線": "Single track",
  "複線": "Double track",
  " / 費用 {cost}": " / Cost {cost}",
  " / 継ぎ目 {count}箇所を調整": " / Adjusted joins: {count}",
  "{kind} ({track} / 設計{speed}km/h) / 長さ {length}m / 原画との最大ずれ {error}m（参考）{cost}{joins}": "{kind} ({track} / Design {speed} km/h) / Length {length} m / Max. sketch deviation {error} m (reference){cost}{joins}",
  "必要なら追加後に計画線の形状を調整できる。": "You can adjust the plan in the game after adding it.",
  "注意: 平面交差が {count} 箇所含まれる（立体交差OFF）。": "Warning: {count} level crossings (grade separation off).",
  "プレビュー完了。「計画線を追加」で確定し、ツールを解除すると通常操作で形状を調整できる。": "Preview ready. Choose Add plan, then leave the tool to adjust it with the game controls.",
  "MOD登録が確認できないため計画線を追加できない。": "Cannot add the plan: MOD marking could not be confirmed.",
  "計画線追加APIが利用できないため確定できない。原画は保持されている。": "Cannot add the plan: the edit API is unavailable. The sketch is retained.",
  "プレビュー後にゲーム状態・原画・設定が変化したため確定を中止した。再プレビューを実行すること。": "Adding was cancelled because the game, sketch or settings changed after preview. Generate a new preview.",
  "状態変化を検知したため確定を中止。再プレビューが必要。": "Adding cancelled: the state changed. A new preview is required.",
  "計画線を追加中...": "Adding plan...",
  "計画線追加が拒否された": "Plan addition rejected",
  "計画線追加の結果不明": "Plan addition outcome unknown",
  "計画線追加が明示的に拒否された。原画は保持されている。": "The game rejected the plan. The sketch is retained.",
  "計画線追加の結果は不明である。原画は保持されている。通常操作へ戻れるが、結果不明の送信がある間は同じクライアントへの追加を禁止する。地図上の結果を確認すること。": "The edit outcome is unknown. The sketch is retained. You may return to normal controls, but further additions to this client are blocked while the edit is unresolved. Check the map.",
  "計画線を追加した。次の線をクリックしてプレビュー可能。": "Plan added. Click another sketch to preview.",
  "計画線を追加した。ツールを解除するとゲームのCtrl+Zで元に戻せる。": "Plan added. Leave the tool to undo it with the game's Ctrl+Z.",
  "まとめ消し: つながった同色の線 {count} 本を選択中。「消去を適用」で確定。": "Group erase: {count} connected same-colour strokes selected. Choose Apply erase to confirm.",
  "まとめ消し: つながった同色の線が対象。対象となる線をクリック。": "Group erase: click a sketch to select a connected same-colour path.",
  "左ドラッグで描画。右ドラッグで地図移動。": "Left-drag to draw. Right-drag to pan.",
  "クリックで点を追加。Enter または確定で完成。": "Click to add points. Press Enter or Finish to complete.",
  "クリックで通過点を追加。Enter または確定で曲線を完成。": "Click to add curve points. Press Enter or Finish to complete.",
  "左ドラッグでなぞった部分を消去。右ドラッグで地図移動。": "Left-drag to erase. Right-drag to pan.",
  "まとめ消し: つながった同色の線が対象。線をクリックしてプレビューし適用。": "Group erase: click a connected same-colour path, then apply removal.",
  "計画にする: つながった同色の線をクリックしてプレビューを確認後、計画線を追加。": "Convert to plan: click a connected same-colour path, review the preview, then add it.",
  "編集中。": "Editing.",
  "MOD登録APIがないためツールを使えない。": "Tools are unavailable: the MOD marking API is missing.",
  "このMODを使うとゲームのセーブにMOD使用が記録され、ランキング対象外になる可能性がある。実験用の別セーブを開いている場合のみ続行する。": "Using this MOD marks the save as modded and excludes it from rankings. Continue only with a separate test save.",
  "通常操作。ツールを選ぶと使え、同じツールをもう一度押すと解除。": "Normal controls. Select a tool to use it; click it again to leave.",
  "描画した線をすべて消す？": "Clear all sketches?",
  "MOD登録APIがないため描画できない。": "Cannot draw: the MOD marking API is missing.",
  "MOD登録に失敗したため描画できない。": "Cannot draw: MOD marking failed.",
  "プレビューがタイムアウトした（8秒）。再プレビューを試すこと。": "Preview timed out after 8 seconds. Try previewing again.",
  "プレビュー結果の座標変換に失敗した: {error}": "Could not convert preview coordinates: {error}",
  "プレビュー計算でエラーが発生した: {error}": "Preview calculation failed: {error}",
  "プレビュー要求の送信に失敗した: {error}": "Could not send the preview request: {error}"
};
  const STORAGE_KEY = 'trainsworld-map-sketch.language';
  function message(key, params = {}) { return { key, params }; }
  function createI18n(host = {}) {
    let saved;
    try { saved = host.localStorage?.getItem(STORAGE_KEY); } catch (_) {}
    const preferred = host.navigator?.languages?.[0] || host.navigator?.language || 'ja';
    let language = saved === 'ja' || saved === 'en' ? saved : /^ja(?:-|$)/i.test(preferred) ? 'ja' : 'en';
    const listeners = new Set();
    function text(value) {
      if (value === null || value === undefined) return '';
      if (Array.isArray(value)) return value.map(text).join('');
      const key = typeof value === 'object' && typeof value.key === 'string' ? value.key : String(value);
      const template = language === 'en' && Object.hasOwn(EN, key) ? EN[key] : key;
      const params = typeof value === 'object' ? value.params || {} : {};
      return template.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? text(params[name]) : match);
    }
    function setLanguage(next) {
      if ((next !== 'ja' && next !== 'en') || next === language) return;
      language = next;
      try { host.localStorage?.setItem(STORAGE_KEY, next); } catch (_) {}
      for (const listener of listeners) listener();
    }
    return { text, message, setLanguage, get language() { return language; },
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
  }
  const api = { createI18n, message, EN, STORAGE_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    window.__twMapSketchModules = window.__twMapSketchModules || {};
    window.__twMapSketchModules.i18n = api;
  }
})();
