import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
const hostId = z.string().min(1);
const profilePath = z.string().max(4096);
const profile = z.object({ profilePath });
const installation = z.object({ version: z.string(), executable: z.string() });
const profileId = z.string().uuid();
const family = z.enum(["zai", "bigmodel"]);
export const accountStatus = z.object({
  active: z.union([profileId, z.literal("desktop")]).nullable(),
  desktop: z.enum(["connected", "signed-out", "unavailable"]),
  profiles: z.array(z.object({ id: profileId, family, label: z.string().max(80), email: z.string().max(160), name: z.string().max(160), updatedAt: z.number(), authorization: z.enum(["saved", "expired", "unavailable"]), expiresAt: z.number().nullable() })).max(20),
  flow: z.object({ id: profileId, family, accountId: profileId.nullable(), phase: z.enum(["starting", "pending", "ready", "cancelled", "expired", "failed"]), url: z.string().max(8192).nullable(), expiresAt: z.number().nullable(), error: z.string().max(80).nullable() }).nullable(),
});
export const desktopInstallation = z.object({
  phase: z.enum(["idle", "resolving", "downloading", "verifying", "installing", "installed", "failed"]),
  downloaded: z.number().nonnegative(), total: z.number().nonnegative(),
  version: z.string().nullable(), entry: z.string().nullable(), error: z.string().nullable(),
});
export const desktopStatus = desktopInstallation.extend({
  currentVersion: z.string().nullable(), currentEntry: z.string().nullable(),
  previewVersion: z.string().nullable().optional(), previewError: z.boolean().optional(), latestVersion: z.string().nullable(), releaseError: z.string().nullable(),
  updateAvailable: z.boolean(), canUpdate: z.boolean(), customPath: z.boolean(),
});
export const acpStatus = z.object({
  target: z.string().nullable(),
  current: installation.extend({ source: z.enum(["custom", "managed", "path"]) }).nullable(),
  currentError: z.string().nullable(),
  managed: installation.nullable(),
  latest: z.object({ version: z.string(), ready: z.boolean() }).nullable(),
  releaseError: z.string().nullable(),
  releasesUrl: z.string(),
});
const catalogInfo = z.object({
  source: z.enum(["custom", "desktop", "cache", "bundle"]),
  revision: z.number().int().nonnegative().nullable(),
}).nullable();
export const modelCheck = z.object({ catalog: catalogInfo, modelCount: z.number().int().nonnegative().nullable() });
export const acpRpcContract = defineRpcContract({
  "auth.status": { input: z.object({ hostId }), output: accountStatus },
  "auth.start": { input: z.object({ hostId, family, accountId: profileId.optional(), label: z.string().trim().max(80).optional() }), output: accountStatus },
  "auth.cancel": { input: z.object({ hostId, flowId: profileId }), output: accountStatus },
  "auth.activate": { input: z.object({ hostId, accountId: z.union([profileId, z.literal("desktop")]).nullable() }), output: accountStatus },
  "auth.delete": { input: z.object({ hostId, accountId: profileId }), output: accountStatus },
  "zcode.getProfile": { input: z.object({ hostId }), output: profile },
  "zcode.setProfile": { input: z.object({ hostId, profilePath }), output: profile },
  "acp.hosts": { input: z.object({}), output: z.object({ hosts: z.array(z.object({ id: hostId, name: z.string(), connected: z.boolean() })) }) },
  "acp.status": { input: z.object({ hostId, refresh: z.boolean() }), output: acpStatus },
  "zcode.install": { input: z.object({ hostId, upgrade: z.boolean().optional(), preview: z.boolean().optional() }), output: desktopInstallation },
  "zcode.installStatus": { input: z.object({ hostId, refresh: z.boolean().optional() }), output: desktopStatus },
  "zcode.checkModels": { input: z.object({ hostId }), output: modelCheck },
  "zcode.refreshModels": { input: z.object({ hostId }), output: z.object({ ok: z.literal(true) }) },
  "acp.install": { input: z.object({ hostId }), output: installation },
  "acp.useManaged": { input: z.object({ hostId }), output: z.object({ ok: z.literal(true) }) },
});
export const acpHostContract = defineRpcContract({
  accountStatus: { input: z.object({ acpCommand: z.string(), nativeEntry: z.string() }), output: accountStatus },
  accountLogin: { input: z.object({ family, accountId: profileId.optional(), label: z.string().trim().max(80).optional() }), output: accountStatus },
  accountCancel: { input: z.object({ flowId: profileId }), output: accountStatus },
  accountActivate: { input: z.object({ accountId: z.union([profileId, z.literal("desktop")]).nullable() }), output: accountStatus },
  accountDelete: { input: z.object({ accountId: profileId }), output: accountStatus },
  getProfile: { input: z.object({}), output: profile },
  setProfile: { input: profile, output: profile },
  acpStatus: { input: z.object({ acpCommand: z.string(), refresh: z.boolean() }), output: acpStatus },
  catalogInfo: { input: z.object({ nativeEntry: z.string() }), output: catalogInfo },
  desktopInstall: { input: z.object({ nativeEntry: z.string(), upgrade: z.boolean().optional(), preview: z.boolean().optional() }), output: desktopInstallation },
  desktopInstallStatus: { input: z.object({ nativeEntry: z.string(), refresh: z.boolean().optional() }), output: desktopStatus },
  acpInstall: { input: z.object({}), output: installation },
});
