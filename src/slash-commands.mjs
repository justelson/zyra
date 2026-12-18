export { CODEX_MODES } from "./terminal-speeds.mjs";
export const STATUS_LINE_MODES = ["default", "minimal", "full", "off"];
export const NOTIFICATION_MODES = ["unfocused", "always", "off"];
export const INTERRUPT_MODES = ["steer", "queue"];
const menu = ["speed", "models", "thinking", "new", "chat", "access", "usage", "login", "logout", "jobs", "compact", "agents", "open", "settings", "themes", "help", "exit"];
// One public vocabulary for the picker and help. Older direct spellings still parse.
export const groups = {
  chat: { switch: "chat", info: "session", copy: "session copy", older: "older", settle: "chat settle", reopen: "chat reopen" },
  usage: { limits: "usage", resets: "codexresetlist", redeem: "codexresets" },
  agents: { list: "agents", run: "agent", subtask: "subtask", workflows: "workflows", workflow: "workflow", doctor: "agents doctor", import: "agents import claude" },
  open: { browser: "browser", files: "explore-files", changes: "diff-ui", details: "details-ui", resources: "resources", agents: "subagents-ui", terminal: "terminal-ui" },
  settings: { account: "auth", profile: "profile", memory: "memory", consolidate: "consolidate", web: "web", search: "websearch", fetch: "webfetch", notifications: "notifications", statusline: "statusline", interrupt: "interrupt", analytics: "analytics", diagnostics: "diagnostics", reload: "reload" },
};
const labels = {
  "chat switch": "switch chats", "chat info": "show thread details", "chat copy": "copy thread ID",
  "chat settle": "mark this chat settled", "chat reopen": "move back to active chats",
  "agents doctor": "check agent definitions", "agents import": "preview agent imports",
};
export function groupActions(name) {
  const entries = Object.hasOwn(groups, name) ? Object.entries(groups[name]) : [];
  return entries.map(([action, target]) => {
    const command = getSlashCommand(target.split(" ")[0]);
    return { action, target, description: labels[name + " " + action] || command.description,
      submitOnEnter: target === name || target.startsWith(name + " ") || (!["agent", "subtask", "workflow"].includes(target) && command.submitOnEnter === true) };
  });
}
export const ACCESS_MODES = ["supervised", "auto", "edits", "full"];

