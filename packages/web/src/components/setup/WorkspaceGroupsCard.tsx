import { useState } from "react";
import { GitFork, Layers, Loader2, Plus, Trash2 } from "lucide-react";
import { api } from "../../api.ts";
import { useI18n } from "../../i18n.tsx";
import type {
  RepoConfig,
  WorkspaceGroup,
  WorkspaceGroupMember,
  WorkspaceGroupMemberRole,
} from "../../types.ts";

interface WorkspaceGroupsCardProps {
  repos: RepoConfig[];
  groups: WorkspaceGroup[];
  onSaved: () => void;
  onSelectGroup?: (groupId: string) => void;
}

const INPUT_CLS =
  "w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

function parseEnvLine(raw: string): Record<string, string> | undefined {
  const map: Record<string, string> = {};
  for (const part of raw.split(/[\n,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k && v) map[k] = v;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export function WorkspaceGroupsCard({
  repos,
  groups,
  onSaved,
  onSelectGroup,
}: WorkspaceGroupsCardProps) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [envText, setEnvText] = useState("VITE_API_URL={{UPSTREAM_URL}}");
  const [checkedRepoRoles, setCheckedRepoRoles] = useState<
    Record<string, WorkspaceGroupMemberRole | undefined>
  >({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggleRepo = (repoId: string) => {
    setCheckedRepoRoles((prev) => {
      const next = { ...prev };
      if (next[repoId]) {
        delete next[repoId];
      } else {
        const count = Object.keys(next).length;
        next[repoId] = count === 0 ? "upstream" : "downstream";
      }
      return next;
    });
  };

  const setRole = (repoId: string, role: WorkspaceGroupMemberRole) => {
    setCheckedRepoRoles((prev) => ({ ...prev, [repoId]: role }));
  };

  const handleSave = async () => {
    const members: WorkspaceGroupMember[] = [];
    const parsedEnv = parseEnvLine(envText);
    for (const [repoId, role] of Object.entries(checkedRepoRoles)) {
      if (!role) continue;
      members.push({
        repoId,
        role,
        ...(role === "downstream" && parsedEnv ? { envMap: parsedEnv } : {}),
      });
    }
    if (!groupName.trim() || members.length < 2) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.upsertWorkspaceGroup({
        name: groupName.trim(),
        description: groupDesc.trim() || undefined,
        members,
      });
      setCreating(false);
      setGroupName("");
      setGroupDesc("");
      setCheckedRepoRoles({});
      onSaved();
      onSelectGroup?.(res.group.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api.deleteWorkspaceGroup(id);
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const repoById = new Map(repos.map((r) => [r.id, r]));

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-violet-400" />
            {t("crossRepo.groupSectionTitle")}
          </h3>
          <p className="text-[11px] text-zinc-500 mt-0.5">{t("crossRepo.groupSectionHint")}</p>
        </div>
        {repos.length >= 2 && (
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 font-medium transition"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("crossRepo.addGroupBtn")}
          </button>
        )}
      </div>

      {repos.length < 2 && (
        <p className="text-[11px] text-zinc-500 bg-zinc-950/60 border border-zinc-800/80 rounded-lg px-3 py-2">
          {t("crossRepo.needTwoRepos")}
        </p>
      )}

      {creating && repos.length >= 2 && (
        <div className="rounded-lg border border-violet-500/30 bg-zinc-950/80 p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-zinc-400 mb-1">{t("crossRepo.groupNameLabel")}</label>
              <input
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={t("crossRepo.groupNamePlaceholder")}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className="block text-zinc-400 mb-1">{t("crossRepo.groupDescLabel")}</label>
              <input
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            {repos.map((r) => {
              const role = checkedRepoRoles[r.id];
              const checked = Boolean(role);
              return (
                <div
                  key={r.id}
                  className={`flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg border ${
                    checked
                      ? "border-violet-500/40 bg-violet-500/10"
                      : "border-zinc-800 bg-zinc-900/50"
                  }`}
                >
                  <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-200">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRepo(r.id)}
                      className="rounded border-zinc-700 bg-zinc-950 text-violet-500"
                    />
                    <span className="font-medium">{r.name}</span>
                    <span className="font-mono text-[10px] text-zinc-500">{r.baseBranch}</span>
                  </label>
                  {checked && role && (
                    <select
                      value={role}
                      onChange={(e) => setRole(r.id, e.target.value as WorkspaceGroupMemberRole)}
                      className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-200"
                    >
                      <option value="upstream">{t("crossRepo.roleUpstream")}</option>
                      <option value="downstream">{t("crossRepo.roleDownstream")}</option>
                      <option value="shared_lib">{t("crossRepo.roleSharedLib")}</option>
                      <option value="peer">{t("crossRepo.rolePeer")}</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>

          <div>
            <label className="block text-zinc-400 mb-1">{t("crossRepo.envMapLabel")}</label>
            <input
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              placeholder="VITE_API_URL={{UPSTREAM_URL}}"
              className={`${INPUT_CLS} font-mono`}
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy || !groupName.trim() || Object.keys(checkedRepoRoles).length < 2}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-medium disabled:opacity-40 transition"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t("crossRepo.saveGroupBtn")}
            </button>
          </div>
        </div>
      )}

      {err && <p className="text-[11px] text-rose-400">{err}</p>}

      {groups.length === 0 ? (
        <p className="text-[11px] text-zinc-500">{t("crossRepo.emptyGroups")}</p>
      ) : (
        <div className="space-y-2">
          {groups.map((g) => (
            <div
              key={g.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <GitFork className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                  <span className="font-semibold text-zinc-100 truncate">{g.name}</span>
                  <span className="font-mono text-[10px] text-zinc-500">{g.id}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {g.members.map((m) => (
                    <span
                      key={m.repoId}
                      className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] font-mono text-zinc-300"
                    >
                      {repoById.get(m.repoId)?.name ?? m.repoId} ·{" "}
                      <span className="text-violet-300">{m.role}</span>
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {onSelectGroup && (
                  <button
                    type="button"
                    onClick={() => onSelectGroup(g.id)}
                    className="px-2 py-1 rounded border border-violet-500/40 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20 text-[11px]"
                  >
                    {t("projects.targetLabel")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete(g.id)}
                  className="p-1.5 rounded border border-zinc-800 hover:border-rose-500/40 text-zinc-400 hover:text-rose-300"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
