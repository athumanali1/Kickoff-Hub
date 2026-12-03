import type { Match, Team, Tiebreaker } from "./tournament";

export interface LeagueFixtureOptions {
  stageId: string;
  teamIds: readonly string[];
  legs: 1 | 2;
}

export interface LeagueBye {
  stageId: string;
  round: number;
  teamId: string;
  leg: 1 | 2;
}

export interface LeagueSchedule {
  matches: Match[];
  byes: LeagueBye[];
}

export interface LeaguePoints {
  win: number;
  draw: number;
  loss: number;
}

export interface LeagueStanding {
  teamId: string;
  teamName: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  points: number;
}

interface StandingAccumulator extends LeagueStanding {}

type TiebreakerMetric = (standing: LeagueStanding) => number;

function validateTeamIds(teamIds: readonly string[]): void {
  if (teamIds.length < 3 || teamIds.length > 64) {
    throw new RangeError("League fixtures require between 3 and 64 teams.");
  }

  if (teamIds.some((teamId) => teamId.trim().length === 0)) {
    throw new Error("Team IDs must not be empty.");
  }

  if (new Set(teamIds).size !== teamIds.length) {
    throw new Error("Team IDs must be unique.");
  }
}

function generateSingleLeg(
  stageId: string,
  teamIds: readonly string[],
  leg: 1 | 2,
  roundOffset: number,
): LeagueSchedule {
  const rotation: Array<string | null> = [...teamIds];
  if (rotation.length % 2 !== 0) rotation.push(null);

  const matches: Match[] = [];
  const byes: LeagueBye[] = [];
  const roundCount = rotation.length - 1;
  let matchNumber = 0;

  for (let roundIndex = 0; roundIndex < roundCount; roundIndex += 1) {
    const round = roundOffset + roundIndex + 1;

    for (let pairIndex = 0; pairIndex < rotation.length / 2; pairIndex += 1) {
      const first = rotation[pairIndex];
      const second = rotation[rotation.length - pairIndex - 1];

      if (first === null || second === null) {
        const teamId = first ?? second;
        if (teamId !== null) byes.push({ stageId, round, teamId, leg });
        continue;
      }

      const homeTeamId =
        (roundIndex + pairIndex) % 2 === 0 ? first : second;
      const awayTeamId = homeTeamId === first ? second : first;
      matchNumber += 1;
      matches.push({
        id: `${stageId}-league-leg${leg}-match${matchNumber}`,
        stageId,
        round,
        homeTeamId,
        awayTeamId,
        status: "scheduled",
        homeScore: null,
        awayScore: null,
        leg,
      });
    }

    const last = rotation.pop();
    if (last !== undefined) rotation.splice(1, 0, last);
  }

  return { matches, byes };
}

export function generateRoundRobinFixtures({
  stageId,
  teamIds,
  legs,
}: LeagueFixtureOptions): LeagueSchedule {
  if (!stageId.trim()) throw new Error("Stage ID must not be empty.");
  if (legs !== 1 && legs !== 2) throw new RangeError("League legs must be 1 or 2.");
  validateTeamIds(teamIds);

  const firstLeg = generateSingleLeg(stageId, teamIds, 1, 0);
  if (legs === 1) return firstLeg;

  const roundCount = teamIds.length % 2 === 0 ? teamIds.length - 1 : teamIds.length;
  const secondLeg = generateSingleLeg(stageId, teamIds, 2, roundCount);
  const reverseMatches = secondLeg.matches.map((match, index) => {
    const firstLegMatch = firstLeg.matches[index];
    if (!firstLegMatch) return match;

    return {
      ...match,
      homeTeamId: firstLegMatch.awayTeamId,
      awayTeamId: firstLegMatch.homeTeamId,
    };
  });

  return {
    matches: [...firstLeg.matches, ...reverseMatches],
    byes: [...firstLeg.byes, ...secondLeg.byes],
  };
}

function createStanding(team: Team): StandingAccumulator {
  return {
    teamId: team.id,
    teamName: team.name,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    goalDifference: 0,
    points: 0,
  };
}

function validatePoints(points: LeaguePoints): void {
  if (![points.win, points.draw, points.loss].every(Number.isFinite)) {
    throw new Error("League points must be finite numbers.");
  }
}

function validatePlayedMatch(
  match: Match,
  standings: Map<string, StandingAccumulator>,
): asserts match is Match & {
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number;
  awayScore: number;
} {
  if (
    match.homeTeamId === null ||
    match.awayTeamId === null ||
    match.homeTeamId === match.awayTeamId ||
    !standings.has(match.homeTeamId) ||
    !standings.has(match.awayTeamId)
  ) {
    throw new Error(`Played match "${match.id}" has invalid teams.`);
  }

  for (const score of [match.homeScore, match.awayScore]) {
    if (score === null || !Number.isInteger(score) || score < 0) {
      throw new Error(`Played match "${match.id}" must have non-negative integer scores.`);
    }
  }
}

