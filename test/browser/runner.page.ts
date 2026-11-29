// The test page for runner.browser.ts: the Editor's pinned VM running the fixture project.
import {runTests, toJUnitXml} from '../../dist/index.js';
import {extension, project} from './fixture.ts';

declare const EditorRuntime: any;

(globalThis as any).run = async ({only, frameLimit, preparationFailure}:
    {only?: string[]; frameLimit?: number; preparationFailure?: 'load' | 'identity'}) => {
    const host = await EditorRuntime.start(document.getElementById('workspace'), {locale: 'en'});
    const vm = host.vm;
    host.registerExtension(extension(EditorRuntime.vmModules.ScratchCommon.Cast, vm.runtime));
    if (vm.runtime.frameLoop?.running) vm.stop();
    const loadProject = vm.loadProject.bind(vm);
    let loads = 0;
    vm.loadProject = async (snapshot: unknown) => {
        if (++loads === 2 && preparationFailure === 'load') throw new Error('Could not restore the extension');
        return loadProject(snapshot);
    };
    let identities = 0;
    const started: string[] = [];
    const report = await runTests({vm, project, only, frameLimit, onTestStart: test => started.push(test.address),
        ...(preparationFailure === 'identity' ? {getLoadedBuilds() {
            if (++identities === 1) throw new Error('Could not read the loaded build');
            return [];
        }} : {})});
    const visits = vm.runtime.targets.find((target: any) => target.getName?.() === 'Cat')
        ?.lookupVariableByNameAndType('visits', '').value;
    return {report, started, junit: toJUnitXml(report), visits};
};
