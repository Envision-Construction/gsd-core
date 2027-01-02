'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { cleanup } = require('./helpers.cjs');
const { GIT_TIMEOUT_MS, INSTALL_TIMEOUT_MS } = require('./helpers/timeouts.cjs');

function sourceFixture(t, tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-build-source-'));
  t.after(() => cleanup(root));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.20.1' }));
  const git = (...args) => execFileSync('git', args, { cwd: root, timeout: GIT_TIMEOUT_MS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('add', 'package.json');
  git('-c', 'user.name=avireddy0', '-c', 'user.email=avireddy0@gmail.com', 'commit', '-qm', 'test: create build source fixture');
  if (tag) git('tag', tag);
  return { root, commit: git('rev-parse', 'HEAD') };
}

for (const tag of [null, 'v1.20.1-envsn.4', 'v1.20.1']) {
  test(`D3-05 ${tag || 'untagged'} build records source and an honest version`, t => {
    const { readBuildIdentity, stampBuildIdentity } = require('../bin/install-build.cjs');
    const { root, commit } = sourceFixture(t, tag);
    const build = readBuildIdentity(root);
    assert.equal(build.repository, 'https://github.com/Envision-Construction/gsd-core');
    assert.equal(build.commit, commit);
    assert.equal(build.tag, tag);
    assert.equal(build.development, tag === null);
    assert.ok(build.buildId.includes(commit));
    assert.match(build.version, /-envsn\./);
    if (tag === null) assert.match(build.version, /-envsn\.dev\./);
    if (tag === 'v1.20.1-envsn.4') assert.equal(build.version, '1.20.1-envsn.4');
    stampBuildIdentity(root);
    cleanup(path.join(root, '.git'));
    assert.deepEqual(readBuildIdentity(root), build, 'packaged builds retain provenance without Git');
    const source = path.resolve(__dirname, '..');
    for (const dir of ['gsd-core', 'scripts', 'hooks', 'capabilities', 'commands', 'agents']) {
      fs.symlinkSync(path.join(source, dir), path.join(root, dir), 'dir');
    }
    for (const file of ['install.js', 'install-build.cjs', 'install-manifest-source.cjs']) {
      fs.copyFileSync(path.join(source, 'bin', file), path.join(root, 'bin', file));
    }
    const installed = path.join(root, 'installed');
    fs.mkdirSync(installed);
    execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(root, 'bin/install.js'))}).writeManifest(${JSON.stringify(installed)}, 'claude')`], {
      env: { ...process.env, GSD_TEST_MODE: '1' }, timeout: INSTALL_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(installed, 'gsd-file-manifest.json'), 'utf8'));
    assert.deepEqual(manifest.source, build);
    assert.equal(manifest.version, build.version);
  });
}

test('D3-05 package without Git or a build stamp cannot claim a source commit', t => {
  const { readBuildIdentity } = require('../bin/install-build.cjs');
  const { root } = sourceFixture(t);
  cleanup(path.join(root, '.git'));
  assert.throws(() => readBuildIdentity(root), /build stamp/);
});
