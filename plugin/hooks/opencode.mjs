// t3-pstack for OpenCode. OpenCode runs every plugin in its config's plugins
// folder in every session, and T3 Code starts it as `opencode serve` with no
// T3 marker in its environment, so the gate session-start.sh reads for the
// other hosts cannot see T3 here. T3 marks the session instead: it puts its
// orchestration section in the system prompt only when it attached its MCP
// tools, which the routing text names (docs/OPENCODE.md). So this plugin
// appends session-start.sh's text to a session whose system prompt holds that
// section, and adds the plugin's skills, which no folder OpenCode scans on its
// own holds, because OpenCode skills have no namespace. Under Orca's markers
// it does nothing, and orca-pstack's own plugin acts. The installer writes
// plugins/t3-pstack.js, which re-exports this module's default from the
// installed copy.
//
// OpenCode 1.x reads `server` and OpenCode 2.x reads `setup`. 1.x calls
// `setup` too, with no `ctx.session`, so `setup` leaves 1.x to `server`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// The heading of T3 Code's orchestration instructions (provider-core's
// orchestrationInstructions.ts). tests/opencode-e2e.test.mjs checks that a
// real T3 thread still sends it.
export const T3_HEADING = "## T3 Code orchestration";

const inOrca = (env) => Boolean(env.ORCA_AGENT_SESSION_ID || env.ORCA_PANE_KEY);

function sessionStartText() {
  const [command, args] =
    process.platform === "win32"
      ? ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "hooks/session-start.ps1"), "opencode"]]
      : ["sh", [join(root, "hooks/session-start.sh"), "opencode", root]];
  try {
    return execFileSync(command, args, { encoding: "utf8" });
  } catch (err) {
    // OpenCode fails the turn when a system hook throws, where the other
    // hosts only report a hook that failed.
    console.error(`t3-pstack: the session-start hook failed: ${err.message}`);
    return "";
  }
}

// One text per session, read at its first request, so the system prompt
// stays the same for the whole session.
const texts = new Map();
function textFor(sessionID, system) {
  if (!system.includes(T3_HEADING)) return "";
  if (!texts.has(sessionID)) texts.set(sessionID, sessionStartText());
  return texts.get(sessionID);
}

// Each skill as OpenCode 2.x's own loader reads a SKILL.md: the body without
// its frontmatter, and hidden from the model when the frontmatter sets
// `disable-model-invocation`.
function skills() {
  const dir = join(root, "skills");
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        (entry.isDirectory() || (entry.isSymbolicLink() && statSync(join(dir, entry.name), { throwIfNoEntry: false })?.isDirectory())) &&
        existsSync(join(dir, entry.name, "SKILL.md")),
    )
    .map(({ name: id }) => {
      const path = join(dir, id, "SKILL.md");
      const [, frontmatter, content] = readFileSync(path, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
      const data = Bun.YAML.parse(frontmatter);
      return { id, name: data.name, description: data.description, ...(data["disable-model-invocation"] === true && { autoinvoke: false }), path, content };
    });
}

const server = async () => {
  if (inOrca(process.env)) return {};
  return {
    config: async (config) => {
      config.skills ??= {};
      config.skills.paths = [...(config.skills.paths ?? []), join(root, "skills")];
    },
    "experimental.chat.system.transform": async ({ sessionID }, output) => {
      const text = textFor(sessionID, output.system.join("\n"));
      if (text) output.system.push(text);
    },
  };
};

const setup = async (ctx) => {
  if (!ctx.session || inOrca(process.env)) return;
  await ctx.skill.transform((editor) => skills().forEach((skill) => editor.add(skill)));
  await ctx.session.hook("context", (event) => {
    const text = textFor(event.sessionID, event.system.map((part) => part.text).join("\n"));
    if (text) event.system.push({ type: "text", text });
  });
};

export default { id: "t3-pstack", server, setup };
