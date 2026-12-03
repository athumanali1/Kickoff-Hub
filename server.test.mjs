import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { WebSocket } from "ws";
import { createSharedTournamentServer } from "./server.mjs";

const activeSockets = new Set();
const activeServers = new Set();
const temporaryDirectories = new Set();

after(async () => {
  for (const socket of activeSockets) socket.close();
  await Promise.all(
    [...activeServers].map(
      (server) =>
        new Promise((resolve) => {
          if (!server.listening) return resolve();
          server.close(resolve);
        }),
    ),
  );
  await Promise.all(
    [...temporaryDirectories].map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function startHarness(directory, serverOptions = {}) {
  const { server, ready } = createSharedTournamentServer({
    dataFile: path.join(directory, "shares.json"),
    chatImagesDirectory: path.join(directory, "chat-images"),
    profileImagesDirectory: path.join(directory, "profile-images"),
    accountsFile: path.join(directory, "viewer-accounts.json"),
    tournamentsFile: path.join(directory, "account-tournaments.json"),
    pushSubscriptionsFile: path.join(directory, "push-subscriptions.json"),
    vapidKeysFile: path.join(directory, "web-push-vapid.json"),
    distDirectory: path.join(directory, "dist"),
    ...serverOptions,
  });
  activeServers.add(server);
  await ready;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return { baseUrl: `http://127.0.0.1:${address.port}`, server, directory };
}

async function createHarness(serverOptions = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "kickoff-hub-test-"));
  temporaryDirectories.add(directory);
  return startHarness(directory, serverOptions);
}

test("serves the install manifest and app icons with PWA content types", async () => {
  const { baseUrl, directory } = await createHarness();
  const distDirectory = path.join(directory, "dist");
  const iconsDirectory = path.join(distDirectory, "icons");
  await mkdir(iconsDirectory, { recursive: true });
  await writeFile(
    path.join(distDirectory, "manifest.webmanifest"),
    JSON.stringify({ name: "Kickoff Hub" }),
  );
  await writeFile(path.join(iconsDirectory, "kickoff-192.png"), Buffer.from([0]));

  const manifestResponse = await fetch(`${baseUrl}/manifest.webmanifest`);
  const iconResponse = await fetch(`${baseUrl}/icons/kickoff-192.png`);

  assert.match(manifestResponse.headers.get("content-type") ?? "", /application\/manifest\+json/);
  assert.match(iconResponse.headers.get("content-type") ?? "", /^image\/png/);
});

function makeTournament(id = "cup-1", name = "Community Cup") {
  return {
    id,
    name,
    teams: [{ id: "team-1", name: "Rovers" }],
    stages: [],
    matches: [],
  };
}

async function createShare(baseUrl) {
  const owner = await registerViewer(baseUrl, "TournamentAdmin");
  const response = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament: makeTournament() }),
  });
  assert.equal(response.status, 201);
  return { ...(await response.json()), ownerCookie: owner.cookie };
}

async function registerViewer(baseUrl, username = "TestViewer") {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: "A-long-test-password-123" }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get("set-cookie");
  assert(cookie);
  return { cookie: cookie.split(";")[0], user: await response.json() };
}

function connectRoom(baseUrl, token, cookie) {
  const socketUrl = `${baseUrl.replace(/^http/, "ws")}/api/shares/${token}/live`;
  const socket = new WebSocket(
    socketUrl,
    cookie ? { headers: { Cookie: cookie } } : {},
  );
  activeSockets.add(socket);
  const messages = [];
  const waiters = [];

  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    const waiterIndex = waiters.findIndex((waiter) => waiter.type === message.type);
    if (waiterIndex >= 0) {
      const [waiter] = waiters.splice(waiterIndex, 1);
      clearTimeout(waiter.timeout);
      waiter.resolve(message);
    } else {
      messages.push(message);
    }
  });
  socket.on("close", () => activeSockets.delete(socket));

  return {
    socket,
    async next(type) {
      const messageIndex = messages.findIndex((message) => message.type === type);
      if (messageIndex >= 0) return messages.splice(messageIndex, 1)[0];
      return new Promise((resolve, reject) => {
        const waiter = {
          type,
          resolve,
          timeout: setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(new Error(`Timed out waiting for live room message: ${type}`));
          }, 3000),
        };
        waiters.push(waiter);
      });
    },
    send(message) {
      socket.send(JSON.stringify(message));
    },
    async join(role, ownerToken, name) {
      const connected = await this.next("connected");
      this.send({ type: "join", role, ownerToken, name });
      const joined = await this.next("joined");
      assert.equal(typeof connected.clientId, "string");
      return joined;
    },
  };
}

test("viewer accounts register, sign in, and reject duplicate usernames", async () => {
  const { baseUrl } = await createHarness();
  const account = await registerViewer(baseUrl, "PlayerOne");
  assert.equal(account.user.user.username, "PlayerOne");

  const currentResponse = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: account.cookie },
  });
  assert.deepEqual(await currentResponse.json(), {
    user: { username: "PlayerOne" },
  });

  const duplicateResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "playerone",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(duplicateResponse.status, 409);

  const shortPasswordResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "ShortPass", password: "abcde" }),
  });
  assert.equal(shortPasswordResponse.status, 400);

  const unrestrictedPassword = " p!a? ";
  const sixCharacterPasswordResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "FlexiblePass",
      password: unrestrictedPassword,
    }),
  });
  assert.equal(sixCharacterPasswordResponse.status, 201);

  const unrestrictedLoginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "FlexiblePass",
      password: unrestrictedPassword,
    }),
  });
  assert.equal(unrestrictedLoginResponse.status, 200);

  await fetch(`${baseUrl}/api/auth/logout`, {
    method: "POST",
    headers: { Cookie: account.cookie },
  });
  const invalidLoginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "PlayerOne", password: "wrong-password" }),
  });
  assert.equal(invalidLoginResponse.status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "playerone",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(loginResponse.status, 200);
  assert.match(loginResponse.headers.get("set-cookie"), /HttpOnly; SameSite=Lax/);
});

