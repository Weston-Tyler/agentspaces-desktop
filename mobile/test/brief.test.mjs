import { test } from "node:test";
import assert from "node:assert/strict";
import { portableBrief } from "../../ui/coordinator.js";
import { parseBrief, followUp, LIMIT } from "../src/brief.js";
const snapshot = {
  level: "Project",
  observedAt: Date.UTC(2026, 4, 1),
  objective: "Keep <beta> stable",
  role: "lead",
  authority: "Read only",
  partial: true,
  work: [
    {
      title: "Test retry",
      id: "w1",
      repository: "example",
      status: "ready",
      open: 1,
    },
  ],
  decisions: [{ title: "Ship?", requests: [{ id: "q1", hash: "abc" }] }],
  reports: [{ name: "Result", id: "r1", digest: "def" }],
};
const raw = portableBrief(snapshot);
test("reads real Desktop export with timestamp, work, decisions, hashes and partial coverage", () => {
  const b = parseBrief(raw);
  assert.equal(b.scope, "Project");
  assert.equal(b.date, "2026-05-01T00:00:00.000Z");
  assert.equal(b.objective, snapshot.objective);
  assert.match(b.work, /w1/);
  assert.match(b.decisions, /q1/);
  assert.match(b.reports, /SHA-256 def/);
  assert.match(b.context, /Coverage is partial/);
  assert.equal(b.raw, raw);
});
test("accepts CRLF, BOM, blank sections and all current scope levels", () => {
  for (const level of ["Portfolio", "Program", "Project", "Workstream"]) {
    const b = parseBrief(
      "\uFEFF" +
        portableBrief({
          ...snapshot,
          level,
          work: [],
          decisions: [],
          reports: [],
        }).replaceAll("\n", "\r\n"),
    );
    assert.equal(b.scope, level);
    assert.equal(b.reports, "");
  }
});
test("rejects unsupported input and oversized bytes", () => {
  for (const value of [
    "hi",
    raw.replace("Open decisions", "Missing"),
    raw.replace("2026-05", "2026-13"),
    raw + "\0",
    raw + "é".repeat(LIMIT / 2),
  ])
    assert.throws(() => parseBrief(value));
});
test("follow-up shares only scope, observation and manually written text", () => {
  const b = parseBrief(raw),
    s = followUp(b, "  Check a second browser  ");
  assert.match(s, /Project/);
  assert.match(s, /Check a second browser/);
  assert.doesNotMatch(s, /beta|Ship\?|w1|SHA-256/);
  for (const v of [" ", "x".repeat(2001)]) assert.throws(() => followUp(b, v));
});
