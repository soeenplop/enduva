import * as z from 'zod';
import { createDocument, type ZodOpenApiPathItemObject, type ZodOpenApiResponseObject } from 'zod-openapi';

import {
  Activity,
  ActivityData,
  ActivityDuplicates,
  DuplicateQuery,
  MergeActivities,
  ActivityIndex,
  ActivityIndexQuery,
  ActivityList,
  ActivityListQuery,
  ActivityStreams,
  ActivityUpdate,
  PersonalRecordList,
  PersonalRecordsQuery,
} from './activity.js';
import {
  ActivityAnalysis,
  AiRecognition,
  AiRecognitionAnswers,
  AiRecognitionCreate,
  AiRecognitionUpload,
  GeneratedProgram,
  PlanGenerationRequest,
  RoutineGenerationRequest,
  WorkoutAnalysis,
} from './ai.js';
import { CoachCard, CoachMessageRequest, CoachReply, CoachThread } from './coach.js';
import { NutritionLabel, NutritionLabelScanUpload } from './nutrition-label.js';
import { OverallAnalysis, OverallAnalysisList } from './overall-analysis.js';
import { ActivityImport, ActivityImportCreate, ActivityImportList, ActivityImportUpload } from './activity-import.js';
import {
  AdminAiQuotaUpdate,
  AdminAuditLog,
  AdminAuditQuery,
  AdminEntitlementUpdate,
  AdminUser,
  AdminUserList,
  AdminUsersQuery,
  FeatureFlag,
  FeatureFlagKey,
  FeatureFlagList,
  FeatureFlagUpdate,
} from './admin.js';
import { AppleStatus, AppleTokenGrant } from './apple.js';
import {
  BodyMetric,
  BodyMetricData,
  BodyMetricList,
  BodyMetricListQuery,
  BodyMetricTrend,
  BodyMetricTrendQuery,
} from './body.js';
import { Consent, ConsentList, ConsentPurpose, ConsentUpdate } from './consent.js';
import { ContactMessage } from './contact.js';
import { DataExport } from './data-export.js';
import { DeviceExchange, DeviceLink, DeviceList, DeviceSession } from './device.js';
import {
  CombineEntriesRequest,
  CombineEntriesResult,
  CookRecipe,
  CustomFood,
  CustomFoodData,
  CustomFoodList,
  DiaryDay,
  DiaryEntry,
  DiaryEntryData,
  DiaryRecentList,
  DiaryRecentsQuery,
  Dish,
  DishData,
  DishList,
  DishPortionRequest,
  DishPortionResult,
  DishRestRequest,
  DishTitleRequest,
  DishTitleSuggestion,
  DishToRecipeRequest,
  DishToRecipeResult,
  FavouriteFood,
  FavouriteFoodData,
  FavouriteFoodList,
  Recipe,
  RecipeData,
  RecipeList,
  WaterEntry,
  WaterEntryData,
} from './diary.js';
import { Exercise, ExerciseCreate, ExerciseList, ExerciseListQuery, ExerciseUpdate } from './exercise.js';
import { Food, FoodQuery, FoodSearchQuery, FoodSearchResult, FoodSource } from './food.js';
import { HealthStatus } from './health.js';
import { HevyConnect, HevyConnection, HevyRoutineImport, HevyStatus } from './hevy.js';
import { AccountDeletion, Me, MeUpdate } from './me.js';
import {
  MedicationPeriod,
  MedicationPeriodData,
  MedicationPeriodList,
  DailyActiveEnergyUpload,
  NutritionGoal,
  NutritionGoalData,
  NutritionTargets,
  NutritionTargetsQuery,
} from './nutrition.js';
import {
  PlanAdaptation,
  PlanCreate,
  PlannedSession,
  PlannedSessionCompletion,
  PlannedSessionData,
  PlannedSessionList,
  PlannedSessionListQuery,
  PlannedSessionUpdate,
  PlanUpdate,
  TrainingPlan,
  TrainingPlanDetail,
  TrainingPlanDraft,
  TrainingPlanList,
} from './plan.js';
import { Problem, PROBLEM_CONTENT_TYPE } from './problem.js';
import {
  ActivityShare,
  ActivitySharePreview,
  ActivityShareUpdate,
  PrivacyZone,
  PrivacyZoneCreate,
  PrivacyZoneList,
  PrivacyZoneUpdate,
  PublicActivityShare,
} from './share.js';
import {
  SyncFeaturesHeader,
  SyncPullQuery,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  SyncSnapshotQuery,
  SyncSnapshotResponse,
} from './sync.js';
import {
  ThresholdOverrideUpdate,
  Thresholds,
  ThresholdsQuery,
  TrainingLoad,
  TrainingLoadQuery,
} from './training-load.js';
import {
  ExerciseProgress,
  Routine,
  RoutineData,
  RoutineFolder,
  RoutineFolderData,
  RoutineFolderList,
  RoutineList,
  RoutineProgression,
  Workout,
  WorkoutData,
  WorkoutExerciseData,
  WorkoutIndex,
  WorkoutList,
  WorkoutListQuery,
  WorkoutSetData,
} from './strength.js';
import { Vo2maxQuery, Vo2maxReadingData, Vo2maxTrend } from './vo2max.js';
import { WeeklySummary, WeeklySummaryQuery } from './summary.js';

/** An error answered as problem details; `headers` adds the ones that status always carries. */
const problem = (description: string, headers?: ZodOpenApiResponseObject['headers']): ZodOpenApiResponseObject => ({
  description,
  ...(headers === undefined ? {} : { headers }),
  content: { [PROBLEM_CONTENT_TYPE]: { schema: Problem } },
});

const json = (description: string, schema: z.ZodType, headers?: ZodOpenApiResponseObject['headers']) => ({
  description,
  ...(headers === undefined ? {} : { headers }),
  content: { 'application/json': { schema } },
});

/**
 * `X.nullable()` renders as `anyOf: [X, { type: 'null' }]`, which swift-openapi-generator drops (the property
 * vanishes from the Swift type). Render it in the OpenAPI 3.1 form `type: [X, 'null']` instead, which it maps to an
 * Optional. Only for a plain typed `X`; anything else stays as Zod rendered it.
 */
function typeArrayNullable(jsonSchema: Record<string, unknown>): void {
  const { anyOf } = jsonSchema;
  if (!Array.isArray(anyOf) || anyOf.length !== 2) return;
  const schemas = anyOf as Record<string, unknown>[];
  const isNull = (schema: Record<string, unknown>) => schema.type === 'null' && Object.keys(schema).length === 1;
  const inner = schemas.find((schema) => !isNull(schema));
  if (inner === undefined || !schemas.some(isNull) || typeof inner.type !== 'string') return;
  delete jsonSchema.anyOf;
  Object.assign(jsonSchema, inner, { type: [inner.type, 'null'] });
  if (Array.isArray(inner.enum)) jsonSchema.enum = [...(inner.enum as unknown[]), null];
}

const strongEtag = z.string().meta({
  description: 'Strong entity tag of the returned version. Opaque: send it back unchanged, never parse it.',
  example: '"3-Yk1oQ2J4dE9wN3F1cjVzVg"',
});

/** Express tags every other JSON body with a weak ETag of its bytes, and answers a matching `If-None-Match` with 304. */
const weakEtag = z
  .string()
  .optional()
  .meta({ description: 'Weak entity tag of the body. Opaque', example: 'W/"f-VaSQ4oDUiZblZNAEkkN+sX+q3Sg"' });

// Informational headers are optional: a client must not reject a response because a proxy dropped one.
const noStore = z.string().optional().meta({ description: 'Always `no-store`', example: 'no-store' });

/** The validator and caching headers of a body response, and of the bodyless 304 that answers a matching tag. */
const cacheHeaders = (etag: z.ZodString | z.ZodOptional<z.ZodString>) =>
  z.object({ ETag: etag, 'Cache-Control': noStore });

const conditional = {
  header: z.object({ 'If-None-Match': z.string().optional().meta({ description: 'ETag of a cached copy' }) }),
};

const notModified = (etag: z.ZodString | z.ZodOptional<z.ZodString>): ZodOpenApiResponseObject => ({
  description: 'The cached copy named by `If-None-Match` is current. No body',
  headers: cacheHeaders(etag),
});

/** The throttler answers every route, public ones too (per client IP and endpoint). */
const throttled = problem(
  '`rate_limited`',
  z.object({ 'Retry-After': z.string().meta({ description: 'Seconds to wait' }) }),
);

/** Errors every authenticated route can answer, besides its own. */
const authenticatedErrors = {
  '401': problem(
    '`unauthorized`: missing, invalid or revoked token or session. `device_revoked`: wipe local data',
    z.object({ 'WWW-Authenticate': z.literal('Bearer') }),
  ),
  '429': throttled,
  '503': problem('`database_unavailable` or `auth_unavailable`'),
  default: problem('Any other error, e.g. `internal_error`'),
} satisfies Record<string, ZodOpenApiResponseObject>;

/** The admin endpoints (ADR-0012): signed in, and an admin. */
const adminErrors = {
  ...authenticatedErrors,
  '403': problem('`forbidden`: the user is not an admin'),
};
const adminUserId = z.object({ id: z.uuid() });

/** Irreversible privacy changes are recorded in the privacy event log first (ADR-0007); without it nothing changes. */
const privacyLogUnavailable = problem('`database_unavailable`, `auth_unavailable` or `privacy_log_unavailable`');

const activityId = z.object({ id: z.uuid() });
const privacyZoneId = z.object({ id: z.uuid() });
const medicationId = z.object({ id: z.uuid() });
const planId = z.object({ id: z.uuid() });
const plannedSessionId = z.object({ id: z.uuid() });
const exerciseId = z.object({ id: z.uuid() });
const foodRef = z.object({
  source: FoodSource,
  ref: z
    .string()
    .min(1)
    .max(64)
    .meta({ description: 'The food’s key in its dataset: a BLS code, or a barcode for `off`' }),
});
const workoutId = z.object({ id: z.uuid() });
const routineId = z.object({ id: z.uuid() });

const versionTag = z.string().meta({ description: 'The version as a strong tag', example: '"3"' });
const ifMatchVersion = z.object({
  'If-Match': z.string().meta({ description: 'The current version as a strong tag: `"<version>"`', example: '"3"' }),
});

/**
 * Create, read, replace and delete of a synced strength entity over REST (task 2.2): `name` as in `listRoutines`,
 * e.g. `Routine`. Writes take the whole payload, like a sync upsert; edits and deletes need `If-Match`.
 */
