export const validateLessonSearch = (search: Record<string, unknown>): { thread?: string } => {
  const thread = search['thread'];
  return {
    ...(typeof thread === 'string' && thread.trim().length > 0 ? { thread: thread.trim() } : {}),
  };
};
