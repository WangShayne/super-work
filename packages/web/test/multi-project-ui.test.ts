import { describe, expect, test } from "bun:test";
import { en } from "../src/locales/en.ts";
import { zh } from "../src/locales/zh.ts";
import { ALL_PROJECTS_ID, computeRepoLiveStats } from "../src/utils/multiProject.ts";
import type { InboxItem, RepoConfig, Ticket } from "../src/types.ts";

describe("v1.8.5 Web Multi-Project & i18n Parity", () => {
  test("zh and en locale dictionaries maintain 100% key parity", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(zhKeys);
    expect(ALL_PROJECTS_ID).toBe("__all__");
  });

  test("computeRepoLiveStats aggregates per-repo and cross-project counts", () => {
    const repos = [
      { id: "repo_a", name: "super-work" },
      { id: "repo_b", name: "vue-signature" },
    ] as RepoConfig[];
    const tickets = [
      { id: "t1", repoId: "repo_a", status: "implementing" },
      { id: "t2", repoId: "repo_a", status: "delivered" },
      { id: "t3", repoId: "repo_b", status: "reviewing" },
    ] as Ticket[];
    const inbox = [
      { id: "i1", repoId: "repo_b", status: "pending" },
      { id: "i2", repoId: "repo_a", status: "approved" },
    ] as InboxItem[];

    const stats = computeRepoLiveStats(repos, tickets, inbox);
    expect(stats.totals).toEqual({
      workingCount: 2,
      pendingInboxCount: 1,
      totalTickets: 3,
    });
    expect(stats.byRepo.get("repo_a")).toEqual({
      workingCount: 1,
      pendingInboxCount: 0,
      totalTickets: 2,
    });
    expect(stats.byRepo.get("repo_b")).toEqual({
      workingCount: 1,
      pendingInboxCount: 1,
      totalTickets: 1,
    });
  });
});
