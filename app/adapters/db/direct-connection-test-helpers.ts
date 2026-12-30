import pg from 'pg';

export const withDirectConnectionCounter = async <T>(operation: (count: () => number) => Promise<T>): Promise<T> => {
  const OriginalClient = pg.Client;
  let connections = 0;
  class CountingClient extends OriginalClient {
    constructor(config?: pg.ClientConfig | string) { super(config); connections += 1; }
  }
  pg.Client = CountingClient;
  try {
    return await operation(() => connections);
  } finally {
    pg.Client = OriginalClient;
  }
};
