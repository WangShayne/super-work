import corePkg from "../package.json";

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolHost {
  getHealth(): Promise<unknown>;
  listRepos(): Promise<unknown[]>;
  clarifySpec(args: Record<string, unknown>): Promise<unknown>;
  dispatchTicket(args: Record<string, unknown>): Promise<unknown>;
  dispatchEpic(args: Record<string, unknown>): Promise<unknown>;
  listTickets(args: Record<string, unknown>): Promise<unknown>;
  getTicketDetail(args: Record<string, unknown>): Promise<unknown>;
  listInbox(args: Record<string, unknown>): Promise<unknown>;
  resolveInbox(args: Record<string, unknown>): Promise<unknown>;
  searchMemoryAndCasebook(args: Record<string, unknown>): Promise<unknown>;
  triggerRoutine(args: Record<string, unknown>): Promise<unknown>;
  managePreview(args: Record<string, unknown>): Promise<unknown>;
  analyzeImpact(args: Record<string, unknown>): Promise<unknown>;
  manageCheckpoints(args: Record<string, unknown>): Promise<unknown>;
  mutateDagNode(args: Record<string, unknown>): Promise<unknown>;
  submitReviewComments(args: Record<string, unknown>): Promise<unknown>;
  systemDoctor(args: Record<string, unknown>): Promise<unknown>;
  steerTicket?(args: Record<string, unknown>): Promise<unknown>;
  batchResolveInbox?(args: Record<string, unknown>): Promise<unknown>;
  askChief?(args: Record<string, unknown>): Promise<unknown>;
  manageEvals?(args: Record<string, unknown>): Promise<unknown>;
  manageCampaigns?(args: Record<string, unknown>): Promise<unknown>;
  manageMergeTrain?(args: Record<string, unknown>): Promise<unknown>;
  dispatchRequirement?(args: Record<string, unknown>): Promise<unknown>;
  manageSelfHost?(args: Record<string, unknown>): Promise<unknown>;
  manageMilestones?(args: Record<string, unknown>): Promise<unknown>;
  getRunDigest?(args: Record<string, unknown>): Promise<unknown>;
  manageEngineHealth?(args: Record<string, unknown>): Promise<unknown>;
  managePlaybookHygiene?(args: Record<string, unknown>): Promise<unknown>;
}

export const MCP_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;

