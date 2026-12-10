# 照明写真記録 — Claude 向けメモ

LED照明の補助金申請用に、教室・エリアごとの照明器具写真を記録する静的PWA。使い方・公開手順は README.md。

## 現在の状態
- 2026-12-11：v1.0.0 実装済み（全機能）。単体テスト10件合格、PCブラウザで撮影〜書き出しの流れを確認済み。
- 未確認：Service Worker（オフライン）は Claude のブラウザでは登録できず未検証。実機 iPhone/Android での確認も未実施。
- 2026-12-11 公開：公開リポジトリ takahiroyoshida1118-svg/led-photo-records、URL https://takahiroyoshida1118-svg.github.io/led-photo-records/ （main へ push すると自動で反映。ビルド処理なし）。

## 構成の決まりごと
- 外部ライブラリなし。xlsx 読み込みとZIP作成は js/zip.js・js/importer.js の自前実装（解凍はブラウザ標準の DecompressionStream）。
- IndexedDB：locations / photos（軽い情報）/ photoData（画像Blob・サムネイル）/ settings。
- 「撮影済み」は現在選択中の区分（施工前/施工後）で判定。
- ファイルを追加したら sw.js の ASSETS にも追加する。APP_VERSION（js/app.js）と package.json の version を上げる。

## 守ること
- 依頼者は初心者。説明はやさしい日本語、主な端末は iPhone。
- 実在の学校の場所リストや写真をリポジトリに入れない（公開リポジトリになるため）。テストデータは架空のみ。
- テスト：`npm test`（node --test）。動作確認：`node tools/serve.mjs` → http://localhost:8080
