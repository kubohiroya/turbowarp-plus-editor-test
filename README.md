# TurboWarp Plus Editor Test

[日本語](README.ja.md)

Runs the tests written inside a TurboWarp Plus Editor project with the [TurboWarp-Test](https://github.com/kubohiroya/turbowarp-test) blocks. Every test reloads a fresh copy of the project on a dedicated test VM, leaving the editor's project, undo history and selection untouched. This restores state saved in the project; it does not guarantee a reset of state held inside extension instances on the reused VM. Results come back per test, with the check block that failed, and as JUnit XML for CI. This package types the VM structurally and imports no VM, GUI, React or Dockview.

Design: [turbowarp-plus-editor#774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774).

## Entry points

| Import | Contents |
| --- | --- |
| `@kubohiroya/turbowarp-plus-editor-test/test-discovery` | `discoverTests(project)`: the tests in a `project.json`, addressed as `<target>/<block ID>`, with each target's "before each test" hat and the targets that have more than one |
| `@kubohiroya/turbowarp-plus-editor-test/test-runner` | `runTests({vm, project, only, frameLimit, signal, onTestStart, onTestEnd})`: runs the tests and returns a report |
| `@kubohiroya/turbowarp-plus-editor-test/test-run-view` | `createTestRunView(options)`: the test run view, plain DOM. `testRunMenuItem(locale, open)`: the item for the workbench's run view ▼ menu (`menuItems`). `testRunPanelRequest(options)`: the view as a transient workspace tab, for the workbench's `getDocumentWorkspace(vm).open()` |
| `@kubohiroya/turbowarp-plus-editor-test/test-frame` | Running tests in a frame of their own: `serveTestFrame(options)` inside the frame, `connectTestFrame(frame, options)` on the editor's side, and `vmRunner(vm)` for a VM of the same page |
| `@kubohiroya/turbowarp-plus-editor-test/junit` | `toJUnitXml(report)`: one suite per sprite or stage, one case per test |
| `@kubohiroya/turbowarp-plus-editor-test` | All of the above, and the extension's protocol constants |

## How a test runs

1. The runner loads a fresh copy of the project into its VM, with the compiler off: the extension's waits check their condition again in each frame only in the interpreter.
2. If the test's sprite or stage has a "before each test" hat, that script runs to its end.
3. The test script runs, one frame per `runtime._step()`, until it ends or reaches `frameLimit` frames (3000 by default).
4. The runner keeps the records the extension emits for these two scripts and stops every thread.

A test **passed** when its script ended with no failed check, **failed** when a check failed, **timed out** when it ran out of frames, and is an **error** when it could not run: its target has two "before each test" hats, or a block threw. The green flag is never pressed.

## The test run view

The view shows a stage of its own, the project's tests and their results. **Run all** and each test's **Run** button start a run; **Stop** ends it. A failed check shows what it compared, and **Show block** asks the host to show that block in the editor. A test that timed out or could not run shows why. The view lists the tests as soon as it opens, and creates the test VM only when a run starts. Its text is Japanese or English, following `locale`.

The host passes `getProject()`, which returns a copy of the editor's project when a run starts, `createRunner(stage)`, which creates what runs the tests and puts its stage into `stage`, and optionally `showBlock(target, blockId)`. When `getProject()` returns an SB3 archive, which the view cannot read, pass `listProject()` with its `project.json` too, so that the view lists the tests before they run; otherwise it lists them as the first run starts them. A host that already has a spare VM in the page can pass `createVm(stage)` instead.

### Failure marks

A host can also pass `markFailures(marks)`. Whenever the results change, the view passes the checks that failed as `{target, blockId, label}`, where `label` is one line in the view's language saying how the check compared and the expected and actual values. It passes an empty list when a run starts over the results and when the view closes.

`createTestRunEditor` uses it to mark the failed checks in the code the editor shows: a red outline, a "!" badge, and `label` as the badge's tooltip. When the editor shows another sprite's code, the marks move to that sprite's failures. They stay through edits until the next run. The host passes the Blockly workspace of the code shown through `navigation(vm).workspace()` (`getBlockById(id).getSvgRoot()`); without it no marks are drawn. The VM's `editingTarget` and its `workspaceUpdate` event tell which code is shown and when it changes.

## Running tests in a frame

A page holds only one VM that can load extensions through the extension loader, because the loader takes over the page's central dispatch for it, and in the editor that is the editor's VM. So the editor runs tests in a frame of their own. The frame creates its VM and extension host and calls `serveTestFrame({window, origin, getVm, prepare})`; the editor puts the frame into the view's stage and passes `connectTestFrame(frame, {origin, context})` as the runner. Each run sends the project, the chosen tests and `context()`, such as the digests of the extension code the editor has loaded, which the frame's `prepare(context, vm)` applies before the run, so that the frame runs only that code. Both sides ignore messages from any other window or origin.

The tests run each extension the way the Editor ran it for that project: inside the sandbox if it ran there, and outside only if its person approved that. An extension read from the Plus extension record runs outside only with the same ID and SHA-256 the Editor approved. An extension the project names by URL runs outside only when the Editor actually loaded that URL outside the sandbox (its VM service name starts with `unsandboxed.`) and the project names it; a data: URL is its own bytes, while an https URL is trusted by URL, as the Editor itself does. A saved generation carries none of these approvals.

Aborting a request also cancels it while queued: it rejects with `AbortError` without starting VM creation, preparation or project loading. VM creation or preparation already in progress is allowed to finish, then cancellation prevents project loading. Disposing the client stops sent requests and rejects waiting and future requests. The next request still waits for earlier work to finish before using the same VM. See the [cancellation record](docs/queued-cancellation.ja.md) for scope and verification.

## What the host provides

- A VM the runner drives alone, with its frame loop stopped (`vm.start()` not called). Not the editor's VM.
- The TurboWarp-Test extension loaded in that VM, since the project uses its blocks.
- The project. To mark failures on the editor's blocks, pass `editorVm.toJSON(undefined, {allowOptimization: false})`: TurboWarp's default serialization renumbers block IDs, and then the IDs in the records would not match the editor's blocks. Attach the editor's storage to the test VM so that the assets load without a download.

Frames are runtime steps, not wall-clock time. A loop with no visual change can run more than once per frame, as it does in TurboWarp, so count frames with the extension's waits rather than by such loops.

## Verification

`npm test` builds the package and runs the unit tests. `npm run test:browser` runs the runner on the Editor's pinned VM (`@kubohiroya/turbowarp-plus-editor-test-runtime`) in headless Chromium. CI runs both.

## License

MPL-2.0.

### Build attribution

An integrating host can pass `builds: [{extensionId, sha256}]` to a run, or expose
`getRunSnapshot()` on the view to capture the project and identities together.
Supply only artifact digests verified by the loader for that snapshot. The runner
copies them and attaches them to that run's report and each result. The view
shows each result's own digests even when a later run uses a different build.
The identities are not authorization and do not load, update or grant trust to
an extension.

Each JUnit `testcase` records its own build digests as `extension.<extensionId>.sha256`
properties. A success from an earlier build keeps that build's identity.

Per-test restore failures produce `status: "error"` with `reason: "project-load"`;
failure to read or validate the loaded build identities produces `reason: "build-identity"`.
Neither falls back to an intended build identity. The runner stops partial execution
and continues with the next fresh project copy. The view explains these separately
from block execution exceptions in both languages, and JUnit carries the `reason` property.
Failure of the initial discovery load still rejects the run; cancellation propagates
without becoming a test error.
