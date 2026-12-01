/**
 * Deterministic scenario driver for the default project store (M2 byte oracle).
 *
 * Runs the real `ProjectManager` through every persistence-relevant operation
 * against a temp config and records the raw bytes of `projects-index.json`
 * and `projects/{id}.json` after each step. Dates are scripted (a `Date`
 * subclass whose no-argument constructor returns a scripted instant that
 * advances one second per step) and random IDs (custom-file / directive IDs)
 * are replaced by `normaliseScenarioIds`, so the output is reproducible.
 *
 * The driver is importable on purpose: later work packages replay it to prove
 * the default store's persistence stays byte-identical. Never regenerate the
 * baseline (`default-store-baseline.ts`) in a later work package.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../../storage/json-storage.js';
import { RepositoryManager } from '../../models/repository/repository.manager.js';
import { ProjectManager } from '../../models/project/project.manager.js';
import { createTempDirTracker, makeTestConfig } from '../test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-default-store-scenario-');

/** First scripted instant; each step advances the clock by one second. */
export const SCENARIO_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

/** Raw persisted bytes after one scenario step (random IDs not yet normalised). */
export interface ScenarioStep {
    label: string;
    /** Raw bytes of `projects-index.json`, or `null` when the file does not exist. */
    index: string | null;
    /** Raw bytes of each `projects/{id}.json`, keyed by file name, sorted by key. */
    projects: Record<string, string>;
}

/** Result of one scenario run. */
export interface ScenarioResult {
    steps: ScenarioStep[];
    /** Random IDs in the order they were first generated. */
    ids: string[];
}

/** Normalised bytes of one step, as stored in the baseline fixture. */
export type NormalisedScenarioStep = ScenarioStep;

/**
 * Replaces each collected random ID with `<ID-1>`, `<ID-2>`, ... (by position
 * in `ids`). Used identically at capture and at replay.
 */
export function normaliseScenarioIds(text: string, ids: readonly string[]): string {
    let out = text;
    ids.forEach((id, i) => {
        out = out.split(id).join(`<ID-${i + 1}>`);
    });
    return out;
}

function snapshot(storageFolder: string, label: string): ScenarioStep {
    const indexPath = path.join(storageFolder, 'projects-index.json');
    const index = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf-8') : null;
    const projects: Record<string, string> = {};
    const dir = path.join(storageFolder, 'projects');
    if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
            projects[name] = fs.readFileSync(path.join(dir, name), 'utf-8');
        }
    }
    return { label, index, projects };
}

/**
 * Runs the scenario against a fresh temp config. The global `Date` is replaced
 * for the duration of the run and restored in a `finally`.
 */
