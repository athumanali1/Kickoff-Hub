import { describe, expect, it } from "vitest";
import { isDuplicateTeamName, selectUniqueTeamNames } from "./teams";
import type { Team } from "./tournament";

const teams: Team[] = [
  { id: "team-1", name: "Northside FC" },
  { id: "team-2", name: "Harbor United" },
];

describe("team name handling", () => {
  it("detects duplicates without regard to surrounding spaces or case", () => {
    expect(isDuplicateTeamName(teams, " northside fc ")).toBe(true);
    expect(isDuplicateTeamName(teams, "Northside FC", "team-1")).toBe(false);
    expect(isDuplicateTeamName(teams, "City Rovers")).toBe(false);
  });

  it("keeps unique names in a bulk paste and skips blanks and duplicates", () => {
    expect(
      selectUniqueTeamNames(teams, [
        "Northside FC",
        "  City Rovers ",
        "",
        "city rovers",
        "East Town",
      ]),
    ).toEqual({
      names: ["City Rovers", "East Town"],
      duplicateCount: 2,
    });
  });
});
