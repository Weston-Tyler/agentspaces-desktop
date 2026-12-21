// This resolver also runs on the configured SSH host. Its inputs are from the
// local native daemon command and OS metadata, never from room content.
export function runningCodexExecutable(expectedVersion, { platform, uid, fs, path, execFileSync }) {
  const fail = () => { throw Error('running_codex_executable_unverified'); };
  const command = (binary, args) => execFileSync(binary, args, {
    encoding:'utf8', timeout:3500, maxBuffer:65536, windowsHide:true,
    stdio:['ignore','pipe','ignore'],
  });
  const daemon = () => {
    const result = JSON.parse(command('codex',['app-server','daemon','version']));
    if (result.status !== 'running' || result.appServerVersion !== expectedVersion) fail();
    return result;
  };
  const start = daemon();
  const codexName = name => /^codex(?:\.exe)?$/i.test(path.basename(name));
  const signature = file => {
    const s = fs.statSync(file,{bigint:true});
    if (!s.isFile() || platform !== 'win32' && Number(s.uid) !== uid && s.uid !== 0n) fail();
    return [s.dev,s.ino,s.size,s.mtimeNs].join(':');
  };
  const managed = () => {
    if (start.managedCodexVersion !== expectedVersion || typeof start.managedCodexPath !== 'string' ||
        !path.isAbsolute(start.managedCodexPath) || !codexName(start.managedCodexPath)) fail();
    const binary = fs.realpathSync(start.managedCodexPath), key = signature(binary);
    return {binary,recheck(end) {
      if (end.managedCodexVersion !== expectedVersion || end.managedCodexPath !== start.managedCodexPath ||
          fs.realpathSync(end.managedCodexPath) !== binary || signature(binary) !== key) fail();
    }};
  };
  const linux = () => {
    if (typeof start.socketPath !== 'string' || !path.isAbsolute(start.socketPath)) fail();
    const socket = fs.realpathSync(start.socketPath);
    const socketKey = () => {
      const s = fs.statSync(socket,{bigint:true});
      if (!s.isSocket() || Number(s.uid) !== uid) fail();
      return [s.dev,s.ino].join(':');
    };
    const key = socketKey();
    const inodeForSocket = () => {
      const fd = fs.openSync('/proc/net/unix','r');
      const bytes = Buffer.alloc(2*1024*1024);
      let offset = 0;
      try {
        for (let n; offset < bytes.length && (n=fs.readSync(fd,bytes,offset,bytes.length-offset,null));) offset+=n;
      } finally { fs.closeSync(fd); }
      if (offset === bytes.length) fail();
      const listeners = bytes.toString('utf8',0,offset).split('\n').map(line=>
        /^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+)\s+(.+)$/.exec(line))
        .filter(row=>row?.[2] === socket);
      if (listeners.length !== 1) fail();
      return listeners[0][1];
    };
    const inode = inodeForSocket(), link = 'socket:['+inode+']';
    const processes = fs.readdirSync('/proc').filter(name=>/^\d+$/.test(name));
    if (processes.length > 8192) fail();
    const owners = [];
    for (const pid of processes) {
      const directory = '/proc/'+pid;
      try {
        if (fs.statSync(directory).uid !== uid) continue;
        const handles = fs.readdirSync(directory+'/fd');
        if (handles.length > 8192) continue;
        const handle = handles.find(fd => {
          try { return fs.readlinkSync(directory+'/fd/'+fd) === link; } catch { return false; }
        });
        if (handle !== undefined) owners.push({directory,handle});
      } catch { /* The OS may retire a process while enumerating. */ }
    }
    if (owners.length !== 1) fail();
    const {directory,handle} = owners[0], binary = directory+'/exe';
    if (!codexName(fs.readlinkSync(binary).replace(/ \(deleted\)$/,''))) fail();
    const binaryKey = signature(binary);
    const processStart = () => fs.readFileSync(directory+'/stat','utf8').split(') ').at(-1).split(' ')[19];
    const started = processStart();
    return {binary,recheck(end) {
      if (end.socketPath !== start.socketPath || fs.realpathSync(end.socketPath) !== socket ||
          socketKey() !== key || inodeForSocket() !== inode || processStart() !== started ||
          fs.readlinkSync(directory+'/fd/'+handle) !== link || signature(binary) !== binaryKey) fail();
    }};
  };
  // On Linux qualify the socket's actual executable, even if an upgrade
  // unlinked it. Other hosts can use the version-matched managed package.
  const target = platform === 'linux' ? linux() : managed();
  if (command(target.binary,['--version']).trim() !== 'codex-cli '+expectedVersion) fail();
  target.recheck(daemon());
  return {binary:target.binary, recheck:()=>target.recheck(daemon())};
}
