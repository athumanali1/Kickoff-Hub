import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  MAX_BRACKET_TEAMS,
  type Team,
  type Tournament,
  type TournamentFormat,
  type TournamentSettings,
} from "../domain/tournament";
import { AccountTournamentRepository } from "../data/AccountTournamentRepository";
import { LocalStorageTeamLibraryRepository } from "../data/LocalStorageTeamLibraryRepository";
import {
  createShare,
  extractViewerTokenFromInviteLink,
  joinViewerShare,
  loadJoinedViewerTournaments,
  loadJoinedShareViewers,
  loadShareRegistrations,
  loadOwnedShareCredentials,
  loadViewerAccount,
  publishTournament,
  readShareCredentials,
  revokeShare,
  resetShareRegistration,
  reviewShareRegistration,
  searchViewerAccounts,
  setShareRegistrationOpen,
  type TournamentRegistration,
  subscribeToShare,
  writeShareCredentials,
  SHARE_CREDENTIALS_STORAGE_KEY,
  ACCOUNT_SESSION_CHANNEL,
  type ShareCredentials,
  type ViewerAccount,
  type ViewerChatMessage,
  type ViewerEntry,
  type JoinedViewerTournament,
} from "../data/SharedTournamentApi";
import AccountAccess from "./AccountAccess";
import AdminChat from "./AdminChat";
import InstallAppPrompt from "./InstallAppPrompt";
import LiveRoom from "./LiveRoom";
import SpectatorView from "./SpectatorView";
import { isDuplicateTeamName, selectUniqueTeamNames } from "../domain/teams";
import {
  calculateLeagueStandings,
} from "../domain/league";
import {
  areFinalistsSet,
  clearTournamentFixtures,
  getGroupTeamsPerGroup,
  getKnockoutRoundLabel,
  getGroupTournamentConfigurationError,
  getKnockoutTieResult,
  getLeagueKnockoutQualificationCount,
  getThirdPlaceWinner,
  getTournamentRunnerUp,
  generateInitialTournamentSchedule,
  generateTournamentPlayoffs,
  getTournamentWinner,
  isTournamentComplete,
  isKnockoutMatchLocked,
  isSupportedKnockoutTeamCount,
  type TournamentSchedule,
} from "../domain/tournamentFormats";
import { autoFillFixtureScores } from "../domain/testFixtures";
import {
  MatchStatusFilter,
  RoundFilter,
  StandingsTable,
  TeamFilter,
  TeamStatsTable,
  type MatchStatusFilterValue,
} from "./TournamentTables";
import KnockoutBracketView from "./KnockoutBracketView";
import TournamentExports from "./TournamentExports";
import TeamIdentity, { TeamAvatar } from "./TeamIdentity";
import {
  getRoundStartTime,
  isMatchDeadlineExpired,
  startActiveRoundDeadline,
} from "../domain/tournamentDeadlines";
import RoundDeadline, { useDeadlineClock } from "./RoundDeadline";

const formatLabels: Record<TournamentFormat, string> = {
  league: "League",
  knockout: "Knockout",
  "league-knockout": "League + knockout",
  "groups-knockout": "Groups + knockout",
};

const europeanClubPresets = [
  "Real Madrid",
  "Barcelona",
  "Atlético Madrid",
  "Manchester City",
  "Liverpool",
  "Arsenal",
  "Manchester United",
  "Chelsea",
  "Tottenham Hotspur",
  "Bayern Munich",
  "Borussia Dortmund",
  "Paris Saint-Germain",
  "Juventus",
  "Inter Milan",
  "AC Milan",
  "Napoli",
  "Benfica",
  "Porto",
  "Ajax",
  "Celtic",
];

type ManualKnockoutPair = [string, string];

interface DrawCard {
  teamId: string;
  teamName: string;
  destination: string;
  playerAvatarUrl?: string;
}

interface DrawAnimation {
  kind: "groups" | "knockout";
  tournament: Tournament;
  schedule: TournamentSchedule;
  cards: DrawCard[];
}

export default function App() {
  const viewerToken = new URLSearchParams(window.location.search).get("view");
  return (
    <>
      <InstallAppPrompt />
      {viewerToken ? <SpectatorView token={viewerToken} /> : <AdminAccountGate />}
    </>
  );
}

function AdminAccountGate() {
  const [account, setAccount] = useState<ViewerAccount | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const accountCheckRequest = useRef(0);

  useEffect(() => {
    let active = true;
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(ACCOUNT_SESSION_CHANNEL);
    async function refreshAccount(initialLoad = false) {
      const requestId = ++accountCheckRequest.current;
      try {
        const loadedAccount = await loadViewerAccount();
        if (active && requestId === accountCheckRequest.current) {
          setAccount(loadedAccount);
          setErrorMessage("");
        }
      } catch (error) {
        if (active && requestId === accountCheckRequest.current) {
          setErrorMessage(getErrorMessage(error));
        }
      } finally {
        if (initialLoad && active) setIsLoading(false);
      }
    }
    const handleAccountChange = () => void refreshAccount();
    channel?.addEventListener("message", handleAccountChange);
    window.addEventListener("focus", handleAccountChange);
    void refreshAccount(true);
    return () => {
      active = false;
      channel?.removeEventListener("message", handleAccountChange);
      channel?.close();
      window.removeEventListener("focus", handleAccountChange);
    };
  }, []);

  if (account) {
    return (
      <TournamentAdminApp
        key={account.username.toLowerCase()}
        account={account}
        onAccountChange={setAccount}
      />
    );
  }

  return (
    <main className="app-shell auth-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">Tournament manager</p>
          <h1>Kickoff Hub</h1>
        </div>
        <span className="auth-header-note">Your matchday starts here</span>
      </header>
      {errorMessage && (
        <div className="message message-error" role="alert">{errorMessage}</div>
      )}
      <div className="auth-layout">
        <section className="auth-welcome" aria-labelledby="auth-welcome-title">
          <p className="eyebrow">Built for every competition</p>
          <h2 id="auth-welcome-title">
            Make every match
            <span> count.</span>
          </h2>
          <p className="auth-welcome-copy">
            Set up your tournament, follow every result, and bring your community
            together from the first fixture to the final whistle.
          </p>
          <ul className="auth-feature-list">
            <li>
              <span aria-hidden="true">01</span>
              <div><strong>Fixtures that flow</strong><small>League, groups, and knockout formats</small></div>
            </li>
            <li>
              <span aria-hidden="true">02</span>
              <div><strong>Every result in one place</strong><small>Scores, standings, and tournament progress</small></div>
            </li>
            <li>
              <span aria-hidden="true">03</span>
              <div><strong>Bring everyone closer</strong><small>Viewer links, chat, and live rooms</small></div>
            </li>
          </ul>
        </section>
        <div className="auth-account">
          <p className="auth-account-intro">
            Sign in or create an admin account to access your tournaments.
          </p>
          <AccountAccess
            account={null}
            isLoading={isLoading}
            onAccountChange={setAccount}
            titlePrefix="Admin account"
          />
        </div>
      </div>
    </main>
  );
}

function getDrawAnimation(
  kind: DrawAnimation["kind"],
  tournament: Tournament,
  schedule: TournamentSchedule,
  displayTeams: Team[] = tournament.teams,
): DrawAnimation {
  const teamNames = new Map(tournament.teams.map((team) => [team.id, team.name]));
  const displayTeamsById = new Map(displayTeams.map((team) => [team.id, team]));
  const makeCard = (teamId: string, destination: string): DrawCard => ({
    teamId,
    teamName: teamNames.get(teamId) ?? teamId,
    destination,
    ...(displayTeamsById.get(teamId)?.playerAvatarUrl
      ? { playerAvatarUrl: displayTeamsById.get(teamId)?.playerAvatarUrl }
      : {}),
  });
  const cards: DrawCard[] =
    kind === "groups"
      ? schedule.stages
          .filter((stage) => stage.type === "group")
          .flatMap((stage) =>
            stage.teamIds.map((teamId) =>
              makeCard(teamId, stage.groupName ?? "Group"),
            ),
          )
      : (() => {
          const firstStage = schedule.stages.find((stage) => stage.type === "knockout");
          const firstRoundMatches = schedule.matches.filter(
            (match) => match.stageId === firstStage?.id && match.round === 1,
          );
          return firstRoundMatches.flatMap((match, index) =>
            [match.homeTeamId, match.awayTeamId]
              .filter((teamId): teamId is string => teamId !== null)
              .map((teamId) => makeCard(teamId, `Match ${index + 1}`)),
          );
        })();
  return { kind, tournament, schedule, cards };
}

