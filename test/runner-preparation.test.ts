import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {runTests, type RunnerVM, type TestResult} from '../dist/test-runner.js';
import {toJUnitXml} from '../dist/junit.js';
import {createTestRunView} from '../dist/test-run-view.js';

const builds = [{extensionId: 'typedclamp', sha256: 'a'.repeat(64)}];
const project = {targets: [{name: 'Stage', blocks: {
    first: {opcode: 'kubohiroyatest_whentest', topLevel: true},
    second: {opcode: 'kubohiroyatest_whentest', topLevel: true}
}}]};

/** Exercise the runner's load and cleanup boundary without running extension code. */
function harness() {
    const listeners = new Map<string, unknown>();
    const scripts: string[] = [];
    let loads = 0;
    let stops = 0;
    const target = {id: 'stage', isStage: true, isOriginal: true, getName: () => 'Stage'};
    const vm: RunnerVM = {
        runtime: {
            targets: [target], threads: [],
            _step() { vm.runtime.threads.length = 0; },
            toggleScript(topBlock, {target}) {
                scripts.push(topBlock);
                vm.runtime.threads.push({topBlock, target});
            },
            on(event, listener) { listeners.set(event, listener); },
            removeListener(event) { listeners.delete(event); },
            stopAll() { stops++; vm.runtime.threads.length = 0; }
        },
        async loadProject() { loads++; },
        toJSON: () => JSON.stringify(project),
        setCompilerOptions() {}
    };
    return {vm, listeners, scripts, get loads() { return loads; }, get stops() { return stops; }};
}

test('a failed per-test restore is an error, cleans partial state, and lets the next test run', async () => {
    const h = harness();
    const load = h.vm.loadProject;
    h.vm.loadProject = async snapshot => {
        // A failed loader may have already created threads. Stop them before the next restore.
        assert.equal(h.vm.runtime.threads.length, 0);
        await load(snapshot);
        if (h.loads === 2) {
            h.vm.runtime.threads.push({topBlock: 'partial-load', target: h.vm.runtime.targets[0]});
            throw new Error('Extension registration failed');
        }
    };
    const ended: TestResult[] = [];
    const report = await runTests({vm: h.vm, project, builds, onTestEnd: result => ended.push(result)});
    assert.deepEqual(report.results.map(result => [result.address, result.status, result.reason]), [
        ['Stage/first', 'error', 'project-load'], ['Stage/second', 'passed', undefined]
    ]);
    assert.deepEqual(ended, report.results);
    assert.deepEqual(report.counts, {passed: 1, failed: 0, 'timed-out': 0, error: 1});
    assert.equal(report.ok, false);
    assert.equal(report.results[0].builds, undefined, 'never attribute an artifact that failed to load');
    assert.deepEqual(report.results[1].builds, builds);
    assert.equal(report.builds, undefined, 'the whole report cannot claim every test loaded that build');
    assert.deepEqual(h.scripts, ['second']);
    assert.equal(h.stops, 2);
    assert.equal(h.listeners.size, 0);
    const junit = toJUnitXml(report);
    assert.match(junit, /tests="2" failures="0" errors="1"/);
    assert.match(junit, /<error type="error" message="Extension registration failed"\/>/);
    assert.match(junit, /name="second"/);
});

for (const failure of ['reject', 'invalid'] as const) {
    test(`a ${failure} build identity cannot fall back to an intended build or stop later tests`, async () => {
        const h = harness();
        let reads = 0;
        const report = await runTests({vm: h.vm, project, builds, getLoadedBuilds() {
            if (++reads === 1) {
                if (failure === 'reject') throw new Error('Identity unavailable');
                return [{extensionId: 'typedclamp', sha256: 'invalid'}];
            }
            return builds;
        }});
        assert.deepEqual(report.results.map(result => [result.status, result.reason]),
            [['error', 'build-identity'], ['passed', undefined]]);
        assert.equal(report.results[0].builds, undefined);
        assert.deepEqual(report.results[1].builds, builds);
        assert.equal(report.builds, undefined);
        assert.deepEqual(h.scripts, ['second']);
        assert.equal(h.stops, 2);
        assert.equal(h.listeners.size, 0);
    });
}

for (const phase of ['load', 'identity'] as const) for (const rejects of [false, true]) {
    test(`cancellation during ${phase} (${rejects ? 'rejected' : 'resolved'}) cleans up and emits no error result`, async () => {
        const h = harness();
        const controller = new AbortController();
        const reason = new Error('Cancelled by the host');
        const load = h.vm.loadProject;
        h.vm.loadProject = async snapshot => {
            await load(snapshot);
            if (phase === 'load' && h.loads === 2) {
                controller.abort(reason);
                if (rejects) throw reason;
            }
        };
        const ended: TestResult[] = [];
        await assert.rejects(runTests({vm: h.vm, project, signal: controller.signal,
            getLoadedBuilds() {
                controller.abort(reason);
                if (rejects) throw reason;
                return builds;
            }, onTestEnd: result => ended.push(result)}), error => error === reason);
        assert.deepEqual(ended, []);
        assert.deepEqual(h.scripts, []);
        assert.equal(h.stops, 1);
        assert.equal(h.listeners.size, 0);
    });
}

test('a failed discovery load still rejects because no tests can be enumerated', async () => {
    const h = harness();
    h.vm.loadProject = async () => { throw new Error('Invalid archive'); };
    await assert.rejects(runTests({vm: h.vm, project}), /Invalid archive/);
    assert.deepEqual(h.scripts, []);
});

test('successful fallback attribution remains on both results and the report', async () => {
    const h = harness();
    const report = await runTests({vm: h.vm, project, builds});
    assert.equal(report.ok, true);
    assert.deepEqual(report.builds, builds);
    assert.deepEqual(report.results.map(result => result.builds), [builds, builds]);
});

for (const locale of ['ja', 'en']) {
    test(`the ${locale} view distinguishes restore and identity errors and escapes their messages`, async () => {
        const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
        const h = harness();
        const load = h.vm.loadProject;
        const message = '<img src=x onerror=alert(1)>';
        h.vm.loadProject = async snapshot => {
            await load(snapshot);
            if (h.loads === 2) throw new Error(message);
        };
        const view = createTestRunView({document: dom.window.document, locale, getProject: () => project,
            createRunner: () => ({run: request => runTests({...request, vm: h.vm, getLoadedBuilds() {
                throw new Error(message);
            }})})});
        try {
            await view.runAll();
            const messages = [...view.element.querySelectorAll('.twpe-test-run__message')].map(item => item.textContent);
            assert.deepEqual(messages, locale === 'ja' ? [
                `テスト用の作品を復元できませんでした: ${message}`,
                `テスト対象のビルドを確認できませんでした: ${message}`
            ] : [
                `Could not restore the test project: ${message}`,
                `Could not identify the tested build: ${message}`
            ]);
            assert.equal(view.element.querySelector('img'), null);
            assert.equal(view.element.querySelectorAll('[data-status="error"]').length, 2);
        } finally {
            view.dispose();
            dom.window.close();
        }
    });
}
