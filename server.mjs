import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import * as webPush from "web-push";

const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
const maxRequestBytes = 1_000_000;
const maxChatImageBytes = 5 * 1024 * 1024;
const maxChatRequestBytes = 7_000_000;
const chatImageExtensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const allowedReactions = new Set(["👍", "❤️", "🔥", "👏", "⚽"]);
const authCookieName = "kickoff_viewer_session";
const sessionDurationSeconds = 60 * 60 * 24 * 30;
const derivePasswordHash = promisify(scrypt);
const usernamePattern = /^[A-Za-z0-9_]{3,24}$/;

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request, maxBytes = maxRequestBytes) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      const error = new Error("Request body is too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      const invalidJson = new Error("Request body must be valid JSON.");
      invalidJson.statusCode = 400;
      throw invalidJson;
    }
    throw error;
  }
}

function normalizeChatImage(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.mimeType !== "string" ||
    !Object.hasOwn(chatImageExtensions, value.mimeType) ||
    typeof value.data !== "string" ||
    value.data.length === 0 ||
    value.data.length > 4 * Math.ceil(maxChatImageBytes / 3) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)
  ) {
    return null;
  }

  const contents = Buffer.from(value.data, "base64");
  if (
    contents.length === 0 ||
    contents.length > maxChatImageBytes ||
    contents.toString("base64") !== value.data
  ) {
    return null;
  }

  const isPng =
    contents.length >= 8 &&
    contents.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg =
    contents.length >= 3 &&
    contents[0] === 0xff &&
    contents[1] === 0xd8 &&
    contents[2] === 0xff;
  const isWebp =
    contents.length >= 12 &&
    contents.toString("ascii", 0, 4) === "RIFF" &&
    contents.toString("ascii", 8, 12) === "WEBP";
  if (
    (value.mimeType === "image/png" && !isPng) ||
    (value.mimeType === "image/jpeg" && !isJpeg) ||
    (value.mimeType === "image/webp" && !isWebp)
  ) {
    return null;
  }

  return { mimeType: value.mimeType, contents };
}

function getAccountAvatarUrl(account) {
  if (
    !account ||
    typeof account.avatarId !== "string" ||
    !/^[0-9a-f-]{36}$/.test(account.avatarId) ||
    !Object.hasOwn(chatImageExtensions, account.avatarType)
  ) {
    return undefined;
  }
  return `/api/accounts/${encodeURIComponent(account.username)}/avatar/${account.avatarId}`;
}

function publicAccount(account) {
  const avatarUrl = getAccountAvatarUrl(account);
  return {
    username: account.username,
    ...(avatarUrl ? { avatarUrl } : {}),
  };
}

function isTournament(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    Array.isArray(value.teams) &&
    Array.isArray(value.stages) &&
    Array.isArray(value.matches)
  );
}

function normalizePushSubscription(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.endpoint !== "string" ||
    value.endpoint.length > 4096 ||
    value.keys === null ||
    typeof value.keys !== "object" ||
    typeof value.keys.p256dh !== "string" ||
    typeof value.keys.auth !== "string" ||
    value.keys.p256dh.length > 512 ||
    value.keys.auth.length > 512
  ) {
    return null;
  }
  try {
    const endpoint = new URL(value.endpoint);
    const hostname = endpoint.hostname.toLowerCase();
    const allowedHost =
      hostname === "fcm.googleapis.com" ||
      hostname === "web.push.apple.com" ||
      hostname === "push.services.mozilla.com" ||
      hostname.endsWith(".push.services.mozilla.com") ||
      hostname.endsWith(".notify.windows.com");
    if (
      endpoint.protocol !== "https:" ||
      endpoint.port ||
      endpoint.username ||
      endpoint.password ||
      !allowedHost
    ) {
      return null;
    }
    return {
      endpoint: endpoint.toString(),
      expirationTime:
        typeof value.expirationTime === "number" ? value.expirationTime : null,
      keys: {
        p256dh: value.keys.p256dh,
        auth: value.keys.auth,
      },
    };
  } catch {
    return null;
  }
}

function isValidPushSubscription(value) {
  return normalizePushSubscription(value) !== null;
}

