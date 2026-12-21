import { FURGONETKA_WEBHOOK_PREFIX } from '#core/contract/furgonetka.js';
import { API_PATHS, SHIPX_WEBHOOK_PREFIX } from '#core/contract/index.js';
import { LIST_LAYOUT_MAX_BYTES } from '#core/domain/index.js';

export const DEFAULT_API_BODY_LIMIT = 100 * 1024;
export const PUBLIC_FORM_BODY_LIMIT = 16 * 1024;
export const WEBHOOK_BODY_LIMIT = 512 * 1024;
export const FURGONETKA_WEBHOOK_BODY_LIMIT = 16 * 1024;
export const SHIPX_WEBHOOK_BODY_LIMIT = 64 * 1024;
export const M2M_TRANSACTIONAL_BODY_LIMIT = 512 * 1024;
export const CONTENT_BODY_LIMIT = 2 * 1024 * 1024;
export const M2M_IMPORT_BODY_LIMIT = 2 * 1024 * 1024;
export const M2M_IMPORT_VALIDATE_BODY_LIMIT = 10 * 1024 * 1024;

const CONTENT_PATHS = new Set<string>([
  API_PATHS.marketingLayouts,
  API_PATHS.marketingDocuments,
  API_PATHS.marketingDocumentUpdate,
  API_PATHS.lessonsCreate,
  API_PATHS.lessonsUpdate,
]);

const isWebhookPath = (path: string): boolean =>
  path.startsWith('/api/webhooks/stripe/')
  || path.startsWith('/api/webhooks/stripe-organization/')
  || path.startsWith('/api/webhooks/ses/');

export const isMarketingSignupSubmissionPath = (path: string): boolean => /^\/api\/public\/marketing\/forms\/[^/]+\/submit$/.test(path);

export const isSurveySubmissionPath = (path: string): boolean => /^\/api\/public\/surveys\/[^/]+\/submit$/.test(path);

export const isPublicFormPath = (path: string): boolean =>
  /^\/u\/[^/]+(?:\/(?:confirm|all|preferences))?$/.test(path)
  || /^\/marketing\/confirm\/[^/]+$/.test(path);

export const requestBodyLimit = (method: string, path: string): number | undefined => {
  if (!['POST', 'PUT', 'PATCH'].includes(method)) return undefined;
  if (method === 'PUT' && /^\/api\/panel\/list-layouts\/[^/]+$/.test(path)) return LIST_LAYOUT_MAX_BYTES + 1024;
  if (path === API_PATHS.marketingContactImportUpload) return 4 * 1024 * 1024;
  if (/^\/api\/(?:m2m\/)?marketing\/contact-imports\/[^/]+\/rows$/.test(path)) return 1024 * 1024;
  if (path.startsWith(FURGONETKA_WEBHOOK_PREFIX)) return FURGONETKA_WEBHOOK_BODY_LIMIT;
  if (path.startsWith(SHIPX_WEBHOOK_PREFIX)) return SHIPX_WEBHOOK_BODY_LIMIT;
  if (isWebhookPath(path)) return WEBHOOK_BODY_LIMIT;
  if (path === API_PATHS.m2mTransactionalMessagesCreate) return M2M_TRANSACTIONAL_BODY_LIMIT;
  if (path === API_PATHS.m2mImportValidate) return M2M_IMPORT_VALIDATE_BODY_LIMIT;
  if (path.startsWith('/api/m2m/import/')) return M2M_IMPORT_BODY_LIMIT;
  if (CONTENT_PATHS.has(path)) return CONTENT_BODY_LIMIT;
  if (isMarketingSignupSubmissionPath(path) || isSurveySubmissionPath(path)) return PUBLIC_FORM_BODY_LIMIT;
  if (path.startsWith('/api/')) return DEFAULT_API_BODY_LIMIT;
  if (isPublicFormPath(path)) return PUBLIC_FORM_BODY_LIMIT;
  return undefined;
};