function syncedCrudPaths(name: string, data: z.ZodType, one: z.ZodType, list: z.ZodType) {
  const tagged = (description: string) => json(description, one, cacheHeaders(versionTag));
  const precondition = {
    '412': problem('`precondition_failed`: `If-Match` names another version. Reload, then retry'),
    '428': problem('`precondition_required`: `If-Match` is missing'),
  };
  const body = { required: true, content: { 'application/json': { schema: data } } };
  const path = { id: z.uuid() };
  return {
    collection: {
      get: {
        operationId: `list${name}s`,
        summary: `The user’s ${name.toLowerCase()}s`,
        responses: {
          '200': json('All live ones', list, z.object({ 'Cache-Control': noStore })),
          ...authenticatedErrors,
        },
      },
      post: {
        operationId: `create${name}`,
        summary: `Create a ${name.toLowerCase()}`,
        requestBody: body,
        responses: { '201': tagged('Created'), '400': problem('`bad_request`: invalid body'), ...authenticatedErrors },
      },
    },
    item: {
      get: {
        operationId: `get${name}`,
        summary: `A ${name.toLowerCase()}`,
        requestParams: { path: z.object(path) },
        responses: { '200': tagged('Found'), '404': problem('`not_found`'), ...authenticatedErrors },
      },
      put: {
        operationId: `replace${name}`,
        summary: `Replace a ${name.toLowerCase()}`,
        requestParams: { path: z.object(path), header: ifMatchVersion },
        requestBody: body,
        responses: {
          '200': tagged('Replaced'),
          '400': problem('`bad_request`: invalid id or body'),
          '404': problem('`not_found`'),
          ...precondition,
          ...authenticatedErrors,
        },
      },
      delete: {
        operationId: `delete${name}`,
        summary: `Delete a ${name.toLowerCase()} (a tombstone that devices pull)`,
        requestParams: { path: z.object(path), header: ifMatchVersion },
        responses: {
          '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
          '404': problem('`not_found`'),
          ...precondition,
          ...authenticatedErrors,
        },
      },
    },
  } satisfies Record<string, ZodOpenApiPathItemObject>;
}
const routineFolderPaths = syncedCrudPaths('RoutineFolder', RoutineFolderData, RoutineFolder, RoutineFolderList);
const routinePaths = syncedCrudPaths('Routine', RoutineData, Routine, RoutineList);

/** Body metrics (task 3.3b): health data, so everything but a delete needs the consent; the list takes a range. */
const bodyMetricPaths = syncedCrudPaths('BodyMetric', BodyMetricData, BodyMetric, BodyMetricList);
const noConsent = { '403': problem('`consent_required`: no active `health_data` consent') };
for (const operation of [bodyMetricPaths.collection.post, bodyMetricPaths.item.get, bodyMetricPaths.item.put])
  Object.assign(operation.responses, noConsent);
Object.assign(bodyMetricPaths.item.put.responses, {
  '400': problem('`bad_request`: invalid id or body, or a changed `source` or `externalId`'),
  '409': problem('`already_exists`: another value has this HealthKit sample id'),
});
Object.assign(bodyMetricPaths.collection.post, {
  description:
    'A manual value (`source: manual`); HealthKit samples come through the sync push, which stores each once.',
});
const customFoodPaths = syncedCrudPaths('CustomFood', CustomFoodData, CustomFood, CustomFoodList);
const favouritePaths = syncedCrudPaths('FavouriteFood', FavouriteFoodData, FavouriteFood, FavouriteFoodList);
const alreadyFavourite = { '409': problem('`already_exists`: the food is a favourite already') };
const favouriteFoodPaths = {
  collection: {
    ...favouritePaths.collection,
    post: {
      ...favouritePaths.collection.post,
      responses: { ...favouritePaths.collection.post.responses, ...alreadyFavourite },
    },
  },
  item: {
    ...favouritePaths.item,
    put: { ...favouritePaths.item.put, responses: { ...favouritePaths.item.put.responses, ...alreadyFavourite } },
  },
} satisfies Record<string, ZodOpenApiPathItemObject>;
/** Diary and water entries are health data: reads and writes need the `health_data` consent. No list: by day. */
function healthDataItemPaths(name: string, data: z.ZodType, one: z.ZodType) {
  const { collection, item } = syncedCrudPaths(name, data, one, z.never());
  const consent = { '403': problem('`consent_required`: no active `health_data` consent') };
  return {
    collection: { post: { ...collection.post, responses: { ...collection.post.responses, ...consent } } },
    item: {
      ...item,
      get: { ...item.get, responses: { ...item.get.responses, ...consent } },
      put: { ...item.put, responses: { ...item.put.responses, ...consent } },
    },
  } satisfies Record<string, ZodOpenApiPathItemObject>;
}
const diaryEntryPaths = healthDataItemPaths('DiaryEntry', DiaryEntryData, DiaryEntry);
const waterEntryPaths = healthDataItemPaths('WaterEntry', WaterEntryData, WaterEntry);
/** Recipes (task 3.9) describe food, like custom foods: no consent needed. */
const recipePaths = syncedCrudPaths('Recipe', RecipeData, Recipe, RecipeList);
/** Dishes are part of the diary: health data, so everything but a delete needs the consent. */
const dishPaths = syncedCrudPaths('Dish', DishData, Dish, DishList);
const dishConsent = { '403': problem('`consent_required`: no active `health_data` consent') };
for (const operation of [dishPaths.collection.get, dishPaths.collection.post, dishPaths.item.get, dishPaths.item.put])
  Object.assign(operation.responses, dishConsent);
Object.assign(dishPaths.collection.get, { summary: 'The user’s dishes, with what each has left' });
Object.assign(dishPaths.collection.post, {
  summary: 'Create a dish ad hoc',
  description: 'A cooked batch without a recipe. To cook a recipe, use `cookRecipe`.',
});
Object.assign(dishPaths.item.put, {
  summary: 'Adjust a dish',
  description:
    'Swap, add or remove ingredients, change amounts or the yield. Logged portions keep their snapshots and shares. To keep the changes, save them with `saveDishAsRecipe`.',
});
const dishId = z.object({ id: z.uuid() });
const dishPortionResponses = {
  '201': json(
    'The new diary entry and the dish’s remainder',
    DishPortionResult,
    z.object({ 'Cache-Control': noStore }),
  ),
  '403': problem('`consent_required`: no active `health_data` consent'),
  '404': problem('`not_found`: no such dish'),
  '409': problem('`dish_portion_exceeds_remainder`: the dish is finished or has less left than the portion'),
  ...authenticatedErrors,
};
const shareToken = z.object({ token: z.string().min(1).max(128) });
const hevyWebhookId = z.object({ webhookId: z.uuid() });

