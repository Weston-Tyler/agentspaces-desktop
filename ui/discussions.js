import {discussionLocation,discussionHref} from './discussion-link.js';
let activeId = null;
const providerNames = { codex:'Codex', claude:'Claude Code', grok:'Grok Build', antigravity:'Antigravity' };
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function replyLabel({status,sessionId,nativeQueue,retryAt,waitingForHook}) {
  if(status==='notification-cancelled; not dispatched'||nativeQueue?.state==='cancelled')return 'Notification cancelled · message stays in the room';
  if(waitingForHook)return 'Waiting for the native listener';
  const due=nativeQueue?.state==='pending'?nativeQueue.retryAt:status==='waiting-for-quiet-interval'?retryAt:null;
  if(Number.isSafeInteger(due))return 'Waiting for quiet interval · next check '+new Date(due).toLocaleString();
  if(status==='recipient replied; not dispatched')return 'Recipient replied · wake skipped';
  if(status==='message fetched; not dispatched')return 'Message fetched · wake skipped';
  if(status==='no longer eligible; not dispatched')return 'Wake skipped · no longer eligible';
  if(nativeQueue?.exactFetch)return 'Message fetched by Antigravity';
  if(nativeQueue?.state==='pending')return 'Waiting for Antigravity notification';
  if(nativeQueue?.state==='accepted')return 'Antigravity accepted the notification';
  if(nativeQueue?.state==='held')return 'In Antigravity inbox · notification held';
  if(status==='available-in-native-inbox' && sessionId?.startsWith('antigravity@'))return 'In Antigravity inbox · idle chat stays asleep';
  if(status==='available-in-native-inbox' && sessionId?.startsWith('grok@'))return 'In Grok inbox · notifications need a running monitor';
  if (status === 'available-in-native-inbox') return 'Available in AgentSpaces inbox · no automatic wake requested';
  const labels = { 'held-for-digest':'Saved to digest · no wake', "side-chat-unavailable":"Side chat pending in AgentSpaces", "side-chat-submitting":"Waiting for side answer", "side-chat-reply-unconfirmed":"Side answer unconfirmed", 'queued-awaiting-reply': 'Queued in native chat · reply pending', 'steered-awaiting-reply': 'Steered into active turn · reply pending', 'native-participant-contributed': 'Replied from native thread', "waiting-for-native-transport": "Waiting for native wake connection", "channel-access-changed; not dispatched": "Access changed; message not sent", "connecting-native-agent": "Connecting…", "queued": "Queued in native chat", "conversation-budget-reached": "Automatic exchange paused", "awaiting-native-reply": "Waiting for reply", "native-agent-replied": "Replied", "needs-native-attention": "Needs attention in the native app", "native-reply-uncertain": "Reply status unknown", "native-reply-pending": "Reply pending; native work preserved", "native-agent-unavailable": "Agent unavailable", "delivered-to-native-transport": "Sent to native transport; awaiting response" };
  if (labels[status]) return labels[status];
  return /blocked|unavailable|access changed/.test(status ?? "") ? "Agent is not connected" : status;
}
function button(text, fn, cls = "secondary") {
  const n = el("button", text, cls);
  n.type = "button";
  n.onclick = fn;
  return n;
}
export async function mountDiscussions(root, state, { api, notice, demoAvailable = false, selectedThread = null }) {
  const remoteHost = state.remoteHost ?? "remote";
  const mountId = crypto.randomUUID();
  root.dataset.discussionMount = mountId;
  let groups = [],
    search = "",
    roomQuery = "",
    chosen = new Set();
  // A selection only prefills the form. Recheck grants after navigation.
  if(selectedThread){
    const s=state.sessions.find(row=>row.id===selectedThread);
    if(s?.grants?.enrolled&&s.grants.content&&s.grants.share&&s.grants.retrieve){
      chosen.add(s.id);search=s.id;
    }else notice('Thread access changed. Choose a permitted participant.',true);
    activeId=null;
  }
  const run = (fn) => async (e) => {
    try {
      await fn(e);
    } catch (error) {
      notice(error.message, true);
    }
  };
  const load = async () => {
    groups = (await api("discussions")).filter((g) => demoAvailable || !g.members.some((m) => m.fixture));
  };
  await load();
  if (!root.isConnected || root.dataset.discussionMount !== mountId) return;
  const linked=discussionLocation(location.href);
  if(linked&&!selectedThread){activeId=linked.id;if(!groups.some(g=>g.id===activeId&&g.available))notice('The linked conversation is unavailable under current access.',true);}
  function render() {
    root.replaceChildren();
    const layout = el("div", null, "discussion-layout"),
      channels = el("aside", null, "discussion-channels"),
      main = el("section", null, "discussion-main");
    channels.append(
      el("h2", "Group chats"),
      button("+ New group chat", () => {
        activeId = null;
        render();
      }),
    );
    const filter=el('input',null,'channel-search'), list=el('div',null,'channel-list');
    filter.type='search';
    filter.placeholder='Find room or member';
    filter.setAttribute('aria-label','Find a room by title, ID or member');
    filter.value=roomQuery;
    const matches=el('small',null,'channel-matches');
    matches.setAttribute('role','status');
    const rows=[];
    channels.append(filter,matches,list);
    for (const g of groups) {
      const b = button(
        "# " + g.title,
        () => {
          activeId = g.id;
          render();
        },
        "channel" + (activeId === g.id ? " selected" : ""),
      );
      b.append(
        el(
          "small",
          g.members.length + (g.members.length===1?' agent':' agents') + ' · ' + g.id.slice(0,8) +
            (g.fixture ? " · Demo" : ""),
        ),
      );
      if(activeId===g.id)b.setAttribute('aria-current','true');
      b.title=g.title+' · '+g.id;
      rows.push({button:b,index:[g.title,g.id,...g.members.flatMap(m=>
        ['@'+m.alias,m.title,m.provider,m.nativeThreadId,m.sessionId])].join(' ').toLowerCase()});
      list.append(b);
    }
    function filterRooms(){
      const words=roomQuery.toLowerCase().trim().split(/\s+/);
      let count=0;
      for(const row of rows){
        row.button.hidden=!words.every(word=>row.index.includes(word));
        if(!row.button.hidden)count++;
      }
      matches.textContent=!roomQuery.trim()?'':count?count+' of '+rows.length+' rooms':'No rooms match.';
    }
    // Filter in place so looking up another room never changes this draft.
    filter.oninput=()=>{roomQuery=filter.value;filterRooms();};
    filterRooms();

    layout.append(channels, main);
    root.append(layout);
    const group = groups.find((g) => g.id === activeId);
    if (group) conversation(main, group);
    else createForm(main);
  }
  function createForm(main) {
    const card = el("div", null, "card"),
      form = el("form"),
      title = el("input"),
      query = el("input"),
      picker = el("div", null, "thread-picker"),
      count = el("p", null, "fineprint");
    card.append(
      el("h2", "Create a group chat"),
      el(
        "p",
        "Bring multiple thread agents into one chat.",
      ),
    );
    title.name = "title";
    title.required = true;
    title.maxLength = 80;
    title.placeholder = "Name this chat";
    const label = el("label", "Chat name");
    label.append(title);
    if(chosen.size)title.value=('Question for '+state.sessions.find(s=>s.id===selectedThread)?.title).slice(0,80);
    query.placeholder = "Search threads";
    query.value = search;
    query.setAttribute("aria-label", "Choose thread agents");
    const pick = () => {
      picker.replaceChildren();
      for (const [provider, name] of Object.entries(providerNames)) {
        const rows = state.sessions
          .filter(
            (s) =>
              s.provider === provider &&
              (demoAvailable || !s.fixture) &&
              [s.title, s.host, s.id]
                .join(" ")
                .toLowerCase()
                .includes(search.toLowerCase()),
          )
          .slice(0, 60);
        if (!['grok','antigravity'].includes(provider) || rows.length) picker.append(el("h3", name));
        for (const s of rows) {
          const row = el("label", null, "thread-option"),
            input = el("input"),
            caption = el("span");
          input.type = "checkbox";
          input.checked = chosen.has(s.id);
          input.value = s.id;
          input.onchange = () => {
            input.checked ? chosen.add(s.id) : chosen.delete(s.id);
            count.textContent = chosen.size + " selected";
          };
          caption.append(
            el("b", s.title),
            el(
              "small",
              (s.host === remoteHost ? "remote" : "This device") + (s.fixture ? " · Demo" : s.status && s.status !== "unknown" ? " · " + s.status : ""),
            ),
          );
          row.append(input, caption);
          picker.append(row);
        }
      }
      count.textContent =
        chosen.size +
        " selected · showing up to 60 matches per app.";
    };
    query.oninput = () => {
      search = query.value;
      pick();
    };
    pick();
    const submit = el("button", "Create group chat", "primary");
    submit.type = "submit";
    form.append(label, el("h3", "Choose thread agents"), query, picker, count, submit);
    form.onsubmit = run(async (e) => {
      e.preventDefault();
      const g = await api("discussions/create", {
        title: title.value,
        sessionIds: [...chosen],
        agentInitiation: true,
        selfRegistration: true,
      });
      activeId = g.id;
      await load();
      render();
    });
    card.append(form);
    main.append(card);
  }
  function conversation(main, g) {
    const header = el("div", null, "discussion-header");
    header.append(
      el("h2", "# " + g.title),
      el(
        "span",
        g.fixture
          ? "Demo chat"
          : g.members.length + " thread agents",
        "tag",
      ),
    );
    const roomId=el('input',null,'room-identifier');
    roomId.type='text';
    roomId.value=g.id;
    roomId.readOnly=true;
    roomId.setAttribute('aria-label','Current room ID');
    roomId.onfocus=()=>roomId.select();
    const copy=button('Copy room ID',async()=>{
      try{
        await navigator.clipboard.writeText(g.id);
        notice('Room ID copied.');
      }catch{
        roomId.focus();
        roomId.select();
        notice('The room ID is selected. Use Copy on your device.');
      }
    },'subtle');
    const identity=el('div',null,'room-identity');
    identity.append(roomId,copy);
    header.append(identity);
    const chips = el("p"),
      details = el("details");
    details.append(el("summary", "Thread details & availability"));
    for (const m of g.members) {
      chips.append(
        el("span", "@" + m.alias + " · " + m.host, "participant-chip"),
      );
      const p = el("p", "@" + m.alias + " · " + m.title);
      p.append(
        el("br"),
        el(
          "small",
          m.nativeThreadId +
            " · " +
            (m.available ? m.replyMode : "Unavailable: access changed"),
        ),
      );
      if(m.wakeReadiness)p.append(el('br'),el('small',`Wake: ${m.wakeReadiness.status} · ${m.wakeReadiness.reason ?? m.wakeReadiness.nextStep ?? 'Check this connection in the native chat.'}`));
      details.append(p);
    }
    header.append(chips, details);
    const registration = el("label", null, "check-row"), allowJoin = el("input");
    allowJoin.type = "checkbox";
    allowJoin.checked = g.policy?.selfRegistration === true;
    allowJoin.onchange = run(async () => {
      await api("discussions/policy", { id: g.id, selfRegistration: allowJoin.checked });
      await load(); render();
    });
    registration.append(allowJoin, document.createTextNode("Connected agents can join this group"));
    header.append(registration);
    const defaultDelivery = el('select'), deliveryLabel = el('label', 'Default delivery ');
    for (const [value,title] of [['side','Side chat'],['main','Main thread']]) {
      const option = el('option', title); option.value = value; defaultDelivery.append(option);
    }
    defaultDelivery.value = g.policy?.destination ?? 'side';
    defaultDelivery.onchange = run(async () => {
      await api('discussions/policy', {id:g.id,destination:defaultDelivery.value});
      await load(); render();
    });
    deliveryLabel.append(defaultDelivery); header.append(deliveryLabel);
    const messages = el("div", null, "discussion-messages");
    messages.setAttribute("aria-live", "polite");
    if (!g.available)
      messages.append(
        el(
          "p",
          "Access to a thread changed. Restore access in Settings to view this chat.",
          "discussion-empty",
        ),
      );
    else if (!g.messages.length)
      messages.append(
        el(
          "p",
          "Start a conversation.",
          "discussion-empty",
        ),
      );
    for (const m of g.messages) {
      const row = el("article", null, "discussion-message"),
        avatar = el(
          "div",
          m.source ? m.source.provider[0].toUpperCase() : "Y",
          "message-avatar" + (m.source?.provider === "claude" ? " claude" : ""),
        ),
        content = el("div");
      content.append(
        el("b", m.source?.title||m.author),
        el(
          "small",
          " · " +
            new Date(m.at).toLocaleTimeString() +
            (m.synthetic ? " · Synthetic" : ""),
        ),
        el("p", m.text, "message-text"),
      );
      row.id='message-'+m.id;
      const permalink=el('a','Link to message','fineprint');permalink.href=discussionHref(g.id,m.id);content.append(permalink);
      if(linked?.id===g.id&&linked.messageId===m.id)row.classList.add('linked-message');
      if (m.source) {
        const provenance = el("details");
        provenance.append(el("summary", "Source details"),
          el(
            "p",
            m.source.host +
              " · source " +
              m.source.nativeThreadId +
              " · turn " +
              m.turnId +
              " · " +
              m.wire.metadata.attribution,
            "message-provenance",
          ),
        );
        if (m.replyTo) provenance.append(el("small", "Reply to message " + m.replyTo));
        content.append(provenance);
      }
      if (m.wire?.metadata?.originalSelectorText) {
        const selection = el('details');
        selection.append(el('summary', 'Addressed agents'), el('p', m.wire.metadata.originalSelectorText));
        try {
          const report = JSON.parse(m.wire.metadata.agentSelectionCoverage ?? '{}');
          const coverage = report.coverage ?? {};
          selection.append(el('p', `${report.selectedCount ?? m.targets?.length ?? 0} selected across ${report.batchCount ?? 1} group(s). Catalog coverage: ${coverage.catalogCompleteness ?? 'not-established'}.`));
          const omitted = Object.entries(report.omitted ?? {}).filter(([, count]) => count > 0).map(([kind,count]) => `${kind}: ${count}`).join(' · ');
          if (omitted) selection.append(el('small', omitted));
        } catch {}
        content.append(selection);
      }
      if (m.notice || m.routing?.status === 'no-addressed-targets') content.append(el('p', m.notice ?? 'Posted to room; no agent notified. Mention a recipient to request another turn.', 'reply-status'));
      for (const t of m.targets ?? []) {
        const alias=t.alias??g.members.find(member=>member.sessionId===t.sessionId)?.alias;
        content.append(
          el("div", (alias?"@"+alias:"Recipient") + " · " + replyLabel(t) + (t.deliveryMode && !["pull","deferred"].includes(t.deliveryMode)?" · "+({steer:"Steer",queue:"Queue",side:"Side chat"}[t.deliveryMode]??t.deliveryMode):"") + (t.deliveryFallback?" · native steering unavailable; queued":"") + (t.deliveryMode==="side"&&t.reason?" · "+t.reason:""), "reply-status"),
        );
      }
      row.append(avatar, content);
      messages.append(row);
    }
    const form = el("form", null, "discussion-compose"),
      textarea = el("textarea"),
      label = el("label", "Message #" + g.title),
      suggestions = el("div"),
      controls = el("div", null, "compose-controls");
    textarea.id = "discussion-text";
    textarea.name = "text";
    textarea.required = true;
    textarea.maxLength = 8000;
    textarea.rows = 3;
    textarea.placeholder = '@all Share your results, or @recent(30d) @topic("chillit recipe")…';
    textarea.disabled = !g.available;
    label.htmlFor = textarea.id;
    textarea.oninput = () => {
      suggestions.replaceChildren();
      const part = /(?:^|\s)@([a-zA-Z0-9_-]*)$/.exec(
        textarea.value.slice(0, textarea.selectionStart),
      );
      if (!part) return;
      for (const m of g.members.filter((m) => m.alias.startsWith(part[1])))
        suggestions.append(
          button(
            "@" + m.alias + " · " + m.title,
            () => {
              const end = textarea.selectionStart;
              textarea.setRangeText(
                "@" + m.alias + " ",
                end - part[1].length - 1,
                end,
                "end",
              );
              suggestions.replaceChildren();
              textarea.focus();
            },
            "subtle",
          ),
        );
    };
    const targets = el("details", null, "reply-selector");
    targets.append(el("summary", "Choose agents to reply"));
    for (const [provider, name] of Object.entries(providerNames)) {
      const members = g.members.filter(member => member.provider === provider);
      if (!['grok','antigravity'].includes(provider) || members.length) targets.append(el("h3", name));
      for (const m of members) {
        const row = el("label", "@" + m.alias + " · " + m.title, "check-row"),
          input = el("input");
        input.type = "checkbox";
        input.name = "target";
        input.value = m.sessionId;
        row.prepend(input);
        targets.append(row);
      }
    }
    controls.append(targets);
    if (!g.fixture) {
      const select = el('select'), label = el('label','Deliver this message ');
      select.name = 'destination';
      for (const [value,title] of [['','Use room default'],['side','Side chat'],['main','Main thread']]) {
        const option = el('option', title); option.value = value; select.append(option);
      }
      label.append(select); controls.append(label);
    }
    if (demoAvailable && g.fixture) {
      const roundsLabel = el(
          "label",
          "Extra demo turns",
          "dialogue-budget",
        ),
        rounds = el("select");
      rounds.name = "rounds";
      for (const v of [0, 2, 4]) {
        const o = el("option", String(v));
        o.value = v;
        rounds.append(o);
      }
      roundsLabel.append(rounds);
      controls.append(roundsLabel);
    }
    const submit = el(
      "button",
      g.fixture ? "Send demo message" : "Send",
      "primary",
    );
    submit.type = "submit";
    submit.disabled = !g.available;
    controls.append(submit);
    form.append(
      el("p", 'Use @aliases, @all, @thread(UUID), @recent(30d), or @topic("keywords"). Topic and date filters select connected peers beyond this room.', "fineprint"),
      label,
      textarea,
      suggestions,
      controls,
    );
    let deliveryId = null;
    form.onsubmit = run(async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      deliveryId ??= crypto.randomUUID();
      submit.disabled = true;
      try {
        const result = await api("discussions/post", {
          id: g.id,
          text: data.get("text"),
          targets: data.getAll("target"),
          ...(data.get("destination") ? {destination:data.get("destination")} : {}),
          fixtureDialogueTurns: Number(data.get("rounds") ?? 0),
          deliveryId,
        });
        if (result.posting?.warning) notice(result.posting.warning, true);
        await load();
        render();
        root.querySelector(".discussion-messages").scrollTop = 1e9;
      } finally {
        if (submit.isConnected) submit.disabled = false;
      }
    });
    main.append(header, messages, form);
  }
  render();
  if(linked?.messageId){
    const row=root.querySelector('#message-'+linked.messageId);
    if(row)row.scrollIntoView({block:'center'});else notice('The linked message is unavailable; no newer message was substituted.',true);
  }
  const timer = setInterval(async () => {
    if (!root.isConnected || root.dataset.discussionMount !== mountId)
      return clearInterval(timer);
    if (document.hidden || !activeId) return;
    try {
      const latest = (await api("discussions")).filter((g) => demoAvailable || !g.members.some((m) => m.fixture)),
        next = latest.find((g) => g.id === activeId),
        old = groups.find((g) => g.id === activeId);
      // Preserve in-progress drafts; refresh remote contributions once composer is empty.
      if (
        !root.querySelector("#discussion-text")?.value &&
        !root.querySelector('.channel-search:focus, .room-identifier:focus') &&
        next &&
        (next.version !== old?.version || next.available !== old?.available || JSON.stringify(next.messages.map(m => m.targets)) !== JSON.stringify(old?.messages.map(m => m.targets)))
      ) {
        groups = latest;
        render();
      }
    } catch {
      /* No message or execution replay on a UI refresh failure. */
    }
  }, 4000);
}
