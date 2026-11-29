import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium, type Browser, type Page} from '@playwright/test';
import {serveEditorRuntime} from '@kubohiroya/turbowarp-plus-editor-test-runtime';
import type {TestRunReport} from '../dist/test-runner.js';

let server: Awaited<ReturnType<typeof serveEditorRuntime>>;
let browser: Browser;
const first = 'Stage/first';
const second = 'Stage/second';

before(async () => {
    server = await serveEditorRuntime({script: fileURLToPath(new URL('./browser/isolated-frame.page.ts', import.meta.url))});
    browser = await chromium.launch({headless: true, executablePath: process.env.TWPE_CHROME_EXECUTABLE});
});

after(async () => {
    await browser?.close();
    await server?.close();
});

async function inFixture(verify: (page: Page) => Promise<void>) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await page.goto(server.url);
        await verify(page);
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
}

const statuses = (report: TestRunReport) => report.results.map(result => [result.address, result.status]);

test('restores both extension instance and document state when cases run in either order', {timeout: 20_000}, () =>
    inFixture(async page => {
        const forward = await page.evaluate(() => (globalThis as any).isolatedFixture.run());
        const reverse = await page.evaluate(order => (globalThis as any).isolatedFixture.run(order), [second, first]);
        for (const [run, order] of [[forward, [first, second]], [reverse, [second, first]]] as const) {
            const report: TestRunReport = run.report;
            assert.deepEqual(statuses(report), order.map(address => [address, 'passed']));
            assert.deepEqual(report.counts, {passed: 2, failed: 0, 'timed-out': 0, error: 0});
            assert.deepEqual(report.results.map(result => result.assertions.map(assertion => [assertion.blockId, assertion.passed])),
                order.map(address => {
                    const blockId = address.split('/')[1];
                    return [[`${blockId}-instance`, true], [`${blockId}-document`, true]];
                }));
            assert.deepEqual(run.events, order.flatMap(address => [`start ${address}`, `end ${address}`]));
            assert.equal(run.remainingWorkers, 0);
        }
    }));

test('cancels an unresolved preparation and frees the next queued run', {timeout: 20_000}, () =>
    inFixture(async page => {
        const pending = await page.evaluate(() => (globalThis as any).isolatedFixture.cancelPreparation());
        assert.equal(pending.stoppedStatus, 'AbortError');
        assert.equal(pending.stoppedStarts, 0);
        assert.equal(pending.workersWhilePreparing, 1);
        assert.equal(pending.heldStillAttached, false);
        assert.equal(pending.remainingWorkers, 0);
        assert.deepEqual(statuses(pending.report), [[second, 'passed']]);
    }));

test('reports a case VM creation failure and continues in a new document', {timeout: 20_000}, () =>
    inFixture(async page => {
        const run = await page.evaluate(() => (globalThis as any).isolatedFixture.failFirstCaseCreation());
        const report: TestRunReport = run.report;
        assert.deepEqual(statuses(report), [[first, 'error'], [second, 'passed']]);
        assert.deepEqual(report.counts, {passed: 1, failed: 0, 'timed-out': 0, error: 1});
        assert.deepEqual(run.events, [`start ${first}`, `end ${first}`, `start ${second}`, `end ${second}`]);
        assert.equal(report.results[0]?.reason, 'project-load');
        assert.match(report.results[0]?.message ?? '', /Fixture VM could not start/);
        assert.deepEqual(report.results[0]?.assertions, []);
        assert.equal(run.creations, 3);
        assert.equal(run.failedWorkerRemoved, true);
        assert.equal(run.remainingWorkers, 0);
    }));

test('rejects an unknown selection before creating a case document', {timeout: 20_000}, () =>
    inFixture(async page => {
        const rejected = await page.evaluate(() => (globalThis as any).isolatedFixture.rejectUnknownAddress());
        assert.deepEqual(rejected, {
            creations: 1, starts: 0, remainingWorkers: 0,
            failure: {name: 'Error', message: 'No test at Stage/missing.'}
        });
    }));
