import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync, statSync, openSync, fsyncSync, closeSync, unlinkSync,
} from "node:fs";
import { join } from "node:path";
// The companion is the sole writer. Reject stale snapshots after an
// out-of-band restore or another instance replacing the file.
function revision(path) {
  const info = statSync(path, { bigint:true, throwIfNoEntry:false });
  return info && [info.dev, info.ino, info.size, info.ctimeNs].join('/');
}
export class Store {
  constructor(root) {
    this.root = root;
    mkdirSync(root, { recursive: true });
    this.path = join(root, "settings.json");
    this.revision = revision(this.path);
    this.data = existsSync(this.path)
      ? JSON.parse(readFileSync(this.path, "utf8"))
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
      if (revision(this.path) !== this.revision)
        throw new Error("Saved settings changed outside this companion. Reload before saving.");
    };
    check();
    writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    try {
      check();
      renameSync(temp, this.path);
    } catch (error) {
      try { unlinkSync(temp); } catch {}
      throw error;
    }
    this.revision = revision(this.path);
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
