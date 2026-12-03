import test from "node:test";
import assert from "node:assert/strict";
import { MobilePairing, mobileHttp } from "../app/mobile-pairing.mjs";
import { createServer } from "node:http";
function fixture() {
  let now = 10;
  const repos = ["one", "two"];
  const e = {
    clock: () => now,
    store: { data: {}, save() {} },
    workspace: {
      index: { profile: { active: true, id: "p", account: "user" } },
    },
    workBoard: {
      group: "board",
      view: () => ({
        groupId: "board",
        coverage: {},
        items: repos.map((r) => ({
          entryId: r,
          hash: r,
          status: "open",
          results: [],
          value: { repository: r, title: r + " only" },
        })),
      }),
      decisions: () => ({ items: [] }),
      artifacts: () => ({ items: [] }),
    },
  };
  const service = new MobilePairing(e, "https://phone.example");
  return { e, service, repos, advance: (n) => (now += n) };
}
test("only one selected scope, one exchange, hashed storage, fresh projection after restart and durable revocation", () => {
  const { service: s, repos, e } = fixture();
  for (const scope of [
    {},
    { repositories: [] },
    { repositories: ["one", "two"] },
    { repositories: ["absent"] },
  ])
    assert.throws(() => s.invite(scope));
  const { invite, id } = s.invite({ repositories: ["one"] });
  const code = invite.split(" ")[2];
  assert(!JSON.stringify(e.store.data).includes(code));
  const { token } = s.exchange(code);
  assert(!JSON.stringify(e.store.data).includes(token));
  assert.throws(() => s.exchange(code));
  assert.match(s.read(token), /one only/);
  assert.doesNotMatch(s.read(token), /two only/);
  const restarted = new MobilePairing(e, "https://phone.example");
  assert.match(restarted.read(token), /one only/);
  e.workspace.index.profile.account = "other";
  assert.throws(() => restarted.read(token));
  e.workspace.index.profile.account = "user";
  repos.shift();
  assert.throws(() => restarted.read(token));
  repos.unshift("one");
  restarted.revoke(id);
  assert.throws(() => s.read(token));
});
test("invites and grants expire and changing the gateway origin invalidates access", () => {
  const { service: s, e, advance } = fixture();
  const issue = () => s.invite({ repositories: ["one"] }).invite.split(" ")[2];
  const old = issue();
  advance(300001);
  assert.throws(() => s.exchange(old));
  const { token } = s.exchange(issue());
  assert.throws(() => new MobilePairing(e, "https://else.example").read(token));
  advance(30 * 86400000 + 1);
  assert.throws(() => s.read(token));
});
test("gateway exposes only exchange and read, never accepts caller-selected scope", async (t) => {
  const { service: s } = fixture(),
    server = createServer(mobileHttp(s));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const root = "http://127.0.0.1:" + server.address().port;
  const call = (path, bearer, method = "GET") =>
    fetch(root + path, {
      method,
      headers: { Authorization: "Bearer " + bearer },
    });
  const code = s.invite({ repositories: ["one"] }).invite.split(" ")[2];
  const ex = await call("/v1/pair", code, "POST");
  assert.equal(ex.status, 200);
  const { token } = await ex.json();
  assert.equal((await call("/v1/brief", token)).status, 200);
  assert.equal((await call("/v1/brief", code)).status, 401);
  for (const [p, m] of [
    ["/", "GET"],
    ["/api/state", "GET"],
    ["/v1/brief?scope=two", "GET"],
    ["/v1/brief", "POST"],
  ])
    assert.equal((await call(p, token, m)).status, 404);
});
