// 查询按 rev 升序取 limit + 1 条，截断时下次从未读完的整批之前继续。
// 每次写入的条数必须小于一页，避免同一 revision 占满页面。
export function revisionPage<T extends { rev: number }>(rows: T[], limit: number, latest: number) {
  const overflow = rows[limit];
  if (!overflow) return { rows, revision: latest };
  const revision = Math.min(latest, Number(overflow.rev) - 1);
  return { rows: rows.filter((row) => Number(row.rev) <= revision), revision };
}
