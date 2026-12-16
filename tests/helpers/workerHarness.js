import { readFileSync, readdirSync } from "node:fs";
import worker from "../../workers/api/src/index";
import { signJwt } from "../../workers/api/src/services/authService";

const dir = "cloudflare/database/migrations";
const migrations = readdirSync(dir).filter(f => f.endsWith(".sql")).sort()
  .map(f => readFileSync(`${dir}/${f}`, "utf8"));

function d1Binding(sql) {
  function prepare(query, values = []) {
    const statement = sql.prepare(query);
    function execute() {
      const results = statement.all(...values);
      const meta = sql.prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").get();
      return { success: true, results, meta };
    }
    return {
      bind: (...params) => prepare(query, params),
      async first(column) {
        const row = statement.get(...values);
        return (column ? row?.[column] : row) ?? null;
      },
      all: async () => execute(),
      run: async () => execute(),
      execute,
    };
  }
  return {
    prepare,
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(s => s.execute());
        sql.exec("COMMIT");
        return results;
      } catch (err) {
        sql.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

// Isolate each test while exercising the same migrations, auth and route dispatch as the Worker.
export function createWorkerHarness() {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const sql = new DatabaseSync(":memory:");
  for (const migration of migrations) sql.exec(migration);
  sql.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO organizations(id,slug,name,org_type) VALUES
      ('o','org','First Builders','builder'),('x','other','Other Builders','builder');
    INSERT INTO users(id,email,full_name) VALUES
      ('admin','admin@example.com','Org Admin'),('pm','pm@example.com','Project Manager'),
      ('viewer','viewer@example.com','Viewer'),('other','other@example.com','Other Admin');
    INSERT INTO org_members(org_id,profile_id,role,is_admin) VALUES
      ('o','admin','orgadmin',1),('o','pm','pm',0),('o','viewer','viewer',0),('x','other','orgadmin',1);
    INSERT INTO projects(id,org_id,name,type) VALUES ('p','o','First','construction'),('q','x','Other','construction');
    INSERT INTO project_members(project_id,profile_id,role) VALUES ('p','pm','pm');
  `);
  const cache = new Map();
  const env = {
    DB: d1Binding(sql),
    JWT_SECRET: crypto.randomUUID(),
    CACHE: {
      async put(key, value) { cache.set(key, value); },
      async get(key, type) {
        const value = cache.get(key) ?? null;
        return type === "json" || type?.type === "json" ? JSON.parse(value) : value;
      },
      async delete(key) { cache.delete(key); },
    },
  };

  async function request(method, path, body, options = {}) {
    const { user = "admin", orgId = user === "other" ? "x" : "o", headers = {} } = options;
    const token = options.token ?? (user && await signJwt({
      sub: user, org_id: orgId, email: `${user}@example.com`,
      role: ["admin", "other"].includes(user) ? "orgadmin" : user,
    }, env.JWT_SECRET, 3600));
    const url = path.startsWith("/api/") ? path : `/api${path}`;
    const req = new Request(`https://api.example.com${url}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const response = await fetchRequest(req);
    const result = response.headers.get("Content-Type")?.includes("application/json")
      ? await response.clone().json() : await response.clone().text();
    return { status: response.status, body: result, response };
  }
  async function fetchRequest(req) {
    const tasks = [];
    const response = await worker.fetch(req, env, { waitUntil: task => tasks.push(task) });
    await Promise.all(tasks);
    return response;
  }

  return { sql, env, request, fetch: fetchRequest, close: () => sql.close() };
}