function calculateHeadToHeadPoints(
  teamIds: ReadonlySet<string>,
  matches: readonly Match[],
  points: LeaguePoints,
): Map<string, number> {
  const headToHead = new Map<string, number>();
  for (const teamId of teamIds) headToHead.set(teamId, 0);

  for (const match of matches) {
    if (
      (match.status !== "played" && match.status !== "walkover") ||
      match.homeTeamId === null ||
      match.awayTeamId === null ||
      !teamIds.has(match.homeTeamId) ||
      !teamIds.has(match.awayTeamId) ||
      match.homeScore === null ||
      match.awayScore === null
    ) {
      continue;
    }

    if (match.homeScore > match.awayScore) {
      headToHead.set(
        match.homeTeamId,
        (headToHead.get(match.homeTeamId) ?? 0) + points.win,
      );
      headToHead.set(
        match.awayTeamId,
        (headToHead.get(match.awayTeamId) ?? 0) + points.loss,
      );
    } else if (match.homeScore < match.awayScore) {
      headToHead.set(
        match.homeTeamId,
        (headToHead.get(match.homeTeamId) ?? 0) + points.loss,
      );
      headToHead.set(
        match.awayTeamId,
        (headToHead.get(match.awayTeamId) ?? 0) + points.win,
      );
    } else {
      headToHead.set(
        match.homeTeamId,
        (headToHead.get(match.homeTeamId) ?? 0) + points.draw,
      );
      headToHead.set(
        match.awayTeamId,
        (headToHead.get(match.awayTeamId) ?? 0) + points.draw,
      );
    }
  }

  return headToHead;
}

function splitByMetric(
  group: LeagueStanding[],
  metric: TiebreakerMetric,
): LeagueStanding[][] {
  const sorted = [...group].sort((a, b) => metric(b) - metric(a));
  const result: LeagueStanding[][] = [];

  for (const standing of sorted) {
    const lastGroup = result[result.length - 1];
    if (lastGroup && metric(lastGroup[0]) === metric(standing)) {
      lastGroup.push(standing);
    } else {
      result.push([standing]);
    }
  }

  return result;
}

export function calculateLeagueStandings(
  teams: readonly Team[],
  matches: readonly Match[],
  points: LeaguePoints,
  tiebreakers: readonly Tiebreaker[],
): LeagueStanding[] {
  validatePoints(points);

  const standings = new Map<string, StandingAccumulator>();
  for (const team of teams) {
    if (team.id.trim().length === 0 || standings.has(team.id)) {
      throw new Error("Standings require teams with unique, non-empty IDs.");
    }
    standings.set(team.id, createStanding(team));
  }

  for (const match of matches) {
    if (match.status !== "played" && match.status !== "walkover") continue;
    validatePlayedMatch(match, standings);

    const home = standings.get(match.homeTeamId);
    const away = standings.get(match.awayTeamId);
    if (!home || !away) continue;

    home.played += 1;
    away.played += 1;
    home.goalsFor += match.homeScore;
    home.goalsAgainst += match.awayScore;
    away.goalsFor += match.awayScore;
    away.goalsAgainst += match.homeScore;

    if (match.homeScore > match.awayScore) {
      home.wins += 1;
      away.losses += 1;
      home.points += points.win;
      away.points += points.loss;
    } else if (match.homeScore < match.awayScore) {
      away.wins += 1;
      home.losses += 1;
      away.points += points.win;
      home.points += points.loss;
    } else {
      home.draws += 1;
      away.draws += 1;
      home.points += points.draw;
      away.points += points.draw;
    }
  }

  const allStandings = [...standings.values()].map((standing) => ({
    ...standing,
    goalDifference: standing.goalsFor - standing.goalsAgainst,
  }));
  let pointGroups = splitByMetric(allStandings, (standing) => standing.points);

  for (const tiebreaker of tiebreakers) {
    pointGroups = pointGroups.flatMap((group) => {
      if (group.length < 2) return [group];

      if (tiebreaker === "goalDifference") {
        return splitByMetric(group, (standing) => standing.goalDifference);
      }
      if (tiebreaker === "goalsScored") {
        return splitByMetric(group, (standing) => standing.goalsFor);
      }

      const headToHeadPoints = calculateHeadToHeadPoints(
        new Set(group.map((standing) => standing.teamId)),
        matches,
        points,
      );
      return splitByMetric(
        group,
        (standing) => headToHeadPoints.get(standing.teamId) ?? 0,
      );
    });
  }

  return pointGroups.flat();
}
