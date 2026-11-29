// SPDX-License-Identifier: MPL-2.0
import {TEST_EXTENSION_ID} from './protocol.ts';
import {serveFrameRuns, type Project} from './test-frame.ts';
import type {TestDiscovery} from './test-discovery.ts';
import {discoverVmTests, runTestCase, selectTests, summarizeTests, type RunnerVM, type TestResult} from './test-runner.ts';

export interface TestFrameCode {
    id: string; execution: string; source: {type: string}; sha256: string; actualSHA256: string;
}
export interface TestFrameCatalog {
    isTrustedCode(code: TestFrameCode): Promise<boolean>;
    isTrustedURLDigest(url: string, digest: string): Promise<boolean>;
}
export interface TestFramePolicyOptions {
    catalogURL: string;
    catalog: TestFrameCatalog;
    fetch?: typeof fetch;
    urls?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
}
export interface TestSecurityManager {
    canLoadExtensionFromProject(url: string): Promise<boolean>;
    getSandboxMode(url: string): Promise<string>;
    rewriteExtensionURL(url: string): Promise<string>;
}

export function createTestFramePolicy(options: TestFramePolicyOptions) {
    const urls = options.urls ?? URL;
    type Identity = {id: string; sha256: string};
    let context: {extensionURLs: string[]; unsandboxedExtensionURLs: string[]; sandboxedExtensions: Identity[];
        unsandboxedExtensions: Identity[]; savedGeneration: boolean} = {
        extensionURLs: [], unsandboxedExtensionURLs: [], sandboxedExtensions: [], unsandboxedExtensions: [], savedGeneration: false
    };
    let disposed = false;
    let generation = 0;
    let legacyTest: {url: string; verifiedUrl: string} | undefined;
    const isEmbedded = (code: TestFrameCode) => code.execution === 'sandboxed' &&
        ['embedded-file', 'embedded-data'].includes(code.source.type) && code.sha256 === code.actualSHA256;
    const listed = (entries: Identity[], code: TestFrameCode) => entries.some(entry =>
        entry.id === code.id && entry.sha256 === code.actualSHA256);
    // The Editor ran this exact code: sandboxed as it did, or outside the sandbox where its person approved that.
    const isApproved = (code: TestFrameCode) => (isEmbedded(code) && listed(context.sandboxedExtensions, code)) ||
        (code.execution === 'unsandboxed' && code.sha256 === code.actualSHA256 && listed(context.unsandboxedExtensions, code));
    const releaseLegacy = () => {
        if (legacyTest) urls.revokeObjectURL(legacyTest.verifiedUrl);
        legacyTest = undefined;
    };
    return {
        dispose() {disposed = true; generation++; releaseLegacy();},
        async canLoadCode(code: TestFrameCode) {
            if (!context.savedGeneration) return isApproved(code) || await options.catalog.isTrustedCode(code);
            if (code.id === TEST_EXTENSION_ID) return code.execution === 'unsandboxed' &&
                await options.catalog.isTrustedURLDigest(options.catalogURL, code.actualSHA256);
            return isEmbedded(code);
        },
        async requestApproval(code: TestFrameCode) {
            return context.savedGeneration ? isEmbedded(code) : isApproved(code);
        },
        configureSecurityManager(manager: TestSecurityManager) {
            manager.canLoadExtensionFromProject = async url => context.extensionURLs.includes(url);
            // Outside the sandbox only what the Editor ran there for this project: a data: URL is its own bytes.
            manager.getSandboxMode = async url => legacyTest?.url === url ||
                (!context.savedGeneration && context.unsandboxedExtensionURLs.includes(url)) ? 'unsandboxed' : 'iframe';
            const rewrite = manager.rewriteExtensionURL.bind(manager);
            manager.rewriteExtensionURL = url => legacyTest?.url === url ? Promise.resolve(legacyTest.verifiedUrl) : rewrite(url);
        },
        async prepare(input: unknown) {
            if (disposed) throw new Error('Test frame disposed');
            const preparing = ++generation;
            releaseLegacy();
            const data = input as {extensionURLs?: unknown; unsandboxedExtensionURLs?: unknown; sandboxedExtensions?: unknown;
                unsandboxedExtensions?: unknown; savedGeneration?: unknown; testExtensionURL?: unknown} | undefined;
            const strings = (value: unknown) => Array.isArray(value) ? value.filter((url): url is string => typeof url === 'string') : [];
            const identities = (value: unknown) => Array.isArray(value) ? value.filter(
                (entry): entry is Identity => typeof entry?.id === 'string' &&
                    typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256)) : [];
            const extensionURLs = strings(data?.extensionURLs);
            const savedGeneration = data?.savedGeneration === true;
            context = {
                extensionURLs,
                savedGeneration,
                // A saved generation has no live approval to carry over.
                unsandboxedExtensionURLs: savedGeneration ? [] : strings(data?.unsandboxedExtensionURLs).filter(url => extensionURLs.includes(url)),
                sandboxedExtensions: identities(data?.sandboxedExtensions),
                unsandboxedExtensions: savedGeneration ? [] : identities(data?.unsandboxedExtensions)
            };
            const source = data?.testExtensionURL;
            if (!context.savedGeneration || source === undefined) return;
            if (typeof source !== 'string' || (source !== options.catalogURL && !source.startsWith('data:')))
                throw new Error('The saved test extension does not match the trusted catalog.');
            const response = await (options.fetch ?? fetch)(source, {signal: AbortSignal.timeout(15000), credentials: 'omit'});
            if (!response.ok) throw new Error('Could not load the test extension.');
            const bytes = await response.arrayBuffer();
            const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                byte => byte.toString(16).padStart(2, '0')).join('');
            if (!await options.catalog.isTrustedURLDigest(options.catalogURL, digest))
                throw new Error('The saved test extension does not match the trusted catalog.');
            if (disposed || preparing !== generation) throw new Error('Test frame preparation cancelled');
            legacyTest = {url: source, verifiedUrl: urls.createObjectURL(new Blob([bytes], {type: 'text/javascript'}))};
        }
    };
}

