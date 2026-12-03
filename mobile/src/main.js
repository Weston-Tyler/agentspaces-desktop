import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { parseBrief, followUp, LIMIT } from "./brief.js";
const $ = (id) => document.getElementById(id);
const example =
  "AgentSpaces · Project handoff\nAs of 2026-05-01T09:00:00.000Z\nObjective · Keep the installer choice on retry.\nIllustrative data. No workspace is connected.\n\nWork\nRetry test [example-1]\nInstaller · In review · 1 unresolved\n\nOpen decisions\nTest a second browser before release? [example-2]\n\nReport references\nretry-results.txt [example-3]\n";
const titles = {
  decisions: "Open decisions",
  work: "Work in progress",
  reports: "Report references",
};
let brief = null,
  generation = 0;
function pane(which) {
  for (const x of document.querySelectorAll("[data-pane]"))
    x.setAttribute("aria-pressed", String(x.dataset.pane === which));
  $("heading").textContent = titles[which];
  $("entries").textContent = brief[which] || "No entries in this export.";
}
function open(raw, sample) {
  brief = parseBrief(raw);
  $("kind").textContent =
    (sample ? "Example" : "Imported") + " / " + brief.scope + " brief";
  $("goal").textContent = brief.objective;
  $("time").textContent = "Snapshot · " + new Date(brief.date).toLocaleString();
  $("context").textContent = brief.context;
  $("original").textContent = brief.raw;
  $("notice").textContent = "";
  $("note").value = "";
  $("share").disabled = true;
  $("home").hidden = true;
  $("reader").hidden = false;
  pane("decisions");
  $("goal").focus();
}
$("example").onclick = () => {
  generation++;
  open(example, true);
};
$("file").onchange = async (e) => {
  const file = e.target.files[0],
    mine = ++generation;
  e.target.value = "";
  if (!file) return;
  try {
    if (file.size > LIMIT) throw Error("Choose a handoff under 256 KiB.");
    const raw = await file.text();
    if (mine === generation) open(raw, false);
  } catch (err) {
    if (mine === generation) $("notice").textContent = err.message;
  }
};
for (const x of document.querySelectorAll("[data-pane]"))
  x.onclick = () => pane(x.dataset.pane);
$("note").oninput = () => {
  $("share").disabled = !$("note").value.trim();
  $("shareStatus").textContent = "";
};
$("share").onclick = async () => {
  const mine = generation;
  try {
    const text = followUp(brief, $("note").value);
    if (Capacitor.isNativePlatform())
      await Share.share({ title: "AgentSpaces follow-up", text });
    else if (navigator.share)
      await navigator.share({ title: "AgentSpaces follow-up", text });
    else throw Error("Sharing unavailable");
  } catch {
    if (mine === generation)
      $("shareStatus").textContent =
        "Sharing cancelled or unavailable. Your draft is still here.";
  }
};
$("close").onclick = () => {
  generation++;
  brief = null;
  for (const id of [
    "kind",
    "goal",
    "time",
    "context",
    "original",
    "heading",
    "entries",
    "shareStatus",
    "notice",
  ])
    $(id).textContent = "";
  $("note").value = "";
  $("reader")
    .querySelectorAll("details")
    .forEach((n) => (n.open = false));
  $("reader").hidden = true;
  $("home").hidden = false;
  $("file").focus();
};