export const MCP_TOOL_DEFINITIONS = [
  {
    name: "clarify_spec",
    description:
      "Pre-flight repository exploration and spec clarification: matches affected paths, prior Casebook cases, acceptance criteria, and clarifying questions before dispatching.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string", description: "Target repository ID" },
        title: { type: "string", description: "Task title" },
        description: { type: "string", description: "Raw task goal or requirement" },
        template: { type: "string", enum: ["fast", "standard", "strict"] },
        answers: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional map of clarification questionId -> answer",
        },
      },
      required: ["repoId", "title", "description"],
    },
  },
  {
    name: "dispatch_ticket",
    description:
      "Create and enqueue an isolated super-work Ticket (supports cross-ticket dependsOn and optional dual-engine Arena Duel).",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        template: { type: "string", enum: ["fast", "standard", "strict"] },
        allowedPaths: { type: "array", items: { type: "string" } },
        dependsOn: { type: "array", items: { type: "string" } },
        preferredEngine: { type: "string", enum: ["auto", "claude", "codex", "opencode", "gemini", "api", "mock"] },
        arenaMode: { type: "boolean" },
        arenaCompetitorEngine: { type: "string", enum: ["claude", "codex", "opencode", "gemini", "api", "mock"] },
        tddMode: { type: "boolean" },
        blueprintId: { type: "string" },
        deliveryGatePolicy: { type: "string", enum: ["always_auto", "risk_gated", "always_signoff"] },
        acceptanceCriteria: { type: "array", items: { type: "string" } },
      },
      required: ["repoId", "title", "description"],
    },
  },
  {
    name: "dispatch_epic",
    description:
      "Preview or create a multi-subtask Epic DAG (set previewOnly=true to inspect the plan without queuing workers).",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        template: { type: "string", enum: ["fast", "standard", "strict"] },
        epicDeliveryMode: { type: "string", enum: ["unified", "per_subtask"] },
        previewOnly: { type: "boolean" },
      },
      required: ["repoId", "title", "description"],
    },
  },
  {
    name: "list_tickets",
    description: "List super-work tickets filtered optionally by repoId or status.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        status: { type: "string" },
      },
    },
  },
  {
    name: "get_ticket_detail",
    description:
      "Get full ticket state, StageRuns, Spill artifacts (including screenshots), git diff, HandoverDigest, and Arena candidate diffs.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
      },
      required: ["ticketId"],
    },
  },
  {
    name: "list_inbox",
    description: "List Attention Inbox items awaiting or resolved by human decisions.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
    },
  },
  {
    name: "resolve_inbox",
    description:
      "Approve or reject an Attention Inbox item (supports Arena winner selection, mandate expansion, budget override, or delivery action).",
    inputSchema: {
      type: "object",
      properties: {
        inboxId: { type: "string" },
        decision: { type: "string", enum: ["approved", "rejected"] },
        note: { type: "string" },
        expandMandate: { type: "boolean" },
        arenaWinnerId: { type: "string" },
        deliveryAction: { type: "string", enum: ["local_merge", "push_and_create_pr"] },
        budgetIncreaseUsd: { type: "number" },
      },
      required: ["inboxId", "decision"],
    },
  },
  {
    name: "search_memory_and_casebook",
    description:
      "Search Chain-of-Recall FTS5 memory hits and repository Casebook episodic cases for prior solutions and reverted warnings.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        query: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "trigger_routine",
    description: "Trigger an immediate Probe-to-Promote autonomous patrol routine run by routineId.",
    inputSchema: {
      type: "object",
      properties: {
        routineId: { type: "string" },
      },
      required: ["routineId"],
    },
  },
  {
    name: "manage_preview",
    description:
      "List, start, renew, or stop live worktree preview servers on dynamic local ports.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "start", "renew", "stop"] },
        repoId: { type: "string" },
        ticketId: { type: "string" },
        candidateId: { type: "string" },
        previewId: { type: "string" },
        ttlMinutes: { type: "number" },
      },
      required: ["action"],
    },
  },
  {
    name: "analyze_impact",
    description:
      "Compute 1-hop direct and transitive reverse-import impact radius + exported symbol signatures for repository scope paths.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        paths: { type: "array", items: { type: "string" } },
      },
      required: ["repoId", "paths"],
    },
  },
  {
    name: "manage_checkpoints",
    description:
      "List worktree stage checkpoints, compute incremental diffs between snapshots, or restore/fork a ticket checkpoint.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "diff", "restore"] },
        ticketId: { type: "string" },
        checkpointId: { type: "string" },
        baseCheckpointId: { type: "string" },
        mode: { type: "string", enum: ["in_place", "fork"] },
        prompt: { type: "string" },
        preferredEngine: { type: "string", enum: ["auto", "claude", "codex", "opencode", "gemini", "api", "mock"] },
      },
      required: ["action", "ticketId"],
    },
  },
  {
    name: "mutate_dag_node",
    description:
      "Perform live surgery on a ticket/subtask DAG node (update engine/paths/description/dependencies/TDD/breakpoint, or pause/resume/rerun).",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        action: { type: "string", enum: ["update", "pause", "resume", "rerun"] },
        title: { type: "string" },
        description: { type: "string" },
        preferredEngine: { type: "string", enum: ["auto", "claude", "codex", "opencode", "gemini", "api", "mock"] },
        allowedPaths: { type: "array", items: { type: "string" } },
        dependsOn: { type: "array", items: { type: "string" } },
        tddMode: { type: "boolean" },
        pauseBeforeRun: { type: "boolean" },
      },
      required: ["ticketId"],
    },
  },
  {
    name: "submit_review_comments",
    description:
      "Attach line-anchored review comments to a Ticket diff and optionally trigger precision rework (mode='request_changes').",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        mode: { type: "string", enum: ["comment_only", "request_changes"] },
        summaryNote: { type: "string" },
        comments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              line: { type: "number" },
              side: { type: "string", enum: ["new", "old"] },
              codeSnippet: { type: "string" },
              severity: { type: "string", enum: ["blocker", "major", "nit"] },
              body: { type: "string" },
            },
            required: ["filePath", "line", "body"],
          },
        },
      },
      required: ["ticketId", "mode"],
    },
  },
  {
    name: "system_doctor",
    description:
      "Run daemon diagnostics across SQLite integrity, worktrees, stale previews, and hidden checkpoint refs (pass fix=true to auto-clean).",
    inputSchema: {
      type: "object",
      properties: {
        fix: { type: "boolean", description: "Automatically clean detected orphan resources" },
      },
    },
  },
  {
    name: "steer_ticket",
    description:
      "Mid-turn lossless live steer: gently abort an executing worker stage without burning retries, prepend instruction into activeHint, and seamlessly resume worktree execution.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        instruction: { type: "string" },
        preferredEngine: { type: "string", enum: ["auto", "claude", "codex", "opencode", "gemini", "api", "mock"] },
      },
      required: ["ticketId", "instruction"],
    },
  },
  {
    name: "batch_resolve_inbox",
    description:
      "Batch-approve or reject multiple pending Attention Inbox items (supports filtering by repoId, kinds, and onlyLowRisk).",
    inputSchema: {
      type: "object",
      properties: {
        inboxIds: { type: "array", items: { type: "string" } },
        repoId: { type: "string" },
        kinds: { type: "array", items: { type: "string" } },
        onlyLowRisk: { type: "boolean" },
        decision: { type: "string", enum: ["approved", "rejected"] },
        note: { type: "string" },
        deliveryAction: { type: "string", enum: ["local_merge", "push_and_create_pr"] },
      },
      required: ["decision"],
    },
  },
  {
    name: "ask_chief",
    description:
      "Query the Chief-of-Staff advisor across active tickets, pending inbox, spend metrics, FTS5 memory, and read-only repo probes (returns answer + suggested actions).",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string" },
        repoId: { type: "string" },
      },
      required: ["question"],
    },
  },
  {
    name: "manage_evals",
    description:
      "Manage Golden Benchmark Eval cases and runs (list_cases, save_from_ticket, delete_case, run, list_runs) in isolated detached worktrees.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_cases", "save_from_ticket", "delete_case", "run", "list_runs"],
        },
        repoId: { type: "string" },
        ticketId: { type: "string" },
        evalCaseId: { type: "string" },
        engines: { type: "array", items: { type: "string" } },
        maxBudgetUsd: { type: "number" },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_campaigns",
    description:
      "Create, inspect, start, pause, deliver, or delete Metric-Driven Goal Campaigns (multi-wave autonomous optimization loops with monotonic rollback).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "get", "create", "start", "pause", "deliver", "delete"],
        },
        repoId: { type: "string" },
        campaignId: { type: "string" },
        name: { type: "string" },
        goalPrompt: { type: "string" },
        metricCommand: { type: "string" },
        metricRegex: { type: "string" },
        metricUnit: { type: "string" },
        direction: { type: "string", enum: ["increase", "decrease"] },
        targetValue: { type: "number" },
        deliveryMode: { type: "string", enum: ["staging_branch", "per_wave_merge"] },
        allowedPaths: { type: "array", items: { type: "string" } },
        template: { type: "string", enum: ["fast", "standard", "strict"] },
        preferredEngine: { type: "string", enum: ["auto", "claude", "codex", "opencode", "gemini", "api"] },
        maxIterations: { type: "number" },
        maxTotalBudgetUsd: { type: "number" },
        autoStart: { type: "boolean" },
        note: { type: "string" },
        reason: { type: "string" },
        deliveryAction: { type: "string", enum: ["local_merge", "push_and_create_pr"] },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_merge_train",
    description:
      "Inspect, flush, or eject entries from the Speculative Parallel Merge Train and Cross-Repo Release Barrier queue.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "flush", "eject"],
        },
        repoId: { type: "string" },
        entryId: { type: "string" },
        reason: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "dispatch_requirement",
    description:
      "Smart Unified Requirement Intake: pass a raw natural-language requirement and auto-route into a scoped single Ticket, multi-subtask Epic DAG, or metric-driven GoalCampaign (set previewOnly=true to preview the route first).",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        requirement: { type: "string" },
        title: { type: "string" },
        preferredRoute: {
          type: "string",
          enum: ["auto", "single_ticket", "epic_dag", "goal_campaign"],
        },
        preferredEngine: {
          type: "string",
          enum: ["auto", "claude", "codex", "opencode", "gemini", "api", "mock"],
        },
        template: { type: "string", enum: ["fast", "standard", "strict"] },
        tddMode: { type: "boolean" },
        deliveryGatePolicy: {
          type: "string",
          enum: ["always_auto", "risk_gated", "always_signoff"],
        },
        maxBudgetUsd: { type: "number" },
        previewOnly: { type: "boolean" },
        metricCommand: { type: "string" },
        metricRegex: { type: "string" },
        metricUnit: { type: "string" },
        direction: { type: "string", enum: ["increase", "decrease"] },
        targetValue: { type: "number" },
      },
      required: ["repoId", "requirement"],
    },
  },
  {
    name: "manage_self_host",
    description:
      "Inspect self-hosting Canary/Drain reload status or trigger a build + Boot Canary + drain reload on the running super-work daemon.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "reload"] },
        force: { type: "boolean" },
        skipCanary: { type: "boolean" },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_milestones",
    description:
      "List, create, inspect or explicitly release Milestones: multi-requirement backlogs auto-split into dependency-ordered waves with synthesized bilingual release notes. Release never happens automatically; tag and push default to false.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "get", "release"] },
        repoId: { type: "string" },
        id: { type: "string" },
        name: { type: "string" },
        targetVersion: { type: "string" },
        requirements: { type: "array", items: { type: "string" } },
        preferredEngine: { type: "string" },
        template: { type: "string" },
        maxBudgetUsdPerItem: { type: "number" },
        bumpVersion: { type: "boolean" },
        createTag: { type: "boolean" },
        pushRemote: { type: "boolean" },
        integrationMode: { type: "string", enum: ["direct_main", "milestone_branch"] },
        preferredRoute: { type: "string", enum: ["auto", "single_ticket"] },
        squashReleaseCommit: { type: "boolean" },
        releaseCommitMessage: { type: "string" },
        createGithubRelease: {
          type: "boolean",
          description: "Create a GitHub Release via gh (requires createTag and pushRemote).",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_engine_health",
    description:
      "Inspect or recover the Engine Circuit Breaker: list per-engine health, reset a tripped engine, or re-probe engines.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "reset", "probe"] },
        engine: { type: "string", enum: ["claude", "codex", "gemini", "opencode", "api", "mock"] },
      },
      required: ["action"],
    },
  },
  {
    name: "get_run_digest",
    description:
      "Bilingual Run Digest from the persistent Flight Recorder: delivered/reverted/escalated tickets, scoped-gate savings, canary and reload telemetry.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" },
        hours: { type: "number" },
      },
    },
  },
  {
    name: "manage_playbook_hygiene",
    description:
      "Audit the Playbook for one-off approval / ticket-run noise, or prune (disable by default, optionally delete) noisy rules. Supports dryRun.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["audit", "prune"] },
        repoId: { type: "string" },
        mode: { type: "string", enum: ["disable", "delete"] },
        dryRun: { type: "boolean" },
      },
      required: ["action"],
    },
  },
] as const;

