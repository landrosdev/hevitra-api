/* faux DataSource en mémoire simulant la sémantique SQL de daily_llm_usage : l'incrément est synchrone, donc atomique comme le ON CONFLICT réel */
export function createFakeQuotaDataSource() {
  const rows = new Map<string, number>();
  const todayUtc = () => new Date().toISOString().slice(0, 10);

  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('INSERT INTO daily_llm_usage')) {
      const max = Number(params?.[0]);
      const day = todayUtc();
      const current = rows.get(day) ?? 0;
      if (current >= max) return [];
      rows.set(day, current + 1);
      return [{ call_count: current + 1 }];
    }
    if (sql.includes('SELECT call_count FROM daily_llm_usage')) {
      const count = rows.get(todayUtc());
      return count === undefined ? [] : [{ call_count: count }];
    }
    throw new Error('Requête non simulée par le faux quota');
  });

  return { query, rows };
}
