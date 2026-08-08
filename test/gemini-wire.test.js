import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGeminiFunctionDeclarations } from '../src/llm/gemini.js';

test('gemini: function declarations use OBJECT types and omit empty required', () => {
  const decls = toGeminiFunctionDeclarations([
    {
      name: 'get_profile',
      description: 'Load profile',
      input_schema: {
        type: 'object',
        properties: {
          phone: { type: 'string', description: 'E.164' },
          n: { type: 'integer' },
        },
        required: ['phone'],
      },
    },
  ]);
  assert.equal(decls[0].parameters.type, 'OBJECT');
  assert.equal(decls[0].parameters.properties.phone.type, 'STRING');
  assert.equal(decls[0].parameters.properties.n.type, 'INTEGER');
  assert.deepEqual(decls[0].parameters.required, ['phone']);
});

test('gemini: empty required array is omitted', () => {
  const decls = toGeminiFunctionDeclarations([
    {
      name: 'ping',
      description: 'ping',
      input_schema: { type: 'object', properties: {}, required: [] },
    },
  ]);
  assert.equal(decls[0].parameters.required, undefined);
});
