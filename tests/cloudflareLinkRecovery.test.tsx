import { StrictMode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cloudflareAuth } from "@/lib/api/cloudflareClient";
import { ResetPasswordView } from "@/features/auth/ResetPasswordView";
import { LoginScreenV3 } from "@/features/auth/LoginScreenV3";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({
  useAuth: () => ({ refresh, session: null, status: "signed-out" }),
  writeStoredLoginLane: vi.fn(),
}));
vi.mock("@/i18n/I18nProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));

function CurrentPath() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}

const request = vi.fn();
beforeEach(() => {
  vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("redeems a magic token once in StrictMode and removes it from the URL", async () => {
  request.mockResolvedValue(Response.json({ ok: true, token: "session" }));
  refresh.mockResolvedValue({});
  render(<StrictMode><MemoryRouter initialEntries={["/login?magic_token=a%2Bb"]}>
    <LoginScreenV3 /><CurrentPath />
  </MemoryRouter></StrictMode>);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/verify-magic-link$/),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ token: "a+b" }) }));
  expect(cloudflareAuth.getToken()).toBe("session");
  expect(screen.getByText("/login")).toBeInTheDocument();
});

it("does not store a session on an expired magic link", async () => {
  request.mockResolvedValue(Response.json({ ok: false, error: "expired" }, { status: 401 }));
  expect(await cloudflareAuth.verifyMagicLink("used")).toEqual({ ok: false, error: "expired" });
  expect(cloudflareAuth.getToken()).toBeNull();
});

it("submits the reset token with the new password and returns to login", async () => {
  request.mockResolvedValue(Response.json({ ok: true }));
  render(<MemoryRouter initialEntries={["/auth/reset?token=reset"]}>
    <ResetPasswordView /><CurrentPath />
  </MemoryRouter>);
  for (const input of await screen.findAllByPlaceholderText("••••••••")) {
    fireEvent.change(input, { target: { value: "changed password" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Set new password" }));
  const login = await screen.findByRole("button", { name: "Sign in" });
  expect(request).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/reset-password$/),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ token: "reset", newPassword: "changed password" }) }));
  expect(cloudflareAuth.getToken()).toBeNull();
  expect(screen.getByText("/auth/reset")).toBeInTheDocument();
  fireEvent.click(login);
  expect(screen.getByText("/login")).toBeInTheDocument();
});