test("profile photos persist, appear in public activity, and can be removed", async () => {
  const firstHarness = await createHarness();
  let baseUrl = firstHarness.baseUrl;
  const share = await createShare(baseUrl);
  const viewer = await registerViewer(baseUrl, "PhotoViewer");
  const unauthenticatedUpload = await fetch(`${baseUrl}/api/auth/avatar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: { mimeType: "image/png", data: "aGVsbG8=" } }),
  });
  assert.equal(unauthenticatedUpload.status, 401);

  const invalidImageUpload = await fetch(`${baseUrl}/api/auth/avatar`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ image: { mimeType: "image/png", data: "aGVsbG8=" } }),
  });
  assert.equal(invalidImageUpload.status, 400);

  const imageData =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zMcAAAAASUVORK5CYII=";
  const uploadResponse = await fetch(`${baseUrl}/api/auth/avatar`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({
      image: { mimeType: "image/png", data: imageData },
    }),
  });
  assert.equal(uploadResponse.status, 200);
  const { user: uploadedUser } = await uploadResponse.json();
  assert.equal(uploadedUser.username, "PhotoViewer");
  assert.match(uploadedUser.avatarUrl, /^\/api\/accounts\/PhotoViewer\/avatar\/[0-9a-f-]{36}$/);

  const linkedTournament = {
    ...makeTournament(),
    teams: [{ id: "team-1", name: "Rovers", playerUsername: "PhotoViewer" }],
  };
  const linkResponse = await fetch(
    `${baseUrl}/api/shares/${share.viewToken}/tournament`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: share.ownerCookie,
      },
      body: JSON.stringify({ tournament: linkedTournament }),
    },
  );
  assert.equal(linkResponse.status, 200);

  await new Promise((resolve) => firstHarness.server.close(resolve));
  const restartedHarness = await startHarness(firstHarness.directory);
  baseUrl = restartedHarness.baseUrl;
  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "PhotoViewer",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(loginResponse.status, 200);
  const loginPayload = await loginResponse.json();
  assert.equal(loginPayload.user.avatarUrl, uploadedUser.avatarUrl);
  const viewerCookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const imageResponse = await fetch(`${baseUrl}${uploadedUser.avatarUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), Buffer.from(imageData, "base64"));

  for (const [resource, payload] of [
    ["entries", { kind: "comment", content: "Hello from my profile" }],
    ["chat", { content: "Chat with my profile" }],
  ]) {
    const response = await fetch(`${baseUrl}/api/shares/${share.viewToken}/${resource}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: viewerCookie,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 201);
  }
  const snapshot = await fetch(`${baseUrl}/api/shares/${share.viewToken}`).then((r) => r.json());
  assert.equal(snapshot.tournament.teams[0].playerAvatarUrl, uploadedUser.avatarUrl);
  assert.equal("playerUsername" in snapshot.tournament.teams[0], false);
  assert.equal(snapshot.entries[0].avatarUrl, uploadedUser.avatarUrl);
  assert.equal(snapshot.chatMessages[0].avatarUrl, uploadedUser.avatarUrl);

  const removeResponse = await fetch(`${baseUrl}/api/auth/avatar`, {
    method: "DELETE",
    headers: { Cookie: viewerCookie },
  });
  assert.equal(removeResponse.status, 200);
  assert.deepEqual((await removeResponse.json()).user, { username: "PhotoViewer" });
  assert.equal((await fetch(`${baseUrl}${uploadedUser.avatarUrl}`)).status, 404);
  const updatedSnapshot = await fetch(`${baseUrl}/api/shares/${share.viewToken}`).then((r) => r.json());
  assert.equal("playerAvatarUrl" in updatedSnapshot.tournament.teams[0], false);
  assert.equal("avatarUrl" in updatedSnapshot.entries[0], false);
  assert.equal("avatarUrl" in updatedSnapshot.chatMessages[0], false);
});

test("profile photos are isolated between signed-in accounts", async () => {
  const { baseUrl } = await createHarness();
  const rama = await registerViewer(baseUrl, "Rama");
  await registerViewer(baseUrl, "Njama");
  const uploadResponse = await fetch(`${baseUrl}/api/auth/avatar`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: rama.cookie,
    },
    body: JSON.stringify({
      image: {
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zMcAAAAASUVORK5CYII=",
      },
    }),
  });
  assert.equal(uploadResponse.status, 200);
  const ramaAvatarUrl = (await uploadResponse.json()).user.avatarUrl;

  const njamaLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "Njama",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(njamaLogin.status, 200);
  const njamaCookie = njamaLogin.headers.get("set-cookie").split(";")[0];
  assert.deepEqual(await njamaLogin.json(), { user: { username: "Njama" } });

  const currentAccount = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: njamaCookie },
  });
  assert.deepEqual(await currentAccount.json(), { user: { username: "Njama" } });

  const ramaLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "Rama",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(ramaLogin.status, 200);
  assert.equal((await ramaLogin.json()).user.avatarUrl, ramaAvatarUrl);
});

test("login throttling for one username does not block other accounts", async () => {
  const { baseUrl } = await createHarness();
  const targetedAccount = await registerViewer(baseUrl, "TargetedPlayer");
  const otherAccount = await registerViewer(baseUrl, "OtherPlayer");
  const targetedUsername = targetedAccount.user.user.username;

  for (let attempt = 0; attempt < 11; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: targetedUsername,
        password: "incorrect-password",
      }),
    });
    assert.equal(response.status, attempt < 10 ? 401 : 429);
  }

  const otherLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: otherAccount.user.user.username,
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(otherLogin.status, 200);
});

test("player account search requires sign-in and returns matching username prefixes", async () => {
  const { baseUrl } = await createHarness();
  await registerViewer(baseUrl, "ClubAdmin");
  await registerViewer(baseUrl, "Arsenal");
  await registerViewer(baseUrl, "ArsenalFan");
  await registerViewer(baseUrl, "Barcelona");

  const unauthenticatedResponse = await fetch(
    `${baseUrl}/api/accounts/search?q=ars`,
  );
  assert.equal(unauthenticatedResponse.status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "ClubAdmin", password: "A-long-test-password-123" }),
  });
  assert.equal(loginResponse.status, 200);
  const cookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const shortQueryResponse = await fetch(
    `${baseUrl}/api/accounts/search?q=ar`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(shortQueryResponse.status, 400);

  const searchResponse = await fetch(
    `${baseUrl}/api/accounts/search?q=ARS`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(searchResponse.status, 200);
  assert.deepEqual(await searchResponse.json(), {
    accounts: [{ username: "Arsenal" }, { username: "ArsenalFan" }],
  });
});

test("viewers can navigate only to tournaments they joined", async () => {
  const { baseUrl } = await createHarness();
  const credentials = await createShare(baseUrl);
  const joinedViewer = await registerViewer(baseUrl, "JoinedViewer");
  const otherViewer = await registerViewer(baseUrl, "OtherViewer");

  const anonymousResponse = await fetch(`${baseUrl}/api/viewer/participations`);
  assert.equal(anonymousResponse.status, 401);

  const emptyResponse = await fetch(`${baseUrl}/api/viewer/participations`, {
    headers: { Cookie: joinedViewer.cookie },
  });
  assert.deepEqual((await emptyResponse.json()).tournaments, []);

  const joinResponse = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/join`,
    {
      method: "POST",
      headers: { Cookie: joinedViewer.cookie },
    },
  );
  assert.equal(joinResponse.status, 201);

  const joinedResponse = await fetch(`${baseUrl}/api/viewer/participations`, {
    headers: { Cookie: joinedViewer.cookie },
  });
  const joinedPayload = await joinedResponse.json();
  assert.deepEqual(joinedPayload.tournaments, [
    { viewToken: credentials.viewToken, tournament: makeTournament() },
  ]);
  assert.equal("ownerToken" in joinedPayload.tournaments[0], false);

  const otherViewerResponse = await fetch(`${baseUrl}/api/viewer/participations`, {
    headers: { Cookie: otherViewer.cookie },
  });
  assert.deepEqual((await otherViewerResponse.json()).tournaments, []);

  const publicSnapshot = await fetch(`${baseUrl}/api/shares/${credentials.viewToken}`);
  const publicPayload = await publicSnapshot.json();
  assert.equal("joinedViewers" in publicPayload, false);

  const leaveResponse = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/join`,
    {
      method: "DELETE",
      headers: { Cookie: joinedViewer.cookie },
    },
  );
  assert.equal(leaveResponse.status, 200);
  const leftResponse = await fetch(`${baseUrl}/api/viewer/participations`, {
    headers: { Cookie: joinedViewer.cookie },
  });
  assert.deepEqual((await leftResponse.json()).tournaments, []);
});

test("team registrations are one per account, admin-reviewed, synchronized, and fixture-locked", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "TeamRegAdmin");
  const viewer = await registerViewer(baseUrl, "TeamRegPlayer");
  const tournament = makeTournament();

  const saveTournamentResponse = await fetch(
    `${baseUrl}/api/tournaments/${tournament.id}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ tournament }),
    },
  );
  assert.equal(saveTournamentResponse.status, 200);

  const createShareResponse = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament }),
  });
  assert.equal(createShareResponse.status, 201);
  const { viewToken } = await createShareResponse.json();
  const registrationSettingsUrl =
    `${baseUrl}/api/shares/${viewToken}/registration-settings`;
  const closeRegistrationResponse = await fetch(registrationSettingsUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
      Origin: baseUrl,
    },
    body: JSON.stringify({ open: false }),
  });
  assert.equal(closeRegistrationResponse.status, 200);
  const openRegistrationResponse = await fetch(registrationSettingsUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
      Origin: baseUrl,
    },
    body: JSON.stringify({ open: true }),
  });
  assert.equal(openRegistrationResponse.status, 200);
  assert.equal((await openRegistrationResponse.json()).registrationOpen, true);

  const originHeaders = {
    "Content-Type": "application/json",
    Cookie: viewer.cookie,
    Origin: baseUrl,
  };
  const registrationResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations`,
    {
      method: "POST",
      headers: originHeaders,
      body: JSON.stringify({
        teamName: "Harbor United",
        gamerName: "HarborPlayer",
        platform: "PC",
      }),
    },
  );
  assert.equal(registrationResponse.status, 201);
  const { registration } = await registrationResponse.json();
  assert.equal(registration.status, "pending");

  const duplicateResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations`,
    {
      method: "POST",
      headers: originHeaders,
      body: JSON.stringify({ teamName: "Another Name" }),
    },
  );
  assert.equal(duplicateResponse.status, 409);

  const forbiddenReviewResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations/${registration.id}/decision`,
    {
      method: "POST",
      headers: originHeaders,
      body: JSON.stringify({ decision: "approve" }),
    },
  );
  assert.equal(forbiddenReviewResponse.status, 403);

  const adminRegistrationsResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations`,
    { headers: { Cookie: owner.cookie } },
  );
  assert.equal(adminRegistrationsResponse.status, 200);
  assert.equal((await adminRegistrationsResponse.json()).registrations.length, 1);

  const approveResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations/${registration.id}/decision`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
        Origin: baseUrl,
      },
      body: JSON.stringify({ decision: "approve" }),
    },
  );
  assert.equal(approveResponse.status, 200);
  const approved = await approveResponse.json();
  assert.equal(approved.registration.status, "approved");
  const registeredTeam = approved.tournament.teams.find(
    (team) => team.id === approved.registration.teamId,
  );
  assert.equal(registeredTeam.playerUsername, viewer.user.user.username);
  assert.equal(registeredTeam.gamerName, "HarborPlayer");

  const synchronizedTournamentResponse = await fetch(
    `${baseUrl}/api/tournaments`,
    { headers: { Cookie: owner.cookie } },
  );
  const synchronizedTournaments =
    (await synchronizedTournamentResponse.json()).tournaments;
  assert.equal(synchronizedTournaments[0].teams.length, 2);
  assert.equal(
    synchronizedTournaments[0].teams[1].playerUsername,
    viewer.user.user.username,
  );

  const leaveWhileRegisteredResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/join`,
    { method: "DELETE", headers: { Cookie: viewer.cookie } },
  );
  assert.equal(leaveWhileRegisteredResponse.status, 409);

  const resetResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations/${registration.id}`,
    {
      method: "DELETE",
      headers: { Cookie: owner.cookie, Origin: baseUrl },
    },
  );
  assert.equal(resetResponse.status, 200);
  const viewerRegistrationResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registration`,
    { headers: { Cookie: viewer.cookie } },
  );
  assert.equal((await viewerRegistrationResponse.json()).registration, null);

  const resubmissionResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations`,
    {
      method: "POST",
      headers: originHeaders,
      body: JSON.stringify({ teamName: "Harbor United" }),
    },
  );
  assert.equal(resubmissionResponse.status, 201);
  const resubmission = (await resubmissionResponse.json()).registration;
  const secondApprovalResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations/${resubmission.id}/decision`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
        Origin: baseUrl,
      },
      body: JSON.stringify({ decision: "approve" }),
    },
  );
  assert.equal(secondApprovalResponse.status, 200);
  const secondApproval = await secondApprovalResponse.json();
  const tournamentWithFixtures = {
    ...secondApproval.tournament,
    stages: [{ id: "league", type: "league" }],
    matches: [
      {
        id: "match-1",
        stageId: "league",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: secondApproval.registration.teamId,
        status: "scheduled",
        homeScore: null,
        awayScore: null,
      },
    ],
  };
  const publishFixturesResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/tournament`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ tournament: tournamentWithFixtures }),
    },
  );
  assert.equal(publishFixturesResponse.status, 200);

  const closedSnapshotResponse = await fetch(`${baseUrl}/api/shares/${viewToken}`);
  assert.equal((await closedSnapshotResponse.json()).registrationOpen, false);
  const reopenResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registration-settings`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
        Origin: baseUrl,
      },
      body: JSON.stringify({ open: true }),
    },
  );
  assert.equal(reopenResponse.status, 409);
  const resetAfterFixturesResponse = await fetch(
    `${baseUrl}/api/shares/${viewToken}/registrations/${resubmission.id}`,
    {
      method: "DELETE",
      headers: { Cookie: owner.cookie, Origin: baseUrl },
    },
  );
  assert.equal(resetAfterFixturesResponse.status, 409);
});