type FrameHostOptions = TestFramePolicyOptions & {
    window: Window;
    createVM(canvas: HTMLCanvasElement, policy: ReturnType<typeof createTestFramePolicy>): RunnerVM | Promise<RunnerVM>;
    identities(vm: RunnerVM): readonly {id: string; sha256: string; execution: string}[];
};

type ScopeRequest = {project: Project; context: unknown};
type TestCaseRequest = ScopeRequest & {
    selected: Parameters<typeof runTestCase>[2];
    frameLimit?: number;
};
interface ExecutionScope {
    discover(request: ScopeRequest, signal: AbortSignal): Promise<TestDiscovery>;
    runCase(request: TestCaseRequest, signal: AbortSignal): Promise<TestResult>;
    dispose(): void;
}

const scopeMarker = 'data-twpe-test-scope';
const scopeKey = Symbol.for('twpe-test.execution-scope');
type ScopeWindow = Window & {[scopeKey]?: ExecutionScope};

function installExecutionScope(options: FrameHostOptions): () => void {
    const window: ScopeWindow = options.window;
    const policy = createTestFramePolicy(options);
    let canvas: HTMLCanvasElement | undefined;
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        delete window[scopeKey];
        policy.dispose();
        canvas?.remove();
    };
    const prepare = async <Request extends ScopeRequest>(input: Request, signal: AbortSignal) => {
        signal.throwIfAborted();
        if (canvas) throw new Error('The test VM document already received work.');
        // Keep the snapshot and approvals in this document's realm.
        const request = window.structuredClone(input);
        canvas = window.document.createElement('canvas');
        canvas.style.cssText = 'width: 100%; height: 100%; display: block;';
        window.document.body.append(canvas);
        const vm = await options.createVM(canvas, policy);
        signal.throwIfAborted();
        await policy.prepare(request.context);
        signal.throwIfAborted();
        return {request, vm};
    };
    window[scopeKey] = {
        async discover(input, signal) {
            const {request, vm} = await prepare(input, signal);
            return discoverVmTests(vm, request.project, signal);
        },
        async runCase(input, signal) {
            const {request, vm} = await prepare(input, signal);
            return runTestCase(vm, {project: request.project, frameLimit: request.frameLimit, signal,
                getLoadedBuilds: loadedVm => options.identities(loadedVm).filter(({execution}) => execution === 'sandboxed')
                    .map(({id, sha256}) => ({extensionId: id, sha256}))}, request.selected);
        },
        dispose
    };
    return dispose;
}

