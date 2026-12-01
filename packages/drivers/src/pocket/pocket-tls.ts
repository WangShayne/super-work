// Pocket Local Root CA + Automatic SAN Leaf TLS Provisioner (macOS LibreSSL & OpenSSL 3/4 compatible).
// Generates a persistent 10-year local Root CA once (`pocket-root-ca.crt`) and a <=365-day X.509 v3
// server leaf certificate (`pocket-server.crt`) covering `localhost`, `127.0.0.1`, and all current
// LAN / Tailscale IPv4 interfaces so Android Chrome & iOS Safari can install Pocket as a standalone HTTPS PWA.

import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { isPrivateLanIpv4, isTailscaleIpv4 } from "./pocket-pairing-manager.ts";

export interface PocketTlsBundle {
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  sanIps: string[];
}

export function collectLocalPocketSanIps(
  interfacesOverride?: ReturnType<typeof networkInterfaces>,
): string[] {
  const nets = interfacesOverride ?? networkInterfaces();
  const ips = new Set<string>(["127.0.0.1"]);
  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      const fam = String(info.family);
      if ((fam !== "IPv4" && fam !== "4") || info.internal) continue;
      if (isTailscaleIpv4(info.address) || isPrivateLanIpv4(info.address)) {
        ips.add(info.address);
      }
    }
  }
  return Array.from(ips).sort();
}

async function runOpenSsl(args: string[], cwd: string): Promise<{ ok: boolean; stderr: string }> {
  try {
    const proc = Bun.spawn(["openssl", ...args], {
      cwd,
      stdout: "ignore",
      stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text(),
    ]);
    return { ok: code === 0, stderr: stderr.trim() };
  } catch (err) {
    return { ok: false, stderr: err instanceof Error ? err.message : String(err) };
  }
}

