import type { Match, Tournament } from "../domain/tournament";
import {
  getKnockoutRoundLabel,
  getKnockoutTieResult,
} from "../domain/tournamentFormats";

interface KnockoutTie {
  key: string;
  round: number;
  bracketTie?: number;
  bracketPosition?: Match["bracketPosition"];
  matches: Match[];
}

function getKnockoutTies(matches: readonly Match[]): KnockoutTie[] {
  const tiesByRound = new Map<number, Map<string, KnockoutTie>>();

  for (const match of matches) {
    const roundTies = tiesByRound.get(match.round) ?? new Map<string, KnockoutTie>();
    tiesByRound.set(match.round, roundTies);
    const key =
      match.bracketPosition === "third-place"
        ? "third-place"
        : String(match.bracketTie ?? match.id);
    const tie = roundTies.get(key) ?? {
      key,
      round: match.round,
      ...(match.bracketTie === undefined ? {} : { bracketTie: match.bracketTie }),
      ...(match.bracketPosition === undefined
        ? {}
        : { bracketPosition: match.bracketPosition }),
      matches: [],
    };
    tie.matches.push(match);
    roundTies.set(key, tie);
  }

  return [...tiesByRound.values()]
    .flatMap((roundTies) => [...roundTies.values()])
    .map((tie) => ({
      ...tie,
      matches: tie.matches.slice().sort(
        (first, second) => (first.leg ?? 1) - (second.leg ?? 1),
      ),
    }));
}

function getTeamName(
  teamId: string | null,
  teamsById: Map<string, Tournament["teams"][number]>,
): string {
  if (!teamId) return "To be decided";
  return teamsById.get(teamId)?.name ?? "Unknown team";
}

function getBracketColumn(
  round: number,
  tieIndex: number,
  tieCount: number,
  finalRound: number,
): number {
  if (round === finalRound || tieIndex < Math.ceil(tieCount / 2)) return round;
  return finalRound * 2 - round;
}

function getBracketRow(
  round: number,
  tieIndex: number,
  tieCount: number,
  finalRound: number,
  bracketRowCount: number,
): number {
  if (round === finalRound) return Math.ceil(bracketRowCount / 2);

  const rowSpacing = 2 ** round;
  const rowOffset = 2 ** (round - 1);
  const leftTieCount = Math.ceil(tieCount / 2);
  if (tieIndex < leftTieCount) return rowOffset + rowSpacing * tieIndex;

  const rightTieIndex = tieIndex - leftTieCount;
  return rowOffset + rowSpacing * rightTieIndex;
}

function KnockoutTieCard({
  tie,
  tournament,
  teamsById,
  isFinal,
}: {
  tie: KnockoutTie;
  tournament: Tournament;
  teamsById: Map<string, Tournament["teams"][number]>;
  isFinal: boolean;
}) {
  const firstLeg = tie.matches.find((match) => match.leg === 1) ?? tie.matches[0];
  const teamIds = firstLeg
    ? [firstLeg.homeTeamId, firstLeg.awayTeamId]
    : [];
  const totals = new Map(
    teamIds
      .filter((teamId): teamId is string => teamId !== null)
      .map((teamId) => [teamId, 0]),
  );
  for (const match of tie.matches) {
    if (
      match.homeTeamId === null ||
      match.awayTeamId === null ||
      match.homeScore === null ||
      match.awayScore === null
    ) {
      continue;
    }
    totals.set(match.homeTeamId, (totals.get(match.homeTeamId) ?? 0) + match.homeScore);
    totals.set(match.awayTeamId, (totals.get(match.awayTeamId) ?? 0) + match.awayScore);
  }

  const tieResult = firstLeg
    ? getKnockoutTieResult(tournament.matches, firstLeg.id)
    : undefined;
  const hasScores = totals.size > 0 && tie.matches.some(
    (match) => match.homeScore !== null && match.awayScore !== null,
  );
  const hasMultipleLegs = tie.matches.length > 1;
  const title =
    tie.bracketPosition === "third-place"
      ? "Third-place playoff"
      : isFinal
        ? "Championship final"
        : `Tie ${tie.bracketTie ?? ""}`.trim();

  return (
    <article
      className={`knockout-bracket-tie${isFinal ? " knockout-bracket-tie-final" : ""}`}
      aria-label={title}
    >
      <div className="knockout-bracket-tie-heading">
        <strong>{title}</strong>
      </div>
      {(teamIds.length === 0 ? [null, null] : teamIds).map((teamId, index) => (
          <div
            className={`knockout-bracket-team${teamId !== null && tieResult?.winnerTeamId === teamId ? " knockout-bracket-team-winner" : ""}`}
            key={`${teamId ?? "pending"}-${index}`}
          >
            <span>{getTeamName(teamId, teamsById)}</span>
            <strong>{teamId && hasScores ? totals.get(teamId) ?? 0 : "–"}</strong>
          </div>
      ))}
      {hasMultipleLegs && (
        <div className="knockout-bracket-legs" aria-label="Leg results">
          {tie.matches.map((match, index) => (
            <span
              aria-label={`Leg ${match.leg ?? index + 1}: ${match.homeScore ?? "not played"} to ${match.awayScore ?? "not played"}`}
              key={match.id}
            >
              {match.homeScore ?? "–"}–{match.awayScore ?? "–"}
            </span>
          ))}
        </div>
      )}
      {tie.matches.every(
        (match) => match.status === "played" || match.status === "walkover",
      ) &&
        !tieResult &&
        tie.matches.some((match) => match.status === "played") && (
          <p className="knockout-bracket-tie-note">Aggregate level; a decisive result is needed.</p>
        )}
    </article>
  );
}