export const openApiDocument = createDocument(
  {
    openapi: '3.1.0',
    info: {
      title: 'Enduva API',
      version: '1',
      description: 'Generated from the Zod contracts in `@enduva/contracts`. Do not edit `openapi.json` by hand.',
    },
    security: [{ bearer: [] }],
    paths: {
      '/v1/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Liveness',
          security: [],
          requestParams: conditional,
          responses: {
            '200': json('The process serves requests', HealthStatus, cacheHeaders(weakEtag)),
            '304': notModified(weakEtag),
            '429': throttled,
            default: problem('Any other error'),
          },
        },
      },
      '/v1/health/ready': {
        get: {
          operationId: 'getReadiness',
          summary: 'Readiness: the database is reachable and the privacy event log, if enabled, is usable',
          security: [],
          requestParams: conditional,
          responses: {
            '200': json('Ready', HealthStatus, cacheHeaders(weakEtag)),
            '304': notModified(weakEtag),
            '429': throttled,
            '503': problem('`database_unavailable` or `privacy_log_unavailable` (enabled but unusable, ADR-0007)'),
            default: problem('Any other error'),
          },
        },
      },
      '/v1/contact': {
        post: {
          operationId: 'sendContactMessage',
          summary: "Send a message through the landing page's contact form",
          description:
            "Public, JSON-only, for the landing page's origin (CORS). Checks the Turnstile token (bound to the `contact` action and configured landing hostnames), then mails the message to the operator via Resend with `Reply-To` set to `email`. Enduva's database and logs never store the message; Resend keeps its delivery logs and the message content under its own provider retention terms (typically up to 30 days). A filled-in honeypot (`website`) is answered like a delivery but dropped. Limited to a few requests per client IP.",
          security: [],
          requestBody: { required: true, content: { 'application/json': { schema: ContactMessage } } },
          responses: {
            '204': {
              description: 'Delivered to the mail provider. No body',
              headers: z.object({ 'Cache-Control': noStore }),
            },
            '400': problem(
              '`bad_request`: invalid body, echoes no input. `captcha_failed`: Turnstile refused the token or context did not match',
            ),
            '415': problem('`unsupported_media_type`: `Content-Type` must be `application/json`'),
            '429': throttled,
            '503': problem('`contact_unavailable`: not configured, or Turnstile or the mail provider failed'),
            default: problem('Any other error'),
          },
        },
      },
      '/v1/me': {
        get: {
          operationId: 'getMe',
          summary: "The signed-in user's profile",
          description: '`heightCm` is health data: `null` while the user has no active `health_data` consent.',
          requestParams: conditional,
          responses: {
            '200': json('The profile', Me, cacheHeaders(strongEtag)),
            '304': notModified(strongEtag),
            ...authenticatedErrors,
          },
        },
        patch: {
          operationId: 'updateMe',
          summary: 'Update the user-editable profile fields',
          description:
            'JSON merge semantics: a missing field stays, `null` clears it. Needs the current ETag from `GET` in `If-Match`.',
          requestParams: {
            header: z.object({
              'If-Match': z.string().meta({ description: 'Exactly one strong ETag: the current one. No `*`, no list' }),
            }),
          },
          requestBody: { required: true, content: { 'application/json': { schema: MeUpdate } } },
          responses: {
            '200': json('The updated profile', Me, cacheHeaders(strongEtag)),
            '400': problem('`bad_request`: the body is invalid. Echoes no input'),
            '403': problem('`consent_required`: the update sets health data without an active `health_data` consent'),
            '412': problem('`precondition_failed`: `If-Match` is outdated or not a single strong tag of this user'),
            '428': problem('`precondition_required`: `If-Match` is missing'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteMe',
          summary: "Delete the signed-in user's account",
          description:
            'Irreversible. From the response on, every token of the account answers `401 device_revoked` (wipe local data), also after the purge, and the server deletes all of its data shortly after: rows, files, jobs and the Supabase Auth user. Send it only after the user confirmed.',
          requestBody: { required: true, content: { 'application/json': { schema: AccountDeletion } } },
          responses: {
            '202': {
              description:
                'Deletion accepted. The account is disabled now; its data is deleted in the background. No body',
              headers: z.object({ 'Cache-Control': noStore }),
            },
            '400': problem('`bad_request`: the body is not the confirmation'),
            ...authenticatedErrors,
            '503': privacyLogUnavailable,
          },
        },
      },
      '/v1/me/apple': {
        get: {
          operationId: 'getAppleStatus',
          summary: 'Whether the account uses Sign in with Apple and its authorization can be revoked',
          responses: {
            '200': json('The Apple status', AppleStatus, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/me/sign-out': {
        post: {
          operationId: 'signOutSession',
          summary: 'End this session (sign-out)',
          description:
            'Called by a client when it signs out, before its Auth logout: the requesting session is ended at once, so none of its tokens are accepted any more, and then at Auth. The account’s other sessions and devices stay signed in.',
          responses: {
            '204': { description: 'Signed out', headers: z.object({ 'Cache-Control': noStore }) },
            ...authenticatedErrors,
          },
        },
      },
      '/v1/me/apple/tokens': {
        post: {
          operationId: 'storeAppleToken',
          summary: 'Hand the server an Apple authorization code or refresh token',
          description:
            'The server redeems or checks it with Apple under the client ID of `client` and keeps the refresh token, encrypted, so that deleting the account revokes the Apple authorization. Replaces an earlier token of the same client. The token must belong to the Apple ID the account signs in with.',
          requestBody: { required: true, content: { 'application/json': { schema: AppleTokenGrant } } },
          responses: {
            '204': { description: 'Stored. No body', headers: z.object({ 'Cache-Control': noStore }) },
            '400': problem('`bad_request`: invalid body. `apple_grant_invalid`: Apple refused the code or token'),
            '409': problem('`apple_not_linked`: no Apple identity. `apple_account_mismatch`: another Apple ID'),
            ...authenticatedErrors,
            '503': problem('`apple_unavailable`, `database_unavailable` or `auth_unavailable`'),
          },
        },
      },
      '/v1/integrations/hevy': {
        get: {
          operationId: 'getHevyStatus',
          summary: 'Whether the account is connected to Hevy, and how its sync is doing',
          responses: {
            '200': json('The Hevy status', HevyStatus, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
        put: {
          operationId: 'connectHevy',
          summary: 'Connect Hevy with a personal Hevy API key, or replace the key',
          description:
            'The server checks the key with Hevy, keeps it encrypted and starts importing the workouts in the background (once the user has the `health_data` consent). Also creates a new webhook token: enter `webhookUrl` and `webhookAuthorization` in Hevy’s developer settings so that new workouts sync right away.',
          requestBody: { required: true, content: { 'application/json': { schema: HevyConnect } } },
          responses: {
            '200': json('Connected', HevyConnection, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body. `hevy_key_invalid`: Hevy refused the key'),
            ...authenticatedErrors,
            '503': problem('`hevy_unavailable`, `database_unavailable` or `auth_unavailable`'),
          },
        },
        delete: {
          operationId: 'disconnectHevy',
          summary: 'Disconnect Hevy',
          description:
            'Deletes the stored key and webhook token, so syncing stops and the webhook is refused; Hevy drops the webhook after its retries fail, or the user removes it in Hevy. Imported workouts stay. Idempotent.',
          responses: {
            '204': { description: 'Disconnected. No body', headers: z.object({ 'Cache-Control': noStore }) },
            ...authenticatedErrors,
          },
        },
      },
      '/v1/integrations/hevy/routines/import': {
        post: {
          operationId: 'importHevyRoutines',
          summary: 'Import the user’s routines from Hevy',
          description:
            'Reads every routine from Hevy with the stored key and creates or updates the Enduva routines, matching each by its Hevy id: importing again creates no duplicates. A routine edited or deleted in Enduva since its last import is left alone and listed in `skipped`. Exercises map like the workout import’s; one the library lacks becomes a custom exercise. Routines are training plans, not health data: no consent needed.',
          responses: {
            '200': json('Imported', HevyRoutineImport, z.object({ 'Cache-Control': noStore })),
            '400': problem('`hevy_key_invalid`: Hevy refused the stored key: connect again'),
            '409': problem(
              '`hevy_not_connected`: connect Hevy first. `hevy_routine_limit`: more than 1,000 routines in Hevy, nothing imported',
            ),
            ...authenticatedErrors,
            '503': problem(
              '`hevy_unavailable` (also when Hevy’s routine pages don’t add up), `database_unavailable` or `auth_unavailable`',
            ),
          },
        },
      },
      '/v1/integrations/hevy/webhook/{webhookId}': {
        post: {
          operationId: 'receiveHevyWebhook',
          summary: 'Hevy’s webhook: queue a sync of the connected account',
          description:
            'Called by Hevy, not by apps, when the user logs a workout. `Authorization` is the value the user entered in Hevy (`webhookAuthorization`; the token alone is accepted too). The body is ignored: the sync fetches what changed from Hevy. Unknown webhooks and wrong tokens get the same `401`.',
          security: [],
          requestParams: { path: hevyWebhookId },
          responses: {
            '200': { description: 'Sync queued. No body', headers: z.object({ 'Cache-Control': noStore }) },
            '401': problem('`unauthorized`: unknown webhook or wrong token'),
            '413': problem('`payload_too_large`: a body over 1 KiB'),
            '429': throttled,
            default: problem('Any other error'),
          },
        },
      },
      '/v1/me/consents': {
        get: {
          operationId: 'listConsents',
          summary: 'The current state of every consent purpose',
          responses: {
            '200': json('One entry per purpose', ConsentList, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/me/consents/{purpose}': {
        put: {
          operationId: 'updateConsent',
          summary: 'Grant or withdraw one consent purpose',
          description:
            'Each purpose is its own decision. Withdrawing `health_data` stops all ingestion and processing of health data at once; export and deletion stay available.',
          requestParams: { path: z.object({ purpose: ConsentPurpose }) },
          requestBody: { required: true, content: { 'application/json': { schema: ConsentUpdate } } },
          responses: {
            '200': json("The purpose's new state", Consent, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: unknown purpose or invalid body. Echoes no input'),
            '409': problem('`consent_version_outdated`: `consentVersion` is not the current text version'),
            ...authenticatedErrors,
            '503': privacyLogUnavailable,
          },
        },
      },
      '/v1/me/export': {
        get: {
          operationId: 'getDataExport',
          summary: "The status of the signed-in user's latest data export",
          responses: {
            '200': json('The latest export, or status `none`', DataExport, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'requestDataExport',
          summary: 'Request a data export',
          description:
            'The server builds a ZIP of all of the user’s data (one JSON file per table, plus their original files) in the background; poll `GET` until it is `ready`. At most one export runs per user: while one is `pending`, this returns it instead of starting another.',
          responses: {
            '202': json('The pending export', DataExport, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/me/export/download': {
        get: {
          operationId: 'downloadDataExport',
          summary: 'Download the ready data export as a ZIP',
          description:
            'Streams the latest `ready` export until it expires (24 h). Needs the bearer token like every other call, so it is fetched by the app, never opened as a bare link.',
          responses: {
            '200': {
              description: 'The ZIP',
              headers: z.object({
                'Cache-Control': noStore,
                'Content-Disposition': z.string().optional().meta({ description: '`attachment` with a file name' }),
              }),
              content: { 'application/zip': { schema: z.string().meta({ format: 'binary' }) } },
            },
            '404': problem('`not_found`: no export is ready (none requested, still pending, failed or expired)'),
            ...authenticatedErrors,
            '503': problem('`database_unavailable`, `auth_unavailable` or `storage_unavailable`'),
          },
        },
      },

      '/v1/me/thresholds': {
        get: {
          operationId: 'getThresholds',
          summary: 'The thresholds on a day, which are estimates, and the user’s overrides',
          description: 'Needs an active `health_data` consent.',
          requestParams: { query: ThresholdsQuery },
          responses: {
            '200': json('The thresholds', Thresholds, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid date'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/me/thresholds/{validFrom}': {
        put: {
          operationId: 'putThresholdOverride',
          summary: 'Set the user’s thresholds from a day on',
          description:
            'Creates or replaces the override starting that day. A user value always wins over an estimate. The loads and the training-load series from that day on are recomputed shortly after.',
          requestParams: { path: z.object({ validFrom: z.iso.date() }) },
          requestBody: { required: true, content: { 'application/json': { schema: ThresholdOverrideUpdate } } },
          responses: {
            '200': json('The thresholds on `validFrom`', Thresholds, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid day or body, or no value set'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteThresholdOverride',
          summary: 'Remove the override starting that day',
          description: 'The loads from that day on are recomputed shortly after. Works without consent.',
          requestParams: { path: z.object({ validFrom: z.iso.date() }) },
          responses: {
            '204': { description: 'Removed', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`: no override starts that day'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/training-load': {
        get: {
          operationId: 'getTrainingLoad',
          summary: 'Daily load with CTL (fitness), ATL (fatigue) and TSB (form)',
          description: 'Needs an active `health_data` consent.',
          requestParams: { query: TrainingLoadQuery },
          responses: {
            '200': json('The stored days of the range', TrainingLoad, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid range'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/summaries/weekly': {
        get: {
          operationId: 'getWeeklySummary',
          summary: 'Training and nutrition of a calendar week',
          description:
            'Computed on request from the user’s activities, workouts, planned sessions, diary and targets. Needs an active `health_data` consent.',
          requestParams: { query: WeeklySummaryQuery },
          responses: {
            '200': json('The week’s summary', WeeklySummary, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid week'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/vo2max': {
        get: {
          operationId: 'getVo2maxTrend',
          summary: 'Daily VO2max: device values, else the server’s estimates',
          description:
            'Each day shows its device value (Apple Health) if it has one; an estimate from a run fills only days without one and never replaces a device value.',
          requestParams: { query: Vo2maxQuery },
          responses: {
            '200': json('The days of the range that have a value', Vo2maxTrend, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid range'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/body-metrics': {
        get: {
          operationId: 'listBodyMetrics',
          summary: 'The user’s body metrics of a range of local days, newest first',
          requestParams: { query: BodyMetricListQuery },
          responses: {
            '200': json('The live values of the range', BodyMetricList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid kind or range'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
        post: bodyMetricPaths.collection.post,
      },
      '/v1/body-metrics/trend': {
        get: {
          operationId: 'getBodyMetricTrend',
          summary: 'Daily values of one body metric with their smoothed trend',
          requestParams: { query: BodyMetricTrendQuery },
          responses: {
            '200': json(
              'The days of the range that have a value',
              BodyMetricTrend,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid kind or range'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/body-metrics/{id}': bodyMetricPaths.item,
      '/v1/nutrition/goal': {
        get: {
          operationId: 'getNutritionGoal',
          summary: 'The user’s nutrition goal',
          description: 'Health data: needs the `health_data` consent. Removing the goal works without it.',
          responses: {
            '200': json('The goal', NutritionGoal, z.object({ 'Cache-Control': noStore })),
            '404': problem('`not_found`: no goal set yet'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
        put: {
          operationId: 'putNutritionGoal',
          summary: 'Set or replace the user’s nutrition goal',
          description: 'Replaces the whole goal; the last write wins. Health data: needs the `health_data` consent.',
          requestBody: { required: true, content: { 'application/json': { schema: NutritionGoalData } } },
          responses: {
            '200': json('The stored goal', NutritionGoal, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteNutritionGoal',
          summary: 'Remove the user’s nutrition goal',
          description: 'Works without consent.',
          responses: {
            '204': { description: 'Removed', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`: no goal set'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/nutrition/medications': {
        get: {
          operationId: 'listMedicationPeriods',
          summary: 'The user’s medication periods (GLP-1 and similar)',
          description:
            'Special-category health data: needs the `health_data` consent. Removing a period works without it.',
          responses: {
            '200': json('The periods', MedicationPeriodList, z.object({ 'Cache-Control': noStore })),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'createMedicationPeriod',
          summary: 'Add a medication period',
          description:
            'Special-category health data: needs the `health_data` consent. The effect on the kcal target is the user’s own choice; Enduva gives no medical recommendation. Record a dose change as a new period: the latest start wins on overlapping days.',
          requestBody: { required: true, content: { 'application/json': { schema: MedicationPeriodData } } },
          responses: {
            '201': json('The created period', MedicationPeriod, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/nutrition/medications/{id}': {
        put: {
          operationId: 'putMedicationPeriod',
          summary: 'Replace a medication period, e.g. to end it',
          description: 'Replaces the whole period; the last write wins. Needs the `health_data` consent.',
          requestParams: { path: medicationId },
          requestBody: { required: true, content: { 'application/json': { schema: MedicationPeriodData } } },
          responses: {
            '200': json('The stored period', MedicationPeriod, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '404': problem('`not_found`'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteMedicationPeriod',
          summary: 'Remove a medication period',
          description: 'Works without consent.',
          requestParams: { path: medicationId },
          responses: {
            '204': { description: 'Removed', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans': {
        get: {
          operationId: 'listPlans',
          summary: 'The user’s training plans, newest start first',
          description: 'Drafts (generated plans not accepted yet) are left out: `GET /v1/plans/draft` serves them.',
          responses: {
            '200': json('The plans', TrainingPlanList, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'createPlan',
          summary: 'Create a training plan, optionally with its sessions',
          description:
            'The plan starts `active` with source `manual`. At most 1,000 sessions, on any day (moves may leave the plan’s range).',
          requestBody: { required: true, content: { 'application/json': { schema: PlanCreate } } },
          responses: {
            '201': json(
              'The created plan with its sessions',
              TrainingPlanDetail,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid body'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans/draft': {
        get: {
          operationId: 'getPlanDraft',
          summary: 'The generated plan waiting to be accepted or discarded',
          description:
            'An AI-generated plan is saved as a `draft` (#695): no calendar, Today, summary, Watch schedule, adaptation, completion matching or coach sees it until `POST /v1/plans/{id}/accept`; `DELETE /v1/plans/{id}` discards it. The next generation replaces it.',
          responses: {
            '200': json('The draft, if any', TrainingPlanDraft, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans/{id}/accept': {
        post: {
          operationId: 'acceptPlan',
          summary: 'Accept a generated plan: the draft becomes `active`',
          description: 'Idempotent: a plan already accepted is returned as it is.',
          requestParams: { path: planId },
          responses: {
            '200': json(
              'The accepted plan with its sessions',
              TrainingPlanDetail,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid id'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans/{id}': {
        get: {
          operationId: 'getPlan',
          summary: 'A training plan with all its sessions',
          description: 'A draft reads as `not_found` here: `GET /v1/plans/draft` serves it.',
          requestParams: { path: planId },
          responses: {
            '200': json('The plan', TrainingPlanDetail, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
        patch: {
          operationId: 'updatePlan',
          summary: 'Change a training plan, e.g. archive it',
          description: 'Changes the fields sent; the last write wins. Completion matching uses `active` plans only.',
          requestParams: { path: planId },
          requestBody: { required: true, content: { 'application/json': { schema: PlanUpdate } } },
          responses: {
            '200': json('The stored plan', TrainingPlan, z.object({ 'Cache-Control': noStore })),
            '400': problem(
              '`bad_request`: invalid id or body, or a range longer than 366 days or ending before it starts',
            ),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deletePlan',
          summary: 'Delete a training plan with its sessions',
          description: 'The activities and workouts that completed its sessions stay. Also discards a draft.',
          requestParams: { path: planId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans/{id}/sessions': {
        post: {
          operationId: 'createPlannedSession',
          summary: 'Add a session to a training plan',
          requestParams: { path: planId },
          requestBody: { required: true, content: { 'application/json': { schema: PlannedSessionData } } },
          responses: {
            '201': json('The created session', PlannedSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '404': problem('`not_found`: no such plan'),
            '409': problem('`planned_session_limit`: the plan has 1,000 sessions'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/plans/{id}/adaptations': {
        post: {
          operationId: 'adaptPlan',
          summary: 'Adapt the current week of a training plan now',
          description:
            'Queues the adaptation of the plan’s current week (7-day blocks from its start), which the worker otherwise runs weekly, and returns it `pending`. Idempotent per plan week: a week already adapted (or waiting) returns that adaptation; a `failed` one is queued again. The worker eases the week’s open sessions when the past week was missed or partly done, its RPE was high or the athlete is fatigued (TSB), and explains it with AI when the AI training/coach consent allows. The result shows in `GET /v1/plans/{id}` (`adaptation`).',
          requestParams: { path: planId },
          responses: {
            '202': json('The adaptation of the current week', PlanAdaptation, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such plan'),
            '409': problem('`plan_not_active`: the plan isn’t `active`, or today is outside its range'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/planned-sessions': {
        get: {
          operationId: 'listPlannedSessions',
          summary: 'Planned sessions in a date range (the calendar)',
          description:
            'Sessions of the user’s `active` plans by day, then order; with `planId`, that plan’s sessions whatever its status.',
          requestParams: { query: PlannedSessionListQuery },
          responses: {
            '200': json('The sessions', PlannedSessionList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid range (at most 366 days) or plan id'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/planned-sessions/{id}': {
        get: {
          operationId: 'getPlannedSession',
          summary: 'A planned session',
          requestParams: { path: plannedSessionId },
          responses: {
            '200': json('The session', PlannedSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
        patch: {
          operationId: 'updatePlannedSession',
          summary: 'Change, move, skip or reopen a planned session',
          description:
            'Changes the fields sent; the last write wins. Moving an open session to another day makes it `moved` and keeps its first planned day in `originalDate`; moving it back makes it `planned` again. While an activity or workout is linked, its day, sport and status can’t change.',
          requestParams: { path: plannedSessionId },
          requestBody: { required: true, content: { 'application/json': { schema: PlannedSessionUpdate } } },
          responses: {
            '200': json('The stored session', PlannedSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body, or a field the session’s kind doesn’t take'),
            '404': problem('`not_found`'),
            '409': problem('`planned_session_completed`: an activity or workout is linked'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deletePlannedSession',
          summary: 'Delete a planned session',
          requestParams: { path: plannedSessionId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/planned-sessions/{id}/completion': {
        put: {
          operationId: 'linkPlannedSessionCompletion',
          summary: 'Link the activity or workout that completed a planned session',
          description:
            'An activity completes an endurance session, a strength workout a strength session; the sport may differ. The session becomes `done`. A link the activity or workout had to another session moves here, and that session reopens.',
          requestParams: { path: plannedSessionId },
          requestBody: { required: true, content: { 'application/json': { schema: PlannedSessionCompletion } } },
          responses: {
            '200': json('The completed session', PlannedSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body, or the session’s kind doesn’t match'),
            '404': problem('`not_found`: no such session, activity or workout'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'unlinkPlannedSessionCompletion',
          summary: 'Remove the link to the activity or workout of a planned session',
          description: 'The session reopens: `planned`, or `moved` if it was moved. Without a link, nothing changes.',
          requestParams: { path: plannedSessionId },
          responses: {
            '200': json('The session', PlannedSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/nutrition/active-energy': {
        put: {
          operationId: 'putDailyActiveEnergy',
          summary: 'Store Apple Health’s daily active and optional resting energy',
          description:
            'The all-day active energy per local day (steps, everyday movement and workouts; not Enduva’s own samples), today’s as the running total. Replaces the stored days it lists and keeps the others. Health data: needs the `health_data` consent.',
          requestBody: { required: true, content: { 'application/json': { schema: DailyActiveEnergyUpload } } },
          responses: {
            '204': { description: 'Stored. No body', headers: z.object({ 'Cache-Control': noStore }) },
            '400': problem('`bad_request`: invalid body'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/nutrition/targets': {
        get: {
          operationId: 'getNutritionTargets',
          summary: 'The day’s kcal and macro targets',
          description:
            'Computed per request from the goal, the profile (sex, birth date, height) and the latest weight and body fat on or before the day (body metrics), so it changes when one of them does. When the goal measures activity energy, the TDEE is average resting energy over available completed days in the preceding week (BMR fallback) plus the credited share of the daily active energy (`PUT /v1/nutrition/active-energy`) averaged over the day and the days before it; days without data count as 0, and without any data the resting basis is multiplied by 1.2. Workouts don’t change an estimated target. The effect of the medication period active on the day changes the target; the minimum intake still applies. A missing input leaves out `target` and is listed in `missing`. The macros never exceed `totalKcal`: a custom protein target above it is cut to fit and flagged with `proteinCapped`. Estimates, not medical advice.',
          requestParams: { query: NutritionTargetsQuery },
          responses: {
            '200': json('The targets', NutritionTargets, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid date'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities': {
        get: {
          operationId: 'listActivities',
          summary: 'The user’s activities, newest first',
          description: 'Needs an active `health_data` consent.',
          requestParams: { query: ActivityListQuery },
          responses: {
            '200': json('A page of activities', ActivityList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid filter, cursor or limit'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/duplicates': {
        get: {
          operationId: 'listActivityDuplicates',
          requestParams: { query: DuplicateQuery },
          summary: 'Compare up to 25 likely cross-source pairs, newest first',
          responses: {
            '200': json(
              'Suggested recordings to keep and their alternatives',
              ActivityDuplicates,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('bad_request'),
            '403': problem('consent_required'),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'mergeActivities',
          summary: 'Keep the chosen recording and tombstone its confirmed duplicate',
          description:
            'Checks both recording tags and the match again. Preserves compatible annotations and the plan link. Refuses conflicting annotations, shared recordings and conflicting plan links.',
          requestBody: { required: true, content: { 'application/json': { schema: MergeActivities } } },
          responses: {
            '204': { description: 'Merged', headers: z.object({ 'Cache-Control': noStore }) },
            '400': problem('bad_request'),
            '403': problem('consent_required'),
            '404': problem('not_found'),
            '412': problem('precondition_failed: stale recording, no match or incompatible linked data'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/index': {
        get: {
          operationId: 'listActivityIndex',
          summary: 'The user’s activities as ids and start times, newest first',
          description:
            'Only what is needed to delete an activity or revoke its share link, which stay possible after the `health_data` consent is withdrawn. Works without the consent.',
          requestParams: { query: ActivityIndexQuery },
          responses: {
            '200': json('A page of the index', ActivityIndex, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid offset or limit'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/records': {
        get: {
          operationId: 'listPersonalRecords',
          summary: 'Personal records across the user’s activities',
          description:
            'Fastest sliding-window best efforts over standard distances from activity streams, plus summary-level records (longest distance, longest duration, highest elevation gain) per sport. Needs an active `health_data` consent.',
          requestParams: { query: PersonalRecordsQuery },
          responses: {
            '200': json('The user’s personal records', PersonalRecordList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid sport filter'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/{id}': {
        get: {
          operationId: 'getActivity',
          summary: 'One activity with its laps',
          description: 'Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          responses: {
            '200': json('The activity', Activity, cacheHeaders(strongEtag)),
            '400': problem('`bad_request`: the id is not a UUID'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity of the user'),
            ...authenticatedErrors,
          },
        },
        patch: {
          operationId: 'updateActivity',
          summary: 'Edit the activity’s metadata',
          description:
            'A missing field stays, `null` clears it. Needs the current ETag from `GET` in `If-Match` and an active `health_data` consent.',
          requestParams: {
            path: activityId,
            header: z.object({ 'If-Match': z.string().meta({ description: 'The current strong ETag' }) }),
          },
          requestBody: { required: true, content: { 'application/json': { schema: ActivityUpdate } } },
          responses: {
            '200': json('The edited activity', Activity, cacheHeaders(strongEtag)),
            '400': problem('`bad_request`: the body is not a valid update. Echoes no input'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`'),
            '412': problem('`precondition_failed`: `If-Match` names another version. Reload, then retry'),
            '428': problem('`precondition_required`: `If-Match` is missing'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteActivity',
          summary: 'Delete the activity',
          description: 'Leaves a tombstone that devices pull (ADR-0004). Works without consent.',
          requestParams: { path: activityId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/{id}/analysis': {
        get: {
          operationId: 'getActivityAnalysis',
          summary: 'The AI analysis of an activity',
          description:
            'Written by the worker after ingest (activities that started in the last few days, with the AI training/coach consent) or on regenerate, in the user’s language. Poll while `pending`. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          responses: {
            '200': json('Its state, and the text once ready', ActivityAnalysis, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/{id}/analysis/regenerate': {
        post: {
          operationId: 'regenerateActivityAnalysis',
          summary: 'Write the AI analysis (again)',
          description:
            'Queues a new analysis, replacing the current one when it is done. Idempotent while one is `pending`. Counts towards the daily AI quota, also when it fails after reaching the model. One generation per user at a time. Needs the `health_data` and the AI training/coach consent.',
          requestParams: { path: activityId },
          responses: {
            '202': json('The analysis, `pending`', ActivityAnalysis, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            '404': problem('`not_found`: no such live activity'),
            ...authenticatedErrors,
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem('`database_unavailable`, `auth_unavailable`, or `ai_unavailable`: AI is switched off'),
          },
        },
      },
      '/v1/activities/{id}/streams': {
        get: {
          operationId: 'getActivityStreams',
          summary: 'The full stream of an activity',
          description:
            'The `enduva-stream-1` JSON file (parallel columns, SI units, `null` for a missing sample), sent with `Content-Encoding: gzip`. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          responses: {
            '200': {
              description: 'The stream',
              headers: z.object({ 'Cache-Control': noStore }),
              content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
            },
            '400': problem('`bad_request`: the id is not a UUID'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity, or it has no stream'),
            ...authenticatedErrors,
            '503': problem('`database_unavailable`, `auth_unavailable` or `storage_unavailable`'),
          },
        },
        put: {
          operationId: 'putActivityStreams',
          summary: 'Upload or replace the full stream',
          description:
            'Body: gzip of an `enduva-stream-1` JSON file, at most 8 MiB compressed and 32 MiB decompressed, at most 100,000 samples. Every column is as long as `time`, which strictly increases; `distance` never decreases. Needs an active `health_data` consent. Replaces an earlier stream and changes the detail’s ETag. Returns the derived data the detail shows.',
          requestParams: { path: activityId },
          requestBody: {
            required: true,
            content: { 'application/gzip': { schema: z.string().meta({ format: 'binary' }) } },
          },
          responses: {
            '200': json('The derived stream data', ActivityStreams, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: not gzip, not a valid stream file'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity'),
            '408': problem('`request_timeout`: the body took longer than 60 s'),
            '413': problem('`payload_too_large`'),
            '415': problem('`unsupported_media_type`: the body is not `application/gzip`'),
            ...authenticatedErrors,
            '503': problem('`database_unavailable`, `auth_unavailable` or `storage_unavailable`'),
          },
        },
      },
      '/v1/activities/{id}/share': {
        get: {
          operationId: 'getActivityShare',
          summary: 'The active public share link of an activity',
          requestParams: { path: activityId },
          responses: {
            '200': json('The active share link', ActivityShare, z.object({ 'Cache-Control': noStore })),
            '404': problem('`not_found`: no active share for this activity'),
            ...authenticatedErrors,
          },
        },
        put: {
          operationId: 'putActivityShare',
          summary: 'Create or update an explicit public share link for an activity',
          description:
            'Opt-in per activity; route and heart rate are hidden by default. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          requestBody: { required: true, content: { 'application/json': { schema: ActivityShareUpdate } } },
          responses: {
            '200': json('The active share link', ActivityShare, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteActivityShare',
          summary: 'Revoke the public share link of an activity immediately',
          description: 'Deletes the share so the public endpoint returns `404` right away. Works without consent.',
          requestParams: { path: activityId },
          responses: {
            '204': { description: 'Revoked', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`: no active share for this activity'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activities/{id}/share/preview': {
        post: {
          operationId: 'previewActivityShare',
          summary: 'Preview the redacted route for an activity before publishing',
          description:
            'Returns only the surviving route segments outside the user’s privacy zones and bounds derived strictly from them. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          requestBody: { required: true, content: { 'application/json': { schema: ActivityShareUpdate } } },
          responses: {
            '200': json('The redacted share preview', ActivitySharePreview, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live activity'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/foods': {
        get: {
          operationId: 'searchFoods',
          summary: 'Search the food catalog across its datasets (BLS, Open Food Facts; custom foods later)',
          description: 'Show `attributions` with the results: the datasets’ licences require it.',
          requestParams: { query: FoodSearchQuery },
          responses: {
            '200': json('The best matches', FoodSearchResult, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid query'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/foods/{source}/{ref}': {
        get: {
          operationId: 'getFood',
          summary: 'A food with its nutrients per 100 g/ml, servings and attribution; `off` looks barcodes up',
          description:
            'For `off`, `ref` is a barcode (EAN-8, UPC-A, EAN-13 or GTIN-14): a product the catalog lacks, or has for ' +
            'more than 30 days, is fetched from Open Food Facts and cached. The response `ref` is the barcode as stored ' +
            '(UPC-A and other 9–12 digit codes zero-padded to 13 digits).',
          requestParams: { path: foodRef, query: FoodQuery },
          responses: {
            '200': json('The food', Food, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid source, barcode or query'),
            '404': problem('`not_found`: no such food (for `off`: Open Food Facts doesn’t know the barcode)'),
            ...authenticatedErrors,
            '429': problem(
              '`rate_limited`: too many requests (with `Retry-After`), or the user’s live Open Food Facts lookups are ' +
                'used up for a minute and the barcode isn’t cached',
              z.object({
                'Retry-After': z.string().optional().meta({ description: 'Seconds to wait, on too many requests' }),
              }),
            ),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, or `food_source_unavailable`: Open Food Facts can’t be reached and the barcode isn’t cached',
            ),
          },
        },
      },
      '/v1/custom-foods': customFoodPaths.collection,
      '/v1/custom-foods/{id}': customFoodPaths.item,
      '/v1/ai/nutrition/dish-titles': {
        post: {
          operationId: 'suggestDishTitle',
          summary: 'Suggest a name for a dish of the given foods',
          description:
            'One call to the fast model with the food names only, when AI is configured and the user has the `health_data` and the AI nutrition consent and quota left; counts towards the daily AI quota. Otherwise, or when the model gives no usable answer, the first food names (`source: fallback`). Nothing is saved.',
          requestBody: { required: true, content: { 'application/json': { schema: DishTitleRequest } } },
          responses: {
            '200': json('The suggested name', DishTitleSuggestion, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/nutrition/label-scans': {
        post: {
          operationId: 'createNutritionLabelScan',
          summary: 'Start reading a nutrition label from a photo',
          description:
            '`PUT` the JPEG, PNG or WebP photo of the nutrition facts table (at most 8 MiB) to `upload.url`, then read it. Checks the consents and the quota before the upload. Needs the `health_data` and the AI nutrition consent.',
          responses: {
            '201': json('The scan’s upload URL', NutritionLabelScanUpload, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_nutrition` consent',
            ),
            ...authenticatedErrors,
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, `ai_unavailable` (AI is switched off) or `storage_unavailable`',
            ),
          },
        },
      },
      '/v1/ai/nutrition/label-scans/{id}/read': {
        post: {
          operationId: 'readNutritionLabelScan',
          summary: 'Read an uploaded nutrition label',
          description:
            'Synchronous: the vision model reads the uploaded photo (up to a minute) and the photo is deleted right after, whatever the outcome; a second read finds no photo. Returns the name, brand, nutrients per 100 g or ml, serving size and barcode as far as they are readable, `null` otherwise. Nothing is saved: the client pre-fills the custom-food form with it. Counts towards the daily AI quota. Needs the `health_data` and the AI nutrition consent.',
          requestParams: { path: activityId },
          responses: {
            '200': json('What the label says', NutritionLabel, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_nutrition` consent',
            ),
            '404': problem('`not_found`: no uploaded photo (never uploaded, already read, or older than 3 hours)'),
            '415': problem('`unsupported_media_type`: the upload is not a JPEG, PNG or WebP image'),
            ...authenticatedErrors,
            '429': problem(
              '`rate_limited` (a scan of the user still running, or the server busy), or `ai_quota_exceeded`: today’s AI quota is used up',
            ),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, `ai_unavailable` (AI is switched off), `storage_unavailable`, or `ai_output_invalid` (no usable answer; take a new photo)',
            ),
          },
        },
      },
      '/v1/favourite-foods': favouriteFoodPaths.collection,
      '/v1/favourite-foods/{id}': favouriteFoodPaths.item,
      '/v1/diary/entries': diaryEntryPaths.collection,
      '/v1/diary/entries/{id}': diaryEntryPaths.item,
      '/v1/diary/water': waterEntryPaths.collection,
      '/v1/diary/water/{id}': waterEntryPaths.item,
      '/v1/diary/leftovers': {
        get: {
          operationId: 'listLeftovers',
          summary: 'Dishes with something left, to add to a meal',
          description: 'Live dishes that aren’t finished and have more than a crumb left, most recently cooked first.',
          responses: {
            '200': json('Most recently cooked first', DishList, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/recipes': recipePaths.collection,
      '/v1/recipes/{id}': recipePaths.item,
      '/v1/recipes/{id}/dishes': {
        post: {
          operationId: 'cookRecipe',
          summary: 'Cook a recipe: a dish with a snapshot of its ingredients',
          description: 'Later edits of the recipe don’t change the dish. Servings and weight default to the recipe’s.',
          requestParams: { path: dishId },
          requestBody: { required: true, content: { 'application/json': { schema: CookRecipe } } },
          responses: {
            '201': json('The new dish', Dish, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such recipe'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/dishes': dishPaths.collection,
      '/v1/dishes/{id}': dishPaths.item,
      '/v1/dishes/from-entries': {
        post: {
          operationId: 'combineDiaryEntries',
          summary: 'Combine logged foods into a dish',
          description:
            'In one transaction: a new dish from the entries’ foods, amounts and nutrient snapshots (cooked on their day), the entries deleted, and one entry in `meal` that eats the whole dish, so the day’s totals stay the same. The entries must be live, of one day, at the given versions, and each a food or a named amount, not a dish portion.',
          requestBody: { required: true, content: { 'application/json': { schema: CombineEntriesRequest } } },
          responses: {
            '201': json(
              'The dish and the entry that replaces the combined ones',
              CombineEntriesResult,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem(
              '`bad_request`: invalid body, entries of different days, or an entry that can’t be combined',
            ),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: an entry doesn’t exist (any more)'),
            '412': problem('`precondition_failed`: an entry changed since the given version'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/dishes/{id}/portions': {
        post: {
          operationId: 'logDishPortion',
          summary: 'Eat a portion of a dish: a diary entry in a meal',
          description:
            'The portion is a fraction, servings or grams; the entry stores its share of the dish and the nutrient snapshot of that share.',
          requestParams: { path: dishId },
          requestBody: { required: true, content: { 'application/json': { schema: DishPortionRequest } } },
          responses: {
            ...dishPortionResponses,
            '400': problem(
              '`bad_request`: invalid id or body, servings of a dish without servings, grams of a dish without a weight, or more than the whole dish',
            ),
          },
        },
      },
      '/v1/dishes/{id}/rest': {
        post: {
          operationId: 'logDishRest',
          summary: 'Eat what is left of a dish: a diary entry in a meal',
          requestParams: { path: dishId },
          requestBody: { required: true, content: { 'application/json': { schema: DishRestRequest } } },
          responses: { ...dishPortionResponses, '400': problem('`bad_request`: invalid id or body') },
        },
      },
      '/v1/dishes/{id}/recipe': {
        post: {
          operationId: 'saveDishAsRecipe',
          summary: 'Save a dish’s ingredients and yield as a recipe',
          description:
            '`new` creates a recipe and links the dish to it; `linked` overwrites the ingredients and yield of the dish’s recipe and keeps its name.',
          requestParams: { path: dishId },
          requestBody: { required: true, content: { 'application/json': { schema: DishToRecipeRequest } } },
          responses: {
            '200': json('The recipe and the dish', DishToRecipeResult, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such dish, or for `linked` the dish has no live recipe'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/diary/days/{date}': {
        get: {
          operationId: 'getDiaryDay',
          summary: 'One diary day: its entries and water, with totals',
          requestParams: { path: z.object({ date: z.iso.date() }) },
          responses: {
            '200': json('The day (empty if nothing was logged)', DiaryDay, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid date'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/diary/recents': {
        get: {
          operationId: 'listDiaryRecents',
          summary: 'The foods logged most recently, each as last logged',
          description:
            'Optionally filtered to a single food by `foodSource` and `foodRef` (paired), returning at most its most recently logged entry.',
          requestParams: { query: DiaryRecentsQuery },
          responses: {
            '200': json('Most recent first', DiaryRecentList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid limit, or only one of `foodSource` and `foodRef` supplied'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/exercises': {
        get: {
          operationId: 'listExercises',
          summary: 'Search the exercise library and the user’s custom exercises',
          requestParams: { query: ExerciseListQuery },
          responses: {
            '200': json('A page of exercises', ExerciseList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid query'),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'createExercise',
          summary: 'Add a private custom exercise',
          requestBody: { required: true, content: { 'application/json': { schema: ExerciseCreate } } },
          responses: {
            '201': json('The created exercise', Exercise, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/exercises/{id}': {
        get: {
          operationId: 'getExercise',
          summary: 'A library or custom exercise with its instructions',
          requestParams: { path: exerciseId, query: z.strictObject({ locale: ExerciseListQuery.shape.locale }) },
          responses: {
            '200': json('The exercise', Exercise, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or query'),
            '404': problem('`not_found`: no such exercise visible to the user'),
            ...authenticatedErrors,
          },
        },
        patch: {
          operationId: 'updateExercise',
          summary: 'Edit a custom exercise',
          requestParams: { path: exerciseId },
          requestBody: { required: true, content: { 'application/json': { schema: ExerciseUpdate } } },
          responses: {
            '200': json('The updated exercise', Exercise, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '404': problem('`not_found`: no such custom exercise of the user (library exercises are read-only)'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteExercise',
          summary: 'Remove a custom exercise',
          requestParams: { path: exerciseId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`: no such custom exercise of the user'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/exercises/{id}/progress': {
        get: {
          operationId: 'getExerciseProgress',
          summary: 'The user’s progress on an exercise: per-workout bests and all-time records',
          description: 'Derived from workouts, which are health data: needs the `health_data` consent.',
          requestParams: { path: exerciseId },
          responses: {
            '200': json(
              'The progress (empty without logged sets)',
              ExerciseProgress,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid id'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/routine-folders': routineFolderPaths.collection,
      '/v1/routine-folders/{id}': routineFolderPaths.item,
      '/v1/routines': routinePaths.collection,
      '/v1/routines/{id}': routinePaths.item,
      '/v1/routines/{id}/progression': {
        get: {
          operationId: 'getRoutineProgression',
          summary: 'Progression suggestions for a routine’s exercises',
          description:
            'Deterministic double progression (no AI) from each exercise’s last finished workout. Derived from workouts, which are health data: needs the `health_data` consent.',
          requestParams: { path: routineId },
          responses: {
            '200': json(
              'One suggestion per exercise with a rep target',
              RoutineProgression,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid id'),
            ...noConsent,
            '404': problem('`not_found`: no such live routine of the user'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/routine-generations': {
        post: {
          operationId: 'generateRoutines',
          summary: 'Generate a weekly program of routines with AI',
          description:
            'One routine draft per training day from the library’s exercises for the equipment, within the volume limits of the experience level (invalid model output is repaired or rejected on the server). Nothing is saved. Synchronous: can take up to about two minutes. Each model call (a retry of invalid output is a second one, sent only if the quota has room) counts towards the daily AI quota, also when it fails after reaching the model. One generation per user at a time. Needs the `health_data` and the AI training/coach consent.',
          requestBody: { required: true, content: { 'application/json': { schema: RoutineGenerationRequest } } },
          responses: {
            '200': json('The program', GeneratedProgram, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid choices'),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            ...authenticatedErrors,
            '429': problem(
              '`rate_limited` (too many requests, a generation of the user still running, or the server busy with others), or `ai_quota_exceeded`: today’s AI quota is used up',
            ),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, `ai_unavailable` (AI is switched off), or `ai_output_invalid` (the model gave no usable program for every training day; try again)',
            ),
          },
        },
      },
      '/v1/ai/plan-generations': {
        post: {
          operationId: 'generatePlan',
          summary: 'Generate a training plan with AI, saved as a draft',
          description:
            'A plan of `weeks` whole weeks from `startDate` for the goal and focus, saved as a `draft` with source `ai` that replaces the user’s earlier draft: the user accepts it (`POST /v1/plans/{id}/accept`) or discards it (`DELETE /v1/plans/{id}`). The server validates the model’s plan before saving: sessions within the range, a rest day and at most `daysPerWeek` training days in every week, the weekly time within `hoursPerWeek` (plus 10 %), and no week more than 10 % plus 30 minutes above the highest earlier week. An invalid plan is generated once more if the daily AI quota has room for the second call, then refused; nothing invalid is saved. Synchronous: can take up to about two minutes. Each model call counts towards the daily AI quota, also when it fails after reaching the model. One generation per user at a time. Needs the `health_data` and the AI training/coach consent.',
          requestBody: { required: true, content: { 'application/json': { schema: PlanGenerationRequest } } },
          responses: {
            '201': json(
              'The saved draft with its sessions',
              TrainingPlanDetail,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: invalid choices'),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            ...authenticatedErrors,
            '429': problem(
              '`rate_limited` (too many requests, a generation of the user still running, or the server busy with others), or `ai_quota_exceeded`: today’s AI quota is used up',
            ),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, `ai_unavailable` (AI is switched off), or `ai_output_invalid` (the model gave no valid plan twice; try again)',
            ),
          },
        },
      },
      '/v1/ai/overall-analyses': {
        get: {
          operationId: 'listOverallAnalyses',
          summary: 'The versions of the overall AI analysis',
          description:
            'The newest 100 versions first, without their output (get one by id), and whether a new one can be generated. Kept until the account is deleted. Needs an active `health_data` consent.',
          responses: {
            '200': json('The versions', OverallAnalysisList, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'generateOverallAnalysis',
          summary: 'Generate a new version of the overall AI analysis',
          description:
            'Queues a new version, written by the worker from the user’s training, load, strength, body and (with the AI nutrition consent) nutrition and medication data, in the user’s language; poll it by id until `ready` or `failed`. Idempotent while one is `pending` (returns that one). Removes earlier `failed` versions. Counts towards the daily AI quota, also when it fails after reaching the model. Needs the `health_data` and the AI training/coach consent.',
          responses: {
            '202': json('The new version, `pending`', OverallAnalysis, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            ...authenticatedErrors,
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem('`database_unavailable`, `auth_unavailable`, or `ai_unavailable`: AI is switched off'),
          },
        },
      },
      '/v1/ai/overall-analyses/{id}': {
        get: {
          operationId: 'getOverallAnalysis',
          summary: 'One version of the overall AI analysis',
          description: 'With its output once `ready`. Needs an active `health_data` consent.',
          requestParams: { path: z.object({ id: z.uuid() }) },
          responses: {
            '200': json('The version', OverallAnalysis, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: the id is not a UUID'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such version'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/coach/messages': {
        get: {
          operationId: 'getCoachThread',
          summary: 'The coach chat thread',
          description:
            'The newest 200 messages, oldest first, with the cards of the changes the coach made, and whether a message can be sent. Kept until the history or the account is deleted. Needs an active `health_data` consent.',
          responses: {
            '200': json('The thread', CoachThread, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'sendCoachMessage',
          summary: 'Send a message to the coach',
          description:
            'The coach answers in the user’s language. With the AI nutrition consent it can read the diary, foods, recipes and dishes and change them: a change is saved at once and comes back as a card with an undo action. Model calls can take up to two minutes. Accept: text/event-stream selects an AI SDK UI message stream with transient data-coach events (reset, tool, text with delta, then committed with CoachReply or failed with code). Only committed confirms changes. Each model call of the turn counts towards the daily AI quota, also when the turn fails after reaching the model; a failed turn saves nothing else. One message per user at a time. Needs the `health_data` and the AI training/coach consent.',
          requestBody: { required: true, content: { 'application/json': { schema: CoachMessageRequest } } },
          responses: {
            '200': {
              description: 'The message and the reply, or a stream of coach events',
              headers: z.object({ 'Cache-Control': noStore }),
              content: { 'application/json': { schema: CoachReply }, 'text/event-stream': { schema: z.string() } },
            },
            '400': problem('`bad_request`: empty or too long'),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            ...authenticatedErrors,
            '429': problem(
              '`rate_limited` (too many requests, a message of the user still being answered, or the server busy with others), or `ai_quota_exceeded`: today’s AI quota is used up',
            ),
            '503': problem('`database_unavailable`, `auth_unavailable`, or `ai_unavailable`: AI is switched off'),
          },
        },
        delete: {
          operationId: 'deleteCoachThread',
          summary: 'Delete the coach chat history',
          description:
            'Deletes every message and card. The changes the coach made stay; they can no longer be undone from the chat.',
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/coach/changes/{id}/undo': {
        post: {
          operationId: 'undoCoachChange',
          summary: 'Undo a change the coach made',
          description:
            'Restores every object the change touched to its state before it: a created one is deleted, a changed or deleted one restored. Refused if any of them was changed since (`coach_change_conflict`). Idempotent: undoing an undone change returns its card. Needs an active `health_data` consent.',
          requestParams: { path: z.object({ id: z.uuid() }) },
          responses: {
            '200': json('The card, with `undoneAt`', CoachCard, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: the id is not a UUID'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such change'),
            '409': problem('`coach_change_conflict`: an object was changed after the coach’s change'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/nutrition/recognitions': {
        post: {
          operationId: 'createAiRecognition',
          summary: 'Recognise a meal with AI',
          description:
            'From a description, a photo, or both. Without a photo the recognition is queued at once; with one, `PUT` the JPEG, PNG or WebP photo (at most 8 MiB) to the short-lived `upload.url` (valid for 5 minutes), then submit within 20 minutes. The worker estimates items with grams and nutrients and asks clarifying questions, in the user’s language; poll until `ready` or `failed`. The photo is deleted right after the recognition, and swept once it is no longer awaiting its upload or first call. Nothing is logged to the diary. Counts towards the daily AI quota (released at the 20-minute submission deadline if abandoned). Needs the `health_data` and the AI nutrition consent.',
          requestBody: { required: true, content: { 'application/json': { schema: AiRecognitionCreate } } },
          responses: {
            '201': json(
              'The recognition, and the photo’s upload URL',
              AiRecognitionUpload,
              z.object({ 'Cache-Control': noStore }),
            ),
            '400': problem('`bad_request`: neither a description nor a photo, or a description too long'),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_nutrition` consent',
            ),
            ...authenticatedErrors,
            '409': problem(
              '`already_exists`: the `id` is taken by another recognition or was created with another body',
            ),
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem(
              '`database_unavailable`, `auth_unavailable`, `ai_unavailable` (AI is switched off) or `storage_unavailable`',
            ),
          },
        },
      },
      '/v1/ai/nutrition/recognitions/{id}': {
        get: {
          operationId: 'getAiRecognition',
          summary: 'An AI food recognition',
          description: 'Poll while `pending`. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          responses: {
            '200': json('The recognition', AiRecognition, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/ai/nutrition/recognitions/{id}/photo': {
        put: {
          operationId: 'uploadAiRecognitionPhoto',
          summary: 'Upload a meal photo through its short-lived upload URL',
          description:
            'Called with the `upload.url` returned by `POST /v1/ai/nutrition/recognitions` (which carries the short-lived `token` query parameter; no bearer header or cookies). Verifies the token, the session, the account, both consents and that the recognition is still `awaiting_upload` within its submission deadline before storing the JPEG, PNG or WebP photo (at most 8 MiB) once without overwriting.',
          security: [],
          requestParams: { path: activityId, query: z.object({ token: z.string() }) },
          requestBody: {
            required: true,
            content: {
              'image/jpeg': { schema: z.string().meta({ format: 'binary' }) },
              'image/png': { schema: z.string().meta({ format: 'binary' }) },
              'image/webp': { schema: z.string().meta({ format: 'binary' }) },
            },
          },
          responses: {
            '204': { description: 'Photo stored', headers: z.object({ 'Cache-Control': noStore }) },
            '400': problem('`bad_request`: the id is not a UUID, or an empty body'),
            '401': problem(
              '`unauthorized` or `device_revoked`: invalid, expired or mismatched upload token, or inactive session/account',
            ),
            '403': problem('`consent_required` or `ai_consent_required`: a required consent is no longer active'),
            '404': problem('`not_found`: no such recognition'),
            '408': problem('`request_timeout`: the body took longer than 60 s'),
            '409': problem(
              '`already_exists`: the recognition is no longer awaiting a photo, or the photo was already uploaded',
            ),
            '413': problem('`payload_too_large`: a photo over 8 MiB'),
            '415': problem('`unsupported_media_type`: the `Content-Type` is not JPEG, PNG or WebP'),
            '429': throttled,
            '503': problem('`database_unavailable`, `ai_unavailable` or `storage_unavailable`'),
            default: problem('Any other error'),
          },
        },
      },
      '/v1/ai/nutrition/recognitions/{id}/submit': {
        post: {
          operationId: 'submitAiRecognition',
          summary: 'Queue an uploaded meal photo for recognition',
          description:
            'Call after the upload. Idempotent: a recognition already submitted is returned as it is. Too late (over 20 minutes after creating it) it fails with `upload_missing`; a photo that never arrived fails with `photo_missing`. Needs the `health_data` and the AI nutrition consent.',
          requestParams: { path: activityId },
          responses: {
            '202': json('The recognition', AiRecognition, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_nutrition` consent',
            ),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
            '503': problem('`database_unavailable`, `auth_unavailable` or `ai_unavailable` (AI is switched off)'),
          },
        },
      },
      '/v1/ai/nutrition/recognitions/{id}/answers': {
        post: {
          operationId: 'answerAiRecognition',
          summary: 'Answer the clarifying questions',
          description:
            'Queues the refinement: the worker refines the items with the answers (`refined` becomes true); poll until `ready`. Only while `answerable`; after a failed refinement, answering again retries it. Counts towards the daily AI quota. Needs the `health_data` and the AI nutrition consent.',
          requestParams: { path: activityId },
          requestBody: { required: true, content: { 'application/json': { schema: AiRecognitionAnswers } } },
          responses: {
            '202': json('The recognition, `pending`', AiRecognition, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: not valid answers, an unknown question or one answered twice'),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_nutrition` consent',
            ),
            '404': problem('`not_found`'),
            '409': problem('`recognition_not_answerable`: no open questions (not ready, already answered, none asked)'),
            ...authenticatedErrors,
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem('`database_unavailable`, `auth_unavailable` or `ai_unavailable` (AI is switched off)'),
          },
        },
      },
      '/v1/workouts': {
        get: {
          operationId: 'listWorkouts',
          summary: 'The user’s strength workouts, newest first',
          description: 'Needs an active `health_data` consent.',
          requestParams: { query: WorkoutListQuery },
          responses: {
            '200': json('A page of workouts', WorkoutList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid query'),
            ...noConsent,
            ...authenticatedErrors,
          },
        },
      },
      '/v1/workouts/index': {
        get: {
          operationId: 'listWorkoutIndex',
          summary: 'The user’s workouts as ids and start times, newest first',
          description:
            'Only what is needed to delete a workout, which stays possible after the `health_data` consent is withdrawn. Works without the consent.',
          requestParams: { query: WorkoutListQuery },
          responses: {
            '200': json('A page of the index', WorkoutIndex, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid offset or limit'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/workouts/{id}': {
        get: {
          operationId: 'getWorkout',
          summary: 'A workout with its exercises and sets',
          description: 'Needs an active `health_data` consent.',
          requestParams: { path: workoutId },
          responses: {
            '200': json('The workout', Workout, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id'),
            ...noConsent,
            '404': problem('`not_found`: no such live workout of the user'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deleteWorkout',
          summary: 'Delete a workout with its exercises and sets (tombstones that devices pull)',
          description: 'Works without the `health_data` consent.',
          requestParams: { path: workoutId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`: no such live workout of the user'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/workouts/{id}/analysis': {
        get: {
          operationId: 'getWorkoutAnalysis',
          summary: 'The AI analysis of a strength workout',
          description:
            'Written by the worker once a recent workout is finished (with the AI training/coach consent) or on regenerate, in the user’s language. Poll while `pending`. Needs an active `health_data` consent.',
          requestParams: { path: workoutId },
          responses: {
            '200': json('Its state, and the text once ready', WorkoutAnalysis, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`: no such live, finished workout of the user'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/workouts/{id}/analysis/regenerate': {
        post: {
          operationId: 'regenerateWorkoutAnalysis',
          summary: 'Write the AI analysis of a strength workout (again)',
          description:
            'Queues a new analysis, replacing the current one when it is done. Idempotent while one is `pending`. Counts towards the daily AI quota, also when it fails after reaching the model. Needs the `health_data` and the AI training/coach consent.',
          requestParams: { path: workoutId },
          responses: {
            '202': json('The analysis, `pending`', WorkoutAnalysis, z.object({ 'Cache-Control': noStore })),
            '403': problem(
              '`consent_required`: no active `health_data` consent. `ai_consent_required`: no active `ai_coach` consent',
            ),
            '404': problem('`not_found`: no such live, finished workout of the user'),
            ...authenticatedErrors,
            '429': problem('`rate_limited`, or `ai_quota_exceeded`: today’s AI quota is used up'),
            '503': problem('`database_unavailable`, `auth_unavailable`, or `ai_unavailable`: AI is switched off'),
          },
        },
      },
      '/v1/privacy-zones': {
        get: {
          operationId: 'listPrivacyZones',
          summary: 'The user’s privacy zones',
          responses: {
            '200': json('The privacy zones', PrivacyZoneList, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'createPrivacyZone',
          summary: 'Add a privacy zone (home, work) hidden from shared routes',
          requestBody: { required: true, content: { 'application/json': { schema: PrivacyZoneCreate } } },
          responses: {
            '201': json('The created privacy zone', PrivacyZone, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid coordinates, radius or label'),
            '409': problem('`privacy_zone_limit`: the user already has the maximum number of privacy zones'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/privacy-zones/{id}': {
        patch: {
          operationId: 'updatePrivacyZone',
          summary: 'Edit a privacy zone',
          requestParams: { path: privacyZoneId },
          requestBody: { required: true, content: { 'application/json': { schema: PrivacyZoneUpdate } } },
          responses: {
            '200': json('The updated privacy zone', PrivacyZone, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid id or body'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
        delete: {
          operationId: 'deletePrivacyZone',
          summary: 'Remove a privacy zone',
          requestParams: { path: privacyZoneId },
          responses: {
            '204': { description: 'Deleted', headers: z.object({ 'Cache-Control': noStore }) },
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/devices': {
        get: {
          operationId: 'listDevices',
          summary: 'The account’s active devices (ADR-0005)',
          responses: {
            '200': json('The active devices, newest first', DeviceList, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/devices/{id}': {
        delete: {
          operationId: 'revokeDevice',
          summary: 'Revoke one device',
          description:
            'Its session gets `401 device_revoked` on every request from now on, and the device wipes its local account data.',
          requestParams: { path: z.object({ id: z.uuid() }) },
          responses: {
            '204': { description: 'Revoked', headers: z.object({ 'Cache-Control': noStore }) },
            '400': problem('`bad_request`: not a UUID'),
            '404': problem('`not_found`: no active device with this ID'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/devices/revoke-all': {
        post: {
          operationId: 'revokeAllDevices',
          summary: 'Revoke every other device and pending link code, and end this session (iPhone sign-out)',
          description:
            'Called by the iPhone when it signs out, before its Auth logout: pending Watch link codes are deleted, every other active device of the account is revoked, and the requesting session itself is ended at Auth, all in one transaction. Its later Auth logout then finds no session.',
          responses: {
            '204': { description: 'Revoked', headers: z.object({ 'Cache-Control': noStore }) },
            ...authenticatedErrors,
          },
        },
      },
      '/v1/devices/link': {
        post: {
          operationId: 'createDeviceLink',
          summary: 'Create a single-use Watch link code',
          description:
            'Valid for two minutes and once; replaces the account’s earlier codes. The iPhone hands it to the Watch over WatchConnectivity. Not allowed from a Watch session.',
          responses: {
            '201': json('The link code', DeviceLink, z.object({ 'Cache-Control': noStore })),
            '403': problem('`forbidden`: the requesting session is a Watch'),
            '409': problem('`device_limit`: the account already has the maximum number of active Watches'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/devices/exchange': {
        post: {
          operationId: 'exchangeDeviceLink',
          summary: 'Exchange a link code for the Watch’s own session',
          description:
            'Unauthenticated and rate-limited. Mints a new Supabase session for the code’s account, registers it as a Watch device and returns its tokens. Always `Cache-Control: no-store`.',
          security: [],
          requestBody: { required: true, content: { 'application/json': { schema: DeviceExchange } } },
          responses: {
            '201': json('The Watch’s session', DeviceSession, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: not a valid body. `link_code_invalid`: unknown, used or expired code'),
            '401': problem('`unauthorized` or `device_revoked`: the account was signed out or deleted meanwhile'),
            '409': problem('`device_limit`: the account already has the maximum number of active Watches'),
            '429': throttled,
            '503': problem('`device_link_unavailable`, `database_unavailable` or `auth_unavailable`'),
            default: problem('Any other error'),
          },
        },
      },
      '/v1/shares/{token}': {
        get: {
          operationId: 'getPublicActivityShare',
          summary: 'Read a publicly shared activity by its opaque token',
          description:
            'Unauthenticated, strictly allowlisted, rate-limited and always served with `Cache-Control: no-store` (including `404`). Route is redacted dynamically against the owner’s current privacy zones.',
          security: [],
          requestParams: { path: shareToken },
          responses: {
            '200': json('The shared activity', PublicActivityShare, z.object({ 'Cache-Control': noStore })),
            '404': problem(
              '`not_found`: unknown, revoked or unavailable share link',
              z.object({ 'Cache-Control': noStore }),
            ),
            '429': throttled,
            '503': problem('`database_unavailable`'),
            default: problem('Any other error'),
          },
        },
      },
      '/v1/activity-imports': {
        get: {
          operationId: 'listActivityImports',
          summary: 'The user’s latest file imports',
          responses: {
            '200': json('The latest 50 imports', ActivityImportList, z.object({ 'Cache-Control': noStore })),
            ...authenticatedErrors,
          },
        },
        post: {
          operationId: 'createActivityImport',
          summary: 'Start a file import',
          description:
            'Returns the import and a signed URL: `PUT` the FIT, GPX or TCX file (at most 16 MiB) to it as the raw body, then submit the import. Needs an active `health_data` consent. At most 20 unfinished imports at a time.',
          requestBody: { required: true, content: { 'application/json': { schema: ActivityImportCreate } } },
          responses: {
            '201': json('The import and its upload URL', ActivityImportUpload, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: not a valid request or an unknown time zone. Echoes no input'),
            '403': problem('`consent_required`: no active `health_data` consent'),
            ...authenticatedErrors,
            '429': problem('`rate_limited`: too many unfinished imports, or too many requests'),
            '503': problem('`database_unavailable`, `auth_unavailable` or `storage_unavailable`'),
          },
        },
      },
      '/v1/activity-imports/{id}': {
        get: {
          operationId: 'getActivityImport',
          summary: 'The status of a file import',
          description: 'Poll until `done` (the activity is `activityId`) or `failed` (the reason is `error`).',
          requestParams: { path: activityId },
          responses: {
            '200': json('The import', ActivityImport, z.object({ 'Cache-Control': noStore })),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activity-imports/{id}/submit': {
        post: {
          operationId: 'submitActivityImport',
          summary: 'Queue an uploaded file for parsing',
          description:
            'Call after the upload. Idempotent: an import already submitted is returned as it is. A file that never arrived fails with `upload_missing`. Needs an active `health_data` consent.',
          requestParams: { path: activityId },
          responses: {
            '202': json('The queued import', ActivityImport, z.object({ 'Cache-Control': noStore })),
            '403': problem('`consent_required`: no active `health_data` consent'),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/activity-imports/{id}/cancel': {
        post: {
          operationId: 'cancelActivityImport',
          summary: 'Cancel an unsubmitted file import',
          description:
            'Marks an `awaiting_upload` import as `failed` (`cancelled`), releases its open-import slot, and removes any uploaded file after commit. Idempotent: an import already past `awaiting_upload` is returned as it is. Works without consent.',
          requestParams: { path: activityId },
          responses: {
            '200': json('The import', ActivityImport, z.object({ 'Cache-Control': noStore })),
            '404': problem('`not_found`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/sync/push': {
        post: {
          operationId: 'syncPush',
          summary: 'Apply a batch of outbox mutations',
          description:
            'Applied in order, in one transaction. Each mutation gets a result; a mutation id applied before returns its stored result with `duplicate: true` and is never applied twice. See ADR-0004.',
          requestParams: { header: SyncFeaturesHeader },
          requestBody: { required: true, content: { 'application/json': { schema: SyncPushRequest } } },
          responses: {
            '200': json('One result per mutation', SyncPushResponse, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: the body is not a valid batch. Echoes no input'),
            '413': problem('`payload_too_large`'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/sync/pull': {
        get: {
          operationId: 'syncPull',
          summary: 'Changes after a cursor',
          description:
            'Rows and tombstones after `cursor`, in commit order, each once in its current state. Repeat with the returned cursor while `hasMore`.',
          requestParams: { query: SyncPullQuery, header: SyncFeaturesHeader },
          responses: {
            '200': json('A page of changes', SyncPullResponse, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid cursor or limit'),
            '410': problem(
              '`sync_cursor_expired`: deletes after the cursor were purged, or health-data consent was granted again after this cursor skipped hidden rows. Fetch a snapshot',
            ),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/sync/snapshot': {
        get: {
          operationId: 'syncSnapshot',
          summary: 'Every live row, for a full resync',
          description:
            'Page through with `nextPage`, then pull from the last page’s `cursor`. Rows written meanwhile arrive through that pull.',
          requestParams: { query: SyncSnapshotQuery, header: SyncFeaturesHeader },
          responses: {
            '200': json('A page of the snapshot', SyncSnapshotResponse, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid page token or limit'),
            ...authenticatedErrors,
          },
        },
      },
      '/v1/admin/users': {
        get: {
          operationId: 'listAdminUsers',
          summary: 'Admin: the users, newest first',
          description:
            'Admins only. No health data, no email: what operations need (ADR-0012 → Data minimisation). `q` is the beginning of a user ID, or an exact email address, which is looked up at Auth and never returned.',
          requestParams: { query: AdminUsersQuery },
          responses: {
            '200': json('A page of users', AdminUserList, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid query'),
            ...adminErrors,
          },
        },
      },
      '/v1/admin/users/{id}/ai-quota': {
        put: {
          operationId: 'setAdminUserAiQuota',
          summary: 'Admin: set a user’s daily AI quota, or go back to the default',
          description: 'Admins only. Applies to the user’s next AI request. Audited.',
          requestParams: { path: adminUserId },
          requestBody: { required: true, content: { 'application/json': { schema: AdminAiQuotaUpdate } } },
          responses: {
            '200': json('The user', AdminUser, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            '404': problem('`not_found`: no such user'),
            ...adminErrors,
          },
        },
      },
      '/v1/admin/users/{id}/entitlement': {
        put: {
          operationId: 'setAdminUserEntitlement',
          summary: 'Admin: set a user’s manual entitlement',
          description:
            'Admins only. Replaces the entitlement an admin set before; store entitlements stay, and the best active one applies. Audited.',
          requestParams: { path: adminUserId },
          requestBody: { required: true, content: { 'application/json': { schema: AdminEntitlementUpdate } } },
          responses: {
            '200': json('The user', AdminUser, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body, or `validUntil` not in the future'),
            '404': problem('`not_found`: no such user'),
            ...adminErrors,
          },
        },
      },
      '/v1/admin/feature-flags': {
        get: {
          operationId: 'listFeatureFlags',
          summary: 'Admin: the feature flags',
          description: 'Admins only. Every known flag; one that was never set is off.',
          responses: {
            '200': json('The flags', FeatureFlagList, z.object({ 'Cache-Control': noStore })),
            ...adminErrors,
          },
        },
      },
      '/v1/admin/feature-flags/{key}': {
        put: {
          operationId: 'setFeatureFlag',
          summary: 'Admin: switch a feature flag',
          description:
            'Admins only. Takes effect with the response: `ai_kill_switch` on refuses every AI provider call from then on (requests answer `ai_unavailable`, queued jobs are dropped). Audited.',
          requestParams: { path: z.object({ key: FeatureFlagKey }) },
          requestBody: { required: true, content: { 'application/json': { schema: FeatureFlagUpdate } } },
          responses: {
            '200': json('The flag', FeatureFlag, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid body'),
            '404': problem('`not_found`: no such flag'),
            ...adminErrors,
          },
        },
      },
      '/v1/admin/audit-log': {
        get: {
          operationId: 'getAdminAuditLog',
          summary: 'Admin: the latest admin actions',
          description: 'Admins only. Who changed what and when, newest first.',
          requestParams: { query: AdminAuditQuery },
          responses: {
            '200': json('The entries', AdminAuditLog, z.object({ 'Cache-Control': noStore })),
            '400': problem('`bad_request`: invalid query'),
            ...adminErrors,
          },
        },
      },
    },
    components: {
      // Payloads of the synced entities: `data` of a sync record and `payload` of an upsert, per `entity`.
      schemas: {
        ActivityData,
        Vo2maxReadingData,
        RoutineFolderData,
        RoutineData,
        WorkoutData,
        WorkoutExerciseData,
        WorkoutSetData,
        BodyMetricData,
        CustomFoodData,
        DiaryEntryData,
        WaterEntryData,
        FavouriteFoodData,
      },
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Supabase access token' },
      },
    },
  },
  {
    override: ({ jsonSchema, io }) => {
      typeArrayNullable(jsonSchema);
      // Response objects stay open, so a field added later doesn't break clients built before it (the Swift
      // generator refuses unknown keys when `additionalProperties` is false). Request bodies stay closed: the API
      // refuses them.
      if (io === 'output' && jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
    },
  },
);
