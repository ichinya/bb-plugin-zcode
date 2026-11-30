import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { desktopVersion } from "./zcode-installation.mjs";

const refreshAfter = 60 * 60 * 1000;
const retryAfter = 60 * 1000;
const pending = new Map();
const retryAt = new Map();
const maxBytes = 10 * 1024 * 1024;

async function getJson(url, signal, fetchImpl) {
  const response = await fetchImpl(url, { signal, redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Model catalog unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Model catalog exceeds size limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function validCatalog(value) {
  const rules = value?.config?.providerConfigRules?.providerRules;
  return value?.schemaVersion === 1 && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    Array.isArray(value.config.modelConfigRules?.modelRules) && Array.isArray(rules) && rules.length > 0 &&
    rules.every(rule => typeof rule.providerId === "string" && rule.providerId &&
      Array.isArray(rule.config?.builtinModelIds) && rule.config.builtinModelIds.every(id => typeof id === "string" && id));
}

async function readCatalog(file) {
  try {
    const stat = await fs.stat(file);
    if (stat.size > maxBytes) return null;
    const value = JSON.parse(await fs.readFile(file, "utf8"));
    return validCatalog(value) ? { value, mtime: stat.mtimeMs } : null;
  } catch { return null; }
}

async function refresh(file, bundledRevision, version, platform, fetchImpl) {
  const fallback = await readCatalog(file);
  const usable = fallback && fallback.value.revision >= bundledRevision;
  const cached = usable ? { file, source: "cache", revision: fallback.value.revision } : null;
  if (usable && Date.now() - fallback.mtime < refreshAfter) return cached;
  if ((retryAt.get(file) ?? 0) > Date.now()) return cached;
  let temporary;
  try {
    const signal = AbortSignal.timeout(3_000);
    const query = new URLSearchParams({ app_version: version, platform });
    const configs = await getJson(`https://zcode.z.ai/api/v1/client/configs?${query}`, signal, fetchImpl);
    const url = new URL(configs?.data?.configs?.builtin_provider_config_json);
    if (configs.code !== 0 || url.origin !== "https://cdn-zcode.z.ai" || url.username || url.password ||
        url.search || url.hash || !/^\/zcode\/config\/[\w.-]+\.json$/.test(url.pathname)) {
      throw new Error("Unrecognized ZCode catalog URL");
    }
    const catalog = await getJson(url, signal, fetchImpl);
    if (!validCatalog(catalog) || catalog.revision < bundledRevision || (usable && catalog.revision < fallback.value.revision)) {
      throw new Error("Incompatible ZCode catalog");
    }
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    temporary = `${file}-${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(catalog), { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, file);
    return { file, source: "cache", revision: catalog.revision };
  } catch {
    retryAt.set(file, Date.now() + retryAfter);
    return cached;
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

// Desktop namespaces catalogs by endpoint, platform and app version.
const endpointDirectory = "endpoint-" + createHash("sha256").update("https://zcode.z.ai").digest("hex").slice(0, 32);

export async function resolveModelCatalog(dataDir, env, fetchImpl = fetch) {
  const override = env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE;
  if (override) return { file: override, source: "custom", revision: (await readCatalog(override))?.value.revision ?? null };
  const entry = env.ZCODE_NATIVE_ENTRY;
  if (!entry) return null;
  const bundledFile = path.join(path.dirname(path.dirname(entry)), "config/provider/zcode-builtin.json");
  const bundled = await readCatalog(bundledFile);
  let selected = bundled && { file: bundledFile, source: "bundle", revision: bundled.value.revision };
  const version = desktopVersion(entry);
  if (!version) return selected;
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch] ?? process.arch;
  const target = platform + "-" + arch;
  const storage = env.ZCODE_STORAGE_DIR || process.env.ZCODE_STORAGE_DIR ||
    path.join(env.ZCODE_DATA_BASE_DIR || process.env.ZCODE_DATA_BASE_DIR || os.homedir(), ".zcode");
  const desktopFile = path.join(storage, "v2/runtime/provider", target, version, endpointDirectory, "zcode-builtin.json");
  const desktop = await readCatalog(desktopFile);
  if (desktop && (!selected || desktop.value.revision >= selected.revision)) {
    selected = { file: desktopFile, source: "desktop", revision: desktop.value.revision };
  }
  if (!dataDir) return selected;
  const file = path.join(dataDir, "zcode/catalog", target + "-" + version + ".json");
  let task = pending.get(file);
  if (!task) {
    task = refresh(file, bundled?.value.revision ?? 0, version, target, fetchImpl).finally(() => pending.delete(file));
    pending.set(file, task);
  }
  const cached = await task;
  return cached && (!selected || cached.revision > selected.revision) ? cached : selected;
}

export async function withModelCatalog(dataDir, env, fetchImpl = fetch) {
  if (env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE) return env;
  const catalog = await resolveModelCatalog(dataDir, env, fetchImpl);
  return catalog ? { ...env, ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog.file } : env;
}
