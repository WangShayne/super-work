import { useEffect, useRef, useState } from "react";
import { getAuthToken, hasPendingPairCodeInUrl } from "../api.ts";
import type { LiveEventLogEntry } from "../types.ts";
import { appendBoundedTicketEvent, parseKernelLiveEvent } from "../utils/liveStream.ts";

const REFRESH_EVENTS = [
  "repo_updated",
  "repo_deleted",
  "playbook_updated",
  "routine_updated",
  "routine_run_updated",
  "casebook_updated",
  "epic_replanned",
  "preview_updated",
  "checkpoint_created",
  "ticket_created",
  "ticket_updated",
  "stage_started",
  "stage_completed",
  "thread_routed",
  "watchdog_signal",
  "watchdog_decision",
  "inbox_created",
  "inbox_resolved",
  "outbox_queued",
  "outbox_sent",
  "outbox_failed",
  "worktrees_gc",
  "verification_completed",
  "review_comment_updated",
  "eval_run_updated",
  "campaign_updated",
  "milestone_updated",
  "merge_train_updated",
  "lifecycle_hook_executed",
  "self_reload_updated",
];

const REFRESH_DEBOUNCE_MS = 100;
const WORKER_REVISION_THROTTLE_MS = 2000;

/** Subscribes to the Kernel SSE bus; coalesces domain events into one debounced `onRefresh`. */
export function useKernelEvents(onRefresh: () => void): {
  sseConnected: boolean;
  liveEvents: LiveEventLogEntry[];
  /** Monotonically increasing revision counter that never freezes when liveEvents hits its cap. */
  eventRevision: number;
} {
  const [sseConnected, setSseConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LiveEventLogEntry[]>([]);
  const [eventRevision, setEventRevision] = useState(0);
  const [authToken, setAuthTokenState] = useState(() => getAuthToken() ?? "");
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    const syncAuth = () => setAuthTokenState(getAuthToken() ?? "");
    window.addEventListener("super-work:auth-changed", syncAuth);
    return () => window.removeEventListener("super-work:auth-changed", syncAuth);
  }, []);

  useEffect(() => {
    if (!authToken && hasPendingPairCodeInUrl()) {
      setSseConnected(false);
      return;
    }
    const es = new EventSource(
      authToken ? `/api/events?token=${encodeURIComponent(authToken)}` : "/api/events",
    );
    let openedOnce = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastWorkerBumpAt = 0;

    const scheduleRefresh = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        refreshRef.current();
      }, REFRESH_DEBOUNCE_MS);
    };

    es.onopen = () => {
      setSseConnected(true);
      // Reconcile immediately on reconnect (e.g. after daemon hot-reload or transient network blip)
      // as well as closing the mount-to-open gap.
      if (openedOnce) {
        setEventRevision((r) => r + 1);
      }
      openedOnce = true;
      scheduleRefresh();
    };
    es.onerror = () => setSseConnected(false);

    const handle = (name: string, e: MessageEvent, refresh: boolean) => {
      try {
        const parsed: unknown = JSON.parse(e.data);
        const entry = parseKernelLiveEvent(name, parsed);
        if (entry?.ticketId) {
          const full: LiveEventLogEntry = {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            ...entry,
          };
          setLiveEvents((prev) => appendBoundedTicketEvent(prev, full));
        }
      } catch {
        // Ignore malformed frames
      }
      if (refresh) {
        setEventRevision((r) => r + 1);
        scheduleRefresh();
      } else {
        const now = Date.now();
        if (now - lastWorkerBumpAt >= WORKER_REVISION_THROTTLE_MS) {
          lastWorkerBumpAt = now;
          setEventRevision((r) => r + 1);
        }
      }
    };

    for (const name of REFRESH_EVENTS) {
      es.addEventListener(name, (e: MessageEvent) => handle(name, e, true));
    }
    es.addEventListener("worker_event", (e: MessageEvent) => handle("worker_event", e, false));

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setEventRevision((r) => r + 1);
        scheduleRefresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      es.close();
    };
  }, [authToken]);

  return { sseConnected, liveEvents, eventRevision };
}
