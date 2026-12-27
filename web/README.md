# SideTOCer Web（ブラウザ版）

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black)](https://developer.mozilla.org/docs/Web/JavaScript)

デスクトップ版 [SideTOCer](https://github.com/OtabiHirohito/SideTOCer)の主要機能を、ビルド不要の静的な Web アプリとして再実装したものです。
Markdown の編集・プレビュー・目次付き HTML 出力ができます。

## 🔗公開ページ
[https://OtabiHirohito.github.io/SideTOCer/](https://OtabiHirohito.github.io/SideTOCer/)

## 💻 ローカル実行方法

HTTP サーバー経由で開くのがおすすめです（保存ダイアログやフォルダ選択が制限なく使えます）。

```bash
# リポジトリのルートで
python -m http.server 8000 -d web
# → http://localhost:8000/
```

`web/index.html` を直接ダブルクリックして開くこともできますが、その場合はブラウザの制限により
「保存」がダウンロードになるなど一部機能が制限されます。

## 🚀 主な機能


| 機能 | ブラウザ版 | 備考 |
|---|---|---|
| Markdown 編集 / リアルタイムプレビュー | ✅ | markdown-it を使用 |
| 目次（TOC）の自動生成・クリックでジャンプ | ✅ | スクロール位置に追従してハイライト |
| 見出し番号振り（H1 起点 / H2 起点） | ✅ | 目次・HTML 出力の両方に反映 |
| ダークモード / HTML 保存はライトモード | ✅ | |
| アコーディオン一括操作 | ✅ | `details` 要素 |
| 上に戻るボタン | ✅ | |
| 画像縮小 / 画像ライトボックス | ✅ | リンク付き画像はリンク動作を優先 |
| Mermaid 記法 | ✅ | mermaid を CDN から読み込み |
| コードのコピーボタン / テーブル横スクロール | ✅ | |
| 検索・置換（Ctrl + F / Ctrl + H） | ✅ | プレビュー強調＋エディタ同期 |
| プレビュー選択 → エディタ側ハイライト | ✅ | 行番号ベースで同期 |
| 画像のドラッグ＆ドロップ / クリップボード貼り付け | ✅ | 相対パスを挿入 |
| 画像フォルダの読み込み | ✅ | File System Access API（Chrome / Edge） |
| CSV ↔ Markdown テーブル変換 | ✅ | 変換結果をエディタへ挿入可能 |
| 未保存の保護 / 自動下書き保存 | ✅ | 下書きは `localStorage` |
| 目次付き HTML 保存 | ✅ | デスクトップ版と同等の構成 |
| HTML から Markdown を復元 | ✅ | デスクトップ版と相互互換 |
| 埋め込み画像の書き出し | ✅ | フォルダ選択（Chrome / Edge） |

### HTML の相互互換について

HTML には Markdown 原本を `gzip + Base64` で、画像には元パスを `data-sidetocer-src` として埋め込みます。
形式はデスクトップ版の `MarkdownSourceCodec` と同じです。
どちらで出力したHTMLでも、Markdown を復元できます。

`CompressionStream` が使えないブラウザ（Chrome / Edge 80 未満、Firefox 113 未満、
Safari 16.4 未満、Opera 67 未満、Samsung Internet 13 未満など）では、HTML保存時に
**「互換性の警告」ダイアログ**が表示されます。「このまま保存」を選ぶと、Markdown は
ブラウザ版のみが読める生 Base64（`data-encoding="base64"`）で保存されます。
**このHTMLはデスクトップ版 SideTOCer では復元できません**（ブラウザ版では復元できます）。

また、`DecompressionStream` がないブラウザでは、デスクトップ版が出力した gzip 形式の HTML を
開いても復元できません。その場合は「開けません」ダイアログで理由が表示されます。

## キーボードショートカット

| キー | 動作 |
|---|---|
| `Ctrl + S` | 上書き保存（未保存なら保存先を選択） |
| `Ctrl + Shift + S` | 名前を付けて保存 |
| `Ctrl + O` | 開く |
| `Ctrl + F` | 検索 |
| `Ctrl + H` | 検索・置換 |
| `Esc` | 検索バー / ダイアログを閉じる |
| `Tab` | エディタにタブ文字を挿入 |

## ブラウザ対応

* **Chrome / Edge（推奨）**: 上書き保存、フォルダ選択、画像の書き出しに対応
* **Firefox / Safari**: 開く・保存はファイル選択 / ダウンロード方式。フォルダ関連機能は非対応
* `CompressionStream` / `DecompressionStream`: Chrome / Edge 80 以降、Firefox 113 以降、
  Safari 16.4 以降（iOS を含む）、Opera 67 以降、Samsung Internet 13 以降
* 非対応ブラウザでは HTML保存時に警告が表示され、出力した HTML はデスクトップ版で復元できません

## ローカル画像の扱い

ブラウザのセキュリティ制限により、Markdown に書かれた相対パスからローカルファイルを直接読むことはできません。
次のいずれかで画像を対応付けます。

1. 画像をエディタへ**ドラッグ＆ドロップ**、またはクリップボードから**貼り付け**
   → ファイル名で対応付け、プレビュー表示と HTML への Base64 埋め込みが行われます
2. エディタ上部の **「画像フォルダ」** でフォルダを選択
   → フォルダ内（サブフォルダ含む）の画像を相対パスで対応付けます
3. デスクトップ版が出力した HTML を開く
   → 埋め込み画像を復元し、そのままプレビュー・再出力できます

対応付けられない画像は、プレビューでは `🖼 パス` のプレースホルダとして表示されます。
HTML 出力時は元の相対パスのまま残るため、画像を同梱して配布する場合はご注意ください。

## デスクトップ版との記法の違い

Markdig（デスクトップ版）と markdown-it（ブラウザ版）の拡張機能の差異により、一部の記法は未対応です。

* **対応**: 見出し、強調、リンク、画像、リスト、タスクリスト、テーブル、コードブロック、引用、
  脚注、定義リスト、略語、下付き / 上付き、マーク、`++挿入++`、カスタムコンテナ（`:::`）、
  生 HTML、自動リンク、Mermaid
* **未対応（デスクトップ版のみ）**: 数式（`$...$` はそのまま表示）、アラートブロック（`> [!NOTE]`）、
  引用文献、フッター、メディアリンク、グリッドテーブル、図（Figures）、
  汎用属性（`{#id .class}` / `{width=...}`）、リスト拡張（英字・ローマ数字の連番）など

見出し ID は GitHub 風のスラッグ（小文字化・記号除去・空白を `-` に変換）で生成し、
重複時は `-1`, `-2` … を付けます（日本語見出しにも対応）。
デスクトップ版（Markdig）は日本語などの非 ASCII 文字を除去して `section` などにするため、
日本語見出しの ID は両版で異なります。TOC やページ内リンクは各版の中で完結します。

## ファイル構成

```
web/
  index.html            画面
  app.css               アプリ UI とプレビューのスタイル
  app.js                エディタ・変換・保存・復元などのロジック
  favicon.ico           タブ・ブックマーク用アイコン（16〜256px のマルチサイズ、デスクトップ版と同じ）
  apple-touch-icon.png  iPhone / iPad のホーム画面用アイコン（180×180）
  vendor/               markdown-it 本体とプラグイン（オフライン動作のため同梱）
```

## 使用ライブラリ

* [markdown-it](https://github.com/markdown-it/markdown-it)（MIT）と各プラグイン（MIT）— `vendor/` に同梱
* [mermaid](https://github.com/mermaid-js/mermaid)（MIT）— jsDelivr から読み込み
* [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP) / JetBrains Mono — Google Fonts から読み込み

Mermaid とフォントはネットワーク接続時に読み込まれます。オフラインの場合、Mermaid はコードブロックのまま表示されます。

## 注意事項

* 下書き（編集中の内容）はブラウザの `localStorage` に保存されます。共用のパソコンで利用する場合は、
  `クリア` で内容を消すか、ブラウザのサイトデータを削除してください。
* デスクトップ版と同様に、Markdown 内の生 HTML はそのままプレビュー・出力されます。
  信頼できない Markdown を開く際は注意してください。

## 🤝 寄付について

   このソフトを気に入っていただけた場合は、よろしければ以下の寄付先への支援をご検討ください。
<sub>本ソフトおよび制作者はリンク先の組織とは一切関係がございません。</sub>

- [寄付先一覧](https://otabihirohito.github.io/DonationDirectory/)
- [ランダム寄付先](https://otabihirohito.github.io/DonationDirectory/random.html)

## 📄 ライセンス

  このプロジェクトは **MITライセンス** のもとで公開されています。詳細は [LICENSE.txt](LICENSE.txt) をご覧ください。

---

 Created by 大度寛仁 / X (Twitter): [@OtabiHirohito](https://x.com/OtabiHirohito)

