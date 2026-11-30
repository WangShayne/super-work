// v1.9.0 Staged Context Image Attachments & Automatic Vision Digest Fallback for Text-Only Workers.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import {
  type ContextImageAttachment,
  evaluateModelProfileReadiness,
  isRepoAllowlistEnforced,
  isVisionCapableProfile,
  mapProtocolToApiPreset,
  type ModelProfile,
  newId,
  nowIso,
  type RepoConfig,
  type SystemSetupConfig,
} from "@super-work/core";
import {
  type ApiInlineImage,
  anthropicUrl,
  openAiUrl,
  postJson,
  type ResolvedApiConfig,
} from "../workers/api-worker-protocols.ts";

const ALLOWED_IMAGE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const MAX_CONTEXT_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB per screenshot

export function inferImageMimeType(
  fileName: string,
  explicitMime?: string,
): "image/png" | "image/jpeg" | "image/webp" | "image/gif" {
  const cleanMime = (explicitMime ?? "").trim().toLowerCase();
  if (cleanMime === "image/jpg") return "image/jpeg";
  if (ALLOWED_IMAGE_MIME.has(cleanMime)) {
    return cleanMime as "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  }
  const ext = extname(fileName).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

export function getContextUploadsDir(dataDir: string): string {
  return join(resolve(dataDir), "artifacts", "context_uploads");
}

export async function saveContextImageAttachment(input: {
  dataDir: string;
  fileName?: string;
  mimeType?: string;
  bytes: Uint8Array;
}): Promise<ContextImageAttachment> {
  if (input.bytes.byteLength === 0) {
    throw new Error("Image attachment is empty.");
  }
  if (input.bytes.byteLength > MAX_CONTEXT_IMAGE_BYTES) {
    throw new Error(`Image exceeds 8 MB limit (${Math.round(input.bytes.byteLength / 1024 / 1024)} MB).`);
  }
  const id = newId("img");
  const rawName = (input.fileName?.trim() || `${id}.png`).replace(/[^a-zA-Z0-9_.-]/g, "_");
  const mimeType = inferImageMimeType(rawName, input.mimeType);
  const ext =
    mimeType === "image/jpeg"
      ? ".jpg"
      : mimeType === "image/webp"
        ? ".webp"
        : mimeType === "image/gif"
          ? ".gif"
          : ".png";
  const safeFileName = rawName.includes(".") ? rawName : `${rawName}${ext}`;
  const uploadsDir = getContextUploadsDir(input.dataDir);
  await mkdir(uploadsDir, { recursive: true });
  const storagePath = join(uploadsDir, `${id}_${safeFileName}`);
  await writeFile(storagePath, input.bytes);

  return {
    id,
    fileName: safeFileName,
    mimeType,
    byteSize: input.bytes.byteLength,
    storagePath,
    createdAt: nowIso(),
  };
}

export async function loadInlineImagesFromPaths(
  imagePaths: readonly string[] | undefined,
  maxImages = 4,
): Promise<ApiInlineImage[]> {
  if (!imagePaths || imagePaths.length === 0) return [];
  const loaded: ApiInlineImage[] = [];
  for (const p of imagePaths.slice(0, maxImages)) {
    if (!p || !existsSync(p)) continue;
    try {
      const buf = await readFile(p);
      if (buf.byteLength === 0 || buf.byteLength > MAX_CONTEXT_IMAGE_BYTES) continue;
      loaded.push({
        mimeType: inferImageMimeType(p),
        base64: Buffer.from(buf).toString("base64"),
      });
    } catch {
      // Skip unreadable attachment
    }
  }
  return loaded;
}

async function describeImageViaVisionApi(
  profile: ModelProfile,
  image: ApiInlineImage,
  userHint?: string,
): Promise<string | undefined> {
  const cfg: ResolvedApiConfig = {
    preset: mapProtocolToApiPreset(profile.apiProtocol ?? "openai"),
    baseUrl: profile.baseUrl?.trim() ?? "",
    model: profile.model?.trim() ?? "",
    ...(profile.apiKey?.trim() ? { apiKey: profile.apiKey.trim() } : {}),
  };
  if (!cfg.baseUrl || !cfg.model) return undefined;

  const instruction = [
    "Extract a concise, high-density technical visual digest (<=160 words) of this screenshot for a software engineering agent.",
    "Include exact visible error text/stack traces, UI component labels, layout/style defects, or console output.",
    userHint ? `User task context: ${userHint.slice(0, 300)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const signal = AbortSignal.timeout(25_000);
  if (cfg.preset === "anthropic") {
    const data = await postJson(
      cfg,
      anthropicUrl(cfg.baseUrl),
      {
        model: cfg.model,
        max_tokens: 450,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: image.mimeType, data: image.base64 },
              },
              { type: "text", text: instruction },
            ],
          },
        ],
      },
      signal,
      25_000,
      0,
    );
    const blocks: any[] = Array.isArray(data.content) ? data.content : [];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => String(b.text ?? ""))
      .join("")
      .trim();
    return text || undefined;
  }

  const data = await postJson(
    cfg,
    openAiUrl(cfg.baseUrl),
    {
      model: cfg.model,
      max_tokens: 450,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: instruction },
            {
              type: "image_url",
              image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
            },
          ],
        },
      ],
    },
    signal,
    25_000,
    0,
  );
  const content = data.choices?.[0]?.message?.content;
  return typeof content === "string" && content.trim() ? content.trim() : undefined;
}

/**
 * When a task targets a text-only worker (or explicit text-only preferredModelId),
 * automatically synthesize `visionDigest` using an allowed vision-capable profile in the pool.
 */
export async function enrichAttachmentsWithVisionDigest(input: {
  attachments: readonly ContextImageAttachment[] | undefined;
  setupConfig: SystemSetupConfig | null | undefined;
  repo?: RepoConfig | null;
  targetModelId?: string;
  userPrompt?: string;
}): Promise<ContextImageAttachment[] | undefined> {
  const { attachments, setupConfig, repo, targetModelId, userPrompt } = input;
  if (!attachments || attachments.length === 0) return undefined;

  const allProfiles = setupConfig?.modelProfiles ?? [];
  const enforceAllow = isRepoAllowlistEnforced(repo);
  const allowedSet = enforceAllow
    ? new Set((repo?.allowedModelIds ?? []).map((s) => s.trim()).filter(Boolean))
    : null;
  const candidatePool = allowedSet
    ? allProfiles.filter((p) => allowedSet.has(p.id))
    : allProfiles;

  // Determine whether the effective target worker is already vision-capable
  const effectiveTargetId =
    targetModelId && targetModelId !== "auto"
      ? targetModelId
      : repo?.implementModelId ?? setupConfig?.implementModelId;
  const targetProfile =
    effectiveTargetId && effectiveTargetId !== "auto"
      ? candidatePool.find((p) => p.id === effectiveTargetId)
      : undefined;

  // In 'auto' mode, if at least one vision-capable profile is ready in the pool, auto routing will select it directly!
  const anyReadyVisionInAutoPool = candidatePool.some(
    (p) =>
      p.enabled !== false &&
      p.workerAutoPool !== false &&
      isVisionCapableProfile(p) &&
      evaluateModelProfileReadiness(p).ready,
  );
  const needsDigest = targetProfile
    ? !isVisionCapableProfile(targetProfile)
    : !anyReadyVisionInAutoPool;

  if (!needsDigest) {
    return [...attachments];
  }

  // Pick a ready vision-capable API profile inside the permitted pool to extract a visual digest
  const visionApiHelper = candidatePool.find(
    (p) =>
      p.kind === "api" &&
      p.enabled !== false &&
      isVisionCapableProfile(p) &&
      evaluateModelProfileReadiness(p).ready,
  );
  if (!visionApiHelper) {
    return [...attachments];
  }

  const enriched: ContextImageAttachment[] = [];
  for (const att of attachments) {
    if (att.visionDigest?.trim() || !att.storagePath || !existsSync(att.storagePath)) {
      enriched.push(att);
      continue;
    }
    try {
      const imgs = await loadInlineImagesFromPaths([att.storagePath], 1);
      const digest = imgs[0]
        ? await describeImageViaVisionApi(visionApiHelper, imgs[0], userPrompt)
        : undefined;
      enriched.push(digest ? { ...att, visionDigest: digest } : att);
    } catch {
      enriched.push(att);
    }
  }
  return enriched;
}
