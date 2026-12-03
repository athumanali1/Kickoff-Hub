import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Match, Stage, Team, Tournament } from "../domain/tournament";
import {
  areFinalistsSet,
  getKnockoutEliminationRoundLabel,
  getKnockoutRoundLabel,
  getKnockoutTeamStatus,
  getKnockoutQualificationStatus,
  getThirdPlaceWinner,
  getTournamentRunnerUp,
  getTournamentWinner,
  isTournamentComplete,
} from "../domain/tournamentFormats";
import {
  loadViewerAccount,
  loadShare,
  loadLinkedTournament,
  loadJoinedViewerTournaments,
  loadViewerTournamentRegistration,
  getViewerShareJoinStatus,
  joinViewerShare,
  leaveViewerShare,
  submitViewerTournamentRegistration,
  deleteViewerChatMessage,
  postViewerChatMessage,
  subscribeToShare,
  updateViewerChatMessage,
  ACCOUNT_SESSION_CHANNEL,
  type LinkedTournamentDetails,
  type JoinedViewerTournament,
  type ViewerChatMessage,
  type SharedTournamentSnapshot,
  type TournamentRegistration,
  type ViewerAccount,
} from "../data/SharedTournamentApi";
import { calculateLeagueStandings } from "../domain/league";
import {
  StandingsTable,
  MatchStatusFilter,
  RoundFilter,
  TeamFilter,
  TeamStatsTable,
  type MatchStatusFilterValue,
  type TeamStats,
} from "./TournamentTables";
import TournamentExports from "./TournamentExports";
import TeamIdentity from "./TeamIdentity";
import AccountAccess from "./AccountAccess";
import LiveRoom from "./LiveRoom";
import RoundDeadline, { useDeadlineClock } from "./RoundDeadline";

const maxChatImageBytes = 5 * 1024 * 1024;
const allowedChatImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

function getViewerShareUrl(viewToken: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set("view", viewToken);
  return url.toString();
}

interface ChatImagePayload {
  mimeType: string;
  data: string;
}

function encodeChatImage(file: File): Promise<ChatImagePayload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("The selected image could not be read."));
        return;
      }
      const separator = reader.result.indexOf(",");
      if (separator < 0) {
        reject(new Error("The selected image could not be encoded."));
        return;
      }
      resolve({
        mimeType: file.type,
        data: reader.result.slice(separator + 1),
      });
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("The selected image could not be read."));
    };
    reader.readAsDataURL(file);
  });
}

function getStageLabel(stage: Stage): string {
  return stage.groupName ?? (stage.type === "league" ? "League" : "Knockout");
}

function getMatchLabel(match: Match, stage: Stage, finalRound: number): string {
  if (match.bracketPosition === "third-place") return "Third-place playoff";
  if (stage.type === "knockout") {
    return getKnockoutRoundLabel(stage.teamIds.length, match.round, finalRound);
  }
  return `Round ${match.round}`;
}

function getTeamName(teamId: string | null, teamsById: Map<string, Team>): string {
  if (!teamId) return "To be decided";
  return teamsById.get(teamId)?.name ?? "Team";
}

function getSpectatorMatchResult(
  match: Match,
  myTeamIds?: string[],
): "pending" | "draw" | "win" | "loss" {
  if (!myTeamIds || myTeamIds.length === 0) return "pending";

  const myTeamOnHome = match.homeTeamId !== null && myTeamIds.includes(match.homeTeamId);
  const myTeamOnAway = match.awayTeamId !== null && myTeamIds.includes(match.awayTeamId);
  if (!myTeamOnHome && !myTeamOnAway) return "pending";

  if (match.status === "walkover") {
    if (
      match.homeTeamId === null ||
      match.awayTeamId === null ||
      match.homeTeamId === match.awayTeamId
    ) {
      return "win";
    }
  }

  if (
    match.status !== "played" ||
    match.homeScore === null ||
    match.awayScore === null
  ) {
    return "pending";
  }

  const myScore = myTeamOnHome ? match.homeScore : match.awayScore;
  const opponentScore = myTeamOnHome ? match.awayScore : match.homeScore;
  if (myScore === opponentScore) return "draw";
  return myScore > opponentScore ? "win" : "loss";
}

