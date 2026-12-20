# Configuration

Select the connected computer in plugin settings. Under **Accounts and sign-in**, click **Sign in** (or **Sign in to another account**), then **Open sign-in page**. Finish in your phone or computer browser. New chats, model discovery and quota checks on the selected computer use that account.

To use an existing machine profile, enter the absolute path to the directory containing `.zcode/v2` under **ZCode profile directory**, and click **Save profile**. New ACP processes, model discovery and quota checks use this profile on that computer. Clear the field and save to restore the default profile.

## Include ZCode MCP servers

Update the adapter to **0.3.9** or later on each target computer. In the plugin settings, enable **Include ZCode MCP servers** and start a new ZCode chat. Ask the agent to call `WaitForMcpServers` and list the available tools.

This setting defaults to off and applies to all computers. The adapter reads `mcp.servers` from the selected profile's `.zcode/cli/config.json` on the chat computer. It can start local stdio commands and connect to HTTP and SSE servers. Disabled entries are skipped. BB takes priority when names match. Project-level MCP files stay under ZCode's control.

## Select ZCode CLI

Open the model picker in a new BB thread and select **ZCode CLI**. The provider ID is `acp-zcode-cli`.

![ZCode CLI models grouped by their source prefixes](/screenshots/model-picker.png)

## Resume after a quota reset

When a prompt exhausts the five-hour or weekly Coding Plan quota, the plugin checks the reset time on the chat's machine. BB queues a continuation that you can cancel from the chat. The queue survives a BB restart. Between 5 and 15 seconds after the reset, BB continues accepted input or resends input the provider never accepted. Automatic continuation requires zcode-acp 0.3.4 or later. An unknown reset time leaves the turn available for manual retry. Each request can retry automatically up to four times.

## Choose the source before the model

| Source | Authorization and routing |
| --- | --- |
| Coding Plan · Z.ai / BigModel | Reuses the active Desktop account family and obtains temporary project tokens. |
| Start Plan · Z.ai / BigModel | Uses the Desktop sign-in and a verified, positive, unexpired model balance. It does not fall back to Coding Plan when unavailable. |
| Personal API connection, such as B.AI | Uses the connection already configured in ZCode. Each source retains its own identity. |

BB 0.49 displays a flat model list, so source names are included in row labels. Coding Plan and Start Plan appear first. Model availability comes from the native catalog and account service; an example screenshot is not a promise that the same models are available for every account.

Reasoning choices, such as **Low**, **High** and **Max**, come from the selected model. Changing reasoning keeps its model ID stable.

## Permissions and modes

| Choice | Native mode |
| --- | --- |
| Standalone default | `build`: ask before changes. |
| BB Accept edits | `edit`. It cannot be escalated to `yolo` by an environment override. |
| BB Full | `yolo`. |
| Explicit planning | `plan`, when selected through the adapter's configuration. |

ACP tool permissions offer **allow once** and **deny**. Permanent grants are not forwarded.

## Plugin page

The **zcode-acp · Rust** section shows the current/latest versions for the selected computer. **Install**, **Check for updates** and **Update** download a stable GitHub Release binary after SHA-256 verification. See [installation](./installation.md).

**ACP executable** (`acpCommand`): leave empty to use the plugin-managed installation on that computer, then `zcode-acp` from PATH, or enter a full path to the Rust binary (for example `D:\Tools\zcode-acp.exe`). It is used for chat, model discovery and quota commands. An explicit missing executable fails without falling back. Do not include arguments or shell quotes. After downloading, **Use installed ACP** can clear a custom override; this setting applies to all computers.

**ZCode CLI path** (`nativeEntry`):
Enter the full path to `resources/glm/zcode.cjs` on the machine running the agent,
for example `D:\Apps\ZCode\resources\glm\zcode.cjs`. Use the file path, without
shell quotes. Leave it empty for automatic discovery.

The plugin forwards it to **ZCode CLI** as `ZCODE_NATIVE_ENTRY`, including model
discovery. Quota inventory and collection use the same path. It is read for each
new command; re-registration is unnecessary. Restart an already running ACP
session and refresh the model/usage panel after changing installations.

Model, plan, reasoning and permissions remain chat options. Coding Plan and
Start Plan quotas are in **Provider usage**.

<figure class="screenshot">

![Earlier plugin page showing the ZCode installation path; ACP executable is now a separate field](/screenshots/provider-settings.png)

<figcaption>Earlier screenshot: current settings also include ACP executable. Model and permission controls remain in the chat.</figcaption>
</figure>

## Sign-in

Sign in through ZCode Desktop. The adapter reads its saved sign-in and refreshes short-lived project tokens in memory. Normal restarts do not require signing in through a browser again. If the saved account expires or is rejected, reconnect it in Desktop.

Do not run `zcode login` as an installation step. Do not copy account tokens into the plugin settings or commit account files.

## Optional environment overrides

Advanced overrides belong to the **environment of the agent host**. The plugin exposes the ACP executable and ZCode installation path. The CLI lists its supported flags:

```sh
zcode-acp --help
```

| Variable | Purpose |
| --- | --- |
| `ZCODE_NODE` | Path to the executable that runs the ZCode CLI. On Linux with BB AppImage, set this to the Node.js executable if `node` is outside the BB host’s `PATH`. `--node` takes precedence. |
| `ZCODE_NATIVE_ENTRY` | Absolute path to the installed `resources/glm/zcode.cjs` when automatic discovery fails. |
| `ZCODE_STORAGE_DIR` | Explicit Desktop storage directory; otherwise `.zcode` under the configured data base/home is used. |
| `ZCODE_DATA_BASE_DIR` | Base directory for the default `.zcode` storage location. |
| `ZCODE_ACP_STATE_DIR` | Adapter session root; default `~/.zcode-bridge/native-acp`. |
| `ZCODE_NATIVE_MODE` | `build`, `plan`, `edit` or `yolo`, within BB's permission limit. |
| `ZCODE_NATIVE_MEMORY` | `1` enables native memory for future sessions. Off by default to avoid background model requests. |

Restart existing ACP sessions after changing their environment. Windows session folders use a current-user ACL; POSIX folders use mode 0700. ACP sessions use `bb-native-*` IDs and never resume Desktop-owned tasks.
