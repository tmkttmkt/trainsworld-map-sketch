# 技術情報 / Technical notes

## 構成 / Structure

Manifestと模擬ページは次の順序で読み込む。 / The manifest and mock page load modules in this order.

| File | 責務 / Responsibility |
| --- | --- |
| i18n.js | 日英辞書・表示時の翻訳・言語設定 / Japanese-English catalog, deferred translation and language preference |
| geometry.js | 描線・消去・経路判定 / Drawing, erasing and path geometry |
| plan.js | 計画線候補・評価・座標変換・状態の指紋 / Plan approximation, evaluation, coordinates and state fingerprints |
| ui.js | パネル・テーマ・配置・可視性 / Panel, theme, layout and visibility |
| renderer.js | SVG描画・フレーム集約・投影キャッシュ / SVG rendering, frame batching and projection cache |
| connection.js | 本体API・MOD登録・プレビュー・送信記録 / Game API, MOD marking, preview and submission records |
| sketch.js | 入力・ツール・原画・Undo・変換手順 / Input, tools, sketches, Undo and conversion flow |

## APIと編集結果 / APIs and edit outcomes

本体の `debug=1` が公開する `window.tw` に依存する。地図・client・world・座標系と、取得可能なら `moneyState.peek().game` のロード世代を比較する。資金更新ごとに作り直されるsaveラッパーはゲーム識別に使わない。世代が取得できる場合、通常の `client.edit(payload, false, game)` へ渡す。本体の正式な安定APIではない。

The extension depends on `window.tw`, exposed by the game's `debug=1` mode. It compares the map, client, world, coordinate frame and, when available, the load generation from `moneyState.peek().game`. Short-lived save wrappers are not game identifiers. The observed generation is passed through the normal `client.edit(payload, false, game)` call when available. This is not a stable public API contract.

「計画線を追加」で1回の未建設計画線編集を送信する。状態変化でプレビューを失効させる。明示的な成功時だけ原画消去を許可し、失敗・通信例外・結果不明時は保持する。8秒の期限後も送信予約を保持し、遅い応答で新しい描線や現在のプレビューを書き換えない。遅い成功後も原画と消去断片の重複送信を防ぐ。正式な編集ID照合や取消は利用できない。

Add plan submits one unbuilt-route edit. State changes invalidate a preview. Only explicit success allows optional sketch removal; failures, exceptions and unknown results preserve sketches. The reservation remains after the 8-second deadline. Late replies cannot replace the current preview or erase newer drawings. Late success also reserves the original and its erased fragments against duplicates. Formal edit-ID reconciliation and cancellation are unavailable.

ロード世代が不明で他の公開値も変わらない場合、同一内容のゲーム交換を識別できない。結果不明の送信が永久に解決しなければ、そのクライアントへの追加は停止したままになる。再読み込みを成功確認や自動再送の代わりにはしない。

If the load generation is unavailable and other exposed values remain unchanged, an identical-content game replacement cannot be detected. A permanently unresolved edit can keep submissions blocked for that client. Reloading is not used as proof of success or as an automatic retry.

## 継ぎ目とプレビュー / Joins and preview

選択済みの別描線間では、近い端点を中間点へまとめ、その周辺の密集点を整理する。元の手描き線や1本の線の内部は変更しない。原画との最大ずれは調整前の線に対して測る。極端に短い線の連続など、あらゆる形状の折り返しを防ぐ保証はない。

Nearby endpoints of selected separate strokes are merged at their midpoint, and dense samples around the join are trimmed. Source sketches and the interior of a single stroke are unchanged. Reported deviation is measured against the original input. This does not guarantee removal of every reversal, particularly in chains of very short strokes.

追加前プレビューは白縁の青い破線。地上・高架・地下で破線パターンを変える。設計速度から求める目標半径は `ceil((km/h / 3.6)^2 / 1.1)` mだが、短い区間では確保できない場合がある。本体にも設計速度を渡して計画線を生成する。

Pending previews use blue dashes with white outlines and different patterns for ground, elevated and tunnel sections. The target radius derived from design speed is `ceil((km/h / 3.6)^2 / 1.1)` metres; short segments may not accommodate it. Design speed is also passed to the game's plan generator.

## 性能 / Performance

描画依頼を `requestAnimationFrame` へ集約し、確定済み描線のSVGと投影座標を保持する。地図移動・サイズ変更・描線変更時に必要な投影を更新する。Undoは最大50件で不変の描線を共有する。描線一覧・消去・ヒット判定には走査が残り、空間索引は未導入。

