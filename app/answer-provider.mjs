import { answerPrompt } from './agent-evidence.mjs';
import { REMOTE_HOST, SSH_ALIAS, executesHere, sshAliasForHost } from "./remote-host.mjs";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { NATIVE_VERSION_PINS, qualifiedNativeVersion, reviewedLoginVersion } from './native-versions.mjs';

const activeNativeProcesses = new Set();
export const activeNativeProcessCount = () => activeNativeProcesses.size;

export const ANSWER_VERSION_PINS = NATIVE_VERSION_PINS;
const failure = (code, uncertainOutcome = false) =>
  Object.assign(new Error(code), { code, uncertainOutcome });
async function cleanupScratch(scratch) {
  const target = resolve(scratch),
    parent = resolve(tmpdir());
  if (
    dirname(target) !== parent ||
    !/^agentspaces-answer-[a-zA-Z0-9_-]+$/.test(basename(target))
  )
    throw new Error(
      "Refusing cleanup outside the allocated native answer directory",
    );
  await rm(target, { recursive: true, force: true });
}
function hostCheck(host) {
  if (!ANSWER_VERSION_PINS[host]) throw failure("unsupported_host");
}
export function collectNativeProcess(
  spawnProcess,
  command,
  args,
  { input = "", timeoutMs = 5000, limit = 65536, signal, onLine, cwd, preserveProcess = false, onProcessStart, onProcessClose, onProcessOutput } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure("cancelled"));
    let child,
      timer,
      output = "",
      pending = "",
      settled = false,
      dispatched = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) {
        if (!preserveProcess) child?.kill?.("SIGTERM");
        reject(error);
      } else resolve(result);
    };
    const abort = () => finish(failure("cancelled", dispatched));
    try {
      child = spawnProcess(command, args, {
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        ...(cwd ? { cwd } : {}),
      });
      if (preserveProcess) activeNativeProcesses.add(child);
      onProcessStart?.(child);
      child.on("error", () =>
        finish(failure("native_process_unavailable", dispatched)),
      );
      child.stderr?.on("data", () => {}); // Never retain native diagnostics or credentials.
      child.stdout.on("data", (chunk) => {
        try { onProcessOutput?.(chunk); } catch { return finish(failure("native_observer_failed", dispatched)); }
        if (settled) return;
        const value = chunk.toString("utf8");
        output += value;
        if (Buffer.byteLength(output, "utf8") > limit)
          return finish(failure("native_output_limit", dispatched));
        if (onLine) {
          pending += value;
          const lines = pending.split("\n");
          pending = lines.pop();
          try {
            for (const line of lines) if (line.trim()) onLine(line);
          } catch (error) {
            finish(error);
          }
        }
      });
      child.on("close", async (code, signal) => {
        activeNativeProcesses.delete(child);
        try { await onProcessClose?.({code,signal}); }
        catch { return finish(failure("native_cleanup_failed", dispatched)); }
        if (settled) return;
        try {
          if (onLine && pending.trim()) onLine(pending);
        } catch (error) {
          return finish(error);
        }
        finish(null, { output, code });
      });
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(
        () => finish(failure("native_timeout", dispatched)),
        timeoutMs,
      );
      child.stdin.on?.("error", () =>
        finish(failure("native_input_failed", dispatched)),
      );
      dispatched = Boolean(input);
      child.stdin.end(input);
    } catch {
      finish(failure("native_process_unavailable", dispatched));
    }
  });
}

const remoteProbe = `import {spawnSync} from 'node:child_process';
const run=(p,args)=>{const r=spawnSync(p,args,{encoding:'utf8',timeout:4000,maxBuffer:65536});return r.status===0?(r.stdout||r.stderr||'').trim():''};
console.log(JSON.stringify(['codex','claude'].map(provider=>({provider,version:run(provider,['--version']),authenticated:provider==='codex'?/Logged in/i.test(run('codex',['login','status'])):Boolean(process.env.ANTHROPIC_API_KEY),authentication:provider==='codex'?'native-status':'api-environment-presence'}))));`;

