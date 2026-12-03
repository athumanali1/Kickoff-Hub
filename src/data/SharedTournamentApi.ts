import type { Tournament } from "../domain/tournament";

export interface ShareCredentials {
  viewToken: string;
  ownerToken: string;
}

export interface ViewerAccount {
  username: string;
  avatarUrl?: string;
}

export interface ViewerEntry {
  id: string;
  tournamentId: string;
  kind: "comment" | "reaction";
  name: string;
  content: string;
  createdAt: string;
  avatarUrl?: string;
}

export interface ViewerChatMessage {
  id: string;
  name: string;
  content: string;
  createdAt: string;
  editedAt?: string;
  imageUrl?: string;
  avatarUrl?: string;
  isAdmin?: boolean;
}

export interface SharedTournamentSnapshot {
  tournament: Tournament;
  registrationOpen: boolean;
  entries: ViewerEntry[];
  chatMessages: ViewerChatMessage[];
  chatLocked: boolean;
  revoked?: boolean;
}

export interface TournamentRegistration {
  id: string;
  username: string;
  teamName: string;
  gamerName?: string;
  platform?: string;
  status: "pending" | "approved" | "rejected";
  submittedAt: string;
  reviewedAt?: string;
  teamId?: string;
}

export interface ViewerTournamentRegistration {
  registrationOpen: boolean;
  registration: TournamentRegistration | null;
}

export interface LinkedTournamentDetails {
  tournament: Tournament;
  myTeamIds: string[];
}

export interface JoinedViewerTournament {
  viewToken: string;
  tournament: Tournament;
}

export const SHARE_CREDENTIALS_STORAGE_KEY = "kickoff-hub:share-credentials:v1";
export const ACCOUNT_SESSION_CHANNEL = "kickoff-hub:account-session";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", ...init });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new TypeError(
        "Can't reach Kickoff Hub right now. Check your connection or try again shortly.",
        { cause: error },
      );
    }
    throw error;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    if (response.status >= 500) {
      throw new Error(
        "Kickoff Hub is having trouble right now. Please try again shortly.",
        { cause: error },
      );
    }
    throw new Error("The shared tournament service returned an invalid response.");
  }
  const message =
    payload !== null &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof payload.error === "string"
      ? payload.error
      : undefined;
  if (!response.ok) {
    if (response.status >= 500) {
      const detail =
        message && message !== "The shared tournament service failed."
          ? ` ${message}`
          : "";
      throw new Error(
        `Kickoff Hub is having trouble right now.${detail} Please try again shortly.`,
      );
    }
    throw new Error(message ?? "The shared tournament request failed.");
  }
  return payload as T;
}

export async function createShare(tournament: Tournament): Promise<ShareCredentials> {
  return requestJson<ShareCredentials>("/api/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tournament }),
  });
}

export async function loadShare(viewToken: string): Promise<SharedTournamentSnapshot> {
  return requestJson<SharedTournamentSnapshot>(
    `/api/shares/${encodeURIComponent(viewToken)}`,
  );
}

export function extractViewerTokenFromInviteLink(
  inviteLink: string,
  baseUrl: string,
): string | null {
  try {
    const url = new URL(inviteLink.trim(), baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.searchParams.get("view")?.trim() || null;
  } catch {
    return null;
  }
}

export async function getViewerShareJoinStatus(viewToken: string): Promise<boolean> {
  const response = await requestJson<{ joined: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/join`,
  );
  return response.joined;
}

export async function joinViewerShare(viewToken: string): Promise<void> {
  await requestJson<{ joined: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/join`,
    { method: "POST" },
  );
}

export async function loadViewerTournamentRegistration(
  viewToken: string,
): Promise<ViewerTournamentRegistration> {
  return requestJson<ViewerTournamentRegistration>(
    `/api/shares/${encodeURIComponent(viewToken)}/registration`,
  );
}

export async function submitViewerTournamentRegistration(
  viewToken: string,
  team: { teamName: string; gamerName?: string; platform?: string },
): Promise<TournamentRegistration> {
  const response = await requestJson<{ registration: TournamentRegistration }>(
    `/api/shares/${encodeURIComponent(viewToken)}/registrations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(team),
    },
  );
  return response.registration;
}

export async function leaveViewerShare(viewToken: string): Promise<void> {
  await requestJson<{ joined: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/join`,
    { method: "DELETE" },
  );
}

export async function loadShareRegistrations(
  credentials: ShareCredentials,
): Promise<{ registrationOpen: boolean; registrations: TournamentRegistration[] }> {
  return requestJson<{ registrationOpen: boolean; registrations: TournamentRegistration[] }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/registrations`,
    { headers: { Authorization: `Bearer ${credentials.ownerToken}` } },
  );
}

export async function setShareRegistrationOpen(
  credentials: ShareCredentials,
  open: boolean,
): Promise<void> {
  await requestJson<{ registrationOpen: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/registration-settings`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${credentials.ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ open }),
    },
  );
}