test("account tournaments and viewer links are isolated by signed-in account", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "CloudOwner");
  const otherAccount = await registerViewer(baseUrl, "OtherOwner");
  const savedTournament = makeTournament();

  const saveResponse = await fetch(`${baseUrl}/api/tournaments/${savedTournament.id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament: savedTournament }),
  });
  assert.equal(saveResponse.status, 200);

  const ownerTournaments = await fetch(`${baseUrl}/api/tournaments`, {
    headers: { Cookie: owner.cookie },
  });
  assert.deepEqual((await ownerTournaments.json()).tournaments, [savedTournament]);
  const otherTournaments = await fetch(`${baseUrl}/api/tournaments`, {
    headers: { Cookie: otherAccount.cookie },
  });
  assert.deepEqual((await otherTournaments.json()).tournaments, []);

  const unauthorizedDelete = await fetch(
    `${baseUrl}/api/tournaments/${savedTournament.id}`,
    { method: "DELETE", headers: { Cookie: otherAccount.cookie } },
  );
  assert.equal(unauthorizedDelete.status, 200);
  const ownerAfterDelete = await fetch(`${baseUrl}/api/tournaments`, {
    headers: { Cookie: owner.cookie },
  });
  assert.deepEqual((await ownerAfterDelete.json()).tournaments, [savedTournament]);

  const createShareResponse = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament: savedTournament }),
  });
  assert.equal(createShareResponse.status, 201);
  const ownedShare = await fetch(`${baseUrl}/api/shares/owned`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal((await ownedShare.json()).shares.length, 1);
  const otherOwnedShares = await fetch(`${baseUrl}/api/shares/owned`, {
    headers: { Cookie: otherAccount.cookie },
  });
  assert.deepEqual((await otherOwnedShares.json()).shares, []);
});

test("linked viewers can load current tournament details and identify their own teams", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "LinkedTournamentOwner");
  const player = await registerViewer(baseUrl, "LinkedTournamentPlayer");
  const otherViewer = await registerViewer(baseUrl, "UnlinkedTournamentViewer");
  const tournament = {
    ...makeTournament(),
    status: "running",
    teams: [
      { id: "team-1", name: "Rovers", playerUsername: player.user.user.username },
      { id: "team-2", name: "Harbor United" },
    ],
    stages: [{ id: "league", type: "league", teamIds: ["team-1", "team-2"] }],
    matches: [
      {
        id: "match-1",
        stageId: "league",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "scheduled",
        homeScore: null,
        awayScore: null,
      },
    ],
  };
  const saveResponse = await fetch(`${baseUrl}/api/tournaments/${tournament.id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament }),
  });
  assert.equal(saveResponse.status, 200);

  const linkedResponse = await fetch(
    `${baseUrl}/api/viewer/tournaments/${tournament.id}`,
    { headers: { Cookie: player.cookie } },
  );
  assert.equal(linkedResponse.status, 200);
  const linkedDetails = (await linkedResponse.json()).linkedTournament;
  assert.deepEqual(linkedDetails.myTeamIds, ["team-1"]);
  assert.equal(linkedDetails.tournament.matches[0].id, "match-1");
  assert.equal("playerUsername" in linkedDetails.tournament.teams[0], false);

  const unrelatedResponse = await fetch(
    `${baseUrl}/api/viewer/tournaments/${tournament.id}`,
    { headers: { Cookie: otherViewer.cookie } },
  );
  assert.equal(unrelatedResponse.status, 200);
  assert.equal((await unrelatedResponse.json()).linkedTournament, null);

  const unauthorizedResponse = await fetch(
    `${baseUrl}/api/viewer/tournaments/${tournament.id}`,
  );
  assert.equal(unauthorizedResponse.status, 401);
});

