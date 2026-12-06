# Trainsworld Map Sketch

**v4.0.1 · 非公式の試用版 / Unofficial preview** · Chrome / Edge

[Download ZIP / 配布ZIP](https://github.com/tmkttmkt/trainsworld-map-sketch/releases/download/v4.0.1/trainsworld-map-sketch-4.0.1.zip) · [Release notes / 更新内容](https://github.com/tmkttmkt/trainsworld-map-sketch/releases/tag/v4.0.1)

## 日本語

Trainsworldの地図に線を手描きし、ゲーム内の未建設計画線へ変換する拡張機能。ゲーム本体は変更しない。

### 導入・更新

1. ZIPを展開し、中の `trainsworld-map-sketch` を固定フォルダーへ置く。
2. `chrome://extensions` または `edge://extensions` でデベロッパーモードを有効にし、「パッケージ化されていない拡張機能を読み込む」から、そのフォルダーを選ぶ。
3. **別のテスト用セーブ**で [Trainsworldを開く](https://anita.garden/trainsworld/?debug=1)。**URLの `debug=1` は必須。付けないとパネルは表示されない。** 地図が開くと右側にMap Sketchが表示される。

更新時は既存の導入フォルダーを新版で上書きし、拡張管理画面で拡張を再読み込みした後、ゲームのタブも再読み込みする。旧版と新版を二重に読み込まないこと。別フォルダーへ移す場合は、旧版を削除してから新版を読み込む。

### 使い方

- パネル上部の **日本語 / English** で言語を切り替えられる。初期言語はブラウザーの優先言語に合わせ、手動選択は同じブラウザー・サイトに保存する。切り替えても描画やプレビューは保持される。ブラウザーがサイトの保存領域を制限・消去した場合は設定が残らない。
- **フリーハンド・折れ線・曲線**で描画。折れ線・曲線はクリックで点を置き、`Enter`で確定、`Backspace`で1点戻す。
- 編集中も**右ドラッグで地図移動、ホイールでズーム**。同じツールを再クリック、または`Escape`で取消・解除する。
- **消しゴム**で一部を消去、**まとめ消し**でつながった同色経路を選び「消去を適用」。**元に戻す**は最大50操作。
- **計画にする**で交通種別・設計速度などを選び、同色経路をクリック。**白縁の青い破線が追加前のプレビュー**。「計画線を追加」で未建設計画線として追加する。原画は初期設定では残る。
- 高さは**地上＝破線、高架＝長い破線、地下＝点線**で表示。設計速度はカーブ形状の目安で、走行速度の保証ではない。追加後はゲーム側で形状を調整できる。

### 使用前に

- **ツールを使うとセーブにMOD記録が残り、ランキング対象外になる。** 初回使用時に確認が出る。
- **手描き線はタブ内だけに保持し、再読み込み・タブを閉じる操作で消える。** 保存・共有・エクスポートは未対応。追加済み計画線はゲーム側のデータになる。
- 実験的なデバッグAPIに依存し、本体更新で動かなくなる場合がある。閉ループや他路線への自動接続は非対応。極端に短い線の継ぎ目など、すべての形をきれいに変換できる保証はない。
- 追加結果が不明な場合は原画を保持し、重複防止のため再追加を止めることがある。応答待ちは8秒で操作を解放するが、送信済み操作の取消を意味しない。

## English

Draw route sketches on the Trainsworld map and convert them into the game's unbuilt plans. This unofficial extension does not modify the game itself. The UI supports **Japanese and English**.

### Install or update

1. Extract the ZIP and keep the included `trainsworld-map-sketch` folder in a permanent location.
2. Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, then choose **Load unpacked** and select that folder.
3. [Open Trainsworld](https://anita.garden/trainsworld/?debug=1) with a **separate test save**. **The URL must include `debug=1`; without it, the panel will not appear.** Map Sketch appears on the right once the map opens.

To update, replace the files in your existing installation folder, reload the extension, then reload the game tab. Do not load two copies. If moving to another folder, remove the old extension before loading the new one.

### Use

- Choose **日本語 / English** at the top of the panel. The initial language follows your preferred browser language; a manual choice is saved for the same browser and site. Switching keeps drawings and previews. The preference may not persist if site storage is blocked or cleared.
- Draw with **Freehand / Polyline / Curve** (フリーハンド / 折れ線 / 曲線). For polylines and curves, click to place points, press `Enter` to finish or `Backspace` to remove the last point.
- **Right-drag to pan and scroll to zoom** while editing. Click the active tool again, or use `Escape`, to cancel or leave the tool.
- Use **Eraser** (消しゴム) for partial removal, or **Group erase** (まとめ消し) to select a connected same-colour path and apply removal. **Undo** (元に戻す) supports up to 50 operations.
- Choose **Convert to plan** (計画にする), set the transport type and design speed, then click a same-colour path. **Blue dashes with a white outline mark the pending preview.** Click **Add plan** (計画線を追加) to add an unbuilt plan. Original sketches are kept by default.
- Height patterns: **ground = dashes, elevated = long dashes, tunnel = dots**. Design speed guides curve geometry; it does not guarantee operating speed. You can adjust the plan in the game after adding it.

### Before using

- **Using the tools marks the save as modded and excludes it from rankings.** A confirmation appears on first use.
- **Sketches exist only in the current tab and disappear on reload or when the tab closes.** Persistent storage, sharing and export are not available. Added plans become game data.
- The extension depends on experimental debug APIs and may break after game updates. Closed loops and automatic connections to existing routes are unsupported. Not every sketch, including very short joins, can be converted smoothly.
- If an edit's outcome is unknown, the sketch is retained and further submissions may be blocked to prevent duplicates. Controls recover after an 8-second wait; this does not cancel the submitted edit.

## 検証・開発 / Validation and development

自動テスト78件に加え、公開ゲームと隔離した模擬ページで主要操作を確認。全交通種別・高さ・交差条件・大規模データを網羅した保証ではない。

78 automated tests pass. Core flows have also been checked in the published game and an isolated mock page; transport types, heights, crossings and large networks are not exhaustively covered.

[技術情報・検証範囲 / Technical notes and test scope](docs/TECHNICAL.md)

描画内容を外部へ送信しない。ゲーム製作者とは無関係の非公式プロジェクトである。 / Sketch data is not sent to an external service. This project is unofficial and is not affiliated with the game creator.
