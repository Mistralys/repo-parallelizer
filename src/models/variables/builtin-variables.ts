/**
 * The built-in variables (decision V6): IDs and paths only. The registry is
 * self-describing, so the REST list, the CLI list and the GUI syntax help all
 * read from it. Free text such as a project name is deliberately excluded.
 */
import path from 'node:path';
import type { VariableLookup } from './variable-commands.js';

/** What a built-in value is made of; free-text classes do not exist. */
export type BuiltinVariableSafety = 'identifier' | 'path';

/** The values a built-in resolves from. */
export interface BuiltinVariableContext {
    projectsFolder: string;
    projectId: string;
    workspaceId: string;
}

export interface BuiltinVariable {
    /** Variable name without the leading `$`. */
    name: string;
    description: string;
    safety: BuiltinVariableSafety;
    resolve(ctx: BuiltinVariableContext): string;
}

export const BUILTIN_VARIABLES: readonly BuiltinVariable[] = [
    {
        name: 'WORKSPACE.ID',
        description: 'The ID of the workspace the file is written into.',
        safety: 'identifier',
        resolve: (ctx) => ctx.workspaceId,
    },
    {
        name: 'WORKSPACE.PATH',
        description: 'The absolute folder of the workspace the file is written into.',
        safety: 'path',
        resolve: (ctx) => path.join(ctx.projectsFolder, ctx.projectId, ctx.workspaceId),
    },
    {
        name: 'PROJECT.ID',
        description: 'The ID of the project.',
        safety: 'identifier',
        resolve: (ctx) => ctx.projectId,
    },
    {
        name: 'PROJECT.PATH',
        description: 'The absolute folder of the project, which holds all of its workspaces.',
        safety: 'path',
        resolve: (ctx) => path.join(ctx.projectsFolder, ctx.projectId),
    },
    {
        name: 'PROJECTS_FOLDER',
        description: 'The absolute projects folder from the configuration.',
        safety: 'path',
        resolve: (ctx) => ctx.projectsFolder,
    },
];

const BUILTIN_BY_NAME: ReadonlyMap<string, BuiltinVariable> = new Map(
    BUILTIN_VARIABLES.map((variable) => [variable.name, variable]),
);

/** Whether `name` (without `$`) is a built-in variable. */
export function isBuiltinVariableName(name: string): boolean {
    return BUILTIN_BY_NAME.has(name);
}

/** A lookup over the built-ins for one workspace; `undefined` for any other name. */
export function builtinLookup(ctx: BuiltinVariableContext): VariableLookup {
    return (name) => BUILTIN_BY_NAME.get(name)?.resolve(ctx);
}
