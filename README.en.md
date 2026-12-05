# DSH Tool Call Compatibility

English | [简体中文](README.md)

Fixes common empty-argument errors when third-party models such as GPT call built-in DeepSeek Harness (DSH) tools.

- `working_directory` reads the current directory when called with `{"cd":""}`.
- `subagent` and `subagent_fork` omit empty model-selection arguments so DSH can use its subagent defaults. If both a model and a provider are specified, an empty reasoning effort is also omitted.
- `pwsh`, `bash`, `write`, `edit`, and `apply_patch` use the current session permissions when a call includes a redundant sandbox permission request with a blank justification. Requests for broader permissions still go through DSH validation and approval.

## Settings preview

![Tool call compatibility settings in DSH](snapshot.png)

## Installation

Requires DSH `0.2.x` starting at `0.2.2-rc.5`. Tested on Desktop `0.2.2-rc.5`.

1. Open **Plugins → Add plugin** in the DSH sidebar. Enter this repository's GitHub URL, or download and extract the source and enter the absolute path to the plugin directory.
2. Click **Install**, then **Enable now**.
3. Open **Settings → Tool call compatibility** to configure the plugin.

## Third-party tool fallback

In **Settings → Tool call compatibility**, enable **Handle empty arguments in third-party tools** and click **Save**. This option is off by default and follows the same model and provider allowlists.

After a failed call, the plugin checks the tool schema and error message for empty optional arguments that can be omitted. If it identifies one, it removes the argument and retries at most once. For example, it can retry an image-generation call without an empty reference list when the tool explicitly says to omit it.

For `subagent` and `subagent_fork`, if DSH explicitly returns `child LLM route "<provider>/<model>" is not allowed for this Session`, the plugin removes that call's `provider` and `model`, preserves the prompt, reasoning effort, and other arguments, and retries once with the subagent's default route. This does not change session or global model settings or bypass sandbox approval.

## Allowlists

The model and provider allowlists each accept one exact ID or `/pattern/flags` regular expression per line, such as `/^gpt-/i`. Any rule can match within a list. An empty list matches all IDs; if both lists contain rules, both must match. Click **Save** to apply the rules to subsequent requests.
