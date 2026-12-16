// SiteTrack Pro — superadmin signup-queue queries. Reads the signup_requests
// table directly (RLS = superadmin); approve/reject go through the
// review_signup_request Edge Function (creates org + invite on approve).

import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type SAResult<T> = { ok: true; data: T } | { ok: false; error: string };
export type SignupStatus = "pending" | "approved" | "rejected";
export interface SignupRequestRow {
  id: string;
  firmName: string;
  contactName: string;
  email: string;
  phone: string | null;
  plan: string;
  message: string | null;
  status: SignupStatus;
  reviewNotes: string | null;
  reviewedAt: string | null;
  createdOrgId: string | null;
  assignedStaffId: string | null;
  paymentStatus: "unpaid" | "paid" | "waived";
  paymentRef: string | null;
  paidAt: string | null;
  paidBy: string | null;
  createdAt: string;
}

const asStatus = (v: unknown): SignupStatus => (["pending", "approved", "rejected"].includes(v as string) ? (v as SignupStatus) : "pending");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listSignupRequests(client: any, status?: SignupStatus): Promise<SAResult<SignupRequestRow[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listPlatformSignupRequests(status);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load signup requests." };
      return {
        ok: true,
        data: (res.data?.requests ?? []).map((raw) => {
          const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          const payStatus = String(r.paymentStatus ?? r.payment_status ?? "unpaid");
          const rawPhone = r.phone;
          const rawMessage = r.message;
          const rawNotes = r.reviewNotes ?? r.review_notes;
          const rawReviewedAt = r.reviewedAt ?? r.reviewed_at;
          const rawCreatedOrgId = r.createdOrgId ?? r.created_org_id;
          const rawAssignedStaffId = r.assignedStaffId ?? r.assigned_staff_id;
          const rawPaymentRef = r.paymentRef ?? r.payment_ref;
          const rawPaidAt = r.paidAt ?? r.paid_at;
          const rawPaidBy = r.paidBy ?? r.paid_by;
          return {
            id: String(r.id ?? ""),
            firmName: String(r.firmName ?? r.firm_name ?? ""),
            contactName: String(r.contactName ?? r.contact_name ?? ""),
            email: String(r.email ?? ""),
            phone: rawPhone == null ? null : String(rawPhone),
            plan: String(r.plan ?? "basic"),
            message: rawMessage == null ? null : String(rawMessage),
            status: asStatus(r.status),
            reviewNotes: rawNotes == null ? null : String(rawNotes),
            reviewedAt: rawReviewedAt == null ? null : String(rawReviewedAt),
            createdOrgId: rawCreatedOrgId == null ? null : String(rawCreatedOrgId),
            assignedStaffId: rawAssignedStaffId == null ? null : String(rawAssignedStaffId),
            paymentStatus: (["unpaid", "paid", "waived"].includes(payStatus) ? payStatus : "unpaid") as "unpaid" | "paid" | "waived",
            paymentRef: rawPaymentRef == null ? null : String(rawPaymentRef),
            paidAt: rawPaidAt == null ? null : String(rawPaidAt),
            paidBy: rawPaidBy == null ? null : String(rawPaidBy),
            createdAt: String(r.createdAt ?? r.created_at ?? ""),
          };
        }),
      };
    }
    let q = client.from("signup_requests").select("id, firm_name, contact_name, email, phone, plan, message, status, review_notes, reviewed_at, created_org_id, assigned_staff_id, payment_status, payment_ref, paid_at, paid_by, created_at").order("created_at", { ascending: false });
    if (status) q = q.eq("status", status);
    // Scale guard: never pull an unbounded set into the admin table (mig 107 audit).
    q = q.limit(300);
    const { data, error } = await q;
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id), firmName: String(r.firm_name ?? ""), contactName: String(r.contact_name ?? ""),
      email: String(r.email ?? ""), phone: r.phone == null ? null : String(r.phone), plan: String(r.plan ?? "basic"),
      message: r.message == null ? null : String(r.message), status: asStatus(r.status),
      reviewNotes: r.review_notes == null ? null : String(r.review_notes),
      reviewedAt: r.reviewed_at == null ? null : String(r.reviewed_at),
      createdOrgId: r.created_org_id == null ? null : String(r.created_org_id),
      assignedStaffId: r.assigned_staff_id == null ? null : String(r.assigned_staff_id),
      paymentStatus: (["unpaid", "paid", "waived"].includes(String(r.payment_status)) ? String(r.payment_status) : "unpaid") as "unpaid" | "paid" | "waived",
      paymentRef: r.payment_ref == null ? null : String(r.payment_ref),
      paidAt: r.paid_at == null ? null : String(r.paid_at),
      paidBy: r.paid_by == null ? null : String(r.paid_by),
      createdAt: String(r.created_at ?? ""),
    })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function pendingSignupCount(client: any): Promise<number> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listPlatformSignupRequests("pending");
      if (!res.ok) return 0;
      return (res.data?.requests ?? []).length;
    }
    const { data, error } = await client.rpc("pending_signup_count");
    if (error) return 0;
    return Number(data) || 0;
  } catch { return 0; }
}

export interface ReviewResult { ok: true; orgId?: string; emailSent?: boolean; existingUser?: boolean }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function reviewSignupRequest(client: any, requestId: string, action: "approve" | "reject", notes?: string): Promise<SAResult<ReviewResult>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.reviewPlatformSignupRequest(requestId, action);
      if (!res.ok) return { ok: false, error: res.error || "Review failed." };
      return { ok: true, data: { ok: true } };
    }
    const { data, error } = await client.functions.invoke("review_signup_request", { body: { requestId, action, notes } });
    if (error) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const body = await (error as any).context?.json?.();
        if (body?.message || body?.detail || body?.error) return { ok: false, error: String(body.message ?? body.detail ?? body.error) };
      } catch { /* fall through */ }
      return { ok: false, error: error.message || "Review failed." };
    }
    if (data?.ok) return { ok: true, data: { ok: true, orgId: data.orgId, emailSent: data.emailSent, existingUser: data.existingUser } };
    return { ok: false, error: data?.message || data?.detail || data?.error || "Review failed." };
} catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner confirms (manual) payment for a paid-plan signup. RPC mark_signup_paid (mig 104/111). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function markSignupPaid(client: any, requestId: string, status: "unpaid" | "paid" | "waived", ref?: string): Promise<SAResult<true>> {
  if (!client) return { ok: false, error: "Cloudflare migration pending for markSignupPaid" };
  try {
    const { error } = await client.rpc("mark_signup_paid", { p_request: requestId, p_ref: ref ?? null, p_status: status });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
