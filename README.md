# TurboWarp Plus Editor Test

[日本語](README.ja.md)

Runs tests written in a TurboWarp Plus Editor project with the [TurboWarp-Test](https://github.com/kubohiroya/turbowarp-test) blocks. In the product test frame, each case gets a fresh VM and document. This resets project state and in-memory state belonging to the test document and its extension instances. The editor's project, undo history and selection are preserved. Results include failed assertion blocks and can be exported as JUnit XML. This package types the VM structurally and imports no VM, GUI, React or Dockview.

Design: [turbowarp-plus-editor#774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774).

## Entry points

| Import | Contents |
| --- | --- |
| `@kubohiroya/turbowarp-plus-editor-test/test-discovery` | `discoverTests(project)`: the tests in a `project.json`, addressed as `<target>/<block ID>`, with each target's "before each test" hat and the targets that have more than one |
| `@kubohiroya/turbowarp-plus-editor-test/test-runner` | `runTests({vm, project, only, frameLimit, signal, onTestStart, onTestEnd})`: runs the tests and returns a report |
| `@kubohiroya/turbowarp-plus-editor-test/test-run-view` | `createTestRunView(options)`: the test run view, plain DOM. `testRunMenuItem(locale, open)`: the item for the workbench's run view ▼ menu (`menuItems`). `testRunPanelRequest(options)`: the view as a transient workspace tab, for the workbench's `getDocumentWorkspace(vm).open()` |
| `@kubohiroya/turbowarp-plus-editor-test/test-frame` | Running tests in a frame of their own: `serveTestFrame(options)` inside the frame, `connectTestFrame(frame, options)` on the editor's side, and `vmRunner(vm)` for a VM of the same page |
| `@kubohiroya/turbowarp-plus-editor-test/frame-host` | `startTestFrame(options)`: the product frame, with a fresh document and VM per test |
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

The extension loader binds one VM to each document's central dispatch. The editor places a frame in the test stage and sends its project snapshot, selected tests and extension approval context through `connectTestFrame(frame, {origin, context})`. The product frame uses `startTestFrame` to discover tests in one hidden child document and to run each case in its own visible child document. Each child loads the snapshot into its own VM and applies the supplied context. The editor and coordinator only accept messages from their expected peer and origin.

The tests run each extension the way the Editor ran it for that project: inside the sandbox if it ran there, and outside only if its person approved that. An extension read from the Plus extension record runs outside only with the same ID and SHA-256 the Editor approved. An extension the project names by URL runs outside only when the Editor actually loaded that URL outside the sandbox (its VM service name starts with `unsandboxed.`) and the project names it; a data: URL is its own bytes, while an https URL is trusted by URL, as the Editor itself does. A saved generation carries none of these approvals.

Aborting a queued request rejects it with `AbortError` before it creates a VM. The product frame removes the active child on completion or cancellation and can take the next request while the canceled child's preparation is pending. This resets the VM and document; shared services such as origin storage and external effects remain outside its lifetime. Hosts using the low-level `serveTestFrame`, `runTests` or `vmRunner` with one supplied VM still reuse that VM. See the [frame isolation record](docs/case-isolation.ja.md).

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