export async function detectAnswerProviders({
  host = "local",
  spawnProcess = spawn,
} = {}) {
  hostCheck(host);
  let records;
  if (!executesHere(host)) {
    try {
      const r = await collectNativeProcess(
        spawnProcess,
        "ssh",
        [sshAliasForHost(host), "node --input-type=module"],
        { input: remoteProbe, timeoutMs: 12000 },
      );
      records = r.code === 0 ? JSON.parse(r.output) : [];
    } catch {
      records = [];
    }
  } else {
    records = await Promise.all(
      ["codex", "claude"].map(async (provider) => {
        try {
          const version = await collectNativeProcess(spawnProcess, provider, ["--version"]);
          let authenticated = false;
          if (provider === "codex") {
            const status = await collectNativeProcess(spawnProcess, provider, [
              "login",
              "status",
            ]);
            // Native status prints success on stderr in some builds; exit 0 is authoritative.
            authenticated = status.code === 0;
          } else authenticated = Boolean(process.env.ANTHROPIC_API_KEY);
          return {
            provider,
            version: version.code === 0 ? version.output.trim() : "",
            authenticated,
          };
        } catch {
          return { provider, version: "", authenticated: false };
        }
      }),
    );
  }
  return ["codex", "claude"].map((provider) => {
    const r = records.find((row) => row.provider === provider) ?? {};
    const pin = ANSWER_VERSION_PINS[host][provider];
    const version =
      typeof r.version === "string" ? r.version.slice(0, 128) : "";
    const versionMatches = qualifiedNativeVersion(host, provider, version);
    return {
      provider,
      host,
      installed: Boolean(version),
      version,
      qualifiedVersion: pin,
      versionMatches,
      authenticated: r.authenticated === true,
      available: versionMatches && r.authenticated === true,
      authentication:
        provider === "claude"
          ? "API environment only; subscription credentials are not used"
          : "Native Codex authentication; no credentials collected",
      reason: !version
        ? "not_installed_or_host_unavailable"
        : !versionMatches
          ? "version_not_qualified"
          : !r.authenticated
            ? "authentication_required"
            : null,
    };
  });
}

function validateBudget(budget) {
  const bounds = {
    timeoutMs: 120000,
    inputChars: 32000,
    outputChars: 16000,
    maxOutputTokens: 2000,
  };
  for (const [key, maximum] of Object.entries(bounds)) {
    if (
      !Number.isInteger(budget?.[key]) ||
      budget[key] <= 0 ||
      budget[key] > maximum
    )
      throw failure("invalid_execution_budget");
  }
}
function nativeArgs(provider, scratch, budget, nativeLoginOnly=false) {
  if (provider === "claude")
    return [
      ...(nativeLoginOnly ? ["--safe-mode","--disable-slash-commands"] : ["--bare"]),
      "--print",
      "--output-format",
      "json",
      "--tools",
      "",
      "--no-session-persistence",
      ...(nativeLoginOnly ? [] : ["--max-budget-usd",String(budget.maxCostUsd)]),
      "--strict-mcp-config",
    ];
  const args = [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "-C",
    scratch,
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    'history.persistence="none"',
    "-c",
    "mcp_servers={}",
  ];
  for (const feature of [
    "hooks",
    "shell_tool",
    "unified_exec",
    "apps",
    "plugins",
    "browser_use",
    "computer_use",
    "image_generation",
    "view_image",
    "shell_snapshot",
    "skill_mcp_dependency_install",
  ])
    args.push("--disable", feature);
  args.push("-");
  return args;
}

// Constant SSH command; the prompt is passed over stdin to the native binary, never in argv.
function remoteAnswerScript(provider, prompt, budget) {
  const payload = Buffer.from(
    JSON.stringify({ provider, prompt, budget }),
  ).toString("base64");
  return `import {spawn} from 'node:child_process';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
const p=JSON.parse(Buffer.from('${payload}','base64').toString());
if(p.provider==='claude'&&!process.env.ANTHROPIC_API_KEY){process.exit(78)}
const scratch=await mkdtemp(join(tmpdir(),'agentspaces-answer-'));
const args=(${nativeArgs.toString()})(p.provider,scratch,p.budget);
const child=spawn(p.provider,args,{cwd:scratch,stdio:['pipe','pipe','pipe']});
child.stdout.pipe(process.stdout);child.stderr.resume();
child.on('error',async()=>{await rm(scratch,{recursive:true,force:true});process.exit(127)});
child.on('close',async code=>{await rm(scratch,{recursive:true,force:true});process.exit(code??1)});
child.stdin.end(p.prompt);`;
}

