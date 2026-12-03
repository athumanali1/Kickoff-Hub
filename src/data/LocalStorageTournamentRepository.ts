import type { Tournament } from "../domain/tournament";
import type { TournamentRepository } from "./TournamentRepository";

const STORAGE_KEY = "kickoff-hub:tournaments:v1";

export class LocalStorageTournamentRepository implements TournamentRepository {
  constructor(private readonly storage: Storage = window.localStorage) {}

  async loadAll(): Promise<Tournament[]> {
    const storedValue = this.storage.getItem(STORAGE_KEY);
    if (storedValue === null) {
      return [];
    }

    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(storedValue);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("Saved tournament data is invalid JSON.", { cause: error });
      }
      throw error;
    }

    if (!Array.isArray(parsedValue)) {
      throw new Error("Saved tournament data must be a list.");
    }

    return parsedValue as Tournament[];
  }

  async save(tournament: Tournament): Promise<void> {
    const tournaments = await this.loadAll();
    const existingIndex = tournaments.findIndex(({ id }) => id === tournament.id);

    if (existingIndex === -1) {
      tournaments.push(tournament);
    } else {
      tournaments[existingIndex] = tournament;
    }

    this.storage.setItem(STORAGE_KEY, JSON.stringify(tournaments));
  }

  async delete(id: string): Promise<void> {
    const tournaments = await this.loadAll();
    const remainingTournaments = tournaments.filter((tournament) => tournament.id !== id);
    this.storage.setItem(STORAGE_KEY, JSON.stringify(remainingTournaments));
  }

  clear(): void {
    this.storage.removeItem(STORAGE_KEY);
  }
}
