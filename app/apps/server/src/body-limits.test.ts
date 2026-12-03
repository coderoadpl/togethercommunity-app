import { describe, expect, it } from 'vitest';

import { API_PATHS } from '#core/contract/index.js';

import {
  CONTENT_BODY_LIMIT,
  DEFAULT_API_BODY_LIMIT,
  M2M_TRANSACTIONAL_BODY_LIMIT,
  M2M_IMPORT_BODY_LIMIT,
  M2M_IMPORT_VALIDATE_BODY_LIMIT,
  PUBLIC_FORM_BODY_LIMIT,
  WEBHOOK_BODY_LIMIT,
  requestBodyLimit,
} from './body-limits.js';

describe('request body limits', () => {
  it('caps the layout PUT separately from other API requests', () => {
    expect(requestBodyLimit('PUT', '/api/panel/list-layouts/orders')).toBe(17 * 1024);
    expect(requestBodyLimit('PUT', '/api/panel/list-layouts/unknown')).toBe(17 * 1024);
    expect(requestBodyLimit('GET', '/api/panel/list-layouts/orders')).toBeUndefined();
    expect(requestBodyLimit('PUT', '/api/panel/list-layouts/orders/other')).toBe(DEFAULT_API_BODY_LIMIT);
  });

  it('bounds directory CSV multipart and JSON chunks separately', () => {
    expect(requestBodyLimit('POST', API_PATHS.marketingContactImportUpload)).toBe(4 * 1024 * 1024);
    expect(requestBodyLimit('POST', '/api/marketing/contact-imports/batch/rows')).toBe(1024 * 1024);
    expect(requestBodyLimit('POST', '/api/m2m/marketing/contact-imports/batch/rows')).toBe(1024 * 1024);
  });
  it('keeps ordinary API requests at the default limit', () => {
    expect(requestBodyLimit('POST', API_PATHS.checkoutSession)).toBe(DEFAULT_API_BODY_LIMIT);
  });

  it('allows bounded content authoring payloads above the default limit', () => {
    expect(requestBodyLimit('POST', API_PATHS.marketingLayouts)).toBe(CONTENT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.marketingDocuments)).toBe(CONTENT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.marketingDocumentUpdate)).toBe(CONTENT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.lessonsCreate)).toBe(CONTENT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.lessonsUpdate)).toBe(CONTENT_BODY_LIMIT);
  });

  it('accepts provider maxima while keeping webhooks bounded', () => {
    expect(requestBodyLimit('POST', '/api/webhooks/stripe/t-acme')).toBe(WEBHOOK_BODY_LIMIT);
    expect(requestBodyLimit('POST', '/api/webhooks/ses/token')).toBe(WEBHOOK_BODY_LIMIT);
    expect(requestBodyLimit('POST', '/api/webhooks/furgonetka/token')).toBe(16 * 1024);
  });

  it('allows transactional M2M messages up to their explicit request limit', () => {
    expect(requestBodyLimit('POST', API_PATHS.m2mTransactionalMessagesCreate))
      .toBe(M2M_TRANSACTIONAL_BODY_LIMIT);
  });

  it('applies the import write and validation request limits', () => {
    expect(requestBodyLimit('POST', API_PATHS.m2mImportCourses)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportModules)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportLessons)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportProducts)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportMembers)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportGrants)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportProgress)).toBe(M2M_IMPORT_BODY_LIMIT);
    expect(requestBodyLimit('POST', API_PATHS.m2mImportValidate)).toBe(M2M_IMPORT_VALIDATE_BODY_LIMIT);
  });

  it('caps public HTML mutations outside the API prefix', () => {
    expect(requestBodyLimit('POST', '/api/public/marketing/forms/newsletter/submit')).toBe(PUBLIC_FORM_BODY_LIMIT);
    expect(requestBodyLimit('POST', '/u/token/preferences')).toBe(PUBLIC_FORM_BODY_LIMIT);
    expect(requestBodyLimit('POST', '/marketing/confirm/token')).toBe(PUBLIC_FORM_BODY_LIMIT);
    expect(requestBodyLimit('GET', '/u/token')).toBeUndefined();
  });
});
