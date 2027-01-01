// A searchable overlay on a current source. Never rewrite native metadata,
// grant flags, connector identity, work claims or native conversation files.
const invalid = message => Object.assign(Error(message),{code:'lane_profile_invalid'});
const fields = ['title','topics','branch','head'];
function label(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(value))
    throw invalid('Invalid lane profile text');
  return value.trim();
}

function currentProfile(engine, source) {
  const row = engine.store?.data?.laneProfiles?.[source.id];
  if (!row || row.sessionId !== source.id || row.scopeId !== source.scopeId ||
      row.account !== source.account || row.project !== source.project) return null;
  const p = engine.permissions(source);
  if (!p.enrolled || !p.share || !p.retrieve || !engine.workspace.sessionAllowed(source)) return null;
  return row;
}

export function profiledSource(engine, source) {
  const row = currentProfile(engine, source);
  if (!row) return source;
  return {...source, title: row.title ?? source.title, nativeTitle: source.title,
    topics: [...new Set([...(source.topics ?? []), ...row.topics])],
    laneProfile: {kind:'source-reported-lane-profile', updatedAt:row.updatedAt,
      branch:row.branch, head:row.head, revisionAt:row.revisionAt}};
}

export function changeLaneProfile(engine, binding, input) {
  const source = engine.discussions.participant(binding);
  engine.workBoard.access(binding);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.keys(input).length || Object.keys(input).some(key => !fields.includes(key)))
    throw invalid('Provide only your own lane title, topics, branch or head');
  const previous = currentProfile(engine, source);
  const row = previous ? {...previous} : {sessionId:source.id, project:source.project,
    account:source.account, scopeId:source.scopeId, title:null, topics:[], branch:null, head:null, revisionAt:null};
  if (Object.hasOwn(input,'title')) row.title = input.title === null ? null : label(input.title,160);
  if (Object.hasOwn(input,'topics')) {
    if (!Array.isArray(input.topics) || input.topics.length > 12) throw invalid('Use at most 12 lane topics');
    row.topics = [...new Set(input.topics.map(topic => label(topic,80)))];
  }
  if (Object.hasOwn(input,'branch')) {
    row.branch = input.branch === null ? null : label(input.branch,200);
    if (row.branch !== previous?.branch) row.head = null;
  }
  if (Object.hasOwn(input,'head')) {
    if (input.head !== null && (typeof input.head !== 'string' || !/^[0-9a-f]{7,64}$/i.test(input.head)))
      throw invalid('Use a hexadecimal commit id');
    row.head = input.head?.toLowerCase() ?? null;
  }
  if (!previous || fields.some(key => JSON.stringify(row[key]) !== JSON.stringify(previous[key]))) {
    row.updatedAt = new Date(engine.clock()).toISOString();
    if (row.head !== (previous?.head ?? null) || row.branch !== (previous?.branch ?? null))
      row.revisionAt = row.branch || row.head ? row.updatedAt : null;
    const profiles = engine.store.data.laneProfiles ??= {};
    const prior = profiles[source.id];
    profiles[source.id] = row;
    try { engine.store.save(); }
    catch (error) {
      if (prior) profiles[source.id] = prior;
      else delete profiles[source.id];
      throw error;
    }
  }
  const current = profiledSource(engine, source);
  return {sessionId:source.id, title:current.title, topics:current.topics, ...current.laneProfile,
    authority:'Source-reported metadata only. No revision verification, native rename or change to authority.'};
}