const slashCommands = [
  { name: "open", description: "open Desktop tools and files" },
  { name: "settings", description: "account, memory, web and terminal" },
  {
    name: "help",
    aliases: ["commands"],
    description: "show commands and shortcuts",
    submitOnEnter: true,
  },
  {
    name: "jobs",
    description: "view or stop running commands",
    panelLabel: "/jobs [stop cmd-id]",
    submitOnEnter: true,
  },
  {
    name: "agents",
    description: "agents, subtasks and workflows",
    panelLabel: "/agents [doctor|import claude]",
    submitOnEnter: false,
  },
  {
    name: "agent",
    description: "run or control a named child agent",
    panelLabel: "/agent <name> <task>",
    submitOnEnter: true,
  },
  {
    name: "subtask",
    description: "fork this chat into a focused child task",
    panelLabel: "/subtask <task>",
    submitOnEnter: true,
  },
  {
    name: "workflows",
    description: "inspect and manage workflow runs",
    submitOnEnter: true,
  },
  {
    name: "workflow",
    description: "run a saved workflow",
    panelLabel: "/workflow <name> [json args]",
    submitOnEnter: true,
  },
  {
    name: "compact",
    availableDuringTask: false,
    description: "summarize this chat to free context",
    panelLabel: "/compact [notes]",
    submitOnEnter: true,
    terminalState: "compacting",
  },
  {
    name: "consolidate",
    availableDuringTask: false,
    description: "consolidate Zyra memory",
    submitOnEnter: true,
    terminalState: "compacting",
  },
  {
    name: "diagnostics",
    description: "show local response timings",
    panelLabel: "/diagnostics [json]",
    inlineArgs: ["json"],
  },
  {
    name: "analytics",
    description: "view or change product analytics",
    panelLabel: "/analytics [status|on|off]",
    inlineArgs: ["status", "on", "off"],
  },
  {
    name: "statusline",
    aliases: ["status-line"],
    description: "edit the bottom status line",
    panelLabel: "/statusline [mode]",
    inlineArgs: STATUS_LINE_MODES,
  },
  {
    name: "notifications",
    aliases: ["notify"],
    description: "set terminal bell behavior",
    panelLabel: "/notifications [mode]",
    inlineArgs: NOTIFICATION_MODES,
  },
  {
    name: "interrupt",
    aliases: ["interupt", "interruption", "midrun", "mid-run"],
    description: "set mid-run Enter behavior",
    panelLabel: "/interrupt [steer|queue]",
    inlineArgs: INTERRUPT_MODES,
  },
  {
    name: "new",
    description: "start a fresh chat",
    submitOnEnter: true,
    availableDuringTask: false,
  },
  {
    name: "session",
    description: "project, model, usage, and thread ID",
    panelLabel: "/session [copy]",
    submitOnEnter: true,
  },
  {
    name: "chat",
    description: "switch, inspect, settle or reopen",
    submitOnEnter: false,
  },
  {
    name: "older",
    aliases: ["history"],
    description: "load the previous transcript page",
    submitOnEnter: true,
    availableDuringTask: false,
  },
  {
    name: "profile",
    description: "show or change speaking style",
    panelLabel: "/profile [name]",
    inlineArgs: ["auto", "concise", "friendly", "direct", "thoughtful", "playful"],
  },
  {
    name: "thinking",
    aliases: ["effort"],
    description: "choose a thinking level",
    panelLabel: "/thinking [level]",
  },
  {
    name: "speed",
    aliases: ["mode", "tier", "service-tier", "codex-mode"],
    description: "choose response speed",
    panelLabel: "/speed",
  },
  {
    name: "access",
    aliases: ["permissions"],
    description: "choose tool permissions",
    panelLabel: "/access [supervised|auto|edits|full]",
    inlineArgs: ACCESS_MODES,
  },
  {
    name: "themes",
    aliases: ["theme"],
    description: "pick a theme",
    panelLabel: "/themes [name]",
  },
  {
    name: "models",
    description: "choose a model",
    panelLabel: "/models [provider/model|refresh]",
  },
  {
    name: "memory",
    description: "toggle memory logging for this chat",
    submitOnEnter: true,
  },
  {
    name: "browser",
    description: "open Zyra Browser",
    panelLabel: "/browser [url|list|show] [--background]",
    submitOnEnter: true,
  },
  {
    name: "details-ui",
    description: "open graphical chat details",
    submitOnEnter: true,
  },
  {
    name: "explore-files",
    description: "open the graphical file explorer",
    panelLabel: "/explore-files [path]",
    submitOnEnter: true,
  },
  {
    name: "resources",
    description: "open graphical chat resources",
    submitOnEnter: true,
  },
  {
    name: "subagents-ui",
    aliases: ["agents-ui"],
    description: "open graphical agents and workflows",
    submitOnEnter: true,
  },
  {
    name: "diff-ui",
    description: "open graphical chat diffs",
    submitOnEnter: true,
  },
  {
    name: "terminal-ui",
    description: "open a graphical terminal",
    panelLabel: "/terminal-ui [path]",
    submitOnEnter: true,
  },
  {
    name: "web",
    description: "choose web tools",
    inlineArgs: ["all", "none", "websearch", "webfetch"],
    submitOnEnter: true,
  },
  {
    name: "websearch",
    aliases: ["web-search"],
    description: "toggle web search",
    panelLabel: "/websearch [on|off]",
    inlineArgs: ["on", "off"],
    submitOnEnter: true,
  },
  {
    name: "webfetch",
    aliases: ["web-fetch"],
    description: "toggle page fetching",
    panelLabel: "/webfetch [on|off]",
    inlineArgs: ["on", "off"],
    submitOnEnter: true,
  },
  {
    name: "auth",
    aliases: ["account"],
    description: "show or switch API/subscription",
    panelLabel: "/auth [subscription|api]",
    inlineArgs: ["subscription", "api"],
    submitOnEnter: true,
  },
  {
    name: "usage",
    aliases: ["codexusage"],
    description: "limits, reset times and credits",
    submitOnEnter: false,
  },
  {
    name: "codexresets",
    aliases: ["resets"],
    description: "select and redeem a banked Codex reset",
    submitOnEnter: true,
    availableDuringTask: false,
  },
  {
    name: "codexresetlist",
    aliases: ["resetlist"],
    description: "list banked Codex reset status and expiry",
    submitOnEnter: true,
  },
  {
    name: "login",
    availableDuringTask: false,
    description: "connect API or subscription",
    panelLabel: "/login [subscription|api]",
    inlineArgs: ["subscription", "api"],
    submitOnEnter: false,
  },
  {
    name: "logout",
    availableDuringTask: false,
    description: "disconnect API or subscription",
    panelLabel: "/logout [subscription|api]",
    inlineArgs: ["subscription", "api"],
    submitOnEnter: false,
  },
  {
    name: "reload",
    availableDuringTask: false,
    aliases: ["realod"],
    description: "reload Zyra from disk and resume",
    submitOnEnter: true,
  },
  {
    name: "exit",
    aliases: ["quit"],
    description: "exit Zyra",
    panelLabel: "/exit, /quit",
    submitOnEnter: true,
  },
];

