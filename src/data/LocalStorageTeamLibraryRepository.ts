import type { Team } from "../domain/tournament";

const STORAGE_KEY = "kickoff-hub:team-library:v1";

function isTeam(value: unknown): value is Team {
  if (typeof value !== "object" || value === null) return false;
  const team = value as Record<string, unknown>;
  return (
    typeof team.id === "string" &&
    typeof team.name === "string" &&
    (team.gamerName === undefined || typeof team.gamerName === "string") &&
    (team.platform === undefined || typeof team.platform === "string")
  );
}

export class LocalStorageTeamLibraryRepository {
  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
  ) {}

  async loadAll(): Promise<Team[]> {
    const storedValue = this.storage.getItem(STORAGE_KEY);
    if (storedValue === null) return [];

    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(storedValue);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("Saved team library data is invalid JSON.", { cause: error });
      }
      throw error;
    }

    if (!Array.isArray(parsedValue) || !parsedValue.every(isTeam)) {
      throw new Error("Saved team library data is invalid.");
    }
    return parsedValue;
  }

  async saveAll(teams: readonly Team[]): Promise<void> {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(teams));
  }
}
