// Read-only, browser-local inspection. Never persist folder handles or file contents.
const statuses = new Map([
  ['jauns','New'], ['new','New'], ['darbā','In progress'], ['in progress','In progress'],
  ['atbildēts','Answered'], ['answered','Answered'], ['slēgts','Closed'], ['closed','Closed']
]);
const date = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const safe = s => s.length < 256 && !/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s) && /\.md$/i.test(s);

function flag(row, reason) {
  row.review = true;
  row.issue ||= reason;
}

function fileRow(filename) {
  const name = filename.normalize('NFC');
  const row = {name, status:null, parent:null, due:null, review:false};
  if (!safe(name) || (/^\d{4}-\d\d-\d\d_/.test(name) && !date(name.slice(0,10)))) flag(row,'Check filename');
  return row;
}

export function readHeader(filename, header) {
  const row = fileRow(filename);
  row.status = 'Unknown';
  const seen = new Set();
  // Only contiguous metadata at the beginning counts. Ignore quoted replies and the body.
  for (const line of header.slice(0,4096).normalize('NFC').split(/\r?\n/).slice(0,10)) {
    const m = line.trim().replace(/^[-*\s]+/,'').match(/^(statuss?|atbilde uz|reply to|termiņš|termins|deadline|due|date)\**\s*:\s*\**\s*(.*?)\s*$/iu);
    if (!m) break;
    const key = m[1].toLowerCase();
    if (key === 'date') continue;
    const value = m[2].replace(/^\x60|\x60$|\*\*$/g,'').trim();
    const field = key.startsWith('status') ? 'status' : key.endsWith('uz') || key === 'reply to' ? 'parent' : 'due';
    if (seen.has(field)) {
      flag(row,'Repeated header field');
      row[field] = field === 'status' ? 'Unknown' : null;
      continue;
    }
    seen.add(field);
    if (field === 'status') row.status = statuses.get(value.toLowerCase()) ?? 'Unknown';
    else if (!['-','—'].includes(value)) {
      if (field === 'parent' ? safe(value) : date(value)) row[field] = value;
      else flag(row,field === 'parent' ? 'Invalid reply reference' : 'Invalid deadline');
    }
  }
  if (row.status === 'Unknown') flag(row,'Unknown status');
  if (!seen.has('parent')) flag(row,'Missing reply field');
  if (!seen.has('due')) flag(row,'Missing deadline field');
  return row;
}

export function matchFolders(...folders) {
  const maps = folders.map(()=>new Map()), rows = [], links = new Map();
  folders.forEach((list,side)=>list.forEach(entry=>{
    const row = {...entry, side, responses:0, possibleResponses:0};
    const other = maps[side].get(row.name);
    if (other) {
      for (const duplicate of [other,row]) {
        duplicate.duplicate = true;
        duplicate.parent = null;
        flag(duplicate,'Duplicate filename');
      }
    } else maps[side].set(row.name,row);
    rows.push(row);
  }));
  for (const row of rows) {
    if (!row.parent) continue;
    const original = maps[1-row.side]?.get(row.parent);
    if (!original || original.duplicate) {
      flag(row,'Unresolved reply link');
      row.parent = null;
    } else links.set(row,original);
  }

  // A reply has at most one parent. Walk each chain once, without recursion.
  const visited = new Set();
  for (const start of links.keys()) {
    if (visited.has(start)) continue;
    const path = new Set();
    let cursor = start;
    while (links.has(cursor) && !visited.has(cursor)) {
      path.add(cursor);
      visited.add(cursor);
      cursor = links.get(cursor);
    }
    while (path.has(cursor)) {
      const next = links.get(cursor);
      flag(cursor,'Circular reply link');
      cursor.parent = null;
      links.delete(cursor);
      path.delete(cursor);
      cursor = next;
    }
  }
  for (const [reply,original] of links) {
    if (reply.review || original.review) {
      reply.tentative = true;
      original.possibleResponses++;
    } else original.responses++;
  }
  return rows.sort((a,b)=>b.name.localeCompare(a.name));
}

export async function scanOutboxes(handles, {headers=false, prior=null, active=()=>true}={}) {
  const folders = [[],[]], index = new Map();
  let incoming = 0;
  for (const [side,handle] of handles.entries()) {
    if (!active()) return null;
    if (handle.queryPermission && await handle.queryPermission({mode:'read'}) !== 'granted')
      throw new Error('Choose the folders again to restore read access.');
    let visited = 0;
    for await (const entry of handle.values()) {
      if (!active()) return null;
      if (++visited > 5000) throw new Error('A folder has more than 5,000 entries. Choose a smaller outbox.');
      if (entry.kind !== 'file' || !/\.md$/i.test(entry.name)) continue;
      const key = side+'/'+entry.name, old = prior?.get(key);
      let stamp = null, header;
      // Do not even request a File in names-only mode. A cloud placeholder can hydrate.
      if (headers) {
        const file = await entry.getFile();
        if (!active()) return null;
        stamp = file.lastModified+':'+file.size;
        header = old?.stamp === stamp ? old.header : readHeader(entry.name,await file.slice(0,4096).text());
      } else header = fileRow(entry.name);
      const changed = prior !== null && old?.stamp !== stamp;
      if (side === 1 && changed) incoming++;
      folders[side].push({...header,changed});
      index.set(key,{stamp,header});
    }
  }
  return active() ? {rows:matchFolders(...folders),index,incoming} : null;
}

