import { useEffect, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Loader2,
  Pin,
  Plug,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type { DiscoveredSkillSummary, PublicWorkerMcpServer, RepoConfig } from "../../types.ts";

type RepoPatch = Parameters<typeof api.patchRepo>[1];

interface WorkerSkillsMcpStudioProps {
  repo: RepoConfig;
  initialServers: PublicWorkerMcpServer[];
  onPatchRepo: (repoId: string, patch: RepoPatch) => Promise<void>;
}

const INPUT_CLS =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

export function WorkerSkillsMcpStudio({
  repo,
  initialServers,
  onPatchRepo,
}: WorkerSkillsMcpStudioProps) {
  const { t } = useI18n();
  const [skills, setSkills] = useState<DiscoveredSkillSummary[]>([]);
  const [skillSearch, setSkillSearch] = useState("");
  const [servers, setServers] = useState<PublicWorkerMcpServer[]>(initialServers);
  const [scanning, setScanning] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [addingServer, setAddingServer] = useState(false);
  const [srvName, setSrvName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [readOnlyFilter, setReadOnlyFilter] = useState(true);
  const [savingSrv, setSavingSrv] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<
    Record<
      string,
      {
        ok: boolean;
        latencyMs: number;
        allowedTools: string[];
        blockedMutationTools: string[];
        message: string;
      }
    >
  >({});
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setServers(initialServers);
  }, [initialServers]);

  useEffect(() => {
    let cancelled = false;
    api
      .listSkills(repo.id)
      .then((res) => {
        if (!cancelled) setSkills(res.skills);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repo.id]);

  const skillsEnabled = repo.skillsEnabled !== false;
  const mcpEnabled = repo.mcpEnabled !== false;
  const pinnedSet = new Set(repo.pinnedSkillIds ?? []);
  const disabledSet = new Set(repo.disabledSkillIds ?? []);

  const togglePinSkill = async (skillId: string) => {
    const nextPinned = pinnedSet.has(skillId)
      ? (repo.pinnedSkillIds ?? []).filter((x) => x !== skillId)
      : [...(repo.pinnedSkillIds ?? []), skillId];
    const nextDisabled = (repo.disabledSkillIds ?? []).filter((x) => x !== skillId);
    await onPatchRepo(repo.id, { pinnedSkillIds: nextPinned, disabledSkillIds: nextDisabled });
  };

  const toggleDisableSkill = async (skillId: string) => {
    const nextDisabled = disabledSet.has(skillId)
      ? (repo.disabledSkillIds ?? []).filter((x) => x !== skillId)
      : [...(repo.disabledSkillIds ?? []), skillId];
    const nextPinned = (repo.pinnedSkillIds ?? []).filter((x) => x !== skillId);
    await onPatchRepo(repo.id, { disabledSkillIds: nextDisabled, pinnedSkillIds: nextPinned });
  };

  const handleScanImport = async () => {
    setScanning(true);
    setErr(null);
    setScanMsg(null);
    try {
      const res = await api.scanLocalMcpServers(true);
      if (res.servers) setServers(res.servers);
      setScanMsg(
        t("skillsMcp.importResult")
          .replace("{found}", String(res.discovered.length))
          .replace("{imported}", String(res.importedCount)),
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const handleSaveServer = async () => {
    if (!srvName.trim()) return;
    setSavingSrv(true);
    setErr(null);
    try {
      const res = await api.upsertWorkerMcpServer({
        name: srvName.trim(),
        transport,
        ...(transport === "stdio"
          ? {
              command: command.trim(),
              args: argsText
                .trim()
                .split(/\s+/)
                .filter(Boolean),
            }
          : { url: url.trim() }),
        enabled: true,
        readOnlyFilter,
      });
      setServers(res.servers);
      setAddingServer(false);
      setSrvName("");
      setCommand("");
      setArgsText("");
      setUrl("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingSrv(false);
    }
  };

  const handleToggleServerField = async (
    srv: PublicWorkerMcpServer,
    patch: { enabled?: boolean; readOnlyFilter?: boolean },
  ) => {
    try {
      const res = await api.upsertWorkerMcpServer({
        id: srv.id,
        name: srv.name,
        transport: srv.transport,
        command: srv.command,
        args: srv.args,
        url: srv.url,
        enabled: patch.enabled ?? srv.enabled,
        readOnlyFilter: patch.readOnlyFilter ?? srv.readOnlyFilter,
      });
      setServers(res.servers);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteServer = async (id: string) => {
    try {
      const res = await api.deleteWorkerMcpServer(id);
      setServers(res.servers);
      setConfirmDeleteId(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleProbeServer = async (id: string) => {
    setTestingId(id);
    setErr(null);
    try {
      const res = await api.testWorkerMcpServer(id);
      setProbeResults((prev) => ({ ...prev, [id]: res }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTestingId(null);
    }
  };

  const qLower = skillSearch.trim().toLowerCase();
  const filteredSkills = skills.filter(
    (s) =>
      !qLower ||
      s.name.toLowerCase().includes(qLower) ||
      s.description.toLowerCase().includes(qLower),
  );

  return (
    <div className="space-y-5 text-xs">
      {/* Section 1: Repo & Global Skills */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              {t("skillsMcp.skillsTitle")} ({skills.length})
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5">{t("skillsMcp.skillsHint")}</p>
          </div>
          <label className="inline-flex items-center gap-2 text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              checked={skillsEnabled}
              onChange={(e) => void onPatchRepo(repo.id, { skillsEnabled: e.target.checked })}
              className="rounded border-zinc-700 bg-zinc-950 text-indigo-500"
            />
            <span>{t("skillsMcp.skillsEnableToggle")}</span>
          </label>
        </div>

        <input
          value={skillSearch}
          onChange={(e) => setSkillSearch(e.target.value)}
          placeholder={t("composer.skillsSearch")}
          className={INPUT_CLS}
        />

        <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
          {filteredSkills.slice(0, 36).map((s) => {
            const isPinned = pinnedSet.has(s.id);
            const isDisabled = disabledSet.has(s.id);
            return (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-zinc-100 truncate">{s.name}</span>
                    <span className="px-1.5 py-0.2 rounded bg-zinc-800 text-[10px] text-zinc-400">
                      {s.scope === "repo" ? t("skillsMcp.scopeRepo") : t("skillsMcp.scopeGlobal")}
                    </span>
                  </div>
                  {s.description && (
                    <p className="text-[10px] text-zinc-500 truncate">{s.description}</p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void togglePinSkill(s.id)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] transition ${
                      isPinned
                        ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                        : "border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Pin className="w-2.5 h-2.5" />
                    {isPinned ? t("skillsMcp.pinnedBtn") : t("skillsMcp.pinBtn")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleDisableSkill(s.id)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] transition ${
                      isDisabled
                        ? "border-rose-500/50 bg-rose-500/20 text-rose-200"
                        : "border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Ban className="w-2.5 h-2.5" />
                    {isDisabled ? t("skillsMcp.disabledBtn") : t("skillsMcp.disableBtn")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 2: External Read-Only Worker MCP Bridge */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
              <Plug className="w-3.5 h-3.5 text-emerald-400" />
              {t("skillsMcp.mcpTitle")}
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5">{t("skillsMcp.mcpHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScanImport()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs font-medium disabled:opacity-40"
            >
              {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {scanning ? t("skillsMcp.scanning") : t("skillsMcp.scanImportBtn")}
            </button>
            <button
              type="button"
              onClick={() => setAddingServer((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("skillsMcp.addServerBtn")}
            </button>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-zinc-200 cursor-pointer">
          <input
            type="checkbox"
            checked={mcpEnabled}
            onChange={(e) => void onPatchRepo(repo.id, { mcpEnabled: e.target.checked })}
            className="rounded border-zinc-700 bg-zinc-950 text-indigo-500"
          />
          <span>{t("skillsMcp.mcpRepoToggle")}</span>
        </label>

        {scanMsg && <div className="text-[11px] text-emerald-300">{scanMsg}</div>}
        {err && <div className="text-[11px] text-rose-400 break-words">{err}</div>}

        {addingServer && (
          <div className="rounded-lg border border-indigo-500/30 bg-zinc-900/80 p-3 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-zinc-400 mb-1">{t("skillsMcp.serverName")}</label>
                <input
                  value={srvName}
                  onChange={(e) => setSrvName(e.target.value)}
                  placeholder="codegraph / docs-mcp"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">Transport</label>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as "stdio" | "http")}
                  className={INPUT_CLS}
                >
                  <option value="stdio">{t("skillsMcp.transportStdio")}</option>
                  <option value="http">{t("skillsMcp.transportHttp")}</option>
                </select>
              </div>
            </div>

            {transport === "stdio" ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-zinc-400 mb-1">{t("skillsMcp.commandLabel")}</label>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx / bun / uvx"
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1">{t("skillsMcp.argsLabel")}</label>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem ."
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-zinc-400 mb-1">{t("skillsMcp.urlLabel")}</label>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8787/mcp"
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-emerald-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={readOnlyFilter}
                  onChange={(e) => setReadOnlyFilter(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-950 text-emerald-500"
                />
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                {t("skillsMcp.readOnlyToggle")}
              </label>
              <button
                type="button"
                disabled={
                  savingSrv ||
                  !srvName.trim() ||
                  (transport === "stdio" ? !command.trim() : !url.trim())
                }
                onClick={() => void handleSaveServer()}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-40"
              >
                {t("skillsMcp.saveServerBtn")}
              </button>
            </div>
          </div>
        )}

        {servers.length === 0 ? (
          <p className="text-[11px] text-zinc-500">{t("skillsMcp.emptyServers")}</p>
        ) : (
          <div className="space-y-2">
            {servers.map((srv) => {
              const probe = probeResults[srv.id];
              return (
                <div
                  key={srv.id}
                  className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={srv.enabled}
                        onChange={(e) =>
                          void handleToggleServerField(srv, { enabled: e.target.checked })
                        }
                        className="rounded border-zinc-700 bg-zinc-950 text-indigo-500 cursor-pointer"
                      />
                      <span className="font-mono font-semibold text-zinc-100">{srv.name}</span>
                      <span className="px-1.5 py-0.2 rounded bg-zinc-800 font-mono text-[10px] text-zinc-300">
                        {srv.transport}
                      </span>
                      {srv.importedFrom && (
                        <span className="px-1.5 py-0.2 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] text-indigo-200">
                          {srv.importedFrom}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleServerField(srv, { readOnlyFilter: !srv.readOnlyFilter })
                        }
                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border text-[10px] ${
                          srv.readOnlyFilter
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                            : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                        }`}
                      >
                        <ShieldCheck className="w-2.5 h-2.5" />
                        {srv.readOnlyFilter ? "Read-Only" : "Read-Write"}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={testingId === srv.id}
                        onClick={() => void handleProbeServer(srv.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-[11px] text-sky-300 disabled:opacity-40"
                      >
                        {testingId === srv.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3" />
                        )}
                        {t("skillsMcp.testToolsBtn")}
                      </button>
                      {confirmDeleteId === srv.id ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteServer(srv.id)}
                          className="px-2 py-1 rounded bg-rose-600 text-white text-[11px]"
                        >
                          {t("models.confirmDelete")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(srv.id)}
                          className="p-1 rounded border border-zinc-800 text-zinc-400 hover:text-rose-300"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="text-[11px] font-mono text-zinc-500 truncate">
                    {srv.transport === "http"
                      ? srv.url
                      : `${srv.command} ${(srv.args ?? []).join(" ")}`}
                  </div>

                  {probe && (
                    <div
                      className={`rounded border p-2 text-[11px] space-y-1 ${
                        probe.ok
                          ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200"
                          : "border-rose-500/30 bg-rose-500/5 text-rose-300"
                      }`}
                    >
                      <div>
                        {probe.message} ({probe.latencyMs}ms)
                      </div>
                      {probe.allowedTools.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-zinc-400">{t("skillsMcp.allowedToolsLabel")}:</span>
                          {probe.allowedTools.slice(0, 12).map((tn) => (
                            <code
                              key={tn}
                              className="px-1.5 rounded bg-zinc-950 border border-zinc-800 text-[10px] text-emerald-300"
                            >
                              {tn}
                            </code>
                          ))}
                        </div>
                      )}
                      {probe.blockedMutationTools.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-zinc-400">{t("skillsMcp.blockedToolsLabel")}:</span>
                          {probe.blockedMutationTools.slice(0, 10).map((tn) => (
                            <code
                              key={tn}
                              className="px-1.5 rounded bg-zinc-950 border border-rose-500/30 text-[10px] text-rose-300"
                            >
                              {tn}
                            </code>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