export default function KnockoutBracketView({
  tournament,
  stageId,
}: {
  tournament: Tournament;
  stageId: string;
}) {
  const stage = tournament.stages.find(
    (candidate) => candidate.id === stageId && candidate.type === "knockout",
  );
  if (!stage) {
    return <p className="message message-error">The knockout bracket is unavailable.</p>;
  }

  const stageMatches = tournament.matches.filter((match) => match.stageId === stage.id);
  const bracketMatches = stageMatches.filter(
    (match) => match.bracketPosition !== "third-place",
  );
  if (bracketMatches.length === 0) {
    return <p className="empty-state">No knockout bracket fixtures are available.</p>;
  }

  const finalRound = Math.max(...bracketMatches.map((match) => match.round));
  const allTies = getKnockoutTies(stageMatches);
  const tiesByRound = new Map<number, KnockoutTie[]>();
  for (const tie of allTies) {
    if (tie.bracketPosition === "third-place") continue;
    const roundTies = tiesByRound.get(tie.round) ?? [];
    roundTies.push(tie);
    tiesByRound.set(tie.round, roundTies);
  }
  for (const roundTies of tiesByRound.values()) {
    roundTies.sort(
      (first, second) => (first.bracketTie ?? 0) - (second.bracketTie ?? 0),
    );
  }

  const teamsById = new Map(tournament.teams.map((team) => [team.id, team]));
  const bracketRowCount = Math.max(1, Math.ceil(stage.teamIds.length / 2) - 1);
  const rounds = Array.from({ length: finalRound }, (_, index) => index + 1);
  const bracketColumnCount = finalRound * 2 - 1;
  const thirdPlaceTie = allTies.find(
    (tie) => tie.bracketPosition === "third-place",
  );
  const finalTie = tiesByRound.get(finalRound)?.[0];
  const champion = finalTie?.matches[0]
    ? getKnockoutTieResult(tournament.matches, finalTie.matches[0].id)
    : undefined;

  return (
    <section className="knockout-bracket-panel" aria-label="Knockout bracket">
      {champion && (
        <p className="knockout-bracket-overall-champion">
          <span aria-hidden="true">🏆</span>
          <strong>Champion</strong>
          <span>{getTeamName(champion.winnerTeamId, teamsById)}</span>
        </p>
      )}
      <div className="knockout-bracket-scroll">
        <div
          className="knockout-bracket-grid"
          style={{
            gridTemplateColumns: `repeat(${bracketColumnCount}, minmax(8.5rem, 1fr))`,
            gridTemplateRows: `auto repeat(${bracketRowCount}, 5.5rem)`,
          }}
        >
          {rounds.flatMap((round) => {
            const title = getKnockoutRoundLabel(stage.teamIds.length, round, finalRound);
            if (round === finalRound) {
              return (
                <h3
                  className="knockout-bracket-round-title"
                  key={`title-${round}`}
                  style={{ gridColumn: finalRound }}
                >
                  {title}
                </h3>
              );
            }
            return [
              <h3
                className="knockout-bracket-round-title"
                key={`title-left-${round}`}
                style={{ gridColumn: round }}
              >
                {title}
              </h3>,
              <h3
                className="knockout-bracket-round-title"
                key={`title-right-${round}`}
                style={{ gridColumn: finalRound * 2 - round }}
              >
                {title}
              </h3>,
            ];
          })}
          {rounds.flatMap((round) =>
            (tiesByRound.get(round) ?? []).map((tie, index) => {
              const roundTies = tiesByRound.get(round) ?? [];
              const row = getBracketRow(
                round,
                index,
                roundTies.length,
                finalRound,
                bracketRowCount,
              );
              const column = getBracketColumn(
                round,
                index,
                roundTies.length,
                finalRound,
              );
              const sideClass =
                column < finalRound
                  ? " knockout-bracket-cell-left"
                  : column > finalRound
                    ? " knockout-bracket-cell-right"
                    : "";
              const progressionClass = [
                round === 1 ? " knockout-bracket-cell-first-round" : "",
                round === finalRound - 1
                  ? " knockout-bracket-cell-next-to-final"
                  : "",
              ].join("");
              return (
                <div
                  className={`knockout-bracket-cell${sideClass}${progressionClass}${column === finalRound ? " knockout-bracket-cell-final" : ""}`}
                  key={tie.key}
                  style={{ gridColumn: column, gridRow: row + 1 }}
                >
                  <KnockoutTieCard
                    tie={tie}
                    tournament={tournament}
                    teamsById={teamsById}
                    isFinal={round === finalRound}
                  />
                </div>
              );
            }),
          )}
        </div>
      </div>
      {thirdPlaceTie && (
        <div className="knockout-bracket-third-place">
          <KnockoutTieCard
            tie={thirdPlaceTie}
            tournament={tournament}
            teamsById={teamsById}
            isFinal={false}
          />
        </div>
      )}
    </section>
  );
}