test("a viewer can be linked to only one team within each tournament", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "TeamLinkOwner");
  const firstViewer = await registerViewer(baseUrl, "FirstTeamViewer");
  const secondViewer = await registerViewer(baseUrl, "SecondTeamViewer");
  const tournament = {
    ...makeTournament(),
    teams: [
      { id: "team-1", name: "Rovers", playerUsername: firstViewer.user.user.username },
      { id: "team-2", name: "Harbor United", playerUsername: firstViewer.user.user.username.toLowerCase() },
    ],
  };
  const save = (nextTournament) =>
    fetch(`${baseUrl}/api/tournaments/${nextTournament.id}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ tournament: nextTournament }),
    });

  const duplicateLinkResponse = await save(tournament);
  assert.equal(duplicateLinkResponse.status, 400);
  assert.match((await duplicateLinkResponse.json()).error, /only one team/i);

  const validTournament = {
    ...tournament,
    teams: [
      tournament.teams[0],
      { ...tournament.teams[1], playerUsername: secondViewer.user.user.username },
    ],
  };
  assert.equal((await save(validTournament)).status, 200);

  const reassignedTournament = {
    ...validTournament,
    teams: [
      { ...validTournament.teams[0], playerUsername: secondViewer.user.user.username },
      validTournament.teams[1],
    ],
  };
  const duplicateReassignmentResponse = await save(reassignedTournament);
  assert.equal(duplicateReassignmentResponse.status, 400);

  const movedLinkTournament = {
    ...reassignedTournament,
    teams: [
      reassignedTournament.teams[0],
      { id: "team-2", name: "Harbor United" },
    ],
  };
  assert.equal((await save(movedLinkTournament)).status, 200);

  const otherTournament = {
    ...movedLinkTournament,
    id: "cup-2",
    teams: [
      { id: "team-3", name: "City", playerUsername: secondViewer.user.user.username },
    ],
  };
  assert.equal((await save(otherTournament)).status, 200);

  const fixtureTournament = {
    ...movedLinkTournament,
    matches: [
      {
        id: "match-1",
        stageId: "league",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "scheduled",
        homeScore: null,
        awayScore: null,
      },
    ],
  };
  assert.equal((await save(fixtureTournament)).status, 200);
  const switchedAfterFixtures = {
    ...fixtureTournament,
    teams: [
      { ...fixtureTournament.teams[0], playerUsername: firstViewer.user.user.username },
      fixtureTournament.teams[1],
    ],
  };
  const lockedAccountUpdate = await save(switchedAfterFixtures);
  assert.equal(lockedAccountUpdate.status, 400);
  assert.match((await lockedAccountUpdate.json()).error, /after fixtures/i);

  const unlinkedAfterFixtures = {
    ...fixtureTournament,
    teams: [{ id: "team-1", name: "Rovers" }, fixtureTournament.teams[1]],
  };
  assert.equal((await save(unlinkedAfterFixtures)).status, 400);

  const shareResponse = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament: fixtureTournament }),
  });
  assert.equal(shareResponse.status, 201);
  const { viewToken } = await shareResponse.json();
  const lockedShareUpdate = await fetch(
    `${baseUrl}/api/shares/${viewToken}/tournament`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ tournament: switchedAfterFixtures }),
    },
  );
  assert.equal(lockedShareUpdate.status, 400);
  assert.match((await lockedShareUpdate.json()).error, /after fixtures/i);
});

test("viewer comments and reactions stay attached to their individual tournaments", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "ActivityOwner");
  const viewer = await registerViewer(baseUrl, "ActivityViewer");
  const tournaments = [
    makeTournament("cup-1", "First Cup"),
    makeTournament("cup-2", "Second Cup"),
  ];
  const shares = [];

  for (const tournament of tournaments) {
    const response = await fetch(`${baseUrl}/api/shares`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ tournament }),
    });
    assert.equal(response.status, 201);
    shares.push(await response.json());
  }

  const entries = [
    { kind: "comment", content: "Comment for the first tournament" },
    { kind: "reaction", content: "🔥" },
  ];
  for (let index = 0; index < shares.length; index += 1) {
    const response = await fetch(
      `${baseUrl}/api/shares/${shares[index].viewToken}/entries`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: viewer.cookie,
        },
        body: JSON.stringify(entries[index]),
      },
    );
    assert.equal(response.status, 201);
  }

  const snapshots = await Promise.all(
    shares.map(async (share) => {
      const response = await fetch(`${baseUrl}/api/shares/${share.viewToken}`);
      return response.json();
    }),
  );
  assert.deepEqual(
    snapshots.map((snapshot) => ({
      tournamentId: snapshot.tournament.id,
      entryTournamentIds: snapshot.entries.map((entry) => entry.tournamentId),
      contents: snapshot.entries.map((entry) => entry.content),
    })),
    [
      {
        tournamentId: "cup-1",
        entryTournamentIds: ["cup-1"],
        contents: ["Comment for the first tournament"],
      },
      {
        tournamentId: "cup-2",
        entryTournamentIds: ["cup-2"],
        contents: ["🔥"],
      },
    ],
  );
});

test("viewer chat requires sign-in and stores validated images separately from snapshots", async () => {
  const { baseUrl } = await createHarness();
  const owner = await registerViewer(baseUrl, "ChatOwner");
  const viewer = await registerViewer(baseUrl, "ChatViewer");
  const otherViewer = await registerViewer(baseUrl, "OtherChatViewer");
  const shareResponse = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament: makeTournament() }),
  });
  assert.equal(shareResponse.status, 201);
  const share = await shareResponse.json();
  const chatUrl = `${baseUrl}/api/shares/${share.viewToken}/chat`;
  const image = {
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg0sAAAAASUVORK5CYII=",
  };

  const unauthorizedResponse = await fetch(chatUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "Hello" }),
  });
  assert.equal(unauthorizedResponse.status, 401);

  const invalidImageResponse = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({
      content: "Not an image",
      image: { ...image, mimeType: "image/svg+xml" },
    }),
  });
  assert.equal(invalidImageResponse.status, 400);

  const postResponse = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ content: "Hello everyone", image }),
  });
  assert.equal(postResponse.status, 201);

  const snapshotResponse = await fetch(`${baseUrl}/api/shares/${share.viewToken}`);
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.chatMessages.length, 1);
  assert.equal(snapshot.chatMessages[0].name, "ChatViewer");
  assert.equal(snapshot.chatMessages[0].content, "Hello everyone");
  assert.equal("data" in snapshot.chatMessages[0], false);

  const imageResponse = await fetch(`${baseUrl}${snapshot.chatMessages[0].imageUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get("content-type"), "image/png");
  assert.equal(imageResponse.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(
    Buffer.from(await imageResponse.arrayBuffer()),
    Buffer.from(image.data, "base64"),
  );

  const messageId = snapshot.chatMessages[0].id;
  const messageUrl = `${baseUrl}/api/shares/${share.viewToken}/chat/${messageId}`;
  const unauthorizedEdit = await fetch(messageUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "Unauthorized edit" }),
  });
  assert.equal(unauthorizedEdit.status, 401);

  const otherViewerEdit = await fetch(messageUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: otherViewer.cookie,
    },
    body: JSON.stringify({ content: "Not my message" }),
  });
  assert.equal(otherViewerEdit.status, 403);

  const editResponse = await fetch(messageUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ content: "Edited message" }),
  });
  assert.equal(editResponse.status, 200);
  const editedSnapshot = await (await fetch(
    `${baseUrl}/api/shares/${share.viewToken}`,
  )).json();
  assert.equal(editedSnapshot.chatMessages[0].content, "Edited message");
  assert.ok(editedSnapshot.chatMessages[0].editedAt);

  const otherViewerDelete = await fetch(messageUrl, {
    method: "DELETE",
    headers: { Cookie: otherViewer.cookie },
  });
  assert.equal(otherViewerDelete.status, 403);

  const deleteResponse = await fetch(messageUrl, {
    method: "DELETE",
    headers: { Cookie: viewer.cookie },
  });
  assert.equal(deleteResponse.status, 200);
  const deletedSnapshot = await (await fetch(
    `${baseUrl}/api/shares/${share.viewToken}`,
  )).json();
  assert.deepEqual(deletedSnapshot.chatMessages, []);
  const deletedImageResponse = await fetch(`${baseUrl}${snapshot.chatMessages[0].imageUrl}`);
  assert.equal(deletedImageResponse.status, 404);

  const moderatedMessageResponse = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ content: "Message for admin moderation" }),
  });
  assert.equal(moderatedMessageResponse.status, 201);
  const moderatedSnapshot = await (await fetch(
    `${baseUrl}/api/shares/${share.viewToken}`,
  )).json();
  const adminDeleteResponse = await fetch(
    `${chatUrl}/${moderatedSnapshot.chatMessages[0].id}`,
    {
      method: "DELETE",
      headers: { Cookie: owner.cookie },
    },
  );
  assert.equal(adminDeleteResponse.status, 200);
  const adminDeletedSnapshot = await (await fetch(
    `${baseUrl}/api/shares/${share.viewToken}`,
  )).json();
  assert.deepEqual(adminDeletedSnapshot.chatMessages, []);

  const chatSettingsUrl = `${baseUrl}/api/shares/${share.viewToken}/chat-settings`;
  const viewerLockAttempt = await fetch(chatSettingsUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ locked: false }),
  });
  assert.equal(viewerLockAttempt.status, 403);

  const lockResponse = await fetch(chatSettingsUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ locked: true }),
  });
  assert.equal(lockResponse.status, 200);
  const blockedViewerPost = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ content: "This should be blocked" }),
  });
  assert.equal(blockedViewerPost.status, 403);

  const unauthorizedAdminPost = await fetch(
    `${baseUrl}/api/shares/${share.viewToken}/admin-chat`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: viewer.cookie,
      },
      body: JSON.stringify({ content: "Unauthorized admin message" }),
    },
  );
  assert.equal(unauthorizedAdminPost.status, 403);

  const adminPost = await fetch(
    `${baseUrl}/api/shares/${share.viewToken}/admin-chat`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({ content: "Important tournament update" }),
    },
  );
  assert.equal(adminPost.status, 201);
  const lockedSnapshot = await (await fetch(
    `${baseUrl}/api/shares/${share.viewToken}`,
  )).json();
  assert.equal(lockedSnapshot.chatLocked, true);
  assert.equal(lockedSnapshot.chatMessages[0].name, "Tournament admin");
  assert.equal(lockedSnapshot.chatMessages[0].isAdmin, true);
  assert.equal(lockedSnapshot.chatMessages[0].content, "Important tournament update");

  const unlockResponse = await fetch(chatSettingsUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ locked: false }),
  });
  assert.equal(unlockResponse.status, 200);
  const viewerPostAfterUnlock = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: viewer.cookie,
    },
    body: JSON.stringify({ content: "Chat is open again" }),
  });
  assert.equal(viewerPostAfterUnlock.status, 201);
});

