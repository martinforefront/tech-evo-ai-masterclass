import { emitKeypressEvents } from "node:readline";

const frames = [
  [" ^__^", " (oo)", " (__)___", "  |    |~", "  ||--||"],
  [" ^__^", " (oo)", " (o_)___", "  |    |⌁", "  ||--||"],
  [" ^__^", " (--)", " (__)___", "  |    |~", "  ||--||"],
  [" ^__^", " (oo)", " (_o)___", "  |    |⌁", "  ||--||"],
];

const width = 52;
let frame = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let stopped = false;

function row(text = ""): string {
  return `│${text.padEnd(width)}│`;
}

function draw(): void {
  const cow = frames[frame % frames.length]!;
  const spinner = ["⠋", "⠙", "⠹", "⠸"][frame % 4];

  const screen = [
    `╭${"─".repeat(width)}╮`,
    row("  Cowding Agent"),
    `├${"─".repeat(width)}┤`,
    row(),
    row(`  ${cow[0]}`),
    row(`  ${cow[1]}       ╭────────────────────────╮`),
    row(`  ${cow[2]}    │ Muu! Jag funderar…      │`),
    row(`  ${cow[3]}    ╰────────────────────────╯`),
    row(`  ${cow[4]}`),
    row(),
    `├${"─".repeat(width)}┤`,
    row(`  ${spinner} Kon tänker — detta är en demo`),
    row("  Tryck Q eller Ctrl+C för att avsluta"),
    `╰${"─".repeat(width)}╯`,
  ];


  process.stdout.write("\x1b[H" + screen.join("\r\n"));
  frame++;
}

function stop(): void {
  if (stopped) return;
  stopped = true;

  if (timer) clearInterval(timer);

  process.stdin.setRawMode(false);
  process.stdin.pause();


  process.stdout.write("\x1b[?25h\x1b[?1049l");
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("Kör demon direkt i en interaktiv terminal.");
  process.exitCode = 1;
} else {
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  process.stdout.write("\x1b[?1049h\x1b[2J\x1b[?25l");

  process.stdin.on("keypress", (_text, key) => {
    if (
      key.name === "q" ||
      (key.ctrl && key.name === "c")
    ) {
      stop();
    }
  });

  process.on("SIGTERM", stop);
  process.on("exit", stop);

  draw();
  timer = setInterval(draw, 300);
}