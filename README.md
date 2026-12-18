# Zyra

Zyra is a local coding agent for the terminal and desktop. It works in your project directory, can inspect and edit files, runs checks, and keeps chats and project context local.

The agent engine, provider transports, session handling, and terminal components are maintained as local [Zyra runtime source](src/runtime/README.md). Builds and installations do not use Pi packages.

## Install the TUI

Release installs are self-contained. You do not need Node.js, Bun, npm, or Pi on the machine running Zyra.

### Windows

Windows 10 or 11, x64:

```powershell
irm https://raw.githubusercontent.com/justelson/zyra/master/install.ps1 | iex
```

Open a new PowerShell or Command Prompt window, then run `zyra`. See [Windows TUI integration](docs/guides/windows-tui-integration.md) for the upcoming branded launch entry and terminal-icon behavior.

### macOS

Apple silicon and Intel Macs:

```bash
curl -fsSL https://raw.githubusercontent.com/justelson/zyra/master/install.sh | bash
```

The installer selects `macos-arm64` or `macos-x64` automatically and places the command in `~/.local/bin`.

### Linux

64-bit x86 Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/justelson/zyra/master/install.sh | bash
```

The installer places the command in `~/.local/bin`. Add that directory to `PATH` if the installer asks you to.

Every installer downloads one platform binary, verifies it against the release `SHA256SUMS`, and keeps versions side by side so an update does not partially replace a working install.

## Start

Run Zyra from the project you want it to work on:

```bash
cd path/to/your/project
zyra
```

On first run, connect either a ChatGPT/Codex subscription or an OpenAI API key:

```bash
zyra login subscription
zyra login api
```

API usage is billed separately by OpenAI. Credentials remain in Zyra's own local auth store at `~/.zyra/credentials/auth.json`; they are not copied into a project or release artifact.

Useful commands:

```bash
zyra                         # open a chat in the current project
zyra -p "explain this error" # one prompt, printed to the terminal
zyra resume                  # reopen a previous chat
zyra new --full-access       # start a chat without command or edit prompts
zyra new --auto-review       # let Zyra review commands and edits automatically
zyra new --edits-only        # allow edits but keep command approvals
zyra new --supervised        # start a chat that asks before risky tools
zyra threads                 # list local chats
zyra doctor                  # check the local setup
zyra --update                # install the latest release
```

Resumed chats keep their permission mode. An explicit startup flag overrides it for that chat; use `/access` to change it inside the TUI.

Type `/` or `/help` for the same command list. Type to filter, use arrows to move, and press Tab to complete. A space shows options. The picker includes `/login` and `/logout`. Use `/settings` for preferences, `/open` for Desktop tools, and `/agents` for agents and workflows. Older spellings still work. Project commands and `/skill:` entries appear as you type.

Use `/speed` for response speeds and `/thinking persistent` on models offering Persistent. `/chat settle` and `/chat reopen` update the shared inbox. Settled chats show a label in the status line and chat picker. During a reply you can use commands such as `/jobs`, `/chat info`, `/usage limits` and `/themes`. Actions requiring an idle chat explain when to retry.

When connected to Desktop, the terminal follows the Prompt prediction switch in Settings > Beta. Tab inserts an editable suggestion without sending it. With several choices, use the arrow keys or tap Tab then 1 to 5 to preview another. Esc hides suggestions and Tab restores them.

Project commands live in `.zyra/commands`; project skills can come from `.zyra/skills`, `.agents/skills`, or `.pi/skills`. See the [agents, skills, and workflows guide](docs/guides/subagents-workflows.md).

## Desktop

Native Windows, macOS, and Linux installers are published on the [GitHub Releases page](https://github.com/justelson/zyra/releases). Desktop and TUI use the same local chats and agent runtime.

Before installing, read the [privacy policy and installation changes](docs/privacy/zyra.md). Stable Windows Desktop adds Explorer actions, file-type icons and a per-user terminal launcher/PATH entry. Development previews use a separate profile and omit the stable Explorer/PATH integration.

Windows signing is pending a SignPath Foundation application; current Windows downloads are unsigned. See the [code signing policy](docs/security/code-signing.md) for the proposed approval process, build verification and attribution. If accepted, the project will acknowledge: "Free code signing provided by SignPath.io, certificate by SignPath Foundation."

## Roadmap

See the [public roadmap](docs/roadmap.md) for upcoming release targets, reported issues, proposed improvements, and how to add more fixes to the backlog. Plans stay separate from [shipped releases](https://github.com/justelson/zyra/releases).

## Build from source

Development requires Node.js 22.19 or newer and Bun 1.3.9.

```bash
git clone https://github.com/justelson/zyra.git
cd zyra
npm ci
npm run check:quick
npm run zyra
```

Build the standalone TUI for the current machine:

```bash
npm run release:tui
```

Explicit targets are `windows-x64`, `macos-arm64`, `macos-x64`, and `linux-x64`:

```bash
node scripts/build-tui-release.mjs --target=linux-x64
```

Desktop development:

`bun dev` in `desktop/` registers `zyra-dev-source` for the terminal. Run
`zyra-dev-source` from any project folder to open a new chat against the source
Desktop development profile, or `zyra-dev-source resume` to pick an existing dev
chat. It uses the current checkout and selects the dev namespace automatically.
A suffixed dev profile uses the same `ZYRA_DEV_INSTANCE_SUFFIX` in both terminals.
To register it without starting Desktop, run `bun run install:dev` at the repo root.
Installed Preview manages `zyra-dev`; Stable manages `zyra`. See
[Desktop-managed terminal updates](docs/development/terminal-dev-updates.md).

```bash
npm --prefix desktop ci
npm run ui:dev
```

Use the focused validation commands in [fast-validation.md](docs/development/fast-validation.md). Contribution and privacy rules are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Privacy and license

Chats, project memory, local profiles, and credentials stay local by default. Optional product analytics are disabled by default and exclude prompts, responses, files, paths, URLs, terminal content, account identity, and raw errors. See [product analytics](docs/architecture/product-analytics.md).

AI requests send the needed conversation and tool context to your selected providers and services. The [privacy policy](docs/privacy/zyra.md) explains external processing, optional analytics, automatic component downloads, retention and your controls. The Chrome companion has an additional [Browser privacy policy](docs/privacy/zyra-browser.md).

Copyright 2026 justelson. Zyra is licensed under [Apache 2.0](LICENSE). See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md) for packaged dependencies and assets.
