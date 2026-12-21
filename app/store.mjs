import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync, statSync, openSync, fsyncSync, closeSync, unlinkSync,
} from "node:fs";
import { hash } from "node:crypto";
import { join } from "node:path";
// The companion is the sole writer. Reject stale snapshots after an
// out-of-band restore or another instance replacing the file.
function revision(path) {
  const info = statSync(path, { bigint:true, throwIfNoEntry:false });
  return info && {
    identity: [info.dev, info.ino, info.size, info.mtimeNs].join("/"),
    changed: info.ctimeNs,
  };
}
export class Store {
  constructor(root) {
    this.root = root;
    mkdirSync(root, { recursive: true });
    this.path = join(root, "settings.json");
    this.revision = revision(this.path);
    const bytes = this.revision && readFileSync(this.path);
    this.digest = bytes && hash("sha256", bytes);
    this.data = bytes
      ? JSON.parse(bytes.toString("utf8"))
      : {
          schema: 1,
          projects: {},
          grants: {},
          usage: {},
          audit: [],
          connectors: {},
        };
    if (this.data.schema !== 1)
      throw new Error(
        "Unsupported settings schema; preserve state and migrate explicitly.",
      );
  }
  // Used only for synchronous preparations with no external side effects.
  // If preparation throws, persist its partial recovery records as before.
  batchSync(prepare) {
    if (this.batching) return prepare();
    this.batching = true;
    try {
      return prepare();
    } finally {
      this.batching = false;
      if (this.savePending) {
        this.savePending = false;
        this.save();
      }
    }
  }
  save() {
    if (this.batching) {
      this.savePending = true;
      return;
    }
    const temp = `${this.path}.${process.pid}.tmp`;
    const check = () => {
      const current = revision(this.path);
      // Updating the state folder's inherited Windows permissions also
      // changes the file's ctime. Only tolerate metadata changes if both
      // the file identity and the previously loaded bytes still match.
      if (current?.identity !== this.revision?.identity ||
          (current?.changed !== this.revision?.changed &&
           hash("sha256", readFileSync(this.path)) !== this.digest))
        throw new Error("Saved settings changed outside this companion. Reload before saving.");
    };
    check();
    const serialized = JSON.stringify(this.data, null, 2);
    writeFileSync(temp, serialized, { mode: 0o600, flag: 'wx', flush: true });
    try {
      check();
      renameSync(temp, this.path);
    } catch (error) {
      try { unlinkSync(temp); } catch {}
      throw error;
    }
    this.revision = revision(this.path);
    this.digest = hash("sha256", serialized);
    if (process.platform !== "win32") {
      const fd = openSync(this.root, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
  }
  audit(action, details = {}) {
    this.data.audit.push({ at: new Date().toISOString(), action, ...details });
    this.data.audit = this.data.audit.slice(-300);
    this.save();
  }
}
