import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { parseBrief, followUp, LIMIT } from "./brief.js";
import {
  SecureStorage,
  KeychainAccess,
} from "@aparajita/capacitor-secure-storage";
import { phoneClient } from "./paired.js";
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
let liveView = false;
function open(raw, sample, live = false) {
  const keepDraft = live && liveView;
  brief = parseBrief(raw);
  liveView = live;
  $("kind").textContent =
    (live ? "Live" : sample ? "Example" : "Imported") +
    " / " +
    brief.scope +
    " brief";
  $("goal").textContent = brief.objective;
  $("time").textContent = "Snapshot · " + new Date(brief.date).toLocaleString();
  $("context").textContent = brief.context;
  $("original").textContent = brief.raw;
  $("notice").textContent = "";
  if (!keepDraft) {
    $("note").value = "";
    $("share").disabled = true;
  }
  $("home").hidden = true;
  $("reader").hidden = false;
  pane("decisions");
  if (!keepDraft) $("goal").focus();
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
  liveView = false;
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

if (Capacitor.isNativePlatform()) {
  const c = phoneClient({
    http: (options) => CapacitorHttp.request(options),
    vault: {
      get: (key) => SecureStorage.get(key, false, false),
      set: (key, value) =>
        SecureStorage.set(
          key,
          value,
          false,
          false,
          KeychainAccess.whenUnlockedThisDeviceOnly,
        ),
      remove: (key) => SecureStorage.remove(key, false),
    },
  });
  let p = null,
    busy = false,
    last = 0;
  const status = (text) => ($("liveStatus").textContent = text);
  function render() {
    $("pairedHost").textContent = p
      ? "Paired with " + p.origin
      : "Read a project from your computer.";
    $("enroll").hidden = !!p;
    $("linked").hidden = !p;
    for (const id of ["pair", "refresh", "forget"]) $(id).disabled = busy;
  }
  async function read() {
    const mine = generation;
    last = Date.now();
    try {
      const raw = await c.refresh(p);
      if (mine !== generation) return;
      open(raw, false, true);
      status("Updated from Desktop.");
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        if (e.status === 401) p = null;
        if (liveView) $("close").click();
      }
      status(e.message + (liveView ? " Showing the previous snapshot." : ""));
    }
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      await fn();
    } catch {
      status(
        "Could not finish pairing or access secure storage. Check the invitation and try again.",
      );
    } finally {
      busy = false;
      render();
    }
  }
  $("live").hidden = false;
  $("pair").onclick = () =>
    run(async () => {
      const text = $("invite").value;
      $("invite").value = "";
      try {
        p = await c.pair(text);
      } catch (e) {
        status(e.message || "Pairing failed.");
        return;
      }
      $("enroll").open = false;
      await read();
    });
  $("refresh").onclick = () => run(read);
  $("forget").onclick = () =>
    run(async () => {
      await c.forget();
      p = null;
      if (liveView) $("close").click();
      status("Forgotten on this phone. Desktop can also revoke the grant.");
    });
  const initial = generation;
  run(async () => {
    p = await c.load();
    if (p && initial === generation && document.visibilityState === "visible")
      await read();
  });
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      p &&
      liveView &&
      Date.now() - last > 15000
    )
      run(read);
  });
}