export async function ensurePocketTlsBundle(
  tlsDir: string,
  sanIpsInput?: string[],
): Promise<PocketTlsBundle | null> {
  await mkdir(tlsDir, { recursive: true });
  const sanIps = Array.from(
    new Set(["127.0.0.1", ...(sanIpsInput ?? collectLocalPocketSanIps())]),
  ).sort();

  const caKeyPath = join(tlsDir, "pocket-root-ca.key");
  const caCertPath = join(tlsDir, "pocket-root-ca.crt");
  const caSerialPath = join(tlsDir, "pocket-root-ca.srl");
  const serverKeyPath = join(tlsDir, "pocket-server.key");
  const serverCsrPath = join(tlsDir, "pocket-server.csr");
  const serverCertPath = join(tlsDir, "pocket-server.crt");
  const sanMetaPath = join(tlsDir, "pocket-server-sans.json");

  // 1. Ensure persistent Root CA exists
  if (!existsSync(caKeyPath) || !existsSync(caCertPath)) {
    const caConfPath = join(tlsDir, "ca-openssl.cnf");
    await writeFile(
      caConfPath,
      [
        "[req]",
        "distinguished_name = dn",
        "x509_extensions = v3_ca",
        "prompt = no",
        "[dn]",
        "O = super-work",
        "CN = super-work Pocket Local Root CA",
        "[v3_ca]",
        "basicConstraints = critical, CA:TRUE, pathlen:0",
        "keyUsage = critical, digitalSignature, keyCertSign, cRLSign",
        "subjectKeyIdentifier = hash",
      ].join("\n"),
      "utf8",
    );

    const genKey = await runOpenSsl(["genrsa", "-out", caKeyPath, "2048"], tlsDir);
    if (!genKey.ok) {
      await rm(caConfPath, { force: true }).catch(() => {});
      return null;
    }
    await chmod(caKeyPath, 0o600).catch(() => {});

    const genCa = await runOpenSsl(
      [
        "req",
        "-x509",
        "-new",
        "-nodes",
        "-key",
        caKeyPath,
        "-sha256",
        "-days",
        "3650",
        "-out",
        caCertPath,
        "-config",
        caConfPath,
        "-extensions",
        "v3_ca",
      ],
      tlsDir,
    );
    await rm(caConfPath, { force: true }).catch(() => {});
    if (!genCa.ok) return null;
  }

  // 2. Check if existing leaf certificate already covers exact SAN IPs and is not near expiry
  let needsLeafRegen = !existsSync(serverKeyPath) || !existsSync(serverCertPath);
  if (!needsLeafRegen && existsSync(sanMetaPath)) {
    try {
      const meta = JSON.parse(await readFile(sanMetaPath, "utf8")) as {
        sanIps?: string[];
        issuedAtMs?: number;
      };
      const sameIps = JSON.stringify(meta.sanIps ?? []) === JSON.stringify(sanIps);
      const freshEnough =
        typeof meta.issuedAtMs === "number" &&
        Date.now() - meta.issuedAtMs < 300 * 24 * 60 * 60_000;
      if (!sameIps || !freshEnough) needsLeafRegen = true;
    } catch {
      needsLeafRegen = true;
    }
  } else {
    needsLeafRegen = true;
  }

  if (needsLeafRegen) {
    const leafConfPath = join(tlsDir, "leaf-openssl.cnf");
    const sanLines = [
      "DNS.1 = localhost",
      ...sanIps.map((ip, idx) => `IP.${idx + 1} = ${ip}`),
    ];
    await writeFile(
      leafConfPath,
      [
        "[req]",
        "distinguished_name = dn",
        "req_extensions = v3_req",
        "prompt = no",
        "[dn]",
        "O = super-work",
        "CN = super-work Pocket Command Center",
        "[v3_req]",
        "basicConstraints = critical, CA:FALSE",
        "keyUsage = critical, digitalSignature, keyEncipherment",
        "extendedKeyUsage = serverAuth",
        "subjectAltName = @alt_names",
        "[alt_names]",
        ...sanLines,
      ].join("\n"),
      "utf8",
    );

    if (!existsSync(serverKeyPath)) {
      const genLeafKey = await runOpenSsl(["genrsa", "-out", serverKeyPath, "2048"], tlsDir);
      if (!genLeafKey.ok) {
        await rm(leafConfPath, { force: true }).catch(() => {});
        return null;
      }
      await chmod(serverKeyPath, 0o600).catch(() => {});
    }

    const genCsr = await runOpenSsl(
      ["req", "-new", "-key", serverKeyPath, "-out", serverCsrPath, "-config", leafConfPath],
      tlsDir,
    );
    if (!genCsr.ok) {
      await rm(leafConfPath, { force: true }).catch(() => {});
      return null;
    }

    // Validity MUST be <= 398 days for iOS Safari & modern Chromium leaf cert policies!
    const signLeaf = await runOpenSsl(
      [
        "x509",
        "-req",
        "-in",
        serverCsrPath,
        "-CA",
        caCertPath,
        "-CAkey",
        caKeyPath,
        "-CAcreateserial",
        "-CAserial",
        caSerialPath,
        "-out",
        serverCertPath,
        "-days",
        "365",
        "-sha256",
        "-extfile",
        leafConfPath,
        "-extensions",
        "v3_req",
      ],
      tlsDir,
    );
    await rm(leafConfPath, { force: true }).catch(() => {});
    await rm(serverCsrPath, { force: true }).catch(() => {});
    if (!signLeaf.ok) return null;

    await writeFile(
      sanMetaPath,
      JSON.stringify({ sanIps, issuedAtMs: Date.now() }, null, 2),
      "utf8",
    );
  }

  const [caCertPem, serverCertPem, serverKeyPem] = await Promise.all([
    readFile(caCertPath, "utf8"),
    readFile(serverCertPath, "utf8"),
    readFile(serverKeyPath, "utf8"),
  ]);

  return {
    caCertPem,
    serverCertPem,
    serverKeyPem,
    sanIps,
  };
}