function isAuthorized(request, ownerToken) {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return false;
  }
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(ownerToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function isOwnerToken(suppliedToken, ownerToken) {
  if (typeof suppliedToken !== "string") return false;
  const supplied = Buffer.from(suppliedToken);
  const expected = Buffer.from(ownerToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function getCookie(request, name) {
  const cookieHeader = request.headers.cookie;
  if (typeof cookieHeader !== "string") return null;
  for (const cookie of cookieHeader.split(";")) {
    const separator = cookie.indexOf("=");
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return null;
}

function setSessionCookie(response, request, token, maxAge) {
  const secure =
    request.socket.encrypted || request.headers["x-forwarded-proto"] === "https"
      ? "; Secure"
      : "";
  response.setHeader(
    "Set-Cookie",
    `${authCookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`,
  );
}

function isSameOriginRequest(request) {
  const origin = request.headers.origin;
  if (typeof origin !== "string") return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function publicSnapshot(share, accounts) {
  const tournament = {
    ...share.tournament,
    teams: share.tournament.teams.map((team) => {
      const {
        playerUsername: _playerUsername,
        playerAvatarUrl: _playerAvatarUrl,
        ...publicTeam
      } = team;
      const account =
        typeof team.playerUsername === "string"
          ? accounts.get(team.playerUsername.toLowerCase())
          : undefined;
      const playerAvatarUrl = getAccountAvatarUrl(account);
      return {
        ...publicTeam,
        ...(playerAvatarUrl ? { playerAvatarUrl } : {}),
      };
    }),
  };
  return {
    tournament,
    registrationOpen: share.registrationOpen === true,
    entries: share.entries.map((entry) => {
      const account =
        typeof entry.name === "string" ? accounts.get(entry.name.toLowerCase()) : undefined;
      const avatarUrl = getAccountAvatarUrl(account);
      return {
        ...entry,
        tournamentId: share.tournament.id,
        ...(avatarUrl ? { avatarUrl } : {}),
      };
    }),
    chatMessages: (share.chatMessages ?? []).map((message) => {
      const account =
        typeof message.name === "string"
          ? accounts.get(message.name.toLowerCase())
          : undefined;
      const avatarUrl = getAccountAvatarUrl(account);
      return {
        id: message.id,
        name: message.name,
        content: message.content,
        createdAt: message.createdAt,
        ...(message.editedAt ? { editedAt: message.editedAt } : {}),
        ...(message.imageId && message.imageType
          ? {
              imageUrl: `/api/shares/${encodeURIComponent(share.viewToken)}/chat-images/${message.imageId}`,
            }
          : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
        ...(message.isAdmin ? { isAdmin: true } : {}),
      };
    }),
    chatLocked: share.chatLocked === true,
  };
}

export function createSharedTournamentServer({
  dataFile = path.join(rootDirectory, "shared-data", "shares.json"),
  chatImagesDirectory = path.join(rootDirectory, "shared-data", "chat-images"),
  profileImagesDirectory = path.join(rootDirectory, "shared-data", "profile-images"),
  accountsFile = path.join(rootDirectory, "shared-data", "viewer-accounts.json"),
  tournamentsFile = path.join(rootDirectory, "shared-data", "account-tournaments.json"),
  pushSubscriptionsFile = path.join(rootDirectory, "shared-data", "push-subscriptions.json"),
  vapidKeysFile = path.join(rootDirectory, "shared-data", "web-push-vapid.json"),
  distDirectory = path.join(rootDirectory, "dist"),
  pushService = webPush,
} = {}) {
  const shares = new Map();
  const accounts = new Map();
  const accountTournaments = new Map();
  const pushSubscriptions = new Map();
  const sessions = new Map();
  const subscribers = new Map();
  const liveRooms = new Map();
  const rateLimits = new Map();
  let writeQueue = Promise.resolve();
  let accountWriteQueue = Promise.resolve();
  let tournamentWriteQueue = Promise.resolve();
  let pushSubscriptionsWriteQueue = Promise.resolve();
  let vapidKeys;

  async function loadVapidKeys() {
    try {
      const contents = await readFile(vapidKeysFile, "utf8");
      const keys = JSON.parse(contents);
      if (
        typeof keys?.publicKey !== "string" ||
        typeof keys?.privateKey !== "string"
      ) {
        throw new Error("Saved Web Push VAPID keys are invalid.");
      }
      return keys;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const keys = pushService.generateVAPIDKeys();
      await mkdir(path.dirname(vapidKeysFile), { recursive: true, mode: 0o700 });
      await writeFile(vapidKeysFile, JSON.stringify(keys), { mode: 0o600 });
      return keys;
    }
  }

  const ready = Promise.all([
    readFile(dataFile, "utf8")
      .then((contents) => {
        const records = JSON.parse(contents);
        if (!Array.isArray(records)) {
          throw new Error("Saved share data must be a list.");
        }
        for (const record of records) {
          if (
            record &&
            typeof record.viewToken === "string" &&
            typeof record.ownerToken === "string" &&
            isTournament(record.tournament) &&
            Array.isArray(record.entries)
          ) {
            record.chatMessages = Array.isArray(record.chatMessages)
              ? record.chatMessages
              : [];
            record.registrationOpen = record.registrationOpen === true;
            record.registrations = Array.isArray(record.registrations)
              ? record.registrations.filter(
                  (registration) =>
                    registration &&
                    typeof registration.id === "string" &&
                    typeof registration.username === "string" &&
                    typeof registration.teamName === "string" &&
                    ["pending", "approved", "rejected"].includes(registration.status) &&
                    typeof registration.submittedAt === "string",
                )
              : [];
            record.joinedViewers = Array.isArray(record.joinedViewers)
              ? [
                  ...new Map(
                    record.joinedViewers
                      .filter(
                        (username) =>
                          typeof username === "string" && usernamePattern.test(username),
                      )
                      .map((username) => [username.toLowerCase(), username]),
                  ).values(),
                ]
              : [];
            shares.set(record.viewToken, record);
          }
        }
      })
      .catch((error) => {
        if (error.code === "ENOENT") return;
        throw error;
      }),
    readFile(accountsFile, "utf8")
      .then((contents) => {
        const records = JSON.parse(contents);
        if (!Array.isArray(records)) {
          throw new Error("Saved viewer accounts must be a list.");
        }
        for (const record of records) {
          const salt = Buffer.from(record?.passwordSalt ?? "", "base64url");
          const hash = Buffer.from(record?.passwordHash ?? "", "base64url");
          if (
            record &&
            typeof record.username === "string" &&
            usernamePattern.test(record.username) &&
            typeof record.passwordSalt === "string" &&
            typeof record.passwordHash === "string" &&
            salt.length === 16 &&
            hash.length === 64
          ) {
            accounts.set(record.username.toLowerCase(), record);
          }
        }
      })
      .catch((error) => {
        if (error.code === "ENOENT") return;
        throw error;
      }),
    readFile(tournamentsFile, "utf8")
      .then((contents) => {
        const records = JSON.parse(contents);
        if (!Array.isArray(records)) {
          throw new Error("Saved account tournaments must be a list.");
        }
        for (const record of records) {
          if (
            record &&
            typeof record.usernameKey === "string" &&
            Array.isArray(record.tournaments)
          ) {
            const tournaments = new Map(
              record.tournaments
                .filter(isTournament)
                .map((tournament) => [tournament.id, tournament]),
            );
            accountTournaments.set(record.usernameKey, tournaments);
          }
        }
      })
      .catch((error) => {
        if (error.code === "ENOENT") return;
        throw error;
      }),
    readFile(pushSubscriptionsFile, "utf8")
      .then((contents) => {
        const records = JSON.parse(contents);
        if (!Array.isArray(records)) {
          throw new Error("Saved push subscriptions must be a list.");
        }
        for (const record of records) {
          if (
            record &&
            typeof record.usernameKey === "string" &&
            Array.isArray(record.subscriptions)
          ) {
            pushSubscriptions.set(
              record.usernameKey,
              record.subscriptions.filter(isValidPushSubscription),
            );
          }
        }
      })
      .catch((error) => {
        if (error.code === "ENOENT") return;
        throw error;
      }),
    loadVapidKeys().then((keys) => {
      vapidKeys = keys;
      pushService.setVapidDetails(
        process.env.WEB_PUSH_CONTACT ?? "mailto:admin@example.com",
        keys.publicKey,
        keys.privateKey,
      );
    }),
  ]);

  function persistShares() {
    const contents = JSON.stringify([...shares.values()]);
    const save = writeQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(dataFile), { recursive: true, mode: 0o700 });
      const temporaryFile = `${dataFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, contents, { mode: 0o600 });
      await rename(temporaryFile, dataFile);
    });
    writeQueue = save;
    return save;
  }

  function persistAccounts() {
    const contents = JSON.stringify([...accounts.values()]);
    const save = accountWriteQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(accountsFile), { recursive: true, mode: 0o700 });
      const temporaryFile = `${accountsFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, contents, { mode: 0o600 });
      await rename(temporaryFile, accountsFile);
    });
    accountWriteQueue = save;
    return save;
  }

  function persistAccountTournaments() {
    const contents = JSON.stringify(
      [...accountTournaments.entries()].map(([usernameKey, tournaments]) => ({
        usernameKey,
        tournaments: [...tournaments.values()],
      })),
    );
    const save = tournamentWriteQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(tournamentsFile), { recursive: true, mode: 0o700 });
      const temporaryFile = `${tournamentsFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, contents, { mode: 0o600 });
      await rename(temporaryFile, tournamentsFile);
    });
    tournamentWriteQueue = save;
    return save;
  }

  async function persistRegistrationChange(
    share,
    { registrations = share.registrations, tournament = share.tournament } = {},
  ) {
    const previousRegistrations = share.registrations;
    const previousTournament = share.tournament;
    const ownerTournaments = share.ownerUsernameKey
      ? accountTournaments.get(share.ownerUsernameKey)
      : undefined;
    const hasOwnerTournament = ownerTournaments?.has(tournament.id) ?? false;
    const previousOwnerTournament = ownerTournaments?.get(tournament.id);
    share.registrations = registrations;
    share.tournament = tournament;
    if (tournament !== previousTournament && hasOwnerTournament) {
      ownerTournaments.set(tournament.id, tournament);
    }

    try {
      if (tournament !== previousTournament && hasOwnerTournament) {
        await persistAccountTournaments();
      }
      await persistShares();
    } catch (error) {
      share.registrations = previousRegistrations;
      share.tournament = previousTournament;
      if (tournament !== previousTournament && hasOwnerTournament) {
        ownerTournaments.set(tournament.id, previousOwnerTournament);
        try {
          await persistAccountTournaments();
        } catch (rollbackError) {
          console.error("Could not roll back an account tournament registration change.", rollbackError);
        }
      }
      throw error;
    }
  }

  function persistPushSubscriptions() {
    const contents = JSON.stringify(
      [...pushSubscriptions.entries()].map(([usernameKey, subscriptions]) => ({
        usernameKey,
        subscriptions,
      })),
    );
    const save = pushSubscriptionsWriteQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(pushSubscriptionsFile), { recursive: true, mode: 0o700 });
      const temporaryFile = `${pushSubscriptionsFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, contents, { mode: 0o600 });
      await rename(temporaryFile, pushSubscriptionsFile);
    });
    pushSubscriptionsWriteQueue = save;
    return save;
  }

  function getAccountTournaments(usernameKey) {
    let tournaments = accountTournaments.get(usernameKey);
    if (!tournaments) {
      tournaments = new Map();
      accountTournaments.set(usernameKey, tournaments);
    }
    return tournaments;
  }

  function getLinkedTournament(tournamentId, usernameKey) {
    for (const tournaments of accountTournaments.values()) {
      const tournament = tournaments.get(tournamentId);
      if (!tournament) continue;
      const myTeamIds = tournament.teams
        .filter(
          (team) =>
            typeof team.playerUsername === "string" &&
            team.playerUsername.toLowerCase() === usernameKey,
        )
        .map((team) => team.id);
      if (myTeamIds.length === 0) continue;
      return {
        tournament: {
          ...tournament,
          teams: tournament.teams.map((team) => {
            const {
              playerUsername: _playerUsername,
              playerAvatarUrl: _playerAvatarUrl,
              ...publicTeam
            } = team;
            const linkedAccount =
              typeof team.playerUsername === "string"
                ? accounts.get(team.playerUsername.toLowerCase())
                : undefined;
            const playerAvatarUrl = getAccountAvatarUrl(linkedAccount);
            return {
              ...publicTeam,
              ...(playerAvatarUrl ? { playerAvatarUrl } : {}),
            };
          }),
        },
        myTeamIds,
      };
    }
    return null;
  }

  function normalizeTournamentPlayerUsernames(tournament, previousTournament) {
    const teams = [];
    const linkedUsernames = new Set();
    for (const team of tournament.teams) {
      if (
        team === null ||
        typeof team !== "object" ||
        typeof team.id !== "string" ||
        typeof team.name !== "string"
      ) {
        return { error: "Every team must have a valid ID and name." };
      }
      if (team.playerUsername === undefined) {
        teams.push(team);
        continue;
      }
      if (typeof team.playerUsername !== "string") {
        return { error: "A linked player username must be text." };
      }
      const username = team.playerUsername.trim();
      if (!username) {
        const { playerUsername: _playerUsername, ...unlinkedTeam } = team;
        teams.push(unlinkedTeam);
        continue;
      }
      if (!usernamePattern.test(username)) {
        return {
          error: "Player usernames must be 3–24 characters using only letters, numbers, and underscores.",
        };
      }
      const playerAccount = accounts.get(username.toLowerCase());
      if (!playerAccount) {
        return { error: `No Kickoff Hub account exists for "${username}".` };
      }
      const usernameKey = playerAccount.username.toLowerCase();
      if (linkedUsernames.has(usernameKey)) {
        return {
          error: "Each user can be linked to only one team in a tournament.",
        };
      }
      linkedUsernames.add(usernameKey);
      teams.push({ ...team, playerUsername: playerAccount.username });
    }
    const normalizedTournament = { ...tournament, teams };
    if (
      previousTournament &&
      (previousTournament.fixturesLocked === true ||
        previousTournament.matches.length > 0)
    ) {
      const nextPlayerByTeamId = new Map(
        teams.map((team) => [
          team.id,
          typeof team.playerUsername === "string"
            ? team.playerUsername.toLowerCase()
            : "",
        ]),
      );
      const changedExistingLink = previousTournament.teams.some(
        (team) =>
          typeof team.playerUsername === "string" &&
          team.playerUsername.length > 0 &&
          nextPlayerByTeamId.get(team.id) !== team.playerUsername.toLowerCase(),
      );
      if (changedExistingLink) {
        return {
          error: "Existing player links cannot be changed after fixtures have been created.",
        };
      }
    }
    return { tournament: normalizedTournament };
  }

  function getAuthenticatedAccount(request) {
    const sessionToken = getCookie(request, authCookieName);
    if (!sessionToken) return null;
    const session = sessions.get(sessionToken);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(sessionToken);
      return null;
    }
    return accounts.get(session.usernameKey) ?? null;
  }

  function canManageShare(request, share) {
    if (typeof share.ownerUsernameKey === "string") {
      return getAuthenticatedAccount(request)?.username.toLowerCase() ===
        share.ownerUsernameKey;
    }
    return isAuthorized(request, share.ownerToken);
  }

  function getTournamentViewUrl(ownerUsernameKey, tournamentId) {
      const share = [...shares.values()].find(
        (candidate) =>
          candidate.ownerUsernameKey === ownerUsernameKey &&
          candidate.tournament.id === tournamentId,
      );
      return share ? `/?view=${encodeURIComponent(share.viewToken)}` : "/";
    }

  async function sendPushToAccount(usernameKey, notification) {
    const subscriptions = pushSubscriptions.get(usernameKey) ?? [];
    if (subscriptions.length === 0) return;
    const staleEndpoints = new Set();
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await pushService.sendNotification(subscription, JSON.stringify(notification));
        } catch (error) {
          if (error?.statusCode === 404 || error?.statusCode === 410) {
            staleEndpoints.add(subscription.endpoint);
          } else {
            console.error(`Push delivery failed for ${usernameKey}.`, error);
          }
        }
      }),
    );
    if (staleEndpoints.size > 0) {
      const remaining = subscriptions.filter(
        (subscription) => !staleEndpoints.has(subscription.endpoint),
      );
      pushSubscriptions.set(usernameKey, remaining);
      try {
        await persistPushSubscriptions();
      } catch (error) {
        pushSubscriptions.set(usernameKey, subscriptions);
        console.error("Could not remove expired push subscriptions.", error);
      }
    }
  }

  async function sendNewTeamLinkNotifications(tournament, ownerUsernameKey) {
    const url = getTournamentViewUrl(ownerUsernameKey, tournament.id);
    const playerTeams = new Map();
    for (const team of tournament.teams) {
      if (typeof team.playerUsername !== "string") continue;
      const playerKey = team.playerUsername.toLowerCase();
      const teamNames = playerTeams.get(playerKey) ?? [];
      teamNames.push(team.name);
      playerTeams.set(playerKey, teamNames);
    }
    await Promise.all(
      [...playerTeams.entries()].map(([playerKey, teamNames]) => {
        const displayedNames = teamNames.slice(0, 3).join(", ");
        const remainingCount = teamNames.length - 3;
        const teamLabel =
          remainingCount > 0
            ? `${displayedNames} and ${remainingCount} more`
            : displayedNames;
        return sendPushToAccount(playerKey, {
          title: "Your team is ready to track",
          body: `${teamLabel} ${teamNames.length === 1 ? "is" : "are"} linked to ${tournament.name}. Tap to follow fixtures and results.`,
          url,
        });
      }),
    );
  }

  async function sendTournamentUpdateNotifications(previous, tournament, ownerUsernameKey) {
      const viewUrl = getTournamentViewUrl(ownerUsernameKey, tournament.id);
      if (viewUrl === "/") return;
      const notifications = new Map();
      const addNotification = (usernameKey, title, body) => {
        const accountNotifications = notifications.get(usernameKey) ?? [];
        if (accountNotifications.some((item) => item.title === title && item.body === body)) {
          return;
      }
        accountNotifications.push({ title, body, url: viewUrl });
        notifications.set(usernameKey, accountNotifications);
      };
      const previousTeams = new Map(
        (previous?.teams ?? []).map((team) => [team.id, team]),
      );
      const currentTeams = new Map(tournament.teams.map((team) => [team.id, team]));
      const linkedUserByTeamId = new Map();

      for (const team of previousTeams.values()) {
        const previousUsername =
          typeof team.playerUsername === "string"
            ? team.playerUsername.toLowerCase()
            : null;
        if (!previousUsername) continue;
        const currentTeam = currentTeams.get(team.id);
        const currentUsername =
          typeof currentTeam?.playerUsername === "string"
            ? currentTeam.playerUsername.toLowerCase()
            : null;
        if (currentUsername !== previousUsername) {
          addNotification(
            previousUsername,
            "Team link changed",
            `${team.name} is no longer linked to your account in ${tournament.name}.`,
          );
      }
      }

      for (const team of tournament.teams) {
        const usernameKey =
          typeof team.playerUsername === "string"
            ? team.playerUsername.toLowerCase()
            : null;
        if (!usernameKey) continue;
        linkedUserByTeamId.set(team.id, usernameKey);
        const previousTeam = previousTeams.get(team.id);
        const previousUsername =
          typeof previousTeam?.playerUsername === "string"
            ? previousTeam.playerUsername.toLowerCase()
            : null;
        if (previousUsername !== usernameKey) {
          addNotification(
            usernameKey,
            "Team linked",
            `${team.name} is now linked to your account in ${tournament.name}.`,
          );
        } else if (
          previousTeam &&
          (previousTeam.name !== team.name ||
            previousTeam.gamerName !== team.gamerName ||
            previousTeam.platform !== team.platform)
        ) {
          addNotification(
            usernameKey,
            "Team details updated",
            `The details for ${team.name} changed in ${tournament.name}.`,
          );
        }
      }

      if (previous && previous.name !== tournament.name) {
        for (const usernameKey of new Set(linkedUserByTeamId.values())) {
          addNotification(
            usernameKey,
            "Tournament details updated",
            `The tournament is now called ${tournament.name}.`,
          );
        }
      }

      const previousMatches = new Map(
        (previous?.matches ?? []).map((match) => [match.id, match]),
      );
      const fixtureUpdates = new Map();
      const teamNames = new Map(tournament.teams.map((team) => [team.id, team.name]));
      for (const match of tournament.matches) {
        const previousMatch = previousMatches.get(match.id);
        const fixtureChanged =
          !previousMatch ||
          previousMatch.stageId !== match.stageId ||
          previousMatch.round !== match.round ||
          previousMatch.homeTeamId !== match.homeTeamId ||
          previousMatch.awayTeamId !== match.awayTeamId;
        if (fixtureChanged && match.homeTeamId && match.awayTeamId) {
          for (const teamId of [match.homeTeamId, match.awayTeamId]) {
            const usernameKey = linkedUserByTeamId.get(teamId);
            if (!usernameKey) continue;
            const teamNamesForUser = fixtureUpdates.get(usernameKey) ?? new Set();
            teamNamesForUser.add(teamNames.get(teamId) ?? "Your team");
            fixtureUpdates.set(usernameKey, teamNamesForUser);
          }
        }

        const resultChanged =
          match.status === "played" &&
          match.homeScore !== null &&
          match.awayScore !== null &&
          (!previousMatch ||
            previousMatch.status !== match.status ||
            previousMatch.homeScore !== match.homeScore ||
            previousMatch.awayScore !== match.awayScore);
        if (resultChanged) {
          const homeName = teamNames.get(match.homeTeamId) ?? "Home team";
          const awayName = teamNames.get(match.awayTeamId) ?? "Away team";
          const result = `${homeName} ${match.homeScore}–${match.awayScore} ${awayName}`;
          for (const teamId of [match.homeTeamId, match.awayTeamId]) {
            const usernameKey = linkedUserByTeamId.get(teamId);
            if (usernameKey) {
              addNotification(
                usernameKey,
                "Match result saved",
                `${result} in ${tournament.name}. Standings have been updated.`,
              );
            }
          }
      }
      }

      for (const [usernameKey, linkedTeamNames] of fixtureUpdates) {
        addNotification(
          usernameKey,
          "Fixtures updated",
          `Fixtures are ready or changed for ${[...linkedTeamNames].join(", ")} in ${tournament.name}.`,
        );
      }

      if (tournament.status === "finished" && previous?.status !== "finished") {
        for (const usernameKey of new Set(linkedUserByTeamId.values())) {
          addNotification(
            usernameKey,
            "Tournament finished",
            `${tournament.name} has final results. Tap to view the tournament.`,
          );
        }
      }

      await Promise.all(
        [...notifications.entries()].flatMap(([usernameKey, accountNotifications]) =>
          accountNotifications.map((notification) =>
            sendPushToAccount(usernameKey, notification),
          ),
        ),
      );
  }

  function createSession(request, response, usernameKey) {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(token);
    }
    const sessionToken = randomBytes(32).toString("base64url");
    sessions.set(sessionToken, {
      usernameKey,
      expiresAt: now + sessionDurationSeconds * 1000,
    });
    setSessionCookie(response, request, sessionToken, sessionDurationSeconds);
  }

  function broadcast(viewToken, snapshot) {
    const clients = subscribers.get(viewToken);
    if (!clients) return;
    const event = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const response of clients) response.write(event);
  }

  function broadcastAccountAvatarUpdate(usernameKey) {
    for (const [viewToken, share] of shares) {
      const hasAccountContent =
        share.tournament.teams.some(
          (team) =>
            typeof team.playerUsername === "string" &&
            team.playerUsername.toLowerCase() === usernameKey,
        ) ||
        [...share.entries, ...(share.chatMessages ?? [])].some(
          (item) =>
            item &&
            typeof item.name === "string" &&
            item.name.toLowerCase() === usernameKey,
        );
      if (hasAccountContent) {
        broadcast(viewToken, publicSnapshot(share, accounts));
      }
    }
  }

  function enforceRateLimit(request, viewToken, limit, windowMs) {
    const address = request.socket.remoteAddress ?? "unknown";
    const key = `${address}:${viewToken}`;
    const now = Date.now();
    const recent = (rateLimits.get(key) ?? []).filter((timestamp) => now - timestamp < windowMs);
    if (recent.length >= limit) {
      const error = new Error("Too many requests. Please try again shortly.");
      error.statusCode = 429;
      throw error;
    }
    recent.push(now);
    rateLimits.set(key, recent);
  }

  function getLiveRoom(viewToken) {
    let room = liveRooms.get(viewToken);
    if (!room) {
      room = {
        clients: new Map(),
        pendingRequests: new Map(),
        approvedBroadcasterId: null,
        activeBroadcasterId: null,
      };
      liveRooms.set(viewToken, room);
    }
    return room;
  }

  function sendLiveMessage(client, message) {
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(JSON.stringify(message));
    }
  }

  function broadcastLiveMessage(room, message, excludedClientId) {
    for (const client of room.clients.values()) {
      if (client.clientId !== excludedClientId) sendLiveMessage(client, message);
    }
  }

  function roomSummary(room) {
    return {
      type: "room_state",
      viewerCount: [...room.clients.values()].filter((client) => client.role !== "broadcaster").length,
      activeBroadcasterId: room.activeBroadcasterId,
      approvedBroadcasterId: room.approvedBroadcasterId,
    };
  }

  function closeLiveRoomIfEmpty(viewToken, room) {
    if (
      room.clients.size === 0 &&
      room.pendingRequests.size === 0 &&
      !room.activeBroadcasterId &&
      !room.approvedBroadcasterId
    ) {
      liveRooms.delete(viewToken);
    }
  }

  function handleLiveConnection(socket, viewToken, request) {
    const share = shares.get(viewToken);
    if (!share) {
      socket.send(JSON.stringify({ type: "error", message: "This viewer link is invalid or has been revoked." }));
      socket.close(1008, "Invalid viewer link");
      return;
    }

    const authenticatedAccount = getAuthenticatedAccount(request);
    let room;
    const client = {
      clientId: randomUUID(),
      name: "Viewer",
      role: null,
      socket,
    };
    sendLiveMessage(client, { type: "connected", clientId: client.clientId });

    socket.on("message", (rawMessage) => {
      let message;
      try {
        message = JSON.parse(rawMessage.toString());
      } catch {
        sendLiveMessage(client, { type: "error", message: "Invalid live room message." });
        return;
      }
      if (!message || typeof message !== "object" || typeof message.type !== "string") {
        sendLiveMessage(client, { type: "error", message: "Invalid live room message." });
        return;
      }

      if (!client.role) {
        if (message.type !== "join" || !["admin", "viewer"].includes(message.role)) {
          sendLiveMessage(client, { type: "error", message: "Join the live room before sending messages." });
          return;
        }
        const isAuthenticatedOwner =
          typeof share.ownerUsernameKey === "string" &&
          authenticatedAccount?.username.toLowerCase() === share.ownerUsernameKey;
        if (
          message.role === "admin" &&
          (share.ownerUsernameKey
            ? !isAuthenticatedOwner
            : !isOwnerToken(message.ownerToken, share.ownerToken))
        ) {
          sendLiveMessage(client, { type: "error", message: "Only the tournament admin can manage the stream." });
          socket.close(1008, "Unauthorized");
          return;
        }
        if (message.role === "viewer" && !authenticatedAccount) {
          sendLiveMessage(client, {
            type: "error",
            message: "Sign in to an account before joining the live room.",
          });
          socket.close(1008, "Sign-in required");
          return;
        }
        room = getLiveRoom(viewToken);
        if (
          message.role === "viewer" &&
          [...room.clients.values()].filter((item) => item.role !== "admin").length >= 10
        ) {
          sendLiveMessage(client, {
            type: "error",
            message: "This live room is limited to 10 spectators.",
          });
          socket.close(1013, "Live room is full");
          return;
        }
        client.role = message.role;
        client.name =
          client.role === "viewer"
            ? authenticatedAccount.username
            : typeof message.name === "string"
              ? message.name.trim().slice(0, 40) || "Viewer"
              : "Tournament admin";
        room.clients.set(client.clientId, client);
        sendLiveMessage(client, {
          type: "joined",
          clientId: client.clientId,
          role: client.role,
          activeBroadcasterId: room.activeBroadcasterId,
          approvedBroadcasterId: room.approvedBroadcasterId,
          activeBroadcasterName:
            room.clients.get(room.activeBroadcasterId)?.name ?? "",
        });
        if (client.role === "admin") {
          for (const [requestId, requesterId] of room.pendingRequests) {
            const requester = room.clients.get(requesterId);
            if (requester) {
              sendLiveMessage(client, {
                type: "share_request",
                requestId,
                requesterId,
                requesterName: requester.name,
              });
            }
          }
        }
        if (
          room.activeBroadcasterId &&
          room.activeBroadcasterId !== client.clientId &&
          client.role !== "broadcaster"
        ) {
          sendLiveMessage(client, {
            type: "stream_started",
            broadcasterId: room.activeBroadcasterId,
            broadcasterName: room.clients.get(room.activeBroadcasterId)?.name ?? "Finalist",
          });
          const broadcaster = room.clients.get(room.activeBroadcasterId);
          if (broadcaster) {
            sendLiveMessage(broadcaster, {
              type: "viewer_joined",
              viewerId: client.clientId,
              viewerName: client.name,
            });
          }
        }
        broadcastLiveMessage(room, roomSummary(room));
        return;
      }

      if (message.type === "request_share" && client.role === "viewer") {
        if (room.activeBroadcasterId || room.approvedBroadcasterId) {
          sendLiveMessage(client, { type: "share_unavailable" });
          return;
        }
        const existingRequest = [...room.pendingRequests].find(
          ([, requesterId]) => requesterId === client.clientId,
        );
        const requestId = existingRequest?.[0] ?? randomUUID();
        room.pendingRequests.set(requestId, client.clientId);
        sendLiveMessage(client, { type: "request_received", requestId });
        for (const admin of room.clients.values()) {
          if (admin.role === "admin") {
            sendLiveMessage(admin, {
              type: "share_request",
              requestId,
              requesterId: client.clientId,
              requesterName: client.name,
            });
          }
        }
        return;
      }

      if (message.type === "approve_share" && client.role === "admin") {
        const requesterId = room.pendingRequests.get(message.requestId);
        const requester = requesterId ? room.clients.get(requesterId) : undefined;
        if (!requester || room.activeBroadcasterId || room.approvedBroadcasterId) {
          sendLiveMessage(client, { type: "request_unavailable", requestId: message.requestId });
          return;
        }
        room.pendingRequests.delete(message.requestId);
        room.approvedBroadcasterId = requester.clientId;
        sendLiveMessage(requester, { type: "share_approved" });
        broadcastLiveMessage(room, {
          type: "share_approved_waiting",
          broadcasterId: requester.clientId,
          broadcasterName: requester.name,
        }, requester.clientId);
        broadcastLiveMessage(room, roomSummary(room));
        return;
      }

      if (message.type === "deny_share" && client.role === "admin") {
        const requesterId = room.pendingRequests.get(message.requestId);
        const requester = requesterId ? room.clients.get(requesterId) : undefined;
        room.pendingRequests.delete(message.requestId);
        if (requester) sendLiveMessage(requester, { type: "share_denied" });
        broadcastLiveMessage(room, roomSummary(room));
        return;
      }

      if (message.type === "cancel_share" && room.approvedBroadcasterId === client.clientId) {
        room.approvedBroadcasterId = null;
        client.role = "viewer";
        sendLiveMessage(client, { type: "share_cancelled" });
        broadcastLiveMessage(room, { type: "stream_ended" });
        broadcastLiveMessage(room, roomSummary(room));
        return;
      }

      if (message.type === "stream_ready" && room.approvedBroadcasterId === client.clientId) {
        room.approvedBroadcasterId = null;
        room.activeBroadcasterId = client.clientId;
        client.role = "broadcaster";
        broadcastLiveMessage(room, {
          type: "stream_started",
          broadcasterId: client.clientId,
          broadcasterName: client.name,
        });
        broadcastLiveMessage(room, roomSummary(room), client.clientId);
        for (const viewer of room.clients.values()) {
          if (
            viewer.clientId !== client.clientId &&
            (viewer.role === "viewer" || viewer.role === "admin")
          ) {
            sendLiveMessage(client, {
              type: "viewer_joined",
              viewerId: viewer.clientId,
              viewerName: viewer.name,
            });
          }
        }
        return;
      }

      if (
        message.type === "stop_stream" &&
        (client.role === "admin" || room.activeBroadcasterId === client.clientId)
      ) {
        const stoppedBroadcasterId = room.activeBroadcasterId ?? room.approvedBroadcasterId;
        room.activeBroadcasterId = null;
        room.approvedBroadcasterId = null;
        const stoppedBroadcaster = stoppedBroadcasterId
          ? room.clients.get(stoppedBroadcasterId)
          : undefined;
        if (stoppedBroadcaster) stoppedBroadcaster.role = "viewer";
        if (stoppedBroadcasterId && stoppedBroadcasterId !== client.clientId) {
          if (stoppedBroadcaster) {
            sendLiveMessage(stoppedBroadcaster, { type: "stream_stopped_by_admin" });
          }
        }
        broadcastLiveMessage(room, { type: "stream_ended" });
        broadcastLiveMessage(room, roomSummary(room));
        return;
      }

      if (message.type === "close_room" && client.role === "admin") {
        room.activeBroadcasterId = null;
        room.approvedBroadcasterId = null;
        room.pendingRequests.clear();
        for (const roomClient of room.clients.values()) {
          sendLiveMessage(roomClient, {
            type: "room_closed",
            message: "The live room has ended.",
          });
          roomClient.socket.close(1000, "Live room ended");
        }
        liveRooms.delete(viewToken);
        return;
      }

      if (message.type === "viewer_joined" && client.clientId === room.activeBroadcasterId) {
        const viewer = room.clients.get(message.viewerId);
        if (viewer && (viewer.role === "viewer" || viewer.role === "admin")) {
          sendLiveMessage(client, {
            type: "viewer_joined",
            viewerId: viewer.clientId,
            viewerName: viewer.name,
          });
        }
        return;
      }

      const target = room.clients.get(message.targetId);
      if (message.type === "offer" && client.clientId === room.activeBroadcasterId) {
        if (target && (target.role === "viewer" || target.role === "admin")) {
          sendLiveMessage(target, {
            type: "offer",
            fromId: client.clientId,
            description: message.description,
          });
        }
        return;
      }
      if (message.type === "answer" && target?.clientId === room.activeBroadcasterId) {
        sendLiveMessage(target, {
          type: "answer",
          fromId: client.clientId,
          description: message.description,
        });
        return;
      }
      if (message.type === "ice_candidate") {
        const isBroadcaster = client.clientId === room.activeBroadcasterId;
        const isViewerForBroadcaster = target?.clientId === room.activeBroadcasterId;
        if (
          target &&
          (isBroadcaster
            ? target.role === "viewer" || target.role === "admin"
            : isViewerForBroadcaster)
        ) {
          sendLiveMessage(target, {
            type: "ice_candidate",
            fromId: client.clientId,
            candidate: message.candidate,
          });
        }
        return;
      }
      if (message.type === "viewer_left" && client.clientId === room.activeBroadcasterId) {
        const viewer = room.clients.get(message.viewerId);
        if (viewer && (viewer.role === "viewer" || viewer.role === "admin")) {
          sendLiveMessage(client, { type: "viewer_left", viewerId: viewer.clientId });
        }
      }
    });

    socket.on("close", () => {
      if (!room) return;
      const wasBroadcaster =
        room.activeBroadcasterId === client.clientId ||
        room.approvedBroadcasterId === client.clientId;
      room.clients.delete(client.clientId);
      for (const [requestId, requesterId] of room.pendingRequests) {
        if (requesterId === client.clientId) room.pendingRequests.delete(requestId);
      }
      if (wasBroadcaster) {
        room.activeBroadcasterId = null;
        room.approvedBroadcasterId = null;
        broadcastLiveMessage(room, { type: "stream_ended" });
      } else if (room.activeBroadcasterId) {
        const broadcaster = room.clients.get(room.activeBroadcasterId);
        if (broadcaster) {
          sendLiveMessage(broadcaster, {
            type: "viewer_left",
            viewerId: client.clientId,
          });
        }
      }
      broadcastLiveMessage(room, roomSummary(room));
      closeLiveRoomIfEmpty(viewToken, room);
    });
  }

  const server = createServer(async (request, response) => {
    try {
      await ready;
      const url = new URL(request.url ?? "/", "http://localhost");
      const pathname = url.pathname;

      if (
        (request.method === "POST" || request.method === "DELETE") &&
        pathname.startsWith("/api/auth/") &&
        !isSameOriginRequest(request)
      ) {
        return sendJson(response, 403, { error: "This account request must come from this site." });
      }

      if (request.method === "GET" && pathname === "/api/auth/me") {
        const account = getAuthenticatedAccount(request);
        return sendJson(response, 200, {
          user: account ? publicAccount(account) : null,
        });
      }

      if (request.method === "GET" && pathname === "/api/accounts/search") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to search player accounts." });
        }
        enforceRateLimit(
          request,
          `account-search:${account.username.toLowerCase()}`,
          30,
          60 * 1000,
        );
        const query = url.searchParams.get("q")?.trim() ?? "";
        if (query.length < 3 || query.length > 24 || !usernamePattern.test(query)) {
          return sendJson(response, 400, {
            error: "Search with at least 3 letters, numbers, or underscores.",
          });
        }
        const queryKey = query.toLowerCase();
        const matchingAccounts = [];
        const exactMatch = accounts.get(queryKey);
        if (exactMatch) matchingAccounts.push({ username: exactMatch.username });
        for (const candidate of accounts.values()) {
          if (
            candidate.username.toLowerCase() !== queryKey &&
            candidate.username.toLowerCase().startsWith(queryKey)
          ) {
            matchingAccounts.push({ username: candidate.username });
            if (matchingAccounts.length === 10) break;
          }
        }
        return sendJson(response, 200, { accounts: matchingAccounts });
      }

      if (request.method === "POST" && pathname === "/api/auth/register") {
        enforceRateLimit(request, "account-register", 5, 60 * 60 * 1000);
        const body = await readJson(request);
        const username = typeof body?.username === "string" ? body.username.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        if (!usernamePattern.test(username)) {
          return sendJson(response, 400, {
            error: "Usernames must be 3–24 characters using only letters, numbers, and underscores.",
          });
        }
        if (password.length < 6 || Buffer.byteLength(password, "utf8") > 128) {
          return sendJson(response, 400, {
            error: "Passwords must be at least 6 characters and no more than 128 bytes.",
          });
        }
        const usernameKey = username.toLowerCase();
        if (accounts.has(usernameKey)) {
          return sendJson(response, 409, { error: "That username is already registered." });
        }
        const passwordSalt = randomBytes(16);
        const passwordHash = await derivePasswordHash(password, passwordSalt, 64);
        if (accounts.has(usernameKey)) {
          return sendJson(response, 409, { error: "That username is already registered." });
        }
        const account = {
          username,
          passwordSalt: passwordSalt.toString("base64url"),
          passwordHash: passwordHash.toString("base64url"),
        };
        accounts.set(usernameKey, account);
        try {
          await persistAccounts();
        } catch (error) {
          accounts.delete(usernameKey);
          throw error;
        }
        createSession(request, response, usernameKey);
        return sendJson(response, 201, { user: publicAccount(account) });
      }

      if (request.method === "POST" && pathname === "/api/auth/login") {
        enforceRateLimit(request, "account-login-ip", 100, 15 * 60 * 1000);
        const body = await readJson(request);
        const username = typeof body?.username === "string" ? body.username.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        const usernameKey = username.toLowerCase();
        enforceRateLimit(
          request,
          `account-login:${usernameKey || "invalid"}`,
          10,
          15 * 60 * 1000,
        );
        const account = usernamePattern.test(username) ? accounts.get(usernameKey) : undefined;
        const salt = account
          ? Buffer.from(account.passwordSalt, "base64url")
          : randomBytes(16);
        const actualHash = await derivePasswordHash(password, salt, 64);
        const expectedHash = account
          ? Buffer.from(account.passwordHash, "base64url")
          : Buffer.alloc(0);
        if (
          !account ||
          expectedHash.length !== actualHash.length ||
          !timingSafeEqual(actualHash, expectedHash)
        ) {
          return sendJson(response, 401, { error: "Username or password is incorrect." });
        }
        createSession(request, response, usernameKey);
        return sendJson(response, 200, { user: publicAccount(account) });
      }

      const avatarRoute = pathname.match(
        /^\/api\/accounts\/([A-Za-z0-9_]{3,24})\/avatar\/([0-9a-f-]{36})$/,
      );
      if (request.method === "GET" && avatarRoute) {
        const account = accounts.get(avatarRoute[1].toLowerCase());
        const avatarUrl = getAccountAvatarUrl(account);
        if (!account || account.avatarId !== avatarRoute[2] || !avatarUrl) {
          return sendJson(response, 404, { error: "This profile photo is unavailable." });
        }
        const imagePath = path.join(
          profileImagesDirectory,
          account.username.toLowerCase(),
          `${account.avatarId}.${chatImageExtensions[account.avatarType]}`,
        );
        let contents;
        try {
          contents = await readFile(imagePath);
        } catch (error) {
          if (error.code === "ENOENT") {
            return sendJson(response, 404, { error: "This profile photo is unavailable." });
          }
          throw error;
        }
        response.writeHead(200, {
          "Cache-Control": "public, max-age=300",
          "Content-Length": contents.length,
          "Content-Type": account.avatarType,
          "Cross-Origin-Resource-Policy": "same-site",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(contents);
        return;
      }

      if (request.method === "POST" && pathname === "/api/auth/avatar") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to update your profile photo." });
        }
        enforceRateLimit(
          request,
          `account-avatar:${account.username.toLowerCase()}`,
          10,
          60 * 60 * 1000,
        );
        const body = await readJson(request, maxChatRequestBytes);
        const image = normalizeChatImage(body?.image);
        if (!image) {
          return sendJson(response, 400, {
            error: "Choose a valid JPEG, PNG, or WebP image up to 5 MB.",
          });
        }

        const usernameKey = account.username.toLowerCase();
        const avatarId = randomUUID();
        const previousAvatarId = account.avatarId;
        const previousAvatarType = account.avatarType;
        const extension = chatImageExtensions[image.mimeType];
        const imageDirectory = path.join(profileImagesDirectory, usernameKey);
        const imagePath = path.join(imageDirectory, `${avatarId}.${extension}`);
        await mkdir(imageDirectory, { recursive: true, mode: 0o700 });
        await writeFile(imagePath, image.contents, { flag: "wx", mode: 0o600 });

        account.avatarId = avatarId;
        account.avatarType = image.mimeType;
        try {
          await persistAccounts();
        } catch (error) {
          if (previousAvatarId) account.avatarId = previousAvatarId;
          else delete account.avatarId;
          if (previousAvatarType) account.avatarType = previousAvatarType;
          else delete account.avatarType;
          await unlink(imagePath);
          throw error;
        }

        let warning;
        if (
          previousAvatarId &&
          Object.hasOwn(chatImageExtensions, previousAvatarType)
        ) {
          try {
            await unlink(
              path.join(
                imageDirectory,
                `${previousAvatarId}.${chatImageExtensions[previousAvatarType]}`,
              ),
            );
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error("Could not remove a replaced profile photo:", error);
              warning = "Profile photo updated, but the previous photo could not be removed.";
            }
          }
        }
        broadcastAccountAvatarUpdate(usernameKey);
        return sendJson(response, 200, {
          user: publicAccount(account),
          ...(warning ? { warning } : {}),
        });
      }

      if (request.method === "DELETE" && pathname === "/api/auth/avatar") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to remove your profile photo." });
        }
        const previousAvatarId = account.avatarId;
        const previousAvatarType = account.avatarType;
        if (previousAvatarId) delete account.avatarId;
        if (previousAvatarType) delete account.avatarType;
        try {
          await persistAccounts();
        } catch (error) {
          if (previousAvatarId) account.avatarId = previousAvatarId;
          if (previousAvatarType) account.avatarType = previousAvatarType;
          throw error;
        }

        let warning;
        if (
          previousAvatarId &&
          Object.hasOwn(chatImageExtensions, previousAvatarType)
        ) {
          try {
            await unlink(
              path.join(
                profileImagesDirectory,
                account.username.toLowerCase(),
                `${previousAvatarId}.${chatImageExtensions[previousAvatarType]}`,
              ),
            );
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error("Could not remove a deleted profile photo:", error);
              warning = "Profile photo removed, but its stored file could not be deleted.";
            }
          }
        }
        broadcastAccountAvatarUpdate(account.username.toLowerCase());
        return sendJson(response, 200, {
          user: publicAccount(account),
          ...(warning ? { warning } : {}),
        });
      }

      if (request.method === "POST" && pathname === "/api/auth/logout") {
        const sessionToken = getCookie(request, authCookieName);
        if (sessionToken) sessions.delete(sessionToken);
        setSessionCookie(response, request, "", 0);
        return sendJson(response, 200, { ok: true });
      }

      if (request.method === "GET" && pathname === "/api/push/public-key") {
        return sendJson(response, 200, { publicKey: vapidKeys.publicKey });
      }

      if (request.method === "GET" && pathname === "/api/push/subscription") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to check notification settings." });
        }
        return sendJson(response, 200, {
          enabled: (pushSubscriptions.get(account.username.toLowerCase()) ?? []).length > 0,
        });
      }

      if (request.method === "POST" && pathname === "/api/push/subscribe") {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This notification request must come from this site." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to enable notifications." });
        }
        const subscription = normalizePushSubscription(await readJson(request));
        if (!subscription) {
          return sendJson(response, 400, { error: "This browser push subscription is invalid." });
        }
        const usernameKey = account.username.toLowerCase();
        const previousSubscriptions = new Map(
          [...pushSubscriptions.entries()].map(([key, subscriptions]) => [
            key,
            subscriptions.slice(),
          ]),
        );
        for (const [otherUsernameKey, subscriptions] of pushSubscriptions) {
          if (otherUsernameKey === usernameKey) continue;
          const remaining = subscriptions.filter(
            (existing) => existing.endpoint !== subscription.endpoint,
          );
          if (remaining.length !== subscriptions.length) {
            pushSubscriptions.set(otherUsernameKey, remaining);
          }
        }
        const ownSubscriptions = pushSubscriptions.get(usernameKey) ?? [];
        pushSubscriptions.set(usernameKey, [
          ...ownSubscriptions.filter(
            (existing) => existing.endpoint !== subscription.endpoint,
          ),
          subscription,
        ]);
        try {
          await persistPushSubscriptions();
        } catch (error) {
          pushSubscriptions.clear();
          for (const [key, subscriptions] of previousSubscriptions) {
            pushSubscriptions.set(key, subscriptions);
          }
          throw error;
        }
        return sendJson(response, 201, { ok: true });
      }

      if (request.method === "DELETE" && pathname === "/api/push/subscribe") {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This notification request must come from this site." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to manage notifications." });
        }
        const body = await readJson(request);
        if (typeof body?.endpoint !== "string") {
          return sendJson(response, 400, { error: "A push subscription endpoint is required." });
        }
        const usernameKey = account.username.toLowerCase();
        const subscriptions = pushSubscriptions.get(usernameKey) ?? [];
        const remaining = subscriptions.filter(
          (subscription) => subscription.endpoint !== body.endpoint,
        );
        if (remaining.length !== subscriptions.length) {
          pushSubscriptions.set(usernameKey, remaining);
          try {
            await persistPushSubscriptions();
          } catch (error) {
            pushSubscriptions.set(usernameKey, subscriptions);
            throw error;
          }
        }
        return sendJson(response, 200, { ok: true });
      }

      if (request.method === "GET" && pathname === "/api/tournaments") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to load your tournaments." });
        }
        return sendJson(response, 200, {
          tournaments: [...getAccountTournaments(account.username.toLowerCase()).values()],
        });
      }

      if (request.method === "GET" && pathname === "/api/viewer/participations") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, {
            error: "Sign in to load tournaments you have joined.",
          });
        }
        const usernameKey = account.username.toLowerCase();
        const joinedTournaments = new Map();
        for (const [viewToken, share] of shares) {
          if (
            share.joinedViewers.some(
              (username) => username.toLowerCase() === usernameKey,
            )
          ) {
            joinedTournaments.set(share.tournament.id, {
              viewToken,
              tournament: share.tournament,
            });
          }
        }
        return sendJson(response, 200, {
          tournaments: [...joinedTournaments.values()].sort((left, right) =>
            left.tournament.name.localeCompare(right.tournament.name),
          ),
        });
      }

      const linkedTournamentRoute = pathname.match(
        /^\/api\/viewer\/tournaments\/([A-Za-z0-9_-]+)$/,
      );
      if (request.method === "GET" && linkedTournamentRoute) {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, {
            error: "Sign in to view tournaments linked to your account.",
          });
        }
        return sendJson(response, 200, {
          linkedTournament: getLinkedTournament(
            linkedTournamentRoute[1],
            account.username.toLowerCase(),
          ),
        });
      }

      const tournamentRoute = pathname.match(/^\/api\/tournaments\/([A-Za-z0-9_-]+)$/);
      if (tournamentRoute && ["PUT", "DELETE"].includes(request.method ?? "")) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This tournament request must come from this site." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to manage your tournaments." });
        }
        const usernameKey = account.username.toLowerCase();
        const accountTournamentMap = getAccountTournaments(usernameKey);
        const tournamentId = tournamentRoute[1];
        if (request.method === "PUT") {
          const body = await readJson(request);
          if (!isTournament(body?.tournament) || body.tournament.id !== tournamentId) {
            return sendJson(response, 400, { error: "A valid tournament with the matching ID is required." });
          }
          const previousTournament = accountTournamentMap.get(tournamentId);
          const normalized = normalizeTournamentPlayerUsernames(
            body.tournament,
            previousTournament,
          );
          if (normalized.error) {
            return sendJson(response, 400, { error: normalized.error });
          }
          const tournament = normalized.tournament;
          accountTournamentMap.set(tournamentId, tournament);
          try {
            await persistAccountTournaments();
          } catch (error) {
            if (previousTournament) accountTournamentMap.set(tournamentId, previousTournament);
            else accountTournamentMap.delete(tournamentId);
            throw error;
          }
          return sendJson(response, 200, { ok: true });
        }

        const previousTournament = accountTournamentMap.get(tournamentId);
        if (previousTournament) {
          accountTournamentMap.delete(tournamentId);
          try {
            await persistAccountTournaments();
          } catch (error) {
            accountTournamentMap.set(tournamentId, previousTournament);
            throw error;
          }
        }
        return sendJson(response, 200, { ok: true });
      }

      if (request.method === "GET" && pathname === "/api/shares/owned") {
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to load your viewer links." });
        }
        const usernameKey = account.username.toLowerCase();
        return sendJson(response, 200, {
          shares: [...shares.values()]
            .filter((share) => share.ownerUsernameKey === usernameKey)
            .map(({ tournament, viewToken, ownerToken }) => ({
              tournamentId: tournament.id,
              viewToken,
              ownerToken,
            })),
        });
      }

      if (request.method === "POST" && pathname === "/api/shares") {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This share request must come from this site." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to create a viewer link." });
        }
        enforceRateLimit(request, "create", 10, 60 * 60 * 1000);
        const body = await readJson(request);
        if (!isTournament(body?.tournament)) {
          return sendJson(response, 400, { error: "A valid tournament is required." });
        }
        const normalized = normalizeTournamentPlayerUsernames(body.tournament);
        if (normalized.error) {
          return sendJson(response, 400, { error: normalized.error });
        }
        const viewToken = randomBytes(24).toString("base64url");
        const ownerToken = randomBytes(32).toString("base64url");
        const share = {
          viewToken,
          ownerToken,
          ownerUsernameKey: account.username.toLowerCase(),
          tournament: normalized.tournament,
          entries: [],
          chatMessages: [],
          chatLocked: false,
          joinedViewers: [],
          registrationOpen: normalized.tournament.matches.length === 0,
          registrations: [],
        };
        shares.set(viewToken, share);
        try {
          await persistShares();
        } catch (error) {
          shares.delete(viewToken);
          throw error;
        }
        await sendNewTeamLinkNotifications(
          normalized.tournament,
          account.username.toLowerCase(),
        );
        return sendJson(response, 201, { viewToken, ownerToken });
      }

      const chatImageRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/chat-images\/([0-9a-f-]{36})$/,
      );
      if (request.method === "GET" && chatImageRoute) {
        const [, viewToken, imageId] = chatImageRoute;
        const share = shares.get(viewToken);
        const imageMessage = share?.chatMessages?.find(
          (message) => message.imageId === imageId,
        );
        const extension = chatImageExtensions[imageMessage?.imageType];
        if (!share || !extension) {
          return sendJson(response, 404, { error: "This chat image is unavailable." });
        }
        let contents;
        try {
          contents = await readFile(
            path.join(chatImagesDirectory, viewToken, `${imageId}.${extension}`),
          );
        } catch (error) {
          if (error.code === "ENOENT") {
            return sendJson(response, 404, { error: "This chat image is unavailable." });
          }
          throw error;
        }
        response.writeHead(200, {
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Content-Type": imageMessage.imageType,
          "Content-Disposition": "inline",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        });
        response.end(contents);
        return;
      }

      const chatSettingsRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/chat-settings$/,
      );
      if (request.method === "PUT" && chatSettingsRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This chat request must come from this site." });
        }
        const [, viewToken] = chatSettingsRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (!canManageShare(request, share)) {
          return sendJson(response, 403, { error: "Only the tournament admin can change chat settings." });
        }
        const body = await readJson(request);
        if (typeof body?.locked !== "boolean") {
          return sendJson(response, 400, { error: "Choose whether chat is locked." });
        }
        const previousLock = share.chatLocked;
        share.chatLocked = body.locked;
        try {
          await persistShares();
        } catch (error) {
          if (previousLock === undefined) delete share.chatLocked;
          else share.chatLocked = previousLock;
          throw error;
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 200, { ok: true });
      }

      const adminChatRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/admin-chat$/,
      );
      if (request.method === "POST" && adminChatRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This chat request must come from this site." });
        }
        const [, viewToken] = adminChatRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (!canManageShare(request, share)) {
          return sendJson(response, 403, { error: "Only the tournament admin can send admin messages." });
        }
        enforceRateLimit(request, `${viewToken}:chat`, 20, 60 * 1000);
        const body = await readJson(request, maxChatRequestBytes);
        const content = typeof body?.content === "string" ? body.content.trim() : "";
        if (content.length > 1000) {
          return sendJson(response, 400, { error: "Chat messages must be 1,000 characters or fewer." });
        }
        if (!content) {
          return sendJson(response, 400, { error: "Write an admin message." });
        }
        const message = {
          id: randomUUID(),
          name: "Tournament admin",
          content,
          createdAt: new Date().toISOString(),
          isAdmin: true,
        };
        const previousMessages = share.chatMessages ?? [];
        const removedMessages = previousMessages.slice(
          0,
          Math.max(0, previousMessages.length + 1 - 500),
        );
        share.chatMessages = [...previousMessages, message].slice(-500);
        try {
          await persistShares();
        } catch (error) {
          share.chatMessages = previousMessages;
          throw error;
        }
        for (const removedMessage of removedMessages) {
          const removedExtension = chatImageExtensions[removedMessage.imageType];
          if (!removedMessage.imageId || !removedExtension) continue;
          try {
            await unlink(
              path.join(
                chatImagesDirectory,
                viewToken,
                `${removedMessage.imageId}.${removedExtension}`,
              ),
            );
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error("Could not remove an expired chat image.", error);
            }
          }
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 201, { ok: true });
      }

      const chatMessageRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/chat\/([0-9a-f-]{36})$/,
      );
      if (
        chatMessageRoute &&
        ["PUT", "DELETE"].includes(request.method ?? "")
      ) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This chat request must come from this site." });
        }
        const [, viewToken, messageId] = chatMessageRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        const account = getAuthenticatedAccount(request);
        const isAdminDelete =
          request.method === "DELETE" && canManageShare(request, share);
        if (!account && !isAdminDelete) {
          return sendJson(response, 401, { error: "Sign in to manage your chat messages." });
        }
        enforceRateLimit(request, `${viewToken}:chat`, 20, 60 * 1000);
        const messages = share.chatMessages ?? [];
        const messageIndex = messages.findIndex((message) => message.id === messageId);
        if (messageIndex < 0) {
          return sendJson(response, 404, { error: "This chat message no longer exists." });
        }
        const message = messages[messageIndex];
        if (
          !isAdminDelete &&
          (!account || message.name.toLowerCase() !== account.username.toLowerCase())
        ) {
          return sendJson(response, 403, { error: "You can only manage your own chat messages." });
        }

        if (request.method === "PUT") {
          const body = await readJson(request);
          const content = typeof body?.content === "string" ? body.content.trim() : "";
          if (content.length > 1000) {
            return sendJson(response, 400, { error: "Chat messages must be 1,000 characters or fewer." });
          }
          if (!content && !message.imageId) {
            return sendJson(response, 400, { error: "A message cannot be empty." });
          }
          const previousMessages = share.chatMessages;
          share.chatMessages = messages.map((entry, index) =>
            index === messageIndex
              ? { ...entry, content, editedAt: new Date().toISOString() }
              : entry,
          );
          try {
            await persistShares();
          } catch (error) {
            share.chatMessages = previousMessages;
            throw error;
          }
          broadcast(viewToken, publicSnapshot(share, accounts));
          return sendJson(response, 200, { ok: true });
        }

        share.chatMessages = messages.filter((_, index) => index !== messageIndex);
        try {
          await persistShares();
        } catch (error) {
          share.chatMessages = messages;
          throw error;
        }
        const extension = chatImageExtensions[message.imageType];
        if (message.imageId && extension) {
          try {
            await unlink(
              path.join(
                chatImagesDirectory,
                viewToken,
                `${message.imageId}.${extension}`,
              ),
            );
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error("Could not remove a deleted chat image.", error);
            }
          }
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 200, { ok: true });
      }

      const chatRoute = pathname.match(/^\/api\/shares\/([A-Za-z0-9_-]+)\/chat$/);
      if (request.method === "POST" && chatRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "This chat request must come from this site." });
        }
        const [, viewToken] = chatRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Create an account or sign in to use the chat." });
        }
        if (share.chatLocked && !canManageShare(request, share)) {
          return sendJson(response, 403, {
            error: "The tournament admin has locked chat. Only the admin can send messages.",
          });
        }
        enforceRateLimit(request, `${viewToken}:chat`, 20, 60 * 1000);
        const body = await readJson(request, maxChatRequestBytes);
        const content = typeof body?.content === "string" ? body.content.trim() : "";
        if (content.length > 1000) {
          return sendJson(response, 400, { error: "Chat messages must be 1,000 characters or fewer." });
        }
        const image = body?.image === undefined ? null : normalizeChatImage(body.image);
        if (body?.image !== undefined && !image) {
          return sendJson(response, 400, {
            error: "Choose a valid JPEG, PNG, or WebP image up to 5 MB.",
          });
        }
        if (!content && !image) {
          return sendJson(response, 400, { error: "Write a message or attach an image." });
        }

        const message = {
          id: randomUUID(),
          name: account.username,
          content,
          createdAt: new Date().toISOString(),
          ...(image
            ? {
                imageId: randomUUID(),
                imageType: image.mimeType,
              }
            : {}),
        };
        let imagePath;
        if (image) {
          const imageDirectory = path.join(chatImagesDirectory, viewToken);
          await mkdir(imageDirectory, { recursive: true, mode: 0o700 });
          imagePath = path.join(
            imageDirectory,
            `${message.imageId}.${chatImageExtensions[image.mimeType]}`,
          );
          await writeFile(imagePath, image.contents, { flag: "wx", mode: 0o600 });
        }

        const previousMessages = share.chatMessages ?? [];
        const removedMessages = previousMessages.slice(
          0,
          Math.max(0, previousMessages.length + 1 - 500),
        );
        share.chatMessages = [...previousMessages, message].slice(-500);
        try {
          await persistShares();
        } catch (error) {
          share.chatMessages = previousMessages;
          if (imagePath) {
            try {
              await unlink(imagePath);
            } catch (cleanupError) {
              if (cleanupError.code !== "ENOENT") {
                console.error("Could not remove an unsaved chat image.", cleanupError);
              }
            }
          }
          throw error;
        }

        for (const removedMessage of removedMessages) {
          const removedExtension = chatImageExtensions[removedMessage.imageType];
          if (!removedMessage.imageId || !removedExtension) continue;
          try {
            await unlink(
              path.join(
                chatImagesDirectory,
                viewToken,
                `${removedMessage.imageId}.${removedExtension}`,
              ),
            );
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error("Could not remove an expired chat image.", error);
            }
          }
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 201, { ok: true });
      }

      const registrationStatusRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/registration$/,
      );
      if (request.method === "GET" && registrationStatusRoute) {
        const [, viewToken] = registrationStatusRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        const account = getAuthenticatedAccount(request);
        if (!account) {
          return sendJson(response, 401, { error: "Sign in to check your team registration." });
        }
        const usernameKey = account.username.toLowerCase();
        return sendJson(response, 200, {
          registrationOpen: share.registrationOpen === true,
          registration:
            share.registrations.find(
              (registration) => registration.username.toLowerCase() === usernameKey,
            ) ?? null,
        });
      }

      const registrationCollectionRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/registrations$/,
      );
      if (registrationCollectionRoute) {
        const [, viewToken] = registrationCollectionRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (request.method === "GET") {
          if (!canManageShare(request, share)) {
            return sendJson(response, 403, {
              error: "Only the tournament admin can view team registrations.",
            });
          }
          return sendJson(response, 200, {
            registrationOpen: share.registrationOpen === true,
            registrations: share.registrations,
          });
        }
        if (request.method === "POST") {
          if (!isSameOriginRequest(request)) {
            return sendJson(response, 403, { error: "Team registration must come from this site." });
          }
          const account = getAuthenticatedAccount(request);
          if (!account) {
            return sendJson(response, 401, { error: "Sign in to register your team." });
          }
          if (!share.registrationOpen || share.tournament.matches.length > 0) {
            return sendJson(response, 409, { error: "Team registration is currently closed." });
          }
          enforceRateLimit(
            request,
            `${viewToken}:registration:${account.username.toLowerCase()}`,
            5,
            60 * 60 * 1000,
          );
          const body = await readJson(request);
          const teamName = typeof body?.teamName === "string" ? body.teamName.trim() : "";
          const gamerName = typeof body?.gamerName === "string" ? body.gamerName.trim() : "";
          const platform = typeof body?.platform === "string" ? body.platform.trim() : "";
          if (!teamName || teamName.length > 60) {
            return sendJson(response, 400, {
              error: "Enter a team name no longer than 60 characters.",
            });
          }
          if (gamerName.length > 60 || platform.length > 60) {
            return sendJson(response, 400, {
              error: "Player and platform details must be 60 characters or fewer.",
            });
          }
          const usernameKey = account.username.toLowerCase();
          if (
            share.registrations.some(
              (registration) => registration.username.toLowerCase() === usernameKey,
            )
          ) {
            return sendJson(response, 409, {
              error: "You already registered for this tournament. Contact the admin to make a change.",
            });
          }
          if (
            share.tournament.teams.some(
              (team) =>
                team.playerUsername?.toLowerCase() === usernameKey,
            )
          ) {
            return sendJson(response, 409, {
              error: "Your account is already linked to a team in this tournament.",
            });
          }
          if (
            share.tournament.teams.some(
              (team) => team.name.trim().toLowerCase() === teamName.toLowerCase(),
            ) ||
            share.registrations.some(
              (registration) =>
                registration.status !== "rejected" &&
                registration.teamName.trim().toLowerCase() === teamName.toLowerCase(),
            )
          ) {
            return sendJson(response, 409, {
              error: `A team named "${teamName}" is already registered.`,
            });
          }
          if (
            ["knockout", "groups-knockout"].includes(share.tournament.format) &&
            share.tournament.teams.length >= 16
          ) {
            return sendJson(response, 409, {
              error: "This tournament has reached its 16-team limit.",
            });
          }
          const registration = {
            id: randomUUID(),
            username: account.username,
            teamName,
            ...(gamerName ? { gamerName } : {}),
            ...(platform ? { platform } : {}),
            status: "pending",
            submittedAt: new Date().toISOString(),
          };
          const previousRegistrations = share.registrations;
          const previousJoinedViewers = share.joinedViewers;
          share.registrations = [...previousRegistrations, registration];
          if (
            !previousJoinedViewers.some(
              (username) => username.toLowerCase() === usernameKey,
            )
          ) {
            share.joinedViewers = [...previousJoinedViewers, account.username];
          }
          try {
            await persistShares();
          } catch (error) {
            share.registrations = previousRegistrations;
            share.joinedViewers = previousJoinedViewers;
            throw error;
          }
          broadcast(viewToken, publicSnapshot(share, accounts));
          return sendJson(response, 201, { registration });
        }
      }

      const registrationSettingsRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/registration-settings$/,
      );
      if (request.method === "PUT" && registrationSettingsRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "Registration settings must come from this site." });
        }
        const [, viewToken] = registrationSettingsRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (!canManageShare(request, share)) {
          return sendJson(response, 403, {
            error: "Only the tournament admin can change registration settings.",
          });
        }
        const body = await readJson(request);
        if (typeof body?.open !== "boolean") {
          return sendJson(response, 400, { error: "Choose whether registration is open." });
        }
        if (body.open && share.tournament.matches.length > 0) {
          return sendJson(response, 409, {
            error: "Delete the fixtures before reopening team registration.",
          });
        }
        const previousRegistrationOpen = share.registrationOpen;
        share.registrationOpen = body.open;
        try {
          await persistShares();
        } catch (error) {
          share.registrationOpen = previousRegistrationOpen;
          throw error;
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 200, { registrationOpen: share.registrationOpen });
      }

      const registrationDecisionRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/registrations\/([0-9a-f-]{36})\/decision$/,
      );
      if (request.method === "POST" && registrationDecisionRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "Registration review must come from this site." });
        }
        const [, viewToken, registrationId] = registrationDecisionRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (!canManageShare(request, share)) {
          return sendJson(response, 403, { error: "Only the tournament admin can review registrations." });
        }
        const registration = share.registrations.find(
          (entry) => entry.id === registrationId,
        );
        if (!registration) {
          return sendJson(response, 404, { error: "This team registration no longer exists." });
        }
        const body = await readJson(request);
        if (body?.decision !== "approve" && body?.decision !== "reject") {
          return sendJson(response, 400, { error: "Choose whether to approve or reject this registration." });
        }
        if (registration.status !== "pending") {
          return sendJson(response, 409, {
            error: "This registration has already been reviewed. Reset it before changing the decision.",
          });
        }
        if (body.decision === "reject") {
          const updatedRegistration = {
            ...registration,
            status: "rejected",
            reviewedAt: new Date().toISOString(),
          };
          await persistRegistrationChange(share, {
            registrations: share.registrations.map((entry) =>
              entry.id === registrationId ? updatedRegistration : entry,
            ),
          });
          broadcast(viewToken, publicSnapshot(share, accounts));
          return sendJson(response, 200, { registration: updatedRegistration });
        }
        if (share.tournament.matches.length > 0) {
          return sendJson(response, 409, {
            error: "Delete the fixtures before approving new teams.",
          });
        }
        const usernameKey = registration.username.toLowerCase();
        if (
          share.tournament.teams.some(
            (team) => team.playerUsername?.toLowerCase() === usernameKey,
          )
        ) {
          return sendJson(response, 409, {
            error: "This account is already linked to a team. Resolve that link before approving this registration.",
          });
        }
        if (
          share.tournament.teams.some(
            (team) => team.name.trim().toLowerCase() === registration.teamName.trim().toLowerCase(),
          )
        ) {
          return sendJson(response, 409, {
            error: `A team named "${registration.teamName}" already exists. Edit or reset the registration first.`,
          });
        }
        if (
          ["knockout", "groups-knockout"].includes(share.tournament.format) &&
          share.tournament.teams.length >= 16
        ) {
          return sendJson(response, 409, {
            error: "This tournament has reached its 16-team limit.",
          });
        }
        const account = accounts.get(usernameKey);
        if (!account) {
          return sendJson(response, 409, {
            error: "The registrant's account is no longer available.",
          });
        }
        const team = {
          id: randomUUID(),
          name: registration.teamName,
          ...(registration.gamerName ? { gamerName: registration.gamerName } : {}),
          ...(registration.platform ? { platform: registration.platform } : {}),
          playerUsername: account.username,
        };
        const tournament = {
          ...share.tournament,
          teams: [...share.tournament.teams, team],
        };
        const updatedRegistration = {
          ...registration,
          status: "approved",
          reviewedAt: new Date().toISOString(),
          teamId: team.id,
        };
        await persistRegistrationChange(share, {
          tournament,
          registrations: share.registrations.map((entry) =>
            entry.id === registrationId ? updatedRegistration : entry,
          ),
        });
        if (share.ownerUsernameKey) {
          await sendNewTeamLinkNotifications(
            tournament,
            share.ownerUsernameKey,
          );
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 200, {
          registration: updatedRegistration,
          tournament,
        });
      }

      const registrationResetRoute = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)\/registrations\/([0-9a-f-]{36})$/,
      );
      if (request.method === "DELETE" && registrationResetRoute) {
        if (!isSameOriginRequest(request)) {
          return sendJson(response, 403, { error: "Registration changes must come from this site." });
        }
        const [, viewToken, registrationId] = registrationResetRoute;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }
        if (!canManageShare(request, share)) {
          return sendJson(response, 403, { error: "Only the tournament admin can reset registrations." });
        }
        const registration = share.registrations.find(
          (entry) => entry.id === registrationId,
        );
        if (!registration) {
          return sendJson(response, 404, { error: "This team registration no longer exists." });
        }
        if (
          registration.status === "approved" &&
          share.tournament.matches.length > 0
        ) {
          return sendJson(response, 409, {
            error: "Delete the fixtures before resetting an approved registration.",
          });
        }
        const previousTournament = share.tournament;
        const tournament =
          registration.status === "approved" && registration.teamId
            ? {
                ...share.tournament,
                teams: share.tournament.teams.filter(
                  (team) => team.id !== registration.teamId,
                ),
              }
            : share.tournament;
        const tournamentChanged = tournament !== previousTournament;
        await persistRegistrationChange(share, {
          tournament,
          registrations: share.registrations.filter(
            (entry) => entry.id !== registrationId,
          ),
        });
        if (tournamentChanged && share.ownerUsernameKey) {
          await sendTournamentUpdateNotifications(
            previousTournament,
            tournament,
            share.ownerUsernameKey,
          );
        }
        broadcast(viewToken, publicSnapshot(share, accounts));
        return sendJson(response, 200, {
          ok: true,
          ...(tournamentChanged ? { tournament } : {}),
        });
      }

      const route = pathname.match(
        /^\/api\/shares\/([A-Za-z0-9_-]+)(?:\/(events|entries|tournament|join|participants))?$/,
      );
      if (
        route &&
        ["POST", "PUT", "DELETE"].includes(request.method ?? "") &&
        !isSameOriginRequest(request)
      ) {
        return sendJson(response, 403, { error: "This share request must come from this site." });
      }
      if (route) {
        const [, viewToken, resource] = route;
        const share = shares.get(viewToken);
        if (!share) {
          return sendJson(response, 404, { error: "This viewer link is invalid or has been revoked." });
        }

        if (request.method === "GET" && !resource) {
          return sendJson(response, 200, publicSnapshot(share, accounts));
        }

        if (request.method === "GET" && resource === "events") {
          response.writeHead(200, {
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "Content-Type": "text/event-stream; charset=utf-8",
            "X-Accel-Buffering": "no",
          });
          response.write(`data: ${JSON.stringify(publicSnapshot(share, accounts))}\n\n`);
          const clients = subscribers.get(viewToken) ?? new Set();
          clients.add(response);
          subscribers.set(viewToken, clients);
          const heartbeat = setInterval(() => response.write(": keepalive\n\n"), 20_000);
          heartbeat.unref();
          response.on("close", () => {
            clearInterval(heartbeat);
            clients.delete(response);
            if (clients.size === 0) subscribers.delete(viewToken);
          });
          return;
        }

        if (resource === "participants" && request.method === "GET") {
          if (!isSameOriginRequest(request) || !canManageShare(request, share)) {
            return sendJson(response, 403, {
              error: "Only the tournament admin can view joined viewers.",
            });
          }
          return sendJson(response, 200, {
            accounts: share.joinedViewers.map((username) => ({ username })),
          });
        }

        if (resource === "join") {
          if (!isSameOriginRequest(request)) {
            return sendJson(response, 403, {
              error: "Joining this tournament must come from this site.",
            });
          }
          const account = getAuthenticatedAccount(request);
          if (!account) {
            return sendJson(response, 401, {
              error: "Sign in to join this tournament.",
            });
          }
          const usernameKey = account.username.toLowerCase();
          const existingIndex = share.joinedViewers.findIndex(
            (username) => username.toLowerCase() === usernameKey,
          );
          if (request.method === "GET") {
            return sendJson(response, 200, { joined: existingIndex >= 0 });
          }
          if (request.method === "POST") {
            enforceRateLimit(request, viewToken, 10, 60 * 1000);
            if (existingIndex >= 0) {
              return sendJson(response, 200, { joined: true });
            }
            const previousJoinedViewers = share.joinedViewers;
            share.joinedViewers = [...previousJoinedViewers, account.username];
            try {
              await persistShares();
            } catch (error) {
              share.joinedViewers = previousJoinedViewers;
              throw error;
            }
            return sendJson(response, 201, { joined: true });
          }
          if (request.method === "DELETE") {
            if (
              share.registrations.some(
                (registration) =>
                  registration.username.toLowerCase() === usernameKey,
              )
            ) {
              return sendJson(response, 409, {
                error: "Contact the tournament admin to reset your team registration before leaving.",
              });
            }
            if (existingIndex < 0) {
              return sendJson(response, 200, { joined: false });
            }
            const previousJoinedViewers = share.joinedViewers;
            share.joinedViewers = previousJoinedViewers.filter(
              (_, index) => index !== existingIndex,
            );
            try {
              await persistShares();
            } catch (error) {
              share.joinedViewers = previousJoinedViewers;
              throw error;
            }
            return sendJson(response, 200, { joined: false });
          }
        }

        if (request.method === "PUT" && resource === "tournament") {
          if (!canManageShare(request, share)) {
            return sendJson(response, 403, { error: "Only the tournament admin can publish updates." });
          }
          const body = await readJson(request);
          if (!isTournament(body?.tournament) || body.tournament.id !== share.tournament.id) {
            return sendJson(response, 400, { error: "The updated tournament is invalid." });
          }
          const previousTournament = share.tournament;
          const normalized = normalizeTournamentPlayerUsernames(
            body.tournament,
            previousTournament,
          );
          if (normalized.error) {
            return sendJson(response, 400, { error: normalized.error });
          }
          share.tournament = normalized.tournament;
          const previousRegistrationOpen = share.registrationOpen;
          if (normalized.tournament.matches.length > 0) {
            share.registrationOpen = false;
          }
          try {
            await persistShares();
          } catch (error) {
            share.tournament = previousTournament;
            share.registrationOpen = previousRegistrationOpen;
            throw error;
          }
          if (share.ownerUsernameKey) {
            await sendTournamentUpdateNotifications(
              previousTournament,
              normalized.tournament,
              share.ownerUsernameKey,
            );
          }
          broadcast(viewToken, publicSnapshot(share, accounts));
          return sendJson(response, 200, { ok: true });
        }

        if (request.method === "POST" && resource === "entries") {
          if (!isSameOriginRequest(request)) {
            return sendJson(response, 403, { error: "This response must come from this site." });
          }
          const account = getAuthenticatedAccount(request);
          if (!account) {
            return sendJson(response, 401, {
              error: "Create an account or sign in to comment and react.",
            });
          }
          enforceRateLimit(request, viewToken, 20, 60 * 1000);
          const body = await readJson(request);
          const previousEntries = share.entries.slice();
          if (body?.kind === "comment") {
            const content =
              typeof body.content === "string" ? body.content.trim().slice(0, 500) : "";
            if (!content) {
              return sendJson(response, 400, { error: "Write a comment before posting." });
            }
            share.entries.push({
              id: randomUUID(),
              kind: "comment",
              tournamentId: share.tournament.id,
              name: account.username,
              content,
              createdAt: new Date().toISOString(),
            });
          } else if (body?.kind === "reaction" && allowedReactions.has(body.content)) {
            share.entries.push({
              id: randomUUID(),
              kind: "reaction",
              tournamentId: share.tournament.id,
              name: account.username,
              content: body.content,
              createdAt: new Date().toISOString(),
            });
          } else {
            return sendJson(response, 400, { error: "Choose a valid comment or reaction." });
          }
          if (share.entries.length > 500) share.entries.splice(0, share.entries.length - 500);
          try {
            await persistShares();
          } catch (error) {
            share.entries = previousEntries;
            throw error;
          }
          broadcast(viewToken, publicSnapshot(share, accounts));
          return sendJson(response, 201, { ok: true });
        }

        if (request.method === "DELETE" && !resource) {
          if (!canManageShare(request, share)) {
            return sendJson(response, 403, { error: "Only the tournament admin can revoke this link." });
          }
          shares.delete(viewToken);
          try {
            await persistShares();
          } catch (error) {
            shares.set(viewToken, share);
            throw error;
          }
          const clients = subscribers.get(viewToken);
          if (clients) {
            for (const client of clients) {
              client.write(`data: ${JSON.stringify({ revoked: true })}\n\n`);
              client.end();
            }
            subscribers.delete(viewToken);
          }
          const liveRoom = liveRooms.get(viewToken);
          if (liveRoom) {
            for (const client of liveRoom.clients.values()) {
              sendLiveMessage(client, { type: "room_closed" });
              client.socket.close(1008, "Viewer link revoked");
            }
            liveRooms.delete(viewToken);
          }
          return sendJson(response, 200, { ok: true });
        }
      }

      if (request.method !== "GET") {
        return sendJson(response, 404, { error: "Not found." });
      }
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        return sendJson(response, 404, { error: "Not found." });
      }
      const decodedPath = decodeURIComponent(pathname);
      const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
      const resolvedDistDirectory = path.resolve(distDirectory);
      let filePath = path.resolve(resolvedDistDirectory, relativePath);
      const insideDist =
        filePath === resolvedDistDirectory ||
        filePath.startsWith(`${resolvedDistDirectory}${path.sep}`);
      if (!insideDist) return sendJson(response, 404, { error: "Not found." });

      let fileContents;
      try {
        fileContents = await readFile(filePath);
      } catch (error) {
        if (error.code !== "ENOENT" || path.extname(relativePath)) {
          return sendJson(response, 404, { error: "Not found." });
        }
        filePath = path.join(distDirectory, "index.html");
        fileContents = await readFile(filePath);
      }
      const contentTypes = {
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".ico": "image/x-icon",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json; charset=utf-8",
      };
      response.writeHead(200, {
        "Cache-Control": path.basename(filePath) === "index.html" ? "no-cache" : "public, max-age=31536000, immutable",
        "Content-Type": contentTypes[path.extname(filePath)] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(fileContents);
    } catch (error) {
      console.error("Shared tournament request failed.", error);
      if (!response.headersSent) {
        sendJson(response, error.statusCode ?? 500, {
          error: error.statusCode ? error.message : "The shared tournament service failed.",
        });
      } else {
        response.end();
      }
    }
  });

  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 128_000,
  });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = url.pathname.match(/^\/api\/shares\/([A-Za-z0-9_-]+)\/live$/);
    if (!route || !isSameOriginRequest(request)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      handleLiveConnection(webSocket, route[1], request);
    });
  });

  return { server, ready };
}

const entryPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entryPath) {
  const { server, ready } = createSharedTournamentServer();
  const port = Number(process.env.PORT ?? 3001);
  ready
    .then(() => {
      server.listen(port, () => {
        console.log(`Shared tournament service listening on port ${port}.`);
      });
    })
    .catch((error) => {
      console.error("Could not load shared tournament data.", error);
      process.exitCode = 1;
    });
}
