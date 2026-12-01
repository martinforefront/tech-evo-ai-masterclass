import { appendFile, mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { exec, execSync } from "node:child_process";
import OpenAI from "openai";

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env["OPENROUTER_API_KEY"],
});

async function sendMessages(
  conversation: Message[],
  onText: (text: string) => void
): Promise<OpenAI.Chat.Completions.ChatCompletionMessage> {
  const stream = await client.chat.completions.create({
    model: "deepseek/deepseek-v4-flash",
    max_tokens: 4000,
    messages: conversation,
    tools: toolDefinitions,
    stream: true,
  });

  const message: OpenAI.Chat.Completions.ChatCompletionMessage & {
    reasoning?: string;
    reasoning_details?: unknown[];
  } = {
    role: "assistant",
    content: null,
    refusal: null,
  };

  const calls = new Map<
    number,
    OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall
  >();

  let finishReason: string | null = null;

  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    if (!choice) continue;

    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }

    const delta = choice.delta as typeof choice.delta & {
      reasoning?: string | null;
      reasoning_details?: unknown[];
    };

    if (delta.content) {
      message.content = (message.content ?? "") + delta.content;
      onText(delta.content);
    }

    if (delta.refusal) {
      message.refusal = (message.refusal ?? "") + delta.refusal;
    }

    // Bevara OpenRouters eventuella reasoning-fält i konversationen.
    if (delta.reasoning) {
      message.reasoning = (message.reasoning ?? "") + delta.reasoning;
    }

    if (delta.reasoning_details) {
      (message.reasoning_details ??= []).push(...delta.reasoning_details);
    }

    for (const part of delta.tool_calls ?? []) {
      let call = calls.get(part.index);

      if (!call) {
        call = {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        };
        calls.set(part.index, call);
      }

      if (part.id) call.id = part.id;
      if (part.function?.name) {
        call.function.name += part.function.name;
      }
      if (part.function?.arguments) {
        call.function.arguments += part.function.arguments;
      }
    }
  }

  if (finishReason !== "stop" && finishReason !== "tool_calls") {
    throw new Error(
      `Svaret avslutades inte normalt: ${finishReason ?? "avbruten ström"}`
    );
  }

  if (calls.size > 0) {
    message.tool_calls = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => call);

    for (const call of message.tool_calls) {
      if (!call.id || !call.function.name) {
        throw new Error("Ofullständigt verktygsanrop i strömmen.");
      }
    }
  }

  return message;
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

const toolDefinitions: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Read a file's contents.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write",
      description: "Create or overwrite a file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit",
      description: "Replace exact text in a file. oldText must appear exactly once.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          oldText: { type: "string" },
          newText: { type: "string" },
        },
        required: ["path", "oldText", "newText"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "bash",
      description: "Run a shell command.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
];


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

const args = process.argv.slice(2);

if (
  args.length > 0 &&
  (args.length !== 2 || args[0] !== "--resume" || !args[1])
) {
  throw new Error(
    "Usage: node coding-harness/src/loop.ts [--resume <session.jsonl>]"
  );
}

const resumePath = args[1];
const conversation: Message[] = [];
const sessionsDirectory = "sessions";

await mkdir(sessionsDirectory, { recursive: true });

let sessionLog =
  resumePath ??
  join(sessionsDirectory, `session-${crypto.randomUUID()}.jsonl`);

let sessionNamed = Boolean(resumePath);

async function recordMessage(message: Message): Promise<void> {
  await appendFile(sessionLog, JSON.stringify(message) + "\n", "utf8");
  conversation.push(message);
}

if (resumePath) {
  const text = await readFile(resumePath, "utf8");
  const pendingCalls = new Set<string>();

  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;

    let message: Message;

    try {
      const parsed = JSON.parse(line);

      if (
        !parsed ||
        typeof parsed !== "object" ||
        !["system", "user", "assistant", "tool"].includes(parsed.role)
      ) {
        throw new Error("Ogiltigt meddelande");
      }

      message = parsed as Message;
    } catch {
      throw new Error(`Ogiltig sessionslogg på rad ${index + 1}.`);
    }

    if (message.role === "tool") {
      if (!pendingCalls.delete(message.tool_call_id)) {
        throw new Error(
          `Verktygsresultat utan matchande anrop på rad ${index + 1}.`
        );
      }
    } else {
      if (pendingCalls.size > 0) {
        throw new Error(
          `Verktygsresultat saknas före rad ${index + 1}.`
        );
      }

      if (message.role === "assistant") {
        for (const call of message.tool_calls ?? []) {
          pendingCalls.add(call.id);
        }
      }
    }

    conversation.push(message);
  }

  if (conversation.length === 0) {
    throw new Error("Sessionsloggen är tom.");
  }

  if (pendingCalls.size > 0) {
    throw new Error(
      "Sessionen avbröts innan alla verktygsresultat sparades. " +
      "Den här versionen kan bara återuppta loggar utan väntande verktygsanrop."
    );
  }

  // Separera nästa JSON-objekt om filens sista rad saknar radbrytning.
  if (!text.endsWith("\n")) {
    await appendFile(sessionLog, "\n", "utf8");
  }

  const loadedMessages = conversation.length;

  await recordMessage({
    role: "system",
    content: `${systemPrompt}

<session_resumed>
This session has been resumed from a saved conversation.
The current instructions and environment above supersede older system context.
Previous messages and tool results are historical records.
Files on disk may have changed since those results were recorded.
Read relevant files again before relying on their contents or editing them.
Do not repeat previous actions unless the current request requires it.
</session_resumed>`,
  });

  console.log(`Återupptog ${loadedMessages} meddelanden.`);
} else {
  await recordMessage({ role: "system", content: systemPrompt });
}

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
      let reply: OpenAI.Chat.Completions.ChatCompletionMessage;
      let printedText = false;

    try {
      reply = await sendMessages(conversation, (text) => {
        stopCow();
        process.stdout.write(text);
        printedText = true;
      });
    } finally {
      stopCow();

      if (printedText) {
        process.stdout.write("\n");
      }
    }

    await recordMessage(reply);

    const calls = reply.tool_calls ?? [];
    if (calls.length === 0) break;

    for (const call of calls) {
      let output: string;

      console.log(`tool_call: ${JSON.stringify(call)}`);

      try {
        if (call.type !== "function") {
          throw new Error(`Unsupported tool type: ${call.type}`);
        }

        const { name, arguments: args } = call.function;

        if (!Object.hasOwn(tools, name)) {
          throw new Error(`Unknown tool: ${name}`);
        }

        const input = JSON.parse(args);
        output = await tools[name]!(input);
      } catch (error) {
        output = `Error: ${
          error instanceof Error ? error.message : String(error)
        }`;
      }

      await recordMessage({
        role: "tool",
        tool_call_id: call.id,
        content: output,
      });

      console.log(
        output.length > 1000
          ? output.slice(0, 1000) +
              "\n... [kortat; hela resultatet finns i loggen]"
          : output
      );
    }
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
