import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { cloudflareApi } from "@/lib/api/cloudflareClient";
import { RaBillsTab } from "@/features/project/tabs/RaBillsTab";

vi.mock("@/auth", () => ({ useCan: () => true, useOrgSwitcher: () => ({ activeOrg: { orgId: "o" } }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
  vi.spyOn(cloudflareApi, "listRaBills").mockResolvedValue({ ok: true, data: { raBills: [] } });
  return vi.spyOn(cloudflareApi, "listUnlinkedMb");
}

it("distinguishes a failed read from an empty measurement book", async () => {
  setup().mockResolvedValue({ ok: false, error: "Measurements unavailable" });
  render(<RaBillsTab projectId="p" />);
  expect(await screen.findByText("Measurements unavailable")).toBeTruthy();
  expect(screen.queryByText(/No verified/)).toBeNull();
});

it("sends selected measurements and retains the form after a conflict", async () => {
  setup().mockResolvedValue({ ok: true, data: { entries: [
    { id: "m", mb_no: "M1", description: "Roof", qty: 1, amount: 123.45, status: "verified" },
  ] } });
  const create = vi.spyOn(cloudflareApi, "createRaBill").mockResolvedValue({ ok: false, error: "Selection changed" });
  render(<RaBillsTab projectId="p" />);
  fireEvent.click(await screen.findByRole("checkbox"));
  const billNo = screen.getByPlaceholderText("RA-1") as HTMLInputElement;
  fireEvent.change(billNo, { target: { value: "RA-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await screen.findAllByText("Selection changed");
  expect(create).toHaveBeenCalledWith("p", expect.objectContaining({ mbIds: ["m"], billAmount: 123.45 }));
  expect(billNo.value).toBe("RA-2");
});
