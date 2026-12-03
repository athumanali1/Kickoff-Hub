export type TournamentFormat =
  | "league"
  | "knockout"
  | "league-knockout"
  | "groups-knockout";

export type TournamentStatus = "setup" | "running" | "finished";
export type StageType = "league" | "group" | "knockout";
export type MatchStatus = "scheduled" | "played" | "postponed" | "walkover";
export type Tiebreaker = "goalDifference" | "goalsScored" | "headToHead";
export type RoundDeadlineHours = 3 | 6 | 12 | 24;

export const MAX_BRACKET_TEAMS = 16;

export interface Team {
  id: string;
  name: string;
  gamerName?: string;
  platform?: string;
  playerUsername?: string;
  playerAvatarUrl?: string;
}

export interface Score {
  home: number;
  away: number;
}

export interface Match {
  id: string;
  stageId: string;
  round: number;
  homeTeamId: string | null;
  awayTeamId: string | null;
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  roundStartedAt?: string;
  extraTime?: Score;
  penalties?: Score;
  leg?: 1 | 2;
  bracketTie?: number;
  bracketPosition?: "third-place";
}

export interface Stage {
  id: string;
  type: StageType;
  groupName?: string;
  teamIds: string[];
}

export interface TournamentSettings {
  roundDeadlineHours?: RoundDeadlineHours;
  leagueLegs: 1 | 2;
  points: {
    win: number;
    draw: number;
    loss: number;
  };
  tiebreakers: Tiebreaker[];
  groups?: {
    count: number;
    teamsPerGroup?: number;
    split: "random" | "manual";
    assignments?: Record<string, number>;
  };
  qualification?: {
    mode: "overall" | "per-group";
    count: number;
  };
  knockout?: {
    legs: 1 | 2;
    drawResolution: "extra-time" | "penalties" | "extra-time-then-penalties";
    draw: "seeded" | "random";
  };
}

export interface Tournament {
  id: string;
  name: string;
  format: TournamentFormat;
  settings: TournamentSettings;
  status: TournamentStatus;
  fixturesLocked?: boolean;
  teams: Team[];
  stages: Stage[];
  matches: Match[];
}
