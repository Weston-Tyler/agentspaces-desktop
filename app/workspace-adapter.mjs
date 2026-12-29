import { REMOTE_HOST, executesHere, sshAliasForHost } from "./remote-host.mjs";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  scanWorkspace,
  compareWorktrees,
  inspectWorkspaceFile,
} from "./workspace-reader.mjs";
// The remote reader is shipped with each request. Require its expected
// response for this host and operation before the caller replaces any index.
function matchesRequest(value, request, host) {
  if (!value || value.error || value.modelCalls !== 0) return false;
  if (request.action === "inspect")
    return value.source?.host === host && value.source.path === request.node.path &&
      value.source.sha256 === request.node.hash && typeof value.text === "string";
  if (request.action === "compare")
    return value.left?.id === request.left.id && value.right?.id === request.right.id &&
      value.left?.head === request.left.head && value.right?.head === request.right.head &&
      Array.isArray(value.changedFiles);
  return value.schema === 1 && value.host === host &&
    Array.isArray(value.nodes) && value.nodes.every(n => n?.host === host) &&
    value.nodes.some(n => n.kind === "host" && n.id === "host:" + host) &&
    Array.isArray(value.edges) && Array.isArray(value.coverage?.limits) &&
    typeof value.complete === "boolean";
}

export class WorkspaceAdapter {
  constructor(host = "local") {
    if (!["local", REMOTE_HOST].includes(host))
      throw new Error("Unsupported workspace host");
    this.host = host;
    this.abort = new AbortController();
  }
  async call(request) {
    if (executesHere(this.host))
      return request.action === "compare"
        ? compareWorktrees(request)
        : request.action === "inspect"
          ? inspectWorkspaceFile(request)
          : scanWorkspace({ ...request, signal: this.abort.signal });
    const source = readFileSync(
      new URL("./workspace-reader.mjs", import.meta.url),
      "utf8",
    ).replace(/^export /gm, "");
    const script =
      source +
      "\nconst request=" +
      JSON.stringify(request) +
      ';\ntry{console.log(JSON.stringify(await (request.action==="compare"?compareWorktrees(request):request.action==="inspect"?inspectWorkspaceFile(request):scanWorkspace(request))));}catch(e){console.log(JSON.stringify({error:e.message}));process.exitCode=1;}';
    return new Promise((yes, no) => {
      const child = spawn(
        "ssh",
        [sshAliasForHost(this.host), "node", "--input-type=module", "-"],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      this.child = child;
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let output = "", bytes = 0, finished = false;
      const timeout = setTimeout(() => {
        fail("Workspace read timed out; prior index preserved");
      }, 65000);
      const finish = () => {
        finished = true;
        clearTimeout(timeout);
        if (this.child === child) this.child = undefined;
      };
      const fail = (message) => {
        if (finished) return;
        finish();
        no(new Error(message));
        child.kill();
      };
      const unavailable = () => fail("SSH workspace reader unavailable");
      const invalid = "Remote workspace read failed";
      for (const stream of [child, child.stdin, child.stdout, child.stderr])
        stream.on("error", unavailable);
      child.stderr.resume();
      child.stdout.on("data", (data) => {
        if (finished) return;
        bytes += data.byteLength;
        if (bytes > 24 * 1024 * 1024) return fail("Workspace response exceeds budget");
        try {
          output += decoder.decode(data, { stream: true });
        } catch {
          fail(invalid);
        }
      });
      child.on("close", (code, signal) => {
        if (finished) return;
        finish();
        if (code !== 0 || signal || this.abort.signal.aborted) return no(new Error(invalid));
        try {
          const result = JSON.parse(output + decoder.decode());
          if (matchesRequest(result, request, this.host)) return yes(result);
        } catch {
          // A parse error can include remote content. Keep it out of diagnostics.
        }
        no(new Error(invalid));
      });
      try {
        child.stdin.end(script);
      } catch {
        unavailable();
      }
    });
  }
  scan(scope, cwdHints = [], continuation = {}) {
    return this.call({
      ...continuation,
      action: "scan",
      scope: { ...scope, host: this.host },
      cwdHints,
    });
  }
  compare(left, right) {
    if (left.host !== this.host || right.host !== this.host)
      throw new Error(
        "Cross-host ancestry is not qualified; compare observed hashes instead",
      );
    return this.call({ action: "compare", left, right });
  }
  inspect(node) {
    if (node.host !== this.host) throw new Error("Host mismatch");
    return this.call({ action: "inspect", node });
  }
  close() {
    this.abort.abort();
    this.child?.kill();
  }
}
