import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const filename = "profile-path.json";

export function readProfilePath(dataDir) {
  if (!dataDir) return "";
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dataDir, filename), "utf8"));
    if (typeof value !== "string" || (value && !path.isAbsolute(value))) throw new Error("Invalid saved ZCode profile path");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

export function saveProfilePath(dataDir, input) {
  const value = input.trim();
  if (value && (!path.isAbsolute(value) || !fs.statSync(path.join(value, ".zcode", "v2"), { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error("Choose an absolute profile directory containing .zcode/v2");
  }
  const profilePath = value && path.normalize(value);
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, filename);
  const temp = file + "." + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(profilePath), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  return { profilePath };
}

export function profileEnvironment(dataDir) {
  const root = readProfilePath(dataDir);
  if (!root) return {};
  const storage = path.join(root, ".zcode");
  if (!fs.statSync(path.join(storage, "v2"), { throwIfNoEntry: false })?.isDirectory()) throw new Error("Configured ZCode profile is missing");
  const secretFile = path.join(root, "credential-secret");
  return {
    ZCODE_DATA_BASE_DIR: root,
    ZCODE_STORAGE_DIR: storage,
    ZCODE_ACP_STATE_DIR: path.join(root, "acp-state"),
    ...(fs.statSync(secretFile, { throwIfNoEntry: false })?.isFile() && { ZCODE_CREDENTIAL_SECRET_FILE: secretFile }),
  };
}
