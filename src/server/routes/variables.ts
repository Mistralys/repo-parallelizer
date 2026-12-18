import type { Router } from '../router.js';
import { sendJson } from '../requestUtils.js';
import { BUILTIN_VARIABLES } from '../../models/variables/builtin-variables.js';
import { VARIABLE_COMMANDS } from '../../models/variables/variable-commands.js';

/**
 * Registers the variable help endpoint.
 *
 * | Method | Path                    | Description                                        |
 * |--------|-------------------------|----------------------------------------------------|
 * | GET    | /api/variables/builtins | List the built-in variables and variable commands. |
 *
 * Response shape: `{ variables: [{ name, description, safety }],
 * commands: [{ name, usage }] }`. Variable names are given without the `$`.
 */
export function registerVariableRoutes(router: Router): void {
    router.get('/api/variables/builtins', (_req, res) => {
        sendJson(res, 200, {
            variables: BUILTIN_VARIABLES.map(({ name, description, safety }) => ({ name, description, safety })),
            commands: [...VARIABLE_COMMANDS.values()].map(({ name, usage }) => ({ name, usage })),
        });
    });
}
