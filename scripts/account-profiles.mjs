import fs from "node:fs";
import path from "node:path";
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

export const PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const families = new Set(["zai", "bigmodel"]);
const digest = value => createHash("sha256").update(value).digest();
const rootFor = dataDir => path.join(dataDir, "accounts");
const bounded = (value, max = 160) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, max) : "";
function invalid() { throw new Error("invalid_profile"); }
function privateJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}-${randomUUID()}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" }); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
}

export function readProfiles(dataDir) {
  if (!dataDir) return { version: 1, active: "desktop", profiles: [] };
  try {
    const file = path.join(rootFor(dataDir), "index.json");
    if (fs.statSync(file).size > 128 * 1024) invalid();
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (value.version !== 1 || !Array.isArray(value.profiles) || value.profiles.length > 20 || (value.active !== null && value.active !== "desktop" && !PROFILE_ID.test(value.active))) invalid();
    const ids = new Set();
    const profiles = value.profiles.map(p => {
      if (!PROFILE_ID.test(p.id) || !PROFILE_ID.test(p.revision) || !families.has(p.family) || ids.has(p.id)) invalid();
      ids.add(p.id);
      return { id: p.id, revision: p.revision, family: p.family, label: bounded(p.label, 80), email: bounded(p.email), name: bounded(p.name), updatedAt: Number(p.updatedAt) || 0, accessExpiresAt: typeof p.accessExpiresAt === "number" && Number.isFinite(p.accessExpiresAt) && p.accessExpiresAt > 0 ? p.accessExpiresAt : null };
    });
    if (value.active && value.active !== "desktop" && !ids.has(value.active)) invalid();
    return { version: 1, active: value.active, profiles };
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, active: "desktop", profiles: [] };
    throw new Error("invalid_profile");
  }
}
function profileRoot(dataDir, id) {
  if (!PROFILE_ID.test(id)) invalid();
  return path.join(rootFor(dataDir), "profiles", id);
}
function storageEnvironment(base) {
  return {
    ZCODE_DATA_BASE_DIR: base,
    ZCODE_STORAGE_DIR: path.join(base, ".zcode"),
    ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: path.join(base, ".zcode/v2/provider_config.json"),
    ZCODE_CREDENTIAL_SECRET: "",
    ZCODE_CREDENTIAL_SECRET_FILE: path.join(base, "credential-secret"),
    ZCODE_ACP_STATE_DIR: path.join(base, "acp-state"),
  };
}
export function selectedAccountEnvironment(dataDir) {
  const index = readProfiles(dataDir);
  if (index.active === "desktop") return {};
  if (index.active === null) return storageEnvironment(path.join(rootFor(dataDir), "signed-out"));
  const profile = index.profiles.find(p => p.id === index.active);
  const base = path.join(profileRoot(dataDir, profile.id), profile.revision);
  // Corrupt/missing managed credentials fail closed; never charge Desktop's account.
  if (!fs.existsSync(path.join(base, ".zcode/v2/credentials.json")) || !fs.existsSync(path.join(base, "credential-secret"))) invalid();
  return storageEnvironment(base);
}