test("linked players receive push updates for team links, fixtures, results, and completion", async () => {
  const deliveries = [];
  const pushService = {
    generateVAPIDKeys: () => ({ publicKey: "test-public-key", privateKey: "test-private-key" }),
    setVapidDetails: () => {},
    sendNotification: async (subscription, payload) => {
      deliveries.push({ subscription, message: JSON.parse(payload) });
    },
  };
  const { baseUrl } = await createHarness({ pushService });
  const owner = await registerViewer(baseUrl, "PushTournamentOwner");
  const player = await registerViewer(baseUrl, "LinkedPlayer");

  const publicKeyResponse = await fetch(`${baseUrl}/api/push/public-key`);
  assert.deepEqual(await publicKeyResponse.json(), { publicKey: "test-public-key" });
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/test-subscription",
    expirationTime: null,
    keys: { p256dh: "test-p256dh", auth: "test-auth" },
  };
  const subscribeResponse = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: player.cookie,
    },
    body: JSON.stringify(subscription),
  });
  assert.equal(subscribeResponse.status, 201);
  const subscriptionStatus = await fetch(`${baseUrl}/api/push/subscription`, {
    headers: { Cookie: player.cookie },
  });
  assert.deepEqual(await subscriptionStatus.json(), { enabled: true });

  const invalidSubscriptionResponse = await fetch(`${baseUrl}/api/push/subscribe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: player.cookie,
    },
    body: JSON.stringify({
      ...subscription,
      endpoint: "https://127.0.0.1/internal",
    }),
  });
  assert.equal(invalidSubscriptionResponse.status, 400);

  const tournament = makeTournament();
  const shareResponse = await fetch(`${baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: owner.cookie,
    },
    body: JSON.stringify({ tournament }),
  });
  assert.equal(shareResponse.status, 201);
  const share = await shareResponse.json();
  const updatedTournament = {
    ...tournament,
    status: "running",
    teams: [
      { ...tournament.teams[0], playerUsername: "linkedplayer" },
      { id: "team-2", name: "Harbor United" },
    ],
    stages: [{ id: "league", type: "league", teamIds: ["team-1", "team-2"] }],
    matches: [
      {
        id: "match-1",
        stageId: "league",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "scheduled",
        homeScore: null,
        awayScore: null,
      },
    ],
  };

  async function publishShare(nextTournament) {
    const response = await fetch(
      `${baseUrl}/api/shares/${share.viewToken}/tournament`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: owner.cookie,
        },
        body: JSON.stringify({ tournament: nextTournament }),
      },
    );
    assert.equal(response.status, 200);
  }

  const unknownPlayerResponse = await fetch(
    `${baseUrl}/api/shares/${share.viewToken}/tournament`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
      },
      body: JSON.stringify({
        tournament: {
          ...updatedTournament,
          teams: [
            { ...updatedTournament.teams[0], playerUsername: "MissingAccount" },
            updatedTournament.teams[1],
          ],
        },
      }),
    },
  );
  assert.equal(unknownPlayerResponse.status, 400);

  await publishShare(updatedTournament);
  assert.deepEqual(
    deliveries.map(({ message }) => message.title).sort(),
    ["Fixtures updated", "Team linked"],
  );
  assert(
    deliveries.every(({ message }) => message.url === `/?view=${share.viewToken}`),
  );
  const publicSnapshot = await fetch(`${baseUrl}/api/shares/${share.viewToken}`);
  const publicTournament = (await publicSnapshot.json()).tournament;
  assert.equal("playerUsername" in publicTournament.teams[0], false);

  const completedMatch = {
    ...updatedTournament.matches[0],
    status: "played",
    homeScore: 2,
    awayScore: 1,
  };
  await publishShare({ ...updatedTournament, matches: [completedMatch] });
  assert.equal(deliveries.at(-1).message.title, "Match result saved");

  await publishShare({
    ...updatedTournament,
    matches: [completedMatch],
    status: "finished",
  });
  assert.equal(deliveries.at(-1).message.title, "Tournament finished");
});

