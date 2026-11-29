// The test page for frame.browser.ts. Loaded with ?frame=1 it is the test frame: a VM of its own, as the editor's
// test frame has. Otherwise it is the editor's side: the test run view, running tests through that frame.
import {connectTestFrame, createTestRunView, serveTestFrame, type TestRunnerPort} from '../../dist/index.js';
import {extension, project} from './fixture.ts';

declare const EditorRuntime: any;

if (new URLSearchParams(location.search).has('frame')) {
    const contexts: unknown[] = [];
    (globalThis as any).contexts = contexts;
    serveTestFrame({
        window, origin: location.origin,
        async getVm() {
            const host = await EditorRuntime.start(document.getElementById('workspace'), {locale: 'en'});
            host.registerExtension(extension(EditorRuntime.vmModules.ScratchCommon.Cast, host.vm.runtime));
            if (host.vm.runtime.frameLoop?.running) host.vm.stop();
            return host.vm;
        },
        prepare(context: any) {
            contexts.push(context);
            if (context?.refuse) throw new Error('This code is not trusted.');
        }
    });
} else {
    (globalThis as any).setup = async ({locale, frameLimit, refuse = false}: {locale: string; frameLimit: number; refuse?: boolean}) => {
        const container = document.createElement('div');
        container.id = 'view';
        // Above the runtime's workspace, which fills the page.
        container.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; background: white; overflow: auto;';
        document.body.append(container);
        const frames: HTMLIFrameElement[] = [];
        let runner: TestRunnerPort;
        const view = createTestRunView({
            document, locale, frameLimit,
            getProject: () => structuredClone(project),
            createRunner(stage: HTMLElement) {
                const frame = document.createElement('iframe');
                frame.src = `${location.pathname}?frame=1`;
                frame.style.cssText = 'width: 100%; height: 100%; border: 0;';
                stage.append(frame);
                frames.push(frame);
                runner = connectTestFrame(frame, {origin: location.origin, context: () => ({digests: ['0'.repeat(64)], refuse})});
                return runner;
            }
        });
        container.append(view.element);
        await view.refresh();
        (globalThis as any).harness = {
            view,
            frames: () => frames.length,
            contexts: () => (frames[0]?.contentWindow as any)?.contexts ?? [],
            async queuedCancellation() {
                await view.run('Cat/first');
                const initial = (frames[0]!.contentWindow as any).contexts.length;
                const busy = new AbortController();
                let started!: () => void;
                const active = new Promise<void>(resolve => {started = resolve;});
                const busyResult = runner.run({project: structuredClone(project), only: ['Cat/forever'],
                    frameLimit: 1_000_000, signal: busy.signal, onTestStart: started})
                    .then(() => 'completed', error => error.name);
                await active;
                const queued = new AbortController();
                let queuedStarts = 0;
                const queuedResult = runner.run({project: structuredClone(project), only: ['Cat/first'],
                    signal: queued.signal, onTestStart: () => {queuedStarts++;}})
                    .then(() => 'completed', error => error.name);
                // Let the client send the run before sending its stop message.
                await new Promise(resolve => setTimeout(resolve, 0));
                queued.abort();
                let timeout!: ReturnType<typeof setTimeout>;
                const beforeRelease = await Promise.race([queuedResult,
                    new Promise<string>(resolve => {timeout = setTimeout(() => resolve('timeout'), 2000);})]);
                clearTimeout(timeout);
                busy.abort();
                const busyStatus = await busyResult;
                const queuedStatus = await queuedResult;
                const next = await runner.run({project: structuredClone(project), only: ['Cat/first']});
                return {beforeRelease, busyStatus, queuedStatus, queuedStarts, nextPassed: next.counts.passed,
                    preparations: (frames[0]!.contentWindow as any).contexts.length - initial};
            }
        };
    };
}
