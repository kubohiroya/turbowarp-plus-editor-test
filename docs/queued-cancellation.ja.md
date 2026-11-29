# 実行待ちのテストの取消

2026-11-29 JST。関連: [Editor #774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774)、
[#788](https://github.com/kubohiroya/turbowarp-plus-editor/issues/788)。
所有先は既存の `@kubohiroya/turbowarp-plus-editor-test`、
ブランチは `fix/test/queued-cancellation`、基点は main
`4cbc70e9430652d1b6d58577b306cce554d1aef0`（公開版0.6.1）。
本差分はローカルの未公開候補であり、公開版0.6.1には含まれない。

## 問題と変更

以前は、フレームが要求を受け付けたときではなく、待ち行列から取り出した時点で
AbortController を作っていた。ほかのテストが動いている間の stop を取りこぼし、
取消済みの要求でも拡張の準備と作品の読込・実行が始まった。
サーバーの破棄も待ち行列内の要求を取り消せなかった。
クライアントには完了後の abort listener が残り、古い signal から stop を送信できた。

要求の受理時に取消を登録する。stop は対象を待ち行列の実行対象から外し、
先行する処理を待たずに AbortError 相当の応答を1回返す。
VM の作成前・作成後・準備後に取消を検査する。
同じ ID を再使用した要求に対し、古い処理の結果通知や終了処理が干渉しないよう、
ID と controller の両方で所有を確認する。受理済み ID の重複 run は無視する。
送信元 window と origin の制限は維持する。

クライアントは成功・失敗・送信失敗・破棄で abort listener を解除する。
ready を待っている要求も取消・破棄でき、破棄後の要求は拒否する。
破棄時は送信済みの要求に stop を送り、すべての未完了要求を拒否する。
サーバー破棄後に遅れて返った準備・実行の結果は送信しない。

## 受け入れ基準と検証

- [x] 待ち行列から取り出す前に取り消した要求は VM を作成・準備しない。
- [x] 先行要求の準備が未完了でも、待機要求の取消を応答できる。
- [x] VM 作成・準備中の取消後、その処理が解決しても作品を読まない。
- [x] 同じ ID の再使用、重複要求、別 window/origin からの stop で対象が混線しない。
- [x] 破棄後の実行・遅延通知・完了済み signal からの stop を防ぐ。
- [x] 実 VM が実行中でも待機要求は準備されず、取消後の正常要求が成功する。
- [x] 既存のホスト・保存世代・拡張の承認境界を維持する。

```sh
npm run build
node --test test/test-frame.test.ts test/editor-host.test.ts test/frame-host.test.ts
TWPE_CHROME_EXECUTABLE=/path/to/chrome-headless-shell \
  node --test --test-timeout=60000 test/frame.browser.ts
```

build と対象 Node 33件（frame 20件、editor-host 6件、frame-host 7件）、
ヘッドレスブラウザー4件が成功。fail / cancelled / skip は0。
基点0.6.1のフレーム実装へ、今回追加した主要な再現ケース6件だけを当てると
6件すべてが想定どおり失敗し、プロセス終了コード1を確認した。

Node 26.7.0、TypeScript 6.0.3、Playwright 1.65.1、Chromium headless shell
revision 1255 を使用。Test Runtime 0.3.2 同梱の実 VM は
`e623546e0e173d70e0314d06d8a17bf84c72afeb`、GUI は
`b2e75a129546db48e6563f72c80a3d3d46d86fb5`。
ブラウザーでは親ページと iframe の実 postMessage、実 VM の継続中のテスト、
待機要求の取消、次のテストの成功を確認した。
Plus Editor 最新製品・Desktop の実 Electron IPC の新たな検証結果とは扱わない。
画面表示・OS入力は行っていない。

## 依存順と残件

本修正のレビュー・公開 → Editor の完全版固定 → 製品統合 → Desktop の固定更新の順。
新規パッケージ・依存版・保存形式・GUI 接続口・フラグは追加・変更しない。

取消応答は、既に始まった任意の `getVm` / `prepare` の非同期処理を強制終了する
保証ではない。先行処理が解決しなければ次の要求も同じ VM を使えず待ち続ける。
ホストの処理が始めた副作用は巻き戻さない。
テスト中の更新候補の保留、拡張インスタンス内部の完全な状態分離、
Desktop の compiler 取得・job 取消・cache lifecycle は別の残件である。
#774 / #784 / #788 は open を維持する。

## 切り戻し

公開前はこの差分を外す。採用後はパッケージ全体の固定を直前の検証済み版へ戻し、
Editor とその固定を使う Desktop renderer を再ビルドする。
作品・拡張バイト列・開発ソース・最後の正常 build を保持する。
今回の保存情報・公開 API・wire message type の変更はない。
