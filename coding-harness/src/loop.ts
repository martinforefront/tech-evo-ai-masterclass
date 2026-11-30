import { appendFile, mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { exec, execSync } from "node:child_process";

interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

async function sendMessages(conversation: Message[]) {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env["OPENROUTER_API_KEY"]!}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "deepseek/deepseek-v4-flash",
      max_tokens: 4000,
      messages: conversation,
    }),
  });
  const data = await response.json();

  if (!response.ok || !data.choices?.[0]?.message) {
    throw new Error(
      `OpenRouter HTTP ${response.status}: ${JSON.stringify(data)}`
    );
}

return data.choices[0].message.content;
}

const tools: Record<string, (input: any) => Promise<string>> = {
  read: ({ path }) => readFile(path, "utf8"),
  write: async ({ path, content }) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
    return `write: wrote ${content.length} bytes to ${path}`;
  },
  edit: async ({ path, oldText, newText }) => {
    const content = await readFile(path, "utf8");
    await writeFile(path, content.replace(oldText, newText), "utf8");
    return `edit: updated ${path}`;
  },
  bash: ({ command }) => new Promise((resolve) => {
    exec(command, (_error, stdout, stderr) => {
      resolve(`${stdout}${stderr}`.trim() || "(no output)");
    });
  }),
};

function extractToolCall(text: string): (() => Promise<string>) | null {
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("tool:")) continue;

    return async () => {
      try {
        const match = line.trim().match(/^tool:\s*(\w+)\((.*)\)$/);

        if (!match) {
          throw new Error("Invalid tool call format");
        }

        const name = match[1]!;
        if (!Object.hasOwn(tools, name)) {
          throw new Error(`Unknown tool: ${name}`);
        }

        const input = JSON.parse(match[2]!);
        const result = await tools[name]!(input);

        return `tool_result(${JSON.stringify(result)})`;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);

        return `tool_result(${JSON.stringify(`Error: ${message}`)})`;
      }
    };
  }

  return null;
}

const currentDate = new Date().toLocaleDateString("sv-SE");
const operatingSystem = process.platform;

let isGitRepository = false;

try {
  isGitRepository =
    execSync("git rev-parse --is-inside-work-tree", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() === "true";
} catch {
}

let projectInstructions = "";

try {
  projectInstructions = await readFile("AGENTS.md", "utf8");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    throw error;
  }
}

const systemPrompt = `You are a coding assistant operating inside a coding agent harness. Help users inspect files, run commands, and modify code.
<tools>
- read: Read a file's contents. Arguments: { "path": string }.
- write: Create or overwrite a file. Arguments: { "path": string, "content": string }.
- edit: Replace exact text in a file. oldText must appear exactly once. Arguments: { "path": string, "oldText": string, "newText": string }.
- bash: Run a shell command. Arguments: { "command": string, "timeout"?: number (ms) }.

When you want to use a tool, reply with exactly one line in the format:
tool: NAME({"arg": "value"})
Use compact single-line JSON with double quotes. After you receive a tool_result(...) message, continue the task. If no tool is needed, just respond normally with your answer.
</tools>

<project_instructions>
${projectInstructions}
</project_instructions>

<environment>
Current date: ${currentDate}
Operating system: ${operatingSystem}
Working directory is inside a Git repository: ${isGitRepository}
</environment>

<cwd>
${process.cwd().replace(/\\/g, "/")}
</cwd>
`;

const conversation: Message[] = [];
const sessionsDirectory = "sessions";
await mkdir(sessionsDirectory, { recursive: true });

let sessionLog = join(
  sessionsDirectory,
  `session-${crypto.randomUUID()}.jsonl`
);
let sessionNamed = false;

async function recordMessage(message: Message): Promise<void> {
  await appendFile(sessionLog, JSON.stringify(message) + "\n", "utf8");
  conversation.push(message);
}

await recordMessage({ role: "system", content: systemPrompt });
console.log(`Session log: ${sessionLog}`);

async function nameSession(prompt: string): Promise<void> {
  const baseName = prompt
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/g, "") || "session";

  let suffix = 1;

  while (true) {
    const candidate = join(
      sessionsDirectory,
      `${baseName}${suffix === 1 ? "" : `-${suffix}`}.jsonl`
    );

    try {
      await writeFile(candidate, "", { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        suffix++;
        continue;
      }
      throw error;
    }

    await rename(sessionLog, candidate);
    sessionLog = candidate;
    sessionNamed = true;
    console.log(`Session log: ${sessionLog}`);
    return;
  }
}

function startThinkingCow(): () => void {
  if (!process.stdout.isTTY) {
    return () => {};
  }

  const frames = [
    [" ^__^", " (oo)", " (__)___", "  |    |~", "  ||--||"],
    [" ^__^", " (oo)", " (o_)___", "  |    |⌁", "  ||--||"],
    [" ^__^", " (--)", " (__)___", "  |    |~", "  ||--||"],
    [" ^__^", " (oo)", " (_o)___", "  |    |⌁", "  ||--||"],
  ];

  let frame = 0;
  let stopped = false;

  function draw(): void {
    const cow = frames[frame % frames.length]!;

    process.stdout.write(
      "\x1b[H\x1b[2J" +
      [
        "Cowding Agent",
        "",
        ...cow,
        "",
        "Muu! Jag funderar…",
      ].join("\n")
    );

    frame++;
  }
  process.stdout.write("\x1b[?1049h\x1b[?25l");

  draw();
  const timer = setInterval(draw, 300);

  function stop(): void {
    if (stopped) return;
    stopped = true;

    clearInterval(timer);
    process.stdout.write("\x1b[?25h\x1b[?1049l");
    process.off("SIGINT", onInterrupt);
    process.off("exit", stop);
  }

  function onInterrupt(): void {
    stop();
    process.exit(130);
  }

  process.once("SIGINT", onInterrupt);
  process.once("exit", stop);

  return stop;
}

async function runLoop(prompt: string): Promise<void> {
  if (!sessionNamed) {
    await nameSession(prompt);
  }

  await recordMessage({ role: "user", content: prompt });

 while (true) {
  const stopCow = startThinkingCow();
  let reply: string;

  try {
    reply = await sendMessages(conversation);
  } finally {
    stopCow();
  }

  await recordMessage({ role: "assistant", content: reply });
  console.log(reply);


    const toolCall = extractToolCall(reply);
    if (toolCall === null) break;

    const output = await toolCall();
    await recordMessage({ role: "user", content: output });

    console.log(
      output.length > 1000
        ? output.slice(0, 1000) +
          "\n... [kortat; hela resultatet finns i loggen]"
        : output
    );
  }
}

process.stdin.setEncoding("utf8");
process.stdout.write("> ");

for await (const chunk of process.stdin as AsyncIterable<string>) {
  const prompt = chunk.trim();

  if (prompt) {
    await runLoop(prompt);
  }

  process.stdout.write("> ");
}
console.error(JSON.stringify(conversation));