function KnockoutDrawDialog({
  teams,
  isSaving,
  onCancel,
  onStart,
}: {
  teams: Team[];
  isSaving: boolean;
  onCancel: () => void;
  onStart: (
    mode: "manual" | "random",
    pairs?: ManualKnockoutPair[],
  ) => void;
}) {
  const [mode, setMode] = useState<"manual" | "random">("random");
  const [pairs, setPairs] = useState<ManualKnockoutPair[]>(() =>
    Array.from({ length: teams.length / 2 }, (_, index) => [
      teams[index * 2]?.id ?? "",
      teams[index * 2 + 1]?.id ?? "",
    ]),
  );
  const selectedTeamIds = pairs.flat();
  const manualPairsValid =
    selectedTeamIds.length === teams.length &&
    selectedTeamIds.every(Boolean) &&
    new Set(selectedTeamIds).size === teams.length;

  function updatePair(matchIndex: number, side: 0 | 1, teamId: string) {
    setPairs((current) =>
      current.map((pair, index) => {
        if (index !== matchIndex) return pair;
        const updatedPair: ManualKnockoutPair = [...pair];
        updatedPair[side] = teamId;
        return updatedPair;
      }),
    );
  }

  return (
    <div className="confirm-backdrop draw-backdrop">
      <section
        className="confirm-dialog draw-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="knockout-draw-title"
      >
        <p className="eyebrow">First round setup</p>
        <h2 id="knockout-draw-title">How should we draw the knockout?</h2>
        <fieldset className="draw-mode-options">
          <legend>Choose a draw style</legend>
          <label className={mode === "random" ? "draw-mode-option draw-mode-selected" : "draw-mode-option"}>
            <input
              type="radio"
              name="knockout-draw-mode"
              value="random"
              checked={mode === "random"}
              onChange={() => setMode("random")}
            />
            <span>
              <strong>Random draw</strong>
              <small>Teams will be revealed one at a time as the first round is drawn.</small>
            </span>
          </label>
          <label className={mode === "manual" ? "draw-mode-option draw-mode-selected" : "draw-mode-option"}>
            <input
              type="radio"
              name="knockout-draw-mode"
              value="manual"
              checked={mode === "manual"}
              onChange={() => setMode("manual")}
            />
            <span>
              <strong>Manual pairings</strong>
              <small>Choose the first-round opponents. Later rounds advance from match results.</small>
            </span>
          </label>
        </fieldset>

        {mode === "manual" && (
          <div className="manual-pairings" aria-label="First-round matchups">
            {pairs.map((pair, matchIndex) => (
              <div className="manual-pairing" key={`manual-pair-${matchIndex + 1}`}>
                <span className="manual-pairing-number">Match {matchIndex + 1}</span>
                {([0, 1] as const).map((side) => {
                  const selectedByOtherSlot = new Set(
                    pairs.flatMap((otherPair, otherMatchIndex) =>
                      otherPair.filter(
                        (teamId, otherSide) =>
                          teamId &&
                          (otherMatchIndex !== matchIndex || otherSide !== side),
                      ),
                    ),
                  );
                  const selectedTeam = teams.find((team) => team.id === pair[side]);
                  return (
                    <div className="manual-pairing-team-control" key={side}>
                      <select
                        aria-label={`Match ${matchIndex + 1}, ${side === 0 ? "first" : "second"} team`}
                        value={pair[side]}
                        onChange={(event) =>
                          updatePair(matchIndex, side, event.target.value)
                        }
                      >
                        <option value="">Select a team</option>
                        {teams
                          .filter(
                            (team) =>
                              !selectedByOtherSlot.has(team.id) || team.id === pair[side],
                          )
                          .map((team) => (
                            <option key={team.id} value={team.id}>
                              {team.name}
                            </option>
                          ))}
                      </select>
                      {selectedTeam && <TeamAvatar team={selectedTeam} />}
                    </div>
                  );
                })}
              </div>
            ))}
            {!manualPairsValid && (
              <p className="form-hint" role="status">
                Use every team exactly once in the first round.
              </p>
            )}
          </div>
        )}

        <div className="form-actions draw-dialog-actions">
          <button
            className="button button-primary"
            type="button"
            onClick={() =>
              onStart(
                mode,
                mode === "manual" ? pairs : undefined,
              )
            }
            disabled={isSaving || (mode === "manual" && !manualPairsValid)}
          >
            {mode === "random" ? "Start random draw" : "Create manual bracket"}
          </button>
          <button className="button button-secondary" type="button" onClick={onCancel} disabled={isSaving}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}

function DrawReveal({
  kind,
  cards,
  onComplete,
}: {
  kind: DrawAnimation["kind"];
  cards: DrawCard[];
  onComplete: () => void;
}) {
  const [revealedCount, setRevealedCount] = useState(0);
  const [isCardOpen, setIsCardOpen] = useState(false);
  const [announcedTeamCount, setAnnouncedTeamCount] = useState(0);
  const [introComplete, setIntroComplete] = useState(kind !== "knockout");
  const onCompleteRef = useRef(onComplete);
  const completedRef = useRef(false);
  onCompleteRef.current = onComplete;
  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const announcementPending =
    kind === "knockout" &&
    revealedCount > 0 &&
    revealedCount % 2 === 0 &&
    announcedTeamCount < revealedCount;
  const matchNumber = revealedCount / 2;
  const announcementText = !introComplete
    ? "Welcome to our fixture review."
    : announcementPending
      ? matchNumber === 1
        ? `Our first match will be ${cards[revealedCount - 2]?.teamName ?? "TBD"} versus ${cards[revealedCount - 1]?.teamName ?? "TBD"}.`
        : `Match ${matchNumber} will be ${cards[revealedCount - 2]?.teamName ?? "TBD"} versus ${cards[revealedCount - 1]?.teamName ?? "TBD"}.`
      : "";

  useEffect(() => {
    if (!introComplete) {
      const timer = window.setTimeout(
        () => setIntroComplete(true),
        prefersReducedMotion ? 100 : 1400,
      );
      return () => window.clearTimeout(timer);
    }

    if (announcementPending) {
      const timer = window.setTimeout(
        () => setAnnouncedTeamCount(revealedCount),
        prefersReducedMotion ? 150 : 1600,
      );
      return () => window.clearTimeout(timer);
    }

    const finish = () => {
      if (completedRef.current) return;
      completedRef.current = true;
      onCompleteRef.current();
    };
    if (revealedCount >= cards.length) {
      const timer = window.setTimeout(finish, prefersReducedMotion ? 50 : 450);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(
      () => {
        if (isCardOpen) {
          setIsCardOpen(false);
          setRevealedCount((current) => current + 1);
        } else {
          setIsCardOpen(true);
        }
      },
      prefersReducedMotion ? 80 : isCardOpen ? 1100 : 650,
    );
    return () => window.clearTimeout(timer);
  }, [
    announcementPending,
    announcedTeamCount,
    cards,
    introComplete,
    isCardOpen,
    kind,
    prefersReducedMotion,
    revealedCount,
  ]);

  const destinations = [
    ...new Set(cards.slice(0, revealedCount).map((card) => card.destination)),
  ];
  const currentCard =
    !introComplete || announcementPending ? undefined : cards[revealedCount];
  const progressCount = Math.min(
    revealedCount + (isCardOpen ? 1 : 0),
    cards.length,
  );
  const title = kind === "groups" ? "Drawing the groups" : "Drawing the first round";

  function skipReveal() {
    if (completedRef.current) return;
    completedRef.current = true;
    onCompleteRef.current();
  }

  return (
    <div className="confirm-backdrop draw-backdrop">
      <section
        className="confirm-dialog draw-dialog draw-reveal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="draw-reveal-title"
      >
        <p className="eyebrow">{kind === "groups" ? "Group allocation" : "Knockout draw"}</p>
        <h2 id="draw-reveal-title">{title}</h2>
        <p className="draw-reveal-copy" aria-live="polite">
          {revealedCount >= cards.length
            ? "Draw complete. Preparing your fixtures…"
            : `${progressCount} of ${cards.length} teams revealed`}
        </p>
        <div
          className="draw-progress"
          role="progressbar"
          aria-label="Draw reveal progress"
          aria-valuemin={0}
          aria-valuemax={cards.length}
          aria-valuenow={progressCount}
        >
          <span style={{ width: `${cards.length ? (progressCount / cards.length) * 100 : 100}%` }} />
        </div>
        <div className="draw-active-card-area" aria-live="polite">
          {currentCard ? (
            <>
              <p className="draw-active-destination">
                {isCardOpen ? currentCard.destination : "Next card"}
              </p>
              <div
                className={`draw-flip-card${isCardOpen ? " draw-flip-card-open" : ""}`}
                key={currentCard.teamId}
              >
                <div className="draw-flip-card-inner">
                  <div
                    className="draw-flip-face draw-flip-back"
                    aria-hidden={isCardOpen}
                  >
                    <span>TEAM DRAW</span>
                    <strong>Who will it be?</strong>
                  </div>
                  <div
                    className="draw-flip-face draw-flip-front"
                    aria-hidden={!isCardOpen}
                  >
                    <span>{currentCard.destination}</span>
                    <div className="draw-flip-team-identity">
                      <TeamAvatar
                        team={{
                          name: currentCard.teamName,
                          playerAvatarUrl: currentCard.playerAvatarUrl,
                        }}
                      />
                      <strong>{currentCard.teamName}</strong>
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <p className="draw-active-complete">
              {!introComplete
                ? "Get ready for the draw."
                : announcementPending
                  ? "Match revealed."
                  : "All teams have been drawn."}
            </p>
          )}
        </div>
        {announcementText && introComplete && (
          <p className="draw-announcement" aria-live="polite">
            {announcementText}
          </p>
        )}
        {!introComplete && (
          <p className="draw-announcement" aria-live="polite">
            {announcementText}
          </p>
        )}
        <div className="draw-board">
          {destinations.map((destination) => {
            const destinationCards = cards
              .slice(0, revealedCount)
              .filter((card) => card.destination === destination);
            return (
              <section className="draw-destination" key={destination}>
                <h3>{destination}</h3>
                <div className={kind === "knockout" ? "draw-cards draw-pair-cards" : "draw-cards"}>
                  {destinationCards.map((card) => (
                    <article
                      className="draw-card draw-card-revealed"
                      key={card.teamId}
                      aria-label={`${card.teamName}, ${destination}`}
                    >
                      <span className="draw-card-badge">TEAM</span>
                      <TeamIdentity
                        team={{
                          name: card.teamName,
                          playerAvatarUrl: card.playerAvatarUrl,
                        }}
                        name={card.teamName}
                      />
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
        <div className="form-actions draw-dialog-actions">
          <button className="button button-secondary" type="button" onClick={skipReveal}>
            Skip reveal
          </button>
        </div>
      </section>
    </div>
  );
}

function createTournament(
  name: string,
  format: TournamentFormat,
): Tournament {
  const settings: TournamentSettings = {
    roundDeadlineHours: 24,
    leagueLegs: 1,
    points: { win: 3, draw: 1, loss: 0 },
    tiebreakers: ["goalDifference", "goalsScored", "headToHead"],
    ...(format === "groups-knockout"
      ? {
          groups: { count: 2, teamsPerGroup: 4, split: "random" as const },
          qualification: { mode: "per-group" as const, count: 2 },
        }
      : format === "league-knockout"
        ? { qualification: { mode: "overall" as const, count: 4 } }
        : {}),
    ...(format === "knockout" ||
    format === "league-knockout" ||
    format === "groups-knockout"
      ? {
          knockout: {
            legs: 1,
            drawResolution: "extra-time-then-penalties" as const,
            draw: "seeded" as const,
          },
        }
      : {}),
  };

  return {
    id: crypto.randomUUID(),
    name,
    format,
    settings,
    status: "setup",
    fixturesLocked: false,
    teams: [],
    stages: [],
    matches: [],
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function TournamentAdminApp({
  account,
  onAccountChange,
}: {
  account: ViewerAccount;
  onAccountChange: (account: ViewerAccount | null) => void;
}) {
  const repository = useMemo(() => new AccountTournamentRepository(), []);
  const shareCredentialsStorageKey =
    `${SHARE_CREDENTIALS_STORAGE_KEY}:${account.username.toLowerCase()}`;
  const teamLibraryRepository = useMemo(() => new LocalStorageTeamLibraryRepository(), []);
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [joinedViewerTournaments, setJoinedViewerTournaments] = useState<
    JoinedViewerTournament[]
  >([]);
  const [isLoadingJoinedViewerTournaments, setIsLoadingJoinedViewerTournaments] =
    useState(true);
  const [libraryTeams, setLibraryTeams] = useState<Team[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isLibraryLoading, setIsLibraryLoading] = useState(true);
  const [isLibrarySaving, setIsLibrarySaving] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [tournamentName, setTournamentName] = useState("");
  const [tournamentFormat, setTournamentFormat] = useState<TournamentFormat>("league");
  const [showTournamentTeams, setShowTournamentTeams] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [gamerName, setGamerName] = useState("");
  const [platform, setPlatform] = useState("");
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [linkingTeamId, setLinkingTeamId] = useState<string | null>(null);
  const [accountSearchQuery, setAccountSearchQuery] = useState("");
  const [accountSearchResults, setAccountSearchResults] = useState<ViewerAccount[] | null>(null);
  const [isSearchingAccounts, setIsSearchingAccounts] = useState(false);
  const accountSearchRequestId = useRef(0);
  const [joinedViewerAccounts, setJoinedViewerAccounts] = useState<ViewerAccount[]>([]);
  const [tournamentRegistrations, setTournamentRegistrations] = useState<
    TournamentRegistration[]
  >([]);
  const [isRegistrationOpen, setIsRegistrationOpen] = useState(false);
  const [isUpdatingRegistrationOpen, setIsUpdatingRegistrationOpen] = useState(false);
  const [registrationActionId, setRegistrationActionId] = useState<string | null>(null);
  const [selectedJoinedViewerUsername, setSelectedJoinedViewerUsername] = useState<string | null>(null);
  const [isLoadingJoinedViewers, setIsLoadingJoinedViewers] = useState(false);
  const [joinedViewersRefreshKey, setJoinedViewersRefreshKey] = useState(0);
  const [libraryTeamName, setLibraryTeamName] = useState("");
  const [selectedPresetNames, setSelectedPresetNames] = useState<string[]>([]);
  const [isLibraryImportDialogOpen, setIsLibraryImportDialogOpen] = useState(false);
  const [selectedLibraryTeamIds, setSelectedLibraryTeamIds] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [activeSection, setActiveSection] = useState<
    "home" | "setup" | "fixtures" | "standings" | "stats" | "chat" | "settings" | "library" | "users"
  >("home");
  const [dashboardRoleTab, setDashboardRoleTab] = useState<"admin" | "viewer">("admin");
  const [hasInitializedDashboardRoleTab, setHasInitializedDashboardRoleTab] = useState(false);
  const [adminTournamentPage, setAdminTournamentPage] = useState(1);
  const [viewerTournamentPage, setViewerTournamentPage] = useState(1);
  const [activeFixtureView, setActiveFixtureView] = useState<"qualifying" | "knockout">(
    "qualifying",
  );
  const [knockoutDisplayMode, setKnockoutDisplayMode] = useState<"fixtures" | "bracket">(
    "fixtures",
  );
  const [showKnockoutDrawDialog, setShowKnockoutDrawDialog] = useState(false);
  const [drawAnimation, setDrawAnimation] = useState<DrawAnimation | null>(null);
  const [shareCredentials, setShareCredentials] = useState<
    Record<string, ShareCredentials>
  >({});
  const [shareCredentialsReady, setShareCredentialsReady] = useState(false);
  const [shareCredentialsLoadFailed, setShareCredentialsLoadFailed] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [isViewerShareDialogOpen, setIsViewerShareDialogOpen] = useState(false);
  const [isJoinInviteDialogOpen, setIsJoinInviteDialogOpen] = useState(false);
  const [inviteLink, setInviteLink] = useState("");
  const [inviteLinkError, setInviteLinkError] = useState("");
  const [isJoiningInvite, setIsJoiningInvite] = useState(false);
  const [viewerActivity, setViewerActivity] = useState<{
    viewToken: string;
    tournamentId: string;
    tournament: Tournament;
    entries: ViewerEntry[];
    chatMessages: ViewerChatMessage[];
    chatLocked: boolean;
  } | null>(null);
  const [viewerActivityStatus, setViewerActivityStatus] = useState<
    "idle" | "connecting" | "live" | "reconnecting"
  >("idle");
  const [minimizedCelebrations, setMinimizedCelebrations] = useState<Set<string>>(
    () => new Set(),
  );
  const [scoreDrafts, setScoreDrafts] = useState<
    Record<string, { home: string; away: string }>
  >({});
  const [fixtureTeamFilter, setFixtureTeamFilter] = useState("");
  const [fixtureRoundFilter, setFixtureRoundFilter] = useState("");
  const [fixtureStatusFilter, setFixtureStatusFilter] =
    useState<MatchStatusFilterValue>("all");
  const [standingsTeamFilter, setStandingsTeamFilter] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<
    "fixtures" | "qualifying-fixtures" | "knockout-fixtures" | "tournament" | null
  >(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");

  useEffect(() => {
    let active = true;

    repository
      .loadAll()
      .then((loadedTournaments) => {
        if (!active) return;
        setTournaments(loadedTournaments);
        setSelectedTournamentId(loadedTournaments[0]?.id ?? "");
      })
      .catch((error: unknown) => {
        if (active) setErrorMessage(getErrorMessage(error));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [repository]);

  useEffect(() => {
    setShowTournamentTeams(false);
  }, [selectedTournamentId]);

  useEffect(() => {
    let active = true;
    let requestId = 0;
    async function refreshJoinedViewerTournaments() {
      const currentRequestId = ++requestId;
      setIsLoadingJoinedViewerTournaments(true);
      try {
        const joinedTournaments = await loadJoinedViewerTournaments();
        if (active && currentRequestId === requestId) {
          setJoinedViewerTournaments(joinedTournaments);
        }
      } catch (error) {
        if (active && currentRequestId === requestId) {
          setErrorMessage(
            error instanceof Error
              ? `Could not load tournaments you joined: ${error.message}`
              : "Could not load tournaments you joined.",
          );
        }
      } finally {
        if (active && currentRequestId === requestId) {
          setIsLoadingJoinedViewerTournaments(false);
        }
      }
    }

    function handleWindowFocus() {
      void refreshJoinedViewerTournaments();
    }

    void refreshJoinedViewerTournaments();
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, [account.username]);

  useEffect(() => {
    let active = true;
    setShareCredentials({});
    setShareCredentialsReady(false);
    setShareCredentialsLoadFailed(false);
    async function loadCredentials() {
      let localCredentials: Record<string, ShareCredentials> = {};
      try {
        const hasAccountCredentials =
          window.localStorage.getItem(shareCredentialsStorageKey) !== null;
        localCredentials = hasAccountCredentials
          ? readShareCredentials(window.localStorage, shareCredentialsStorageKey)
          : readShareCredentials();
        if (!hasAccountCredentials) {
          writeShareCredentials(
            localCredentials,
            window.localStorage,
            shareCredentialsStorageKey,
          );
          window.localStorage.removeItem(SHARE_CREDENTIALS_STORAGE_KEY);
        }
      } catch (error) {
        if (active) setErrorMessage(getErrorMessage(error));
      }
      try {
        const ownedCredentials = await loadOwnedShareCredentials();
        if (!active) return;
        const credentials = { ...localCredentials, ...ownedCredentials };
        setShareCredentials(credentials);
        try {
          writeShareCredentials(
            credentials,
            window.localStorage,
            shareCredentialsStorageKey,
          );
        } catch (error) {
          setErrorMessage(getErrorMessage(error));
        }
      } catch (error) {
        if (active) {
          setShareCredentials(localCredentials);
          setShareCredentialsLoadFailed(true);
          setErrorMessage(getErrorMessage(error));
        }
      } finally {
        if (active) setShareCredentialsReady(true);
      }
    }
    void loadCredentials();
    return () => {
      active = false;
    };
  }, [shareCredentialsStorageKey]);

  useEffect(() => {
    let active = true;

    teamLibraryRepository
      .loadAll()
      .then((loadedTeams) => {
        if (active) setLibraryTeams(loadedTeams);
      })
      .catch((error: unknown) => {
        if (active) setErrorMessage(getErrorMessage(error));
      })
      .finally(() => {
        if (active) setIsLibraryLoading(false);
      });

    return () => {
      active = false;
    };
  }, [teamLibraryRepository]);

  const selectedTournament = tournaments.find(
    (tournament) => tournament.id === selectedTournamentId,
  );
  const joinedViewerOnlyTournaments = joinedViewerTournaments.filter(
    ({ tournament }) =>
      !tournaments.some((ownedTournament) => ownedTournament.id === tournament.id),
  );
  const dashboardPageSize = 6;
  const adminTournamentPageCount = Math.max(
    1,
    Math.ceil(tournaments.length / dashboardPageSize),
  );
  const viewerTournamentPageCount = Math.max(
    1,
    Math.ceil(joinedViewerOnlyTournaments.length / dashboardPageSize),
  );
  const visibleAdminTournaments = tournaments.slice(
    (adminTournamentPage - 1) * dashboardPageSize,
    adminTournamentPage * dashboardPageSize,
  );
  const visibleViewerTournaments = joinedViewerOnlyTournaments.slice(
    (viewerTournamentPage - 1) * dashboardPageSize,
    viewerTournamentPage * dashboardPageSize,
  );
  useEffect(() => {
    setAdminTournamentPage((current) =>
      Math.min(current, adminTournamentPageCount),
    );
  }, [adminTournamentPageCount]);
  useEffect(() => {
    setViewerTournamentPage((current) =>
      Math.min(current, viewerTournamentPageCount),
    );
  }, [viewerTournamentPageCount]);
  useEffect(() => {
    if (isLoadingJoinedViewerTournaments || hasInitializedDashboardRoleTab) return;
    setDashboardRoleTab(
      tournaments.length === 0 && joinedViewerOnlyTournaments.length > 0
        ? "viewer"
        : "admin",
    );
    setHasInitializedDashboardRoleTab(true);
  }, [
    hasInitializedDashboardRoleTab,
    isLoadingJoinedViewerTournaments,
    joinedViewerOnlyTournaments.length,
    tournaments.length,
  ]);
  const deadlineClockEnabled = Boolean(
    selectedTournament?.settings.roundDeadlineHours !== undefined &&
      selectedTournament.matches.some(
        (match) =>
          match.roundStartedAt !== undefined &&
          match.status !== "played" &&
          match.status !== "walkover",
      ),
  );
  const deadlineNow = useDeadlineClock(deadlineClockEnabled);
  const tournamentWinner =
    selectedTournament?.status === "finished"
      ? getTournamentWinner(selectedTournament)
      : undefined;
  const tournamentRunnerUp =
    selectedTournament?.status === "finished"
      ? getTournamentRunnerUp(selectedTournament)
      : undefined;
  const thirdPlaceWinner =
    selectedTournament?.status === "finished"
      ? getThirdPlaceWinner(selectedTournament)
      : undefined;
  useEffect(() => {
    if (!selectedTournament || selectedTournament.status === "finished") return;
    setMinimizedCelebrations((current) => {
      if (!current.has(selectedTournament.id)) return current;
      const updated = new Set(current);
      updated.delete(selectedTournament.id);
      return updated;
    });
  }, [selectedTournament?.id, selectedTournament?.status]);
  const selectedShareCredentials = selectedTournament
    ? shareCredentials[selectedTournament.id]
    : undefined;
  const publicTournament =
    viewerActivity !== null &&
    viewerActivity.viewToken === selectedShareCredentials?.viewToken &&
    viewerActivity.tournamentId === selectedTournament?.id
      ? viewerActivity.tournament
      : undefined;
  const publicTeamsById = new Map(
    publicTournament?.teams.map((team) => [team.id, team]) ?? [],
  );
  const teamsForDisplay =
    selectedTournament?.teams.map((team) =>
      publicTournament
        ? {
            ...team,
            playerAvatarUrl: publicTeamsById.get(team.id)?.playerAvatarUrl,
          }
        : team,
    ) ?? [];
  const winnerAvatarUrl = tournamentWinner
    ? teamsForDisplay.find((team) => team.id === tournamentWinner.id)?.playerAvatarUrl
    : undefined;
  const runnerUpAvatarUrl = tournamentRunnerUp
    ? teamsForDisplay.find((team) => team.id === tournamentRunnerUp.id)?.playerAvatarUrl
    : undefined;
  const thirdPlaceWinnerAvatarUrl = thirdPlaceWinner
    ? teamsForDisplay.find((team) => team.id === thirdPlaceWinner.id)?.playerAvatarUrl
    : undefined;
  const viewerChatMessages =
    viewerActivity !== null &&
    viewerActivity.viewToken === selectedShareCredentials?.viewToken &&
    viewerActivity.tournamentId === selectedTournament?.id
      ? viewerActivity.chatMessages
      : [];
  const shareUrl = selectedShareCredentials
    ? (() => {
        const url = new URL(window.location.href);
        url.searchParams.set("view", selectedShareCredentials.viewToken);
        return url.toString();
      })()
    : "";
  useEffect(() => {
    if (!selectedShareCredentials || !selectedTournament) {
      setViewerActivity(null);
      setViewerActivityStatus("idle");
      return;
    }

    const viewToken = selectedShareCredentials.viewToken;
    const tournamentId = selectedTournament.id;
    setViewerActivityStatus("connecting");
    return subscribeToShare(
      viewToken,
      (snapshot) => {
        if (snapshot.tournament.id !== tournamentId) return;
        setViewerActivity({
          viewToken,
          tournamentId,
          tournament: snapshot.tournament,
          entries: snapshot.entries.filter(
            (entry) => entry.tournamentId === tournamentId,
          ),
          chatMessages: snapshot.chatMessages,
          chatLocked: snapshot.chatLocked,
        });
        if (activeSection === "users") {
          setJoinedViewersRefreshKey((current) => current + 1);
        }
        setViewerActivityStatus("live");
      },
      () => {
        setViewerActivity((current) =>
          current?.viewToken === viewToken ? null : current,
        );
        setViewerActivityStatus("reconnecting");
      },
    );
  }, [activeSection, selectedShareCredentials?.viewToken, selectedTournament?.id]);
  useEffect(() => {
    let active = true;
    if (activeSection !== "users") {
      setJoinedViewerAccounts([]);
      setTournamentRegistrations([]);
      setIsLoadingJoinedViewers(false);
      return;
    }
    if (!selectedTournament) {
      setJoinedViewerAccounts([]);
      setTournamentRegistrations([]);
      setIsRegistrationOpen(false);
      setIsLoadingJoinedViewers(false);
      return;
    }
    if (!shareCredentialsReady) {
      setIsLoadingJoinedViewers(true);
      return () => {
        active = false;
      };
    }
    if (!selectedShareCredentials) {
      setJoinedViewerAccounts([]);
      setTournamentRegistrations([]);
      setIsRegistrationOpen(false);
      setIsLoadingJoinedViewers(false);
      return;
    }

    setIsLoadingJoinedViewers(true);
    Promise.all([
      loadJoinedShareViewers(selectedShareCredentials),
      loadShareRegistrations(selectedShareCredentials),
    ])
      .then(([accounts, registrationData]) => {
        if (!active) return;
        setJoinedViewerAccounts(accounts);
        setTournamentRegistrations(registrationData.registrations);
        setIsRegistrationOpen(registrationData.registrationOpen);
      })
      .catch((error: unknown) => {
        if (active) {
          setJoinedViewerAccounts([]);
          setTournamentRegistrations([]);
          setErrorMessage(`Could not load joined viewers: ${getErrorMessage(error)}`);
        }
      })
      .finally(() => {
        if (active) setIsLoadingJoinedViewers(false);
      });

    return () => {
      active = false;
    };
  }, [
    activeSection,
    joinedViewersRefreshKey,
    selectedTournament?.id,
    selectedShareCredentials?.ownerToken,
    selectedShareCredentials?.viewToken,
    shareCredentialsReady,
  ]);
  const registrationsAwaitingAction = tournamentRegistrations.filter(
    (registration) => registration.status !== "approved",
  );
  const teamLimitApplies =
    selectedTournament !== undefined &&
    selectedTournament.format !== "league" &&
    selectedTournament.format !== "league-knockout";
  const remainingTournamentTeamSlots =
    teamLimitApplies && selectedTournament
      ? Math.max(0, MAX_BRACKET_TEAMS - selectedTournament.teams.length)
      : null;
  const leagueKnockoutTeamCount =
    selectedTournament?.stages.find((stage) => stage.type === "league")?.teamIds.length ??
    selectedTournament?.teams.length ??
    0;
  const leagueKnockoutQualificationCount =
    selectedTournament?.format === "league-knockout"
      ? getLeagueKnockoutQualificationCount(leagueKnockoutTeamCount)
      : 0;
  const knockoutTeamCountValid =
    selectedTournament?.format !== "knockout" ||
    isSupportedKnockoutTeamCount(selectedTournament.teams.length);
  const groupConfigurationError =
    selectedTournament?.format === "groups-knockout"
      ? getGroupTournamentConfigurationError(selectedTournament)
      : null;
  const standings = useMemo(() => {
    if (!selectedTournament) return [];
    const leagueStage = selectedTournament.stages.find((stage) => stage.type === "league");
    if (!leagueStage) return [];
    return calculateLeagueStandings(
      selectedTournament.teams.filter((team) => leagueStage.teamIds.includes(team.id)),
      selectedTournament.matches.filter((match) => match.stageId === leagueStage.id),
      selectedTournament.settings.points,
      selectedTournament.settings.tiebreakers,
    );
  }, [selectedTournament]);
  const groupStandings = useMemo(() => {
    if (!selectedTournament) return [];
    return selectedTournament.stages
      .filter((stage) => stage.type === "group")
      .map((stage) => ({
        stage,
        standings: calculateLeagueStandings(
          selectedTournament.teams.filter((team) => stage.teamIds.includes(team.id)),
          selectedTournament.matches.filter((match) => match.stageId === stage.id),
          selectedTournament.settings.points,
          selectedTournament.settings.tiebreakers,
        ),
      }));
  }, [selectedTournament]);
  const teamStats = useMemo(() => {
    if (!selectedTournament) return [];
    const matches = selectedTournament.matches.filter(
      (match) =>
        (match.status === "played" ||
          (match.status === "walkover" &&
            match.homeTeamId !== null &&
            match.awayTeamId !== null)),
    );
    return calculateLeagueStandings(
      selectedTournament.teams,
      matches,
      selectedTournament.settings.points,
      selectedTournament.settings.tiebreakers,
    ).map((standing) => ({
      ...standing,
      winRate: standing.played === 0 ? 0 : (standing.wins / standing.played) * 100,
    }));
  }, [selectedTournament]);
  const playoffSchedule = useMemo(
    () => (selectedTournament ? generateTournamentPlayoffs(selectedTournament) : null),
    [selectedTournament],
  );
  const hasSeparateFixtureViews =
    selectedTournament?.format === "league-knockout" ||
    selectedTournament?.format === "groups-knockout";
  const qualifyingPhaseName =
    selectedTournament?.format === "groups-knockout" ? "group" : "league";
  const qualifyingPhaseTitle =
    qualifyingPhaseName === "group" ? "Group" : "League";
  const hasKnockoutStage = Boolean(
    selectedTournament?.stages.some((stage) => stage.type === "knockout"),
  );
  const visibleStages = selectedTournament
    ? selectedTournament.stages.filter((stage) =>
        !hasSeparateFixtureViews
          ? true
          : activeFixtureView === "knockout"
            ? stage.type === "knockout"
            : stage.type !== "knockout",
      )
    : [];
  const visibleStageIds = new Set(visibleStages.map((stage) => stage.id));
  const hasVisibleKnockoutStage = visibleStages.some((stage) => stage.type === "knockout");
  const fixtureRounds = selectedTournament
    ? [...new Set(
        selectedTournament.matches
          .filter((match) => visibleStageIds.has(match.stageId))
          .map((match) => match.round),
      )].sort((first, second) => first - second)
    : [];
  const visibleMatches =
    selectedTournament?.matches.filter(
      (match) =>
        visibleStageIds.has(match.stageId) &&
        (!fixtureTeamFilter ||
          match.homeTeamId === fixtureTeamFilter ||
          match.awayTeamId === fixtureTeamFilter) &&
        (!fixtureRoundFilter || match.round === Number(fixtureRoundFilter)) &&
        (fixtureStatusFilter === "all" ||
          (fixtureStatusFilter === "completed"
            ? match.status === "played" || match.status === "walkover"
            : match.status !== "played" && match.status !== "walkover")),
    ) ?? [];
  const hasActiveFixtureFilters =
    Boolean(fixtureTeamFilter || fixtureRoundFilter) || fixtureStatusFilter !== "all";
  useEffect(() => {
    if (!selectedTournament) {
      setScoreDrafts({});
      return;
    }
    setScoreDrafts(
      Object.fromEntries(
        selectedTournament.matches.map((match) => [
          match.id,
          {
            home: match.homeScore?.toString() ?? "",
            away: match.awayScore?.toString() ?? "",
          },
        ]),
      ),
    );
  }, [selectedTournament]);
  useEffect(() => {
    setActiveFixtureView("qualifying");
    setKnockoutDisplayMode("fixtures");
    setFixtureTeamFilter("");
    setFixtureRoundFilter("");
    setFixtureStatusFilter("all");
    setStandingsTeamFilter("");
    accountSearchRequestId.current += 1;
    setLinkingTeamId(null);
    setAccountSearchQuery("");
    setAccountSearchResults(null);
    setIsSearchingAccounts(false);
  }, [selectedTournamentId]);
  const fixturesPreventRemoval =
    selectedTournament !== undefined &&
    (selectedTournament.fixturesLocked === true || selectedTournament.matches.length > 0);
  const availableClubPresets = europeanClubPresets.filter(
    (name) => !isDuplicateTeamName(libraryTeams, name),
  );

  async function saveTournament(
    updatedTournament: Tournament,
    successMessage: string,
  ): Promise<boolean> {
    const tournamentToSave = startActiveRoundDeadline(updatedTournament);
    setErrorMessage("");
    setNotice("");
    if (!shareCredentialsReady) {
      setErrorMessage("Viewer link settings are still loading. Please try saving again shortly.");
      return false;
    }
    if (shareCredentialsLoadFailed && !shareCredentials[tournamentToSave.id]) {
      setErrorMessage(
        "Could not check this tournament's viewer link. Your changes were not saved; reload and try again.",
      );
      return false;
    }
    setIsSaving(true);
    let noticeAfterSave = successMessage;
    try {
      await repository.save(tournamentToSave);
      setTournaments((current) =>
        current.map((tournament) =>
          tournament.id === tournamentToSave.id ? tournamentToSave : tournament,
        ),
      );
      const ownerCredentials = shareCredentials[tournamentToSave.id];
      if (ownerCredentials) {
        try {
          await publishTournament(ownerCredentials, tournamentToSave);
        } catch (error) {
          const publishError = getErrorMessage(error);
          if (publishError === "Only the tournament admin can publish updates.") {
            try {
              const replacementCredentials = await createShare(tournamentToSave);
              const updatedCredentials = {
                ...shareCredentials,
                [tournamentToSave.id]: replacementCredentials,
              };
              try {
                writeShareCredentials(
                  updatedCredentials,
                  window.localStorage,
                  shareCredentialsStorageKey,
                );
              } catch (storageError) {
                await revokeShare(replacementCredentials);
                throw storageError;
              }
              setShareCredentials(updatedCredentials);
              setShareLinkCopied(false);
              setNotice(
                "The old viewer link belongs to another admin and could not be updated. A new link with the latest tournament data was created; share the replacement link with viewers.",
              );
              return true;
            } catch (replacementError) {
              setErrorMessage(
                `Saved on this device, but the old viewer link could not be updated (${publishError}) and a replacement link could not be created: ${getErrorMessage(replacementError)}`,
              );
              return true;
            }
          }
          setErrorMessage(
            `Saved on this device, but the viewer link could not be updated: ${publishError}`,
          );
          return true;
        }
      } else if (
        shareCredentialsReady &&
        (areFinalistsSet(tournamentToSave) ||
          tournamentToSave.teams.some((team) => team.playerUsername))
      ) {
        try {
          const credentials = await createShare(tournamentToSave);
          const updatedCredentials = {
            ...shareCredentials,
            [tournamentToSave.id]: credentials,
          };
          try {
            writeShareCredentials(
              updatedCredentials,
              window.localStorage,
              shareCredentialsStorageKey,
            );
          } catch (error) {
            await revokeShare(credentials);
            throw error;
          }
          setShareCredentials(updatedCredentials);
          setShareLinkCopied(false);
          noticeAfterSave = tournamentToSave.teams.some((team) => team.playerUsername)
            ? "The player is linked and their tournament view is ready."
            : "The finalists are set. A live viewer link is ready to share.";
        } catch (error) {
          setErrorMessage(
            `Tournament saved, but the live viewer link could not be created: ${getErrorMessage(error)}`,
          );
          return true;
        }
      }
      setNotice(noticeAfterSave);
      return true;
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handleCreateViewerLink() {
    if (!selectedTournament) return;
    setErrorMessage("");
    setNotice("");
    setIsSharing(true);
    try {
      const credentials = await createShare(selectedTournament);
      const updatedCredentials = {
        ...shareCredentials,
        [selectedTournament.id]: credentials,
      };
      try {
        writeShareCredentials(
          updatedCredentials,
          window.localStorage,
          shareCredentialsStorageKey,
        );
      } catch (error) {
        await revokeShare(credentials);
        throw error;
      }
      setShareCredentials(updatedCredentials);
      setShareLinkCopied(false);
      setIsRegistrationOpen(selectedTournament.matches.length === 0);
      setTournamentRegistrations([]);
      setNotice(
        selectedTournament.matches.length === 0
          ? "Viewer link created. Team registration is open."
          : "Viewer link created. Team registration is closed because fixtures already exist.",
      );
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsSharing(false);
    }
  }

  async function handleCopyViewerLink() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareLinkCopied(true);
      setNotice("Viewer link copied.");
    } catch (error) {
      setErrorMessage(
        `Could not copy the viewer link. You can copy it from the link field: ${getErrorMessage(error)}`,
      );
    }
  }

  async function handleUpdateViewerLink() {
    if (!selectedTournament || !selectedShareCredentials) return;
    await saveTournament(
      selectedTournament,
      "The latest tournament data was published to the viewer link.",
    );
  }

  async function handleRevokeViewerLink() {
    if (!selectedTournament || !selectedShareCredentials) return;
    if (!window.confirm("Revoke this viewer link? Anyone using it will lose access.")) return;
    setIsSharing(true);
    setErrorMessage("");
    setNotice("");
    try {
      await revokeShare(selectedShareCredentials);
      const updatedCredentials = { ...shareCredentials };
      delete updatedCredentials[selectedTournament.id];
      writeShareCredentials(
        updatedCredentials,
        window.localStorage,
        shareCredentialsStorageKey,
      );
      setShareCredentials(updatedCredentials);
      setShareLinkCopied(false);
      setNotice("Viewer link revoked.");
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsSharing(false);
    }
  }

  async function handleToggleRegistration() {
    if (!selectedShareCredentials) return;
    setIsUpdatingRegistrationOpen(true);
    setErrorMessage("");
    setNotice("");
    try {
      const open = !isRegistrationOpen;
      await setShareRegistrationOpen(selectedShareCredentials, open);
      setIsRegistrationOpen(open);
      setNotice(open ? "Team registration is open." : "Team registration is closed.");
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsUpdatingRegistrationOpen(false);
    }
  }

  async function handleReviewRegistration(
    registration: TournamentRegistration,
    decision: "approve" | "reject",
  ) {
    if (!selectedShareCredentials) return;
    setRegistrationActionId(registration.id);
    setErrorMessage("");
    setNotice("");
    try {
      const result = await reviewShareRegistration(
        selectedShareCredentials,
        registration.id,
        decision,
      );
      setTournamentRegistrations((current) =>
        current.map((entry) =>
          entry.id === registration.id ? result.registration : entry,
        ),
      );
      if (result.tournament) {
        setTournaments((current) =>
          current.map((tournament) =>
            tournament.id === result.tournament?.id ? result.tournament : tournament,
          ),
        );
      }
      setNotice(
        decision === "approve"
          ? `${registration.teamName} approved and added to the tournament.`
          : `${registration.teamName} registration rejected.`,
      );
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setRegistrationActionId(null);
    }
  }

  async function handleResetRegistration(registration: TournamentRegistration) {
    if (!selectedShareCredentials) return;
    const confirmation =
      registration.status === "approved"
        ? `Reset ${registration.username}'s registration and remove ${registration.teamName} from the tournament?`
        : `Reset ${registration.username}'s registration so they can register again?`;
    if (!window.confirm(`${confirmation} This cannot be undone.`)) return;
    setRegistrationActionId(registration.id);
    setErrorMessage("");
    setNotice("");
    try {
      const result = await resetShareRegistration(
        selectedShareCredentials,
        registration.id,
      );
      setTournamentRegistrations((current) =>
        current.filter((entry) => entry.id !== registration.id),
      );
      if (result.tournament) {
        setTournaments((current) =>
          current.map((tournament) =>
            tournament.id === result.tournament?.id ? result.tournament : tournament,
          ),
        );
      }
      setNotice(`${registration.username}'s registration was reset.`);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setRegistrationActionId(null);
    }
  }

  async function saveTeamLibrary(teams: Team[], successMessage: string): Promise<boolean> {
    setErrorMessage("");
    setNotice("");
    setIsLibrarySaving(true);
    try {
      await teamLibraryRepository.saveAll(teams);
      setLibraryTeams(teams);
      setNotice(successMessage);
      return true;
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
      return false;
    } finally {
      setIsLibrarySaving(false);
    }
  }

  async function handleAddLibraryTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = libraryTeamName.trim();
    if (!trimmedName) {
      setErrorMessage("Enter a team name.");
      return;
    }
    if (isDuplicateTeamName(libraryTeams, trimmedName)) {
      setErrorMessage(`A team named "${trimmedName}" already exists in your team library.`);
      return;
    }

    const team: Team = {
      id: crypto.randomUUID(),
      name: trimmedName,
    };
    const saved = await saveTeamLibrary([...libraryTeams, team], `${team.name} added to your library.`);
    if (saved) {
      setLibraryTeamName("");
    }
  }

  async function handleAddPresetTeams(teamNames: readonly string[]) {
    const { names, duplicateCount } = selectUniqueTeamNames(libraryTeams, teamNames);
    if (names.length === 0) {
      setErrorMessage("");
      setNotice(duplicateCount ? "Those clubs are already in your library." : "Select at least one club.");
      return;
    }

    const newTeams = names.map((name) => ({ id: crypto.randomUUID(), name }));
    const saved = await saveTeamLibrary(
      [...libraryTeams, ...newTeams],
      `${newTeams.length} club${newTeams.length === 1 ? "" : "s"} added to your library${
        duplicateCount ? `; ${duplicateCount} already saved` : ""
      }.`,
    );
    if (saved) setSelectedPresetNames([]);
  }

  async function handleRemoveLibraryTeam(team: Team) {
    if (!window.confirm(`Remove ${team.name} from your team library? Existing tournament copies will remain.`)) {
      return;
    }
    await saveTeamLibrary(
      libraryTeams.filter((existing) => existing.id !== team.id),
      `${team.name} removed from your library.`,
    );
  }

  async function handleImportLibraryTeams(sourceTeams: readonly Team[]): Promise<boolean> {
    if (!selectedTournament) {
      setErrorMessage("Create or select a tournament before importing teams.");
      return false;
    }
    if (fixturesPreventRemoval) {
      setErrorMessage("Delete this tournament’s fixtures before importing more teams.");
      return false;
    }

    const eligibleTeams = sourceTeams.filter(
      (team) => !isDuplicateTeamName(selectedTournament.teams, team.name),
    );
    const availableSlots = teamLimitApplies
      ? Math.max(0, MAX_BRACKET_TEAMS - selectedTournament.teams.length)
      : eligibleTeams.length;
    const importedTeams = eligibleTeams
      .slice(0, availableSlots)
      .map((team) => ({ ...team, id: crypto.randomUUID() }));
    const skippedCount = sourceTeams.length - importedTeams.length;
    if (importedTeams.length === 0) {
      setErrorMessage("");
      setNotice(
        teamLimitApplies && availableSlots === 0
          ? `This tournament already has the maximum of ${MAX_BRACKET_TEAMS} teams.`
          : "All selected teams are already in this tournament.",
      );
      return false;
    }

    const limitReached = teamLimitApplies && importedTeams.length < eligibleTeams.length;
    return saveTournament(
      { ...selectedTournament, teams: [...selectedTournament.teams, ...importedTeams] },
      `${importedTeams.length} team${importedTeams.length === 1 ? "" : "s"} imported${
        skippedCount ? `; ${skippedCount} skipped` : ""
      }${
        limitReached ? `; tournament limit is ${MAX_BRACKET_TEAMS} teams` : ""
      }.`,
    );
  }

  async function handleImportSelectedLibraryTeams() {
    const selectedTeams = libraryTeams.filter((team) =>
      selectedLibraryTeamIds.includes(team.id),
    );
    if (await handleImportLibraryTeams(selectedTeams)) {
      setIsLibraryImportDialogOpen(false);
      setSelectedLibraryTeamIds([]);
    }
  }

  async function handleCreateTournament(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = tournamentName.trim();
    if (!trimmedName) {
      setErrorMessage("Enter a tournament name.");
      return;
    }

    const tournament = createTournament(trimmedName, tournamentFormat);
    setErrorMessage("");
    setNotice("");
    setIsSaving(true);
    try {
      await repository.save(tournament);
      setTournaments((current) => [...current, tournament]);
      setSelectedTournamentId(tournament.id);
      setTournamentName("");
      setTournamentFormat("league");
      setShowCreateForm(false);
      setNotice(`${tournament.name} created.`);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  function resetTeamForm() {
    setEditingTeamId(null);
    setTeamName("");
    setGamerName("");
    setPlatform("");
  }

  async function handleSaveTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTournament) return;

    const trimmedName = teamName.trim();
    if (!trimmedName) {
      setErrorMessage("Enter a team name.");
      return;
    }

    if (
      teamLimitApplies &&
      !editingTeamId &&
      selectedTournament.teams.length >= MAX_BRACKET_TEAMS
    ) {
      setErrorMessage(`This tournament format supports no more than ${MAX_BRACKET_TEAMS} teams.`);
      return;
    }

    if (isDuplicateTeamName(selectedTournament.teams, trimmedName, editingTeamId ?? undefined)) {
      setErrorMessage(`A team named "${trimmedName}" already exists.`);
      return;
    }

    const existingTeam = selectedTournament.teams.find(
      (existing) => existing.id === editingTeamId,
    );
    const team: Team = {
      id: editingTeamId ?? crypto.randomUUID(),
      name: trimmedName,
      ...(gamerName.trim() ? { gamerName: gamerName.trim() } : {}),
      ...(existingTeam?.playerUsername
        ? { playerUsername: existingTeam.playerUsername }
        : {}),
      ...(platform.trim() ? { platform: platform.trim() } : {}),
    };
    const teams = editingTeamId
      ? selectedTournament.teams.map((existing) => (existing.id === editingTeamId ? team : existing))
      : [...selectedTournament.teams, team];

    const saved = await saveTournament(
      { ...selectedTournament, teams },
      editingTeamId ? "Team updated." : "Team added.",
    );
    if (saved) resetTeamForm();
  }

  function handleEditTeam(team: Team) {
    setEditingTeamId(team.id);
    setTeamName(team.name);
    setGamerName(team.gamerName ?? "");
    setPlatform(team.platform ?? "");
    setErrorMessage("");
    setNotice("");
  }

  function handleOpenPlayerLink(team: Team) {
    accountSearchRequestId.current += 1;
    setLinkingTeamId(team.id);
    setAccountSearchQuery("");
    setAccountSearchResults(null);
    setIsSearchingAccounts(false);
    setErrorMessage("");
    setNotice("");
  }

  function handleClosePlayerLink() {
    accountSearchRequestId.current += 1;
    setLinkingTeamId(null);
    setJoinedViewerAccounts([]);
    setIsLoadingJoinedViewers(false);
    setAccountSearchQuery("");
    setAccountSearchResults(null);
    setIsSearchingAccounts(false);
  }

  async function handleSearchPlayerAccounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = accountSearchQuery.trim();
    if (query.length < 3) {
      setErrorMessage("Enter at least 3 characters to search for a username.");
      return;
    }

    setErrorMessage("");
    setAccountSearchResults(null);
    setIsSearchingAccounts(true);
    const requestId = ++accountSearchRequestId.current;
    try {
      const results = await searchViewerAccounts(query);
      if (requestId === accountSearchRequestId.current) {
        setAccountSearchResults(results);
      }
    } catch (error) {
      if (requestId === accountSearchRequestId.current) {
        setErrorMessage(getErrorMessage(error));
      }
    } finally {
      if (requestId === accountSearchRequestId.current) {
        setIsSearchingAccounts(false);
      }
    }
  }

  async function handleLinkPlayer(team: Team, account: ViewerAccount | null) {
    if (!selectedTournament) return;
    setErrorMessage("");
    setNotice("");
    const previousTeam = account
      ? selectedTournament.teams.find(
          (existing) =>
            existing.id !== team.id &&
            existing.playerUsername?.toLowerCase() === account.username.toLowerCase(),
        )
      : undefined;
    const replacingExistingTeamLink = Boolean(
      team.playerUsername &&
        team.playerUsername.toLowerCase() !== account?.username.toLowerCase(),
    );
    if (fixturesPreventRemoval && (previousTeam || replacingExistingTeamLink)) {
      setErrorMessage(
        "Existing player links cannot be changed after fixtures have been created.",
      );
      return;
    }
    const switchConfirmation = previousTeam
      ? `${account?.username} is already linked to ${previousTeam.name}.${replacingExistingTeamLink ? ` ${team.name} is linked to ${team.playerUsername}.` : ""} Are you sure you want to switch their link to ${team.name}?`
      : replacingExistingTeamLink && account
        ? `${team.name} is already linked to ${team.playerUsername}. Are you sure you want to switch it to ${account.username}?`
        : replacingExistingTeamLink
            ? `Unlink the player from ${team.name}?`
            : "";
    if (switchConfirmation && !window.confirm(switchConfirmation)) return;

    const teams = selectedTournament.teams.map((existing) => {
      if (existing.id !== team.id) {
        if (
          account &&
          existing.playerUsername?.toLowerCase() === account.username.toLowerCase()
        ) {
          const { playerUsername: _playerUsername, ...unlinkedTeam } = existing;
          return unlinkedTeam;
        }
        return existing;
      }
      if (!account) {
        const { playerUsername: _playerUsername, ...unlinkedTeam } = existing;
        return unlinkedTeam;
      }
      return { ...existing, playerUsername: account.username };
    });
    const successMessage = account
      ? previousTeam
        ? `${account.username} moved from ${previousTeam.name} to ${team.name}.`
        : `${account.username} linked to ${team.name}.`
      : `Player unlinked from ${team.name}.`;
    const saved = await saveTournament({ ...selectedTournament, teams }, successMessage);
    if (saved) {
      if (activeSection === "users") {
        setSelectedJoinedViewerUsername(null);
      } else {
        handleClosePlayerLink();
      }
    }
  }

  async function handleRemoveTeam(team: Team) {
    if (!selectedTournament || fixturesPreventRemoval) return;
    if (!window.confirm(`Remove ${team.name} from this tournament?`)) return;

    const teams = selectedTournament.teams.filter((existing) => existing.id !== team.id);
    const saved = await saveTournament({ ...selectedTournament, teams }, `${team.name} removed.`);
    if (saved && editingTeamId === team.id) resetTeamForm();
  }

  async function saveInitialSchedule(
    tournament: Tournament,
    schedule: TournamentSchedule,
  ) {
    const saved = await saveTournament(
      {
        ...tournament,
        fixturesLocked: true,
        status: "running",
        stages: schedule.stages,
        matches: schedule.matches,
      },
      "Fixtures generated.",
    );
    if (saved) {
      setActiveFixtureView("qualifying");
      setActiveSection("fixtures");
    }
  }

  async function handleGenerateFixtures() {
    if (!selectedTournament) return;
    setErrorMessage("");
    if (selectedTournament.format === "knockout") {
      setShowKnockoutDrawDialog(true);
      return;
    }

    let schedule: TournamentSchedule;
    try {
      schedule = generateInitialTournamentSchedule(selectedTournament);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
      return;
    }

    if (
      selectedTournament.format === "groups-knockout" &&
      selectedTournament.settings.groups?.split !== "manual"
    ) {
      setDrawAnimation(
        getDrawAnimation("groups", selectedTournament, schedule, teamsForDisplay),
      );
      return;
    }
    await saveInitialSchedule(selectedTournament, schedule);
  }

  async function handleStartKnockoutDraw(
    mode: "manual" | "random",
    pairs?: ManualKnockoutPair[],
  ) {
    if (!selectedTournament) return;
    setErrorMessage("");
    let schedule: TournamentSchedule;
    try {
      schedule = generateInitialTournamentSchedule(selectedTournament, {
        knockoutDrawMode: mode,
        manualKnockoutPairs: pairs,
      });
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
      return;
    }
    setShowKnockoutDrawDialog(false);
    if (mode === "random") {
      setDrawAnimation(
        getDrawAnimation(
          "knockout",
          selectedTournament,
          schedule,
          teamsForDisplay,
        ),
      );
      return;
    }
    await saveInitialSchedule(selectedTournament, schedule);
  }

  async function handleCompleteDrawAnimation() {
    if (!drawAnimation) return;
    const { tournament, schedule } = drawAnimation;
    setDrawAnimation(null);
    await saveInitialSchedule(tournament, schedule);
  }

  async function handleGeneratePlayoffs() {
    if (!selectedTournament || !playoffSchedule) return;
    const saved = await saveTournament(
      {
        ...selectedTournament,
        status: "running",
        stages: [...selectedTournament.stages, ...playoffSchedule.stages],
        matches: [...selectedTournament.matches, ...playoffSchedule.matches],
      },
      "Playoff bracket generated.",
    );
    if (saved) {
      setActiveFixtureView("knockout");
      setActiveSection("fixtures");
    }
  }

  async function handleJoinWithInviteLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const viewToken = extractViewerTokenFromInviteLink(
      inviteLink,
      window.location.origin,
    );
    if (!viewToken) {
      setInviteLinkError("Enter a valid Kickoff Hub invite link.");
      return;
    }

    setIsJoiningInvite(true);
    setInviteLinkError("");
    let hasJoined = false;
    try {
      await joinViewerShare(viewToken);
      hasJoined = true;
      const joinedTournaments = await loadJoinedViewerTournaments();
      setJoinedViewerTournaments(joinedTournaments);
      setDashboardRoleTab("viewer");
      setInviteLink("");
      setIsJoinInviteDialogOpen(false);
      setNotice("Tournament joined and added to your Viewer list.");
      setErrorMessage("");
    } catch (error) {
      setInviteLinkError(
        hasJoined
          ? `Tournament joined, but your Viewer list could not be refreshed: ${getErrorMessage(error)}`
          : getErrorMessage(error),
      );
    } finally {
      setIsJoiningInvite(false);
    }
  }

  async function handleAutoFillFixtureScores() {
    if (!selectedTournament || selectedTournament.matches.length === 0) return;
    await saveTournament(
      autoFillFixtureScores(selectedTournament),
      "Test scores saved. You can delete the fixtures to clear them.",
    );
  }

  async function handleSaveScore(matchId: string) {
    if (!selectedTournament) return;
    const draft = scoreDrafts[matchId];
    if (!draft) return;
    const sourceMatch = selectedTournament.matches.find((match) => match.id === matchId);
    if (!sourceMatch || !sourceMatch.homeTeamId || !sourceMatch.awayTeamId) {
      setErrorMessage("This match does not have both teams assigned yet.");
      return;
    }
    if (draft.home.trim() === "" || draft.away.trim() === "") {
      setErrorMessage("Enter both scores before saving.");
      return;
    }

    const homeScore = Number(draft.home);
    const awayScore = Number(draft.away);
    if (!Number.isInteger(homeScore) || !Number.isInteger(awayScore) || homeScore < 0 || awayScore < 0) {
      setErrorMessage("Scores must be non-negative whole numbers.");
      return;
    }

    const isKnockoutMatch =
      selectedTournament.stages.find((stage) => stage.id === sourceMatch.stageId)?.type === "knockout";
    if (isKnockoutMatch && isKnockoutMatchLocked(selectedTournament, matchId)) {
      setErrorMessage("This knockout round is locked because it is complete or a later round has started.");
      return;
    }
    if (isKnockoutMatch) {
      const stageMatches = selectedTournament.matches.filter(
        (match) => match.stageId === sourceMatch.stageId,
      );
      const finalRound = Math.max(
        ...stageMatches
          .filter((match) => match.bracketPosition !== "third-place")
          .map((match) => match.round),
      );
      const thirdPlaceMatches = stageMatches.filter(
        (match) => match.bracketPosition === "third-place",
      );
      if (
        sourceMatch.round === finalRound &&
        sourceMatch.bracketPosition !== "third-place" &&
        thirdPlaceMatches.some((match) => match.status !== "played")
      ) {
        setErrorMessage("Record the third-place playoff before the championship final.");
        return;
      }
    }
    const usesTwoLegs =
      selectedTournament.settings.knockout?.legs === 2 &&
      sourceMatch.leg !== undefined;
    if (isKnockoutMatch && !usesTwoLegs && homeScore === awayScore) {
      setErrorMessage("Knockout matches need a winner. Enter the decisive final score.");
      return;
    }

    let matches = selectedTournament.matches.map((match) =>
      match.id === matchId
        ? { ...match, status: "played" as const, homeScore, awayScore }
        : match,
    );
    if (isKnockoutMatch) {
      const tieMatches = matches.filter(
        (match) =>
          match.stageId === sourceMatch.stageId &&
          match.round === sourceMatch.round &&
          match.bracketPosition === sourceMatch.bracketPosition &&
          (sourceMatch.bracketPosition === "third-place"
            ? true
            : sourceMatch.bracketTie !== undefined
              ? match.bracketTie === sourceMatch.bracketTie
              : match.id === sourceMatch.id),
      );
      const tieIsComplete = tieMatches.every(
        (match) => match.status === "played" || match.status === "walkover",
      );
      const tieResult = tieIsComplete
        ? getKnockoutTieResult(matches, matchId)
        : undefined;
      if (tieIsComplete && !tieResult) {
        setErrorMessage(
          "The aggregate is level. Enter the second-leg score after extra time or penalties so the tie has a winner.",
        );
        return;
      }

      if (tieIsComplete && tieResult) {
        const address = sourceMatch.id.match(/-ko-r(\d+)-m(\d+)/);
        const round = sourceMatch.round;
        const tieNumber = sourceMatch.bracketTie ?? Number(address?.[2]);
        const stageMatches = matches.filter(
          (match) => match.stageId === sourceMatch.stageId,
        );
        const finalRound = Math.max(
          ...stageMatches
            .filter((match) => match.bracketPosition !== "third-place")
            .map((match) => match.round),
        );

        if (round < finalRound && sourceMatch.bracketPosition !== "third-place") {
          const nextRound = round + 1;
          const nextTieNumber = Math.ceil(tieNumber / 2);
          const winnerAdvancesHome = tieNumber % 2 === 1;
          matches = matches.map((match) => {
            if (
              match.stageId !== sourceMatch.stageId ||
              match.round !== nextRound ||
              (match.bracketTie !== nextTieNumber &&
                match.id !== `${sourceMatch.stageId}-ko-r${nextRound}-m${nextTieNumber}`)
            ) {
              return match;
            }
            const isSecondLeg = match.leg === 2;
            return winnerAdvancesHome
              ? isSecondLeg
                ? { ...match, awayTeamId: tieResult.winnerTeamId }
                : { ...match, homeTeamId: tieResult.winnerTeamId }
              : isSecondLeg
                ? { ...match, homeTeamId: tieResult.winnerTeamId }
                : { ...match, awayTeamId: tieResult.winnerTeamId };
          });
        }

        if (round === finalRound - 1 && sourceMatch.bracketPosition !== "third-place") {
          const loserAdvancesHome = tieNumber % 2 === 1;
          matches = matches.map((match) => {
            if (
              match.stageId !== sourceMatch.stageId ||
              match.bracketPosition !== "third-place"
            ) {
              return match;
            }
            const isSecondLeg = match.leg === 2;
            return loserAdvancesHome
              ? isSecondLeg
                ? { ...match, awayTeamId: tieResult.loserTeamId }
                : { ...match, homeTeamId: tieResult.loserTeamId }
              : isSecondLeg
                ? { ...match, homeTeamId: tieResult.loserTeamId }
                : { ...match, awayTeamId: tieResult.loserTeamId };
          });
        }
      }
    }
    const updatedTournament = { ...selectedTournament, matches };
    await saveTournament(
      {
        ...updatedTournament,
        status: isTournamentComplete(updatedTournament) ? "finished" : "running",
      },
      "Score saved.",
    );
  }

  async function handleUpdatePoints(field: "win" | "draw" | "loss", value: string) {
    if (!selectedTournament) return;
    const points = Number(value);
    if (!Number.isFinite(points) || !Number.isInteger(points)) return;
    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          points: { ...selectedTournament.settings.points, [field]: points },
        },
      },
      "Tournament settings updated.",
    );
  }

  async function handleUpdateLeagueLegs(legs: 1 | 2) {
    if (!selectedTournament) return;
    await saveTournament(
      {
        ...selectedTournament,
        settings: { ...selectedTournament.settings, leagueLegs: legs },
      },
      "Tournament settings updated.",
    );
  }

  async function handleUpdateKnockoutLegs(legs: 1 | 2) {
    if (!selectedTournament || !selectedTournament.settings.knockout) return;
    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          knockout: { ...selectedTournament.settings.knockout, legs },
        },
      },
      "Tournament settings updated.",
    );
  }

  async function handleUpdateRoundDeadlineHours(value: string) {
    if (!selectedTournament) return;
    const roundDeadlineHours =
      value === "off"
        ? undefined
        : ([3, 6, 12, 24] as const).find(
            (hours) => String(hours) === value,
          );
    if (value !== "off" && roundDeadlineHours === undefined) {
      setErrorMessage("Choose a valid round deadline.");
      return;
    }

    const matches =
      roundDeadlineHours === undefined
        ? selectedTournament.matches.map((match) => {
            const { roundStartedAt: _roundStartedAt, ...matchWithoutDeadline } = match;
            return matchWithoutDeadline;
          })
        : selectedTournament.matches;
    await saveTournament(
      {
        ...selectedTournament,
        matches,
        settings: { ...selectedTournament.settings, roundDeadlineHours },
      },
      "Round deadline updated.",
    );
  }

  async function handleUpdateGroupSetting(
    field: "count" | "teamsPerGroup",
    value: string,
  ) {
    if (!selectedTournament) return;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 2) {
      setErrorMessage("Group settings must be whole numbers of at least 2.");
      return;
    }

    const currentGroups = selectedTournament.settings.groups ?? {
      count: 2,
      teamsPerGroup: 4,
      split: "random" as const,
    };
    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          groups: { ...currentGroups, [field]: number },
        },
      },
      "Tournament settings updated.",
    );
  }

  async function handleUpdateGroupQualificationCount(value: string) {
    if (!selectedTournament) return;
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) {
      setErrorMessage("The number advancing from each group must be a whole number.");
      return;
    }

    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          qualification: {
            mode: "per-group",
            count,
          },
        },
      },
      "Tournament settings updated.",
    );
  }

  async function handleUpdateGroupSplit(split: "random" | "manual") {
    if (!selectedTournament) return;
    const groups = selectedTournament.settings.groups ?? {
      count: 2,
      teamsPerGroup: 4,
      split: "random" as const,
    };
    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          groups: { ...groups, split },
        },
      },
      "Tournament settings updated.",
    );
  }

  async function handleAssignTeamToGroup(teamId: string, value: string) {
    if (!selectedTournament) return;
    const groups = selectedTournament.settings.groups ?? {
      count: 2,
      teamsPerGroup: 4,
      split: "manual" as const,
    };
    const assignments = { ...groups.assignments };
    if (value === "") {
      delete assignments[teamId];
    } else {
      const groupIndex = Number(value);
      if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= groups.count) {
        setErrorMessage("Choose a valid group for this team.");
        return;
      }
      assignments[teamId] = groupIndex;
    }

    await saveTournament(
      {
        ...selectedTournament,
        settings: {
          ...selectedTournament.settings,
          groups: { ...groups, split: "manual", assignments },
        },
      },
      "Group assignment saved.",
    );
  }

  async function handleConfirmDelete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTournament || !deleteTarget || deleteConfirmation !== "DELETE") return;

    if (deleteTarget === "fixtures" || deleteTarget === "qualifying-fixtures") {
      const saved = await saveTournament(
        clearTournamentFixtures(selectedTournament, "all"),
        deleteTarget === "qualifying-fixtures"
          ? `${qualifyingPhaseTitle} and knockout fixtures deleted. Teams have been kept.`
          : "Fixture schedule deleted. Teams have been kept.",
      );
      if (saved) {
        setActiveFixtureView("qualifying");
        setDeleteTarget(null);
        setDeleteConfirmation("");
      }
      return;
    }

    if (deleteTarget === "knockout-fixtures") {
      const saved = await saveTournament(
        clearTournamentFixtures(selectedTournament, "knockout"),
        "Knockout fixtures deleted. League/group fixtures have been kept.",
      );
      if (saved) {
        setActiveFixtureView("qualifying");
        setDeleteTarget(null);
        setDeleteConfirmation("");
      }
      return;
    }

    setErrorMessage("");
    setNotice("");
    setIsSaving(true);
    try {
      const ownerCredentials = shareCredentials[selectedTournament.id];
      if (ownerCredentials) {
        await revokeShare(ownerCredentials);
        const remainingCredentials = { ...shareCredentials };
        delete remainingCredentials[selectedTournament.id];
        writeShareCredentials(
          remainingCredentials,
          window.localStorage,
          shareCredentialsStorageKey,
        );
        setShareCredentials(remainingCredentials);
      }
      await repository.delete(selectedTournament.id);
      const remainingTournaments = tournaments.filter(
        (tournament) => tournament.id !== selectedTournament.id,
      );
      setTournaments(remainingTournaments);
      setSelectedTournamentId(remainingTournaments[0]?.id ?? "");
      setActiveSection("home");
      resetTeamForm();
      setShowCreateForm(false);
      setDeleteTarget(null);
      setDeleteConfirmation("");
      setNotice(`${selectedTournament.name} deleted.`);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  const selectedJoinedViewer = joinedViewerAccounts.find(
    (viewer) => viewer.username === selectedJoinedViewerUsername,
  );

  if (isLoading) {
    return (
      <main className="app-shell">
        <p role="status">Loading tournaments…</p>
      </main>
    );
  }

  return (
    <main className="app-shell">
      {activeSection !== "home" &&
        selectedTournament &&
        tournamentWinner &&
        (minimizedCelebrations.has(selectedTournament.id) ? (
          <div className="winner-minimized" role="status">
            <span className="winner-minimized-label">
              <span aria-hidden="true">🏆</span>
              {winnerAvatarUrl && (
                <img
                  className="winner-profile-picture"
                  src={winnerAvatarUrl}
                  alt={`${tournamentWinner.name} winner profile`}
                />
              )}
              <strong>{tournamentWinner.name}</strong>
              <span>Champion</span>
            </span>
            <button
              className="winner-minimized-open"
              type="button"
              onClick={() =>
                setMinimizedCelebrations((current) => {
                  const updated = new Set(current);
                  updated.delete(selectedTournament.id);
                  return updated;
                })
              }
            >
              View celebration
            </button>
          </div>
        ) : (
          <section
            className="winner-celebration"
            aria-labelledby="winner-celebration-title"
            aria-live="polite"
          >
            <div className="winner-confetti" aria-hidden="true">
              {Array.from({ length: 16 }, (_, index) => (
                <span key={index} />
              ))}
            </div>
            <button
              className="winner-celebration-close"
              type="button"
              aria-label="Minimize winner celebration"
              onClick={() =>
                setMinimizedCelebrations((current) =>
                  new Set(current).add(selectedTournament.id),
                )
              }
            >
              ×
            </button>
            <p className="eyebrow">Tournament champion</p>
            <span className="winner-trophy" aria-hidden="true">🏆</span>
            {winnerAvatarUrl && (
              <img
                className="winner-profile-picture"
                src={winnerAvatarUrl}
                alt={`${tournamentWinner.name} winner profile`}
              />
            )}
            <h2 id="winner-celebration-title">{tournamentWinner.name}</h2>
            <p>{selectedTournament.name} winners!</p>
            {tournamentRunnerUp && (
              <p className="winner-podium-place winner-podium-silver">
                <span>Silver · Finalist</span>
                {runnerUpAvatarUrl && (
                  <img
                    className="winner-podium-avatar"
                    src={runnerUpAvatarUrl}
                    alt=""
                  />
                )}
                <strong>{tournamentRunnerUp.name}</strong>
              </p>
            )}
            {thirdPlaceWinner && (
              <p className="winner-podium-place winner-podium-bronze">
                <span>Bronze · Third place</span>
                {thirdPlaceWinnerAvatarUrl && (
                  <img
                    className="winner-podium-avatar"
                    src={thirdPlaceWinnerAvatarUrl}
                    alt=""
                  />
                )}
                <strong>{thirdPlaceWinner.name}</strong>
              </p>
            )}
          </section>
        ))}
      <div className={activeSection === "home" ? "home-dashboard-top" : undefined}>
      <header className="app-header">
        <div>
          <p className="eyebrow">Tournament manager</p>
          <h1>Kickoff Hub</h1>
        </div>
        <div className="app-header-actions">
          {tournaments.length > 0 &&
            activeSection !== "home" &&
            activeSection !== "library" &&
            activeSection !== "users" && (
            <div className="tournament-switcher">
              <label htmlFor="tournament-select">Your tournaments ({tournaments.length})</label>
              <select
                id="tournament-select"
                value={selectedTournamentId}
                onChange={(event) => {
                  setSelectedTournamentId(event.target.value);
                  setActiveSection((current) => current === "library" ? "library" : "setup");
                    setIsLibraryImportDialogOpen(false);
                    setSelectedLibraryTeamIds([]);
                  setDeleteTarget(null);
                  setDeleteConfirmation("");
                  resetTeamForm();
                  setErrorMessage("");
                  setNotice("");
                }}
              >
                {tournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            className="button button-secondary"
            type="button"
            onClick={() => {
              setActiveSection((current) =>
                current === "library"
                  ? selectedTournament
                    ? "setup"
                    : "home"
                  : "library",
              );
              if (activeSection === "library" && selectedTournament) {
                setShowCreateForm(false);
              }
              setIsLibraryImportDialogOpen(false);
              setSelectedLibraryTeamIds([]);
              setIsViewerShareDialogOpen(false);
              setErrorMessage("");
              setNotice("");
            }}
          >
            {activeSection === "library"
              ? selectedTournament
                ? "Return to tournament"
                : "Back to home"
              : "Team library"}
          </button>
          <button
            className="button button-secondary"
            type="button"
            aria-current={activeSection === "users" ? "page" : undefined}
            onClick={() => {
              setActiveSection((current) => current === "users" ? "home" : "users");
              setShowCreateForm(false);
              setIsLibraryImportDialogOpen(false);
              setSelectedLibraryTeamIds([]);
              setIsViewerShareDialogOpen(false);
              setSelectedJoinedViewerUsername(null);
              setErrorMessage("");
              setNotice("");
            }}
          >
            Users
          </button>
          {activeSection !== "home" && activeSection !== "library" && (
            <button
              className="button button-secondary"
              type="button"
              onClick={() => {
                setActiveSection("home");
                setShowCreateForm(false);
                setIsLibraryImportDialogOpen(false);
                setSelectedLibraryTeamIds([]);
                setIsViewerShareDialogOpen(false);
                setErrorMessage("");
                setNotice("");
              }}
            >
              Home
            </button>
          )}
        </div>
      </header>

      <AccountAccess
        account={account}
        isLoading={false}
        onAccountChange={onAccountChange}
        titlePrefix="Admin account"
        compactSignedIn
      />

      {activeSection === "home" && (
        <section className="panel dashboard-welcome" aria-labelledby="dashboard-title">
          <div className="dashboard-welcome-copy">
            <p className="eyebrow">Matchday workspace</p>
            <h2 id="dashboard-title">Welcome back, {account.username}</h2>
            <p>Plan the next fixture, track results, and keep every competition moving.</p>
          </div>
          <div className="dashboard-home-actions">
            <button
              className="button button-primary"
              type="button"
              onClick={() => {
                setActiveSection("setup");
                setShowCreateForm(true);
                setErrorMessage("");
                setNotice("");
              }}
            >
              + Create tournament
            </button>
            <button
              className="button button-secondary"
              type="button"
              aria-haspopup="dialog"
              aria-expanded={isJoinInviteDialogOpen}
              onClick={() => {
                setInviteLink("");
                setInviteLinkError("");
                setIsJoinInviteDialogOpen(true);
                setErrorMessage("");
                setNotice("");
              }}
            >
              Join with invite link
            </button>
          </div>
        </section>
      )}
      </div>

      {errorMessage && (
        <div className="message message-error" role="alert">
          {errorMessage}
        </div>
      )}
      {notice && (
        <div className="message message-success" role="status">
          {notice}
        </div>
      )}

      {activeSection === "home" ? (
        <div className="dashboard">
          {isJoinInviteDialogOpen && (
            <div
              className="confirm-backdrop viewer-share-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget && !isJoiningInvite) {
                  setIsJoinInviteDialogOpen(false);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !isJoiningInvite) {
                  setIsJoinInviteDialogOpen(false);
                }
              }}
            >
              <form
                className="confirm-dialog confirm-form viewer-share-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="join-invite-title"
                onSubmit={(event) => void handleJoinWithInviteLink(event)}
              >
                <div className="viewer-share-dialog-heading">
                  <div>
                    <p className="eyebrow">Viewer access</p>
                    <h2 id="join-invite-title">Join with an invite link</h2>
                  </div>
                  <button
                    className="button button-quiet viewer-share-close"
                    type="button"
                    aria-label="Close invite dialog"
                    onClick={() => setIsJoinInviteDialogOpen(false)}
                    disabled={isJoiningInvite}
                  >
                    ×
                  </button>
                </div>
                <p className="viewer-share-dialog-description">
                  Paste a tournament invite link to join it. It will appear in your Viewer tab.
                </p>
                <label htmlFor="tournament-invite-link">
                  Invite link
                  <input
                    id="tournament-invite-link"
                    type="url"
                    required
                    autoFocus
                    placeholder="https://example.com/?view=token"
                    value={inviteLink}
                    onChange={(event) => {
                      setInviteLink(event.target.value);
                      setInviteLinkError("");
                    }}
                    disabled={isJoiningInvite}
                  />
                </label>
                {inviteLinkError && (
                  <p className="message message-error" role="alert">
                    {inviteLinkError}
                  </p>
                )}
                <div className="form-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => setIsJoinInviteDialogOpen(false)}
                    disabled={isJoiningInvite}
                  >
                    Cancel
                  </button>
                  <button
                    className="button button-primary"
                    type="submit"
                    disabled={isJoiningInvite}
                  >
                    {isJoiningInvite ? "Joining…" : "Join tournament"}
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="dashboard-role-tabs" role="group" aria-label="Tournament role">
            <button
              className={`dashboard-role-tab${dashboardRoleTab === "admin" ? " dashboard-role-tab-active" : ""}`}
              type="button"
              aria-pressed={dashboardRoleTab === "admin"}
              onClick={() => setDashboardRoleTab("admin")}
            >
              Admin <span>{tournaments.length}</span>
            </button>
            <button
              className={`dashboard-role-tab${dashboardRoleTab === "viewer" ? " dashboard-role-tab-active" : ""}`}
              type="button"
              aria-pressed={dashboardRoleTab === "viewer"}
              onClick={() => setDashboardRoleTab("viewer")}
            >
              Viewer <span>{joinedViewerOnlyTournaments.length}</span>
            </button>
          </div>

          {dashboardRoleTab === "admin" ? (
            <section className="panel dashboard-role-section" aria-labelledby="admin-tournaments-heading">
              <div className="dashboard-role-heading">
                <div>
                  <p className="eyebrow">Admin</p>
                  <h3 id="admin-tournaments-heading">Managed by you</h3>
                </div>
                <span className="team-count">
                  {tournaments.length} {tournaments.length === 1 ? "tournament" : "tournaments"}
                </span>
              </div>
              {tournaments.length === 0 ? (
                <p className="dashboard-role-message">
                  You don’t manage any tournaments yet. Use the Create tournament button above to start one.
                </p>
              ) : (
                <div className="dashboard-tournaments" aria-label="Tournaments you manage">
                      {visibleAdminTournaments.map((tournament) => {
                    const isSelected = tournament.id === selectedTournamentId;
                    const completedMatches = tournament.matches.filter(
                      (match) => match.status === "played",
                    ).length;
                    const matchProgress = tournament.matches.length === 0
                      ? 0
                      : Math.round((completedMatches / tournament.matches.length) * 100);
                    const statusLabel =
                      tournament.status === "finished"
                        ? "Finished"
                        : tournament.status === "running"
                          ? "In progress"
                          : "Setup";
                    return (
                      <div
                        className={`dashboard-tournament-card${isSelected ? " dashboard-tournament-card-selected" : ""}`}
                        key={tournament.id}
                        aria-current={isSelected ? "true" : undefined}
                      >
                        <button
                          className="dashboard-tournament-open-button"
                          type="button"
                          onClick={() => {
                            setSelectedTournamentId(tournament.id);
                            setActiveSection("setup");
                            setShowCreateForm(false);
                            setIsViewerShareDialogOpen(false);
                            setDeleteTarget(null);
                            setDeleteConfirmation("");
                            resetTeamForm();
                            setErrorMessage("");
                            setNotice("");
                          }}
                        >
                          <span className="dashboard-tournament-card-heading">
                            <strong>{tournament.name}</strong>
                            <span className={`dashboard-status dashboard-status-${tournament.status}`}>
                              {statusLabel}
                            </span>
                          </span>
                          <span className="dashboard-tournament-format">
                            <span className="dashboard-format-icon" aria-hidden="true">
                              {tournament.format === "league" ? "L" :
                                tournament.format === "knockout" ? "K" : "LK"}
                            </span>
                            {formatLabels[tournament.format]}
                          </span>
                          <span className="dashboard-tournament-meta">
                            <span>{tournament.teams.length} teams</span>
                            <span>{completedMatches}/{tournament.matches.length} matches played</span>
                          </span>
                          {tournament.matches.length > 0 && (
                            <span className="dashboard-match-progress" aria-label={`${matchProgress}% of matches played`}>
                              <span style={{ width: `${matchProgress}%` }} />
                            </span>
                          )}
                          <span className="dashboard-tournament-open">
                            Open admin <span aria-hidden="true">→</span>
                          </span>
                        </button>
                        <div className="dashboard-tournament-card-actions">
                          <button
                            className="button button-quiet dashboard-tournament-delete"
                            type="button"
                            aria-label={`Delete ${tournament.name}`}
                            onClick={() => {
                              setSelectedTournamentId(tournament.id);
                              setErrorMessage("");
                              setDeleteTarget("tournament");
                              setDeleteConfirmation("");
                            }}
                            disabled={isSaving}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {tournaments.length > dashboardPageSize && (
                <nav className="dashboard-pagination" aria-label="Managed tournaments pages">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => setAdminTournamentPage((page) => Math.max(1, page - 1))}
                    disabled={adminTournamentPage === 1}
                  >
                    Previous
                  </button>
                  <span>
                    Page {adminTournamentPage} of {adminTournamentPageCount}
                  </span>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      setAdminTournamentPage((page) =>
                        Math.min(adminTournamentPageCount, page + 1),
                      )
                    }
                    disabled={adminTournamentPage === adminTournamentPageCount}
                  >
                    Next
                  </button>
                </nav>
              )}
            </section>
          ) : (
            <section
              className="panel dashboard-role-section"
              aria-labelledby="viewer-tournaments-heading"
            >
              <div className="dashboard-role-heading">
                <div>
                  <p className="eyebrow">Viewer</p>
                  <h3 id="viewer-tournaments-heading">Joined as viewer</h3>
                </div>
                <span className="team-count">
                  {joinedViewerOnlyTournaments.length}{" "}
                  {joinedViewerOnlyTournaments.length === 1 ? "tournament" : "tournaments"}
                </span>
              </div>
              {isLoadingJoinedViewerTournaments ? (
                <p className="dashboard-role-message" role="status">
                  Loading your joined tournaments…
                </p>
              ) : joinedViewerOnlyTournaments.length === 0 ? (
                <p className="dashboard-role-message">
                  Join an invited tournament once and it will stay here for next time.
                </p>
              ) : (
                <div className="dashboard-tournaments" aria-label="Tournaments you joined">
                  {visibleViewerTournaments.map(({ tournament, viewToken }) => {
                    const completedMatches = tournament.matches.filter(
                      (match) => match.status === "played",
                    ).length;
                    const matchProgress = tournament.matches.length === 0
                      ? 0
                      : Math.round((completedMatches / tournament.matches.length) * 100);
                    const statusLabel =
                      tournament.status === "finished"
                        ? "Finished"
                        : tournament.status === "running"
                          ? "In progress"
                          : "Setup";
                    return (
                      <a
                        className="dashboard-tournament-card viewer-home-tournament-card"
                        key={`${tournament.id}-${viewToken}`}
                        href={`/?view=${encodeURIComponent(viewToken)}`}
                      >
                        <span className="dashboard-tournament-card-heading">
                          <strong>{tournament.name}</strong>
                          <span className={`dashboard-status dashboard-status-${tournament.status}`}>
                            {statusLabel}
                          </span>
                        </span>
                        <span className="dashboard-tournament-format">
                          <span className="dashboard-format-icon" aria-hidden="true">
                            {tournament.format === "league" ? "L" :
                              tournament.format === "knockout" ? "K" : "LK"}
                          </span>
                          {formatLabels[tournament.format]}
                        </span>
                        <span className="dashboard-tournament-meta">
                          <span>{tournament.teams.length} teams</span>
                          <span>{completedMatches}/{tournament.matches.length} matches played</span>
                        </span>
                        {tournament.matches.length > 0 && (
                          <span className="dashboard-match-progress" aria-label={`${matchProgress}% of matches played`}>
                            <span style={{ width: `${matchProgress}%` }} />
                          </span>
                        )}
                        <span className="dashboard-tournament-open">
                          Open as viewer <span aria-hidden="true">→</span>
                        </span>
                      </a>
                    );
                  })}
                </div>
              )}
              {joinedViewerOnlyTournaments.length > dashboardPageSize && (
                <nav className="dashboard-pagination" aria-label="Joined tournaments pages">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => setViewerTournamentPage((page) => Math.max(1, page - 1))}
                    disabled={viewerTournamentPage === 1}
                  >
                    Previous
                  </button>
                  <span>
                    Page {viewerTournamentPage} of {viewerTournamentPageCount}
                  </span>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      setViewerTournamentPage((page) =>
                        Math.min(viewerTournamentPageCount, page + 1),
                      )
                    }
                    disabled={viewerTournamentPage === viewerTournamentPageCount}
                  >
                    Next
                  </button>
                </nav>
              )}
            </section>
          )}
        </div>
      ) : activeSection === "library" ? (
        <section className="panel library-panel" aria-labelledby="team-library-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Reusable roster</p>
              <h2 id="team-library-heading">Team library</h2>
            </div>
            <div className="library-panel-actions">
              <span className="team-count">
                {libraryTeams.length} {libraryTeams.length === 1 ? "team" : "teams"}
              </span>
              {selectedTournament && (
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => {
                    setActiveSection("setup");
                    setShowCreateForm(false);
                    setSelectedLibraryTeamIds([]);
                    setErrorMessage("");
                    setNotice("");
                  }}
                >
                  Return to tournament
                </button>
              )}
            </div>
          </div>
          <p className="form-hint library-description">
            {selectedTournament
              ? `Select saved teams to import into ${selectedTournament.name}.`
              : "Add reusable teams here. Choose them from a tournament’s Teams page when you’re ready to use them."}
          </p>

          {isLibraryLoading ? (
            <p role="status">Loading your team library…</p>
          ) : (
            <>
              <form className="team-form library-add-form" onSubmit={handleAddLibraryTeam}>
                <h3>Add a team</h3>
                <label>
                  Team name
                  <input
                    value={libraryTeamName}
                    onChange={(event) => setLibraryTeamName(event.target.value)}
                    placeholder="e.g. Northside FC"
                    maxLength={60}
                    required
                  />
                </label>
                <button className="button button-primary" type="submit" disabled={isLibrarySaving}>
                  Save to library
                </button>
              </form>

              <section className="club-presets" aria-labelledby="club-presets-heading">
                <div className="preset-heading">
                  <div>
                    <h3 id="club-presets-heading">Built-in European clubs</h3>
                    <p className="form-hint">
                      Choose clubs to add to your library, or add all clubs that are not already saved.
                    </p>
                  </div>
                  <div className="preset-actions">
                    <button
                      className="button button-secondary"
                      type="button"
                      onClick={() => void handleAddPresetTeams(selectedPresetNames)}
                      disabled={isLibrarySaving || selectedPresetNames.length === 0}
                    >
                      Add selected
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      onClick={() => void handleAddPresetTeams(europeanClubPresets)}
                      disabled={isLibrarySaving || availableClubPresets.length === 0}
                    >
                      Add all available ({availableClubPresets.length})
                    </button>
                  </div>
                </div>
                <fieldset className="club-preset-list" disabled={isLibrarySaving}>
                  <legend className="form-hint">European football club presets</legend>
                  {europeanClubPresets.map((name, index) => {
                    const alreadySaved = !availableClubPresets.includes(name);
                    return (
                      <label className="club-preset-option" key={name} htmlFor={`club-preset-${index}`}>
                        <input
                          id={`club-preset-${index}`}
                          type="checkbox"
                          checked={selectedPresetNames.includes(name)}
                          disabled={alreadySaved}
                          onChange={(event) =>
                            setSelectedPresetNames((current) =>
                              event.target.checked
                                ? [...current, name]
                                : current.filter((selected) => selected !== name),
                            )
                          }
                        />
                        <span>{name}</span>
                        {alreadySaved && <span className="form-hint">Saved</span>}
                      </label>
                    );
                  })}
                </fieldset>
              </section>

              <div className="team-list-heading library-list-heading">
                <h3>Saved teams</h3>
                <div className="library-selection-actions">
                  {libraryTeams.length > 0 && (
                    <span className="form-hint">Names are unique within your library.</span>
                  )}
                  {selectedTournament && (
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => void handleImportSelectedLibraryTeams()}
                      disabled={
                        isSaving ||
                        isLibraryLoading ||
                        fixturesPreventRemoval ||
                        remainingTournamentTeamSlots === 0 ||
                        selectedLibraryTeamIds.length === 0
                      }
                    >
                      {isSaving
                        ? "Importing teams…"
                        : `Import selected teams (${selectedLibraryTeamIds.length})`}
                    </button>
                  )}
                </div>
              </div>
              {selectedTournament && fixturesPreventRemoval && (
                <p className="form-hint lock-notice">
                  Delete this tournament’s fixtures before importing more teams.
                </p>
              )}
              {libraryTeams.length === 0 ? (
                <p className="empty-state">Your team library is empty. Add teams above or choose from the presets.</p>
              ) : (
                <ul className="team-list">
                  {libraryTeams.map((team) => {
                    const alreadyAdded = selectedTournament
                      ? isDuplicateTeamName(selectedTournament.teams, team.name)
                      : false;
                    const isChecked = selectedLibraryTeamIds.includes(team.id);
                    const importLimitReached =
                      remainingTournamentTeamSlots !== null &&
                      selectedLibraryTeamIds.length >= remainingTournamentTeamSlots;
                    return (
                      <li className="team-row" key={team.id}>
                        {selectedTournament && (
                          <label className="library-team-select">
                            <input
                              type="checkbox"
                              aria-label={`Select ${team.name} for import`}
                              checked={isChecked}
                              disabled={
                                fixturesPreventRemoval ||
                                alreadyAdded ||
                                (!isChecked && importLimitReached)
                              }
                              onChange={(event) =>
                                setSelectedLibraryTeamIds((current) =>
                                  event.target.checked
                                    ? [...current, team.id]
                                    : current.filter((id) => id !== team.id),
                                )
                              }
                            />
                            <span>Select</span>
                          </label>
                        )}
                        <div className="team-details">
                          <strong>{team.name}</strong>
                          {(team.gamerName || team.playerUsername || team.platform) && (
                            <span className="team-meta">
                              {[
                                team.gamerName,
                                team.playerUsername ? `Account: ${team.playerUsername}` : "",
                                team.platform,
                              ]
                                .filter(Boolean)
                                .join(" · ")
                              }
                            </span>
                          )}
                        </div>
                        <div className="team-actions">
                          {alreadyAdded && (
                            <span className="library-import-tag">Added</span>
                          )}
                          <button
                            className="button button-quiet button-danger"
                            type="button"
                            onClick={() => void handleRemoveLibraryTeam(team)}
                            disabled={isLibrarySaving}
                            aria-label={`Remove ${team.name} from library`}
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      ) : activeSection === "users" ? (
        <section className="panel users-panel" aria-labelledby="users-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{selectedTournament?.name ?? "Tournament participants"}</p>
              <h2 id="users-heading">Users</h2>
            </div>
            {selectedShareCredentials && (
              <button
                className="button button-secondary"
                type="button"
                onClick={() => setJoinedViewersRefreshKey((current) => current + 1)}
                disabled={isLoadingJoinedViewers}
              >
                {isLoadingJoinedViewers ? "Refreshing…" : "Refresh"}
              </button>
            )}
          </div>
          {selectedTournament && selectedShareCredentials && (
            <section className="registration-admin" aria-labelledby="team-registration-heading">
              <div className="registration-admin-heading">
                <div>
                  <h3 id="team-registration-heading">Team registration</h3>
                </div>
                <button
                  className={`button ${isRegistrationOpen ? "button-secondary" : "button-primary"}`}
                  type="button"
                  onClick={() => void handleToggleRegistration()}
                  disabled={
                    isUpdatingRegistrationOpen ||
                    isSaving ||
                    (!isRegistrationOpen && fixturesPreventRemoval)
                  }
                  title={
                    !isRegistrationOpen && fixturesPreventRemoval
                      ? "Delete the fixtures before reopening registration."
                      : undefined
                  }
                >
                  {isUpdatingRegistrationOpen
                    ? "Updating…"
                    : isRegistrationOpen
                      ? "Close registration"
                      : "Open registration"}
                </button>
              </div>
              {isLoadingJoinedViewers ? (
                <p className="form-hint" role="status">Loading registrations…</p>
              ) : registrationsAwaitingAction.length === 0 ? null : (
                <ul className="registration-list" aria-label="Team registrations">
                  {registrationsAwaitingAction.map((registration) => (
                    <li className="registration-item" key={registration.id}>
                      <div className="registration-details">
                        <strong>{registration.teamName}</strong>
                        <span>
                          {registration.username}
                          {registration.gamerName ? ` · ${registration.gamerName}` : ""}
                          {registration.platform ? ` · ${registration.platform}` : ""}
                        </span>
                        <span className={`registration-status registration-status-${registration.status}`}>
                          {registration.status}
                        </span>
                      </div>
                      <div className="registration-actions">
                        {registration.status === "pending" && (
                          <>
                            <button
                              className="button button-primary"
                              type="button"
                              onClick={() => void handleReviewRegistration(registration, "approve")}
                              disabled={registrationActionId !== null || isSaving}
                            >
                              {registrationActionId === registration.id
                                ? "Reviewing…"
                                : "Approve"}
                            </button>
                            <button
                              className="button button-secondary"
                              type="button"
                              onClick={() => void handleReviewRegistration(registration, "reject")}
                              disabled={registrationActionId !== null || isSaving}
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {registration.status !== "approved" && (
                          <button
                            className="button button-quiet button-danger"
                            type="button"
                            onClick={() => void handleResetRegistration(registration)}
                            disabled={registrationActionId !== null || isSaving}
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {tournaments.length === 0 ? (
            <div className="empty-state">
              <button
                className="button button-primary"
                type="button"
                onClick={() => {
                  setActiveSection("setup");
                  setShowCreateForm(true);
                }}
              >
                Create a tournament
              </button>
            </div>
          ) : (
            <>
              {!selectedTournament ? (
                null
              ) : !selectedShareCredentials ? (
                <div className="empty-state">
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => {
                      setActiveSection("setup");
                      setIsViewerShareDialogOpen(true);
                    }}
                  >
                    Invite viewers
                  </button>
                </div>
              ) : isLoadingJoinedViewers ? (
                <p className="form-hint" role="status">Loading joined viewers…</p>
              ) : joinedViewerAccounts.length === 0 ? (
                null
              ) : (
                <div className="users-linking-layout">
                  <ul className="joined-viewer-list" aria-label="Joined viewers">
                    {joinedViewerAccounts.map((viewer) => {
                      const linkedTeam = selectedTournament.teams.find(
                        (team) => team.playerUsername?.toLowerCase() === viewer.username.toLowerCase(),
                      );
                      const isSelected = selectedJoinedViewerUsername === viewer.username;
                      return (
                        <li key={viewer.username}>
                          <button
                            className={`joined-viewer-option${isSelected ? " joined-viewer-option-selected" : ""}`}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() =>
                              setSelectedJoinedViewerUsername((current) =>
                                current === viewer.username ? null : viewer.username,
                              )
                            }
                          >
                            <span>
                              <strong>{viewer.username}</strong>
                              {linkedTeam && <small>Linked to {linkedTeam.name}</small>}
                            </span>
                            <span>{isSelected ? "Selected" : "Choose team →"}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {selectedJoinedViewer && (
                    <section className="viewer-team-picker" aria-labelledby="viewer-team-picker-heading">
                      <h3 id="viewer-team-picker-heading">
                        Choose a team for {selectedJoinedViewer.username}
                      </h3>
                      {selectedTournament.teams.length === 0 ? (
                        null
                      ) : (
                        <ul className="viewer-team-list">
                          {selectedTournament.teams.map((team) => {
                            const alreadyLinked =
                              team.playerUsername?.toLowerCase() ===
                              selectedJoinedViewer.username.toLowerCase();
                            const currentlyLinkedTeam = selectedTournament.teams.find(
                              (existing) =>
                                existing.playerUsername?.toLowerCase() ===
                                selectedJoinedViewer.username.toLowerCase(),
                            );
                            const switchingLocked =
                              fixturesPreventRemoval &&
                              currentlyLinkedTeam !== undefined &&
                              currentlyLinkedTeam.id !== team.id;
                            const linkedToAnotherUser = Boolean(
                              team.playerUsername && !alreadyLinked,
                            );
                            return (
                              <li key={team.id}>
                                <span>
                                  {team.name}
                                  {linkedToAnotherUser && (
                                    <small> · Linked to {team.playerUsername}</small>
                                  )}
                                </span>
                                <button
                                  className="button button-secondary"
                                  type="button"
                                  onClick={() => void handleLinkPlayer(team, selectedJoinedViewer)}
                                  disabled={
                                    isSaving ||
                                    alreadyLinked ||
                                    linkedToAnotherUser ||
                                    switchingLocked
                                  }
                                >
                                  {alreadyLinked
                                    ? "Linked"
                                    : linkedToAnotherUser
                                      ? "Assigned"
                                      : switchingLocked
                                        ? "Fixtures locked"
                                      : "Link to team"}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      ) : !selectedTournament || showCreateForm ? (
        <section className="panel create-panel" aria-labelledby="create-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Getting started</p>
              <h2 id="create-heading">Create a tournament</h2>
            </div>
            {selectedTournament && (
              <button
                className="button button-secondary"
                type="button"
                onClick={() => setShowCreateForm(false)}
              >
                Cancel
              </button>
            )}
          </div>
          <form className="tournament-form" onSubmit={handleCreateTournament}>
            <label>
              Tournament name
              <input
                autoFocus
                value={tournamentName}
                onChange={(event) => setTournamentName(event.target.value)}
                placeholder="e.g. Weekend Cup"
                maxLength={80}
                required
              />
            </label>
            <label>
              Format
              <select
                value={tournamentFormat}
                onChange={(event) => setTournamentFormat(event.target.value as TournamentFormat)}
              >
                {Object.entries(formatLabels).map(([format, label]) => (
                  <option key={format} value={format}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <p className="form-hint">
              {tournamentFormat === "league" &&
                "Every team plays every other team; results produce one league table."}
              {tournamentFormat === "knockout" &&
                "Use 2, 4, 8, or 16 teams. Semifinal losers play for third place."}
              {tournamentFormat === "league-knockout" &&
                "The league stage has no team limit. The top four qualify with 4–9 teams; the top eight qualify with 10 or more."}
              {tournamentFormat === "groups-knockout" &&
                "Choose the number and size of groups and how many advance. A total of 4 or 8 teams qualify, with no same-group first-round matchups."}
            </p>
            <button
              className="button button-primary"
              type="submit"
              disabled={isSaving}
            >
              {isSaving ? "Creating…" : "Create tournament"}
            </button>
          </form>
        </section>
      ) : (
        <>
          <section className="tournament-summary">
            <div>
              <p className="eyebrow">
                Current tournament ·{" "}
                {tournaments.findIndex(
                  (tournament) => tournament.id === selectedTournament.id,
                ) + 1}{" "}
                of {tournaments.length}
              </p>
              <h2>{selectedTournament.name}</h2>
              <p className="format-label">{formatLabels[selectedTournament.format]}</p>
            </div>
            <div className="tournament-summary-stats" aria-label="Tournament overview">
              <div>
                <strong>{selectedTournament.teams.length}</strong>
                <span>Teams</span>
              </div>
              <div>
                <strong>{selectedTournament.matches.length}</strong>
                <span>Matches</span>
              </div>
            </div>
          </section>

          <section className="viewer-share-launcher" aria-label="Spectator sharing">
            <button
              className="button button-secondary viewer-share-launch-button"
              type="button"
              aria-haspopup="dialog"
              aria-expanded={isViewerShareDialogOpen}
              onClick={() => setIsViewerShareDialogOpen(true)}
            >
              <span aria-hidden="true">↗</span>
              Invite spectators
              {selectedShareCredentials && <span className="viewer-share-launch-status">Link active</span>}
            </button>
          </section>
          {isViewerShareDialogOpen && (
            <div
              className="confirm-backdrop viewer-share-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget) setIsViewerShareDialogOpen(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setIsViewerShareDialogOpen(false);
              }}
            >
              <section
                className="confirm-dialog viewer-share-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="viewer-share-title"
              >
                <div className="viewer-share-dialog-heading">
                  <div>
                    <p className="eyebrow">Invite spectators</p>
                    <h2 id="viewer-share-title">Share a live viewer link</h2>
                  </div>
                  <button
                    className="button button-quiet viewer-share-close"
                    type="button"
                    aria-label="Close sharing dialog"
                    onClick={() => setIsViewerShareDialogOpen(false)}
                  >
                    ×
                  </button>
                </div>
                <p className="viewer-share-dialog-description">
                  Let spectators follow {selectedTournament.name} live. They can view the tournament
                  but cannot change teams, scores, or settings.
                </p>
                {selectedShareCredentials ? (
                  <div className="viewer-share-controls">
                    <div className="viewer-share-status" role="status">
                      <span aria-hidden="true" />
                      Live viewer link active
                    </div>
                    <label>
                      Public viewer link
                      <input aria-label="Public viewer link" readOnly value={shareUrl} />
                    </label>
                    <div className="viewer-share-actions">
                      <button
                        className="button button-primary"
                        type="button"
                        onClick={() => void handleCopyViewerLink()}
                        disabled={isSharing || isSaving}
                      >
                        {shareLinkCopied ? "Copied" : "Copy link"}
                      </button>
                      <button
                        className="button button-secondary"
                        type="button"
                        onClick={() => void handleUpdateViewerLink()}
                        disabled={isSharing || isSaving}
                      >
                        {isSaving ? "Updating…" : "Update viewer link"}
                      </button>
                      <button
                        className="button button-secondary button-danger"
                        type="button"
                        onClick={() => void handleRevokeViewerLink()}
                        disabled={isSharing}
                      >
                        Stop sharing
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => void handleCreateViewerLink()}
                    disabled={isSharing || isSaving}
                  >
                    {isSharing ? "Creating link…" : "Create viewer link"}
                  </button>
                )}
              </section>
            </div>
          )}
          {selectedShareCredentials && selectedTournament && areFinalistsSet(selectedTournament) && (
            <LiveRoom
              token={selectedShareCredentials.viewToken}
              ownerToken={selectedShareCredentials.ownerToken}
              role="admin"
              displayName="Tournament admin"
              tournamentFinished={selectedTournament.status === "finished"}
            />
          )}

          <nav className="section-tabs" aria-label="Tournament sections">
            {([
              ["setup", "Teams"],
              ["fixtures", "Fixtures"],
              ["standings", "Standings"],
              ["stats", "Stats"],
              ["chat", "Chat"],
              ["settings", "Settings"],
            ] as const).map(([section, label]) => (
              <button
                key={section}
                type="button"
                className={activeSection === section ? "section-tab section-tab-active" : "section-tab"}
                aria-current={activeSection === section ? "page" : undefined}
                onClick={() => {
                  setActiveSection(section);
                  setIsLibraryImportDialogOpen(false);
                  setSelectedLibraryTeamIds([]);
                }}
              >
                {label}
              </button>
            ))}
          </nav>

          {activeSection === "setup" && (
            <>
          <section className="panel teams-panel" aria-labelledby="teams-heading">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Participants</p>
                <h2 id="teams-heading">Teams</h2>
              </div>
              <div className="teams-heading-actions">
                <span className="team-count">
                  {selectedTournament.teams.length}{" "}
                  {selectedTournament.teams.length === 1 ? "team" : "teams"}
                </span>
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => {
                    setSelectedLibraryTeamIds([]);
                    setIsLibraryImportDialogOpen(true);
                    setErrorMessage("");
                    setNotice("");
                  }}
                  disabled={
                    isSaving ||
                    fixturesPreventRemoval ||
                    remainingTournamentTeamSlots === 0
                  }
                >
                  Add teams
                </button>
              </div>
            </div>
            <p className="form-hint">
              {remainingTournamentTeamSlots === null
                ? "The league stage has no team limit."
                : `This format supports up to ${MAX_BRACKET_TEAMS} teams.${
                    remainingTournamentTeamSlots === 0
                      ? " The limit has been reached."
                      : ` ${remainingTournamentTeamSlots} spot${remainingTournamentTeamSlots === 1 ? "" : "s"} remaining.`
                  }`}
            </p>

            {fixturesPreventRemoval && (
              <p className="form-hint lock-notice">
                Fixtures exist, so teams can’t be removed.
              </p>
            )}

            <form className="team-form" onSubmit={handleSaveTeam}>
              <h3>{editingTeamId ? "Edit team" : "Add a team"}</h3>
              <label>
                Team name
                <input
                  autoFocus={Boolean(editingTeamId)}
                  value={teamName}
                  onChange={(event) => setTeamName(event.target.value)}
                  placeholder="e.g. Northside FC"
                  maxLength={60}
                  required
                />
              </label>
              <div className="form-actions">
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={
                    isSaving ||
                    (!editingTeamId && remainingTournamentTeamSlots === 0)
                  }
                >
                  {isSaving ? "Saving…" : editingTeamId ? "Save changes" : "Add team"}
                </button>
                {editingTeamId && (
                  <button className="button button-secondary" type="button" onClick={resetTeamForm}>
                    Cancel edit
                  </button>
                )}
              </div>
            </form>

            <div className="team-list-heading">
              <h3>Team list</h3>
              <div className="team-list-heading-actions">
                {selectedTournament.teams.length > 0 && (
                  <span className="form-hint">
                    Names must be unique within this tournament.
                  </span>
                )}
                {selectedTournament.teams.length > 0 && (
                  <button
                    className="button button-secondary"
                    type="button"
                    aria-expanded={showTournamentTeams}
                    onClick={() =>
                      setShowTournamentTeams((isShown) => !isShown)
                    }
                  >
                    {showTournamentTeams
                      ? "Hide teams"
                      : `Show teams (${selectedTournament.teams.length})`}
                  </button>
                )}
              </div>
            </div>
            {selectedTournament.teams.length === 0 ? (
              <p className="empty-state">No teams yet. Add one above or import saved teams from your library.</p>
            ) : showTournamentTeams ? (
              <ul className="team-list">
                {selectedTournament.teams.map((team) => (
                  <li className="team-row" key={team.id}>
                    <div className="team-details">
                      <strong>{team.name}</strong>
                      {(team.gamerName || team.playerUsername || team.platform) && (
                        <span className="team-meta">
                          {[
                            team.gamerName,
                            team.playerUsername ? `Account: ${team.playerUsername}` : "",
                            team.platform,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </div>
                    <div className="team-actions">
                      <button
                        className="button button-quiet"
                        type="button"
                        onClick={() => handleOpenPlayerLink(team)}
                        disabled={
                          isSearchingAccounts ||
                          isSaving ||
                          (fixturesPreventRemoval && Boolean(team.playerUsername))
                        }
                        title={
                          fixturesPreventRemoval && team.playerUsername
                            ? "Existing player links are locked after fixtures are created."
                            : undefined
                        }
                        aria-label={`${team.playerUsername ? "Change linked player for" : "Link a player to"} ${team.name}`}
                      >
                        {team.playerUsername ? "Change player" : "Link player"}
                      </button>
                      <button
                        className="button button-quiet"
                        type="button"
                        onClick={() => handleEditTeam(team)}
                        aria-label={`Edit ${team.name}`}
                      >
                        Edit
                      </button>
                      <button
                        className="button button-quiet button-danger"
                        type="button"
                        onClick={() => void handleRemoveTeam(team)}
                        disabled={fixturesPreventRemoval || isSaving}
                        aria-label={`Remove ${team.name}`}
                      >
                        Remove
                      </button>
                    </div>
                    {linkingTeamId === team.id && (
                      <div className="team-link-editor">
                        <form className="team-account-search" onSubmit={handleSearchPlayerAccounts}>
                          <label>
                            Search for a player account for {team.name}
                            <input
                              autoComplete="off"
                              value={accountSearchQuery}
                              onChange={(event) => {
                                accountSearchRequestId.current += 1;
                                setAccountSearchQuery(event.target.value);
                                setAccountSearchResults(null);
                                setIsSearchingAccounts(false);
                              }}
                              placeholder="Type at least 3 username characters"
                              minLength={3}
                              maxLength={24}
                              pattern="[A-Za-z0-9_]*"
                              required
                            />
                          </label>
                          <div className="form-actions">
                            <button
                              className="button button-secondary"
                              type="submit"
                              disabled={isSearchingAccounts || isSaving}
                            >
                              {isSearchingAccounts ? "Searching…" : "Search accounts"}
                            </button>
                            {team.playerUsername && (
                              <button
                                className="button button-quiet button-danger"
                                type="button"
                                onClick={() => void handleLinkPlayer(team, null)}
                                disabled={isSaving || fixturesPreventRemoval}
                                title={
                                  fixturesPreventRemoval
                                    ? "Existing player links are locked after fixtures are created."
                                    : undefined
                                }
                              >
                                Unlink player
                              </button>
                            )}
                            <button
                              className="button button-quiet"
                              type="button"
                              onClick={handleClosePlayerLink}
                              disabled={isSaving || isSearchingAccounts}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                        <p className="form-hint">
                          Search by the registered username. The linked player needs browser
                          notifications enabled to receive updates.
                        </p>
                        {accountSearchResults?.length === 0 && (
                          <p className="empty-state">No matching accounts found.</p>
                        )}
                        {accountSearchResults && accountSearchResults.length > 0 && (
                          <ul className="team-account-results" aria-label="Matching player accounts">
                            {accountSearchResults.map((account) => (
                              <li key={account.username}>
                                <span>{account.username}</span>
                                <button
                                  className="button button-quiet"
                                  type="button"
                                  onClick={() => void handleLinkPlayer(team, account)}
                                  disabled={isSaving}
                                >
                                  Link to {team.name}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
          {isLibraryImportDialogOpen && (
            <div
              className="confirm-backdrop library-import-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setIsLibraryImportDialogOpen(false);
                  setSelectedLibraryTeamIds([]);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setIsLibraryImportDialogOpen(false);
                  setSelectedLibraryTeamIds([]);
                }
              }}
            >
              <section
                className="confirm-dialog library-import-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="library-import-title"
                aria-describedby="library-import-description"
              >
                <div className="library-import-dialog-heading">
                  <div>
                    <p className="eyebrow">Team library</p>
                    <h2 id="library-import-title">Add teams</h2>
                  </div>
                  <button
                    className="button button-quiet library-import-close"
                    type="button"
                    aria-label="Close add teams dialog"
                    onClick={() => {
                      setIsLibraryImportDialogOpen(false);
                      setSelectedLibraryTeamIds([]);
                    }}
                  >
                    ×
                  </button>
                </div>
                <p id="library-import-description" className="library-import-description">
                  Select saved teams to add to {selectedTournament.name}. You can link players after
                  adding them.
                </p>
                {isLibraryLoading ? (
                  <p role="status">Loading your team library…</p>
                ) : libraryTeams.length === 0 ? (
                  <div className="library-import-empty">
                    <p>Your team library is empty.</p>
                    <button
                      className="button button-secondary"
                      type="button"
                      onClick={() => {
                        setIsLibraryImportDialogOpen(false);
                        setSelectedLibraryTeamIds([]);
                        setActiveSection("library");
                      }}
                    >
                      Add teams to your library
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="library-import-list" role="group" aria-label="Teams in your library">
                      {libraryTeams.map((team) => {
                        const alreadyAdded = isDuplicateTeamName(
                          selectedTournament.teams,
                          team.name,
                        );
                        const limitReached =
                          remainingTournamentTeamSlots !== null &&
                          selectedLibraryTeamIds.length >= remainingTournamentTeamSlots;
                        const isChecked = selectedLibraryTeamIds.includes(team.id);
                        return (
                          <label
                            className={`library-import-option${alreadyAdded ? " library-import-option-disabled" : ""}${isChecked ? " library-import-option-selected" : ""}`}
                            key={team.id}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={alreadyAdded || (!isChecked && limitReached)}
                              onChange={(event) =>
                                setSelectedLibraryTeamIds((current) =>
                                  event.target.checked
                                    ? [...current, team.id]
                                    : current.filter((id) => id !== team.id),
                                )
                              }
                            />
                            <span className="library-import-option-details">
                              <strong>{team.name}</strong>
                              {(team.gamerName || team.platform) && (
                                <span>
                                  {[team.gamerName, team.platform].filter(Boolean).join(" · ")}
                                </span>
                              )}
                            </span>
                            {alreadyAdded && <span className="library-import-tag">Added</span>}
                          </label>
                        );
                      })}
                    </div>
                    {remainingTournamentTeamSlots !== null && (
                      <p className="form-hint library-import-capacity">
                        {remainingTournamentTeamSlots} team
                        {remainingTournamentTeamSlots === 1 ? "" : "s"} can still be added.
                      </p>
                    )}
                  </>
                )}
                <div className="form-actions library-import-dialog-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => {
                      setIsLibraryImportDialogOpen(false);
                      setSelectedLibraryTeamIds([]);
                    }}
                    disabled={isSaving}
                  >
                    Cancel
                  </button>
                  {libraryTeams.length > 0 && (
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => void handleImportSelectedLibraryTeams()}
                      disabled={isSaving || isLibraryLoading || selectedLibraryTeamIds.length === 0}
                    >
                      {isSaving
                        ? "Adding teams…"
                        : `Add selected (${selectedLibraryTeamIds.length})`}
                    </button>
                  )}
                </div>
              </section>
            </div>
          )}
            </>
          )}

          {activeSection === "fixtures" && (
            <section
              className="panel exportable-panel"
              aria-labelledby="fixtures-heading"
              data-print-title={`${selectedTournament.name} · Fixtures`}
            >
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Match schedule</p>
                  <h2 id="fixtures-heading">Fixtures</h2>
                </div>
                <div className="fixture-heading-actions">
                  {selectedTournament.matches.length > 0 && (
                    <>
                      {visibleMatches.length > 0 && (
                        <span className="team-count">
                          {visibleMatches.filter(
                            (match) => match.status === "played" || match.status === "walkover",
                          ).length}{" "}
                          / {visibleMatches.length} complete
                        </span>
                      )}
                      {visibleMatches.length > 0 && (
                        <TournamentExports
                          tournamentName={selectedTournament.name}
                          reportName="Fixtures"
                        />
                      )}
                      <button
                        className="button button-secondary button-danger"
                        type="button"
                        onClick={() => {
                          setErrorMessage("");
                          setDeleteTarget(
                            !hasSeparateFixtureViews
                              ? "fixtures"
                              : activeFixtureView === "knockout"
                                ? "knockout-fixtures"
                                : "qualifying-fixtures",
                          );
                          setDeleteConfirmation("");
                        }}
                        disabled={isSaving}
                      >
                        {!hasSeparateFixtureViews
                          ? "Delete fixtures"
                          : activeFixtureView === "knockout"
                            ? "Delete knockout fixtures"
                            : `Delete ${qualifyingPhaseName} fixtures`}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {hasSeparateFixtureViews && (
                <nav className="section-tabs fixture-stage-tabs" aria-label="Tournament stage">
                  <button
                    className={
                      activeFixtureView === "qualifying"
                        ? "section-tab section-tab-active"
                        : "section-tab"
                    }
                    type="button"
                    aria-current={activeFixtureView === "qualifying" ? "page" : undefined}
                    onClick={() => {
                      setActiveFixtureView("qualifying");
                      setFixtureRoundFilter("");
                    }}
                  >
                    {selectedTournament.format === "groups-knockout" ? "Groups" : "League"}
                  </button>
                  <button
                    className={
                      activeFixtureView === "knockout"
                        ? "section-tab section-tab-active"
                        : "section-tab"
                    }
                    type="button"
                    aria-current={activeFixtureView === "knockout" ? "page" : undefined}
                    onClick={() => {
                      setActiveFixtureView("knockout");
                      setFixtureRoundFilter("");
                    }}
                    disabled={!hasKnockoutStage}
                  >
                    Knockout
                  </button>
                </nav>
              )}

              {selectedTournament.matches.length > 0 && (
              <div className="fixture-filters" aria-label="Filter fixtures">
                <TeamFilter
                  id="admin-fixture-team-filter"
                  teams={teamsForDisplay}
                  value={fixtureTeamFilter}
                  onChange={(teamId) => {
                    setFixtureTeamFilter(teamId);
                    setKnockoutDisplayMode("fixtures");
                  }}
                />
                <RoundFilter
                  id="admin-fixture-round-filter"
                  rounds={fixtureRounds}
                  value={fixtureRoundFilter}
                  onChange={(round) => {
                    setFixtureRoundFilter(round);
                    setKnockoutDisplayMode("fixtures");
                  }}
                />
                <MatchStatusFilter
                  id="admin-fixture-status-filter"
                  value={fixtureStatusFilter}
                  onChange={(status) => {
                    setFixtureStatusFilter(status);
                    setKnockoutDisplayMode("fixtures");
                  }}
                />
              </div>
              )}

              {hasVisibleKnockoutStage && (
                <nav className="section-tabs knockout-view-tabs" aria-label="Knockout view">
                  <button
                    className={
                      knockoutDisplayMode === "fixtures"
                        ? "section-tab section-tab-active"
                        : "section-tab"
                    }
                    type="button"
                    aria-pressed={knockoutDisplayMode === "fixtures"}
                    onClick={() => setKnockoutDisplayMode("fixtures")}
                  >
                    <svg
                      className="knockout-view-icon"
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      fill="none"
                    >
                      <path
                        d="M7 5h10M7 10h10M7 15h10"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeWidth="1.7"
                      />
                      <circle cx="3" cy="5" r="1" fill="currentColor" />
                      <circle cx="3" cy="10" r="1" fill="currentColor" />
                      <circle cx="3" cy="15" r="1" fill="currentColor" />
                    </svg>
                    Fixture view
                  </button>
                  <button
                    className={
                      knockoutDisplayMode === "bracket"
                        ? "section-tab section-tab-active"
                        : "section-tab"
                    }
                    type="button"
                    aria-pressed={knockoutDisplayMode === "bracket"}
                    title={
                      hasActiveFixtureFilters
                        ? "Clear fixture filters to view the full bracket."
                        : undefined
                    }
                    onClick={() => setKnockoutDisplayMode("bracket")}
                    disabled={hasActiveFixtureFilters}
                  >
                    <svg
                      className="knockout-view-icon"
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      fill="none"
                    >
                      <path
                        d="M6 3h8v3a4 4 0 0 1-8 0V3ZM6 5H3v2a3 3 0 0 0 3 3m8-5h3v2a3 3 0 0 1-3 3m-4 0v5m-3 2h6m-5-2h4"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.6"
                      />
                    </svg>
                    Bracket view
                  </button>
                </nav>
              )}

              {selectedTournament.matches.length > 0 && (
                <aside className="test-tools" aria-label="Testing tools">
                  <div>
                    <strong>Testing only</strong>
                    <p className="form-hint">
                      Auto-fills scores through the semifinals. Finals and third-place matches stay unplayed.
                    </p>
                  </div>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void handleAutoFillFixtureScores()}
                    disabled={isSaving}
                  >
                    Auto-fill scores
                  </button>
                </aside>
              )}

              {selectedTournament.matches.length === 0 ? (
                <div className="empty-action">
                  <p className="empty-state">
                    {selectedTournament.format === "league" &&
                      "Create one league table where every team plays every other team."}
                    {selectedTournament.format === "knockout" &&
                      "Create a single-elimination bracket. Teams are eliminated after a loss."}
                    {selectedTournament.format === "league-knockout" &&
                      `Create a league table first, then qualify the top ${getLeagueKnockoutQualificationCount(
                        selectedTournament.teams.length,
                      )} teams for a knockout playoff.`}
                    {selectedTournament.format === "groups-knockout" &&
                      `Create ${selectedTournament.settings.groups?.count ?? 2} groups of ${getGroupTeamsPerGroup(
                        selectedTournament,
                      )} teams. ${selectedTournament.settings.qualification?.count ?? 2} teams per group will qualify.`}
                  </p>
                  {selectedTournament.format === "knockout" && !knockoutTeamCountValid && (
                    <p className="form-hint" role="status">
                      A knockout tournament needs exactly 2, 4, 8, or 16 teams. You currently have{" "}
                      {selectedTournament.teams.length}.
                    </p>
                  )}
                  {groupConfigurationError && (
                    <p className="form-hint" role="status">
                      {groupConfigurationError}
                    </p>
                  )}
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => void handleGenerateFixtures()}
                    disabled={
                      isSaving ||
                      !knockoutTeamCountValid ||
                      Boolean(groupConfigurationError)
                    }
                  >
                    {selectedTournament.format === "knockout"
                      ? "Choose draw method"
                      : selectedTournament.format === "groups-knockout" &&
                          selectedTournament.settings.groups?.split !== "manual"
                        ? "Start group seeding"
                      : "Generate fixtures"}
                  </button>
                </div>
              ) : (
                <>
                  {playoffSchedule && (
                    <div className="empty-action playoff-action">
                      <p className="form-hint">
                        {selectedTournament.format === "groups-knockout"
                          ? `The group stage is complete. ${
                              selectedTournament.settings.qualification?.count ?? 2
                            } teams from each group qualify; the first knockout matches pair teams from different groups.`
                          : `The league is complete. The top ${leagueKnockoutQualificationCount} qualify; generate the ${
                              leagueKnockoutQualificationCount === 8
                                ? "quarter-final"
                                : leagueKnockoutQualificationCount === 4
                                  ? "semi-final"
                                  : "final"
                            } bracket.`}
                      </p>
                      <button
                        className="button button-primary"
                        type="button"
                        onClick={() => void handleGeneratePlayoffs()}
                        disabled={isSaving}
                      >
                        Generate knockout playoff
                      </button>
                    </div>
                  )}
                  {visibleMatches.length === 0 ? (
                    <p className="empty-state">
                      {hasActiveFixtureFilters
                        ? "No fixtures match the selected filters."
                        : "No fixtures are scheduled for this stage yet."}
                    </p>
                  ) : knockoutDisplayMode === "bracket" &&
                    hasVisibleKnockoutStage &&
                    !hasActiveFixtureFilters ? (
                    <div className="knockout-bracket-view">
                      <p className="form-hint">
                        Scores are entered in Fixture view. Two-leg ties show both leg results and
                        their aggregate score.
                      </p>
                      {visibleStages
                        .filter((stage) => stage.type === "knockout")
                        .map((stage) => (
                          <KnockoutBracketView
                            key={stage.id}
                            tournament={selectedTournament}
                            stageId={stage.id}
                          />
                        ))}
                    </div>
                  ) : (
                    <div className="fixture-list">
                    {visibleStages
                      .filter((stage) =>
                        visibleMatches.some((match) => match.stageId === stage.id),
                      )
                      .map((stage) => {
                      const allStageMatches = selectedTournament.matches.filter(
                        (match) => match.stageId === stage.id,
                      );
                      const stageMatches = visibleMatches.filter(
                        (match) => match.stageId === stage.id,
                      );
                      const regularKnockoutMatches = allStageMatches.filter(
                        (match) => match.bracketPosition !== "third-place",
                      );
                      const knockoutFinalRound = Math.max(
                        0,
                        ...regularKnockoutMatches.map((match) => match.round),
                      );
                      const knockoutBracketSize = stage.teamIds.length;
                      const thirdPlaceMatch = allStageMatches.find(
                        (match) => match.bracketPosition === "third-place",
                      );
                      const orderedRounds = [
                        ...new Set(stageMatches.map((match) => match.round)),
                      ].sort((a, b) => a - b);
                      if (
                        stage.type === "knockout" &&
                        thirdPlaceMatch &&
                        thirdPlaceMatch.round !== knockoutFinalRound &&
                        orderedRounds.includes(thirdPlaceMatch.round) &&
                        orderedRounds.includes(knockoutFinalRound)
                      ) {
                        orderedRounds.splice(
                          orderedRounds.indexOf(thirdPlaceMatch.round),
                          1,
                        );
                        orderedRounds.splice(
                          orderedRounds.indexOf(knockoutFinalRound),
                          0,
                          thirdPlaceMatch.round,
                        );
                      }
                      return (
                        <section className="fixture-stage" key={stage.id} aria-label={
                          stage.type === "group" ? stage.groupName : `${stage.type} stage`
                        }>
                          <h3 className="fixture-stage-title">
                            {stage.type === "group"
                              ? stage.groupName
                              : stage.type === "knockout"
                                ? "Knockout bracket"
                                : "League"}
                          </h3>
                          {stage.type === "knockout" && (
                            <p className="form-hint">
                              {thirdPlaceMatch
                                ? "Record the third-place playoff before the championship final. The final result completes the bracket."
                                : "Completed rounds lock automatically. Saving any result in a later round locks all earlier rounds."}
                            </p>
                          )}
                          {orderedRounds.map((round) => {
                              const roundMatches = stageMatches
                                .filter((match) => match.round === round)
                                .sort((first, second) =>
                                  first.bracketPosition === "third-place"
                                    ? -1
                                    : second.bracketPosition === "third-place"
                                      ? 1
                                      : 0,
                                );
                              const roundHasPendingMatch = stageMatches.some(
                                (match) =>
                                  match.round === round &&
                                  match.status !== "played" &&
                                  match.status !== "walkover",
                              );
                              const hasThirdPlaceMatch = roundMatches.some(
                                (match) => match.bracketPosition === "third-place",
                              );
                              const roundLabel =
                                stage.type !== "knockout"
                                  ? `Round ${round}`
                                  : getKnockoutRoundLabel(
                                      knockoutBracketSize,
                                      round,
                                      knockoutFinalRound,
                                      hasThirdPlaceMatch,
                                    );
                              const hasSeparateThirdPlaceRound =
                                thirdPlaceMatch !== undefined &&
                                thirdPlaceMatch.round !== knockoutFinalRound;
                              return (
                                <div className="fixture-round" key={`${stage.id}-${round}`}>
                                  <div className="fixture-round-heading">
                                    <h4>{roundLabel}</h4>
                                    {roundHasPendingMatch && (
                                      <RoundDeadline
                                        startedAt={getRoundStartTime(
                                          stageMatches.filter(
                                            (match) => match.round === round,
                                          ),
                                        )}
                                        durationHours={
                                          selectedTournament.settings.roundDeadlineHours
                                        }
                                        now={deadlineNow}
                                      />
                                    )}
                                  </div>
                                  {roundMatches.map((match) => {
                                    const home = teamsForDisplay.find(
                                      (team) => team.id === match.homeTeamId,
                                    );
                                    const away = teamsForDisplay.find(
                                      (team) => team.id === match.awayTeamId,
                                    );
                                    const draft = scoreDrafts[match.id] ?? {
                                      home: "",
                                      away: "",
                                    };
                                    const isBye = match.status === "walkover";
                                    const hasBothTeams = Boolean(
                                      match.homeTeamId && match.awayTeamId,
                                    );
                                    const isLocked = isKnockoutMatchLocked(
                                      selectedTournament,
                                      match.id,
                                    );
                                    const isExpired = isMatchDeadlineExpired(
                                      match,
                                      selectedTournament.settings.roundDeadlineHours,
                                      deadlineNow,
                                    );
                                    const isChampionshipFinal =
                                      stage.type === "knockout" &&
                                      match.round === knockoutFinalRound &&
                                      match.bracketPosition !== "third-place";
                                    const isFinalWaitingForThirdPlace =
                                      isChampionshipFinal &&
                                      thirdPlaceMatch !== undefined &&
                                      stageMatches.some(
                                        (candidate) =>
                                          candidate.bracketPosition === "third-place" &&
                                          candidate.status !== "played",
                                      );
                                    const scoreIsLocked = isLocked || isFinalWaitingForThirdPlace;
                                    return (
                                      <div
                                        className={`fixture-match${isChampionshipFinal ? " fixture-match-championship" : ""}`}
                                        key={match.id}
                                      >
                                        {match.leg && (
                                          <p className="fixture-match-label">
                                            Leg {match.leg}
                                          </p>
                                        )}
                                        {isChampionshipFinal && (
                                          <p className="fixture-match-label">
                                            Championship final
                                          </p>
                                        )}
                                        {match.bracketPosition === "third-place" &&
                                          !hasSeparateThirdPlaceRound && (
                                            <p className="fixture-match-label">
                                              Third-place playoff
                                            </p>
                                          )}
                                        <div className="fixture-row">
                                        <strong className="fixture-team fixture-home">
                                          <TeamIdentity
                                            team={home}
                                            name={home?.name ?? "TBD"}
                                          />
                                        </strong>
                                        {isBye ? (
                                          <span className="fixture-status">BYE</span>
                                        ) : hasBothTeams ? (
                                          <div
                                            className="score-entry"
                                            aria-label={`Score for ${home?.name ?? "home"} vs ${away?.name ?? "away"}`}
                                          >
                                            <input
                                              aria-label={`${home?.name ?? "Home"} score`}
                                              type="number"
                                              min="0"
                                              value={draft.home}
                                              disabled={isSaving || scoreIsLocked}
                                              onChange={(event) =>
                                                setScoreDrafts((current) => ({
                                                  ...current,
                                                  [match.id]: {
                                                    ...draft,
                                                    home: event.target.value,
                                                  },
                                                }))
                                              }
                                            />
                                            <span>–</span>
                                            <input
                                              aria-label={`${away?.name ?? "Away"} score`}
                                              type="number"
                                              min="0"
                                              value={draft.away}
                                              disabled={isSaving || scoreIsLocked}
                                              onChange={(event) =>
                                                setScoreDrafts((current) => ({
                                                  ...current,
                                                  [match.id]: {
                                                    ...draft,
                                                    away: event.target.value,
                                                  },
                                                }))
                                              }
                                            />
                                          </div>
                                        ) : (
                                          <span className="fixture-status">
                                            Waiting for winner
                                          </span>
                                        )}
                                        <strong className="fixture-team fixture-away">
                                          <TeamIdentity
                                            team={away}
                                            name={away?.name ?? "TBD"}
                                          />
                                        </strong>
                                        {isBye ? (
                                          <span className="fixture-status">Advances</span>
                                        ) : (
                                          <div className="fixture-row-actions">
                                            {isExpired && (
                                              <span className="fixture-status fixture-expired">
                                                Expired
                                              </span>
                                            )}
                                            <button
                                              className="button button-secondary"
                                              type="button"
                                              onClick={() => void handleSaveScore(match.id)}
                                              disabled={isSaving || !hasBothTeams || scoreIsLocked}
                                            >
                                              {isFinalWaitingForThirdPlace
                                                ? "Third-place first"
                                                : isLocked
                                                  ? "Locked"
                                                : match.status === "played"
                                                  ? "Update"
                                                  : hasBothTeams
                                                    ? "Save"
                                                    : "Pending"}
                                            </button>
                                          </div>
                                        )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            })}
                        </section>
                      );
                    })}
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {activeSection === "standings" && (
            <section
              className="panel exportable-panel"
              aria-labelledby="standings-heading"
              data-print-title={`${selectedTournament.name} · Standings`}
            >
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Table</p>
                  <h2 id="standings-heading">Standings</h2>
                </div>
                {(groupStandings.some(({ standings: groupTable }) => groupTable.length > 0) ||
                  standings.length > 0) && (
                  <TournamentExports
                    tournamentName={selectedTournament.name}
                    reportName="Standings"
                  />
                )}
              </div>
              {selectedTournament.format !== "knockout" && (
                <TeamFilter
                  id="admin-standings-team-filter"
                  teams={teamsForDisplay}
                  value={standingsTeamFilter}
                  onChange={setStandingsTeamFilter}
                />
              )}
              {selectedTournament.format === "knockout" ? (
                <p className="empty-state">This format uses a knockout bracket. Follow match progress in Fixtures.</p>
              ) : selectedTournament.format === "groups-knockout" ? (
                groupStandings.length === 0 ? (
                  <p className="empty-state">Generate group fixtures to see the group tables.</p>
                ) : (
                  <div className="group-standings">
                    {groupStandings
                      .filter(({ standings: groupTable }) =>
                        !standingsTeamFilter ||
                        groupTable.some((standing) => standing.teamId === standingsTeamFilter),
                      )
                      .map(({ stage, standings: groupTable }) => (
                      <section className="group-standing" key={stage.id} aria-label={`${stage.groupName} standings`}>
                        <h3>{stage.groupName}</h3>
                        <StandingsTable
                          standings={groupTable}
                          label={stage.groupName ?? "Group"}
                          teams={teamsForDisplay}
                          teamIdFilter={standingsTeamFilter}
                        />
                      </section>
                    ))}
                  </div>
                )
              ) : standings.length === 0 ? (
                <p className="empty-state">Generate league fixtures to see the standings.</p>
              ) : (
                <StandingsTable
                  standings={standings}
                  label="League"
                  teams={teamsForDisplay}
                  teamIdFilter={standingsTeamFilter}
                />
              )}
            </section>
          )}

          {activeSection === "stats" && (
            <section className="panel" aria-labelledby="stats-heading">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Team performance</p>
                  <h2 id="stats-heading">Tournament stats</h2>
                </div>
              </div>
              {teamStats.length === 0 ? (
                <p className="empty-state">Add teams to see their tournament stats.</p>
              ) : (
                <>
                  <p className="form-hint">
                    Totals include completed league, group, and knockout matches. Select a column
                    heading to sort.
                  </p>
                  <TeamStatsTable
                    stats={teamStats}
                    teams={teamsForDisplay}
                  />
                </>
              )}
            </section>
          )}

          {activeSection === "chat" && (
            <AdminChat
              chatLocked={viewerActivity?.chatLocked ?? false}
              credentials={selectedShareCredentials}
              hasViewerLink={Boolean(selectedShareCredentials)}
              messages={viewerChatMessages}
              status={viewerActivityStatus}
            />
          )}

          {activeSection === "settings" && (
            <section className="panel" aria-labelledby="settings-heading">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Rules</p>
                  <h2 id="settings-heading">Tournament settings</h2>
                </div>
              </div>
              <div className="settings-grid">
                <label>
                  Round deadline
                  <select
                    value={selectedTournament.settings.roundDeadlineHours ?? "off"}
                    onChange={(event) =>
                      void handleUpdateRoundDeadlineHours(event.target.value)
                    }
                    disabled={isSaving}
                  >
                    <option value="off">No deadline</option>
                    <option value={3}>3 hours</option>
                    <option value={6}>6 hours</option>
                    <option value={12}>12 hours</option>
                    <option value={24}>24 hours</option>
                  </select>
                </label>
                <label>
                  League legs
                  <select
                    value={selectedTournament.settings.leagueLegs}
                    onChange={(event) => handleUpdateLeagueLegs(event.target.value === "2" ? 2 : 1)}
                    disabled={fixturesPreventRemoval || isSaving}
                  >
                    <option value={1}>Single leg</option>
                    <option value={2}>Two legs</option>
                  </select>
                </label>
                {(selectedTournament.format === "league-knockout" ||
                  selectedTournament.format === "groups-knockout") &&
                  selectedTournament.settings.knockout && (
                    <label>
                      Knockout playoff legs
                      <select
                        value={selectedTournament.settings.knockout.legs}
                        onChange={(event) =>
                          void handleUpdateKnockoutLegs(event.target.value === "2" ? 2 : 1)
                        }
                        disabled={fixturesPreventRemoval || isSaving}
                      >
                        <option value={1}>Single leg</option>
                        <option value={2}>Two legs (home and away)</option>
                      </select>
                    </label>
                  )}
                {(["win", "draw", "loss"] as const).map((field) => (
                  <label key={field}>
                    {field[0].toUpperCase() + field.slice(1)} points
                    <input
                      type="number"
                      value={selectedTournament.settings.points[field]}
                      onChange={(event) => void handleUpdatePoints(field, event.target.value)}
                      disabled={isSaving}
                    />
                  </label>
                ))}
                <p className="form-hint">
                  The first round starts when fixtures are generated. Each next round starts
                  after all previous results are saved; admins can still enter results after expiry.
                </p>
                {selectedTournament.format === "groups-knockout" && (
                  <>
                    <label>
                      Number of groups
                      <select
                        value={selectedTournament.settings.groups?.count ?? 2}
                        onChange={(event) =>
                          void handleUpdateGroupSetting("count", event.target.value)
                        }
                        disabled={fixturesPreventRemoval || isSaving}
                      >
                        {[2, 4, 8].map((count) => (
                          <option key={count} value={count}>
                            {count}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Teams per group
                      <select
                        value={getGroupTeamsPerGroup(selectedTournament)}
                        onChange={(event) =>
                          void handleUpdateGroupSetting("teamsPerGroup", event.target.value)
                        }
                        disabled={fixturesPreventRemoval || isSaving}
                      >
                        {Array.from(
                          { length: MAX_BRACKET_TEAMS - 1 },
                          (_, index) => index + 2,
                        ).map((count) => (
                          <option key={count} value={count}>
                            {count}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Advancing per group
                      <select
                        value={selectedTournament.settings.qualification?.count ?? 2}
                        onChange={(event) =>
                          void handleUpdateGroupQualificationCount(event.target.value)
                        }
                        disabled={fixturesPreventRemoval || isSaving}
                      >
                        {Array.from({ length: 8 }, (_, index) => index + 1).map((count) => (
                          <option key={count} value={count}>
                            {count}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Group allocation
                      <select
                        value={selectedTournament.settings.groups?.split ?? "random"}
                        onChange={(event) =>
                          void handleUpdateGroupSplit(
                            event.target.value === "manual" ? "manual" : "random",
                          )
                        }
                        disabled={fixturesPreventRemoval || isSaving}
                      >
                        <option value="random">Random draw</option>
                        <option value="manual">Manual assignment</option>
                      </select>
                    </label>
                    <p className="form-hint">
                      {selectedTournament.settings.groups?.count ?? 2} groups ×{" "}
                      {getGroupTeamsPerGroup(selectedTournament)} teams ={" "}
                      {(selectedTournament.settings.groups?.count ?? 2) *
                        getGroupTeamsPerGroup(selectedTournament)} teams;{" "}
                      {selectedTournament.settings.groups?.count ?? 2} groups ×{" "}
                      {selectedTournament.settings.qualification?.count ?? 2} advancing ={" "}
                      {(selectedTournament.settings.groups?.count ?? 2) *
                        (selectedTournament.settings.qualification?.count ?? 2)} qualifiers.
                      {groupConfigurationError && ` ${groupConfigurationError}`}
                    </p>
                  </>
                )}
              </div>
              {selectedTournament.format === "groups-knockout" &&
                selectedTournament.settings.groups?.split !== "manual" &&
                selectedTournament.matches.length === 0 && (
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => void handleGenerateFixtures()}
                    disabled={isSaving || Boolean(groupConfigurationError)}
                  >
                    Start group seeding
                  </button>
                )}
              {selectedTournament.format === "groups-knockout" &&
                selectedTournament.settings.groups?.split === "manual" && (
                  <section className="manual-group-assignments" aria-labelledby="group-assignment-title">
                    <div className="section-heading">
                      <div>
                        <p className="eyebrow">Group draw</p>
                        <h3 id="group-assignment-title">Assign teams to groups</h3>
                      </div>
                    </div>
                    <div className="group-assignment-grid">
                      {selectedTournament.teams.map((team) => (
                        <label className="group-assignment-row" key={team.id}>
                          <TeamIdentity
                            team={teamsForDisplay.find((displayTeam) => displayTeam.id === team.id)}
                            name={team.name}
                          />
                          <select
                            aria-label={`Group for ${team.name}`}
                            value={
                              selectedTournament.settings.groups?.assignments?.[team.id] ?? ""
                            }
                            onChange={(event) =>
                              void handleAssignTeamToGroup(team.id, event.target.value)
                            }
                            disabled={fixturesPreventRemoval || isSaving}
                          >
                            <option value="">Choose group</option>
                            {Array.from(
                              { length: selectedTournament.settings.groups?.count ?? 2 },
                              (_, index) => index,
                            ).map((groupIndex) => (
                              <option key={groupIndex} value={groupIndex}>
                                Group {String.fromCharCode(65 + groupIndex)}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </section>
                )}
              {fixturesPreventRemoval && (
                <p className="form-hint lock-notice">Settings that affect fixtures are locked after fixtures are generated.</p>
              )}
              <section
                className="settings-danger-zone"
                aria-labelledby="delete-tournament-heading"
              >
                <div>
                  <p className="eyebrow">Danger zone</p>
                  <h3 id="delete-tournament-heading">Delete this tournament</h3>
                  <p>
                    Permanently remove {selectedTournament.name}, including its teams, fixtures,
                    and scores.
                  </p>
                </div>
                <button
                  className="button button-secondary button-danger"
                  type="button"
                  onClick={() => {
                    setErrorMessage("");
                    setDeleteTarget("tournament");
                    setDeleteConfirmation("");
                  }}
                  disabled={isSaving}
                >
                  Delete tournament
                </button>
              </section>
            </section>
          )}
        </>
      )}

      {showKnockoutDrawDialog && selectedTournament?.format === "knockout" && (
        <KnockoutDrawDialog
          teams={teamsForDisplay}
          isSaving={isSaving}
          onCancel={() => setShowKnockoutDrawDialog(false)}
          onStart={(mode, pairs) => void handleStartKnockoutDraw(mode, pairs)}
        />
      )}
      {drawAnimation && (
        <DrawReveal
          kind={drawAnimation.kind}
          cards={drawAnimation.cards}
          onComplete={() => void handleCompleteDrawAnimation()}
        />
      )}
      {selectedTournament && deleteTarget && (
        <div className="confirm-backdrop">
          <section
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
            aria-describedby="delete-dialog-description"
          >
            <h2 id="delete-dialog-title">
              {deleteTarget === "tournament"
                ? "Delete this tournament?"
                : deleteTarget === "knockout-fixtures"
                  ? "Delete knockout fixtures?"
                  : deleteTarget === "qualifying-fixtures"
                    ? `Delete ${qualifyingPhaseName} fixtures?`
                    : "Delete all fixtures?"}
            </h2>
            <p id="delete-dialog-description">
              {deleteTarget === "tournament"
                ? `This permanently deletes ${selectedTournament.name}, including its teams, fixtures, and scores.`
                : deleteTarget === "knockout-fixtures"
                  ? "This permanently removes the knockout fixtures and saved scores. League/group fixtures and results will be kept."
                  : deleteTarget === "qualifying-fixtures"
                    ? `This permanently removes the ${qualifyingPhaseName} fixtures and also deletes the knockout fixtures and saved scores. The tournament and its teams will remain.`
                    : "This permanently removes the fixture schedule, stages, and saved scores. The tournament and its teams will remain."}
            </p>
            {errorMessage && (
              <div className="message message-error" role="alert">
                {errorMessage}
              </div>
            )}
            <form className="confirm-form" onSubmit={(event) => void handleConfirmDelete(event)}>
              <label htmlFor="delete-confirmation">
                Type <strong>DELETE</strong> to confirm
                <input
                  id="delete-confirmation"
                  autoFocus
                  autoComplete="off"
                  value={deleteConfirmation}
                  onChange={(event) => setDeleteConfirmation(event.target.value)}
                />
              </label>
              <div className="form-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteConfirmation("");
                    setErrorMessage("");
                  }}
                  disabled={isSaving}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary delete-confirm-button"
                  type="submit"
                  disabled={isSaving || deleteConfirmation !== "DELETE"}
                >
                  {isSaving
                    ? "Deleting…"
                    : deleteTarget === "tournament"
                      ? "Delete tournament"
                      : deleteTarget === "knockout-fixtures"
                        ? "Delete knockout fixtures"
                        : deleteTarget === "qualifying-fixtures"
                          ? `Delete ${qualifyingPhaseName} fixtures`
                          : "Delete fixtures"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
