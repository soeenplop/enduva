/** Injection token of the `ModelRegistry` (`undefined` when AI is not configured). */
export const AI_MODELS = Symbol('enduva.ai-models');
/** Injection token of the AI calls a user may make in any 24 hours (`AI_DAILY_QUOTA`). */
export const AI_DAILY_QUOTA = Symbol('enduva.ai-daily-quota');
/** Injection token of the API's public base URL (`API_PUBLIC_URL`), for short-lived meal-photo upload links. */
export const AI_API_PUBLIC_URL = Symbol('enduva.ai-api-public-url');
/** Injection token of the 32-byte HMAC key signing short-lived meal-photo upload tokens. */
export const MEAL_PHOTO_UPLOAD_KEY = Symbol('enduva.meal-photo-upload-key');
