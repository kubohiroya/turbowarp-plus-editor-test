// SPDX-License-Identifier: MPL-2.0
/**
 * Runs a project's tests on a VM of its own. Every test starts from a fresh copy of the project and runs the
 * target's "before each test" hat first. The runner steps the VM in the interpreter and collects assertions.
 *
 * The VM must be one the runner drives alone: not the editor's, and with its frame loop stopped.
 */
import {ASSERTION_EVENT, captureTestBuilds, type AssertionRecord, type TestBuildIdentity} from './protocol.ts';
import {discoverTests, type DiscoveredTest, type TestDiscovery} from './test-discovery.ts';

export interface RunnerTarget {
    id: string;
    isOriginal: boolean;
    isStage: boolean;
    getName(): string;
}

export interface RunnerThread {
    topBlock: string;
    target: unknown;
    status?: number;
}

export interface RunnerVM {
    runtime: {
        targets: RunnerTarget[];
        threads: RunnerThread[];
        frameLoop?: {running?: boolean};
        _step(): void;
        on(event: string, listener: (record: AssertionRecord) => void): void;
        removeListener(event: string, listener: (record: AssertionRecord) => void): void;
        toggleScript(topBlockId: string, options: {target: RunnerTarget}): void;
        stopAll(): void;
    };
    loadProject(project: ArrayBuffer | string | object): Promise<unknown>;
    toJSON(targetId?: string, options?: {allowOptimization?: boolean}): string;
    setCompilerOptions(options: {enabled: boolean}): void;
}

export type TestStatus = 'passed' | 'failed' | 'timed-out' | 'error';

/** Why a test timed out or could not run, for a view to put in its own words. */
export type TestFailureReason = 'duplicate-setups' | 'missing-target' | 'setup-timed-out' | 'timed-out' |
    'project-load' | 'build-identity' | 'exception';

export interface TestResult extends DiscoveredTest {
    status: TestStatus;
    /** Frames the test itself ran, after its "before each test" hat. */
    frames: number;
    /** Every check the test and its "before each test" hat made, in order. */
    assertions: AssertionRecord[];
    /** Why the test timed out or could not run, in English, as JUnit XML carries it. */
    message?: string;
    reason?: TestFailureReason;
    durationMs: number;
    /** Host-attributed executable artifacts of this snapshot, not the currently loaded build. */
    builds?: readonly TestBuildIdentity[];
}

export interface TestRunReport {
    results: TestResult[];
    builds?: readonly TestBuildIdentity[];
    counts: Record<TestStatus, number>;
    /** Whether every test that ran passed. */
    ok: boolean;
}

export interface RunTestsOptions {
    vm: RunnerVM;
    /**
     * The project to copy for every test: an SB3 file, or its `project.json` as text or an object. To mark failures
     * on the editor's blocks, pass `editorVm.toJSON(undefined, {allowOptimization: false})` and attach the editor's
     * storage to the test VM, so that the block IDs match and the assets load without a download.
     */
    project: ArrayBuffer | string | object;
    /** From the same snapshot as project. This is attribution, never a grant to load an extension. */
    builds?: readonly TestBuildIdentity[];
    /** Read actual VM build identities after each test snapshot loads; authoritative when available. */
    getLoadedBuilds?(vm: RunnerVM): readonly TestBuildIdentity[] | undefined | Promise<readonly TestBuildIdentity[] | undefined>;
    /** Addresses (`<target>/<block ID>`) of the tests to run. All tests run when omitted. */
    only?: readonly string[];
    /** Frames a test, or a "before each test" hat, may run before it counts as timed out. */
    frameLimit?: number;
    signal?: AbortSignal;
    onTestStart?(test: DiscoveredTest): void;
    onTestEnd?(result: TestResult): void;
}

export const DEFAULT_FRAME_LIMIT = 3000;
const STATUS_DONE = 4;

/** A macrotask, so that promises, timers and the page stay alive between frames. */
const nextTask = () => new Promise<void>(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
    };
    channel.port2.postMessage(null);
});

const copyOf = (project: ArrayBuffer | string | object) =>
    project instanceof ArrayBuffer ? project.slice(0) : typeof project === 'string' ? project : structuredClone(project);

interface SelectedTest {
    test: DiscoveredTest;
    setup?: string;
    duplicateSetup: boolean;
}

function assertIdle(vm: RunnerVM) {
    if (vm.runtime.frameLoop?.running) {
        throw new Error('The test VM must not run its frame loop; the runner steps it.');
    }
}

/** @internal */
export async function discoverVmTests(vm: RunnerVM, project: RunTestsOptions['project'], signal?: AbortSignal) {
    assertIdle(vm);
    signal?.throwIfAborted();
    await vm.loadProject(copyOf(project));
    signal?.throwIfAborted();
    // The optimized serializer changes block IDs, which the editor uses to mark assertion failures.
    return discoverTests(vm.toJSON(undefined, {allowOptimization: false}));
}

/** @internal */
export function selectTests({tests, setups, duplicateSetups}: TestDiscovery, only?: readonly string[]): SelectedTest[] {
    const selected = only ? only.map(address => {
        const test = tests.find(candidate => candidate.address === address);
        if (!test) throw new Error(`No test at ${address}.`);
        return test;
    }) : tests;
    return selected.map(test => ({
        test,
        setup: Object.hasOwn(setups, test.target) ? setups[test.target] : undefined,
        duplicateSetup: Object.hasOwn(duplicateSetups, test.target)
    }));
}

