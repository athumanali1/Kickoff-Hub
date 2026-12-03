import { afterEach, expect, it, vi } from "vitest";
import {
  deleteAdminViewerChatMessage,
  extractViewerTokenFromInviteLink,
  loadAccountTournaments,
  loadJoinedViewerTournaments,
  loadShare,
  loadViewerTournamentRegistration,
  postAdminChatMessage,
  resetShareRegistration,
  reviewShareRegistration,
  setShareChatLocked,
  setShareRegistrationOpen,
  submitViewerTournamentRegistration,
} from "./SharedTournamentApi";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("extracts a viewer token from an invite link", () => {
  expect(
    extractViewerTokenFromInviteLink(
      "https://kickoff.example/?view=share-token",
      "https://kickoff.example",
    ),
  ).toBe("share-token");
  expect(
    extractViewerTokenFromInviteLink(
      "/?view=share-token",
      "https://kickoff.example",
    ),
  ).toBe("share-token");
  expect(
    extractViewerTokenFromInviteLink(
      "https://kickoff.example/tournament",
      "https://kickoff.example",
    ),
  ).toBeNull();
  expect(
    extractViewerTokenFromInviteLink(
      "javascript:alert(1)?view=share-token",
      "https://kickoff.example",
    ),
  ).toBeNull();
});

it("loads account tournaments without using a cached response", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ tournaments: [] })));
  vi.stubGlobal("fetch", fetchMock);

  await loadAccountTournaments();

  expect(fetchMock).toHaveBeenCalledWith("/api/tournaments", { cache: "no-store" });
});

it("loads the viewer's joined tournaments without using a cached response", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ tournaments: [] })));
  vi.stubGlobal("fetch", fetchMock);

  await loadJoinedViewerTournaments();

  expect(fetchMock).toHaveBeenCalledWith("/api/viewer/participations", {
    cache: "no-store",
  });
});

it("sends admin credentials when removing a viewer chat message", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
  vi.stubGlobal("fetch", fetchMock);

  await deleteAdminViewerChatMessage(
    { viewToken: "view-token", ownerToken: "owner-token" },
    "message-id",
  );

  expect(fetchMock).toHaveBeenCalledWith(
    "/api/shares/view-token/chat/message-id",
    {
      cache: "no-store",
      method: "DELETE",
      headers: { Authorization: "Bearer owner-token" },
    },
  );
});

it("sends admin credentials for chat messages and lock changes", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
  vi.stubGlobal("fetch", fetchMock);
  const credentials = { viewToken: "view-token", ownerToken: "owner-token" };

  await postAdminChatMessage(credentials, "Tournament update");
  await setShareChatLocked(credentials, true);

  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    "/api/shares/view-token/admin-chat",
    {
      cache: "no-store",
      method: "POST",
      headers: {
        Authorization: "Bearer owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "Tournament update" }),
    },
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "/api/shares/view-token/chat-settings",
    {
      cache: "no-store",
      method: "PUT",
      headers: {
        Authorization: "Bearer owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ locked: true }),
    },
  );
});

it("uses the team registration endpoints for viewers and admins", async () => {
  const registration = {
    id: "registration-id",
    username: "PlayerOne",
    teamName: "Rovers",
    status: "pending" as const,
    submittedAt: "2025-01-01T00:00:00.000Z",
  };
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ registration, registrationOpen: true })),
  );
  vi.stubGlobal("fetch", fetchMock);
  const credentials = { viewToken: "view-token", ownerToken: "owner-token" };

  await loadViewerTournamentRegistration(credentials.viewToken);
  await submitViewerTournamentRegistration(credentials.viewToken, {
    teamName: "Rovers",
  });
  await setShareRegistrationOpen(credentials, false);
  await reviewShareRegistration(credentials, registration.id, "approve");
  await resetShareRegistration(credentials, registration.id);

  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    "/api/shares/view-token/registration",
    { cache: "no-store" },
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "/api/shares/view-token/registrations",
    {
      cache: "no-store",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teamName: "Rovers" }),
    },
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    "/api/shares/view-token/registration-settings",
    {
      cache: "no-store",
      method: "PUT",
      headers: {
        Authorization: "Bearer owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ open: false }),
    },
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    4,
    "/api/shares/view-token/registrations/registration-id/decision",
    {
      cache: "no-store",
      method: "POST",
      headers: {
        Authorization: "Bearer owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decision: "approve" }),
    },
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    5,
    "/api/shares/view-token/registrations/registration-id",
    {
      cache: "no-store",
      method: "DELETE",
      headers: { Authorization: "Bearer owner-token" },
    },
  );
});

it("explains when Kickoff Hub cannot be reached", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );

  await expect(loadAccountTournaments()).rejects.toThrow(
    "Can't reach Kickoff Hub right now. Check your connection or try again shortly.",
  );
});

it("explains when the server returns an unexpected error page", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Bad Gateway", { status: 502 })));

  await expect(loadAccountTournaments()).rejects.toThrow(
    "Kickoff Hub is having trouble right now. Please try again shortly.",
  );
});

it("keeps the specific message for an invalid viewer link", async () => {
  const message = "This viewer link is invalid or has been revoked.";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify({ error: message }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );

  await expect(loadShare("missing-token")).rejects.toThrow(message);
});
