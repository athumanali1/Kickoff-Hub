import type { Tournament } from "../domain/tournament";

export interface TournamentRepository {
  loadAll(): Promise<Tournament[]>;
  save(tournament: Tournament): Promise<void>;
  delete(id: string): Promise<void>;
}
