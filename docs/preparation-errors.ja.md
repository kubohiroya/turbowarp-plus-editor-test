# テスト準備エラーとビルド識別の記録

2026-11-29 JST。`main` の基点は `6c56d0d8a9f1ba36d91aa3affc5c65f07f6299a5`。
この文書は未公開候補の実装と検証記録であり、公開済み 0.6.0 の動作とは区別する。
関連: [Plus Editor #774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774)、
[#784](https://github.com/kubohiroya/turbowarp-plus-editor/issues/784)、
[#788](https://github.com/kubohiroya/turbowarp-plus-editor/issues/788)。

## 問題と変更

一覧を取得した後の `loadProject` と `getLoadedBuilds` は、以前は個別テストの
例外処理の外にあった。作品復元・拡張登録・ビルド識別の検査で例外が出ると、
そのテストの結果を通知せず、後続テストも走らない。取消時にも部分的な実行を停止しなかった。

準備を個別テストの例外処理と終了処理に含めた。

| 失敗した段階 | 結果 | ビルド識別 |
| --- | --- | --- |
| テストごとの作品復元 | `error` / `project-load` | 記録しない |
| 読み込んだビルドの識別情報の取得・検証 | `error` / `build-identity` | 予定値へフォールバックしない |
| ブロックの実行 | 既存の `error` / `exception` | 取得できた実行対象を維持 |

部分的なスレッドを停止し、登録した assertion listener を解除してから、次のテストの
作品を読み込む。取消はエラー結果へ変換せず呼出元へ伝える。一覧取得前の最初の読込に
失敗した場合は、テストを特定できないため従来どおり実行全体を拒否する。

JUnit XML の各 `testcase` は `reason` と `extension.<拡張ID>.sha256` を
プロパティに記録する。結果自身の識別情報だけを使い、レポート全体の値から補わない。
全結果のビルドを確認でき、かつ一致するときだけ、レポート全体にも識別情報を付ける。
エディターの画面でも日英で準備エラーを区別する。

## 受け入れ基準と検証

- [x] 復元失敗のテストを1件のエラーとして通知し、次のテストを実行できる。
- [x] ビルド識別の取得失敗・不正値は、予定していた成果物の成功として記録されない。
- [x] 準備が成功・失敗のどちらで終わっても、取消時に停止し、個別エラーを作らない。
- [x] JUnit に以前の成功・新しいビルドでの失敗・準備エラーを混在させても、各結果の対象を保持する。
- [x] 日英の説明を表示し、例外メッセージを HTML として解釈しない。
- [x] 正常な個別・全件実行、分離、緑の旗の不実行、取消、既存のビルド表示を維持する。

独立した worktree で `npm ci --ignore-scripts --offline --no-audit --no-fund` を使用。
Node 26.7.0、TypeScript 6.0.3、Playwright 1.65.1、jsdom 26.1.0。

```sh
npm run build
node --test test/runner-preparation.test.ts test/test-frame.test.ts test/junit.test.ts
TWPE_CHROME_EXECUTABLE=/path/to/chrome-headless-shell \
  node --test --test-timeout=60000 test/runner.browser.ts test/view.browser.ts
```

build 成功。対象 Node テスト20件、ヘッドレスのブラウザーテスト13件が成功し、
fail / cancelled / skip はすべて0。修正前の runner に新しい最初の9件を当てると、
想定どおり7件が失敗した。候補の生成物へ戻して検証を完了した。

ブラウザーはインストール済み Chromium headless shell（cache revision 1255）を使用し、
画面表示・OS入力を行っていない。最初の制限環境ではローカルサーバーの準備が完了せず
中断したが、ローカルHTTPとヘッドレス実行を許可した環境で上の検証は成功した。

最小VMは固定した Test Runtime 0.3.2 の同梱物を使った。
同梱 build-info の VM は `e623546e0e173d70e0314d06d8a17bf84c72afeb`、
GUI は `b2e75a129546db48e6563f72c80a3d3d46d86fb5`。
Plus Editor 最新製品・Desktop 固定 renderer の検証とは扱わない。
復元失敗と識別取得失敗は境界で注入し、その後の正常テストは実VMで実行した。

## 依存順と残る受け入れ

所有パッケージでの修正 → レビュー・公開版 → Plus Editor の完全版固定 →
同じ Scratch テストを使う製品統合 → Desktop の固定 renderer と成果物の版照合、の順とする。
新規パッケージ、GUI 接続口、機能フラグ、依存版、保存形式は追加・変更していない。

この差分は、#774 の準備エラーの構造化、#784 の外部拡張で確認できた成果物の識別、
#788 の旧版の成功・準備エラー・検証失敗の区別を支える。3つの親 Issue は継続する。
更新候補をテスト中に保留する経路、拡張インスタンス内部まで含む状態分離、
外部拡張の準備・反映・保存情報全体、Desktop watch・実IPC・各OSの受け入れは
この検証の完了範囲に含めない。コンパイル失敗を本ランナーが扱う設計にも変更していない。

## 切り戻し

公開前はこの差分を外す。採用後は本パッケージの固定を直前の検証済み版へ戻し、
Plus Editor 側を再ビルドする。作品・拡張のバイト列・開発ソースには変更しない。
新しい `reason` を持つ結果は同じ版のビューで表示する。旧ビューは追加理由を知らないため、
新旧の runner とビューを混在させずパッケージ単位で戻す。
