import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export const schemaQuery = `SELECT type, name, sql FROM sqlite_schema
WHERE sql IS NOT NULL AND tbl_name NOT GLOB 'sqlite_*'
AND tbl_name NOT GLOB '_cf_*' AND tbl_name <> 'd1_migrations'`;

export function releaseSchema(limit) {
  const dir = new URL("../../cloudflare/database/migrations/", import.meta.url);
  const files = readdirSync(dir).filter(name => name.endsWith(".sql")).sort();
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of files.slice(0, limit)) db.exec(readFileSync(new URL(file, dir), "utf8"));
    return db.prepare(schemaQuery).all();
  } finally {
    db.close();
  }
}

// D1 compacts whitespace. Keep quoted strings, identifiers and operators intact.
function tokens(sql) {
  if (typeof sql !== "string" || !sql.trim()) throw new Error("Missing schema definition");
  const parts = sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[\w$\u0080-\uFFFF]+|->>|->|==|!=|<>|<=|>=|<<|>>|\|\||\S/g);
  return JSON.stringify(parts.filter(part => !part.startsWith("--") && !part.startsWith("/*")));
}

export function compareSchema(actual, expected = releaseSchema()) {
  const key = row => row.type + ":" + row.name;
  const remaining = new Map(expected.map(row => [key(row), tokens(row.sql)]));
  if (!remaining.size || !Array.isArray(actual)) throw new Error("Missing schema snapshot");
  const extra = [], changed = [];
  for (const row of actual) {
    const id = key(row);
    if (!remaining.has(id)) extra.push(id);
    else if (remaining.get(id) !== tokens(row.sql)) changed.push(id);
    remaining.delete(id);
  }
  const missing = [...remaining.keys()];
  return { missing, changed, extra, ok: !missing.length && !changed.length && !extra.length };
}
