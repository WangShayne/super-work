// v2.0.0 Pocket Command Center Pairing, LAN / Tailscale Discovery & Device Session Guard (`Q6` + `Q7`).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import {
  newId,
  nowIso,
  renderQrSvg,
  type PocketCandidateEndpoint,
  type PocketDeviceSession,
  type PocketNetworkConfig,
  type PocketPairingChallenge,
  type PublicPocketDeviceSession,
  type StateStore,
  type SystemSetupConfig,
} from "@super-work/core";

export const POCKET_DEVICES_SETTING_KEY = "pocket_devices";

interface PendingPairChallengeRecord {
  code: string;
  shortPin: string;
  expiresAtMs: number;
}

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** True when `ip` is inside CGNAT `100.64.0.0/10` used by Tailscale. */
export function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  return parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
}

/** True when `ip` is RFC1918 private LAN IPv4 (`192.168/16`, `10/8`, `172.16/12`). */
export function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return true;
  return false;
}

/** Checks if a remote socket address is loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`). */
export function isLoopbackAddress(addr?: string | null): boolean {
  if (!addr) return false;
  const clean = addr.trim().toLowerCase();
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "[::1]" ||
    clean === "localhost" ||
    clean.startsWith("::ffff:127.")
  );
}

/** Discovers candidate Tailscale / LAN / custom / local URLs for Pocket QR Pairing. */
export function discoverPocketCandidateUrls(options: {
  port: number;
  httpsPort?: number;
  preferTailscale?: boolean;
  customPublicUrl?: string;
  interfacesOverride?: ReturnType<typeof networkInterfaces>;
}): Array<Omit<PocketCandidateEndpoint, "pairUrl">> {
  const { port, httpsPort, preferTailscale = true, customPublicUrl } = options;
  const nets = options.interfacesOverride ?? networkInterfaces();
  const tailscaleIps: string[] = [];
  const lanIps: string[] = [];

  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      const fam = String(info.family);
      if ((fam !== "IPv4" && fam !== "4") || info.internal) continue;
      if (isTailscaleIpv4(info.address)) {
        tailscaleIps.push(info.address);
      } else if (isPrivateLanIpv4(info.address)) {
        lanIps.push(info.address);
      }
    }
  }

  const results: Array<Omit<PocketCandidateEndpoint, "pairUrl">> = [];
  const cleanCustom = customPublicUrl?.trim().replace(/\/+$/, "");
  if (cleanCustom) {
    results.push({
      label: "Custom Public / Tunnel",
      kind: "custom",
      baseUrl: cleanCustom,
    });
  }

  const pushTailscale = () => {
    for (const ip of Array.from(new Set(tailscaleIps))) {
      results.push({
        label: `Tailscale (${ip})`,
        kind: "tailscale",
        baseUrl: `http://${ip}:${port}`,
      });
      if (httpsPort) {
        results.push({
          label: `HTTPS PWA · Tailscale (${ip}:${httpsPort})`,
          kind: "tailscale",
          baseUrl: `https://${ip}:${httpsPort}`,
          https: true,
        });
      }
    }
  };
  const pushLan = () => {
    for (const ip of Array.from(new Set(lanIps))) {
      results.push({
        label: `Wi-Fi / LAN (${ip})`,
        kind: "lan",
        baseUrl: `http://${ip}:${port}`,
      });
      if (httpsPort) {
        results.push({
          label: `HTTPS PWA · LAN (${ip}:${httpsPort})`,
          kind: "lan",
          baseUrl: `https://${ip}:${httpsPort}`,
          https: true,
        });
      }
    }
  };

  if (preferTailscale) {
    pushTailscale();
    pushLan();
  } else {
    pushLan();
    pushTailscale();
  }

  results.push({
    label: `Localhost (127.0.0.1:${port})`,
    kind: "local",
    baseUrl: `http://127.0.0.1:${port}`,
  });

  return results;
}

export class PocketPairingManager {
  private readonly challenges = new Map<string, PendingPairChallengeRecord>();
  private cachedDevices: PocketDeviceSession[] | null = null;
  private readonly lastTouchById = new Map<string, number>();

