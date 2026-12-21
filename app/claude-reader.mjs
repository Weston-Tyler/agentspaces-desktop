function normalizeCwd(value) {
  const text = String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/$/, "");
  return process.platform === "win32" ? text.toLowerCase() : text;
}
// Only documented read APIs are used. query(), resume and mutation APIs are never called.
export async function readSdk(request, sdk) {
  if (
    !request.project?.metadataGrant ||
    (!request.project.path && !request.project.allMetadataGrant)
  )
    throw new Error("Explicit project metadata grant required");
  if(request.action==='list'&&request.archived)throw new Error('Claude SDK metadata does not expose archive state; cannot qualify an archived-only filter');
  const methods=request.action==='list'?['listSessions']:request.action==='info'?['getSessionInfo']:['read','history'].includes(request.action)?['getSessionInfo','getSessionMessages']:null;
  if(!methods)throw new Error('Read-only helper refuses this action');
  if(methods.some(name=>typeof sdk?.[name]!=='function'))throw new Error('Claude SDK required read interface is unavailable');
  const p = request.project;
  if (request.action === 'history') {
    const offset = request.cursor === null || request.cursor === undefined ? 0 : Number(request.cursor);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw Error('Invalid historical cursor');
    const id = request.session.nativeThreadId;
    const info = await sdk.getSessionInfo(id, {dir:p.path});
    if (!info || info.sessionId !== id || !p.path || normalizeCwd(info.cwd) !== normalizeCwd(p.path)) throw Error('Native project mismatch');
    const version = String(info.lastModified);
    if (request.expectedVersion && request.expectedVersion !== version) throw Error('changed');
    const rows = await sdk.getSessionMessages(id, {dir:p.path,limit:32,offset,includeSystemMessages:false});
    if (!Array.isArray(rows) || rows.length > 32) throw Error('Unsupported historical response');
    const messages = rows.filter(m=>['assistant','user'].includes(m.type)).map(m=>({
      id:String(m.uuid ?? ''),role:m.type,at:null,
      text:(typeof m.message?.content==='string'?m.message.content:(m.message?.content??[]).filter(b=>b.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n')).slice(0,6000),
    })).filter(m=>m.id&&m.text);
    const after = await sdk.getSessionInfo(id, {dir:p.path});
    if (!after || after.sessionId!==id || normalizeCwd(after.cwd)!==normalizeCwd(p.path) || String(after.lastModified)!==version) throw Error('changed');
    return {sourceVersion:version,messages,nextCursor:rows.length===32?String(offset+32):null,textPerMessageBound:6000};
  }
  if (request.action === 'info') {
    const info = await sdk.getSessionInfo(request.nativeThreadId);
    if (!info || info.sessionId !== request.nativeThreadId || typeof info.cwd !== 'string') return null;
    return { nativeThreadId: info.sessionId, cwd: info.cwd, title: String(info.customTitle ?? info.summary ?? 'Untitled native session').slice(0, 240), sourceVersion: String(info.lastModified) };
  }
  const offset =
    request.cursor === null || request.cursor === undefined
      ? 0
      : Number(request.cursor);
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Invalid metadata cursor");
  const options = {
    ...(p.allMetadataGrant ? {} : { dir: p.path }),
    includeWorktrees: false,
    includeProgrammatic: true,
    limit: 50,
    offset,
  };
  if (request.action === "list") {
    if (request.archived)
      throw new Error(
        "Claude SDK metadata does not expose archive state; cannot qualify an archived-only filter",
      );
    const rows = await sdk.listSessions(options);
    return {
      sessions: rows
        .filter(
          (s) =>
            p.allMetadataGrant ||
            (s.cwd && normalizeCwd(s.cwd) === normalizeCwd(p.path)),
        )
        .map((s) => ({
          id: s.sessionId,
          nativeThreadId: s.sessionId,
          provider: "claude",
          host: p.host ?? "local",
          cwd: s.cwd,
          account: p.account,
          project: p.id,
          title: String(
            s.customTitle ?? s.summary ?? "Untitled native session",
          ).slice(0, 240),
          surface: "Native CLI / IDE session; surface not inferred",
          status: "unknown",
          updatedAt: new Date(s.lastModified).toISOString(),
          sourceVersion: String(s.lastModified),
          topics: s.tag ? [String(s.tag)] : [],
          fixture: false,
        })),
      nextCursor: rows.length === 50 ? String(offset + 50) : null,
      bounded: true,
      statusQualification:
        "Native current/dormant/archive state is not exposed by this metadata API",
    };
  }
  if (request.action !== "read")
    throw new Error("Read-only helper refuses this action");
  if (!p.path)
    throw new Error("Content reads require the exact native working directory");
  const info = await sdk.getSessionInfo(
    request.session.nativeThreadId ?? request.session.id,
    { dir: p.path },
  );
  if (!info || normalizeCwd(info.cwd) !== normalizeCwd(p.path))
    throw new Error("Native project mismatch");
  const messages = await sdk.getSessionMessages(info.sessionId, {
    dir: p.path,
    limit: 32,
    offset: 0,
    includeSystemMessages: false,
  });
  const text = messages
    .filter((m) => m.type === "assistant")
    .flatMap((m) => {
      const content = m.message?.content;
      return typeof content === "string"
        ? [content]
        : Array.isArray(content)
          ? content
              .filter((b) => b.type === "text" && typeof b.text === "string")
              .map((b) => b.text)
          : [];
    })
    .join("\n\n")
    .slice(0, 16000);
  return {
    title: request.session.title,
    summary: text.slice(0, 2000),
    artifact: { name: "approved-claude-excerpt.txt", text },
    capturedAt: new Date().toISOString(),
    sourceVersion: String(info.lastModified),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    bounded: true,
    nativeMessagesRead: messages.length,
    selection:
      "First at most 32 native messages; bounded assistant text excerpt, not a complete conversation export",
  };
}