export class NativeAnswerProvider {
  constructor({ provider, host = "local", spawnProcess = spawn, nativeLoginOnly=false } = {}) {
    hostCheck(host);
    if (!["codex", "claude"].includes(provider))
      throw failure("unsupported_provider");
    Object.assign(this, { provider, host, spawnProcess, nativeLoginOnly });
  }
  async answer({
    question,
    context = "",
    budget,
    signal,
    beforeDispatch,
  } = {}) {
    validateBudget(budget);
    if (typeof question !== "string" || !question.trim())
      throw failure("question_required");
    if (signal?.aborted) throw failure("cancelled");
    if (
      this.provider === "claude" && !this.nativeLoginOnly &&
      (!Number.isFinite(budget.maxCostUsd) ||
        budget.maxCostUsd <= 0 ||
        budget.maxCostUsd > 5)
    )
      throw failure("claude_api_cost_budget_required");
    const prompt = answerPrompt(question, context, budget.maxOutputTokens);
    if (prompt.length > budget.inputChars)
      throw failure("input_budget_exceeded");
    const providers = await detectAnswerProviders({
      host: this.host,
      spawnProcess: this.spawnProcess,
    });
    const availability = providers.find((p) => p.provider === this.provider);
    if(this.nativeLoginOnly){
      if(!executesHere(this.host))throw failure("local_native_login_required");
      if(this.provider==="claude"){
        if(!reviewedLoginVersion("claude",availability.version))throw failure("claude_login_route_version_unverified");
        if(["ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","ANTHROPIC_BASE_URL","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY"].some(k=>process.env[k]))throw failure("native_subscription_required_no_api_fallback");
        const status=await collectNativeProcess(this.spawnProcess,"claude",["auth","status","--json"]);
        let auth;try{auth=JSON.parse(status.output)}catch{}
        if(status.code!==0||auth?.loggedIn!==true||auth.authMethod!=="claude.ai")throw failure("sign_in_with_Claude_Code_then_retry");
      }else if(!(availability.available || (availability.authenticated && reviewedLoginVersion("codex",availability.version))))throw failure(availability.reason??"native_unavailable");
    }else if (!availability.available)
      throw failure(availability.reason ?? "native_unavailable");
    let scratch, processOwnsScratch = false;
    try {
      scratch =
        executesHere(this.host)
          ? await mkdtemp(join(tmpdir(), "agentspaces-answer-"))
          : null;
      let nativeThreadId = null,
        nativeTurnId = null,
        text = "",
        completed = false;
      let usage = {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        known: false,
      };
      const onLine =
        this.provider === "codex"
          ? (line) => {
              let event;
              try {
                event = JSON.parse(line);
              } catch {
                throw failure("native_protocol_error", true);
              }
              if (event.type === "thread.started")
                nativeThreadId = event.thread_id ?? null;
              if (event.type === "turn.started")
                nativeTurnId = event.turn_id ?? null;
              if (event.type === "turn.failed" || event.type === "error")
                throw failure("native_turn_failed", true);
              if (
                event.type === "item.completed" &&
                event.item?.type === "agent_message"
              )
                text += (text ? "\n" : "") + (event.item.text ?? "");
              if (
                ["item.started", "item.completed"].includes(event.type) &&
                [
                  "command_execution",
                  "mcp_tool_call",
                  "web_search",
                  "file_change",
                ].includes(event.item?.type)
              )
                throw failure("unexpected_native_tool_execution", true);
              if (event.type === "turn.completed") {
                completed = true;
                nativeTurnId = event.turn_id ?? nativeTurnId;
                const u = event.usage ?? {};
                if (
                  Number.isFinite(u.input_tokens) &&
                  Number.isFinite(u.output_tokens)
                )
                  usage = {
                    inputTokens: u.input_tokens,
                    outputTokens: u.output_tokens,
                    totalTokens: u.input_tokens + u.output_tokens,
                    known: true,
                  };
              }
              if (text.length > budget.outputChars)
                throw failure("answer_output_budget_exceeded", true);
            }
          : undefined;
      const remote = !executesHere(this.host);
      if (beforeDispatch) {
        try {
          await beforeDispatch();
        } catch (error) {
          error.uncertainOutcome = false;
          throw error;
        }
      }
      if (signal?.aborted) throw failure("cancelled", false);
      const result = await collectNativeProcess(
        this.spawnProcess,
        remote ? "ssh" : this.provider,
        remote
          ? [sshAliasForHost(this.host), "node --input-type=module"]
          : nativeArgs(this.provider, scratch, budget,this.nativeLoginOnly),
        {
          input: remote
            ? remoteAnswerScript(this.provider, prompt, budget)
            : prompt,
          timeoutMs: budget.timeoutMs + (remote ? 2000 : 0),
          limit: Math.max(65536, budget.outputChars * 8),
          signal,
          onLine,
          cwd: scratch,
          preserveProcess: true,
          onProcessStart: () => { processOwnsScratch = true; },
          onProcessClose: () => scratch ? cleanupScratch(scratch) : undefined,
        },
      );
      if (result.code !== 0) throw failure("native_turn_failed", true);
      if (this.provider === "claude") {
        let event;
        try {
          event = JSON.parse(result.output);
        } catch {
          throw failure("native_protocol_error", true);
        }
        if (event.is_error || (event.subtype && event.subtype !== "success"))
          throw failure("native_turn_failed", true);
        text = typeof event.result === "string" ? event.result : "";
        nativeThreadId = event.session_id ?? null;
        nativeTurnId = event.uuid ?? null;
        const u = event.usage ?? {};
        if (
          Number.isFinite(u.input_tokens) &&
          Number.isFinite(u.output_tokens)
        ) {
          const input =
            u.input_tokens +
            (u.cache_read_input_tokens ?? 0) +
            (u.cache_creation_input_tokens ?? 0);
          usage = {
            inputTokens: input,
            outputTokens: u.output_tokens,
            totalTokens: input + u.output_tokens,
            known: true,
          };
        }
        if (!this.nativeLoginOnly && Number.isFinite(event.total_cost_usd) && event.total_cost_usd >= 0)
          usage.costUsd = event.total_cost_usd;
        completed = true;
      }
      // Preserve numeric provider evidence even when an over-limit answer
      // cannot be shown. The response body never becomes part of the error.
      const rejected = code => Object.assign(failure(code, true), {reportedUsage:usage});
      if (!completed || !text.trim())
        throw rejected("native_answer_incomplete");
      if (text.length > budget.outputChars)
        throw rejected("answer_output_budget_exceeded");
      if (usage.known && usage.outputTokens > budget.maxOutputTokens)
        throw rejected("answer_token_budget_exceeded");
      return {
        provider: this.provider,
        host: this.host,
        nativeThreadId,
        nativeTurnId,
        text,
        usage,
        executionKind: "fresh-native-question",
        limitations: [
          "Fresh question; no existing native session is resumed",
          "Output token limit is checked after completion, not a provider hard cap",
          "Stopping observation never cancels native inference; uncertain outcomes are not retried",
          ...(this.provider === "codex"
            ? [
                "Read-only sandbox and disabled optional tools do not establish complete tool isolation",
                "Managed native policy and native authentication remain authoritative",
                "Native turn identifier may be unavailable in exec JSON output",
              ]
            : [
                this.nativeLoginOnly ? "Uses the local Claude Code sign-in in safe mode" : "Claude uses API environment in bare mode; subscription credentials are not routed",
                "Native reported API cost cap is separate from provider billing",
              ]),
        ],
      };
    } finally {
      if (scratch && !processOwnsScratch) await cleanupScratch(scratch);
    }
  }
}
