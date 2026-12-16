const sqliteUuid = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) ||
  '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + abs(random() % 4), 1) ||
  substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

export function withUuid(statement: (uuid: string) => string) {
  const sqlite = statement(sqliteUuid);
  return { sqlite, d1: sqlite, postgres: statement("gen_random_uuid()::text") };
}