function countLabel(count, single, plural=single+'s') {
  return count+' '+(count === 1 ? single : plural);
}

export function folderPanel(box, onDraft) {
  box.innerHTML = `
    <h2>Follow a synced project</h2>
    <p>Choose each company’s outgoing folder in Nextcloud or a shared drive. Every minute this view checks top-level Markdown filenames. Nothing is uploaded, edited or sent to an agent.</p>
    <div class="eco-line">
      <button type="button">Choose your outbox</button>
      <button type="button">Choose partner outbox</button>
      <button type="button" disabled>Check now</button>
      <button type="button" disabled>Disconnect</button>
    </div>
    <div class="eco-line">
      <label class="eco-row"><input type="checkbox" disabled> Read message headers</label>
      <label class="eco-row"><input type="checkbox" disabled> Notify me of incoming changes</label>
    </div>
    <small>By default, only new filenames are detected. Enable headers to check for edits and reply links. This reads up to 4 KB per changed file and may download cloud files. Alerts show counts only and stop when you leave this view.</small>
    <p role="status"></p>
    <p data-alerts></p>
    <div hidden data-results>
      <h3></h3>
      <div class="eco-line">
        <label>Show <select>
          <option value="all">All messages</option><option value="incoming">Incoming</option>
          <option value="attention">Needs attention</option><option value="review">Needs review</option>
        </select></label>
        <input type="search" aria-label="Filter by filename" placeholder="Filter by filename">
      </div>
      <div class="eco-list"></div>
    </div>`;
  const buttons = box.querySelectorAll('button'), list = box.querySelector('.eco-list');
  const [headers,alerts] = box.querySelectorAll('input[type=checkbox]');
  const status = box.querySelector('[role=status]'), alertInfo = box.querySelector('[data-alerts]');
  const results = box.querySelector('[data-results]'), summary = box.querySelector('h3');
  const filter = box.querySelector('select'), search = box.querySelector('input[type=search]');
  const notifications = window.Notification;
  let handles = [], rows = [], prior = null, generation = 0, reading = false, timer;
  let alertEnabled = false, notification;
  const mounted = () => box.isConnected && box.contains(status);
  const review = row => row.review || row.tentative || row.possibleResponses > 0;
  const controls = () => {
    const ready = !!(handles[0] && handles[1]);
    buttons[2].disabled = !ready || reading;
    buttons[3].disabled = !handles.some(Boolean);
    headers.disabled = !ready;
    alerts.disabled = !ready || !notifications;
    buttons[0].textContent = handles[0] ? 'Change your outbox' : 'Choose your outbox';
    buttons[1].textContent = handles[1] ? 'Change partner outbox' : 'Choose partner outbox';
  };

  function render() {
    list.replaceChildren();
    results.hidden = !prior;
    if (!prior) { summary.textContent = ''; return; }
    const terms = search.value.toLowerCase();
    const view = rows.filter(row=>{
      if (!row.name.toLowerCase().includes(terms)) return false;
      if (filter.value === 'incoming') return row.side === 1;
      if (filter.value === 'review') return review(row);
      if (filter.value === 'attention') return review(row) || row.changed || (row.status && !['Closed','Answered'].includes(row.status));
      return true;
    });
    const counts = [countLabel(rows.length,'message'), rows.filter(r=>r.side === 1).length+' incoming'];
    if (headers.checked) counts.push(countLabel(rows.reduce((n,r)=>n+r.responses,0),'linked reply','linked replies'),
      countLabel(rows.reduce((n,r)=>n+r.possibleResponses,0),'tentative link'));
    counts.push(countLabel(rows.filter(review).length,'needs review','need review'));
    summary.textContent = counts.join(' · ');
    for (const row of view) {
      const article = document.createElement('article'), title = document.createElement('strong');
      title.textContent = (row.changed ? 'Updated · ' : '')+(row.side ? 'Partner' : 'You')+' · '+row.name;
      article.append(title);
      const details = [row.status, row.issue, row.due && 'Due '+row.due,
        row.parent && (row.tentative ? 'Verify reply to ' : 'Reply to ')+row.parent,
        row.responses && countLabel(row.responses,'linked reply','linked replies'), row.possibleResponses && countLabel(row.possibleResponses,'tentative reply','tentative replies')].filter(Boolean);
      if (details.length) {
        const meta = document.createElement('p');
        meta.textContent = details.join(' · ');
        article.append(meta);
      }
      if (onDraft && row.side === 1 && !row.review && !row.tentative) {
        const draft = document.createElement('button');
        draft.type = 'button';
        draft.textContent = 'Draft reply';
        draft.onclick = () => { if (mounted() && list.contains(draft)) onDraft({name:row.name}); };
        article.append(draft);
      }
      list.append(article);
    }
    if (!view.length) list.textContent = rows.length ? 'No messages match this view.' : 'No Markdown files found in these folders.';
  }

  function alertsOff(message='') {
    alertEnabled = alerts.checked = false;
    notification?.close();
    notification = undefined;
    alertInfo.textContent = message || (notifications ? '' : 'Browser notifications are unavailable here.');
  }
  function clearScan() {
    generation++;
    clearTimeout(timer);
    reading = false;
    prior = null;
    rows = [];
    search.value = '';
    filter.value = 'all';
    controls();
    render();
  }
  function disconnect() {
    handles = [];
    headers.checked = false;
    alertsOff();
    clearScan();
    status.textContent = 'Disconnected. No files were changed.';
  }
  function notify(count) {
    if (!count || !alertEnabled || !mounted()) return;
    try {
      if (notifications.permission !== 'granted') throw Error();
      notification?.close();
      notification = new notifications('AgentSpaces', {body:countLabel(count,'incoming change')});
    } catch {
      alertsOff('Notifications unavailable. You can still see changes here.');
    }
  }
  async function scan() {
    if (!mounted() || reading || !handles[0] || !handles[1]) return;
    clearTimeout(timer);
    const n = generation, active = () => n === generation && mounted();
    reading = true;
    controls();
    status.textContent = headers.checked ? 'Checking message headers…' : 'Checking filenames…';
    try {
      const result = await scanOutboxes(handles,{headers:headers.checked,prior,active});
      if (!result || !active()) return;
      rows = result.rows;
      prior = result.index;
      render();
      status.textContent = 'Checked '+new Date().toLocaleTimeString()+' · '+countLabel(result.incoming,'incoming change');
      notify(result.incoming);
    } catch (error) {
      if (!active()) return;
      // Browser file errors can include private names and paths.
      const known = ['Choose the folders again to restore read access.','A folder has more than 5,000 entries. Choose a smaller outbox.'];
      status.textContent = 'Check incomplete. '+(known.includes(error.message) ? error.message : 'Review folder access and try again.');
    } finally {
      if (active()) {
        reading = false;
        controls();
        timer = setTimeout(scan,60000);
      }
    }
  }
  filter.onchange = search.oninput = render;
  buttons[2].onclick = scan;
  buttons[3].onclick = disconnect;
  headers.onchange = () => { clearScan(); return scan(); };
  alerts.onchange = async () => {
    if (!alerts.checked) return alertsOff();
    const n = generation;
    let permission;
    try { permission = await notifications.requestPermission(); } catch {}
    if (!mounted() || !alerts.checked) return;
    if (n !== generation || permission !== 'granted') return alertsOff('Alerts are off. Enable browser notifications to use them.');
    alertEnabled = true;
    alertInfo.textContent = 'Alerts are on for this view.';
  };
  for (const side of [0,1]) buttons[side].onclick = async () => {
    const n = generation;
    try {
      const handle = await window.showDirectoryPicker({mode:'read',id:side ? 'incoming' : 'outgoing'});
      const other = handles[1-side];
      const duplicate = other && await handle.isSameEntry(other);
      if (!mounted() || n !== generation) return;
      if (duplicate) {
        status.textContent = 'Choose a different folder for each company.';
        return;
      }
      alertsOff();
      headers.checked = false;
      handles[side] = handle;
      clearScan();
      status.textContent = 'Folder selected. Choose the other outbox.';
      await scan();
    } catch (error) {
      if (error.name !== 'AbortError' && mounted() && n === generation)
        status.textContent = 'Folder unavailable. Choose a readable folder.';
    }
  };
  if (!window.showDirectoryPicker) {
    for (const b of buttons) b.disabled = true;
    status.textContent = 'Open the companion in desktop Chrome or Edge on the computer that syncs these folders.';
    return;
  }
  if (!notifications) alertInfo.textContent = 'Browser notifications are unavailable here.';
  const observer = new MutationObserver(()=>{
    if (!mounted()) { observer.disconnect(); disconnect(); }
  });
  // Watch only the panel and its ancestors for unmount, never the document subtree.
  for (let parent=box; parent; parent=parent.parentNode) observer.observe(parent,{childList:true});
}
