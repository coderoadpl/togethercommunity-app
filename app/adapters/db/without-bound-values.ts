export const withoutBoundValues = async <T>(message: string, query: () => Promise<T>): Promise<T> => {
  try {
    return await query();
  } catch {
    throw new Error(message);
  }
};
