import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../../router.js';
import { registerVariableRoutes } from '../../routes/variables.js';
import { BUILTIN_VARIABLES } from '../../../models/variables/builtin-variables.js';
import { mockRequest, mockResponse } from '../helpers/mock-http.js';

test('GET /api/variables/builtins lists the registry entries and the showvar usage', () => {
    const router = new Router();
    registerVariableRoutes(router);
    const mock = mockResponse();
    router.handle(mockRequest('GET', '/api/variables/builtins'), mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const json = JSON.parse(mock.body);
    assert.deepEqual(
        json.variables.map((v: { name: string }) => v.name),
        BUILTIN_VARIABLES.map((v) => v.name),
    );
    for (const v of json.variables) {
        assert.deepEqual(Object.keys(v).sort(), ['description', 'name', 'safety']);
    }
    const showvar = json.commands.find((c: { name: string }) => c.name === 'showvar');
    assert.strictEqual(showvar.usage, '{showvar: $PROJECT.ID}');
});