export const MCP_RESOURCES = [
  {
    uri: "superwork://health",
    name: "Super-Work Daemon Health & Available Engines",
    mimeType: "application/json",
    description: "Live control plane LLM provider, available worker CLIs, and queue counters.",
  },
  {
    uri: "superwork://repos",
    name: "Registered Repositories & Sandbox Configs",
    mimeType: "application/json",
    description: "All registered repositories, modes, contracts, sandbox modes, and fallback chains.",
  },
  {
    uri: "superwork://inbox/pending",
    name: "Pending Attention Inbox Items",
    mimeType: "application/json",
    description: "High-signal pending approvals, escalations, Arena tiebreaks, and Epic replans.",
  },
] as const;

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): McpJsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function formatToolTextResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

async function handleSingleMcpRequest(
  req: McpJsonRpcRequest,
  host: McpToolHost,
): Promise<McpJsonRpcResponse | null> {
  const hasId = req.id !== undefined;
  const id = req.id ?? null;

  if (!req || typeof req.method !== "string") {
    return jsonRpcError(id, -32600, "Invalid JSON-RPC Request");
  }

  // Notifications carry no `id` and expect no JSON-RPC response object
  if (req.method.startsWith("notifications/") || (!hasId && req.method !== "initialize")) {
    return null;
  }

  const params = (req.params ?? {}) as Record<string, unknown>;

  try {
    switch (req.method) {
      case "initialize": {
        const clientVersion = String(params.protocolVersion ?? "").trim();
        const negotiated = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(clientVersion)
          ? clientVersion
          : MCP_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: negotiated,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: {
              name: "super-work",
              version: corePkg.version,
            },
          },
        };
      }

      case "ping":
        return { jsonrpc: "2.0", id, result: {} };

      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: MCP_TOOL_DEFINITIONS },
        };

      case "tools/call": {
        const name = String(params.name ?? "").trim();
        const args = (
          params.arguments && typeof params.arguments === "object" ? params.arguments : {}
        ) as Record<string, unknown>;

        if (!name) {
          return jsonRpcError(id, -32602, "Tool name is required");
        }

        try {
          let result: unknown;
          switch (name) {
            case "clarify_spec":
              result = await host.clarifySpec(args);
              break;
            case "dispatch_ticket":
              result = await host.dispatchTicket(args);
              break;
            case "dispatch_epic":
              result = await host.dispatchEpic(args);
              break;
            case "list_tickets":
              result = await host.listTickets(args);
              break;
            case "get_ticket_detail":
              result = await host.getTicketDetail(args);
              break;
            case "list_inbox":
              result = await host.listInbox(args);
              break;
            case "resolve_inbox":
              result = await host.resolveInbox(args);
              break;
            case "search_memory_and_casebook":
              result = await host.searchMemoryAndCasebook(args);
              break;
            case "trigger_routine":
              result = await host.triggerRoutine(args);
              break;
            case "manage_preview":
              result = await host.managePreview(args);
              break;
            case "analyze_impact":
              result = await host.analyzeImpact(args);
              break;
            case "manage_checkpoints":
              result = await host.manageCheckpoints(args);
              break;
            case "mutate_dag_node":
              result = await host.mutateDagNode(args);
              break;
            case "submit_review_comments":
              result = await host.submitReviewComments(args);
              break;
            case "system_doctor":
              result = await host.systemDoctor(args);
              break;
            case "steer_ticket":
              if (!host.steerTicket) {
                throw new Error("steer_ticket is not implemented on this MCP host");
              }
              result = await host.steerTicket(args);
              break;
            case "batch_resolve_inbox":
              if (!host.batchResolveInbox) {
                throw new Error("batch_resolve_inbox is not implemented on this MCP host");
              }
              result = await host.batchResolveInbox(args);
              break;
            case "ask_chief":
              if (!host.askChief) {
                throw new Error("ask_chief is not implemented on this MCP host");
              }
              result = await host.askChief(args);
              break;
            case "manage_evals":
              if (!host.manageEvals) {
                throw new Error("manage_evals is not implemented on this MCP host");
              }
              result = await host.manageEvals(args);
              break;
            case "manage_campaigns":
              if (!host.manageCampaigns) {
                throw new Error("manage_campaigns is not implemented on this MCP host");
              }
              result = await host.manageCampaigns(args);
              break;
            case "manage_merge_train":
              if (!host.manageMergeTrain) {
                throw new Error("manage_merge_train is not implemented on this MCP host");
              }
              result = await host.manageMergeTrain(args);
              break;
            case "dispatch_requirement":
              if (!host.dispatchRequirement) {
                throw new Error("dispatch_requirement is not implemented on this MCP host");
              }
              result = await host.dispatchRequirement(args);
              break;
            case "manage_self_host":
              if (!host.manageSelfHost) {
                throw new Error("manage_self_host is not implemented on this MCP host");
              }
              result = await host.manageSelfHost(args);
              break;
            case "manage_milestones":
              if (!host.manageMilestones) {
                throw new Error("manage_milestones is not implemented on this MCP host");
              }
              result = await host.manageMilestones(args);
              break;
            case "manage_engine_health":
              if (!host.manageEngineHealth) {
                throw new Error("manage_engine_health is not implemented on this MCP host");
              }
              result = await host.manageEngineHealth(args);
              break;
            case "manage_playbook_hygiene":
              if (!host.managePlaybookHygiene) {
                throw new Error("manage_playbook_hygiene is not implemented on this MCP host");
              }
              result = await host.managePlaybookHygiene(args);
              break;
            case "get_run_digest":
              if (!host.getRunDigest) {
                throw new Error("get_run_digest is not implemented on this MCP host");
              }
              result = await host.getRunDigest(args);
              break;
            default:
              return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
          }
          return {
            jsonrpc: "2.0",
            id,
            result: formatToolTextResult(result, false),
          };
        } catch (err) {
          return {
            jsonrpc: "2.0",
            id,
            result: formatToolTextResult(
              { error: err instanceof Error ? err.message : String(err) },
              true,
            ),
          };
        }
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { resources: MCP_RESOURCES },
        };

      case "resources/read": {
        const uri = String(params.uri ?? "").trim();
        if (!uri) {
          return jsonRpcError(id, -32602, "Resource uri is required");
        }
        let contentObj: unknown;
        if (uri === "superwork://health") {
          contentObj = await host.getHealth();
        } else if (uri === "superwork://repos") {
          contentObj = await host.listRepos();
        } else if (uri === "superwork://inbox/pending") {
          contentObj = await host.listInbox({ status: "pending" });
        } else {
          return jsonRpcError(id, -32002, `Unknown resource URI: ${uri}`);
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(contentObj, null, 2),
              },
            ],
          },
        };
      }

      default:
        return jsonRpcError(id, -32601, `Method not found: ${req.method}`);
    }
  } catch (err) {
    return jsonRpcError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

export async function handleMcpJsonRpcMessage(
  rawMessage: unknown,
  host: McpToolHost,
): Promise<McpJsonRpcResponse | McpJsonRpcResponse[] | null> {
  if (Array.isArray(rawMessage)) {
    if (rawMessage.length === 0) {
      return jsonRpcError(null, -32600, "Empty batch");
    }
    const results: McpJsonRpcResponse[] = [];
    for (const item of rawMessage) {
      const res = await handleSingleMcpRequest(item as McpJsonRpcRequest, host);
      if (res) results.push(res);
    }
    return results.length > 0 ? results : null;
  }

  return handleSingleMcpRequest(rawMessage as McpJsonRpcRequest, host);
}
