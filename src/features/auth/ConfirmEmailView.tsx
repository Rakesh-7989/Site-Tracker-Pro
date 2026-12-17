// SiteTrack Pro — Confirm workspace via email link.
//
// After registration, the user receives an email with a confirmation link.
// Clicking it hits GET /api/auth/confirm-email/:token, which activates the
// organization and redirects to the dashboard.

import { useEffect, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { Card, Spinner } from "@/components/ui/atoms";
import { Link } from "react-router-dom";
import { Icon } from "@/components/ui/atoms";

export function ConfirmEmailView(): JSX.Element {
  const [params] = useSearchParams();
  const [token] = useState(params.get("token") ?? "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (!token) {
      setError("Invalid confirmation link");
      setLoading(false);
      return;
    }
    (async () => {
      try {
        const baseUrl =
          import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, "") ||
          "https://sitetrackpro.in";
        const res = await fetch(
          `${baseUrl}/api/auth/confirm-email/${encodeURIComponent(token)}`,
          { method: "GET" }
        );
        const data = await res.json();
        if (!res.ok || !data.ok) {
          setError(data?.error || "Invalid or expired confirmation token");
          setLoading(false);
          return;
        }
        setConfirmed(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to confirm workspace");
        setLoading(false);
      }
    })();
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen bg-panel grid place-items-center">
        <Spinner size={24} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-panel grid place-items-center p-4">
        <Card className="max-w-md p-6 text-center">
          <div className="w-14 h-14 rounded-2xl bg-error-tint text-error grid place-items-center mx-auto mb-3">
            <Icon name="alert" size={28} />
          </div>
          <h1 className="font-display text-xl font-bold">Confirm Workspace</h1>
          <p className="text-sm text-fg-secondary">{error}</p>
          <Link to="/login" className="inline-block mt-5 px-6 py-2.5 bg-accent text-white font-bold rounded-xl text-sm hover:bg-accent-2">
            Go to sign in
          </Link>
        </Card>
      </div>
    );
  }

  if (confirmed) {
    navigate("/dashboard", { replace: true });
    return <></>;
  }

  return <></>;
}
