import { useMemo, useState } from "react";
import type { LeagueStanding } from "../domain/league";
import type { Team } from "../domain/tournament";
import TeamIdentity from "./TeamIdentity";

export function TeamFilter({
  teams,
  value,
  onChange,
  id,
}: {
  teams: Team[];
  value: string;
  onChange: (teamId: string) => void;
  id: string;
}) {
  return (
    <label className="team-filter" htmlFor={id}>
      <span>Filter team</span>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All teams</option>
        {teams.map((team) => (
          <option value={team.id} key={team.id}>
            {team.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RoundFilter({
  rounds,
  value,
  onChange,
  id,
}: {
  rounds: number[];
  value: string;
  onChange: (round: string) => void;
  id: string;
}) {
  if (rounds.length < 2) return null;
  return (
    <label className="team-filter" htmlFor={id}>
      <span>Filter round</span>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">All rounds</option>
        {rounds.map((round) => (
          <option value={round} key={round}>
            Round {round}
          </option>
        ))}
      </select>
    </label>
  );
}

export type MatchStatusFilterValue = "all" | "upcoming" | "completed";

export function MatchStatusFilter({
  value,
  onChange,
  id,
}: {
  value: MatchStatusFilterValue;
  onChange: (status: MatchStatusFilterValue) => void;
  id: string;
}) {
  return (
    <label className="team-filter" htmlFor={id}>
      <span>Filter status</span>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const status = event.target.value;
          if (status === "all" || status === "upcoming" || status === "completed") {
            onChange(status);
          }
        }}
      >
        <option value="all">All statuses</option>
        <option value="upcoming">Upcoming</option>
        <option value="completed">Completed</option>
      </select>
    </label>
  );
}

export function StandingsTable({
  standings,
  label,
  teams,
  teamIdFilter,
}: {
  standings: LeagueStanding[];
  label: string;
  teams: Team[];
  teamIdFilter?: string;
}) {
  const teamsById = new Map(teams.map((team) => [team.id, team]));
  const visibleStandings = teamIdFilter
    ? standings.filter((standing) => standing.teamId === teamIdFilter)
    : standings;
  return (
    <div className="standings-table" role="table" aria-label={`${label} standings`}>
      <div className="standings-row standings-header" role="row">
        <span role="columnheader">Team</span>
        <span role="columnheader">P</span>
        <span role="columnheader">W</span>
        <span role="columnheader">D</span>
        <span role="columnheader">L</span>
        <span role="columnheader">GF</span>
        <span role="columnheader">GA</span>
        <span role="columnheader">GD</span>
        <span role="columnheader">Pts</span>
      </div>
      {visibleStandings.map((standing) => (
        <div className="standings-row" role="row" key={standing.teamId}>
          <strong role="cell">
            <span className="standings-position">
              {standings.findIndex((entry) => entry.teamId === standing.teamId) + 1}
            </span>
            <TeamIdentity
              team={teamsById.get(standing.teamId)}
              name={standing.teamName}
            />
          </strong>
          <span role="cell">{standing.played}</span>
          <span role="cell">{standing.wins}</span>
          <span role="cell">{standing.draws}</span>
          <span role="cell">{standing.losses}</span>
          <span role="cell">{standing.goalsFor}</span>
          <span role="cell">{standing.goalsAgainst}</span>
          <span role="cell">{standing.goalDifference}</span>
          <strong role="cell">{standing.points}</strong>
        </div>
      ))}
    </div>
  );
}

export type TeamStats = LeagueStanding & { winRate: number };

export function TeamStatsTable({
  stats,
  teams,
}: {
  stats: TeamStats[];
  teams: Team[];
}) {
  type SortKey =
    | "teamName"
    | "played"
    | "wins"
    | "draws"
    | "losses"
    | "goalsFor"
    | "goalsAgainst"
    | "goalDifference"
    | "winRate"
    | "points";
  const columns: { key: SortKey; label: string }[] = [
    { key: "teamName", label: "Team" },
    { key: "played", label: "Played" },
    { key: "wins", label: "Wins" },
    { key: "draws", label: "Draws" },
    { key: "losses", label: "Losses" },
    { key: "goalsFor", label: "Goals scored" },
    { key: "goalsAgainst", label: "Goals conceded" },
    { key: "goalDifference", label: "Goal difference" },
    { key: "winRate", label: "Win rate" },
    { key: "points", label: "Points" },
  ];
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDirection, setSortDirection] = useState<"ascending" | "descending">(
    "descending",
  );
  const sortedStandings = useMemo(() => {
    if (!sortKey) return stats;
    const direction = sortDirection === "ascending" ? 1 : -1;
    return stats
      .map((standing, originalIndex) => ({ standing, originalIndex }))
      .sort((first, second) => {
        const comparison =
          sortKey === "teamName"
            ? first.standing.teamName.localeCompare(second.standing.teamName)
            : first.standing[sortKey] - second.standing[sortKey];
        return comparison === 0
          ? first.originalIndex - second.originalIndex
          : comparison * direction;
      })
      .map(({ standing }) => standing);
  }, [sortDirection, sortKey, stats]);
  const teamsById = new Map(teams.map((team) => [team.id, team]));

  return (
    <div className="standings-table stats-table" role="table" aria-label="Tournament stats">
      <div className="standings-row standings-header stats-row" role="row">
        {columns.map(({ key, label }) => (
          <span
            role="columnheader"
            aria-sort={sortKey === key ? sortDirection : "none"}
            key={key}
          >
            <button
              className="stats-sort"
              type="button"
              aria-label={`Sort by ${label}`}
              aria-pressed={sortKey === key}
              onClick={() => {
                if (sortKey === key) {
                  setSortDirection((current) =>
                    current === "ascending" ? "descending" : "ascending",
                  );
                } else {
                  setSortKey(key);
                  setSortDirection(key === "teamName" ? "ascending" : "descending");
                }
              }}
            >
              {label}
              <span aria-hidden="true">
                {sortKey === key ? (sortDirection === "ascending" ? " ↑" : " ↓") : ""}
              </span>
            </button>
          </span>
        ))}
      </div>
      {sortedStandings.map((standing) => (
        <div className="standings-row stats-row" role="row" key={standing.teamId}>
          <strong role="cell">
            <TeamIdentity
              team={teamsById.get(standing.teamId)}
              name={standing.teamName}
            />
          </strong>
          <span role="cell">{standing.played}</span>
          <span role="cell">{standing.wins}</span>
          <span role="cell">{standing.draws}</span>
          <span role="cell">{standing.losses}</span>
          <span role="cell">{standing.goalsFor}</span>
          <span role="cell">{standing.goalsAgainst}</span>
          <span role="cell">{standing.goalDifference}</span>
          <span role="cell">{standing.winRate.toFixed(1)}%</span>
          <strong role="cell">{standing.points}</strong>
        </div>
      ))}
    </div>
  );
}
