'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeManifest, saveLocalPatches } = require('../bin/install.js');
const { cleanup } = require('./helpers.cjs');
const { INSTALL_TIMEOUT_MS } = require('./helpers/timeouts.cjs');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const manifestName = 'gsd-file-manifest.json';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-manifest-source-'));
  t.after(() => cleanup(root));
  fs.mkdirSync(path.join(root, 'gsd-core'));
  return root;
}

test('D3-05 full regeneration preserves an unwritten entry and detects its edit', t => {
  const root = fixture(t);
  const rel = 'gsd-core/retained.md';
  fs.writeFileSync(path.join(root, rel), 'hand edit');
  fs.writeFileSync(path.join(root, manifestName), JSON.stringify({ files: { [rel]: hash('build') } }));
  const manifest = writeManifest(root, 'claude');
  assert.equal(manifest.files[rel], hash('build'));
  assert.deepEqual(saveLocalPatches(root), [rel]);
  assert.equal(fs.readFileSync(path.join(root, 'gsd-local-patches', rel), 'utf8'), 'hand edit');
});

test('D3-05 full regeneration never adopts an unrecorded file from disk', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'gsd-core/unowned.md'), 'local only');
  assert.equal(writeManifest(root, 'claude').files['gsd-core/unowned.md'], undefined);
});

test('D3-05 regeneration attests write inputs even after the destination changes', t => {
  const { createManifestWriteSession } = require('../bin/install-manifest-source.cjs');
  const root = fixture(t);
  const session = createManifestWriteSession(fs);
  const dest = path.join(root, 'gsd-core/written.md');
  session.fs.writeFileSync(dest, 'build bytes');
  fs.writeFileSync(dest, 'later edit');
  const manifest = writeManifest(root, 'claude', { writtenFiles: session.writtenFiles });
  assert.equal(manifest.files['gsd-core/written.md'], hash('build bytes'));
  assert.deepEqual(saveLocalPatches(root), ['gsd-core/written.md']);
});

test('D3-05 copy operations record source bytes and failed writes record nothing', t => {
  const { createManifestWriteSession } = require('../bin/install-manifest-source.cjs');
  const root = fixture(t);
  const session = createManifestWriteSession(fs);
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'built.txt'), 'copied build');
  session.fs.copyFileSync(path.join(source, 'built.txt'), path.join(root, 'gsd-core/one.txt'));
  session.fs.cpSync(source, path.join(root, 'gsd-core/tree'), { recursive: true });
  fs.writeFileSync(path.join(root, 'gsd-core/one.txt'), 'edited');
  fs.writeFileSync(path.join(root, 'gsd-core/tree/built.txt'), 'edited');
  assert.throws(() => session.fs.writeFileSync(path.join(root, 'missing/fail'), 'never written'));
  assert.equal(session.writtenFiles.has(path.join(root, 'missing/fail')), false);
  const manifest = writeManifest(root, 'claude', { writtenFiles: session.writtenFiles });
  assert.equal(manifest.files['gsd-core/one.txt'], hash('copied build'));
  assert.equal(manifest.files['gsd-core/tree/built.txt'], hash('copied build'));
});

for (const [runtime, passes] of [['claude', 1], ['codex', 2], ['cursor', 2], ['windsurf', 2], ['cline', 2]]) {
  test(`D3-05 ${runtime} reinstall keeps build hashes through all ${passes} full regeneration passes`, t => {
    const { spawnSync } = require('node:child_process');
    const { installSpawnEnv } = require('./helpers.cjs');
    const root = fixture(t);
    const config = path.join(root, 'runtime');
    const script = `
      const fs = require('node:fs');
      const path = require('node:path');
      const assert = require('node:assert/strict');
      const crypto = require('node:crypto');
      const config = ${JSON.stringify(config)};
      const version = path.join(config, 'gsd-core/VERSION');
      const retained = path.join(config, 'gsd-core/retained.md');
      const manifestPath = path.join(config, ${JSON.stringify(manifestName)});
      process.argv = [process.execPath, ${JSON.stringify(path.resolve(__dirname, '../bin/install.js'))}, '--${runtime}', '--global', '--config-dir', config];
      const installer = require(${JSON.stringify(path.resolve(__dirname, '../bin/install.js'))});
      installer.install(true, '${runtime}');
      const initial = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const buildHash = crypto.createHash('sha256').update(fs.readFileSync(version)).digest('hex');
      assert.equal(initial.files['gsd-core/VERSION'], buildHash);
      assert.equal(fs.readFileSync(version, 'utf8'), initial.version);
      assert.match(initial.version, /-envsn\\./);
      assert.equal(initial.source.repository, 'https://github.com/Envision-Construction/gsd-core');
      assert.match(initial.source.commit, /^[a-f0-9]{40}$/);
      initial.files['gsd-core/retained.md'] = '${hash('retained build')}';
      fs.writeFileSync(manifestPath, JSON.stringify(initial));
      fs.writeFileSync(version, 'edit before reinstall');
      const write = fs.writeFileSync;
      const snapshots = [];
      fs.writeFileSync = function(file, data, ...args) {
        const result = write.call(fs, file, data, ...args);
        if (file === version) {
          write.call(fs, version, 'edit after build write');
          write.call(fs, retained, 'retained edit');
        }
        if (file === manifestPath) snapshots.push(JSON.parse(data));
        return result;
      };
      try { installer.install(true, '${runtime}'); } finally { fs.writeFileSync = write; }
      assert.equal(snapshots.length, ${passes});
      for (const snapshot of snapshots) {
        assert.equal(snapshot.files['gsd-core/VERSION'], buildHash);
        assert.equal(snapshot.files['gsd-core/retained.md'], '${hash('retained build')}');
      }
      assert.equal(fs.readFileSync(path.join(config, 'gsd-local-patches/gsd-core/VERSION'), 'utf8'), 'edit before reinstall');
      assert.ok(installer.saveLocalPatches(config).includes('gsd-core/VERSION'));
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: root,
      env: installSpawnEnv({ HOME: root, USERPROFILE: root, GSD_HOME: path.join(root, 'gsd-home'), GSD_TEST_MODE: '1' }),
      encoding: 'utf8', timeout: INSTALL_TIMEOUT_MS * 3, maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  });
}

for (const previous of [null, [], { files: [] }, { files: 'invalid' }]) {
  test(`D3-05 malformed prior manifest cannot authorize disk bytes: ${JSON.stringify(previous)}`, t => {
    const root = fixture(t);
    fs.writeFileSync(path.join(root, manifestName), JSON.stringify(previous));
    fs.writeFileSync(path.join(root, 'gsd-core/unrecorded.md'), 'local only');
    assert.deepEqual(writeManifest(root, 'claude').files, {});
  });
}