Rendering is batched with `requestAnimationFrame`. Committed SVG elements and projected coordinates are cached and updated on map movement, resizing or stroke changes. Up to 50 Undo entries share immutable strokes. Stroke-list, eraser and hit-test scans remain; no spatial index is implemented.

## 検証 / Validation

```sh
node --test test.cjs frame-test.cjs i18n-test.cjs
```

78件の単体・DOM/APIモック試験。入力・フォーカス・配置・折り畳み・原画保持・送信予約・応答期限・遅い応答・ゲーム交換・継ぎ目・描画集約を含む。120本×100点の試験では、100回のカーソル移動を1フレームへまとめ、静的な点の再投影0回と既存SVGの保持を検査する。時間ベンチマークではない。

78 unit and DOM/API mock tests cover input, focus, layout, collapse, sketch retention, reservations, deadlines, late replies, game replacement, joins and rendering batches. A 120-stroke × 100-point test checks that 100 cursor moves are batched into one frame without reprojecting static points or replacing their SVG nodes. This is not a timing benchmark.

模擬ホストは `browser-fixture.html`、操作確認は `browser-check.js`。`python -m http.server 8766 --bind 127.0.0.1` で配信し、ホスト管理のPlaywrightから実行する。模擬ホストだけでShadow DOMとAPIをテスト用に差し替える。実ゲームの編集は行わない。

The browser mock host is `browser-fixture.html`; its interaction check is `browser-check.js`. Serve it with `python -m http.server 8766 --bind 127.0.0.1`, then run the check with host-managed Playwright. Only the mock host replaces Shadow DOM and game APIs for testing; it does not edit a real save.

公開ゲームの隔離した新規セーブでは、折れ線・Enter確定・本体プレビュー・未建設計画線追加・原画消去とUndo・Escape・折り畳みを確認した。v0.3.7では2本の選択・追加後の原画保持も確認した。操作中のpageerrorは0件。v4.0では青い破線と白縁を模擬ホストで確認する。全交通種別・高さ・交差条件・障害・大規模データを公開ゲームで網羅してはいない。

Earlier isolated runs against the published game checked polylines, Enter, native preview, unbuilt-plan addition, sketch removal and Undo, Escape and collapse. v0.3.7 also checked two-stroke selection and retention after addition. No page errors occurred in those flows. v4.0 checks blue dashed previews and white outlines in the mock host. Transport types, heights, crossings, failures and large networks have not been exhaustively tested against the published game.

本体APIの読解根拠は [circularsquare/trainsworld](https://github.com/circularsquare/trainsworld/tree/fbcaa5a7b9bc770960931e5ce38811fa6782d3b7) の `app/src/main.ts` と `app/src/workers/` 内の `clockClient.ts`・`clockMain.ts`・`clock.worker.ts`・`clockMoney.ts`・`protocol.ts`。本体は変更していない。

The API analysis refers to those files at the linked upstream revision. The extension does not modify them.

## 言語切り替え / Language switching

日本語の原文をメッセージIDとして英語辞書に対応付ける。可変の数値やエラーはパラメーターとして保持し、画面へ出す時点の言語で表示する。言語変更でパネルを作り直したり、描画・選択・送信予約を変更したりしない。言語設定だけをサイトのlocalStorageへ保存し、保存に失敗してもそのタブでは切り替えられる。ブラウザーの優先言語が日本語なら日本語、それ以外は英語を初期値とする。追加の拡張権限は不要。

Japanese source messages act as IDs in an English catalog. Dynamic numbers and errors remain parameters until rendering, so existing results can change language immediately. Switching does not rebuild the panel or alter sketches, selection or submission reservations. Only the language preference is saved in the site's localStorage; switching still works in the current tab if storage is blocked. Japanese is the default for a Japanese preferred browser locale, and English otherwise. No additional extension permissions are required.

v4.0.1の模擬ブラウザーでは、下書き・プレビュー・編集応答待ちの保持、日英の確認文とAPIエラー、結果不明の警告、重複送信なし、再読み込み後の設定保持、折り畳みを確認した。pageerrorは0件。単体試験では保存領域の拒否・無効な設定値・辞書の不足・パラメーター不一致も検査する。

The v4.0.1 mock-browser check covers draft, preview and pending-edit retention, translated confirmation and API errors, unknown-result warnings, no duplicate submission, preference persistence after reload and collapse. No page errors occurred. Unit tests also cover blocked storage, invalid preferences, missing translations and placeholder mismatches.