  constructor(
    private readonly stateStore: StateStore,
    private readonly options?: {
      challengeTtlMs?: number;
      defaultPort?: number;
    },
  ) {}

  private pruneExpiredChallenges(): void {
    const now = Date.now();
    for (const [key, rec] of this.challenges.entries()) {
      if (rec.expiresAtMs <= now) {
        this.challenges.delete(key);
      }
    }
  }

  private async loadDevices(): Promise<PocketDeviceSession[]> {
    if (this.cachedDevices) return this.cachedDevices;
    const saved = await this.stateStore.getSystemSetting<PocketDeviceSession[]>(
      POCKET_DEVICES_SETTING_KEY,
    );
    this.cachedDevices = Array.isArray(saved) ? saved : [];
    return this.cachedDevices;
  }

  private async saveDevices(devices: PocketDeviceSession[]): Promise<void> {
    this.cachedDevices = devices;
    await this.stateStore.setSystemSetting(POCKET_DEVICES_SETTING_KEY, devices);
  }

  async getNetworkConfig(): Promise<PocketNetworkConfig> {
    const setup = await this.stateStore.getSystemSetting<SystemSetupConfig>("setup_config");
    return {
      enabled: Boolean(setup?.pocketNetwork?.enabled),
      preferTailscale: setup?.pocketNetwork?.preferTailscale ?? true,
      customPublicUrl: setup?.pocketNetwork?.customPublicUrl,
    };
  }

  async updateNetworkConfig(patch: Partial<PocketNetworkConfig>): Promise<PocketNetworkConfig> {
    const setup = (await this.stateStore.getSystemSetting<SystemSetupConfig>("setup_config")) ?? {
      initialized: false,
      llmPreset: "heuristic",
      llmBaseUrl: "",
      llmModel: "",
      preferredImplementEngine: "claude",
      preferredReviewEngine: "codex",
      updatedAt: nowIso(),
    };
    const nextNet: PocketNetworkConfig = {
      enabled: patch.enabled ?? setup.pocketNetwork?.enabled ?? false,
      preferTailscale: patch.preferTailscale ?? setup.pocketNetwork?.preferTailscale ?? true,
      customPublicUrl:
        patch.customPublicUrl !== undefined
          ? patch.customPublicUrl.trim() || undefined
          : setup.pocketNetwork?.customPublicUrl,
    };
    await this.stateStore.setSystemSetting("setup_config", {
      ...setup,
      pocketNetwork: nextNet,
      updatedAt: nowIso(),
    });
    return nextNet;
  }

