import { assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg } from "../repositories/projectAccess";

type Row = Record<string, unknown>;
const denied = (): never => {
  throw new TenantSecurityError("Access denied for this operation.");
};
const invalid = (): never => {
  throw new Error("Invalid or stale data. Refresh and try again.");
};
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : invalid());
const optional = (v: unknown) => (v == null || v === "" ? null : text(v));
const choice = (v: unknown, values: string) => (values.split(" ").includes(text(v)) ? text(v) : invalid());
const number = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : invalid();
const integer = (v: unknown, min = 0, max?: number) => (Number.isInteger(v) ? number(v, min, max) : invalid());
function date(v: unknown) {
  const value = text(v);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    invalid();
  return value;
}
const nullableDate = (v: unknown) => (v == null || v === "" ? null : date(v));
const today = () => new Date().toISOString().slice(0, 10);
const docTypes = "drawing spec report model schedule certificate other";
const reportStatuses = "draft published archived";
const quoteStatuses = "requested received selected rejected";
const verdicts = "pass fail na";
const done = { ok: true };

function checklistStatus(value: unknown) {
  const audit_status = choice(value, "draft in_progress passed failed cancelled");
  const status =
    audit_status === "draft"
      ? "draft"
      : audit_status === "in_progress"
        ? "active"
        : audit_status === "cancelled"
          ? "archived"
          : "completed";
  return { audit_status, status };
}

// Only server-defined column names reach SQL. Undefined patch fields are omitted.
function patch(input: Row, fields: Record<string, (v: unknown) => unknown>) {
  const row: Row = {};
  for (const [key, validate] of Object.entries(fields)) {
    if (input[key] !== undefined) row[key.replace(/[A-Z]/g, c => "_" + c.toLowerCase())] = validate(input[key]);
  }
  return row;
}