const commandLookup = new Map();

for (const command of slashCommands) {
  const normalized = normalizeSlashCommand(command.name);
  commandLookup.set(normalized, command);
  for (const alias of command.aliases ?? []) {
    commandLookup.set(normalizeSlashCommand(alias), command);
  }
}

export function listSlashCommands() {
  return menu.map(name => commandLookup.get(name));
}

export function listSlashCommandSuggestions(prefix = "") {
  const query = normalizeSlashCommand(prefix);
  const entries = listSlashCommands().filter(c => c.name.startsWith(query))
    .map(c => ({ value: "/" + c.name, label: "/" + c.name, description: c.description, kind: "command", submitOnEnter: c.submitOnEnter === true }));
  if (query && !entries.length) {
    const alias = listSlashCommands().find(c => c.aliases?.some(a => a.startsWith(query)));
    if (alias) {
      const value = "/" + alias.aliases.find(a => a.startsWith(query));
      return [{ value, label: "/" + alias.name, description: alias.description, kind: "command", submitOnEnter: alias.submitOnEnter === true }];
    }
    for (const root of menu) {
      for (const item of groupActions(root)) {
        if (!item.action.startsWith(query) && !item.target.startsWith(query)) continue;
        const value = "/" + root + " " + item.action;
        entries.push({ value, label: value, description: item.description, kind: "command", submitOnEnter: item.submitOnEnter });
      }
    }
  }
  return entries;
}

export function getSlashCommand(command) {
  return commandLookup.get(normalizeSlashCommand(command));
}

export function parseSlashInput(input) {
  const text = String(input ?? "").trim();
  const [rawCommand, ...rest] = text.split(/\s+/);
  let commandName = normalizeSlashCommand(rawCommand);
  const action = groupActions(commandName).find(item => item.action === rest[0]?.toLowerCase());
  if (action) {
    const [target, ...args] = action.target.split(" ");
    commandName = target;
    rest.splice(0, 1, ...args);
  }
  return {
    text,
    rawCommand,
    commandName,
    command: getSlashCommand(commandName),
    arg: rest.join(" "),
  };
}

export function normalizeSlashCommand(command) {
  return String(command ?? "").trim().replace(/^\/+/, "").toLowerCase();
}
