import { describe, expect, it } from 'vitest';

import {
  ActivityTrainingLoad,
  HealthStatus,
  isProblemCode,
  Me,
  MeUpdate,
  openApiDocument,
  Problem,
  PROBLEM_CONTENT_TYPE,
  ThresholdOverrideUpdate,
} from '../src/index.js';

type Json = Record<string, any>;
const doc = openApiDocument as Json;
const schemas = doc.components.schemas as Json;
const operations = Object.entries(doc.paths as Json).flatMap(([path, item]) =>
  Object.entries(item as Json).map(([method, op]) => ({ name: `${method.toUpperCase()} ${path}`, op: op as Json })),
);
const operation = (name: string) => operations.find((o) => o.name === name)!.op;

const me = {
  id: '0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a',
  displayName: null,
  birthDate: '1990-02-28',
  sex: null,
  heightCm: 181.5,
  goals: ['endurance'],
  locale: 'de',
  localeChosen: false,
  timeZone: 'Europe/Berlin',
  loadModel: 'trimp',
  role: 'user',
  onboardingCompletedAt: '2026-11-27T08:00:00.123Z',
  version: 3,
};

describe('OpenAPI document', () => {
  it('is OpenAPI 3.1 with the existing routes and unique operation IDs', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(operations.map((o) => o.name).sort()).toEqual([
      'DELETE /v1/activities/{id}',
      'DELETE /v1/activities/{id}/share',
      'DELETE /v1/ai/coach/messages',
      'DELETE /v1/body-metrics/{id}',
      'DELETE /v1/custom-foods/{id}',
      'DELETE /v1/devices/{id}',
      'DELETE /v1/diary/entries/{id}',
      'DELETE /v1/diary/water/{id}',
      'DELETE /v1/dishes/{id}',
      'DELETE /v1/exercises/{id}',
      'DELETE /v1/favourite-foods/{id}',
      'DELETE /v1/integrations/hevy',
      'DELETE /v1/me',
      'DELETE /v1/me/thresholds/{validFrom}',
      'DELETE /v1/nutrition/goal',
      'DELETE /v1/nutrition/medications/{id}',
      'DELETE /v1/planned-sessions/{id}',
      'DELETE /v1/planned-sessions/{id}/completion',
      'DELETE /v1/plans/{id}',
      'DELETE /v1/privacy-zones/{id}',
      'DELETE /v1/recipes/{id}',
      'DELETE /v1/routine-folders/{id}',
      'DELETE /v1/routines/{id}',
      'DELETE /v1/workouts/{id}',
      'GET /v1/activities',
      'GET /v1/activities/duplicates',
      'GET /v1/activities/index',
      'GET /v1/activities/records',
      'GET /v1/activities/{id}',
      'GET /v1/activities/{id}/analysis',
      'GET /v1/activities/{id}/share',
      'GET /v1/activities/{id}/streams',
      'GET /v1/activity-imports',
      'GET /v1/activity-imports/{id}',
      'GET /v1/admin/audit-log',
      'GET /v1/admin/feature-flags',
      'GET /v1/admin/users',
      'GET /v1/ai/coach/messages',
      'GET /v1/ai/nutrition/recognitions/{id}',
      'GET /v1/ai/overall-analyses',
      'GET /v1/ai/overall-analyses/{id}',
      'GET /v1/body-metrics',
      'GET /v1/body-metrics/trend',
      'GET /v1/body-metrics/{id}',
      'GET /v1/custom-foods',
      'GET /v1/custom-foods/{id}',
      'GET /v1/devices',
      'GET /v1/diary/days/{date}',
      'GET /v1/diary/entries/{id}',
      'GET /v1/diary/leftovers',
      'GET /v1/diary/recents',
      'GET /v1/diary/water/{id}',
      'GET /v1/dishes',
      'GET /v1/dishes/{id}',
      'GET /v1/exercises',
      'GET /v1/exercises/{id}',
      'GET /v1/exercises/{id}/progress',
      'GET /v1/favourite-foods',
      'GET /v1/favourite-foods/{id}',
      'GET /v1/foods',
      'GET /v1/foods/{source}/{ref}',
      'GET /v1/health',
      'GET /v1/health/ready',
      'GET /v1/integrations/hevy',
      'GET /v1/me',
      'GET /v1/me/apple',
      'GET /v1/me/consents',
      'GET /v1/me/export',
      'GET /v1/me/export/download',
      'GET /v1/me/thresholds',
      'GET /v1/nutrition/goal',
      'GET /v1/nutrition/medications',
      'GET /v1/nutrition/targets',
      'GET /v1/planned-sessions',
      'GET /v1/planned-sessions/{id}',
      'GET /v1/plans',
      'GET /v1/plans/draft',
      'GET /v1/plans/{id}',
      'GET /v1/privacy-zones',
      'GET /v1/recipes',
      'GET /v1/recipes/{id}',
      'GET /v1/routine-folders',
      'GET /v1/routine-folders/{id}',
      'GET /v1/routines',
      'GET /v1/routines/{id}',
      'GET /v1/routines/{id}/progression',
      'GET /v1/shares/{token}',
      'GET /v1/summaries/weekly',
      'GET /v1/sync/pull',
      'GET /v1/sync/snapshot',
      'GET /v1/training-load',
      'GET /v1/vo2max',
      'GET /v1/workouts',
      'GET /v1/workouts/index',
      'GET /v1/workouts/{id}',
      'GET /v1/workouts/{id}/analysis',
      'PATCH /v1/activities/{id}',
      'PATCH /v1/exercises/{id}',
      'PATCH /v1/me',
      'PATCH /v1/planned-sessions/{id}',
      'PATCH /v1/plans/{id}',
      'PATCH /v1/privacy-zones/{id}',
      'POST /v1/activities/duplicates',
      'POST /v1/activities/{id}/analysis/regenerate',
      'POST /v1/activities/{id}/share/preview',
      'POST /v1/activity-imports',
      'POST /v1/activity-imports/{id}/cancel',
      'POST /v1/activity-imports/{id}/submit',
      'POST /v1/ai/coach/changes/{id}/undo',
      'POST /v1/ai/coach/messages',
      'POST /v1/ai/nutrition/dish-titles',
      'POST /v1/ai/nutrition/label-scans',
      'POST /v1/ai/nutrition/label-scans/{id}/read',
      'POST /v1/ai/nutrition/recognitions',
      'POST /v1/ai/nutrition/recognitions/{id}/answers',
      'POST /v1/ai/nutrition/recognitions/{id}/submit',
      'POST /v1/ai/overall-analyses',
      'POST /v1/ai/plan-generations',
      'POST /v1/ai/routine-generations',
      'POST /v1/body-metrics',
      'POST /v1/contact',
      'POST /v1/custom-foods',
      'POST /v1/devices/exchange',
      'POST /v1/devices/link',
      'POST /v1/devices/revoke-all',
      'POST /v1/diary/entries',
      'POST /v1/diary/water',
      'POST /v1/dishes',
      'POST /v1/dishes/from-entries',
      'POST /v1/dishes/{id}/portions',
      'POST /v1/dishes/{id}/recipe',
      'POST /v1/dishes/{id}/rest',
      'POST /v1/exercises',
      'POST /v1/favourite-foods',
      'POST /v1/integrations/hevy/routines/import',
      'POST /v1/integrations/hevy/webhook/{webhookId}',
      'POST /v1/me/apple/tokens',
      'POST /v1/me/export',
      'POST /v1/me/sign-out',
      'POST /v1/nutrition/medications',
      'POST /v1/plans',
      'POST /v1/plans/{id}/accept',
      'POST /v1/plans/{id}/adaptations',
      'POST /v1/plans/{id}/sessions',
      'POST /v1/privacy-zones',
      'POST /v1/recipes',
      'POST /v1/recipes/{id}/dishes',
      'POST /v1/routine-folders',
      'POST /v1/routines',
      'POST /v1/sync/push',
      'POST /v1/workouts/{id}/analysis/regenerate',
      'PUT /v1/activities/{id}/share',
      'PUT /v1/activities/{id}/streams',
      'PUT /v1/admin/feature-flags/{key}',
      'PUT /v1/admin/users/{id}/ai-quota',
      'PUT /v1/admin/users/{id}/entitlement',
      'PUT /v1/ai/nutrition/recognitions/{id}/photo',
      'PUT /v1/body-metrics/{id}',
      'PUT /v1/custom-foods/{id}',
      'PUT /v1/diary/entries/{id}',
      'PUT /v1/diary/water/{id}',
      'PUT /v1/dishes/{id}',
      'PUT /v1/favourite-foods/{id}',
      'PUT /v1/integrations/hevy',
      'PUT /v1/me/consents/{purpose}',
      'PUT /v1/me/thresholds/{validFrom}',
      'PUT /v1/nutrition/active-energy',
      'PUT /v1/nutrition/goal',
      'PUT /v1/nutrition/medications/{id}',
      'PUT /v1/planned-sessions/{id}/completion',
      'PUT /v1/recipes/{id}',
      'PUT /v1/routine-folders/{id}',
      'PUT /v1/routines/{id}',
    ]);
    const ids = operations.map((o) => o.op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('requires the bearer token everywhere but on the public health, contact, share, device exchange and Hevy webhook routes', () => {
    expect(doc.components.securitySchemes.bearer).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(doc.security).toEqual([{ bearer: [] }]);
    for (const { name, op } of operations)
      expect(op.security, name).toEqual(
        name.startsWith('GET /v1/health') ||
          name === 'POST /v1/contact' ||
          name === 'GET /v1/shares/{token}' ||
          name === 'POST /v1/devices/exchange' ||
          name === 'POST /v1/integrations/hevy/webhook/{webhookId}' ||
          name === 'PUT /v1/ai/nutrition/recognitions/{id}/photo'
          ? []
          : undefined,
      );
    for (const name of ['GET /v1/me', 'PATCH /v1/me', 'DELETE /v1/me'])
      expect(operation(name).responses['401'].headers['WWW-Authenticate'].schema).toEqual({
        type: 'string',
        const: 'Bearer',
      });
  });

  it('describes every error as problem+json and nothing else', () => {
    for (const { name, op } of operations)
      for (const [status, response] of Object.entries(op.responses as Json)) {
        if (status.startsWith('2') || status === '304') continue;
        expect(Object.keys(response.content as Json), `${name} ${status}`).toEqual([PROBLEM_CONTENT_TYPE]);
        expect(response.content[PROBLEM_CONTENT_TYPE].schema).toEqual({ $ref: '#/components/schemas/Problem' });
      }
    expect(schemas.Problem.required).toEqual(['type', 'title', 'status', 'code']);
  });

  it('returns the ETag on /v1/me and needs it in If-Match to update', () => {
    for (const name of ['GET /v1/me', 'PATCH /v1/me'])
      expect(operation(name).responses['200'].headers.ETag).toMatchObject({ required: true });
    // The bodyless 304 keeps the validator and the caching header.
    const notModified = operation('GET /v1/me').responses['304'];
    expect(notModified).not.toHaveProperty('content');
    expect(notModified.headers.ETag).toMatchObject({ required: true });
    // Informational headers are optional, so a proxy that drops one can't make a client reject the response.
    expect(notModified.headers['Cache-Control']).not.toHaveProperty('required');
    const patch = operation('PATCH /v1/me');
    expect(patch.parameters).toContainEqual(
      expect.objectContaining({ in: 'header', name: 'If-Match', required: true }),
    );
    expect(Object.keys(patch.responses as Json)).toEqual(expect.arrayContaining(['400', '412', '428']));
  });

  it('documents conditional GETs and throttling on the public health routes too', () => {
    for (const name of ['GET /v1/health', 'GET /v1/health/ready']) {
      const op = operation(name);
      expect(op.parameters).toContainEqual(expect.objectContaining({ in: 'header', name: 'If-None-Match' }));
      expect(op.responses['200'].headers).toHaveProperty('ETag');
      expect(op.responses['304']).not.toHaveProperty('content');
      expect(op.responses['304'].headers).toHaveProperty('ETag');
      // Express adds the weak tag; documented, but not required.
      expect(op.responses['200'].headers.ETag).not.toHaveProperty('required');
      expect(op.responses['429'].headers).toHaveProperty('Retry-After');
    }
  });

  it('keeps response objects open and request bodies closed', () => {
    for (const name of ['Me', 'Problem', 'HealthStatus'])
      expect(schemas[name]).not.toHaveProperty('additionalProperties');
    expect(schemas.MeUpdate).toMatchObject({ additionalProperties: false, minProperties: 1 });
    expect(Object.keys(schemas.MeUpdate.properties as Json)).not.toContain('role');
    // Nullable fields use the 3.1 type array: swift-openapi-generator drops `anyOf: [X, { type: 'null' }]` properties.
    expect(JSON.stringify(doc)).not.toContain('"anyOf"');
    expect(schemas.Me.properties.sex).toEqual({ type: ['string', 'null'], enum: ['female', 'male', null] });
    expect(schemas.MeUpdate.properties.heightCm).toEqual({ type: ['number', 'null'], minimum: 50, maximum: 300 });
    // The name is trimmed before its length is checked, so the spec has no raw length limits, only a non-blank rule.
    const name = schemas.MeUpdate.properties.displayName as Json;
    expect(name).toMatchObject({ type: ['string', 'null'], pattern: '\\S' });
    expect(name).not.toHaveProperty('minLength');
    expect(name).not.toHaveProperty('maxLength');
    const nonBlank = new RegExp(name.pattern as string);
    for (const [input, valid] of [
      [`${' '.repeat(100)}A`, true],
      ['\u00a0\u2003\n\t', false],
      ['   ', false],
    ] as const) {
      expect(MeUpdate.safeParse({ displayName: input }).success, JSON.stringify(input)).toBe(valid);
      expect(nonBlank.test(input), JSON.stringify(input)).toBe(valid);
    }
    // The Zod regex is case-insensitive, which a JSON Schema pattern can't express: no pattern rather than a wrong one.
    expect(schemas.MeUpdate.properties.timeZone).not.toHaveProperty('pattern');
  });
});

describe('response schemas', () => {
  it('accept what the API returns', () => {
    expect(Me.parse(me)).toEqual(me);
    expect(HealthStatus.parse({ status: 'ok' })).toEqual({ status: 'ok' });
    const body = { type: 'about:blank', title: 'Precondition Required', status: 428, code: 'precondition_required' };
    expect(Problem.parse(body)).toEqual(body);
  });

  it('refuse malformed bodies', () => {
    expect(Me.safeParse({ ...me, onboardingCompletedAt: '2026-11-27' }).success).toBe(false);
    expect(Me.safeParse({ ...me, version: 0 }).success).toBe(false);
    expect(Me.safeParse({ ...me, role: 'owner' }).success).toBe(false);
    expect(Problem.safeParse({ type: 'about:blank', title: 'OK', status: 200, code: 'x' }).success).toBe(false);
  });

  it('decode a problem with a code this build does not know yet', () => {
    const body = { type: 'about:blank', title: 'Conflict', status: 409, code: 'some_future_code' };
    expect(Problem.parse(body).code).toBe('some_future_code');
    expect(isProblemCode(body.code)).toBe(false);
    expect(isProblemCode('device_revoked')).toBe(true);
  });

  it('validates custom heart-rate zone boundaries and accepts open load strings in responses', () => {
    const apple = { appleHealth: true, hrZoneBoundaries: [125, 145, 162, 178] };
    expect(ThresholdOverrideUpdate.safeParse(apple).success).toBe(true);
    expect(ThresholdOverrideUpdate.safeParse({ ...apple, hrMax: 190 }).success).toBe(false);
    expect(ThresholdOverrideUpdate.safeParse({ appleHealth: true }).success).toBe(false);
    expect(ThresholdOverrideUpdate.safeParse({ appleHealth: false }).success).toBe(false);
    expect(ThresholdOverrideUpdate.safeParse({ hrZoneBoundaries: [125, 145, 162, 178] }).success).toBe(true);
    expect(ThresholdOverrideUpdate.safeParse({ hrZoneBoundaries: [125, 145, 145, 178] }).success).toBe(false);
    expect(ThresholdOverrideUpdate.safeParse({ hrZoneBoundaries: [125, 145, 162] }).success).toBe(false);
    expect(
      ActivityTrainingLoad.parse({
        model: 'future_model',
        value: 181.2,
        method: 'future_method',
        intensityFactor: 1.04,
        isEstimate: false,
        thresholds: [{ key: 'future_key', value: 250, isEstimate: true }],
      }).model,
    ).toBe('future_model');
  });
});
