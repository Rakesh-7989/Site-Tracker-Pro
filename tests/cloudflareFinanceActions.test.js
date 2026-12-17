// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finance, publicFinance } from "../workers/api/src/actions/finance";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const ctx = { orgId: "org", userId: "pm", role: "pm", isAdmin: false };

describe.skipIf(!sqlite)("Cloudflare finance with D1 migrations", () => {
  let db;
  const adapter = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: () => stmt.get(...args),
        all: () => ({ results: stmt.all(...args) }),
        run: () => ({ meta: stmt.run(...args) }),
      }) };
    },
    batch(statements) {
      db.exec("BEGIN");
      try {
        const result = statements.map(s => s.run());
        db.exec("COMMIT");
        return result;
      } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
  const admin = { ...ctx, role: "orgadmin", isAdmin: true };
  const run = (action, input) => finance(adapter, admin, action, input);
  const projectId = "p";
  beforeEach(() => {
    db = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
      db.exec(readFileSync(dir + "/" + file, "utf8"));
    }
    db.exec(`
      INSERT INTO organizations (id,slug,name,org_type) VALUES ('org','org','Org','builder');
      INSERT INTO projects (id,org_id,name,type,contract_value,progress) VALUES ('p','org','First','construction',1000,50),('other','org','Second','construction',0,0);
      INSERT INTO users (id,email,full_name) VALUES ('pm','pm@example.com','Project Manager');
      INSERT INTO project_members (project_id,profile_id,role) VALUES ('p','pm','pm');
      INSERT INTO ra_bills(id,project_id,no,bill_amount,retention_pct) VALUES('ra','p','RA-1',100,5);
      INSERT INTO measurement_book (id,project_id,mb_no,description,qty,amount,status) VALUES
        ('m','p','A','Floor',1,150,'verified'), ('m2','p','B','Roof',1,50,'verified'),
        ('n','other','C','Other',2,30,'verified');
    `);
  });
  afterEach(() => db.close());

  it("generates one invoice per billable selection and protects overlapping retainer invoices", async () => {
    db.exec(`INSERT INTO time_entries(id,project_id,profile_id,date,activity,hours,rate,approval_status)
      VALUES ('t','p','pm','2026-01-01','Drafting',2,25,'approved'), ('u','p','pm','2026-01-01','Drafting',3,25,'pending');
      INSERT INTO retainers(id,project_id,title,monthly_amount,start_date) VALUES ('r','p','Retainer',20,'2026-01-01');`);
    const period = { projectId, periodFrom:"2026-01-01", periodTo:"2026-01-31" };
    const hourly = await run("generateHourlyInvoice", period);
    await expect(run("generateHourlyInvoice", period)).rejects.toThrow();
    await run("generateRetainerInvoice", { ...period, retainerId:"r" });
    await expect(run("generateRetainerInvoice", { ...period, retainerId:"r", periodFrom:"2026-01-12" })).rejects.toThrow();
    const invoices = await run("listOrgInvoices", { projectIds: ["p","other"] });
    expect(invoices).toHaveLength(2);
    expect(invoices.find(x => x.id===hourly.id).lines[0].amount).toBe(50);
    expect(await run("listOrgRetainers", { projectIds: ["p"] })).toHaveLength(1);
    const target = { projectId, targetType:"invoice", targetId:hourly.id };
    const { id } = await run("addReceipt", { ...target, method:"bank", amount:25 });
    expect(await run("listReceipts",target)).toMatchObject([{amount:25}]);
    await expect(run("addReceipt", { ...target, method:"bank", amount:26 })).rejects.toThrow();
    await run("deleteReceipt",{receiptId:id});
    expect(await run("listPaymentTimeline",target)).toHaveLength(2);
    expect(db.prepare("SELECT status FROM invoices WHERE id=?").get(hourly.id).status).toBe("unpaid");
    await run("updateRecord",{table:"invoices",id:hourly.id,status:"cancelled"});
    expect(db.prepare("SELECT billed FROM time_entries WHERE id='t'").get().billed).toBe(0);
  });

  it("binds verified selections to one project and releases retention once after settlement", async () => {
    const raBillId = "ra";
    await expect(run("linkMbToRa",{raBillId,mbIds:["m","n"]})).rejects.toThrow();
    expect(db.prepare("SELECT count(*) n FROM measurement_book WHERE ra_bill_id IS NOT NULL").get().n).toBe(0);
    await run("linkMbToRa",{raBillId,mbIds:["m","m2"]});
    expect(db.prepare("SELECT bill_amount FROM ra_bills").get().bill_amount).toBe(200);
    await run("unlinkMb",{mbId:"m2"});
    db.exec("UPDATE measurement_book SET amount=100 WHERE id='m'");
    expect(await run("recalcAllRaBillsFromMb",{projectId})).toMatchObject([{newAmount:100}]);
    await run("updateRecord",{table:"ra_bills", id:raBillId, status:"approved"});
    await expect(run("releaseRaRetention",{raBillId})).rejects.toThrow();
    const target = {projectId,targetType:"ra_bill",targetId:raBillId};
    await expect(finance(adapter, ctx, "addReceipt", { ...target, method: "cash", amount: 95 })).rejects.toThrow();
    await run("addReceipt",{...target,method:"cash",amount:95});
    await expect(finance(adapter, ctx, "releaseRaRetention", { raBillId })).rejects.toThrow();
    await run("releaseRaRetention",{raBillId});
    await expect(run("releaseRaRetention",{raBillId})).rejects.toThrow();
    expect(db.prepare("SELECT paid_amount FROM ra_bills").get().paid_amount).toBe(100);
    expect(await run("listMbDriftsForRa",{raBillId})).toEqual([]);
    await expect(run("deleteRecord",{table:"ra_bills",id:raBillId})).rejects.toThrow();
  });

  it("calculates and saves project totals and guards project access", async () => {
    await expect(finance(adapter,ctx,"getProjectPnL",{projectId:"other"})).rejects.toThrow();
    await expect(finance(adapter,{...ctx,orgId:"foreign",isAdmin:true},"getProjectPnL",{projectId})).rejects.toThrow();
    const {id} = await run("createWipEntry",{projectId,category:"labor",amount:50});
    await run("updateWipEntry",{id,patch:{billedAmount:15}});
    await expect(run("updateWipEntry",{id,patch:{billedAmount:80}})).rejects.toThrow();
    expect(await run("listWipAging",{projectId})).toMatchObject([{amount:50,billed_amount:15}]);
    await run("upsertCostForecast",{projectId,category:"labor",originalBudget:200});
    await run("upsertCostForecast",{projectId,category:"labor",originalBudget:250,actualToDate:100});
    expect(await run("listCostForecasts",{projectId})).toMatchObject([{forecast_final:100,revised_budget:250}]);
    const change = await run("createBudgetChange",{projectId,changeType:"increase",category:"labor",amount:40,reason:"Site"});
    await run("approveBudgetChange",{id:change.id,approved:true});
    expect(await run("listBudgetChanges",{projectId})).toMatchObject([{status:"approved"}]);
    db.exec("INSERT INTO expenses(id,project_id,category,description,amount) VALUES ('e','p','material','Cement',200)");
    expect(await run("getProjectPnL",{projectId})).toMatchObject({projectName:"First",actualCost:200,earnedValue:500,cpi:2.5});
    expect(await run("calculateEarnedValue",{projectId})).toMatchObject({plannedValue:250,spi:2});
    await run("recomputeProjectFinancials",{projectId});
    expect(db.prepare("SELECT actual_cost,earned_value,wip_value FROM projects WHERE id='p'").get()).toMatchObject({actual_cost:200,earned_value:500,wip_value:35});
  });

  it("accepts an sr_ signup link without exposing email or settling a claim", async () => {
    const requestId = "sr_" + crypto.randomUUID();
    db.prepare("INSERT INTO signup_requests(id,firm_name,contact_name,email) VALUES (?,'Org','Member','m@example.com')").run(requestId);
    db.exec("INSERT INTO plans(id,name,yearly_inr) VALUES ('basic','Basic',100000)");
    expect(await publicFinance(adapter,"getSignupForPay",{requestId})).toMatchObject({email:"",planAmountInr:1180});
    await publicFinance(adapter,"submitPaymentClaim",{requestId,utr:"ABC1234567"});
    await expect(publicFinance(adapter,"submitPaymentClaim",{requestId,utr:"DEF1234567"})).rejects.toThrow();
    expect(db.prepare("SELECT payment_status FROM signup_requests").get().payment_status).toBe("unpaid");
  });
});
