'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const hashBytes = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * Deep module with a small interface: a filesystem adapter and a write journal.
 * The installer and its existing install-fs seam share this write journal for one
 * synchronous run. No process-global fs methods are replaced. Hashes come from
 * write inputs or copy sources, never from reading the destination back.
 */
function createManifestWriteSession(base, writtenFiles = new Map()) {
  const record = (file, hash) => writtenFiles.set(path.resolve(file), hash);
  const adapter = {
    ...base,
    writeFileSync(file, data, options) {
      const encoding = typeof options === 'string' ? options : options?.encoding;
      const hash = hashBytes(typeof data === 'string' ? Buffer.from(data, encoding || 'utf8') : data);
      const result = base.writeFileSync(file, data, options);
      record(file, hash);
      return result;
    },
    copyFileSync(source, destination, ...options) {
      const hash = hashBytes(base.readFileSync(source));
      const result = base.copyFileSync(source, destination, ...options);
      record(destination, hash);
      return result;
    },
    cpSync(source, destination, options = {}) {
      const copied = new Map();
      const result = base.cpSync(source, destination, {
        ...options,
        filter(from, to) {
          if (options.filter && !options.filter(from, to)) return false;
          const stat = options.dereference ? base.statSync(from) : base.lstatSync(from);
          if (stat.isFile() && !(options.force === false && base.existsSync(to))) {
            copied.set(path.resolve(to), hashBytes(base.readFileSync(from)));
          }
          return true;
        },
      });
      for (const [file, hash] of copied) record(file, hash);
      return result;
    },
  };
  // Observe only write methods on the existing install adapter. Its identity
  // remains intact, preserving descriptor-bound reads and native temp creation.
  function withAdapter(target, fn) {
    const original = { ...target };
    const recording = createManifestWriteSession(original, writtenFiles).fs;
    const methods = ['writeFileSync', 'copyFileSync', 'cpSync'];
    for (const method of methods) target[method] = recording[method];
    try { return fn(); }
    finally { for (const method of methods) target[method] = original[method]; }
  }
  return { fs: adapter, writtenFiles, withAdapter };
}

module.exports = { createManifestWriteSession };
