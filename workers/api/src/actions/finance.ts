import { TenantSecurityError, assertWriteRole, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg } from "../repositories/projectAccess";
import { PhaseFParityRepository } from "../repositories/phaseFParityRepository";

type Row = Record<string, unknown>;

function text(value: unknown, max = 160): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Invalid finance field.");
  return value.trim();
}

function optional(value: unknown) {
  return value == null || value === "" ? null : text(value, 2000);
}

function amount(value: unknown, positive = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e12 || (positive && !value)
    || Math.round(value * 100) / 100 !== value) throw new Error("Invalid amount.");
  return value;
}

function choice(value: unknown, choices: string) {
  const v = text(value);
  if (!choices.split(" ").includes(v)) throw new Error("Invalid finance option.");
  return v;
}

function date(value: unknown) {
  const v = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) {
    throw new Error("Invalid date.");
  }
  return v;
}

function changed(n?: number) {
  if (!n) throw new Error("Record unavailable or changed. Refresh before retrying.");
  return { ok: true };
}

function ids(value: unknown) {
  if (!Array.isArray(value) || value.length > 1000) throw new Error("Invalid selection.");
  return [...new Set(value.map(item => text(item)))];
}

// Public payment links show only the payer-facing fields. A submitted reference
// cannot settle a payment, replace another reference or activate a subscription.
export async function publicFinance(db: D1Database, action: string, input: Row) {
  if (action === "getPaymentSettings") return new PhaseFParityRepository(db).getPaymentSettings();
  if (!["getSignupForPay", "submitPaymentClaim"].includes(action)) throw new Error("Unknown payment operation.");
  const id = text(input.requestId);
  if (!/^(?:sr_)?[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) throw new Error("Invalid payment link.");
  if (action === "getSignupForPay") {
    const row = await db.prepare(`SELECT s.firm_name AS firmName,s.plan,'' AS email,s.payment_status AS paymentStatus,
      CASE WHEN p.yearly_inr>0 THEN round(p.yearly_inr*1.18/100) END AS planAmountInr,s.paid_amount_paise AS paidAmountPaise
      FROM signup_requests s LEFT JOIN plans p ON p.id=s.plan WHERE s.id=? AND s.status!='rejected'`).bind(id).first();
    if (!row) throw new Error("Payment link unavailable.");
    return row;
  }
  const utr = text(input.utr, 32).toUpperCase();
  if (!/^[A-Z0-9]{6,32}$/.test(utr)) throw new Error("Invalid payment reference.");
  const result = await db.prepare(`UPDATE OR IGNORE signup_requests SET utr=?
    WHERE id=? AND status!='rejected' AND payment_status='unpaid' AND (utr IS NULL OR utr=?)`).bind(utr,id,utr).run();
  changed(result.meta.changes);
  return true;
}

const categories = "labor material equipment subcontractor";
const updateTables = "purchase_orders expenses invoices ra_bills inventory_transactions";
const financeRoles = ["pm", "project_admin", "project_head", "accountant", "finance", "finance_manager", "billing_engineer", "quantity_surveyor", "consultant_head", "design_head"];

export async function finance(db: D1Database, ctx: SecurityContext, action: string, input: Row) {
  const stmt = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
  const rows = async (sql: string, ...args: unknown[]) => (await stmt(sql,...args).all<Row>()).results;
  const one = async (sql: string, ...args: unknown[]) => {
    const row = await stmt(sql,...args).first<Row>();
    if (!row) throw new Error("Finance record unavailable.");
    return row;
  };
  const write = async (sql: string, ...args: unknown[]) => changed((await stmt(sql,...args).run()).meta.changes);
  const admin = ctx.isAdmin || ["superadmin","orgadmin"].includes(ctx.role);
  const requireApprover = () => {
    if (!admin) throw new TenantSecurityError("Forbidden: Finance approval required.");
  };
  const access = async (project: string) => {
    await assertProjectOwnerOrg(db,ctx,project);
    if (admin) return;
    const member = await stmt("SELECT role FROM project_members WHERE project_id=? AND profile_id=? AND removed_at IS NULL",project,ctx.userId).first<{role:string}>();
    const roles = action === "getProjectPnL" || action === "calculateEarnedValue" ? [...financeRoles, "promoter"] : financeRoles;
    if (!member || !(roles.includes(ctx.role) || roles.includes(member.role))) throw new TenantSecurityError("Forbidden: Finance access required.");
    if (action === "updateRecord" && input.table === "purchase_orders" && ctx.role !== "project_admin" && member.role !== "project_admin") {
      throw new TenantSecurityError("Forbidden: Purchase order approval required.");
    }
  };
  const resolve = async (table: string, id: string) => {
    // The table is an internal literal or a validated updateTables member.
    const r = await one(`SELECT t.project_id FROM ${table} t JOIN projects p ON p.id=t.project_id WHERE t.id=? AND p.org_id=?`,id,ctx.orgId);
    const project = text(r.project_id);
    await access(project);
    return project;
  };
  if (!/^(list|get|calculate)/.test(action)) assertWriteRole(ctx);
  if (["addReceipt", "deleteReceipt", "releaseRaRetention", "approveBudgetChange", "recalcAllRaBillsFromMb", "unlinkMb"].includes(action)) requireApprover();
  const id = crypto.randomUUID();
  const user = ctx.userId;

  if (action === "listOrgInvoices" || action === "listOrgRetainers") {
    const selection = JSON.stringify(ids(input.projectIds));
    const scope = `project_id IN (SELECT p.id FROM projects p WHERE p.org_id=? AND p.id IN (SELECT value FROM json_each(?))
      AND (?=1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.profile_id=? AND m.removed_at IS NULL
        AND (m.role IN (SELECT value FROM json_each(?)) OR ?=1))))`;
    const args = [ctx.orgId, selection, Number(admin),user,JSON.stringify(financeRoles),Number(financeRoles.includes(ctx.role))];
    if (action === "listOrgRetainers") return rows(`SELECT id,project_id AS projectId,title,monthly_amount AS monthlyAmount,status,
      start_date AS startDate,end_date AS endDate,billing_day AS billingDay,created_at AS createdAt FROM retainers WHERE ${scope} ORDER BY created_at DESC`,...args);
    const invoices = await rows(`SELECT id,project_id AS projectId,invoice_number AS no,subtotal AS amount,gst_rate AS gst,tds_rate AS tds,
      CASE WHEN status='void' THEN 'cancelled' WHEN status='paid' THEN 'paid' WHEN overdue=1 THEN 'overdue' ELSE 'sent' END AS status,
      issue_date AS issuedDate,source,period_from AS periodFrom,period_to AS periodTo,retainer_id AS retainerId,phase_id AS phaseId,
      NULL AS razorpayPaymentLinkId,NULL AS razorpayStatus,
      (SELECT json_group_array(json_object('id',l.id,'description',l.description,'qty',l.qty,'unitPrice',l.unit_price,'amount',l.amount))
       FROM invoice_lines l WHERE l.invoice_id=i.id) AS lines FROM invoices i WHERE ${scope} ORDER BY issue_date DESC`,...args);
    return invoices.map(r => ({...r, lines: JSON.parse(String(r.lines))}));
  }

  if (action === "generateHourlyInvoice" || action === "generateRetainerInvoice") {
    const hourly = action === "generateHourlyInvoice";
    const project = hourly ? text(input.projectId) : await resolve("retainers",text(input.retainerId));
    if (hourly) await access(project);
    const from = date(input.periodFrom), to = date(input.periodTo);
    if (from>to) throw new Error("Invalid billing period.");
    const eligible = "project_id=? AND date BETWEEN ? AND ? AND billable=1 AND approval_status='approved' AND billed=0 AND billed_invoice_id IS NULL AND rate>0 AND hours>0";
    const source = hourly ? "hourly" : "retainer";
    const select = hourly
      ? `SELECT round(sum(hours*rate),2) AS charge,NULL AS retainer FROM time_entries WHERE ${eligible}`
      : `SELECT monthly_amount AS charge,id AS retainer FROM retainers WHERE project_id=? AND id=? AND status='active'
          AND (start_date IS NULL OR start_date<=?) AND (end_date IS NULL OR end_date>=?)
          AND NOT EXISTS(SELECT 1 FROM invoices WHERE retainer_id=retainers.id AND status!='void' AND period_from<=? AND period_to>=?)`;
    const args = hourly ? [project,from,to] : [project,input.retainerId,to,from,to,from];
    const statements = [stmt(`INSERT INTO invoices(id,project_id,invoice_number,issue_date,subtotal,gst_rate,gst_amount,tds_rate,tds_amount,total_amount,created_by,source,period_from,period_to,retainer_id)
      SELECT ?,?,?,date('now'),charge,0,0,0,0,charge,?,?,?,?,retainer FROM (${select}) WHERE charge>0`,
      id,project,source.toUpperCase()+"-"+id,user,source,from,to,...args)];
    if (hourly) statements.push(stmt(`UPDATE time_entries SET billed=1,billed_invoice_id=? WHERE ${eligible} AND EXISTS(SELECT 1 FROM invoices WHERE id=?)`,id,project,from,to,id));
    statements.push(stmt(`INSERT INTO invoice_lines(id,invoice_id,description,qty,unit_price,amount)
      SELECT ?,id,?,1,subtotal,subtotal FROM invoices WHERE id=?`,crypto.randomUUID(),source+" "+from+" – "+to,id));
    const result = await db.batch(statements);
    changed(result[0].meta.changes);
    return {id};
  }

  if (["listReceipts","listPaymentTimeline","addReceipt","deleteReceipt"].includes(action)) {
    const old = action === "deleteReceipt" ? await one(`SELECT r.project_id AS projectId,r.target_type AS targetType,r.target_id AS targetId,r.amount
      FROM finance_receipts r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND p.org_id=? AND r.method!='razorpay'`,text(input.receiptId),ctx.orgId) : null;
    const target = old ?? input;
    const project = text(target.projectId), kind = choice(target.targetType,"invoice ra_bill"), key = text(target.targetId);
    const invoice = kind === "invoice";
    const table = invoice ? "invoices" : "ra_bills";
    if (await resolve(table,key) !== project) throw new TenantSecurityError("Forbidden: Receipt project mismatch.");
    if (action === "listReceipts") return rows(`SELECT r.id,r.project_id AS projectId,r.target_type AS targetType,r.target_id AS targetId,
      r.amount,r.method,r.payment_date AS receivedOn,r.reference_number AS reference,NULL AS notes,u.full_name AS receivedByName
      FROM finance_receipts r LEFT JOIN users u ON u.id=r.recorded_by WHERE r.project_id=? AND r.target_type=? AND r.target_id=?
      ORDER BY r.payment_date DESC,r.created_at DESC`,project,kind,key);
    if (action === "listPaymentTimeline") return rows(`SELECT e.id,e.kind,e.description,e.amount,e.method,e.reference,
      e.old_status AS oldStatus,e.new_status AS newStatus,e.created_at AS createdAt,u.full_name AS createdByName
      FROM payment_events e LEFT JOIN users u ON u.id=e.created_by WHERE e.project_id=? AND e.target_type=? AND e.target_id=? ORDER BY e.created_at,e.rowid`,project,kind,key);

    const bucket = invoice ? "payments" : "ra_receipts", fk = invoice ? "invoice_id" : "ra_bill_id";
    const paid = `(SELECT round(coalesce(sum(amount),0),2) FROM ${bucket} WHERE ${fk}=?)`;
    const total = invoice ? "total_amount" : "round(bill_amount*(1-retention_pct/100.0),2)";
    const value = amount(target.amount,true);
    const method = old ? null : choice(input.method,"bank cash upi cheque other");
    const reference = old ? null : optional(input.reference);
    const op = old
      ? stmt(`DELETE FROM ${bucket} WHERE id=? AND ${fk}=? AND method!='razorpay'
          AND EXISTS(SELECT 1 FROM ${table} WHERE project_id=? AND id=? AND ${invoice ? "status!='void'" : "retention_released=0"})`,input.receiptId,key,project,key)
      : stmt(`INSERT INTO ${bucket}(id,${fk},amount,payment_date,method,reference_number,recorded_by)
          SELECT ?,id,?,coalesce(?,date('now')),?,?,? FROM ${table} WHERE project_id=? AND id=?
            AND ${invoice ? "status IN ('unpaid','partially_paid')" : "status='approved' AND retention_released=0"}
            AND round(${paid}+?,2)<=round(${total},2)`,
          id,value,input.receivedOn ? date(input.receivedOn) : null,method,reference,user,project,key,key,value);
    // SQLite changes() gates dependent statements on the previous write in the same D1 batch.
    const event = stmt(`INSERT INTO payment_events(id,project_id,target_type,target_id,kind,description,amount,method,reference,created_by)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1`,crypto.randomUUID(),project,kind,key,old?"status_changed":"payment_received",
      old?"Receipt removed":"Payment received",old?-value:value,method,reference,user);
    const reconcile = invoice
      ? stmt(`UPDATE invoices SET status=CASE WHEN ${paid}>=round(total_amount,2) THEN 'paid' WHEN ${paid}>0 THEN 'partially_paid' ELSE 'unpaid' END
        WHERE project_id=? AND id=? AND changes()=1`,key,key,project,key)
      : stmt(`UPDATE ra_bills SET paid_amount=${paid},status=CASE WHEN ${paid}>=${total} THEN 'paid' ELSE 'approved' END
        WHERE project_id=? AND id=? AND changes()=1`,key,key,project,key);
    const result = await db.batch([op,event,reconcile]);
    changed(result[0].meta.changes);
    return old ? null : {id};
  }

  if (action === "updateRecord" || action === "deleteRecord") {
    const table = choice(input.table,updateTables), key = text(input.id);
    if (action === "updateRecord" && table !== "purchase_orders") requireApprover();
    if (action === "deleteRecord" && ["expenses","inventory_transactions"].includes(table)) requireApprover();
    const project = await resolve(table,key);
    const noPo = "paid_amount=0 AND NOT EXISTS(SELECT 1 FROM po_receipts WHERE po_id=purchase_orders.id)";
    const noRa = "paid_amount=0 AND NOT EXISTS(SELECT 1 FROM ra_receipts WHERE ra_bill_id=ra_bills.id)";
    const noInvoice = "NOT EXISTS(SELECT 1 FROM payments WHERE invoice_id=invoices.id)";
    if (action === "deleteRecord") {
      const permitted: Record<string,string> = {
        purchase_orders: `status IN ('draft','cancelled') AND ${noPo}`,
        invoices: `status IN ('unpaid','draft','void') AND source IS NULL AND phase_id IS NULL AND ${noInvoice}`,
        expenses: "status IN ('recorded','rejected','disputed')",
        ra_bills: `status IN ('submitted','rejected') AND ${noRa} AND NOT EXISTS(SELECT 1 FROM measurement_book WHERE ra_bill_id=ra_bills.id)`,
        inventory_transactions: "po_id IS NULL",
      };
      return write(`DELETE FROM ${table} WHERE id=? AND project_id=? AND ${permitted[table]}`,key,project);
    }
    const status = text(input.status);
    if (table === "expenses") {
      choice(status,"recorded reimbursed approved rejected disputed");
      return write(`UPDATE expenses SET status=? WHERE id=? AND project_id=? AND status!='reimbursed'
        AND (?!='reimbursed' OR status='approved')`,status,key,project,status);
    }
    if (table === "purchase_orders") {
      const next:Record<string,string> = {pending:"draft",approved:"issued",delivered:"fulfilled",cancelled:"cancelled"};
      choice(status,"pending approved delivered cancelled");
      return write(`UPDATE purchase_orders SET status=? WHERE id=? AND project_id=? AND ${noPo}
        AND ((status='draft' AND ? IN ('issued','cancelled')) OR (status='issued' AND ? IN ('draft','fulfilled','cancelled')))`,
        next[status],key,project,next[status],next[status]);
    }
    if (table === "invoices") {
      choice(status,"sent paid overdue cancelled");
      if (status==="cancelled") {
        const results = await db.batch([
          stmt(`UPDATE invoices SET status='void',overdue=0 WHERE id=? AND project_id=? AND status IN ('draft','unpaid') AND ${noInvoice}`,key,project),
          stmt("UPDATE time_entries SET billed=0,billed_invoice_id=NULL WHERE project_id=? AND billed_invoice_id=? AND changes()=1",project,key)
        ]);
        return changed(results[0].meta.changes);
      }
      return write(`UPDATE invoices SET status=?,overdue=? WHERE project_id=? AND id=? AND status IN ('draft','unpaid') AND ${noInvoice}`,
        status==="paid"?"paid":"unpaid",Number(status==="overdue"),project,key);
    }
    if (table === "ra_bills") {
      choice(status,"submitted approved rejected paid");
      return write(`UPDATE ra_bills SET status=?, paid_amount=CASE WHEN ?='paid' THEN round(bill_amount*(1-retention_pct/100.0),2) ELSE paid_amount END
        WHERE id=? AND project_id=? AND ${noRa} AND ((status='submitted' AND ? IN ('approved','rejected'))
          OR (status='rejected' AND ?='submitted') OR (status='approved' AND ?='paid'))`,status,status,key,project,status,status,status);
    }
    throw new Error("Unsupported status change.");
  }

  if (action === "recalcAllRaBillsFromMb") {
    const project = text(input.projectId);
    await access(project);
    // Never overwrite a newer total or a settled bill.
    const aggregate = "SELECT round(sum(amount),2) FROM measurement_book WHERE project_id=ra_bills.project_id AND ra_bill_id=ra_bills.id";
    const candidates = await rows(`SELECT id AS raBillId,bill_amount AS oldAmount,(${aggregate}) AS newAmount
      FROM ra_bills WHERE project_id=? AND status IN ('submitted','approved') AND paid_amount=0
      AND newAmount>0 AND bill_amount!=newAmount`,project);
    if (!candidates.length) return [];
    const results = await db.batch(candidates.map(r => stmt(`UPDATE ra_bills SET bill_amount=? WHERE project_id=? AND id=?
      AND status IN ('submitted','approved') AND paid_amount=0 AND bill_amount=? AND (${aggregate})=?`,r.newAmount,project,r.raBillId,r.oldAmount,r.newAmount)));
    return candidates.filter((_,i) => results[i].meta.changes===1).map(r => ({...r,delta:Number(r.newAmount)-Number(r.oldAmount)}));
  }

  if (["unlinkMb","linkMbToRa","releaseRaRetention","listMbDriftsForRa"].includes(action)) {
    const unlink = action==="unlinkMb";
    const bill = unlink ? text((await one(`SELECT m.ra_bill_id FROM measurement_book m JOIN projects p ON p.id=m.project_id
      WHERE m.id=? AND p.org_id=?`,text(input.mbId),ctx.orgId)).ra_bill_id) : text(input.raBillId);
    const project = await resolve("ra_bills",bill);
    if (action==="releaseRaRetention") {
      return write(`UPDATE ra_bills SET retention_released=1,retention_released_at=datetime('now'),retention_released_by=?,paid_amount=bill_amount
        WHERE id=? AND project_id=? AND status='paid' AND retention_released=0 AND retention_pct>0`,user,bill,project);
    }
    if (action==="listMbDriftsForRa") {
      const log = await rows(`SELECT id,resource_id AS mbId,ts AS changedAt,coalesce(actor_name,'') AS changedBy,message,before,after
        FROM audit_log_v2 WHERE org_id=? AND project_id=? AND resource='measurement_book' AND instr(message,?)>0 ORDER BY ts DESC`,
        ctx.orgId,project,"changed after RA "+bill+" was ");
      return log.map(r => ({...r,before:JSON.parse(String(r.before??"{}")),after:JSON.parse(String(r.after??"{}"))}));
    }
    const selected = unlink ? [text(input.mbId)] : ids(input.mbIds);
    if (!selected.length) throw new Error("Select measurements first.");
    const eligible = "project_id=? AND ra_bill_id IS NULL AND status='verified' AND amount IS NOT NULL AND id IN (SELECT value FROM json_each(?))";
    const scope = "EXISTS(SELECT 1 FROM ra_bills WHERE project_id=? AND id=? AND status IN ('submitted','rejected') AND paid_amount=0)";
    const op = unlink ? stmt(`UPDATE measurement_book SET status='verified',ra_bill_id=NULL
      WHERE id=? AND project_id=? AND ra_bill_id=? AND ${scope}`,input.mbId,project,bill,project,bill)
      : stmt(`UPDATE measurement_book SET status='billed',ra_bill_id=? WHERE ${eligible} AND ${scope}
        AND (SELECT count(*) FROM measurement_book WHERE ${eligible})=?`,bill,project,JSON.stringify(selected),project,bill,project,JSON.stringify(selected),selected.length);
    const results = await db.batch([op,stmt(`UPDATE ra_bills SET bill_amount=coalesce(
      (SELECT round(sum(amount),2) FROM measurement_book WHERE project_id=? AND ra_bill_id=?), bill_amount)
      WHERE project_id=? AND id=? AND changes()>0`,project,bill,project,bill)]);
    return changed(results[0].meta.changes);
  }

  if (action==="approveBudgetChange") {
    if (typeof input.approved!=="boolean") throw new Error("Invalid decision.");
    const key=text(input.id), project=await resolve("budget_changes",key);
    return write(`UPDATE budget_changes SET status=?,approved_by=?,approved_at=datetime('now')
      WHERE id=? AND project_id=? AND status='pending'`,input.approved?"approved":"rejected",user,key,project);
  }
  if (action==="updateWipEntry") {
    const key=text(input.id), project=await resolve("wip_aging",key);
    const patch=input.patch as Row;
    if (!patch || typeof patch!=="object") throw new Error("Invalid WIP entry.");
    const changes: Row = {};
    if (patch.category!=null) changes.category=choice(patch.category,categories);
    if ("description" in patch) changes.description=optional(patch.description);
    if (patch.amount!=null) changes.amount=amount(patch.amount,true);
    if (patch.incurredDate!=null) changes.incurred_date=date(patch.incurredDate);
    if (patch.billedAmount!=null) changes.billed_amount=amount(patch.billedAmount);
    if (patch.status!=null) changes.status=choice(patch.status,"open partially_billed billed write_off");
    if (!Object.keys(changes).length) throw new Error("No WIP changes.");
    return write(`UPDATE wip_aging SET ${Object.keys(changes).map(k=>k+"=?").join(",")}
      WHERE id=? AND project_id=? AND coalesce(?,billed_amount)<=coalesce(?,amount)`,
      ...Object.values(changes),key,project,changes.billed_amount??null,changes.amount??null);
  }

  const project=text(input.projectId);
  await access(project);
  if (action==="listWipAging") return rows(`SELECT *,max(0,cast(julianday(date('now'))-julianday(incurred_date) AS INTEGER)) AS elapsed
    FROM wip_aging WHERE project_id=? ORDER BY elapsed DESC`,project);
  if (action==="listCostForecasts") return rows("SELECT * FROM cost_forecasts WHERE project_id=? ORDER BY forecast_at DESC",project);
  if (action==="listBudgetChanges") return rows("SELECT * FROM budget_changes WHERE project_id=? ORDER BY created_at DESC",project);
  if (action==="createWipEntry") {
    await write(`INSERT INTO wip_aging(id,project_id,category,description,amount,incurred_date,created_by)
      VALUES(?,?,?,?,?,coalesce(?,date('now')),?)`,id,project,choice(input.category,categories),optional(input.description),amount(input.amount,true),input.incurredDate?date(input.incurredDate):null,user);
    return {id};
  }
  if (action==="createBudgetChange") {
    const type=choice(input.changeType,"increase decrease reallocate contingency_use");
    const group=categories+" overhead contingency";
    const category=choice(input.category,group);
    const from=type==="reallocate"?choice(input.fromCategory,group):type==="contingency_use"?"contingency":null;
    if (from===category) throw new Error("Choose a different source.");
    await write(`INSERT INTO budget_changes(id,project_id,change_type,category,amount,from_category,reason,created_by)
      VALUES(?,?,?,?,?,?,?,?)`,id,project,type,category,amount(input.amount,true),from,text(input.reason,2000),user);
    return {id};
  }
  if (action==="upsertCostForecast") {
    const category=choice(input.category,categories+" overhead");
    const original=amount(input.originalBudget??0), revised=amount(input.revisedBudget??original);
    const actual=amount(input.actualToDate??0), committed=amount(input.committed??0), remaining=amount(input.estimatedToComplete??0);
    const values=[original,revised,actual,committed,remaining,Math.round((actual+committed+remaining)*100)/100,optional(input.notes),user];
    // Existing installations may contain multiple historical versions. Update the latest only.
    const latest="SELECT id FROM cost_forecasts WHERE project_id=? AND category=? ORDER BY forecast_at DESC,version DESC,id LIMIT 1";
    await db.batch([
      stmt(`UPDATE cost_forecasts SET original_budget=?,revised_budget=?,actual_to_date=?,committed=?,estimated_to_complete=?,forecast_final=?,
        notes=?,forecast_by=?,forecast_at=datetime('now'),version=version+1 WHERE id=(${latest})`,...values,project,category),
      stmt(`INSERT INTO cost_forecasts(id,project_id,category,original_budget,revised_budget,actual_to_date,committed,estimated_to_complete,
        forecast_final,notes,forecast_by) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(${latest})`,id,project,category,...values,project,category)
    ]);
    return one(latest,project,category);
  }

  if (["calculateEarnedValue", "getProjectPnL", "recomputeProjectFinancials"].includes(action)) {
    // Calculate from one snapshot. Purchase orders already paid count only as
    // actual cost, and the outstanding balance counts only as a commitment.
    const snapshot = `WITH totals AS (
      SELECT p.id AS projectId,p.name AS projectName,coalesce(p.contract_value,0) AS contractValue,
        round(coalesce(p.contract_value,0)*max(0,min(100,coalesce(p.progress,0)))/100.0,2) AS earnedValue,
        (SELECT coalesce(sum(revised_budget),0) FROM cost_forecasts WHERE project_id=p.id) AS plannedValue,
        (SELECT coalesce(sum(total_amount),0) FROM invoices WHERE project_id=p.id AND status NOT IN ('draft','void')) AS billedRevenue,
        (SELECT coalesce(sum(amount),0) FROM expenses WHERE project_id=p.id AND status NOT IN ('rejected','cancelled')) AS expenses,
        (SELECT coalesce(sum(amount),0) FROM expenses WHERE project_id=p.id AND category IN ('material','materials') AND status NOT IN ('rejected','cancelled')) AS materialCost,
        (SELECT coalesce(sum(amount),0) FROM expenses WHERE project_id=p.id AND category='overhead' AND status NOT IN ('rejected','cancelled')) AS overheadCost,
        (SELECT coalesce(sum(amount),0) FROM expenses WHERE project_id=p.id AND category IN ('labor','labour') AND status NOT IN ('rejected','cancelled')) AS laborExpense,
        (SELECT coalesce(sum(hours*rate),0) FROM time_entries WHERE project_id=p.id AND approval_status='approved' AND billable=1) AS laborTime,
        (SELECT coalesce(sum(paid_amount),0) FROM purchase_orders WHERE project_id=p.id AND status!='cancelled') AS paidOrders,
        (SELECT coalesce(sum(paid_amount),0) FROM ra_bills WHERE project_id=p.id AND status IN ('approved','paid')) AS subcontractorCost,
        (SELECT coalesce(sum(max(0,total_amount-coalesce(paid_amount,0))),0) FROM purchase_orders WHERE project_id=p.id AND status IN ('issued','partially_received','fulfilled')) AS committedCost,
        (SELECT coalesce(sum(amount-billed_amount),0) FROM wip_aging WHERE project_id=p.id AND status IN ('open','partially_billed')) AS wipValue
      FROM projects p WHERE p.id=? AND p.org_id=?
    ), costs AS (
      SELECT *,round(expenses+paidOrders+subcontractorCost+laborTime,2) AS actualCost,round(laborExpense+laborTime,2) AS laborCost FROM totals
    ), perf AS (
      SELECT *,round(earnedValue-actualCost,2) AS costVariance,round(earnedValue-plannedValue,2) AS scheduleVariance,
        coalesce(round(1.0*earnedValue/nullif(actualCost,0),2),0) AS cpi,
        coalesce(round(1.0*earnedValue/nullif(plannedValue,0),2),0) AS spi,
        CASE WHEN earnedValue>0 AND actualCost>0 THEN round(1.0*contractValue*actualCost/earnedValue,2) ELSE contractValue END AS eac
      FROM costs
    ), summary AS (
      SELECT *,max(0,round(eac-actualCost,2)) AS etc,round(contractValue-eac,2) AS vac FROM perf
    )`;
    if (action === "recomputeProjectFinancials") {
      const results = await db.batch([
        stmt(`${snapshot} UPDATE projects SET (actual_cost,committed_cost,earned_value,wip_value,cost_to_complete,forecast_final_cost)=
          (SELECT actualCost,committedCost,earnedValue,wipValue,etc,eac FROM summary) WHERE id=? AND org_id=?`,project,ctx.orgId,project,ctx.orgId),
        stmt(`INSERT INTO audit_log_v2 (id,org_id,project_id,actor_id,actor_role,action,resource,resource_id,after,message)
          SELECT ?,org_id,id,?,?,'UPDATE','projects',id,
            json_object('actual_cost',actual_cost,'committed_cost',committed_cost,'earned_value',earned_value,'wip_value',wip_value),
            'Project financials recomputed' FROM projects WHERE id=? AND org_id=?`,id,user,ctx.role,project,ctx.orgId)
      ]);
      return changed(results[0].meta.changes);
    }
    return one(`${snapshot} SELECT projectId,projectName,contractValue,billedRevenue,earnedValue AS recognizedRevenue,
      actualCost,committedCost,laborCost,materialCost,subcontractorCost,overheadCost,round(actualCost+committedCost,2) AS totalCost,
      costVariance AS grossProfit,coalesce(round(100.0*costVariance/nullif(earnedValue,0),2),0) AS grossMarginPct,
      eac AS forecastFinalCost,etc AS costToComplete,vac AS forecastProfit,
      coalesce(round(100.0*vac/nullif(contractValue,0),2),0) AS forecastMarginPct,
      plannedValue,earnedValue,costVariance,scheduleVariance,cpi,spi,eac,etc,vac FROM summary`,project,ctx.orgId);
  }
  throw new Error("Unknown finance operation.");
}