export function runDefaultStoreScenario(): ScenarioResult {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    repoManager.add({ url: 'https://github.com/user/alpha.git' });
    repoManager.add({ url: 'https://github.com/user/beta.git' });
    const pm = new ProjectManager(config, repoManager);

    const RealDate = Date;
    let currentMs = SCENARIO_START_MS;
    class ScriptedDate extends RealDate {
        constructor(...args: unknown[]) {
            if (args.length === 0) {
                super(currentMs);
            } else {
                super(...(args as [number]));
            }
        }
        static override now(): number {
            return currentMs;
        }
    }

    const steps: ScenarioStep[] = [];
    const ids: string[] = [];

    const step = (label: string, action: () => void): void => {
        action();
        steps.push(snapshot(config.storageFolder, label));
        currentMs += 1000;
    };

    (globalThis as { Date: DateConstructor }).Date = ScriptedDate as unknown as DateConstructor;
    try {
        step('create project', () => {
            pm.create('Alpha Project', ['alpha'], 'First description', 'alpha-project');
        });
        step('update project', () => {
            pm.update('alpha-project', { Name: 'Alpha Renamed', Description: 'Second description' });
        });
        step('add repository', () => {
            pm.addRepository('alpha-project', 'beta');
        });
        step('set repository role', () => {
            pm.setRepositoryRole('alpha-project', 'beta', 'Backend service');
        });
        step('clear repository role', () => {
            pm.setRepositoryRole('alpha-project', 'beta', '');
        });
        step('set repository role again', () => {
            pm.setRepositoryRole('alpha-project', 'beta', 'Backend service');
        });
        step('remove repository', () => {
            pm.removeRepository('alpha-project', 'beta');
        });
        step('add custom file', () => {
            const f = pm.addCustomFile('alpha-project', {
                Directory: 'docs',
                FileName: 'NOTES.md',
                Label: 'Notes',
                Description: 'Shared notes',
                Content: 'Hello\n',
                ListInAgents: true,
            });
            ids.push(f.Id);
        });
        step('update custom file', () => {
            const files = pm.listCustomFiles('alpha-project');
            pm.updateCustomFile('alpha-project', files[0].Id, {
                Directory: 'docs',
                FileName: 'NOTES.md',
                Label: 'Notes v2',
                Description: 'Shared notes v2',
                Content: 'Hello again\n',
                ListInAgents: false,
            });
        });
        step('remove custom file', () => {
            const files = pm.listCustomFiles('alpha-project');
            pm.removeCustomFile('alpha-project', files[0].Id);
        });
        step('add project directive', () => {
            const d = pm.addDirective('alpha-project', { kind: 'project' }, { Text: 'Always run the tests.' });
            ids.push(d.Id);
        });
        step('update project directive', () => {
            const list = pm.listDirectives('alpha-project', { kind: 'project' });
            pm.updateDirective('alpha-project', { kind: 'project' }, list[0].Id, { Text: 'Always run the full tests.' });
        });
        step('add workspace', () => {
            pm.addWorkspace('alpha-project', 'DEV', {
                Description: 'Development workspace',
                DateCreated: new Date().toISOString(),
                DateModified: new Date().toISOString(),
            });
        });
        step('add workspace directive', () => {
            const d = pm.addDirective(
                'alpha-project',
                { kind: 'workspace', workspaceId: 'DEV' },
                { Text: 'Work on the feature branch.' },
            );
            ids.push(d.Id);
        });
        step('update workspace directive', () => {
            const scope = { kind: 'workspace', workspaceId: 'DEV' } as const;
            const list = pm.listDirectives('alpha-project', scope);
            pm.updateDirective('alpha-project', scope, list[0].Id, { Text: 'Work on the release branch.' });
        });
        step('update workspace', () => {
            pm.updateWorkspace('alpha-project', 'DEV', {
                Description: 'Development workspace v2',
                Notes: 'Some notes',
                DateModified: new Date().toISOString(),
            });
        });
        step('rename workspace', () => {
            pm.renameWorkspace('alpha-project', 'DEV', 'DEVB', new Date().toISOString());
        });
        step('remove workspace directive', () => {
            const scope = { kind: 'workspace', workspaceId: 'DEVB' } as const;
            const list = pm.listDirectives('alpha-project', scope);
            pm.removeDirective('alpha-project', scope, list[0].Id);
        });
        step('remove project directive', () => {
            const list = pm.listDirectives('alpha-project', { kind: 'project' });
            pm.removeDirective('alpha-project', { kind: 'project' }, list[0].Id);
        });
        step('update last activity', () => {
            pm.updateLastActivity('alpha-project', new Date().toISOString());
        });
        step('remove workspace', () => {
            pm.removeWorkspace('alpha-project', 'DEVB');
        });
        step('rename project', () => {
            pm.rename('alpha-project', 'omega-project');
        });
        step('remove project', () => {
            pm.remove('omega-project');
        });
    } finally {
        (globalThis as { Date: DateConstructor }).Date = RealDate;
    }

    return { steps, ids };
}

/** Runs the scenario and returns every step's bytes with random IDs normalised. */
export function runNormalisedDefaultStoreScenario(): NormalisedScenarioStep[] {
    const { steps, ids } = runDefaultStoreScenario();
    return steps.map((s) => ({
        label: s.label,
        index: s.index === null ? null : normaliseScenarioIds(s.index, ids),
        projects: Object.fromEntries(
            Object.entries(s.projects).map(([k, v]) => [k, normaliseScenarioIds(v, ids)]),
        ),
    }));
}
