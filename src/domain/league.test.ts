import { describe, expect, it } from "vitest";
import {
  calculateLeagueStandings,
  generateRoundRobinFixtures,
} from "./league";
import type { Match, Team, Tiebreaker } from "./tournament";

function createTeams(count: number): Team[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `team-${index + 1}`,
    name: `Team ${index + 1}`,
  }));
}

function pairKey(first: string | null, second: string | null): string {
  return [first, second].sort().join(":");
}

function playedMatch(
  id: string,
  homeTeamId: string,
  awayTeamId: string,
  homeScore: number,
  awayScore: number,
): Match {
  return {
    id,
    stageId: "league",
    round: 1,
    homeTeamId,
    awayTeamId,
    status: "played",
    homeScore,
    awayScore,
  };
}

describe("generateRoundRobinFixtures", () => {
  it("schedules each pairing once across rounds for an even team count", () => {
    const { matches, byes } = generateRoundRobinFixtures({
      stageId: "league",
      teamIds: ["a", "b", "c", "d"],
      legs: 1,
    });

    expect(matches).toHaveLength(6);
    expect(byes).toHaveLength(0);
    expect(new Set(matches.map((match) => pairKey(match.homeTeamId, match.awayTeamId))).size).toBe(6);
    expect([...new Set(matches.map((match) => match.round))]).toHaveLength(3);

    for (const round of [1, 2, 3]) {
      const teamsInRound = matches
        .filter((match) => match.round === round)
        .flatMap((match) => [match.homeTeamId, match.awayTeamId]);
      expect(teamsInRound).toHaveLength(4);
      expect(new Set(teamsInRound).size).toBe(4);
    }
  });

  it("gives one different team a bye each round for an odd team count", () => {
    const { matches, byes } = generateRoundRobinFixtures({
      stageId: "league",
      teamIds: ["a", "b", "c"],
      legs: 1,
    });

    expect(matches).toHaveLength(3);
    expect(byes).toHaveLength(3);
    expect(byes.map((bye) => bye.round)).toEqual([1, 2, 3]);
    expect(new Set(byes.map((bye) => bye.teamId)).size).toBe(3);

    for (const round of [1, 2, 3]) {
      expect(matches.filter((match) => match.round === round)).toHaveLength(1);
      expect(byes.filter((bye) => bye.round === round)).toHaveLength(1);
    }
  });

  it("repeats all pairings with home and away swapped for double legs", () => {
    const { matches, byes } = generateRoundRobinFixtures({
      stageId: "league",
      teamIds: ["a", "b", "c"],
      legs: 2,
    });
    const firstLeg = matches.filter((match) => match.leg === 1);
    const secondLeg = matches.filter((match) => match.leg === 2);

    expect(matches).toHaveLength(6);
    expect(firstLeg).toHaveLength(3);
    expect(secondLeg).toHaveLength(3);
    expect(byes).toHaveLength(6);
    expect(secondLeg.map((match) => [match.homeTeamId, match.awayTeamId])).toEqual(
      firstLeg.map((match) => [match.awayTeamId, match.homeTeamId]),
    );
    expect(secondLeg.map((match) => match.round)).toEqual([4, 5, 6]);
  });

  it("rejects team counts outside the supported tournament range", () => {
    expect(() =>
      generateRoundRobinFixtures({ stageId: "league", teamIds: ["a", "b"], legs: 1 }),
    ).toThrow("between 3 and 64");
    expect(() =>
      generateRoundRobinFixtures({
        stageId: "league",
        teamIds: Array.from({ length: 65 }, (_, index) => `team-${index}`),
        legs: 1,
      }),
    ).toThrow("between 3 and 64");
  });
});

describe("calculateLeagueStandings", () => {
  const teams = createTeams(3);
  const results = [
    playedMatch("ab", "team-1", "team-2", 11, 9),
    playedMatch("bc", "team-2", "team-3", 1, 0),
    playedMatch("ca", "team-3", "team-1", 2, 0),
  ];

  it("orders tied teams by the configured tiebreaker sequence", () => {
    const goalDifferenceFirst: Tiebreaker[] = [
      "goalDifference",
      "goalsScored",
      "headToHead",
    ];
    const goalsScoredFirst: Tiebreaker[] = [
      "goalsScored",
      "goalDifference",
      "headToHead",
    ];

    expect(
      calculateLeagueStandings(
        teams,
        results,
        { win: 3, draw: 1, loss: 0 },
        goalDifferenceFirst,
      ).map((standing) => standing.teamId),
    ).toEqual(["team-3", "team-1", "team-2"]);

    expect(
      calculateLeagueStandings(
        teams,
        results,
        { win: 3, draw: 1, loss: 0 },
        goalsScoredFirst,
      ).map((standing) => standing.teamId),
    ).toEqual(["team-1", "team-2", "team-3"]);
  });

  it("derives totals from completed matches and excludes scheduled matches", () => {
    const scheduled: Match = {
      id: "scheduled",
      stageId: "league",
      round: 2,
      homeTeamId: "team-1",
      awayTeamId: "team-2",
      status: "scheduled",
      homeScore: null,
      awayScore: null,
    };
    const standings = calculateLeagueStandings(
      teams,
      [...results, scheduled],
      { win: 3, draw: 1, loss: 0 },
      ["goalDifference", "goalsScored", "headToHead"],
    );

    expect(standings[0]).toMatchObject({
      teamId: "team-3",
      played: 2,
      wins: 1,
      draws: 0,
      losses: 1,
      goalsFor: 2,
      goalsAgainst: 1,
      goalDifference: 1,
      points: 3,
    });
  });

  it("uses head-to-head points when prior tiebreakers are level", () => {
    const matches = [
      playedMatch("a-b", "team-1", "team-2", 1, 0),
      playedMatch("b-c", "team-2", "team-3", 1, 0),
    ];
    const standings = calculateLeagueStandings(
      teams,
      matches,
      { win: 3, draw: 1, loss: 0 },
      ["headToHead"],
    );

    expect(standings.map((standing) => standing.teamId)).toEqual([
      "team-1",
      "team-2",
      "team-3",
    ]);
  });
});