  async createPairingChallenge(input?: {
    port?: number;
    httpsPort?: number;
    preferredBaseUrl?: string;
  }): Promise<PocketPairingChallenge> {
    this.pruneExpiredChallenges();
    const netCfg = await this.getNetworkConfig();
    const port = input?.port ?? this.options?.defaultPort ?? Number(process.env.PORT ?? 4318);
    const ttlMs = this.options?.challengeTtlMs ?? 5 * 60_000;

    const code = `pck_${randomBytes(16).toString("hex")}`;
    const shortPin = String(100_000 + (randomBytes(4).readUInt32BE(0) % 900_000));
    const expiresAtMs = Date.now() + ttlMs;
    this.challenges.set(code, { code, shortPin, expiresAtMs });

    const baseCandidates = discoverPocketCandidateUrls({
      port,
      httpsPort: input?.httpsPort,
      preferTailscale: netCfg.preferTailscale,
      customPublicUrl: netCfg.customPublicUrl,
    });
    const candidateUrls: PocketCandidateEndpoint[] = baseCandidates.map((c) => ({
      ...c,
      pairUrl: `${c.baseUrl}/?pairCode=${encodeURIComponent(code)}`,
    }));

    const cleanPref = input?.preferredBaseUrl?.replace(/\/+$/, "");
    const selected =
      (cleanPref ? candidateUrls.find((c) => c.baseUrl === cleanPref) : undefined) ??
      candidateUrls[0]!;

    return {
      code,
      shortPin,
      qrSvg: renderQrSvg(selected.pairUrl),
      pairUrl: selected.pairUrl,
      candidateUrls,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Single-use challenge exchange (`Q6`):
   * Consumes `code` (or 6-digit `shortPin`) immediately so screenshots/history cannot be replayed.
   */
  async exchangePairingChallenge(input: {
    codeOrPin: string;
    deviceName?: string;
    userAgent?: string;
    remoteIp?: string;
  }): Promise<{ deviceToken: string; session: PublicPocketDeviceSession } | null> {
    this.pruneExpiredChallenges();
    const clean = input.codeOrPin.trim();
    if (!clean) return null;

    let matchedKey: string | undefined;
    for (const [key, rec] of this.challenges.entries()) {
      if (rec.code === clean || rec.shortPin === clean) {
        matchedKey = key;
        break;
      }
    }
    if (!matchedKey) return null;

    // Consume atomically before async writes!
    this.challenges.delete(matchedKey);

    const rawDeviceToken = `swd_${randomBytes(24).toString("hex")}`;
    const tokenHash = sha256Hex(rawDeviceToken);
    const ts = nowIso();
    const inferredName =
      input.deviceName?.trim() ||
      inferDeviceLabelFromUserAgent(input.userAgent) ||
      "Pocket Mobile Device";

    const session: PocketDeviceSession = {
      id: newId("dev"),
      deviceName: inferredName.slice(0, 64),
      userAgent: input.userAgent?.slice(0, 200),
      tokenHash,
      createdAt: ts,
      lastSeenAt: ts,
      lastIp: input.remoteIp,
    };

    const existing = await this.loadDevices();
    await this.saveDevices([session, ...existing.slice(0, 49)]);

    const { tokenHash: _omit, ...publicSession } = session;
    return {
      deviceToken: rawDeviceToken,
      session: publicSession,
    };
  }

  async verifyDeviceToken(
    rawToken: string,
    remoteIp?: string,
  ): Promise<PublicPocketDeviceSession | null> {
    const clean = rawToken.trim();
    if (!clean.startsWith("swd_")) return null;
    const candidateBuf = Buffer.from(sha256Hex(clean), "hex");
    const devices = await this.loadDevices();

    for (const dev of devices) {
      if (dev.revokedAt) continue;
      const storedBuf = Buffer.from(dev.tokenHash, "hex");
      if (
        storedBuf.length === candidateBuf.length &&
        timingSafeEqual(storedBuf, candidateBuf)
      ) {
        const now = Date.now();
        const lastTouch = this.lastTouchById.get(dev.id) ?? 0;
        if (now - lastTouch > 30_000) {
          this.lastTouchById.set(dev.id, now);
          dev.lastSeenAt = nowIso();
          if (remoteIp) dev.lastIp = remoteIp;
          void this.saveDevices(devices).catch(() => {});
        }
        const { tokenHash: _omit, ...pub } = dev;
        return pub;
      }
    }
    return null;
  }

  async listDevices(): Promise<PublicPocketDeviceSession[]> {
    const devices = await this.loadDevices();
    return devices
      .filter((d) => !d.revokedAt)
      .map(({ tokenHash: _omit, ...pub }) => pub);
  }

  async revokeDevice(deviceId: string): Promise<boolean> {
    const devices = await this.loadDevices();
    const target = devices.find((d) => d.id === deviceId && !d.revokedAt);
    if (!target) return false;
    target.revokedAt = nowIso();
    await this.saveDevices(devices);
    return true;
  }
}

function inferDeviceLabelFromUserAgent(ua?: string): string | undefined {
  if (!ua) return undefined;
  if (/iPhone/i.test(ua)) return "iPhone Pocket";
  if (/iPad/i.test(ua)) return "iPad Pocket";
  if (/Android/i.test(ua)) return "Android Pocket";
  if (/Macintosh/i.test(ua)) return "Mac Browser";
  return "Mobile Browser";
}
