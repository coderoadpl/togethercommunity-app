export const requireTestDatabaseUrl = (): string => {
  const url = process.env['DATABASE_URL'];
  if (!url?.trim()) {
    throw new Error('Set DATABASE_URL explicitly to a disposable PostgreSQL database before running PostgreSQL tests.');
  }
  return url;
};
