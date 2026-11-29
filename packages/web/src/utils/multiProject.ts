import type { InboxItem, RepoConfig, Ticket } from "../types.ts";
import { humanTicketPhase } from "./superAgent.ts";

export const ALL_PROJECTS_ID = "__all__";
const STORAGE_KEY = "super-work:selectedRepoId";
const TARGET_STORAGE_KEY = "super-work:targetRepoId";

export interface RepoLiveStats {
  workingCount: number;
  pendingInboxCount: number;
  totalTickets: number;
}

export function readInitialRepoSelection(): { selectedRepoId: string; targetRepoId: string } {
  if (typeof window === "undefined") {
    return { selectedRepoId: "", targetRepoId: "" };
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("repo")?.trim() ?? "";
    const fromStorage = window.localStorage.getItem(STORAGE_KEY)?.trim() ?? "";
    const targetFromStorage = window.localStorage.getItem(TARGET_STORAGE_KEY)?.trim() ?? "";
    const selectedRepoId = fromQuery || fromStorage;
    const targetRepoId =
      selectedRepoId && selectedRepoId !== ALL_PROJECTS_ID ? selectedRepoId : targetFromStorage;
    return { selectedRepoId, targetRepoId };
  } catch {
    return { selectedRepoId: "", targetRepoId: "" };
  }
}

export function persistRepoSelection(selectedRepoId: string, targetRepoId?: string): void {
  if (typeof window === "undefined") return;
  try {
    if (selectedRepoId) {
      window.localStorage.setItem(STORAGE_KEY, selectedRepoId);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
    if (targetRepoId && targetRepoId !== ALL_PROJECTS_ID) {
      window.localStorage.setItem(TARGET_STORAGE_KEY, targetRepoId);
    }
    const url = new URL(window.location.href);
    if (selectedRepoId) {
      url.searchParams.set("repo", selectedRepoId);
    } else {
      url.searchParams.delete("repo");
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore storage/history restrictions in headless environments
  }
}

export function computeRepoLiveStats(
  repos: readonly RepoConfig[],
  allTickets: readonly Ticket[],
  allInboxItems: readonly InboxItem[],
): {
  byRepo: Map<string, RepoLiveStats>;
  totals: RepoLiveStats;
} {
  const byRepo = new Map<string, RepoLiveStats>();
  for (const r of repos) {
    byRepo.set(r.id, { workingCount: 0, pendingInboxCount: 0, totalTickets: 0 });
  }

  const ticketsById = new Map(allTickets.map((t) => [t.id, t]));
  const resolveTicketRepoId = (t: Ticket): string =>
    t.repoId || (t.parentTicketId ? ticketsById.get(t.parentTicketId)?.repoId ?? "" : "");

  let totalWorking = 0;
  for (const t of allTickets) {
    const rid = resolveTicketRepoId(t);
    const working = humanTicketPhase(t.status) === "working";
    if (working) totalWorking += 1;
    const rec = byRepo.get(rid);
    if (rec) {
      rec.totalTickets += 1;
      if (working) rec.workingCount += 1;
    }
  }

  let totalPending = 0;
  for (const item of allInboxItems) {
    if (item.status !== "pending") continue;
    totalPending += 1;
    const rec = byRepo.get(item.repoId);
    if (rec) {
      rec.pendingInboxCount += 1;
    }
  }

  return {
    byRepo,
    totals: {
      workingCount: totalWorking,
      pendingInboxCount: totalPending,
      totalTickets: allTickets.length,
    },
  };
}
