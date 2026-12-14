# TurboWarp Plus Editor Test

[English](README.md)

TurboWarp Plus Editor の作品の中に [TurboWarp-Test](https://github.com/kubohiroya/turbowarp-test) のブロックで書いたテストを実行する。製品の実行フレームは1件ごとに VM と実行文書を作り、作品、拡張インスタンス、実行文書のメモリ内の状態を初期化する。編集中の作品・取り消し履歴・スプライトの選択を保持する。結果は失敗した確かめるブロックとともに返し、CI 向けに JUnit XML にもできる。VM は構造的な型で受け取り、VM・GUI・React・Dockview を import しない。

設計: [turbowarp-plus-editor#774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774)

## 入口

| import | 内容 |
| --- | --- |
| `@kubohiroya/turbowarp-plus-editor-test/test-discovery` | `discoverTests(project)`。`project.json` の中のテストを `<ターゲット>/<ブロックID>` で指し、ターゲットごとの「テストの前に」ハットと、それが2つ以上あるターゲットを返す |
| `@kubohiroya/turbowarp-plus-editor-test/test-runner` | `runTests({vm, project, only, frameLimit, signal, onTestStart, onTestEnd})`。テストを実行して結果を返す |
| `@kubohiroya/turbowarp-plus-editor-test/test-run-view` | `createTestRunView(options)`。テスト実行画面（素の DOM）。`testRunMenuItem(locale, open)` はワークベンチの実行画面▼メニュー（`menuItems`）に足す項目、`testRunPanelRequest(options)` はワークベンチの `getDocumentWorkspace(vm).open()` で開く一時的なタブ |
| `@kubohiroya/turbowarp-plus-editor-test/test-frame` | テストを別の文書（iframe）で動かす。枠の中の `serveTestFrame(options)`、エディター側の `connectTestFrame(frame, options)`、同じページの VM で動かす `vmRunner(vm)` |
| `@kubohiroya/turbowarp-plus-editor-test/frame-host` | `startTestFrame(options)`。テストごとに文書と VM を作る製品向けフレーム |
| `@kubohiroya/turbowarp-plus-editor-test/editor-host` | `createTestRunEditor(ports)`。テスト実行画面のエディター側（メニュー項目、パネルか別窓、失敗の印、保存した SB3 のテスト実行）。[エディターとの接続](#エディターとの接続)を参照 |
| `@kubohiroya/turbowarp-plus-editor-test/junit` | `toJUnitXml(report, suiteName?)`。スプライト・ステージごとに suite、テストごとに case。`suiteName` は根の `testsuites` の名前（既定は `turbowarp-plus-editor-test`） |
| `@kubohiroya/turbowarp-plus-editor-test` | `editor-host` と `frame-host` 以外の上のすべてと、拡張との約束の定数（`TEST_EXTENSION_ID`・`TEST_HAT_OPCODE`・`SETUP_HAT_OPCODE`・`ASSERTION_EVENT`） |

## テストの動き方

1. 作品の写しを VM に読み込み、コンパイラーを切る。拡張の待機ブロックが条件をフレームごとに確かめ直せるのは、インタープリターだけだから。
2. テストのスプライト・ステージに「テストの前に」ハットがあれば、そのスクリプトを最後まで動かす。
3. テストのスクリプトを、`runtime._step()` 1回を1フレームとして、終わるか `frameLimit`（既定 3000）フレームに達するまで動かす。
4. この2つのスクリプトが出した記録を集め、すべてのスレッドを止める。

確かめるブロックが1つも失敗せずにスクリプトが終われば**成功**、失敗があれば**失敗**、フレームを使い切れば**時間切れ**、動かせなければ**エラー**（「テストの前に」が2つある、ブロックが例外を投げた）。緑の旗は押さない。

## テスト実行画面

専用の実行画面、作品のテスト、その結果を表示する。「すべて実行」と各テストの「実行」で始め、「止める」で止める。失敗した確かめるブロックは、比べた値を示し、「ブロックを表示」でエディターにそのブロックを表示するようホストに頼む。時間切れや動かせなかったテストは、その理由を示す。開いた時点でテストを一覧にし、テスト用の VM は実行を始めるときに作る。文言は `locale` に従い、日本語か英語にする。

ホストは、実行を始めるときに編集中の作品の写しを返す `getProject()`、テストを動かすものを作って実行画面を `stage` に置く `createRunner(stage)`、任意で `showBlock(target, blockId)` を渡す。`getProject()` が SB3 のアーカイブを返すときは、画面はそれを読めないので、その `project.json` を返す `listProject()` も渡す。渡せば実行前にテストを一覧にし、渡さなければ最初の実行で動いた順に一覧にする。同じページに使える VM があるホストは、代わりに `createVm(stage)` を渡せる。

`createTestRunView` は、コードから操作できるハンドルを返す。`element`（置く先の根の要素）、`refresh()`（作品のテストを一覧にし直す）、`runAll()`、`run(address)`（`<ターゲット>/<ブロックID>` で指した1件）、`stop()`、`dispose()`。オプションの `frameLimit` で、実行のフレーム数の上限を変えられる。`failureLabel(locale, record)` は、画面と失敗の印が使う、失敗した確かめるブロックの1行の説明を返す。

### 失敗の印

ホストが任意で `markFailures(marks)` を渡すと、画面は結果が変わるたびに、失敗した確かめるブロックの一覧（`{target, blockId, label}`。`label` は比べ方と期待・実際の値を `locale` の言葉で示す1行）を渡す。実行を始め直したときと画面を閉じたときは空の一覧を渡す。

`createTestRunEditor` はこれを使い、エディターが表示しているスプライト・ステージのコードで、失敗した確かめるブロックの輪郭を赤くし、「!」の印を付け、その上に `label` をツールチップで出す。別のスプライトのコードを表示すると、そのスプライトの失敗に付け直す。印は次の実行で消え、ブロックを編集しても残る。ホストは `navigation(vm).workspace()` で、表示中のコードの Blockly ワークスペース（`getBlockById(id).getSvgRoot()`）を渡す。渡さなければ印は付けない。VM の `editingTarget` と `workspaceUpdate` イベントで、表示中のコードとその切り替えを知る。

## エディターとの接続

`./editor-host` の `createTestRunEditor(ports)` は、実行画面をエディターにつなぐ。ホストが `ports` を渡す。`document()`、`frameURL(view)`（`startTestFrame` を動かすページの URL）、`zip`（JSZip の `loadAsync`）、`identities(vm)`（読み込んだ拡張の `{id, sha256, execution}`）、`openPanel(vm, request)`（`testRunPanelRequest` をワークスペースのタブとして開き、開けたかを返す）、`navigation(vm)`（`activate(targetId)`、`centerBlock(blockId)`、任意で `workspace()`）。返すもの:

- `connectTestRun(vm)`：エディターのワークスペースが VM につながったときに呼ぶ。`{dispose()}` を返し、これで VM と失敗の印を手放す。
- `testRunMenuItems(locale)`：実行画面▼メニューに足す項目。`connectTestRun` を呼ぶまでは空。選ぶと `openPanel` で画面を開き、`openPanel` が `false` を返したときは専用の別窓（`tw-plus-test-run`、760×560）で開く。「ブロックを表示」はスプライトを切り替えてそのブロックを中央に出す。
- `runSavedGenerationTests(document, archive, signal)`：保存した SB3 のテストを非表示のフレームで動かし、結果を返す。保存した世代には、編集中のエディターの拡張の承認を持ち込まない。拡張はサンドボックスの中でだけ動き、外で動くのは信頼済みカタログの TurboWarp-Test 拡張だけ。

`./frame-host` の `startTestFrame(options)` は、`window`、`createVM(canvas, policy)`、`identities(vm)`、`catalogURL`、`catalog`（`isTrustedCode(code)` と `isTrustedURLDigest(url, digest)`）、任意で `fetch` と `urls` を受け取る。`createTestFramePolicy(options)` は、テスト用の文書がどの拡張のコードを読んでよいかを決める `policy` を作る。このパッケージ自身の接続は[移管記録](EDITOR-MIGRATION.md)を参照。

## 別の文書でテストを動かす

拡張ローダーは各文書の central dispatch を1つの VM に結びつける。Editor はテスト用の iframe をステージに置き、`connectTestFrame(frame, {origin, context})` で作品の写し・選んだテスト・拡張の承認情報を送る。製品フレームの `startTestFrame` は非表示の子文書で一覧を作り、各ケースを別の表示用子文書で実行する。子文書は専用の VM に作品の写しを読み込み、渡された承認情報を適用する。Editor と実行フレームは、所定の窓と origin からのメッセージだけを受け付ける。

テストで動かす拡張は、Editor がその作品で動かしたものと同じ扱いにする。サンドボックスの内で動いたものは内で、利用者が承認してサンドボックスの外で動いたものだけを外で動かす。Plus の拡張の記録から読む拡張は、Editor が承認したのと同じ ID・同じ SHA-256 のときに限る。作品が URL で参照する拡張は、Editor が実際にサンドボックスの外で読んだ URL（VM のサービス名が `unsandboxed.` で始まるもの）のうち、作品が名指すものに限る。data URL は URL そのものが中身なので同じバイト列になる。https の URL は、Editor 自身と同じく URL で信頼する。保存した世代のテストには、この承認を持ち込まない。

実行待ちの要求を取り消すと、VM を作る前に `AbortError` を返す。製品フレームは終了・取消時に子文書を破棄する。取り消した子文書の準備が保留中でも、次の要求を開始できる。origin 共通のストレージや外部に生じた副作用の寿命は、VM や文書とは別になる。低水準の `serveTestFrame`、`runTests`、`vmRunner` に単一の VM を渡す構成では、その VM を再利用する。詳しくは [テストごとの実行状態の分離](docs/case-isolation.ja.md) を参照。

## ホストが用意するもの

- ランナーだけが動かす VM。フレームループは止めておく（`vm.start()` を呼ばない）。編集中の VM は使わない。
- その VM に読み込んだ TurboWarp-Test 拡張。
- 作品。編集画面のブロックに失敗の印を出すなら、`editorVm.toJSON(undefined, {allowOptimization: false})` を渡す。TurboWarp の既定の保存はブロックIDを付け直すので、記録のIDが編集画面のブロックと合わなくなる。アセットを取り直さずに済むよう、編集画面の storage をテスト用の VM にもつなぐ。

フレームは runtime の1歩で、壁時計の時間ではない。見た目の変化がないループは、TurboWarp と同じく1フレームに何回も回ることがあるので、フレームは拡張の待機ブロックで数える。

## 検証

`npm test` でビルドし、単体テストを実行する。`npm run test:browser` は、Editor が固定する VM（`@kubohiroya/turbowarp-plus-editor-test-runtime`）でランナーをヘッドレスの Chromium で動かす。CI でも両方を実行する。

## ライセンス

MPL-2.0

### テスト対象ビルドの記録

統合ホストは、実行時に `builds: [{extensionId, sha256}]` を渡すか、ビューの
`getRunSnapshot()` で作品と識別情報を一緒に取得できます。ローダーがその作品の
スナップショットに対して検証した成果物のダイジェストだけを渡します。
実行器は識別情報を複製し、レポートと各結果に記録します。あとから別のビルドを
使っても、表示される過去の結果は元のダイジェストのままです。
この識別情報は、拡張の読み込み・更新や承認を行うものではありません。

JUnit XML の各 `testcase` にも、結果が持つビルドだけを
`extension.<拡張ID>.sha256` プロパティとして記録します。以前のビルドでの成功を、
現在のビルドでの成功へ書き換えません。

テストごとの作品復元に失敗した場合は `status: "error"`、`reason: "project-load"`、
読み込んだビルドの識別情報を取得・検証できない場合は `reason: "build-identity"` として
記録し、後続テストを新しい作品の写しから実行します。どちらも実行したビルドは未確認なので、
予定していたビルドの識別情報へフォールバックしません。JUnit の `reason` プロパティと、
画面の日英の説明でもブロック実行時の `exception` と区別できます。
最初の作品読込で一覧を作れない場合は実行全体を拒否し、取消は個別のエラー結果へ変換しません。


### テスト実行のEditor/frameホスト（0.4.1）

`./editor-host・./frame-host` がVM接続の寿命、ZIPの検査、保存世代と拡張ID/SHAの照合、実行iframe/別窓、失敗ブロックの対象検索、検証済みlegacy Blob URLの破棄を担当します。配布元の値とnativeコールバックを渡して使用します。由来・依存順・切り戻しは [移管記録](EDITOR-MIGRATION.md) を参照してください。