function findTarget(vm: RunnerVM, name: string): RunnerTarget | undefined {
    return vm.runtime.targets.find(target => target.isOriginal && target.getName() === name);
}

function isRunning(vm: RunnerVM, topBlockId: string, target: RunnerTarget): boolean {
    return vm.runtime.threads.some(thread =>
        thread.topBlock === topBlockId && thread.target === target && thread.status !== STATUS_DONE);
}

/** Starts one script and steps until it ends. Returns the frames it took, or null when it ran out of frames. */
async function runScript(vm: RunnerVM, topBlockId: string, target: RunnerTarget, frameLimit: number,
    signal?: AbortSignal): Promise<number | null> {
    vm.runtime.toggleScript(topBlockId, {target});
    for (let frame = 1; frame <= frameLimit; frame++) {
        signal?.throwIfAborted();
        vm.runtime._step();
        if (!isRunning(vm, topBlockId, target)) return frame;
        await nextTask();
    }
    return null;
}

/** @internal */
export async function runTestCase(vm: RunnerVM,
    options: Pick<RunTestsOptions, 'project' | 'frameLimit' | 'signal' | 'builds' | 'getLoadedBuilds'>,
    {test, setup, duplicateSetup}: SelectedTest): Promise<TestResult> {
    assertIdle(vm);
    options.signal?.throwIfAborted();
    const started = performance.now();
    const assertions: AssertionRecord[] = [];
    let builds: readonly TestBuildIdentity[] | undefined;
    const finish = (status: TestStatus, frames: number, reason?: TestFailureReason, message?: string): TestResult => ({
        ...test, status, frames, assertions, ...(reason ? {reason} : {}), ...(message ? {message} : {}),
        durationMs: performance.now() - started,
        ...(builds === undefined ? {} : {builds})
    });
    if (duplicateSetup) {
        return finish('error', 0, 'duplicate-setups', `${test.target} has more than one "before each test" hat.`);
    }
    const frameLimit = options.frameLimit ?? DEFAULT_FRAME_LIMIT;
    const scripts = new Set([test.blockId, ...(setup ? [setup] : [])]);
    const listener = (record: AssertionRecord) => {
        if (record.topBlockId && scripts.has(record.topBlockId)) assertions.push(record);
    };
    let listening = false;
    let phase: TestFailureReason = 'project-load';
    try {
        await vm.loadProject(copyOf(options.project));
        options.signal?.throwIfAborted();
        phase = 'build-identity';
        builds = options.getLoadedBuilds ? captureTestBuilds(await options.getLoadedBuilds(vm)) : options.builds;
        options.signal?.throwIfAborted();
        phase = 'exception';
        vm.setCompilerOptions({enabled: false});
        const target = findTarget(vm, test.target);
        if (!target) return finish('error', 0, 'missing-target', `No sprite or stage named ${test.target}.`);
        vm.runtime.on(ASSERTION_EVENT, listener);
        listening = true;
        if (setup) {
            const setupFrames = await runScript(vm, setup, target, frameLimit, options.signal);
            if (setupFrames === null) {
                return finish('timed-out', 0, 'setup-timed-out', `"before each test" ran for ${frameLimit} frames.`);
            }
            if (assertions.some(record => !record.passed)) return finish('failed', 0);
        }
        const frames = await runScript(vm, test.blockId, target, frameLimit, options.signal);
        if (frames === null) {
            return finish(assertions.some(record => !record.passed) ? 'failed' : 'timed-out', frameLimit, 'timed-out',
                `The test ran for ${frameLimit} frames.`);
        }
        return finish(assertions.some(record => !record.passed) ? 'failed' : 'passed', frames);
    } catch (error) {
        if (options.signal?.aborted) throw error;
        return finish('error', 0, phase, error instanceof Error ? error.message : String(error));
    } finally {
        if (listening) vm.runtime.removeListener(ASSERTION_EVENT, listener);
        vm.runtime.stopAll();
    }
}

export async function runTests(options: RunTestsOptions): Promise<TestRunReport> {
    const builds = options.getLoadedBuilds ? undefined : captureTestBuilds(options.builds);
    const project = copyOf(options.project);
    options = {...options, project, builds};
    const {vm} = options;
    const discovery = await discoverVmTests(vm, project, options.signal);
    const results: TestResult[] = [];
    for (const selected of selectTests(discovery, options.only)) {
        options.signal?.throwIfAborted();
        options.onTestStart?.(selected.test);
        const result = await runTestCase(vm, options, selected);
        results.push(result);
        options.onTestEnd?.(result);
    }
    return summarizeTests(results, builds);
}

/** @internal */
export function summarizeTests(results: TestResult[], builds?: readonly TestBuildIdentity[]): TestRunReport {
    const counts: Record<TestStatus, number> = {passed: 0, failed: 0, 'timed-out': 0, error: 0};
    for (const result of results) counts[result.status]++;
    const firstBuilds = results[0]?.builds;
    const reportBuilds = results.length
        ? (firstBuilds !== undefined && results.every(result => JSON.stringify(result.builds) === JSON.stringify(firstBuilds))
            ? firstBuilds : undefined)
        : builds;
    return {results, counts, ...(reportBuilds === undefined ? {} : {builds: reportBuilds}), ok: results.every(result => result.status === 'passed')};
}