export async function reviewShareRegistration(
  credentials: ShareCredentials,
  registrationId: string,
  decision: "approve" | "reject",
): Promise<{ registration: TournamentRegistration; tournament?: Tournament }> {
  return requestJson<{ registration: TournamentRegistration; tournament?: Tournament }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/registrations/${encodeURIComponent(registrationId)}/decision`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decision }),
    },
  );
}

export async function resetShareRegistration(
  credentials: ShareCredentials,
  registrationId: string,
): Promise<{ tournament?: Tournament }> {
  return requestJson<{ tournament?: Tournament }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/registrations/${encodeURIComponent(registrationId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${credentials.ownerToken}` },
    },
  );
}

export async function loadJoinedShareViewers(
  credentials: ShareCredentials,
): Promise<ViewerAccount[]> {
  const response = await requestJson<{ accounts: ViewerAccount[] }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/participants`,
    { headers: { Authorization: `Bearer ${credentials.ownerToken}` } },
  );
  return response.accounts;
}

export async function publishTournament(
  credentials: ShareCredentials,
  tournament: Tournament,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/tournament`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${credentials.ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tournament }),
    },
  );
}

export async function revokeShare(credentials: ShareCredentials): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${credentials.ownerToken}` },
    },
  );
}

export async function loadOwnedShareCredentials(): Promise<
  Record<string, ShareCredentials>
> {
  const response = await requestJson<{
    shares: Array<{
      tournamentId: string;
      viewToken: string;
      ownerToken: string;
    }>;
  }>("/api/shares/owned");
  return Object.fromEntries(
    response.shares.map(({ tournamentId, viewToken, ownerToken }) => [
      tournamentId,
      { viewToken, ownerToken },
    ]),
  );
}

export async function loadAccountTournaments(): Promise<Tournament[]> {
  const response = await requestJson<{ tournaments: Tournament[] }>("/api/tournaments");
  return response.tournaments;
}

export async function loadLinkedTournament(
  tournamentId: string,
): Promise<LinkedTournamentDetails | null> {
  const response = await requestJson<{
    linkedTournament: LinkedTournamentDetails | null;
  }>(`/api/viewer/tournaments/${encodeURIComponent(tournamentId)}`);
  return response.linkedTournament;
}

export async function loadJoinedViewerTournaments(): Promise<JoinedViewerTournament[]> {
  const response = await requestJson<{ tournaments: JoinedViewerTournament[] }>(
    "/api/viewer/participations",
  );
  return response.tournaments;
}

export async function saveAccountTournament(tournament: Tournament): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/tournaments/${encodeURIComponent(tournament.id)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tournament }),
    },
  );
}

export async function deleteAccountTournament(tournamentId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/tournaments/${encodeURIComponent(tournamentId)}`,
    { method: "DELETE" },
  );
}

export async function loadViewerAccount(): Promise<ViewerAccount | null> {
  const response = await requestJson<{ user: ViewerAccount | null }>("/api/auth/me");
  return response.user;
}

export async function registerViewerAccount(
  username: string,
  password: string,
): Promise<ViewerAccount> {
  const response = await requestJson<{ user: ViewerAccount }>("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return response.user;
}

export async function loginViewerAccount(
  username: string,
  password: string,
): Promise<ViewerAccount> {
  const response = await requestJson<{ user: ViewerAccount }>("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return response.user;
}

export async function uploadViewerAvatar(image: {
  mimeType: string;
  data: string;
}): Promise<{ account: ViewerAccount; warning?: string }> {
  const response = await requestJson<{ user: ViewerAccount; warning?: string }>(
    "/api/auth/avatar",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
    },
  );
  return { account: response.user, warning: response.warning };
}

export async function removeViewerAvatar(): Promise<{
  account: ViewerAccount;
  warning?: string;
}> {
  const response = await requestJson<{ user: ViewerAccount; warning?: string }>(
    "/api/auth/avatar",
    { method: "DELETE" },
  );
  return { account: response.user, warning: response.warning };
}

export async function searchViewerAccounts(query: string): Promise<ViewerAccount[]> {
  const search = new URLSearchParams({ q: query });
  const response = await requestJson<{ accounts: ViewerAccount[] }>(
    `/api/accounts/search?${search.toString()}`,
  );
  return response.accounts;
}

export async function logoutViewerAccount(): Promise<void> {
  await requestJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
}

export async function hasBrowserPushSubscription(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return false;
  const response = await requestJson<{ enabled: boolean }>("/api/push/subscription");
  return response.enabled;
}

function waitForActiveServiceWorker(
  registration: ServiceWorkerRegistration,
): Promise<void> {
  if (registration.active?.state === "activated") return Promise.resolve();
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) {
    return Promise.reject(
      new Error("The notification service worker could not start. Refresh and try again."),
    );
  }
  const observedWorker: ServiceWorker = worker;

  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      observedWorker.removeEventListener("statechange", checkState);
      reject(new Error("The notification service worker is taking too long to start. Try again."));
    }, 15_000);
    function checkState() {
      if (registration.active?.state === "activated") {
        window.clearTimeout(timeoutId);
        observedWorker.removeEventListener("statechange", checkState);
        resolve();
      } else if (observedWorker.state === "redundant") {
        window.clearTimeout(timeoutId);
        observedWorker.removeEventListener("statechange", checkState);
        reject(new Error("The notification service worker failed to install. Refresh and try again."));
      }
    }
    observedWorker.addEventListener("statechange", checkState);
    checkState();
  });
}

