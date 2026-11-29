import {startTestFrame} from '../../dist/frame-host.js';
import {connectTestFrame} from '../../dist/test-frame.js';
import {extension, project as fixture} from './fixture.ts';

declare const EditorRuntime: any;

const first = 'Stage/first';
const second = 'Stage/second';
const pendingPreparation = 'isolated-fixture-preparing';
const vmCreation = 'isolated-fixture-create-vm';
const catalogURL = new URL('/approved-test-extension.js', location.href).href;
const realm = globalThis as typeof globalThis & {isolationFixtureReads?: number};

function testBlocks(id: string, x: number) {
    const instanceCheck = `${id}-instance`;
    const documentCheck = `${id}-document`;
    const check = (blockId: string, parent: string, next: string | null, reporter: string) => ({
        [blockId]: {
            opcode: 'kubohiroyatest_assert_true', parent, next, inputs: {CONDITION: [2, `${blockId}-is-first`]},
            fields: {}, shadow: false, topLevel: false
        },
        [`${blockId}-is-first`]: {
            opcode: 'operator_equals', parent: blockId, next: null,
            inputs: {OPERAND1: [2, `${blockId}-read`], OPERAND2: [1, [4, '0']]},
            fields: {}, shadow: false, topLevel: false
        },
        [`${blockId}-read`]: {
            opcode: `isolationfixture_${reporter}`, parent: `${blockId}-is-first`, next: null,
            inputs: {}, fields: {}, shadow: false, topLevel: false
        }
    });
    return {
        [id]: {
            opcode: 'kubohiroyatest_whentest', parent: null, next: instanceCheck, inputs: {NAME: [1, [10, id]]},
            fields: {}, shadow: false, topLevel: true, x, y: 40
        },
        ...check(instanceCheck, id, documentCheck, 'instance'),
        ...check(documentCheck, instanceCheck, null, 'document')
    };
}

if (new URLSearchParams(location.search).has('frame')) {
    startTestFrame({
        window,
        catalogURL,
        catalog: {isTrustedCode: async () => false, isTrustedURLDigest: async () => false},
        fetch() {
            // Take the same async preparation path as the saved-generation extension check without waiting on network I/O.
            window.top!.dispatchEvent(new Event(pendingPreparation));
            return new Promise<Response>(() => {});
        },
        async createVM() {
            if (!window.top!.dispatchEvent(new Event(vmCreation, {cancelable: true}))) {
                throw new Error('Fixture VM could not start.');
            }
            const host = await EditorRuntime.start(document.getElementById('workspace'), {locale: 'en'});
            const {vm} = host;
            host.registerExtension(extension(EditorRuntime.vmModules.ScratchCommon.Cast, vm.runtime));
            let instanceReads = 0;
            host.registerExtension({
                getInfo: () => ({
                    id: 'isolationfixture',
                    name: 'Isolation fixture',
                    blocks: [
                        {opcode: 'instance', blockType: 'reporter', text: 'read instance counter'},
                        {opcode: 'document', blockType: 'reporter', text: 'read document counter'}
                    ]
                }),
                instance: () => instanceReads++,
                document() {
                    const reads = realm.isolationFixtureReads ?? 0;
                    realm.isolationFixtureReads = reads + 1;
                    return reads;
                }
            });
            if (vm.runtime.frameLoop?.running) vm.stop();
            return vm;
        },
        identities: () => []
    });
} else {
    const project = {
        ...fixture,
        extensions: [...fixture.extensions, 'isolationfixture'],
        targets: [{
            ...fixture.targets[0],
            blocks: {...testBlocks('first', 40), ...testBlocks('second', 240)}
        }]
    };
    const blocked = new AbortController();
    const frame = document.createElement('iframe');
    frame.src = `${location.pathname}?frame=1`;
    const runner = connectTestFrame(frame, {
        origin: location.origin,
        context: request => request.signal === blocked.signal
            ? {savedGeneration: true, testExtensionURL: catalogURL}
            : undefined
    });
    document.body.append(frame);

    const workers = () => Array.from(frame.contentDocument!.querySelectorAll('iframe'));
    async function run(only?: string[]) {
        const events: string[] = [];
        const report = await runner.run({
            project, only,
            onTestStart: test => events.push(`start ${test.address}`),
            onTestEnd: result => events.push(`end ${result.address}`)
        });
        return {report, events, remainingWorkers: workers().length};
    }

    (globalThis as any).isolatedFixture = {
        run,
        async failFirstCaseCreation() {
            let creations = 0;
            let failedWorker: HTMLIFrameElement | undefined;
            const fail = (event: Event) => {
                // Allow discovery to create its VM, then fail only the first case's VM.
                if (++creations !== 2) return;
                [failedWorker] = workers();
                event.preventDefault();
            };
            window.addEventListener(vmCreation, fail);
            try {
                const outcome = await run();
                return {...outcome, creations, failedWorkerRemoved: failedWorker?.isConnected === false};
            } finally {
                window.removeEventListener(vmCreation, fail);
            }
        },
        async rejectUnknownAddress() {
            let creations = 0;
            let starts = 0;
            const count = () => {creations++;};
            window.addEventListener(vmCreation, count);
            try {
                const failure = await runner.run({project, only: [first, 'Stage/missing'], onTestStart: () => {starts++;}})
                    .then(() => undefined, error => ({name: error.name, message: error.message}));
                return {creations, starts, failure, remainingWorkers: workers().length};
            } finally {
                window.removeEventListener(vmCreation, count);
            }
        },
        async cancelPreparation() {
            const preparing = new Promise<void>(resolve => {
                window.addEventListener(pendingPreparation, () => resolve(), {once: true});
            });
            let stoppedStarts = 0;
            const stopped = runner.run({
                project, only: [first], signal: blocked.signal, onTestStart: () => {stoppedStarts++;}
            }).then(() => 'completed', error => error.name);
            await preparing;
            const held = workers();
            const subsequent = runner.run({project, only: [second]});
            blocked.abort();
            const stoppedStatus = await stopped;
            const report = await subsequent;
            return {
                stoppedStatus, stoppedStarts, report, workersWhilePreparing: held.length,
                heldStillAttached: held.some(worker => worker.isConnected), remainingWorkers: workers().length
            };
        }
    };
}