function SpectatorFixtures({
  tournament,
  myTeamIds,
  teamFilterId,
  roundFilter,
  statusFilter,
  now,
  stageView,
}: {
  tournament: Tournament;
  myTeamIds?: string[];
  teamFilterId?: string;
  roundFilter: string;
  statusFilter: MatchStatusFilterValue;
  now: number;
  stageView?: "qualifying" | "knockout";
}) {
  const teamsById = useMemo(
    () => new Map(tournament.teams.map((team) => [team.id, team])),
    [tournament.teams],
  );
  const stages =
    stageView === undefined
      ? tournament.stages
      : tournament.stages.filter((stage) =>
          stageView === "knockout"
            ? stage.type === "knockout"
            : stage.type !== "knockout",
        );
  const stageIds = new Set(stages.map((stage) => stage.id));
  const stageMatches =
    stageView === undefined
      ? tournament.matches
      : tournament.matches.filter((match) => stageIds.has(match.stageId));
  const matches = stageMatches.filter((match) => {
    const includesLinkedTeam =
      !myTeamIds ||
      (match.homeTeamId !== null && myTeamIds.includes(match.homeTeamId)) ||
      (match.awayTeamId !== null && myTeamIds.includes(match.awayTeamId));
    const includesFilteredTeam =
      !teamFilterId ||
      match.homeTeamId === teamFilterId ||
      match.awayTeamId === teamFilterId;
    const includesRound = !roundFilter || match.round === Number(roundFilter);
    const includesStatus =
      statusFilter === "all" ||
      (statusFilter === "completed"
        ? match.status === "played" || match.status === "walkover"
        : match.status !== "played" && match.status !== "walkover");
    return includesLinkedTeam && includesFilteredTeam && includesRound && includesStatus;
  });

  if (matches.length === 0) {
    if (teamFilterId && !roundFilter && statusFilter === "all") {
      const selectedTeam = tournament.teams.find((team) => team.id === teamFilterId);
      return (
        <p className="empty-state">
          No fixtures found for {selectedTeam?.name ?? "the selected team"} in this stage.
        </p>
      );
    }
    if (teamFilterId || roundFilter || statusFilter !== "all") {
      return <p className="empty-state">No fixtures match the selected filters.</p>;
    }
    if (myTeamIds) {
      if (
        stageView === "knockout" &&
        getKnockoutQualificationStatus(tournament, myTeamIds) === "not-qualified"
      ) {
        return (
          <p className="empty-state">
            Your linked team did not qualify for the knockout stage. Switch to the qualifying
            fixtures to see its matches.
          </p>
        );
      }
      return <p className="empty-state">No fixtures are scheduled for your linked team yet.</p>;
    }
    if (
      stageView === "knockout" &&
      (tournament.format === "league-knockout" ||
        tournament.format === "groups-knockout")
    ) {
      const qualifyingStage =
        tournament.format === "groups-knockout" ? "group" : "league";
      return (
        <p className="empty-state">
          Knockout fixtures will appear here after the {qualifyingStage} stage is complete and the
          admin generates and publishes the bracket.
        </p>
      );
    }
    const stageLabel =
      stageView === "knockout"
        ? "Knockout"
        : tournament.format === "groups-knockout"
          ? "Group"
          : "League";
    return (
      <p className="empty-state">
        No {stageView === undefined ? "" : `${stageLabel.toLowerCase()} `}fixtures are available
        on this viewer link yet. Ask the tournament admin to generate fixtures and publish the
        latest tournament.
      </p>
    );
  }

  const knockoutTeamStatus =
    myTeamIds && stages.some((stage) => stage.type === "knockout")
      ? getKnockoutTeamStatus(tournament, myTeamIds)
      : null;
  const linkedThirdPlaceMatch =
    knockoutTeamStatus === "third-place"
      ? tournament.matches.find(
          (match) =>
            match.bracketPosition === "third-place" &&
            ((match.homeTeamId !== null && myTeamIds?.includes(match.homeTeamId)) ||
              (match.awayTeamId !== null && myTeamIds?.includes(match.awayTeamId))),
        )
      : undefined;
  const knockoutEliminationRoundLabel =
    knockoutTeamStatus === "eliminated"
      ? getKnockoutEliminationRoundLabel(tournament, myTeamIds ?? [])
      : null;
  const knockoutTeamMessage =
    knockoutTeamStatus === "eliminated"
      ? knockoutEliminationRoundLabel
        ? `Your team has been eliminated in the ${knockoutEliminationRoundLabel.toLowerCase()}.`
        : "Your team has been eliminated."
      : knockoutTeamStatus === "third-place"
        ? linkedThirdPlaceMatch?.status === "played"
          ? "Your team has completed the third-place playoff."
          : "Your team lost in the semi-finals and will play in the third-place playoff. The fixture is listed below."
        : null;

  return (
    <div className="spectator-stages">
      {knockoutTeamMessage && (
        <p
          className={`message ${knockoutTeamStatus === "eliminated" ? "message-error" : "message-success"}`}
          role="status"
        >
          {knockoutTeamMessage}
        </p>
      )}
      {stages.map((stage) => {
        const stageMatches = matches.filter(
          (match) => match.stageId === stage.id,
        );
        if (stageMatches.length === 0) return null;
        const allStageMatches = tournament.matches.filter(
          (match) => match.stageId === stage.id,
        );
        const finalRound =
          stage.type === "knockout"
            ? Math.max(
                ...allStageMatches
                  .filter((match) => match.bracketPosition !== "third-place")
                  .map((match) => match.round),
              )
            : -1;
        const thirdPlaceMatch = allStageMatches.find(
          (match) => match.bracketPosition === "third-place",
        );
        const orderedRounds = [
          ...new Set(stageMatches.map((match) => match.round)),
        ].sort((first, second) => first - second);
        if (
          thirdPlaceMatch &&
          thirdPlaceMatch.round !== finalRound &&
          orderedRounds.includes(finalRound) &&
          orderedRounds.includes(thirdPlaceMatch.round)
        ) {
          orderedRounds.splice(orderedRounds.indexOf(thirdPlaceMatch.round), 1);
          orderedRounds.splice(
            orderedRounds.indexOf(finalRound),
            0,
            thirdPlaceMatch.round,
          );
        }
        return (
          <section className="spectator-stage" key={stage.id}>
            <h3>{getStageLabel(stage)}</h3>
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
                const hasThirdPlaceMatch = roundMatches.some(
                  (match) => match.bracketPosition === "third-place",
                );
                const hasChampionshipFinal = roundMatches.some(
                  (match) => match.bracketPosition !== "third-place",
                );
                return (
                  <div className="spectator-round" key={`${stage.id}-${round}`}>
                    <div className="spectator-round-heading">
                      <h4>
                        {stage.type !== "knockout"
                          ? `Round ${round}`
                          : getKnockoutRoundLabel(
                              stage.teamIds.length,
                              round,
                              finalRound,
                              hasThirdPlaceMatch,
                              hasChampionshipFinal,
                            )}
                      </h4>
                    </div>
                    <div className="spectator-match-list">
                      {roundMatches.map((match) => (
                        <article
                          className={`spectator-match spectator-match-${getSpectatorMatchResult(match, myTeamIds)}${stage.type === "knockout" && match.round === finalRound && match.bracketPosition !== "third-place" ? " spectator-match-championship" : ""}`}
                          key={match.id}
                        >
                          <div className="spectator-match-teams">
                            <strong>
                              <TeamIdentity
                                team={
                                  match.homeTeamId
                                    ? teamsById.get(match.homeTeamId)
                                    : undefined
                                }
                                name={getTeamName(match.homeTeamId, teamsById)}
                              />
                            </strong>
                            <span>vs</span>
                            <strong>
                              <TeamIdentity
                                team={
                                  match.awayTeamId
                                    ? teamsById.get(match.awayTeamId)
                                    : undefined
                                }
                                name={getTeamName(match.awayTeamId, teamsById)}
                              />
                            </strong>
                          </div>
                          <div className="spectator-match-result">
                            <span>
                              {[
                                match.leg ? `Leg ${match.leg}` : "",
                                match.bracketPosition === "third-place"
                                  ? "Third-place playoff"
                                  : stage.type === "knockout" && match.round === finalRound
                                    ? "Championship final"
                                    : getMatchLabel(match, stage, finalRound),
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                            {match.homeScore !== null && match.awayScore !== null ? (
                              <strong>
                                {match.homeScore} – {match.awayScore}
                              </strong>
                            ) : (
                              <span className="spectator-pending">
                                {match.status === "played" ||
                                match.status === "walkover" ? (
                                  "Complete"
                                ) : match.roundStartedAt !== undefined &&
                                  tournament.settings.roundDeadlineHours !==
                                    undefined ? (
                                  <RoundDeadline
                                    startedAt={match.roundStartedAt}
                                    durationHours={
                                      tournament.settings.roundDeadlineHours
                                    }
                                    now={now}
                                  />
                                ) : (
                                  "Upcoming"
                                )}
                              </span>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}

function SpectatorTournamentTables({
  tournament,
  view,
  teamFilterId,
  onTeamFilterChange,
}: {
  tournament: Tournament;
  view: "standings" | "stats";
  teamFilterId: string;
  onTeamFilterChange: (teamId: string) => void;
}) {
  const leagueStage = tournament.stages.find((stage) => stage.type === "league");
  const standings = useMemo(() => {
    if (!leagueStage) return [];
    return calculateLeagueStandings(
      tournament.teams.filter((team) => leagueStage.teamIds.includes(team.id)),
      tournament.matches.filter((match) => match.stageId === leagueStage.id),
      tournament.settings.points,
      tournament.settings.tiebreakers,
    );
  }, [leagueStage, tournament]);
  const groupStandings = useMemo(
    () =>
      tournament.stages
        .filter((stage) => stage.type === "group")
        .map((stage) => ({
          stage,
          standings: calculateLeagueStandings(
            tournament.teams.filter((team) => stage.teamIds.includes(team.id)),
            tournament.matches.filter((match) => match.stageId === stage.id),
            tournament.settings.points,
            tournament.settings.tiebreakers,
          ),
        })),
    [tournament],
  );

  const teamStats = useMemo(() => {
    const matches = tournament.matches.filter(
      (match) =>
        match.status === "played" ||
        (match.status === "walkover" &&
          match.homeTeamId !== null &&
          match.awayTeamId !== null),
    );
    return calculateLeagueStandings(
      tournament.teams,
      matches,
      tournament.settings.points,
      tournament.settings.tiebreakers,
    ).map(
      (standing): TeamStats => ({
        ...standing,
        winRate: standing.played === 0 ? 0 : (standing.wins / standing.played) * 100,
      }),
    );
  }, [tournament]);
  if (view === "standings") {
    return (
      <section
        className="panel spectator-standings exportable-panel"
        aria-labelledby="viewer-standings-title"
        data-print-title={`${tournament.name} · Standings`}
      >
        <div className="section-heading">
          <div>
            <p className="eyebrow">Table</p>
            <h2 id="viewer-standings-title">Standings</h2>
          </div>
          <div className="fixture-heading-actions">
            <span className="team-count">View only</span>
            {(groupStandings.some(({ standings: groupTable }) => groupTable.length > 0) ||
              standings.length > 0) && (
              <TournamentExports
                tournamentName={tournament.name}
                reportName="Standings"
              />
            )}
          </div>
        </div>
        {(groupStandings.length > 0 || leagueStage) && (
          <TeamFilter
            id="viewer-standings-team-filter"
            teams={tournament.teams}
            value={teamFilterId}
            onChange={onTeamFilterChange}
          />
        )}
        {groupStandings.length > 0 ? (
          <div className="group-standings">
            {groupStandings
              .filter(({ standings: groupTable }) =>
                !teamFilterId ||
                groupTable.some((standing) => standing.teamId === teamFilterId),
              )
              .map(({ stage, standings: groupTable }) => (
              <section
                className="group-standing"
                key={stage.id}
                aria-label={`${stage.groupName} standings`}
              >
                <h3>{stage.groupName}</h3>
                <StandingsTable
                  standings={groupTable}
                  label={stage.groupName ?? "Group"}
                  teams={tournament.teams}
                  teamIdFilter={teamFilterId}
                />
              </section>
            ))}
          </div>
        ) : leagueStage ? (
          <StandingsTable
            standings={standings}
            label="League"
            teams={tournament.teams}
            teamIdFilter={teamFilterId}
          />
        ) : (
          <p className="empty-state">
            This knockout format does not have league standings.
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="panel spectator-standings" aria-labelledby="viewer-stats-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Team performance</p>
          <h2 id="viewer-stats-title">Tournament stats</h2>
        </div>
        <span className="team-count">View only</span>
      </div>
      {teamStats.length === 0 ? (
        <p className="empty-state">Add teams to see tournament stats.</p>
      ) : (
        <TeamStatsTable stats={teamStats} teams={tournament.teams} />
      )}
    </section>
  );
}

function ViewerChat({
  chatLocked,
  messages,
  name,
  onPost,
  onEdit,
  onDelete,
  isPosting,
}: {
  chatLocked: boolean;
  messages: ViewerChatMessage[];
  name: string;
  onPost: (content: string, image?: ChatImagePayload) => Promise<boolean>;
  onEdit: (messageId: string, content: string) => Promise<boolean>;
  onDelete: (messageId: string) => Promise<boolean>;
  isPosting: boolean;
}) {
  const [message, setMessage] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState("");
  const [revealedMessageId, setRevealedMessageId] = useState<string | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const longPressTimer = useRef<number | null>(null);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  const imagePreviewUrl = useMemo(
    () => (imageFile ? URL.createObjectURL(imageFile) : null),
    [imageFile],
  );

  useEffect(() => {
    if (messageList.current) {
      messageList.current.scrollTop = messageList.current.scrollHeight;
    }
  }, [messages]);

  useEffect(
    () => () => {
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    },
    [imagePreviewUrl],
  );

  useEffect(
    () => () => {
      if (longPressTimer.current !== null) {
        window.clearTimeout(longPressTimer.current);
      }
    },
    [],
  );

  function clearLongPress() {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    longPressOrigin.current = null;
  }

  function startLongPress(event: ReactPointerEvent<HTMLElement>, messageId: string) {
    if (event.pointerType === "mouse") return;
    clearLongPress();
    longPressOrigin.current = { x: event.clientX, y: event.clientY };
    longPressTimer.current = window.setTimeout(() => {
      setRevealedMessageId(messageId);
      longPressTimer.current = null;
      longPressOrigin.current = null;
    }, 500);
  }

  function handleLongPressMove(event: ReactPointerEvent<HTMLElement>) {
    const origin = longPressOrigin.current;
    if (
      origin &&
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 10
    ) {
      clearLongPress();
    }
  }

  async function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = message.trim();
    if (!content && !imageFile) return;
    setErrorMessage("");
    try {
      const image = imageFile ? await encodeChatImage(imageFile) : undefined;
      if (await onPost(content, image)) {
        setMessage("");
        setImageFile(null);
        if (imageInput.current) imageInput.current.value = "";
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The image could not be attached.",
      );
    }
  }

  function handleImageChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setErrorMessage("");
    if (
      file &&
      (!allowedChatImageTypes.has(file.type) || file.size > maxChatImageBytes)
    ) {
      setImageFile(null);
      event.target.value = "";
      setErrorMessage("Choose a JPEG, PNG, or WebP image up to 5 MB.");
      return;
    }
    setImageFile(file);
  }

  async function saveEdit(entry: ViewerChatMessage) {
    if (!editingContent.trim() && !entry.imageUrl) return;
    if (await onEdit(entry.id, editingContent.trim())) {
      setEditingMessageId(null);
      setEditingContent("");
      setRevealedMessageId(null);
    }
  }

  async function deleteMessage(entry: ViewerChatMessage) {
    if (!window.confirm("Delete this message? This cannot be undone.")) return;
    if (await onDelete(entry.id)) setRevealedMessageId(null);
  }

  return (
    <section className="panel spectator-chat" aria-labelledby="viewer-chat-title">
      <header className="spectator-chat-header">
        <div className="spectator-chat-brand">
          <span className="spectator-chat-brand-icon" aria-hidden="true">⚽</span>
          <div>
            <p className="spectator-chat-kicker">KICKOFF HUB</p>
            <h2 id="viewer-chat-title">Matchday chat</h2>
            <p className="spectator-chat-presence">
              <span aria-hidden="true" />
              {chatLocked ? "Admin-only chat" : "Live conversation"}
            </p>
          </div>
        </div>
        <span className="spectator-chat-count">
          {messages.length} {messages.length === 1 ? "message" : "messages"}
        </span>
      </header>
      <div
        className="spectator-chat-list"
        ref={messageList}
        role="log"
        aria-label="Tournament chat messages"
        aria-live="polite"
      >
        {messages.length === 0 ? (
          <div className="spectator-chat-empty">
            <span aria-hidden="true">✦</span>
            <strong>Kick off the conversation</strong>
            <p>Say hello to the other tournament viewers.</p>
          </div>
        ) : (
          messages.map((entry) => {
            const isOwnMessage = entry.name.toLowerCase() === name.toLowerCase();
            return (
              <div
                className={`spectator-chat-row${isOwnMessage ? " spectator-chat-row-own" : ""}`}
                key={entry.id}
              >
                {!isOwnMessage && (
                  <span className="spectator-chat-avatar">
                    {entry.avatarUrl ? (
                      <img src={entry.avatarUrl} alt="" />
                    ) : (
                      entry.name.charAt(0).toUpperCase()
                    )}
                  </span>
                )}
                <article
                  className={`spectator-chat-message${isOwnMessage && (revealedMessageId === entry.id || editingMessageId === entry.id) ? " spectator-chat-message-actions-open" : ""}`}
                  tabIndex={isOwnMessage ? 0 : undefined}
                  aria-label={
                    isOwnMessage
                      ? "Your message. Hover, focus, or long-press for actions."
                      : undefined
                  }
                  onPointerDown={
                    isOwnMessage ? (event) => startLongPress(event, entry.id) : undefined
                  }
                  onPointerMove={isOwnMessage ? handleLongPressMove : undefined}
                  onPointerUp={isOwnMessage ? clearLongPress : undefined}
                  onPointerCancel={isOwnMessage ? clearLongPress : undefined}
                  onPointerLeave={isOwnMessage ? clearLongPress : undefined}
                  onContextMenu={
                    isOwnMessage
                      ? (event) => {
                          event.preventDefault();
                          setRevealedMessageId(entry.id);
                        }
                      : undefined
                  }
                >
                  <div className="spectator-chat-message-heading">
                    <strong>
                      {entry.isAdmin ? "Tournament admin" : isOwnMessage ? "You" : entry.name}
                    </strong>
                    <time
                      dateTime={entry.createdAt}
                      title={new Date(entry.createdAt).toLocaleString()}
                    >
                      {new Date(entry.createdAt).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </time>
                    {entry.editedAt && (
                      <span className="spectator-chat-edited">edited</span>
                    )}
                  </div>
                  {editingMessageId === entry.id ? (
                    <textarea
                      className="spectator-chat-edit-input"
                      aria-label="Edit your message"
                      maxLength={1000}
                      value={editingContent}
                      onChange={(event) => setEditingContent(event.target.value)}
                    />
                  ) : (
                    entry.content && <p>{entry.content}</p>
                  )}
                  {entry.imageUrl && (
                    <img
                      src={entry.imageUrl}
                      alt={`Image shared by ${entry.name}`}
                      loading="lazy"
                    />
                  )}
                  {isOwnMessage && (
                    <div className="spectator-chat-message-actions">
                      {editingMessageId === entry.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void saveEdit(entry)}
                            disabled={
                              isPosting ||
                              (!editingContent.trim() && !entry.imageUrl)
                            }
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMessageId(null);
                              setEditingContent("");
                              setRevealedMessageId(null);
                            }}
                            disabled={isPosting}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMessageId(entry.id);
                              setEditingContent(entry.content);
                            }}
                            disabled={isPosting}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteMessage(entry)}
                            disabled={isPosting}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </article>
                {isOwnMessage && (
                  <span className="spectator-chat-avatar">
                    {entry.avatarUrl ? (
                      <img src={entry.avatarUrl} alt="" />
                    ) : (
                      entry.name.charAt(0).toUpperCase()
                    )}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
      {chatLocked ? (
        <p className="spectator-chat-locked" role="status">
          Chat is locked. Only the tournament admin can send messages.
        </p>
      ) : (
        <form className="spectator-chat-form" onSubmit={submitMessage}>
          {imagePreviewUrl && (
            <div className="spectator-chat-image-preview">
              <img src={imagePreviewUrl} alt="Selected image preview" />
              <button
                className="spectator-chat-remove-image"
                type="button"
                aria-label="Remove attached image"
                onClick={() => {
                  setImageFile(null);
                  if (imageInput.current) imageInput.current.value = "";
                }}
              >
                ×
              </button>
              <span>{imageFile?.name}</span>
            </div>
          )}
          {errorMessage && (
            <p className="message message-error" role="alert">{errorMessage}</p>
          )}
          <div className="spectator-chat-composer">
            <label
              className="spectator-chat-attach"
              htmlFor="spectator-chat-image"
              aria-label="Attach an image"
              title="Attach an image"
            >
              <span aria-hidden="true">＋</span>
            </label>
            <input
              ref={imageInput}
              id="spectator-chat-image"
              className="spectator-chat-file-input"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleImageChange}
            />
            <textarea
              id="spectator-chat-message"
              aria-label="Write a chat message"
              maxLength={1000}
              rows={1}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Message the viewers..."
            />
            <button
              className="spectator-chat-send"
              type="submit"
              aria-label={isPosting ? "Sending message" : "Send message"}
              disabled={isPosting || (!message.trim() && !imageFile)}
            >
              <span aria-hidden="true">{isPosting ? "…" : "↑"}</span>
            </button>
          </div>
          <p className="spectator-chat-hint">JPEG, PNG, or WebP · up to 5 MB</p>
        </form>
      )}
    </section>
  );
}

export default function SpectatorView({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<SharedTournamentSnapshot | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [liveUpdateMessage, setLiveUpdateMessage] = useState("");
  const hasLoadedSnapshot = useRef(false);
  const [viewerAccount, setViewerAccount] = useState<ViewerAccount | null>(null);
  const [joinedViewerTournaments, setJoinedViewerTournaments] = useState<
    JoinedViewerTournament[]
  >([]);
  const [isLoadingJoinedViewerTournaments, setIsLoadingJoinedViewerTournaments] =
    useState(false);
  const [linkedTournament, setLinkedTournament] =
    useState<LinkedTournamentDetails | null>(null);
  const [hasResolvedLinkedTournament, setHasResolvedLinkedTournament] = useState(false);
  const [activeViewerSection, setActiveViewerSection] = useState<
    "home" | "fixtures" | "standings" | "stats" | "chat" | "live"
  >("fixtures");
  const [activeViewerFixtureStage, setActiveViewerFixtureStage] = useState<
    "qualifying" | "knockout"
  >("qualifying");
  const [activeFixtureView, setActiveFixtureView] = useState<"all" | "mine">("all");
  const [fixtureTeamFilter, setFixtureTeamFilter] = useState("");
  const [fixtureRoundFilter, setFixtureRoundFilter] = useState("");
  const [fixtureStatusFilter, setFixtureStatusFilter] =
    useState<MatchStatusFilterValue>("all");
  const [standingsTeamFilter, setStandingsTeamFilter] = useState("");
  const [isAccountLoading, setIsAccountLoading] = useState(true);
  const [isPosting, setIsPosting] = useState(false);
  const [hasJoinedTournament, setHasJoinedTournament] = useState(false);
  const [isJoinStatusLoading, setIsJoinStatusLoading] = useState(false);
  const [isUpdatingJoinStatus, setIsUpdatingJoinStatus] = useState(false);
  const [myRegistration, setMyRegistration] =
    useState<TournamentRegistration | null>(null);
  const [isLoadingMyRegistration, setIsLoadingMyRegistration] = useState(false);
  const [registrationTeamName, setRegistrationTeamName] = useState("");
  const [registrationGamerName, setRegistrationGamerName] = useState("");
  const [registrationPlatform, setRegistrationPlatform] = useState("");
  const [isSubmittingRegistration, setIsSubmittingRegistration] = useState(false);
  const [minimizedWinners, setMinimizedWinners] = useState<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    let requestId = 0;
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(ACCOUNT_SESSION_CHANNEL);
    function refreshAccount(initialLoad = false) {
      const currentRequestId = ++requestId;
      loadViewerAccount()
        .then((account) => {
          if (active && currentRequestId === requestId) setViewerAccount(account);
        })
        .catch((error: unknown) => {
          if (active && currentRequestId === requestId) {
            setErrorMessage(
              error instanceof Error ? error.message : "Could not check your viewer account.",
            );
          }
        })
        .finally(() => {
          if (initialLoad && active) setIsAccountLoading(false);
        });
    }
    const handleAccountChange = () => refreshAccount();
    channel?.addEventListener("message", handleAccountChange);
    window.addEventListener("focus", handleAccountChange);
    refreshAccount(true);
    return () => {
      active = false;
      channel?.removeEventListener("message", handleAccountChange);
      channel?.close();
      window.removeEventListener("focus", handleAccountChange);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!viewerAccount) {
      setJoinedViewerTournaments([]);
      setIsLoadingJoinedViewerTournaments(false);
      return;
    }

    setIsLoadingJoinedViewerTournaments(true);
    loadJoinedViewerTournaments()
      .then((tournaments) => {
        if (active) setJoinedViewerTournaments(tournaments);
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error
              ? `Could not load tournaments you joined: ${error.message}`
              : "Could not load tournaments you joined.",
          );
        }
      })
      .finally(() => {
        if (active) setIsLoadingJoinedViewerTournaments(false);
      });

    return () => {
      active = false;
    };
  }, [hasJoinedTournament, viewerAccount?.username]);

  useEffect(() => {
    let active = true;
    hasLoadedSnapshot.current = false;
    setLiveUpdateMessage("");
    setErrorMessage("");
    loadShare(token)
      .then((loadedSnapshot) => {
        if (active) {
          hasLoadedSnapshot.current = true;
          setSnapshot(loadedSnapshot);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error ? error.message : "Could not load this viewer link.",
          );
        }
      });

    const unsubscribe = subscribeToShare(
      token,
      (nextSnapshot) => {
        if (!active) return;
        if (nextSnapshot.revoked) {
          setErrorMessage("The tournament admin has closed this viewer link.");
          setLiveUpdateMessage("");
          setSnapshot(null);
          return;
        }
        hasLoadedSnapshot.current = true;
        setSnapshot(nextSnapshot);
        setErrorMessage("");
        setLiveUpdateMessage("");
      },
      () => {
        if (active && hasLoadedSnapshot.current) {
          setLiveUpdateMessage(
            "Live updates are paused while we reconnect. You can still view the latest loaded tournament.",
          );
        }
      },
      () => {
        if (active) setLiveUpdateMessage("");
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [token]);

  useEffect(() => {
    setLinkedTournament(null);
    setHasResolvedLinkedTournament(false);
    setActiveFixtureView("all");
    setActiveViewerFixtureStage("qualifying");
    setFixtureTeamFilter("");
    setFixtureRoundFilter("");
    setFixtureStatusFilter("all");
    setStandingsTeamFilter("");
  }, [snapshot?.tournament.id, viewerAccount?.username]);

  useEffect(() => {
    let active = true;
    if (!viewerAccount || !snapshot?.tournament) {
      setHasJoinedTournament(false);
      setIsJoinStatusLoading(false);
      setHasResolvedLinkedTournament(false);
      return;
    }

    loadLinkedTournament(snapshot.tournament.id)
      .then((details) => {
        if (!active) return;
        setLinkedTournament(details);
        setHasResolvedLinkedTournament(true);
        if (!details) setActiveFixtureView("all");
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error
              ? `Could not load your linked tournament details: ${error.message}`
              : "Could not load your linked tournament details.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, [snapshot, viewerAccount?.username]);

  useEffect(() => {
    let active = true;
    if (!viewerAccount || !snapshot?.tournament) {
      setHasJoinedTournament(false);
      setIsJoinStatusLoading(false);
      return;
    }

    setIsJoinStatusLoading(true);
    getViewerShareJoinStatus(token)
      .then((joined) => {
        if (active) setHasJoinedTournament(joined || myRegistration !== null);
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error ? error.message : "Could not check your tournament membership.",
          );
        }
      })
      .finally(() => {
        if (active) setIsJoinStatusLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token, snapshot?.tournament.id, viewerAccount?.username, myRegistration]);

  useEffect(() => {
    let active = true;
    if (!viewerAccount || !snapshot?.tournament) {
      setMyRegistration(null);
      setIsLoadingMyRegistration(false);
      return;
    }

    setIsLoadingMyRegistration(true);
    loadViewerTournamentRegistration(token)
      .then(({ registration }) => {
        if (active) setMyRegistration(registration);
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error
              ? `Could not load your team registration: ${error.message}`
              : "Could not load your team registration.",
          );
        }
      })
      .finally(() => {
        if (active) setIsLoadingMyRegistration(false);
      });

    return () => {
      active = false;
    };
  }, [token, snapshot, viewerAccount?.username]);

  async function handleToggleTournamentJoin() {
    if (myRegistration) return;
    setIsUpdatingJoinStatus(true);
    setErrorMessage("");
    try {
      if (hasJoinedTournament) {
        await leaveViewerShare(token);
        setHasJoinedTournament(false);
      } else {
        await joinViewerShare(token);
        setHasJoinedTournament(true);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not update your tournament membership.",
      );
    } finally {
      setIsUpdatingJoinStatus(false);
    }
  }

  async function handleSubmitRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmittingRegistration(true);
    setErrorMessage("");
    try {
      const registration = await submitViewerTournamentRegistration(token, {
        teamName: registrationTeamName.trim(),
        gamerName: registrationGamerName.trim(),
        platform: registrationPlatform.trim(),
      });
      setMyRegistration(registration);
      setHasJoinedTournament(true);
      setRegistrationTeamName("");
      setRegistrationGamerName("");
      setRegistrationPlatform("");
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Your team registration could not be submitted.",
      );
    } finally {
      setIsSubmittingRegistration(false);
    }
  }

  async function handlePostChat(
    content: string,
    image?: ChatImagePayload,
  ): Promise<boolean> {
    setIsPosting(true);
    setErrorMessage("");
    try {
      await postViewerChatMessage(token, { content, image });
      return true;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Your chat message could not be sent.",
      );
      return false;
    } finally {
      setIsPosting(false);
    }
  }

  async function handleEditChatMessage(
    messageId: string,
    content: string,
  ): Promise<boolean> {
    setIsPosting(true);
    setErrorMessage("");
    try {
      await updateViewerChatMessage(token, messageId, content);
      return true;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Your chat message could not be edited.",
      );
      return false;
    } finally {
      setIsPosting(false);
    }
  }

  async function handleDeleteChatMessage(messageId: string): Promise<boolean> {
    setIsPosting(true);
    setErrorMessage("");
    try {
      await deleteViewerChatMessage(token, messageId);
      return true;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Your chat message could not be deleted.",
      );
      return false;
    } finally {
      setIsPosting(false);
    }
  }

  const tournament = linkedTournament?.tournament ?? snapshot?.tournament;
  const otherJoinedViewerTournaments = joinedViewerTournaments.filter(
    (joined) => joined.tournament.id !== tournament?.id,
  );
  const viewerHomeTournaments = [
    ...(tournament ? [{ viewToken: token, tournament, isCurrent: true }] : []),
    ...otherJoinedViewerTournaments.map((joined) => ({ ...joined, isCurrent: false })),
  ];
  const tournamentWinner =
    tournament &&
    (tournament.status === "finished" || isTournamentComplete(tournament))
      ? getTournamentWinner(tournament)
      : undefined;
  const tournamentRunnerUp =
    tournament &&
    (tournament.status === "finished" || isTournamentComplete(tournament))
      ? getTournamentRunnerUp(tournament)
      : undefined;
  const thirdPlaceWinner =
    tournament &&
    (tournament.status === "finished" || isTournamentComplete(tournament))
      ? getThirdPlaceWinner(tournament)
      : undefined;
  const myTeamIds = linkedTournament?.myTeamIds ?? [];
  const isMyTeamWinner =
    tournamentWinner !== undefined && myTeamIds.includes(tournamentWinner.id);
  const viewerFailedToQualify = Boolean(
    linkedTournament &&
      myTeamIds.length > 0 &&
      tournament &&
      getKnockoutQualificationStatus(tournament, myTeamIds) === "not-qualified",
  );
  const hasSeparateFixtureStages =
    tournament?.format === "league-knockout" ||
    tournament?.format === "groups-knockout";
  const showMyFixtures =
    activeFixtureView === "mine" && myTeamIds.length > 0;
  const activeStages =
    tournament?.stages.filter(
      (stage) =>
        !hasSeparateFixtureStages ||
        (activeViewerFixtureStage === "knockout"
          ? stage.type === "knockout"
          : stage.type !== "knockout"),
    ) ?? [];
  const activeStageIds = new Set(activeStages.map((stage) => stage.id));
  const matchesInActiveStage =
    tournament?.matches.filter(
      (match) => !hasSeparateFixtureStages || activeStageIds.has(match.stageId),
    ) ?? [];
  const fixtureRounds = [...new Set(matchesInActiveStage.map((match) => match.round))].sort(
    (first, second) => first - second,
  );
  const matchesIncludeFilters = (match: Match) =>
    (!fixtureTeamFilter ||
    match.homeTeamId === fixtureTeamFilter ||
    match.awayTeamId === fixtureTeamFilter) &&
    (!fixtureRoundFilter || match.round === Number(fixtureRoundFilter)) &&
    (fixtureStatusFilter === "all" ||
    (fixtureStatusFilter === "completed"
      ? match.status === "played" || match.status === "walkover"
      : match.status !== "played" && match.status !== "walkover"));
  const visibleMatches =
    showMyFixtures
      ? matchesInActiveStage.filter(
          (match) =>
            ((match.homeTeamId !== null && myTeamIds.includes(match.homeTeamId)) ||
            (match.awayTeamId !== null && myTeamIds.includes(match.awayTeamId))) &&
          matchesIncludeFilters(match),
        ) ?? []
    : matchesInActiveStage.filter(matchesIncludeFilters);
  const deadlineClockEnabled = Boolean(
    tournament?.settings.roundDeadlineHours !== undefined &&
      tournament.matches.some(
        (match) =>
          match.roundStartedAt !== undefined &&
          match.status !== "played" &&
          match.status !== "walkover",
      ),
  );
  const deadlineNow = useDeadlineClock(deadlineClockEnabled);

  useEffect(() => {
    if (
      !tournament ||
      tournament.status === "finished" ||
      isTournamentComplete(tournament)
    ) return;
    setMinimizedWinners((current) => {
      if (!current.has(tournament.id)) return current;
      const updated = new Set(current);
      updated.delete(tournament.id);
      return updated;
    });
  }, [tournament?.id, tournament?.status]);

  return (
    <main className="app-shell spectator-shell">
      <header className="app-header spectator-header">
        <div>
          <p className="eyebrow">Live spectator view</p>
          <h1>Kickoff Hub</h1>
        </div>
        <div className="spectator-header-profile">
          {viewerAccount && (
            <AccountAccess
              account={viewerAccount}
              isLoading={isAccountLoading}
              onAccountChange={setViewerAccount}
              titlePrefix="Viewer account"
              compactSignedIn
            />
          )}
        </div>
      </header>

      {activeViewerSection !== "home" &&
        tournament &&
        tournamentWinner &&
        (minimizedWinners.has(tournament.id) ? (
          <div className="winner-minimized" role="status">
            <span className="winner-minimized-label">
              <span aria-hidden="true">🏆</span>
              {tournamentWinner.playerAvatarUrl && (
                <img
                  className="winner-profile-picture"
                  src={tournamentWinner.playerAvatarUrl}
                  alt={`${tournamentWinner.name} winner profile`}
                />
              )}
              <strong>{isMyTeamWinner ? "You won!" : tournamentWinner.name}</strong>
              <span>Champion</span>
            </span>
            <button
              className="winner-minimized-open"
              type="button"
              onClick={() =>
                setMinimizedWinners((current) => {
                  const updated = new Set(current);
                  updated.delete(tournament.id);
                  return updated;
                })
              }
            >
              Show banner
            </button>
          </div>
        ) : (
          <section
            className="winner-celebration"
            aria-labelledby="spectator-winner-title"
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
                setMinimizedWinners((current) =>
                  new Set(current).add(tournament.id),
                )
              }
            >
              ×
            </button>
            <p className="eyebrow">
              {isMyTeamWinner ? "Your team is champion" : "Tournament champion"}
            </p>
            <span className="winner-trophy" aria-hidden="true">🏆</span>
            {tournamentWinner.playerAvatarUrl && (
              <img
                className="winner-profile-picture"
                src={tournamentWinner.playerAvatarUrl}
                alt={`${tournamentWinner.name} winner profile`}
              />
            )}
            <h2 id="spectator-winner-title">
              {isMyTeamWinner ? "Congratulations, you won!" : tournamentWinner.name}
            </h2>
            <p>
              {isMyTeamWinner
                ? `${tournamentWinner.name} won ${tournament.name}!`
                : `${tournament.name} winners!`}
            </p>
            {tournamentRunnerUp && (
              <p className="winner-podium-place winner-podium-silver">
                <span>Silver · Finalist</span>
                {tournamentRunnerUp.playerAvatarUrl && (
                  <img
                    className="winner-podium-avatar"
                    src={tournamentRunnerUp.playerAvatarUrl}
                    alt=""
                  />
                )}
                <strong>{tournamentRunnerUp.name}</strong>
              </p>
            )}
            {thirdPlaceWinner && (
              <p className="winner-podium-place winner-podium-bronze">
                <span>Bronze · Third place</span>
                {thirdPlaceWinner.playerAvatarUrl && (
                  <img
                    className="winner-podium-avatar"
                    src={thirdPlaceWinner.playerAvatarUrl}
                    alt=""
                  />
                )}
                <strong>{thirdPlaceWinner.name}</strong>
              </p>
            )}
          </section>
        ))}

      {errorMessage && (
        <div className="message message-error" role="alert">
          {errorMessage}
        </div>
      )}
      {liveUpdateMessage && (
        <div className="message message-error" role="status">
          {liveUpdateMessage}
        </div>
      )}

      {!tournament ? (
        <section className="panel spectator-unavailable">
          <h2>{errorMessage ? "Viewer link unavailable" : "Loading tournament…"}</h2>
          {!errorMessage && <p>Connecting to the tournament admin.</p>}
        </section>
      ) : (
        <>
          {activeViewerSection !== "home" && (
            <section className="tournament-summary spectator-summary">
              <div>
                <p className="eyebrow">Now watching</p>
                <div className="spectator-title-row">
                  <h2>{tournament.name}</h2>
                  {viewerAccount && (
                    <button
                      className={hasJoinedTournament ? "button button-secondary" : "button button-primary"}
                      type="button"
                      onClick={() => void handleToggleTournamentJoin()}
                      disabled={isJoinStatusLoading || isUpdatingJoinStatus || Boolean(myRegistration)}
                    >
                      {isJoinStatusLoading
                        ? "Checking…"
                        : isUpdatingJoinStatus
                          ? hasJoinedTournament ? "Leaving…" : "Joining…"
                          : myRegistration
                            ? "Registered team"
                            : hasJoinedTournament ? "Leave tournament" : "Join tournament"}
                    </button>
                  )}
                </div>
                <p className="format-label">
                  {tournament.format.replace("-", " + ")} · {tournament.teams.length} teams
                </p>
              </div>
            </section>
          )}

          {(snapshot?.registrationOpen || viewerAccount || myRegistration) && (
            <section className="panel viewer-registration" aria-labelledby="viewer-registration-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Join as a team</p>
                  <h2 id="viewer-registration-title">Team registration</h2>
                </div>
              </div>
              {isLoadingMyRegistration ? (
                <p className="form-hint" role="status">Checking your registration…</p>
              ) : myRegistration ? (
                <div className="viewer-registration-status" role="status">
                  <p>
                    <strong>{myRegistration.teamName}</strong>
                    {myRegistration.status === "pending" && " — awaiting admin approval."}
                    {myRegistration.status === "approved" && " — approved and linked to your account."}
                    {myRegistration.status === "rejected" &&
                      " — declined. Contact the tournament admin if you need to register again."}
                  </p>
                  {myRegistration.gamerName && <span>Gamer name: {myRegistration.gamerName}</span>}
                  {myRegistration.platform && <span>Platform: {myRegistration.platform}</span>}
                </div>
              ) : !viewerAccount ? (
                <p className="form-hint">
                  Sign in to register one team for this tournament.
                </p>
              ) : snapshot?.registrationOpen ? (
                <form className="viewer-registration-form" onSubmit={handleSubmitRegistration}>
                  <label>
                    Team name
                    <input
                      required
                      maxLength={60}
                      value={registrationTeamName}
                      onChange={(event) => setRegistrationTeamName(event.target.value)}
                      placeholder="Enter your team name"
                    />
                  </label>
                  <label>
                    Gamer name (optional)
                    <input
                      maxLength={40}
                      value={registrationGamerName}
                      onChange={(event) => setRegistrationGamerName(event.target.value)}
                      placeholder="Your in-game name"
                    />
                  </label>
                  <label>
                    Platform (optional)
                    <input
                      maxLength={40}
                      value={registrationPlatform}
                      onChange={(event) => setRegistrationPlatform(event.target.value)}
                      placeholder="e.g. PlayStation, Xbox, PC"
                    />
                  </label>
                  <p className="form-hint">
                    Your registration is linked to your account. Contact the admin to change it.
                  </p>
                  <button
                    className="button button-primary"
                    type="submit"
                    disabled={isSubmittingRegistration || isLoadingMyRegistration}
                  >
                    {isSubmittingRegistration ? "Submitting…" : "Submit team"}
                  </button>
                </form>
              ) : (
                <p className="form-hint">Team registration is currently closed.</p>
              )}
            </section>
          )}

          {activeViewerSection !== "home" && viewerFailedToQualify && (
            <div className="message message-error" role="status">
              <strong>You did not qualify for the knockout stage.</strong>{" "}
              Please try again next time. You can still follow the tournament progress and watch
              the final live.
            </div>
          )}

          {!viewerAccount && (
            <AccountAccess
              account={viewerAccount}
              isLoading={isAccountLoading}
              onAccountChange={setViewerAccount}
              titlePrefix="Viewer account"
              compactSignedIn
            />
          )}
          {activeViewerSection !== "home" && !viewerAccount && !isAccountLoading ? (
            <p className="viewer-join-hint">
              Sign in above to register a team or join this tournament as a viewer.
            </p>
          ) : null}

          <nav className="section-tabs" aria-label="Tournament sections">
            {([
              ["home", "Home"],
              ["fixtures", "Fixtures"],
              ["standings", "Standings"],
              ["stats", "Stats"],
              ["chat", "Chat"],
              ["live", "Live match"],
            ] as const).map(([section, label]) => (
              <button
                key={section}
                type="button"
                className={
                  activeViewerSection === section
                    ? "section-tab section-tab-active"
                    : "section-tab"
                }
                aria-current={activeViewerSection === section ? "page" : undefined}
                onClick={() => setActiveViewerSection(section)}
              >
                {label}
              </button>
            ))}
          </nav>

          {activeViewerSection === "home" && (
            <section className="panel viewer-home-panel" aria-labelledby="viewer-home-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Home</p>
                  <h2 id="viewer-home-title">Your tournaments</h2>
                </div>
              </div>
              {isLoadingJoinedViewerTournaments && (
                <p className="form-hint" role="status">Loading your joined tournaments…</p>
              )}
              {!viewerAccount && !isAccountLoading && (
                <p className="form-hint">
                  Sign in and join tournaments to access them here. The tournament you opened is
                  listed below.
                </p>
              )}
              {viewerAccount &&
                !isLoadingJoinedViewerTournaments &&
                otherJoinedViewerTournaments.length === 0 && (
                  <p className="form-hint">
                    Other tournaments you join will appear here.
                  </p>
                )}
              <div className="dashboard-tournaments">
                {viewerHomeTournaments.map((entry) => {
                  const url = getViewerShareUrl(entry.viewToken);
                  const statusLabel = entry.isCurrent
                    ? "Now watching"
                    : entry.tournament.status === "finished"
                      ? "Finished"
                      : entry.tournament.status === "running"
                        ? "In progress"
                        : "Setup";
                  const completedMatches = entry.tournament.matches.filter(
                    (match) => match.status === "played",
                  ).length;
                  return (
                    <a
                      className="dashboard-tournament-card viewer-home-tournament-card"
                      key={`${entry.tournament.id}-${entry.viewToken}`}
                      href={url}
                      aria-current={entry.isCurrent ? "page" : undefined}
                    >
                      <span className="dashboard-tournament-card-heading">
                        <strong>{entry.tournament.name}</strong>
                        <span className={`dashboard-status dashboard-status-${entry.tournament.status}`}>
                          {statusLabel}
                        </span>
                      </span>
                      <span className="dashboard-tournament-format">
                        {entry.tournament.format.replace("-", " + ")}
                      </span>
                      <span className="dashboard-tournament-meta">
                        <span>{entry.tournament.teams.length} teams</span>
                        <span>
                          {completedMatches}/{entry.tournament.matches.length} matches played
                        </span>
                      </span>
                      <span className="dashboard-tournament-open">
                        Open tournament <span aria-hidden="true">→</span>
                      </span>
                    </a>
                  );
                })}
              </div>
            </section>
          )}

          {activeViewerSection === "fixtures" && (
            <section
              className="panel spectator-fixtures exportable-panel"
              aria-label="Fixtures"
              data-print-title={`${tournament.name} · Fixtures`}
            >
              <div className="section-heading">
                {(hasSeparateFixtureStages ||
                  (linkedTournament && myTeamIds.length > 0)) && (
                  <nav
                    className="section-tabs fixture-stage-tabs fixture-filter-tabs"
                    aria-label="Fixture filters"
                  >
                    {hasSeparateFixtureStages && (
                      <>
                        <button
                          className={
                            activeViewerFixtureStage === "qualifying"
                              ? "section-tab section-tab-active"
                              : "section-tab"
                          }
                          type="button"
                          aria-current={
                            activeViewerFixtureStage === "qualifying" ? "page" : undefined
                          }
                          onClick={() => {
                            setActiveViewerFixtureStage("qualifying");
                            setFixtureRoundFilter("");
                          }}
                        >
                          {tournament.format === "groups-knockout" ? "Groups" : "League"}
                        </button>
                        <button
                          className={
                            activeViewerFixtureStage === "knockout"
                              ? "section-tab section-tab-active"
                              : "section-tab"
                          }
                          type="button"
                          aria-current={
                            activeViewerFixtureStage === "knockout" ? "page" : undefined
                          }
                          onClick={() => {
                            setActiveViewerFixtureStage("knockout");
                            setFixtureRoundFilter("");
                          }}
                        >
                          Knockout
                        </button>
                      </>
                    )}
                    {hasSeparateFixtureStages &&
                      linkedTournament &&
                      myTeamIds.length > 0 && (
                        <span className="fixture-filter-divider" aria-hidden="true" />
                      )}
                    {linkedTournament && myTeamIds.length > 0 && (
                      <>
                        <button
                          className={
                            activeFixtureView === "all"
                              ? "section-tab section-tab-active"
                              : "section-tab"
                          }
                          type="button"
                          aria-current={activeFixtureView === "all" ? "page" : undefined}
                          onClick={() => setActiveFixtureView("all")}
                        >
                          All fixtures
                        </button>
                        <button
                          className={
                            activeFixtureView === "mine"
                              ? "section-tab section-tab-active"
                              : "section-tab"
                          }
                          type="button"
                          aria-current={activeFixtureView === "mine" ? "page" : undefined}
                          onClick={() => {
                            if (
                              hasSeparateFixtureStages &&
                              getKnockoutQualificationStatus(tournament, myTeamIds) === "qualified"
                            ) {
                              setActiveViewerFixtureStage("knockout");
                              setFixtureRoundFilter("");
                            }
                            setActiveFixtureView("mine");
                          }}
                        >
                          My fixtures
                        </button>
                      </>
                    )}
                  </nav>
                )}
                <div className="fixture-heading-actions">
                  <TeamFilter
                    id="viewer-fixture-team-filter"
                    teams={tournament.teams}
                    value={fixtureTeamFilter}
                    onChange={(teamId) => {
                      setFixtureTeamFilter(teamId);
                      if (teamId) setActiveFixtureView("all");
                    }}
                  />
                  <RoundFilter
                    id="viewer-fixture-round-filter"
                    rounds={fixtureRounds}
                    value={fixtureRoundFilter}
                    onChange={setFixtureRoundFilter}
                  />
                  <MatchStatusFilter
                    id="viewer-fixture-status-filter"
                    value={fixtureStatusFilter}
                    onChange={setFixtureStatusFilter}
                  />
                  <span className="team-count">{visibleMatches.length} matches</span>
                  {visibleMatches.length > 0 && (
                    <TournamentExports
                      tournamentName={tournament.name}
                      reportName="Fixtures"
                    />
                  )}
                </div>
              </div>
              {viewerAccount &&
                hasResolvedLinkedTournament &&
                !linkedTournament &&
                !errorMessage && (
                  <p className="form-hint" role="status">
                    Your account ({viewerAccount.username}) is not linked to a team in this
                    tournament. Ask the admin to use <strong>Link player</strong> on your team so
                    your My Fixtures view can appear.
                  </p>
                )}
              <SpectatorFixtures
                tournament={tournament}
                now={deadlineNow}
                teamFilterId={fixtureTeamFilter}
                roundFilter={fixtureRoundFilter}
                statusFilter={fixtureStatusFilter}
                myTeamIds={
                  showMyFixtures ? myTeamIds : undefined
                }
                stageView={
                  hasSeparateFixtureStages ? activeViewerFixtureStage : undefined
                }
              />
            </section>
          )}

          {activeViewerSection === "standings" && (
            <SpectatorTournamentTables
              tournament={tournament}
              view="standings"
              teamFilterId={standingsTeamFilter}
              onTeamFilterChange={setStandingsTeamFilter}
            />
          )}
          {activeViewerSection === "stats" && (
            <SpectatorTournamentTables
              tournament={tournament}
              view="stats"
              teamFilterId={standingsTeamFilter}
              onTeamFilterChange={setStandingsTeamFilter}
            />
          )}

          {activeViewerSection === "live" &&
            (areFinalistsSet(tournament) && viewerAccount ? (
              <LiveRoom
                token={token}
                role="viewer"
                displayName={viewerAccount.username}
                tournamentFinished={tournament.status === "finished"}
              />
            ) : areFinalistsSet(tournament) ? (
              <section className="panel spectator-live-upcoming">
                <p className="eyebrow">Live match room</p>
                <h2>Sign in or create an account to join the live room.</h2>
              </section>
            ) : (
              <section className="panel spectator-live-upcoming">
                <p className="eyebrow">Live match room</p>
                <h2>Live screen sharing opens after the finalists are confirmed.</h2>
              </section>
            ))}

          {activeViewerSection === "chat" &&
            (viewerAccount ? (
              <ViewerChat
                chatLocked={snapshot?.chatLocked ?? false}
                messages={snapshot?.chatMessages ?? []}
                name={viewerAccount.username}
                onPost={handlePostChat}
                onEdit={handleEditChatMessage}
                onDelete={handleDeleteChatMessage}
                isPosting={isPosting}
              />
            ) : (
              <section className="panel spectator-live-upcoming">
                <p className="eyebrow">Tournament chat</p>
                <h2>Sign in or create an account to chat and join the conversation.</h2>
              </section>
            ))}
        </>
      )}
    </main>
  );
}
