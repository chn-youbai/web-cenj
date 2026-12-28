import { DatabaseSync, type SQLInputValue } from "node:sqlite";
// 用 SQLite 执行实际 SQL。同步完成一次 batch，避免两个客户端在同一事务内交错执行。
export function createTestDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  const db = {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      let values: SQLInputValue[] = [];
      return {
        bind(...params: SQLInputValue[]) {
          values = params;
          return this;
        },
        async first() {
          return stmt.get(...values) ?? null;
        },
        async run() {
          return { meta: stmt.run(...values) };
        },
        all() {
          return {
            results: stmt.all(...values),
            meta: sqlite.prepare("SELECT changes() AS changes").get(),
          };
        },
      };
    },
    async batch(stmts: D1PreparedStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const results = stmts.map((stmt) => stmt.all());
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return { db, sqlite };
}