test("push subscriptions and VAPID keys survive a server restart", async () => {
  const firstServer = await createHarness();
  const player = await registerViewer(firstServer.baseUrl, "PersistentPushPlayer");
  const publicKeyResponse = await fetch(`${firstServer.baseUrl}/api/push/public-key`);
  const { publicKey } = await publicKeyResponse.json();
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/persistent-subscription",
    expirationTime: null,
    keys: { p256dh: "persisted-p256dh", auth: "persisted-auth" },
  };
  const subscribeResponse = await fetch(`${firstServer.baseUrl}/api/push/subscribe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: player.cookie,
    },
    body: JSON.stringify(subscription),
  });
  assert.equal(subscribeResponse.status, 201);

  await new Promise((resolve) => firstServer.server.close(resolve));
  const restartedServer = await startHarness(firstServer.directory);
  const loginResponse = await fetch(`${restartedServer.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "PersistentPushPlayer",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(loginResponse.status, 200);
  const cookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const subscriptionStatus = await fetch(
    `${restartedServer.baseUrl}/api/push/subscription`,
    { headers: { Cookie: cookie } },
  );
  assert.deepEqual(await subscriptionStatus.json(), { enabled: true });
  const restartedPublicKey = await fetch(`${restartedServer.baseUrl}/api/push/public-key`);
  assert.deepEqual(await restartedPublicKey.json(), { publicKey });
});

test("account tournaments and owned viewer links persist after a server restart", async () => {
  const firstServer = await createHarness();
  const account = await registerViewer(firstServer.baseUrl, "PersistentOwner");
  const tournament = makeTournament();

  const saveResponse = await fetch(`${firstServer.baseUrl}/api/tournaments/${tournament.id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: account.cookie,
    },
    body: JSON.stringify({ tournament }),
  });
  assert.equal(saveResponse.status, 200);

  const shareResponse = await fetch(`${firstServer.baseUrl}/api/shares`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: account.cookie,
    },
    body: JSON.stringify({ tournament }),
  });
  assert.equal(shareResponse.status, 201);

  await new Promise((resolve) => firstServer.server.close(resolve));
  const restartedServer = await startHarness(firstServer.directory);
  const loginResponse = await fetch(`${restartedServer.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "PersistentOwner",
      password: "A-long-test-password-123",
    }),
  });
  assert.equal(loginResponse.status, 200);
  const cookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const savedTournaments = await fetch(`${restartedServer.baseUrl}/api/tournaments`, {
    headers: { Cookie: cookie },
  });
  assert.deepEqual((await savedTournaments.json()).tournaments, [tournament]);
  const ownedShares = await fetch(`${restartedServer.baseUrl}/api/shares/owned`, {
    headers: { Cookie: cookie },
  });
  assert.equal((await ownedShares.json()).shares.length, 1);
});

