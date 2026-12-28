import { ok } from '#core/domain/index.js';
import type { ImportContentMutation, ImportContentRepository } from '#core/server/index.js';

export const commitImport = (
  repository: ImportContentRepository,
  tenantId: string,
  mutation: ImportContentMutation,
): ReturnType<ImportContentRepository['commit']> => repository.commit(tenantId, {
  kind: mutation.kind,
  action: mutation.action,
  importKey: mutation.event.importKey,
  resourceId: mutation.resource.id,
  accessCourseIds: mutation.kind === 'product' ? mutation.resource.accessItems.map((item) => item.courseId) : [],
}, () => ok(mutation));
