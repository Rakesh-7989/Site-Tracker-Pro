import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";

type Row = Record<string, unknown>;
function text(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Required text missing.");
  return value.trim();
}
function choice(value: unknown, options: string) {
  const result = text(value);
  if (!options.split(" ").includes(result)) throw new Error("Invalid selection.");
  return result;
}
function positive(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid amount.");
  return value;
}
function deny(): never { throw new TenantSecurityError("Design action outside permitted scope."); }

const roomStates = "planned in_progress installed cancelled";
const installationStates = "planned ordered installed cancelled";
const statuses = {
  drawings: "current superseded",
  estimate: "draft submitted approved rejected superseded",
  rfi: "open answered closed overdue",
  change_orders: "submitted approved rejected cancelled",
};

export async function design(db: D1Database, ctx: SecurityContext, action: string, input: Row): Promise<unknown> {
  const { userId, orgId } = ctx;
  if (input.orgId != null && input.orgId !== orgId) deny();
  const admin = ctx.isAdmin || ["superadmin","orgadmin"].includes(ctx.role);
  const managers = ["project_admin","pm","design_head","consultant_head"];
  const designers = [...managers,"architect","senior_architect","junior_architect","designer","design_architect_interior","mep_consultant","structural_consultant"];
  const readOnly = /^(list|get|search)[A-Z]/.test(action);
  if (!readOnly && !admin && ["client","guest","viewer","vendor","sub_contractor","site_inspector"].includes(ctx.role)) deny();
  const stmt = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
  const rows = async (sql: string, ...args: unknown[]) => (await stmt(sql, ...args).all()).results;
  const run = async (sql: string, ...args: unknown[]) => {
    const result = await stmt(sql, ...args).run();
    if (!result.success || result.meta.changes === 0) throw new Error("No matching record changed.");
    return { ok: true };
  };
  async function project(value: unknown, roles = designers) {
    const id = text(value);
    const member = await stmt(`SELECT pm.role FROM projects p LEFT JOIN project_members pm
      ON pm.project_id=p.id AND pm.profile_id=? AND pm.removed_at IS NULL
      WHERE p.id=? AND p.org_id=?`, userId, id, orgId).first<{role:string|null}>();
    if (!member || (!admin && !member.role)) deny();
    if (!admin && !readOnly && !roles.includes(member.role ?? "") && !roles.includes(ctx.role)) deny();
    return id;
  }
  // Only call with constant SQL fragments or validated table names.
  async function parent(from: string, id: unknown, roles = designers) {
    const record = await stmt("SELECT project_id FROM " + from + " WHERE x.id=?", text(id)).first();
    if (!record) deny();
    return project(record.project_id, roles);
  }
  const floors = "floors x JOIN blocks b ON b.id=x.block_id";
  const units = "units x JOIN floors f ON f.id=x.floor_id JOIN blocks b ON b.id=f.block_id";
  const installs = "room_installations x JOIN interior_rooms r ON r.id=x.room_id";
  const id = crypto.randomUUID();
  const key = () => text(input.id);
  const patch = (input.patch ?? {}) as Row;
  const success = { ok: true };
  switch (action) {
    case "listBlocks":
      return rows("SELECT id,project_id AS projectId,name,upper(substr(name,1,2)) AS code FROM blocks WHERE project_id=? ORDER BY sort_order,name", await project(input.projectId));
    case "listFloors":
      return rows("SELECT x.id,x.block_id AS blockId,b.project_id AS projectId,CAST(x.level AS TEXT) AS number FROM "+floors+" WHERE b.project_id=? ORDER BY x.level",await project(input.projectId));
    case "listUnits":
      return rows("SELECT x.id,x.floor_id AS floorId,b.id AS blockId,b.project_id AS projectId,x.unit_code AS name,coalesce(x.unit_type,'') AS type,0 AS progress,x.status FROM "+units+" WHERE b.project_id=? ORDER BY x.unit_code",await project(input.projectId));
    case "createBlock":
      await run("INSERT INTO blocks(id,project_id,name) VALUES(?,?,?)",id,await project(input.projectId, managers),text(input.name));
      return { id };
    case "createFloor": {
      if (await parent("blocks x", input.blockId, managers) !== input.projectId) deny();
      const level = Number(text(input.number));
      if (!Number.isSafeInteger(level) || level < 0) throw new Error("Invalid floor.");
      await run("INSERT INTO floors(id,block_id,level) VALUES(?,?,?)",id,input.blockId,level);
      return { id };
    }
    case "createUnit":
      if (await parent(floors,input.floorId, managers) !== input.projectId) deny();
      if (!await stmt("SELECT id FROM floors WHERE id=? AND block_id=?", input.floorId, text(input.blockId)).first()) deny();
      await run("INSERT INTO units(id,floor_id,unit_code,unit_type,status) VALUES(?,?,?,?,'planned')",id,input.floorId,text(input.name),input.type ?? null);
      return { id };
    case "deleteBlock":
      await parent("blocks x", input.blockId, managers);
      await run("DELETE FROM blocks WHERE id=?",input.blockId);
      return null;
    case "deleteFloor":
      await parent(floors,input.floorId, managers);
      await run("DELETE FROM floors WHERE id=?",input.floorId);
      return null;
    case "deleteUnit":
      await parent(units,input.unitId, managers);
      await run("DELETE FROM units WHERE id=?",input.unitId);
      return null;
    case "listInteriorRooms":
      return rows("SELECT *,status AS finish_status FROM interior_rooms WHERE project_id=? ORDER BY created_at",await project(input.projectId));
    case "upsertRoom": {
      const pid = await project(input.projectId);
      const values = [text(input.name),input.area == null ? null : positive(input.area),choice(input.finishStatus ?? "planned",roomStates),input.notes ?? null];
      if (input.id) {
        await run("UPDATE interior_rooms SET name=?,area=?,status=?,notes=? WHERE project_id=? AND id=?",...values,pid,key());
        return { id: key() };
      }
      await run("INSERT INTO interior_rooms(name,area,status,notes,project_id,id) VALUES(?,?,?,?,?,?)",...values,pid,id);
      return { id };
    }
    case "setRoomFinishStatus":
      return run("UPDATE interior_rooms SET status=? WHERE id=? AND project_id=?",choice(input.status,roomStates),key(),await parent("interior_rooms x",key()));
    case "deleteRoom":
    case "deleteMoodBoard":
    case "deleteFfeEntry": {
      const table = action === "deleteRoom" ? "interior_rooms" : action === "deleteMoodBoard" ? "mood_boards" : "ffe_entries";
      return run("DELETE FROM "+table+" WHERE id=? AND project_id=?",key(),await parent(table+" x",key(),managers));
    }
    case "setFfeStatus":
      return run("UPDATE ffe_entries SET status=? WHERE id=? AND project_id=?",choice(input.status,"specified selected ordered installed cancelled"),key(),await parent("ffe_entries x",key()));
    case "listInstallations":
      await parent("interior_rooms x",input.roomId);
      return rows(`SELECT id,room_id,item_name AS item,planned_date,done_date,notes,created_at,
        CASE WHEN status='done' THEN 'installed' WHEN status='planned' AND ordered=1 THEN 'ordered' ELSE status END AS status
        FROM room_installations WHERE room_id=? ORDER BY created_at`,input.roomId);
    case "addInstallation":
    case "setInstallStatus": {
      const state = choice(input.status ?? (action === "addInstallation" ? "planned" : null),installationStates);
      const values = [state === "installed" ? "done" : state === "ordered" ? "planned" : state, Number(state === "ordered")];
      if (action === "setInstallStatus") {
        await parent(installs,key());
        return run("UPDATE room_installations SET status=?,ordered=? WHERE id=?",...values,key());
      }
      await parent("interior_rooms x",input.roomId);
      await run("INSERT INTO room_installations(id,room_id,item_name,status,ordered,planned_date,done_date,notes) VALUES(?,?,?,?,?,?,?,?)",
        id,input.roomId,text(input.item),...values,input.plannedDate ?? null,input.doneDate ?? null,input.notes ?? null);
      return { id };
    }
    case "deleteInstallation":
      await parent(installs,key(),managers);
      return run("DELETE FROM room_installations WHERE id=?",key());
    case "createDrawing": {
      const pid = await project(input.projectId);
      const title = text(input.title);
      const type = text(input.type);
      const normalized = type.toLowerCase();
      const discipline = ["architectural","structural","mep","interior","landscape","civil"].includes(normalized) ? normalized : "other";
      const revision = text(input.revision || "Rev A");
      // The register accepts free-form types and recurring revision names. D1
      // needs a unique drawing_number, separate from the revision label.
      const matches = "project_id=? AND lower(trim(title))=lower(?) AND lower(trim(coalesce(drawing_type,discipline)))=lower(?)";
      const [created] = await db.batch([
        stmt(`INSERT INTO drawings(id,project_id,title,discipline,drawing_type,drawing_number,current_revision,current_file_key,status,uploaded_by)
          SELECT ?,?,?,?,?,?,?,'','for_construction',? WHERE NOT EXISTS (
            SELECT 1 FROM drawings WHERE ${matches} AND approval_status='locked' AND status<>'superseded'
          )`,id,pid,title,discipline,type,id,revision,userId,pid,title,type),
        stmt(`UPDATE drawings SET status='superseded',superseded_by=?,updated_at=datetime('now')
          WHERE ${matches} AND id<>? AND status='for_construction' AND EXISTS (SELECT 1 FROM drawings WHERE id=?)`,
          id,pid,title,type,id,id),
      ]);
      if (!created.meta.changes) throw new Error("This drawing is locked.");
      return { id };
    }
    case "listEstimates": {
      const result = await rows("SELECT id,name,total_amount,version,status,payload FROM estimate WHERE project_id=? ORDER BY version DESC",await project(input.projectId,managers));
      return result.map(r => ({...r, payload: JSON.parse(String(r.payload ?? "{}"))}));
    }
    case "createEstimate": {
      const pid = await project(input.projectId,managers);
      const version = positive(input.version ?? 1);
      if (!Number.isSafeInteger(version) || version < 1) throw new Error("Invalid version.");
      const name = text(input.name);
      await run(`INSERT INTO estimate(id,project_id,name,version,total_amount,payload,created_by)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM estimate WHERE project_id=? AND name=? AND version=?)`,
        id,pid,name,version,positive(input.totalAmount),JSON.stringify(input.payload ?? {}),userId,pid,name,version);
      return { id };
    }
    case "upd":
    case "del": {
      const table = choice(input.table,Object.keys(statuses).join(" ")) as keyof typeof statuses;
      const pid = await parent(table+" x",key(),table === "estimate" || table === "change_orders" ? managers : designers);
      const unlocked = table === "drawings" ? " AND approval_status<>'locked'" : "";
      if (action === "del") return run("DELETE FROM "+table+" WHERE id=? AND project_id=?"+unlocked,key(),pid);
      if (table === "drawings" && "preview_url" in patch) {
        const url = patch.preview_url == null ? null : text(patch.preview_url);
        if (url && !/^https:\/\//i.test(url)) throw new Error("Use an HTTPS preview URL.");
        return run("UPDATE drawings SET preview_url=? WHERE id=? AND project_id=?"+unlocked,url,key(),pid);
      }
      if (table === "drawings" && "design_stage" in patch) {
        const stage = choice(patch.design_stage,"requirements concept floorplan elevation 3d client_review approved");
        return run("UPDATE drawings SET design_stage=? WHERE id=? AND project_id=?"+unlocked,stage,key(),pid);
      }
      const state = choice(patch.status,statuses[table]);
      if (table === "rfi" && patch.response != null) {
        return run("UPDATE rfi SET status='answered',response=?,responded_by=?,responded_at=datetime('now') WHERE id=? AND project_id=?",text(patch.response),userId,key(),pid);
      }
      if (table === "estimate" || table === "change_orders") {
        const approved = state === "approved";
        return run("UPDATE "+table+" SET status=?,approved_by=?,approved_at=? WHERE id=? AND project_id=?",state,approved ? userId : null,approved ? new Date().toISOString() : null,key(),pid);
      }
      return run("UPDATE "+table+" SET status=? WHERE id=? AND project_id=?"+unlocked,state === "current" ? "for_construction" : state,key(),pid);
    }
    case "workflow": {
      const op = choice(input.op,"ensure advance approve review reset");
      const pid = await project(input.projectId,managers);
      const insert = "INSERT INTO design_workflow(id,project_id,stage_order) VALUES(?,?,?) ON CONFLICT(project_id) ";
      if (op === "ensure") {
        await stmt(insert+"DO NOTHING",id,pid,0).run();
        return success;
      }
      if (op === "reset") return run(insert+"DO UPDATE SET stage_order=0,review_note=NULL,reviewed_at=NULL,reviewed_by=NULL,approved_at=NULL,approved_by=NULL",id,pid,0);
      if (op === "advance") {
        const target = input.target == null ? null : positive(input.target);
        if (target != null && (!Number.isInteger(target) || target > 6)) throw new Error("Invalid stage.");
        return run(insert+"DO UPDATE SET stage_order=max(stage_order,coalesce(?,min(6,stage_order+1)))",id,pid,target ?? 1,target);
      }
      if (op === "approve") return run(`INSERT INTO design_workflow(id,project_id,stage_order,approved_by,approved_at)
        VALUES(?,?,6,?,datetime('now')) ON CONFLICT(project_id) DO UPDATE SET stage_order=6,approved_by=excluded.approved_by,
        approved_at=excluded.approved_at,review_note=NULL,reviewed_at=NULL,reviewed_by=NULL`,id,pid,userId);
      return run(`INSERT INTO design_workflow(id,project_id,review_note,reviewed_by,reviewed_at)
        VALUES(?,?,?,?,datetime('now')) ON CONFLICT(project_id) DO UPDATE SET review_note=excluded.review_note,
        reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at WHERE approved_by IS NULL`,id,pid,text(input.note),userId);
    }
    case "listSpatialSites": {
      if (input.projectId) return rows("SELECT * FROM sites WHERE project_id=? AND organization_id=? ORDER BY name",await project(input.projectId),orgId);
      return rows(`SELECT s.* FROM sites s JOIN projects p ON p.id=s.project_id WHERE p.org_id=? AND s.organization_id=?
        AND (? OR EXISTS (SELECT 1 FROM project_members WHERE project_id=p.id AND profile_id=? AND removed_at IS NULL)) ORDER BY s.name`,orgId,orgId,Number(admin),userId);
    }
    case "listSpatialBuildings":
      await parent("sites x",input.siteId);
      return rows("SELECT * FROM buildings WHERE site_id=? AND organization_id=? ORDER BY name",input.siteId,orgId);
    case "listSpatialFloors":
      await parent("buildings x JOIN sites s ON s.id=x.site_id",input.buildingId);
      return rows("SELECT * FROM spatial_floors WHERE building_id=? ORDER BY floor_number",input.buildingId);
    case "listSpatialZones":
      await parent("spatial_floors x JOIN buildings b ON b.id=x.building_id JOIN sites s ON s.id=b.site_id",input.floorId);
      return rows("SELECT * FROM zones WHERE floor_id=? ORDER BY name",input.floorId);
    case "listSpatialRooms":
      await parent("zones x JOIN spatial_floors f ON f.id=x.floor_id JOIN buildings b ON b.id=f.building_id JOIN sites s ON s.id=b.site_id",input.zoneId);
      return rows("SELECT * FROM rooms WHERE zone_id=? ORDER BY name",input.zoneId);
  }

  // Research library. Project documents require an active assignment as well as org membership.
  if ((action === "deleteDocument" || action === "deleteCollection") && !admin && !["project_admin","pm"].includes(ctx.role)) deny();
  const access = `org_id=? AND (project_id IS NULL OR EXISTS (SELECT 1 FROM projects p WHERE p.id=research_documents.project_id
    AND p.org_id=? AND (? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.profile_id=? AND pm.removed_at IS NULL))))`;
  const scope = [orgId,orgId,Number(admin),userId];
  if (action === "deleteDocument") return run("DELETE FROM research_documents WHERE id=? AND "+access,key(),...scope);
  if (action === "deleteCollection") return run("DELETE FROM research_collections WHERE id=? AND org_id=?",key(),orgId);
  if (action === "getDocument") return stmt("SELECT * FROM research_documents WHERE id=? AND "+access,key(),...scope).first();
  if (action === "getCollection") return stmt("SELECT * FROM research_collections WHERE id=? AND org_id=?",key(),orgId).first();
  if (action === "searchDocuments" || action === "listDocuments") {
    const f = (input.filters ?? {}) as Row;
    const args: unknown[] = [...scope];
    let sql = "SELECT * FROM research_documents WHERE "+access;
    for (const [field,condition] of Object.entries({category:"category=",sourceType:"source_type=",status:"status=",projectId:"project_id=",dateFrom:"created_at>=",dateTo:"created_at<="})) {
      if (f[field]) { sql += " AND "+condition+"?"; args.push(text(f[field])); }
    }
    if (Array.isArray(f.tags) && f.tags.length) {
      sql += " AND EXISTS (SELECT 1 FROM json_each(research_documents.tags) WHERE value IN (SELECT value FROM json_each(?)))";
      args.push(JSON.stringify(f.tags.map(text)));
    }
    const query = String(input.query ?? f.search ?? "").trim();
    for (const term of query.split(/\s+/).filter(Boolean).slice(0,12)) {
      sql += " AND instr(lower(title || ' ' || coalesce(abstract,'') || ' ' || coalesce(tags,'') || ' ' || coalesce(authors,'')), lower(?))>0";
      args.push(term);
    }
    return rows(sql+" ORDER BY updated_at DESC,id LIMIT ? OFFSET ?",...args,input.limit == null && f.limit == null ? -1 : Math.trunc(positive(input.limit ?? f.limit)),Math.trunc(positive(f.offset ?? 0)));
  }
  if (["addDocumentToCollection","removeDocumentFromCollection","listCollectionDocuments"].includes(action)) {
    const cid = text(input.collectionId);
    if (!await stmt("SELECT id FROM research_collections WHERE id=? AND org_id=?",cid,orgId).first()) deny();
    if (action === "listCollectionDocuments") {
      return rows(`SELECT collection_id AS collectionId,document_id AS documentId,added_by AS addedBy,added_at AS addedAt,
        notes,sort_order AS sortOrder FROM collection_documents WHERE collection_id=? AND document_id IN
        (SELECT id FROM research_documents WHERE ${access}) ORDER BY sort_order,added_at`,cid,...scope);
    }
    const doc = text(input.documentId);
    if (!await stmt("SELECT id FROM research_documents WHERE id=? AND "+access,doc,...scope).first()) deny();
    return action === "addDocumentToCollection"
      ? run("INSERT INTO collection_documents(collection_id,document_id,added_by,notes) VALUES(?,?,?,?)",cid,doc,userId,input.notes ?? null)
      : run("DELETE FROM collection_documents WHERE collection_id=? AND document_id=?",cid,doc);
  }
  if (!["updateCollection","updateDocument","createDocument"].includes(action)) throw new Error("Unknown design operation.");
  const collection = action === "updateCollection";
  const create = action === "createDocument";
  const values = create ? input : patch;
  const fields = collection ? ["name","description","isPublic","coverImagePath"] :
    ["title","abstract","sourceType","sourceUrl","documentType","category","tags","authors","publicationYear","publisher","doi","isbn","filePath","fileSize","mimeType","status","relevanceScore"];
  const data: Row = {};
  for (const field of fields) {
    if (!(field in values) || values[field] === undefined) continue;
    let value = values[field];
    if (field === "tags" || field === "authors") {
      if (!Array.isArray(value)) throw new Error("Expected a list.");
      value = JSON.stringify(value.map(text));
    }
    if (field === "name" || field === "title") value = text(value);
    if (field === "isPublic") value = Number(value === true);
    if (field === "status") value = choice(value,"draft reviewed approved archived");
    data[field.replace(/[A-Z]/g, c => "_"+c.toLowerCase())] = value;
  }
  if (create) {
    data.title = text(input.title);
    data.project_id = input.projectId ? await project(input.projectId, [...designers,"consultant","site_engineer"]) : null;
    data.document_type ??= "pdf";
    Object.assign(data,{id,org_id:orgId,created_by:userId});
    await run("INSERT INTO research_documents("+Object.keys(data).join(",")+") VALUES("+Object.keys(data).map(()=>"?").join(",")+")",...Object.values(data));
    return { id };
  }
  if (!Object.keys(data).length) throw new Error("No changes.");
  const set = Object.keys(data).map(k => k+"=?").join(",");
  return collection
    ? run("UPDATE research_collections SET "+set+",updated_at=datetime('now') WHERE id=? AND org_id=?",...Object.values(data),key(),orgId)
    : run("UPDATE research_documents SET "+set+",updated_at=datetime('now') WHERE id=? AND "+access,...Object.values(data),key(),...scope);
}