test("share endpoints validate, authorize, publish, and retain viewer activity", async () => {
  const { baseUrl } = await createHarness();
  const credentials = await createShare(baseUrl);
  const account = await registerViewer(baseUrl);
  const snapshotResponse = await fetch(`${baseUrl}/api/shares/${credentials.viewToken}`);
  assert.equal(snapshotResponse.status, 200);
  assert.equal((await snapshotResponse.json()).tournament.name, "Community Cup");

  const deniedUpdate = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/tournament`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
      body: JSON.stringify({ tournament: makeTournament() }),
    },
  );
  assert.equal(deniedUpdate.status, 403);

  const updatedTournament = { ...makeTournament(), name: "Updated Cup" };
  const updateResponse = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/tournament`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: credentials.ownerCookie,
      },
      body: JSON.stringify({ tournament: updatedTournament }),
    },
  );
  assert.equal(updateResponse.status, 200);

  const anonymousCommentResponse = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/entries`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "comment", name: "Guest", content: "Good luck!" }),
    },
  );
  assert.equal(anonymousCommentResponse.status, 401);

  const commentResponse = await fetch(
    `${baseUrl}/api/shares/${credentials.viewToken}/entries`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: account.cookie,
      },
      body: JSON.stringify({ kind: "comment", name: "Guest", content: "Good luck!" }),
    },
  );
  assert.equal(commentResponse.status, 201);
  const finalSnapshot = await fetch(`${baseUrl}/api/shares/${credentials.viewToken}`);
  const savedSnapshot = await finalSnapshot.json();
  assert.equal(savedSnapshot.tournament.name, "Updated Cup");
  assert.equal(savedSnapshot.entries.length, 1);
  assert.match(savedSnapshot.entries[0].id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(
    {
      kind: savedSnapshot.entries[0].kind,
      name: savedSnapshot.entries[0].name,
      content: savedSnapshot.entries[0].content,
    },
    { kind: "comment", name: "TestViewer", content: "Good luck!" },
  );
});

test("live room requires admin credentials and relays approved stream negotiation", async () => {
  const { baseUrl } = await createHarness();
  const credentials = await createShare(baseUrl);
  const anonymousViewer = connectRoom(baseUrl, credentials.viewToken);
  await anonymousViewer.next("connected");
  anonymousViewer.send({ type: "join", role: "viewer", name: "Guest" });
  const signInRequired = await anonymousViewer.next("error");
  assert.match(signInRequired.message, /Sign in/);
  anonymousViewer.socket.close();

  const finalistAccount = await registerViewer(baseUrl, "Finalist");
  const spectatorAccount = await registerViewer(baseUrl, "Spectator");
  const admin = connectRoom(baseUrl, credentials.viewToken);
  const finalist = connectRoom(baseUrl, credentials.viewToken, finalistAccount.cookie);
  const spectator = connectRoom(baseUrl, credentials.viewToken, spectatorAccount.cookie);

  await admin.next("connected");
  admin.send({ type: "join", role: "admin", ownerToken: "incorrect", name: "Admin" });
  const unauthorized = await admin.next("error");
  assert.match(unauthorized.message, /Only the tournament admin/);
  admin.socket.close();

  const authorizedAdmin = connectRoom(baseUrl, credentials.viewToken, credentials.ownerCookie);
  const adminJoined = await authorizedAdmin.join(
    "admin",
    undefined,
    "Tournament admin",
  );
  const finalistJoined = await finalist.join("viewer", undefined, "Finalist");

  finalist.send({ type: "request_share" });
  await finalist.next("request_received");
  const request = await authorizedAdmin.next("share_request");
  authorizedAdmin.send({ type: "approve_share", requestId: request.requestId });
  await finalist.next("share_approved");
  await authorizedAdmin.next("share_approved_waiting");

  finalist.send({ type: "stream_ready" });
  await finalist.next("stream_started");
  await authorizedAdmin.next("stream_started");

  const spectatorJoined = await spectator.join("viewer", undefined, "Spectator");
  await spectator.next("stream_started");
  await finalist.next("viewer_joined");
  finalist.send({
    type: "offer",
    targetId: spectatorJoined.clientId,
    description: { type: "offer", sdp: "test-offer" },
  });
  const offer = await spectator.next("offer");
  assert.equal(offer.fromId, finalistJoined.clientId);
  spectator.send({
    type: "answer",
    targetId: finalistJoined.clientId,
    description: { type: "answer", sdp: "test-answer" },
  });
  const answer = await finalist.next("answer");
  assert.equal(answer.fromId, spectatorJoined.clientId);

  assert.equal(typeof adminJoined.clientId, "string");
});

test("revoking a share closes its live room and invalidates the viewer link", async () => {
  const { baseUrl } = await createHarness();
  const credentials = await createShare(baseUrl);
  const account = await registerViewer(baseUrl);
  const viewer = connectRoom(baseUrl, credentials.viewToken, account.cookie);
  await viewer.join("viewer", undefined, "Guest");

  const response = await fetch(`${baseUrl}/api/shares/${credentials.viewToken}`, {
    method: "DELETE",
    headers: { Cookie: credentials.ownerCookie },
  });
  assert.equal(response.status, 200);
  await viewer.next("room_closed");

  const snapshot = await fetch(`${baseUrl}/api/shares/${credentials.viewToken}`);
  assert.equal(snapshot.status, 404);
});