export async function enableBrowserPushNotifications(): Promise<void> {
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    throw new Error("This browser does not support push notifications.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Allow notifications in your browser to receive team updates.");
  }

  const { publicKey } = await requestJson<{ publicKey: string }>("/api/push/public-key");
  const registration = await navigator.serviceWorker.register("/sw.js");
  await waitForActiveServiceWorker(registration);
  const existingSubscription = await registration.pushManager.getSubscription();
  const base64PublicKey = publicKey.replace(/-/g, "+").replace(/_/g, "/");
  const paddedPublicKey =
    base64PublicKey + "=".repeat((4 - (base64PublicKey.length % 4)) % 4);
  const subscription =
    existingSubscription ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(
        atob(paddedPublicKey),
        (character) => character.charCodeAt(0),
      ),
    }));
  await requestJson<{ ok: boolean }>("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(subscription),
  });
}

export async function disableBrowserPushNotifications(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await requestJson<{ ok: boolean }>("/api/push/subscribe", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  });
  await subscription.unsubscribe();
}

export async function postViewerEntry(
  viewToken: string,
  entry: { kind: "comment" | "reaction"; content: string },
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/entries`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    },
  );
}

export async function postViewerChatMessage(
  viewToken: string,
  message: {
    content: string;
    image?: { mimeType: string; data: string };
  },
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
    },
  );
}

export async function postAdminChatMessage(
  credentials: ShareCredentials,
  content: string,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/admin-chat`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content }),
    },
  );
}

export async function setShareChatLocked(
  credentials: ShareCredentials,
  locked: boolean,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/chat-settings`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${credentials.ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ locked }),
    },
  );
}

export async function updateViewerChatMessage(
  viewToken: string,
  messageId: string,
  content: string,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/chat/${encodeURIComponent(messageId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    },
  );
}

export async function deleteViewerChatMessage(
  viewToken: string,
  messageId: string,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(viewToken)}/chat/${encodeURIComponent(messageId)}`,
    { method: "DELETE" },
  );
}

export async function deleteAdminViewerChatMessage(
  credentials: ShareCredentials,
  messageId: string,
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/shares/${encodeURIComponent(credentials.viewToken)}/chat/${encodeURIComponent(messageId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${credentials.ownerToken}` },
    },
  );
}

export function subscribeToShare(
  viewToken: string,
  onSnapshot: (snapshot: SharedTournamentSnapshot) => void,
  onError?: () => void,
  onOpen?: () => void,
): () => void {
  const source = new EventSource(
    `/api/shares/${encodeURIComponent(viewToken)}/events`,
  );
  source.onmessage = (event) => {
    try {
      const snapshot: SharedTournamentSnapshot = JSON.parse(event.data);
      onSnapshot(snapshot);
    } catch {
      onError?.();
    }
  };
  source.onerror = onError ?? null;
  source.onopen = onOpen ?? null;
  return () => source.close();
}

export function readShareCredentials(
  storage: Pick<Storage, "getItem"> = window.localStorage,
  storageKey = SHARE_CREDENTIALS_STORAGE_KEY,
): Record<string, ShareCredentials> {
  const storedValue = storage.getItem(storageKey);
  if (!storedValue) return {};
  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(storedValue);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("Saved viewer-link credentials are invalid JSON.", { cause: error });
    }
    throw error;
  }
  if (parsedValue === null || typeof parsedValue !== "object" || Array.isArray(parsedValue)) {
    throw new Error("Saved viewer-link credentials are invalid.");
  }
  const credentials: Record<string, ShareCredentials> = {};
  for (const [tournamentId, value] of Object.entries(parsedValue)) {
    if (
      value === null ||
      typeof value !== "object" ||
      !("viewToken" in value) ||
      !("ownerToken" in value) ||
      typeof value.viewToken !== "string" ||
      typeof value.ownerToken !== "string"
    ) {
      throw new Error("Saved viewer-link credentials are invalid.");
    }
    credentials[tournamentId] = {
      viewToken: value.viewToken,
      ownerToken: value.ownerToken,
    };
  }
  return credentials;
}

export function writeShareCredentials(
  credentials: Record<string, ShareCredentials>,
  storage: Pick<Storage, "setItem"> = window.localStorage,
  storageKey = SHARE_CREDENTIALS_STORAGE_KEY,
): void {
  storage.setItem(storageKey, JSON.stringify(credentials));
}