async function inNewDocument<T>(window: Window, signal: AbortSignal, visible: boolean,
    execute: (scope: ExecutionScope) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const frame = window.document.createElement('iframe');
    frame.setAttribute(scopeMarker, '');
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.hidden = !visible;
    frame.style.cssText = 'width: 100%; height: 100%; border: 0;';
    // Match the coordinator URL exactly so the offline runner can keep its existing navigation allowlist.
    frame.src = window.location.href;
    let scope: ExecutionScope | undefined;
    let removeListeners = () => {};
    try {
        return await new Promise<T>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            const unavailable = () => new Error('Could not start the test VM document.');
            const onError = () => reject(unavailable());
            const onLoad = () => {
                try {
                    const child = frame.contentWindow as ScopeWindow | null;
                    scope = child?.location.href === frame.src ? child[scopeKey] : undefined;
                    if (!scope) throw unavailable();
                    execute(scope).then(result => window.structuredClone(result)).then(resolve, error => {
                        // An Error from the child realm is not an instance of the coordinator's Error.
                        reject(new Error(typeof error?.message === 'string' ? error.message : String(error)));
                    });
                } catch (error) {
                    reject(error);
                }
            };
            removeListeners = () => {
                signal.removeEventListener('abort', abort);
                frame.removeEventListener('load', onLoad);
                frame.removeEventListener('error', onError);
            };
            signal.addEventListener('abort', abort, {once: true});
            frame.addEventListener('load', onLoad, {once: true});
            frame.addEventListener('error', onError, {once: true});
            window.document.body.append(frame);
        });
    } finally {
        removeListeners();
        try {
            scope?.dispose();
        } finally {
            frame.remove();
        }
    }
}

/** Runs discovery and each case in separate documents, with one extension-loading VM per document. */
export function startTestFrame(options: FrameHostOptions) {
    const {window} = options;
    window.document.documentElement.style.cssText = 'height: 100%;';
    window.document.body.style.cssText = 'margin: 0; height: 100%; overflow: hidden;';
    const stop = window.frameElement?.hasAttribute(scopeMarker)
        ? installExecutionScope(options)
        : serveFrameRuns(window, window.location.origin, async (request, context) => {
            const {signal, project, frameLimit} = request;
            const snapshot = {project, context};
            const discovery = await inNewDocument(window, signal, false, scope => scope.discover(snapshot, signal));
            const results: TestResult[] = [];
            for (const selected of selectTests(discovery, request.only)) {
                signal.throwIfAborted();
                request.onTestStart?.(selected.test);
                const started = performance.now();
                const result = await inNewDocument(window, signal, true,
                    scope => scope.runCase({...snapshot, selected, frameLimit}, signal)).catch((error: unknown): TestResult => {
                        signal.throwIfAborted();
                        return {...selected.test, status: 'error', reason: 'project-load', assertions: [], frames: 0,
                            message: error instanceof Error ? error.message : String(error),
                            durationMs: performance.now() - started};
                    });
                results.push(result);
                request.onTestEnd?.(result);
            }
            return summarizeTests(results);
        });
    const dispose = () => {stop(); window.removeEventListener('pagehide', dispose);};
    window.addEventListener('pagehide', dispose, {once: true});
    return dispose;
}
