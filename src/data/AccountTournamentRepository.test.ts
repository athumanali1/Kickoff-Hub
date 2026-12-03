import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tournament } from "../domain/tournament";
import { AccountTournamentRepository } from "./AccountTournamentRepository";
import { LocalStorageTournamentRepository } from "./LocalStorageTournamentRepository";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, String(value));
  }
}

function makeTournament(id: string, name: string): Tournament {
  return {
    id,
    name,
    format: "league",
    status: "setup",
    teams: [],
    stages: [],
    matches: [],
    settings: {
      leagueLegs: 1,
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["goalDifference", "goalsScored"],
    },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AccountTournamentRepository", () => {
  it("does not import browser-wide local tournaments into the signed-in account", async () => {
    const storage = new MemoryStorage();
    const localRepository = new LocalStorageTournamentRepository(storage);
    const localTournament = makeTournament("local-1", "Local Cup");
    const accountTournament = makeTournament("account-1", "Account Cup");
    await localRepository.save(localTournament);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/tournaments" && !init?.method) {
          return jsonResponse({ tournaments: [accountTournament] });
        }
        return jsonResponse({ error: "Unexpected request." }, 400);
      }),
    );

    const repository = new AccountTournamentRepository();
    const loadedTournaments = await repository.loadAll();

    expect(loadedTournaments).toEqual([accountTournament]);
    expect(await localRepository.loadAll()).toEqual([localTournament]);
  });

  it("keeps browser-wide local tournaments untouched when account loading fails", async () => {
    const localRepository = new LocalStorageTournamentRepository(new MemoryStorage());
    const localTournament = makeTournament("local-1", "Local Cup");
    await localRepository.save(localTournament);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "Cloud storage is unavailable." }, 503)),
    );

    const repository = new AccountTournamentRepository();
    await expect(repository.loadAll()).rejects.toThrow("Cloud storage is unavailable.");
    expect(await localRepository.loadAll()).toEqual([localTournament]);
  });
});
