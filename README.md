# SideTOCer

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![.NET](https://img.shields.io/badge/.NET-8.0-blue.svg)](https://dotnet.microsoft.com/download/dotnet/8.0)

**SideTOCer** は、Markdown を HTML に変換しながら、自動でTOC（目次）作成や見出し番号振りなど便利機能を付与できるデスクトップアプリです。
Markdown 編集機能も一通り備えています。

デスクトップ版に加えて、ビルド不要でブラウザ上で動作する[ブラウザ版](https://OtabiHirohito.github.io/SideTOCer/)も同梱しています。

![スクリーンショット](./screenshot1.png)

## 🚀 主な機能

### HTML変換

* **TOC 付与**: 自動で見出しから目次を作成して、サイドバー目次付きHTML として出力します。
* **自動採番**: 見出し番号を振ります。H1 起点 / H2 起点を切り替え可能です。
* **アコーディオン一括操作**: `details` 要素をまとめて開く / 閉じるボタンを設置します。
* **ダークモード**: アプリ全体やHTMLをダークモードで表示できます。
* **画像縮小**: 埋め込まれた画像を縮小できます。
* **画像ライトボックス**: 画像をクリックすると拡大表示できます。リンク付き画像は通常のリンク動作を優先します。
* **Mermaid 記法対応**: ` ```mermaid ` で記述されたダイアグラム（フローチャートやシーケンス図など）を自動でレンダリングして HTML に埋め込み・プレビュー表示できます。
* **再編集用のMarkdown埋め込み**: 出力したHTMLにはMarkdown原本をgzip+Base64で埋め込み、画像には元パスを記録します。ブラウザでの表示はそのままに、後からMarkdownと画像へ復元できます。

### MD編集機能

* **Markdown 編集**: 変換前の Markdown をそのまま編集できます。
* **ドラッグ＆ドロップ対応**: Markdownファイルを直接ドロップでもファイルを開けます。
* **検索・置換**: `Ctrl + F` で検索、`Ctrl + H` で置換ができます。
*  **ハイライト**: プレビュー側の文をドラッグ選択することでエディター側がハイライトされます。
* **画像埋め込み**: ローカル画像を Markdown にドロップして、相対パスとして挿入できます。
* **CSV ↔ Markdown テーブル変換**: CSV と Markdown テーブルを相互変換するツールを内蔵しています。
* **未保存の保護**: 未保存の変更がある状態で別のMarkdownやHTMLを開くとき、保存するか確認します。
* **HTMLから復元**: SideTOCerで出力したHTMLを `開く` で選択すると、埋め込まれたMarkdownを復元して編集を再開できます。確認ダイアログで「はい」を選ぶとBase64画像もHTMLの隣へ書き出し（既存ファイルは上書きしません）、「いいえ」を選ぶとMarkdownのみ復元します。

## 🌐 ブラウザ版

[ブラウザ版](https://github.com/OtabiHirohito/SideTOCer/tree/master/web)  
Markdown 編集・プレビュー・目次・検索置換・CSV変換・画像ドロップ・HTML出力に加え、
デスクトップ版と相互互換の「HTMLからMarkdownを復元」に対応しています。

### 起動方法

```bash
# リポジトリのルートで
python -m http.server 8000 -d web
# → http://localhost:8000/
```

`web/index.html` を直接開くこともできます（一部の保存機能がダウンロード方式になります）。
GitHub Pages で公開する場合は、**Settings → Pages** で `main` ブランチの `/web` フォルダを指定してください。

Chrome / Edge では上書き保存や画像フォルダの読み込み・書き出しも利用できます。
なお、`CompressionStream` に対応していない古いブラウザでは HTML保存時に互換性の警告が表示され、
出力した HTML はデスクトップ版では復元できません（ブラウザ版では復元できます）。
詳しい機能一覧・記法の違い・制限事項は [ブラウザ版README.md](./web/README.md) をご覧ください。

## 📋 動作要件（デスクトップ版）

* **OS**: Windows 10 / 11 (64bit)
* **ランタイム**: [.NET 8.0 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0)
* **追加要件**: Microsoft Edge WebView2 Runtime

## 🛠 使い方

1. `SideTOCer.exe` を実行します。
2. Markdown を左側のエディタに入力するか、`開く` で既存ファイルを読み込みます。
3. 右側のプレビューで内容を確認します。
4. 必要に応じて、見出し番号振り、ダークモード、アコーディオン一括操作、上に戻るボタン、画像縮小を切り替えます。
5. `HTML保存` で、目次付きのHTMLを出力します。
6. 出力したHTMLを再編集したい場合は、`開く` でそのHTMLを選択するとMarkdownが復元されます。画像を保存するか確認されるので、「はい」でHTMLの隣へ書き出し、「いいえ」ならMarkdownのみ復元します（受け取った相手も同様に編集できます）。

## 📦 インストール / 開発

### インストール方法

1. 以下のリンクから最新の `SideTOCer.zip` をダウンロードします。

   [SideTOCer.zip をダウンロード](https://github.com/OtabiHirohito/SideTOCer/releases)

2. ダウンロードしたZIPファイルを任意の場所に展開します。
3. 展開したフォルダー内の `SideTOCer.exe` を実行します。

4. 初回起動時に WebView2 Runtime の導入が求められる場合があります。

### ビルド方法

1. [Visual Studio 2022](https://visualstudio.microsoft.com/ja/vs/) または [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0) をインストールします。
2. リポジトリをクローンします。

   ```bash
   git clone https://github.com/OtabiHirohito/SideTOCer.git
   ```

3. ソリューションファイル `SideTOCer.sln` を開いてビルドするか、コマンドラインで以下を実行します。

   ```bash
   dotnet build
   ```

## 🤝 寄付について

   このソフトを気に入っていただけた場合は、よろしければ以下の寄付先への支援をご検討ください。
<sub>本ソフトおよび制作者はリンク先の組織とは一切関係がございません。</sub>

- [寄付先一覧](https://otabihirohito.github.io/DonationDirectory/)
- [ランダム寄付先](https://otabihirohito.github.io/DonationDirectory/random.html)

## 📄 ライセンス

このプロジェクトは **MITライセンス** のもとで公開されています。詳細は [LICENSE.txt](LICENSE.txt) をご覧ください。

---

Created by 大度寛仁 / X (Twitter): [@OtabiHirohito](https://x.com/OtabiHirohito)
