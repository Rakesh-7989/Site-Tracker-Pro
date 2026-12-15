import { describe, expect, it } from "vitest";
import { toAppAuthSession } from "@/lib/api/cloudflareClient";

describe("cloudflareClient toAppAuthSession", () => {
  it("maps D1 /api/auth/me payload into canonical AuthSession", () => {
    const session = toAppAuthSession(
      {
        id: "usr_1",
        email: "founder@sitetrackpro.in",
        full_name: "Rakesh Boyapati",
        is_platform_admin: 0,
      },
      [
        {
          id: "org_1",
          slug: "rakesh-infra",
          name: "Rakesh Infra",
          plan: "pro",
          role: "admin",
          is_admin: 1,
        },
        {
          id: "org_2",
          slug: "site-ops",
          name: "Site Ops",
          plan: "basic",
          role: "engineer",
          is_admin: 0,
        },
      ],
      "org_2",
    );

    expect(session.user.id).toBe("usr_1");
    expect(session.user.name).toBe("Rakesh Boyapati");
    expect(session.user.identityRole).toBe("pm");
    expect(session.user.isStaff).toBe(false);
    expect(session.activeOrgId).toBe("org_2");
    expect(session.orgs).toHaveLength(2);
    expect(session.orgs[0]?.isAdmin).toBe(true);
    expect(session.orgs[1]?.isAdmin).toBe(false);
  });

  it("assigns superadmin and falls back to first org when preferredOrgId is absent", () => {
    const session = toAppAuthSession(
      {
        id: "usr_admin",
        email: "admin@sitetrackpro.in",
        fullName: "Platform Admin",
        is_platform_admin: 1,
        staff_tier: "owner",
      },
      [
        {
          id: "org_a",
          slug: "alpha",
          name: "Alpha",
          plan: "enterprise",
          role: "admin",
          is_admin: true,
        },
      ],
      "nonexistent_org",
    );

    expect(session.user.identityRole).toBe("superadmin");
    expect(session.user.isStaff).toBe(true);
    expect(session.user.staffTier).toBe("owner");
    expect(session.activeOrgId).toBe("org_a");
  });

  it("respects limited staff access and D1 capability revocations", () => {
    const session = toAppAuthSession(
      { id: "u", email: "u@example.com", is_platform_admin: 1, staff_areas: ["upgrades"] },
      [], null, { capabilityOverrides: [{ role: "pm", capability: "project:archive", mode: "revoke" }] },
    );
    expect(session.user.staffTier).toBe("member");
    expect(session.user.staffAreas).toEqual(["upgrades"]);
    expect(session.capabilityOverrides?.[0].mode).toBe("revoke");
  });

  it("maps segment, projectMemberships, and capabilityOverrides when provided", () => {
    const session = toAppAuthSession(
      {
        id: "usr_2",
        email: "pm@sitetrackpro.in",
        full_name: "Site PM",
        is_platform_admin: 0,
      },
      [
        {
          id: "org_1",
          slug: "arch-studio",
          name: "Arch Studio",
          plan: "pro",
          role: "pm",
          is_admin: 0,
          segment: "architecture",
        },
        {
          id: "org_2",
          slug: "legacy-org",
          name: "Legacy Org",
          plan: "basic",
          role: "pm",
          is_admin: 0,
          segment: "unknown_segment",
        },
      ],
      "org_1",
      {
        projectMemberships: [
          { project_id: "proj_1", role: "site_engineer" },
          { projectId: "proj_2", role: "architect" },
        ],
        capabilityOverrides: [
          { org_id: "org_1", capability: "dpr:approve", granted: 1 },
          { orgId: "org_1", capability: "project:archive", granted: false },
          { org_id: "org_1", capability: "not_a_real_cap", granted: true },
        ],
      },
    );

    expect(session.orgs[0]?.segment).toBe("architecture");
    expect(session.orgs[1]?.segment).toBeNull();
    expect(session.projectMemberships).toHaveLength(2);
    expect(session.projectMemberships[0]).toMatchObject({
      projectId: "proj_1",
      role: "site_engineer",
    });
    expect(session.projectMemberships[1]).toMatchObject({
      projectId: "proj_2",
      role: "architect",
    });
    expect(session.capabilityOverrides).toEqual([
      {
        role: "pm",
        capability: "dpr:approve",
        mode: "grant",
        orgId: "org_1",
      },
      {
        role: "pm",
        capability: "project:archive",
        mode: "revoke",
        orgId: "org_1",
      },
    ]);
  });
});