// This is ZCode's enc:v2:env format, consumed by the native CLI and Rust ACP.
// Only plugin-owned files are written. No Desktop credentials or app files change.
export function sealProfileValue(value, secret) {
  const key = digest(secret), iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `enc:v2:env:${digest(key).toString("hex").slice(0, 24)}:${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${bytes.toString("base64url")}`;
}
export function tokenExpiresAt(token) {
  // Expiry is a UI hint only. API responses remain the authority for access.
  try { const value = JSON.parse(Buffer.from(token.split(".")[1], "base64url")); return Number.isFinite(value.exp) && value.exp > 0 ? value.exp * 1000 : null; }
  catch { return null; }
}
function openProfileValue(value, secret) {
  if (!value) return "";
  const key = digest(secret), fields = value.split(":");
  if (fields.length !== 5 || fields.slice(0, 3).join(":") !== "enc:v2:env" || fields[3] !== digest(key).toString("hex").slice(0, 24)) invalid();
  const [iv, tag, payload] = fields[4].split(".").map(s => Buffer.from(s, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", key, iv); cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(payload), cipher.final()]).toString("utf8");
}
export function profileTokenStatus(dataDir, profile, now = Date.now()) {
  try {
    const base = path.join(profileRoot(dataDir, profile.id), profile.revision);
    const file = path.join(base, ".zcode/v2/credentials.json"), secretFile = path.join(base, "credential-secret");
    if (fs.statSync(file).size > 1024 * 1024 || fs.statSync(secretFile).size > 4096) invalid();
    const credentials = JSON.parse(fs.readFileSync(file, "utf8")), secret = fs.readFileSync(secretFile, "utf8");
    const access = openProfileValue(credentials[`oauth:${profile.family}:access_token`], secret);
    const jwt = openProfileValue(credentials.zcodejwttoken, secret);
    if (!access || !jwt) invalid();
    const dates = [profile.accessExpiresAt, tokenExpiresAt(access), tokenExpiresAt(jwt)].filter(n => typeof n === "number" && Number.isFinite(n) && n > 0);
    const expiresAt = dates.length ? Math.min(...dates) : null;
    return { authorization: expiresAt && expiresAt <= now ? "expired" : "saved", expiresAt };
  } catch { return { authorization: "unavailable", expiresAt: null }; }
}
export function activeProfileTokenStatus(dataDir, now = Date.now()) {
  const index = readProfiles(dataDir), profile = index.profiles.find(p => p.id === index.active);
  return profile ? profileTokenStatus(dataDir, profile, now) : null;
}
export function saveProfile(dataDir, { id, family, label = "", user, accessToken, jwt, refreshToken, accessExpiresAt = null }, signal) {
  if (!PROFILE_ID.test(id) || !families.has(family) || !user?.user_id || !accessToken || !jwt) invalid();
  const index = readProfiles(dataDir);
  if (!index.profiles.some(p => p.id === id) && index.profiles.length >= 20) throw new Error("profile_limit");
  const previous = index.profiles.find(p => p.id === id);
  if (previous && previous.family !== family) invalid();
  const revision = randomUUID(), base = path.join(profileRoot(dataDir, id), revision);
  const versioned = path.join(base, ".zcode/v2");
  signal?.throwIfAborted();
  fs.mkdirSync(versioned, { recursive: true, mode: 0o700 });
  try {
    const secret = randomBytes(48).toString("base64url");
    fs.writeFileSync(path.join(base, "credential-secret"), secret, { mode: 0o600, flag: "wx" });
    const identity = { id: user.user_id, username: bounded(user.name) || bounded(user.email) || bounded(user.user_id), displayName: bounded(user.name), rawProfile: { user_id: user.user_id, name: bounded(user.name), email: bounded(user.email) } };
    const raw = { "oauth:active_provider": family, [`oauth:${family}:access_token`]: accessToken, [`oauth:${family}:user_info`]: JSON.stringify(identity), zcodejwttoken: jwt, ...(refreshToken ? { [`oauth:${family}:refresh_token`]: refreshToken } : {}) };
    privateJson(path.join(versioned, "credentials.json"), Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, sealProfileValue(value, secret)])));
    // Device identity belongs to this host, shared by its isolated profiles.
    const deviceFile = path.join(rootFor(dataDir), "device.json");
    let device;
    try { device = JSON.parse(fs.readFileSync(deviceFile, "utf8")); } catch { device = { deviceMid: randomUUID() }; privateJson(deviceFile, device); }
    privateJson(path.join(versioned, "telemetry-state.json"), { deviceMid: device.deviceMid });
    const profile = { id, revision, family, label: bounded(label, 80) || previous?.label || bounded(user.name) || bounded(user.email) || family, email: bounded(user.email), name: bounded(user.name), updatedAt: Date.now(), accessExpiresAt };
    signal?.throwIfAborted();
    privateJson(path.join(rootFor(dataDir), "index.json"), { ...index, active: id, profiles: [...index.profiles.filter(p => p.id !== id), profile] });
    return profile;
  } catch (error) {
    if (path.dirname(path.resolve(base)) === path.resolve(profileRoot(dataDir, id))) fs.rmSync(base, { recursive: true, force: true });
    throw error;
  }
}
export function activateProfile(dataDir, id) {
  const index = readProfiles(dataDir);
  if (id !== null && id !== "desktop" && !index.profiles.some(p => p.id === id)) invalid();
  if (id === null) {
    const base = path.join(rootFor(dataDir), "signed-out");
    fs.mkdirSync(path.join(base, ".zcode/v2"), { recursive: true, mode: 0o700 });
    const key = path.join(base, "credential-secret");
    if (!fs.existsSync(key)) fs.writeFileSync(key, randomBytes(48).toString("base64url"), { mode: 0o600, flag: "wx" });
  }
  privateJson(path.join(rootFor(dataDir), "index.json"), { ...index, active: id });
}
export function deleteProfile(dataDir, id) {
  const index = readProfiles(dataDir);
  if (!index.profiles.some(p => p.id === id)) invalid();
  if (index.active === id) activateProfile(dataDir, null);
  const updated = readProfiles(dataDir);
  privateJson(path.join(rootFor(dataDir), "index.json"), { ...updated, profiles: updated.profiles.filter(p => p.id !== id) });
  const target = profileRoot(dataDir, id), parent = path.join(rootFor(dataDir), "profiles");
  if (fs.existsSync(target)) {
    const resolved = fs.realpathSync(target), parentResolved = fs.realpathSync(parent);
    if (path.dirname(resolved) !== parentResolved || fs.lstatSync(target).isSymbolicLink()) invalid();
    fs.rmSync(target, { recursive: true, force: true });
  }
}
