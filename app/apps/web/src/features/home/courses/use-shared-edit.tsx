import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CourseModule } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { useTranslations } from '../../../i18n/index.js';

export const lessonUsage = (lessonId: string, modules: CourseModule[]) => {
  const courseIds = new Set<string>();
  let chapters = 0;
  for (const module of modules) {
    for (const chapter of module.chapters) {
      if (!chapter.contents.some((content) => content.lessonId === lessonId)) continue;
      chapters += 1;
      module.courseIds.forEach((id) => courseIds.add(id));
    }
  }
  return { courseIds: [...courseIds], chapters };
};

const acknowledged = new Set<string>();

export const useSharedEdit = (kind: 'module' | 'lesson', id: string, courseIds: string[]) => {
  const t = useTranslations();
  const courses = useQuery({ ...actions.courses, enabled: courseIds.length > 1 });
  const [open, setOpen] = useState(false);
  const resolve = useRef<((allowed: boolean) => void) | null>(null);
  const key = `studio:shared:${kind}:${id}`;
  const confirm = async (): Promise<boolean> => {
    if (courseIds.length < 2) return true;
    if (acknowledged.has(key)) return true;
    if (resolve.current !== null) return false;
    setOpen(true);
    return new Promise<boolean>((done) => { resolve.current = done; });
  };
  const finish = (allowed: boolean) => {
    if (allowed) {
      acknowledged.add(key);
    }
    resolve.current?.(allowed); resolve.current = null; setOpen(false);
  };
  return {
    confirm,
    dialog: <ConfirmDialog open={open} title={t.studioEditor.shared({ count: courseIds.length })} body={t.studioEditor.sharedWarning({ courses: courseIds.map((courseId) => courses.data?.courses.find((course) => course.id === courseId)?.name ?? courseId).join(', ') })} cancelLabel={t.common.cancel} confirmLabel={t.studioEditor.continue} onClose={() => finish(false)} onConfirm={() => finish(true)} />,
  };
};
