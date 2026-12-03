import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../app/engine.mjs";
import { Store } from "../app/store.mjs";
import { startServer } from "../app/server.mjs";
test("actual owner endpoint turns on a separate port, reads a signed board, refreshes and revokes without native work", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "as-test-phone-"));
  const e = new Engine(new Store(root), {
    diagnostics: () => ({}),
    close() {},
  });
  e.workspace.index = {
    profile: {
      active: true,
      id: "fixture",
      account: "fixture",
      policy: "local-retrieval",
    },
  };
  const app = await startServer({
    root,
    port: 0,
    engine: e,
    mobileOrigin: "",
    mobilePort: 0,
    backgroundNative: false,
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const owner = async (path, data) => {
    const r = await fetch(app.address + "/api/mobile/" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + app.admin },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  assert.equal((await owner("status", {})).enabled, false);
  await owner("configure", { origin: "https://mobile.example" });
  const gw = "http://127.0.0.1:" + (await owner("status", {})).port;
  const row = {
    action: "create",
    title: "First finding",
    brief: "A synthetic finding",
    repository: "test-project",
    base: "a".repeat(40),
    allowedFiles: "one.txt",
    deliveryId: "fixture-delivery-001",
  };
  await e.workBoard.mutate(row, null);
  const v = await owner("invite", {
    scope: { repositories: ["test-project"] },
  });
  const call = (p, k, method = "GET") =>
    fetch(gw + p, { method, headers: { authorization: "Bearer " + k } });
  const { token } = await (
    await call("/v1/pair", v.invite.split(" ")[2], "POST")
  ).json();
  assert.match(
    (await (await call("/v1/brief", token)).json()).brief,
    /First finding/,
  );
  await e.workBoard.mutate(
    { ...row, title: "Second finding", deliveryId: "fixture-delivery-002" },
    null,
  );
  assert.match(
    (await (await call("/v1/brief", token)).json()).brief,
    /Second finding/,
  );
  assert.equal((await call("/api/state", token)).status, 404);
  assert.equal(
    (
      await fetch(app.address + "/api/state", {
        headers: { authorization: "Bearer " + token },
      })
    ).status,
    401,
  );
  await owner("revoke", { id: v.id });
  assert.equal((await call("/v1/brief", token)).status, 401);
  await owner("configure", { origin: null });
  assert.equal((await owner("status", {})).enabled, false);
  assert.equal(e.modelCalls, 0);
});