export async function procurement(db: D1Database, ctx: SecurityContext, action: string, input: Row): Promise<unknown> {
  const { orgId, userId } = ctx;
  if (input.orgId !== undefined && input.orgId !== orgId) denied();
  const admin = ctx.isAdmin || ["orgadmin", "superadmin"].includes(ctx.role);
  const manager =
    admin ||
    ["admin", "owner", "director", "pm", "project_admin", "project_manager", "design_head", "consultant_head"].includes(
      ctx.role,
    );
  const vendor = !admin && ctx.role === "vendor";
  const scope = [orgId, Number(admin), userId];
  const projectScope =
    "org_id=? AND (? OR id IN (SELECT project_id FROM project_members WHERE profile_id=? AND removed_at IS NULL))";
  const manage = () => {
    if (!manager) denied();
  };
  const read = action.startsWith("list");
  if (!read) assertWriteRole(ctx);
  if (!manager && ["guest", "client", "contractor"].includes(ctx.role)) denied();
  if (vendor && !["listOrgQuotes", "listVendors", "updateVendorProfile", "upsertQuote"].includes(action)) denied();
  if (!read && /Checklist|Result|Report|Retainer|FeePhase|RateCard|Receipt|closeReviewRound/.test(action)) manage();
  const project = async (value: unknown) => {
    const pid = text(value);
    await assertProjectOwnerOrg(db, ctx, pid);
    if (!admin)
      await one(
        "SELECT 1 FROM project_members WHERE project_id=? AND profile_id=? AND removed_at IS NULL",
        pid,
        userId,
      );
    return pid;
  };
  const one = async (sql: string, ...params: unknown[]) =>
    (await db
      .prepare(sql)
      .bind(...params)
      .first<Row>()) ?? denied();
  const all = async (sql: string, ...params: unknown[]) =>
    (
      await db
        .prepare(sql)
        .bind(...params)
        .all<Row>()
    ).results;
  const change = async (sql: string, ...params: unknown[]) => {
    const result = await db
      .prepare(sql)
      .bind(...params)
      .run();
    if (result.meta.changes !== 1) invalid();
    return done;
  };
  const id = () => text(input.id);
  const insert = async (table: string, row: Row) => {
    const key = crypto.randomUUID();
    await change(
      `INSERT INTO ${table} (id,${Object.keys(row).join(",")}) VALUES (?${",?".repeat(Object.keys(row).length)})`,
      key,
      ...Object.values(row),
    );
    return { id: key };
  };
  const update = (table: string, row: Row, condition: string, ...params: unknown[]) => {
    const columns = Object.keys(row);
    if (!columns.length) invalid();
    return change(
      `UPDATE ${table} SET ${columns.map(k => k + "=?").join(",")} WHERE id=? AND ${condition}`,
      ...Object.values(row),
      id(),
      ...params,
    );
  };
  const orgProject = `project_id IN (SELECT id FROM projects WHERE ${projectScope})`;
  const orgChecklist = `checklist_id IN (SELECT id FROM inspection_checklists WHERE ${orgProject})`;
  const orgPo = `po_id IN (SELECT id FROM purchase_orders WHERE ${orgProject})`;
  const current = (table: string, key: unknown = input.id) =>
    one(`SELECT * FROM ${table} WHERE id=? AND ${orgProject}`, text(key), ...scope);
  const remove = (table: string, condition = orgProject) =>
    change(`DELETE FROM ${table} WHERE id=? AND ${condition}`, id(), ...scope);
  const phase = async (pid: string, value: unknown) => {
    if (!optional(value)) return null;
    return text((await one("SELECT id FROM fee_phases WHERE project_id=? AND id=?", pid, value)).id);
  };
  const member = async (value: unknown) => {
    if (!optional(value)) return null;
    return text(
      (
        await one(
          "SELECT profile_id FROM org_members WHERE org_id=? AND profile_id=? AND status='active'",
          orgId,
          value,
        )
      ).profile_id,
    );
  };
  const now = new Date().toISOString();
  switch (action) {
    case "listOrgProjects": {
      const types = input.types == null ? [] : Array.isArray(input.types) ? input.types.map(text) : invalid();
      const ids =
        input.projectIds === undefined
          ? null
          : Array.isArray(input.projectIds)
            ? input.projectIds.map(text)
            : invalid();
      return all(
        `SELECT id,name,type FROM projects WHERE ${projectScope}
        AND (? OR type IN (SELECT value FROM json_each(?)))
        AND (? OR id IN (SELECT value FROM json_each(?))) ORDER BY name`,
        ...scope,
        Number(!types.length),
        JSON.stringify(types),
        Number(ids === null),
        JSON.stringify(ids ?? []),
      );
    }
    case "listChecklists":
      return (
        await all(
          "SELECT * FROM inspection_checklists WHERE project_id=? ORDER BY created_at DESC",
          await project(input.projectId),
        )
      ).map(r => ({
        ...r,
        status:
          r.audit_status ??
          (r.status === "active"
            ? "in_progress"
            : r.status === "completed"
              ? "passed"
              : r.status === "archived"
                ? "cancelled"
                : "draft"),
      }));
    case "listReports":
      return all(
        "SELECT * FROM consultancy_reports WHERE project_id=? ORDER BY created_at DESC",
        await project(input.projectId),
      );
    case "listResults":
      await current("inspection_checklists", input.checklistId);
      return all(
        "SELECT *, notes AS note FROM inspection_results WHERE checklist_id=? ORDER BY sort_order,created_at",
        input.checklistId,
      );
    case "upsertChecklist":
    case "upsertReport": {
      const pid = await project(input.projectId);
      const report = action === "upsertReport";
      const table = report ? "consultancy_reports" : "inspection_checklists";
      const row = {
        title: text(input.title),
        updated_at: now,
        ...(report
          ? {
              kind: choice(input.kind, "site_visit recommendation milestone_review"),
              status: choice(input.status ?? "draft", reportStatuses),
              summary: optional(input.summary),
              content: optional(input.content),
              period_from: nullableDate(input.periodFrom),
              period_to: nullableDate(input.periodTo),
            }
          : {
              kind: choice(input.kind, "site_visit design_review quality_audit other"),
              ...checklistStatus(input.status ?? "draft"),
            }),
      };
      if (!input.id) return insert(table, { ...row, project_id: pid, created_by: userId });
      await update(table, row, "project_id=?", pid);
      return { id: id() };
    }
    case "upsertResult": {
      const parent = await current("inspection_checklists", input.checklistId);
      const row = {
        item: text(input.item),
        result: choice(input.result ?? "na", verdicts),
        notes: optional(input.note),
        sort_order: integer(input.sortOrder ?? 0),
      };
      if (!input.id) return insert("inspection_results", { ...row, checklist_id: parent.id });
      await update("inspection_results", row, "checklist_id=?", parent.id);
      return { id: id() };
    }
    case "setChecklistStatus":
      return update(
        "inspection_checklists",
        { ...checklistStatus(input.status), updated_at: now },
        orgProject,
        ...scope,
      );
    case "setResultVerdict":
      return update("inspection_results", { result: choice(input.result, verdicts) }, orgChecklist, ...scope);
    case "setReportStatus":
      return update(
        "consultancy_reports",
        { status: choice(input.status, reportStatuses), updated_at: now },
        orgProject,
        ...scope,
      );
    case "deleteChecklist":
      return remove("inspection_checklists");
    case "deleteReport":
      return remove("consultancy_reports");
    case "deleteResult":
      return remove("inspection_results", orgChecklist);
    case "listRateCards":
      return all(
        `SELECT rc.*, u.full_name AS profile_name FROM rate_cards rc LEFT JOIN users u ON u.id=rc.profile_id
        WHERE rc.project_id=? ORDER BY rc.effective_from DESC`,
        await project(input.projectId),
      );
    case "upsertRateCard": {
      const pid = await project(input.projectId);
      const uid = await member(text(input.profileId));
      return one(
        `INSERT INTO rate_cards(id,project_id,profile_id,rate,effective_from,notes) VALUES (?,?,?,?,?,?)
        ON CONFLICT(project_id,profile_id,effective_from) DO UPDATE SET rate=excluded.rate,notes=excluded.notes RETURNING id`,
        crypto.randomUUID(),
        pid,
        uid,
        number(input.rate),
        date(input.effectiveFrom ?? today()),
        optional(input.notes),
      );
    }
    case "listReviewRounds":
      await current("deliverables", input.deliverableId);
      return all(
        `SELECT r.id,r.round_no AS roundNo,r.status,r.requested_by AS requestedBy,u.full_name AS requestedByName,
        r.comments,r.closed_by AS closedBy,c.full_name AS closedByName,r.closed_at AS closedAt,r.created_at AS createdAt
        FROM review_rounds r LEFT JOIN users u ON u.id=r.requested_by LEFT JOIN users c ON c.id=r.closed_by
        WHERE r.deliverable_id=? ORDER BY r.round_no DESC`,
        input.deliverableId,
      );
    case "createReviewRound":
      await current("deliverables", input.deliverableId);
      return insert("review_rounds", {
        deliverable_id: input.deliverableId,
        round_no: integer(input.roundNo, 1),
        requested_by: userId,
        comments: optional(input.comments),
      });
    case "closeReviewRound":
      return update(
        "review_rounds",
        { status: "closed", closed_by: userId, closed_at: now },
        `status='open' AND deliverable_id IN (SELECT id FROM deliverables WHERE ${orgProject})`,
        ...scope,
      );
    case "createDeliverable":
    case "updateDeliverable": {
      const create = action === "createDeliverable";
      const pid = create ? await project(input.projectId) : text((await current("deliverables")).project_id);
      if (input.projectId && input.projectId !== pid) denied();
      const row = patch(input, {
        title: text,
        docType: v => choice(v, docTypes),
        dueDate: nullableDate,
        status: v => choice(v, "draft in_review approved rejected issued"),
      });
      if (input.phaseId !== undefined) row.phase_id = await phase(pid, input.phaseId);
      if (input.ownerId !== undefined) row.owner_id = await member(input.ownerId);
      if (create)
        return insert("deliverables", {
          ...row,
          project_id: pid,
          title: text(input.title),
          doc_type: row.doc_type ?? "other",
          status: "draft",
        });
      return update("deliverables", row, "project_id=?", pid);
    }
    case "deleteDeliverable":
      return remove("deliverables");
    case "listTimeEntries":
      return (
        await all(
          `SELECT t.*,u.full_name FROM time_entries t LEFT JOIN users u ON u.id=t.profile_id
        WHERE project_id=? ORDER BY date DESC,created_at DESC`,
          await project(input.projectId),
        )
      ).map(r => ({ ...r, profile: { name: r.full_name } }));
    case "createTimeEntry":
    case "updateTimeEntry": {
      const create = action === "createTimeEntry";
      const entry = create ? null : await current("time_entries");
      if (entry && !manager && entry.profile_id !== userId) denied();
      const pid = create ? await project(input.projectId) : text(entry?.project_id);
      const row = patch(input, {
        date,
        activity: text,
        hours: v => number(v, 0.001, 24),
        billable: v => (typeof v === "boolean" ? Number(v) : invalid()),
        rate: v => (v == null ? null : number(v)),
        notes: optional,
      });
      if (input.phaseId !== undefined) row.phase_id = await phase(pid, input.phaseId);
      if (create) {
        if (input.profileId && input.profileId !== userId && !manager) denied();
        return insert("time_entries", {
          ...row,
          project_id: pid,
          profile_id: await member(input.profileId ?? userId),
          activity: text(input.activity),
          date: date(input.date),
          hours: number(input.hours, 0.001, 24),
        });
      }
      if (!Object.keys(row).length) invalid();
      return update(
        "time_entries",
        { ...row, approval_status: "pending", approved_at: null, approved_by: null },
        "project_id=? AND billed=0 AND approval_status!='approved'",
        pid,
      );
    }
    case "deleteTimeEntry":
      return change(
        `DELETE FROM time_entries WHERE id=? AND ${orgProject} AND billed=0 AND approval_status!='approved' AND (profile_id=? OR ?)`,
        id(),
        ...scope,
        userId,
        Number(manager),
      );
    case "approveTimeEntry":
      manage();
      return update(
        "time_entries",
        {
          approval_status: choice(input.status, "approved rejected pending"),
          approved_by: userId,
          approved_at: now,
        },
        orgProject + " AND billed=0",
        ...scope,
      );
    case "updateRetainer":
      return update(
        "retainers",
        patch(input, {
          title: text,
          monthlyAmount: number,
          startDate: date,
          endDate: nullableDate,
          billingDay: v => integer(v, 1, 28),
          status: v => choice(v, "active paused cancelled"),
        }),
        orgProject,
        ...scope,
      );
    case "deleteRetainer":
      return remove("retainers");
    case "updateFeePhase":
      return update(
        "fee_phases",
        patch(input, {
          title: text,
          scope: optional,
          feeAmount: v => Math.round(number(v)),
          dueDate: nullableDate,
          completedDate: nullableDate,
          sortOrder: integer,
          status: v => choice(v, "draft approved in_progress completed cancelled"),
        }),
        orgProject,
        ...scope,
      );
    case "deleteFeePhase":
      return remove("fee_phases");
    case "deleteRateCard":
      return remove("rate_cards");
    case "setMaterialRequestStatus": {
      manage();
      const next = choice(input.status, "approved ordered received");
      const prior = next === "approved" ? "requested" : next === "ordered" ? "approved" : "ordered";
      return update(
        "material_requests",
        { status: next, updated_at: now, ...(next === "approved" ? { approved_by: userId } : {}) },
        orgProject + " AND status=?",
        ...scope,
        prior,
      );
    }
    case "deleteMaterialRequest":
      manage();
      return remove("material_requests", orgProject + " AND status='requested'");
    case "listVendors":
      return all(
        "SELECT id,name,category,contact_person,phone,gstin,rating,profile_id FROM vendors WHERE org_id=? AND (? OR profile_id=?) ORDER BY name",
        orgId,
        Number(!vendor),
        userId,
      );
    case "createVendor":
      if (!admin && ctx.role !== "prospector") denied();
      return insert("vendors", {
        org_id: orgId,
        name: text(input.name),
        category: optional(input.category) ?? "materials",
        contact_person: optional(input.contact),
        phone: optional(input.phone),
        gstin: optional(input.gst),
        rating: number(input.rating ?? 5, 1, 5),
      });
    case "setVendorRating":
      if (!admin && ctx.role !== "prospector") denied();
      return update("vendors", { rating: number(input.rating, 1, 5) }, "org_id=?", orgId);
    case "updateVendorProfile": {
      const row = patch(input, { name: text, category: optional, phone: optional });
      if (input.contact !== undefined) row.contact_person = optional(input.contact);
      if (input.gst !== undefined) row.gstin = optional(input.gst);
      if (!admin && ctx.role !== "prospector")
        return update("vendors", row, "org_id=? AND profile_id=?", orgId, userId);
      return update("vendors", row, "org_id=?", orgId);
    }
    case "deleteVendor":
      if (!admin && ctx.role !== "prospector") denied();
      return change("DELETE FROM vendors WHERE id=? AND org_id=?", id(), orgId);
    case "listOrgQuotes":
    case "listProjectQuotes": {
      const pid = action === "listProjectQuotes" ? await project(input.projectId) : null;
      return all(
        `SELECT q.*,v.name AS vendor_name FROM procurement_quotes q LEFT JOIN vendors v ON v.id=q.vendor_id AND v.org_id=q.org_id
        WHERE q.org_id=? AND (? IS NULL OR q.project_id=?) AND ((? AND v.profile_id=?) OR (? AND (q.project_id IS NULL OR q.${orgProject})))
        ORDER BY q.created_at DESC`,
        orgId,
        pid,
        pid,
        Number(vendor),
        userId,
        Number(!vendor),
        ...scope,
      );
    }
    case "upsertQuote": {
      const pid = input.projectId ? await project(input.projectId) : null;
      const ffe = optional(input.ffeEntryId);
      const vid = optional(input.vendorId);
      if (vendor && (input.id || !vid || pid || ffe || (input.status && input.status !== "requested"))) denied();
      if (vid)
        await one(
          "SELECT id FROM vendors WHERE org_id=? AND id=? AND (? OR profile_id=?)",
          orgId,
          vid,
          Number(!vendor),
          userId,
        );
      if (ffe) await one("SELECT id FROM ffe_entries WHERE id=? AND project_id=?", ffe, pid);
      const row = {
        project_id: pid,
        ffe_entry_id: ffe,
        vendor_id: vid,
        item_name: optional(input.itemName),
        unit_price: number(input.unitPrice),
        qty: number(input.qty ?? 1, 1),
        lead_days: input.leadDays == null ? null : integer(input.leadDays),
        valid_until: nullableDate(input.validUntil),
        status: choice(input.status ?? "requested", quoteStatuses),
        notes: optional(input.notes),
      };
      if (!input.id) return insert("procurement_quotes", { ...row, org_id: orgId, created_by: userId });
      await update("procurement_quotes", row, `org_id=? AND (project_id IS NULL OR ${orgProject})`, orgId, ...scope);
      return { id: id() };
    }
    case "attachQuote": {
      const pid = await project(input.projectId);
      await one("SELECT id FROM ffe_entries WHERE id=? AND project_id=?", text(input.ffeEntryId), pid);
      return update(
        "procurement_quotes",
        { project_id: pid, ffe_entry_id: input.ffeEntryId, status: choice(input.status, quoteStatuses) },
        "org_id=? AND (project_id IS NULL OR project_id=?)",
        orgId,
        pid,
      );
    }
    case "setQuoteStatus":
      return update(
        "procurement_quotes",
        { status: choice(input.status, quoteStatuses) },
        `org_id=? AND (project_id IS NULL OR ${orgProject})`,
        orgId,
        ...scope,
      );
    case "deleteQuote":
      return change(
        `DELETE FROM procurement_quotes WHERE id=? AND org_id=? AND (project_id IS NULL OR ${orgProject})`,
        id(),
        orgId,
        ...scope,
      );
    case "listPOReceipts":
      await current("purchase_orders", input.poId);
      return all(
        "SELECT r.*,u.full_name AS received_by_name FROM po_receipts r LEFT JOIN users u ON r.received_by=u.id WHERE r.po_id=? ORDER BY r.received_date DESC,r.created_at DESC",
        input.poId,
      );
    case "listUnmatchedReceipts":
      return all(
        `SELECT r.* FROM po_receipts r JOIN purchase_orders p ON p.id=r.po_id
        WHERE p.project_id=? AND r.match_status!='matched' ORDER BY received_date DESC`,
        await project(input.projectId),
      );
    case "listMatchedReceipts": {
      const invoice = await current("invoices", input.invoiceId);
      return all(
        `SELECT r.* FROM po_receipts r JOIN purchase_orders p ON p.id=r.po_id
        WHERE p.project_id=? AND r.invoice_id=? ORDER BY received_date DESC`,
        invoice.project_id,
        invoice.id,
      );
    }
    case "createPOReceipt":
    case "updatePOReceipt": {
      const create = action === "createPOReceipt";
      const old = create ? null : await one(`SELECT * FROM po_receipts WHERE id=? AND ${orgPo}`, id(), ...scope);
      const po = await current("purchase_orders", old?.po_id ?? input.poId);
      if (po.status === "cancelled") invalid();
      const qty = number(input.qty ?? old?.qty, 1);
      const unitPrice = number(input.unitPrice ?? old?.unit_price);
      const amount = Math.round(qty * unitPrice * 100) / 100;
      if (
        !Number.isSafeInteger(Math.round(amount * 100)) ||
        (input.amount !== undefined && number(input.amount) !== amount)
      )
        invalid();
      const row = { qty, unit_price: unitPrice, amount, ...patch(input, { receivedDate: date, notes: optional }) };
      if (create) return insert("po_receipts", { ...row, po_id: po.id, received_by: userId });
      if (
        input.invoiceId !== undefined ||
        input.matchedAmount !== undefined ||
        input.matchedBy !== undefined ||
        input.matchedAt !== undefined
      )
        invalid();
      return update(
        "po_receipts",
        {
          ...row,
          ...(input.matchStatus !== undefined ? { match_status: choice(input.matchStatus, "unmatched disputed") } : {}),
        },
        "po_id=? AND matched_amount=0 AND qty=? AND unit_price=?",
        po.id,
        old?.qty,
        old?.unit_price,
      );
    }
    case "deletePoReceipt":
      return remove("po_receipts", orgPo + " AND matched_amount=0");
    case "matchReceiptToInvoice": {
      const amount = number(input.matchedAmount, 0.01);
      if (Math.round(amount * 100) / 100 !== amount) invalid();
      await current("invoices", input.invoiceId);
      const invoiceId = text(input.invoiceId);
      // The capacity checks and update share a single SQLite statement so two
      // simultaneous matches cannot overspend either the receipt or invoice.
      return change(
        `UPDATE po_receipts SET invoice_id=?, matched_by=?,
        matched_amount=ROUND(matched_amount+?,2),
        match_status=CASE WHEN ROUND(matched_amount+?,2)=amount THEN 'matched' ELSE 'partial' END,
        matched_at=? WHERE id=? AND (invoice_id IS NULL OR invoice_id=?)
        AND match_status IN ('unmatched','partial') AND ROUND(matched_amount+?,2)<=amount
        AND EXISTS (SELECT 1 FROM purchase_orders p JOIN projects j ON j.id=p.project_id
          JOIN invoices i ON i.project_id=p.project_id WHERE p.id=po_receipts.po_id AND j.org_id=?
          AND i.id=? AND i.status NOT IN ('draft','void') AND p.status!='cancelled'
          AND ROUND(COALESCE((SELECT SUM(r.matched_amount) FROM po_receipts r WHERE r.invoice_id=i.id),0)+?,2)<=i.total_amount)`,
        invoiceId,
        userId,
        amount,
        amount,
        now,
        text(input.receiptId),
        invoiceId,
        amount,
        orgId,
        invoiceId,
        amount,
      );
    }
    case "listVendorPerformance": {
      const pid = input.projectId ? await project(input.projectId) : null;
      return all(
        `SELECT * FROM vendor_performance WHERE org_id=? AND (? IS NULL OR project_id=?)
        AND (project_id IS NULL OR ${orgProject}) ORDER BY period_start DESC,period_end DESC,computed_at DESC`,
        orgId,
        pid,
        pid,
        ...scope,
      );
    }
    case "recomputeAllVendorPerformance":
    case "recomputeVendorPerformance": {
      manage();
      const bulk = action === "recomputeAllVendorPerformance";
      const from = bulk ? today().slice(0, 7) + "-01" : date(input.periodStart);
      const to = bulk ? today() : date(input.periodEnd);
      if (from > to) invalid();
      const pid = !bulk && input.projectId ? await project(input.projectId) : null;
      const vendor = bulk ? null : text(input.vendorId);
      if (vendor) await one("SELECT id FROM vendors WHERE org_id=? AND id=?", orgId, vendor);
      // Aggregate deliveries per PO before scoring to avoid double-counting
      // orders with multiple receipts. SQLite NULL project keys need explicit
      // ID reuse to replace the same organization-wide period.
      await db
        .prepare(
          `WITH orders AS (
        SELECT p.id,p.vendor_id,p.total_amount,p.delivery_date,
          COALESCE(SUM(r.qty),0) units, COALESCE(SUM(r.amount),0) delivered,
          COALESCE(SUM(r.matched_amount),0) invoiced, MAX(r.received_date) received,
          SUM(CASE WHEN r.match_status='disputed' THEN 1 ELSE 0 END) issues
        FROM purchase_orders p JOIN projects j ON j.id=p.project_id
        LEFT JOIN po_receipts r ON r.po_id=p.id AND date(r.received_date)<=?
        WHERE j.org_id=? AND (? IS NULL OR j.id=?) AND date(p.created_at) BETWEEN ? AND ?
          AND p.status!='cancelled' GROUP BY p.id
      ), totals AS (
        SELECT v.id vendor, COUNT(o.id) n,
          SUM(CASE WHEN received IS NOT NULL AND (delivery_date IS NULL OR received<=delivery_date) THEN 1 ELSE 0 END) timely,
          SUM(CASE WHEN received>delivery_date THEN 1 ELSE 0 END) late,
          SUM(CASE WHEN delivered>0 AND delivered<total_amount THEN 1 ELSE 0 END) partial,
          COALESCE(SUM(units),0) qty, COALESCE(SUM(issues),0) disputes,
          COALESCE(SUM(total_amount),0) ordered,COALESCE(SUM(delivered),0) supplied,COALESCE(SUM(invoiced),0) matched
        FROM vendors v LEFT JOIN orders o ON o.vendor_id=v.id
        WHERE v.org_id=? AND (? IS NULL OR v.id=?) GROUP BY v.id
      ), scores AS (
        SELECT *,COALESCE(ROUND(100.0*timely/n,2),0) d,
          COALESCE(MAX(0,ROUND(100-100.0*disputes/qty,2)),100) q,
          COALESCE(MIN(100,ROUND(100.0*supplied/ordered,2)),0) f FROM totals
      )
      INSERT INTO vendor_performance(id,vendor_id,org_id,project_id,period_start,period_end,total_pos,on_time_deliveries,
        late_deliveries,partial_deliveries,total_qty_delivered,quality_issues,total_amount_ordered,total_amount_delivered,
        total_amount_invoiced,delivery_score,quality_score,financial_score,overall_score)
      SELECT COALESCE((SELECT id FROM vendor_performance WHERE vendor_id=vendor AND org_id=? AND project_id IS ?
        AND period_start=? AND period_end=? LIMIT 1),lower(hex(randomblob(16)))),vendor,?,?,?,?,n,timely,late,partial,
        qty,disputes,ordered,supplied,matched,d,q,f,ROUND(d*.4+q*.3+f*.3,2) FROM scores WHERE true
      ON CONFLICT(id) DO UPDATE SET total_pos=excluded.total_pos,on_time_deliveries=excluded.on_time_deliveries,
        late_deliveries=excluded.late_deliveries,partial_deliveries=excluded.partial_deliveries,
        total_qty_delivered=excluded.total_qty_delivered,quality_issues=excluded.quality_issues,
        total_amount_ordered=excluded.total_amount_ordered,total_amount_delivered=excluded.total_amount_delivered,
        total_amount_invoiced=excluded.total_amount_invoiced,delivery_score=excluded.delivery_score,
        quality_score=excluded.quality_score,financial_score=excluded.financial_score,
        overall_score=excluded.overall_score,computed_at=datetime('now')`,
        )
        .bind(to, orgId, pid, pid, from, to, orgId, vendor, vendor, orgId, pid, from, to, orgId, pid, from, to)
        .run();
      return done;
    }
    default:
      throw new Error("Unknown procurement action.");
  }
}
