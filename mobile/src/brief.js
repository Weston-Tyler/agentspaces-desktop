// Reader for the existing ui/coordinator.js portableBrief() export.
// Text is a point-in-time document. It cannot authenticate a sender or grant work.
export const LIMIT = 256 * 1024;
export function parseBrief(input) {
  if (
    typeof input !== "string" ||
    input.length > LIMIT ||
    new TextEncoder().encode(input).length > LIMIT ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(input)
  )
    throw Error("Choose a plain-text handoff under 256 KiB.");
  const raw = input.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const lines = raw.split("\n");
  const match =
    /^AgentSpaces · (Portfolio|Program|Project|Workstream) handoff$/.exec(
      lines[0],
    );
  const date = lines[1]?.slice(6);
  if (
    !match ||
    !lines[1]?.startsWith("As of ") ||
    !date ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString() !== date ||
    !lines[2]?.startsWith("Objective · ")
  )
    throw Error(
      "This file is not a supported Coordinator handoff. On Desktop, choose Download scope handoff.",
    );
  const marks = ["Work", "Open decisions", "Report references"].map((title) =>
    lines.flatMap((line, i) =>
      line === title && lines[i - 1] === "" ? [i] : [],
    ),
  );
  if (
    marks.some((m) => m.length !== 1) ||
    !(marks[0][0] < marks[1][0] && marks[1][0] < marks[2][0])
  )
    throw Error(
      "The handoff has ambiguous or missing sections. Export a fresh brief.",
    );
  const [a, b, c] = marks.map((m) => m[0]);
  return {
    raw,
    scope: match[1],
    date,
    objective: lines[2].slice(12),
    context: lines.slice(3, a).join("\n").trim(),
    work: lines
      .slice(a + 1, b)
      .join("\n")
      .trim(),
    decisions: lines
      .slice(b + 1, c)
      .join("\n")
      .trim(),
    reports: lines
      .slice(c + 1)
      .join("\n")
      .trim(),
  };
}
export function followUp(b, note) {
  const text = note.trim();
  if (!text || text.length > 2000)
    throw Error("Write a note of 1 to 2,000 characters.");
  return [
    "AgentSpaces · Follow-up note",
    b.scope + " brief · " + b.date,
    "",
    text,
  ].join("\n");
}
