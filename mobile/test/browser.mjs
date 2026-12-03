import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { portableBrief } from "../../ui/coordinator.js";
const fixture = portableBrief({
  level: "Workstream",
  observedAt: Date.UTC(2026, 4, 2),
  objective: "Keep <script>literal</script>",
  role: "lead",
  authority: "Local export",
  partial: true,
  work: [],
  decisions: [],
  reports: [{ name: "Result", id: "r1", digest: "abc" }],
});
const files = {
  "/": "index.html",
  "/runtime.js": "runtime.js",
  "/app.css": "app.css",
  "/brand.svg": "brand.svg",
};
const s = createServer(async (q, r) => {
  const f = files[q.url];
  if (!f) {
    r.writeHead(404).end();
    return;
  }
  const ext = f.split(".").pop();
  r.setHeader(
    "content-type",
    {
      html: "text/html",
      js: "text/javascript",
      css: "text/css",
      svg: "image/svg+xml",
    }[ext],
  );
  r.end(await readFile(new URL("../www/" + f, import.meta.url)));
});
await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_BIN || undefined,
  });
  for (const width of [320, 390, 412, 768]) {
    const ctx = await browser.newContext({
      viewport: { width, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const origin = "http://127.0.0.1:" + s.address().port;
    p.on("request", (r) => assert.equal(new URL(r.url()).origin, origin));
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "share", {
        value: async (data) => {
          window.testNote = data.text;
        },
      });
    });
    await p.goto(origin);
    await p.getByRole("button", { name: "Try an example brief" }).click();
    await p.getByText("Example / Project brief").waitFor();
    await p.locator("#close").click();
    await ctx.setOffline(true);
    await p
      .locator("#file")
      .setInputFiles({
        name: "bad.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("hi"),
      });
    await p
      .getByRole("status")
      .filter({ hasText: "not a supported" })
      .waitFor();
    await p
      .locator("#file")
      .setInputFiles({
        name: "handoff.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(fixture),
      });
    await p
      .getByRole("heading", { name: "Keep <script>literal</script>" })
      .waitFor();
    await p.getByRole("button", { name: "Evidence", exact: true }).click();
    await p
      .getByText("Result [r1] SHA-256 abc", { exact: true })
      .first()
      .waitFor();
    await p.getByLabel("Write a follow-up").fill("Verify the fix.");
    await p.locator("#share").click();
    await p.waitForFunction(() => window.testNote?.includes("Verify the fix."));
    assert(!(await p.evaluate(() => window.testNote)).includes("SHA-256"));
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await p.locator("#close").click();
    assert.equal(await p.locator("#original").textContent(), "");
    assert.equal(await p.locator("#note").inputValue(), "");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log(
    "Passed at 320, 390, 412, and 768 px. Verified example, malformed file, offline Desktop import, literal text, tabs, note-only share payload and discard.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => s.close(resolve));
}
