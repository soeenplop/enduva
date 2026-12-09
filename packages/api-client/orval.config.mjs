// Generates the typed fetch client from the API's committed OpenAPI spec (ADR-0001: Orval prints code itself and
// needs no `typescript`, unlike openapi-typescript and @hey-api/openapi-ts). Plain fetch functions, no React Query
// output (ADR-0001 pitfall 2); the web app writes its `queryOptions` around them.
import { readFileSync } from 'node:fs';

const specPath = '../../apps/api/openapi.json';
const spec = JSON.parse(readFileSync(new URL(specPath, import.meta.url), 'utf8'));
const mutator = { path: './src/fetcher.ts', name: 'apiFetch' };
const operations = {};

// Select the response handler at generation time, independently of the method or request URL.
for (const pathItem of Object.values(spec.paths)) {
  for (const operation of Object.values(pathItem)) {
    if (operation.responses?.['204'] === undefined) continue;
    if (!operation.operationId) throw new Error('An operation declaring 204 must have an operationId');
    operations[operation.operationId] = { mutator: { ...mutator, name: 'apiFetchWithNoContent' } };
  }
}

export default {
  api: {
    input: specPath,
    output: {
      target: './src/generated/api.ts',
      client: 'fetch',
      headers: true,
      override: { mutator, operations },
      // No `formatter` on purpose: 'prettier' would load the Prettier copy (bundled TypeScript 6 parser) that is in
      // the graph for TanStack. The output is git-ignored and excluded from lint and format.
    },
  },
};
