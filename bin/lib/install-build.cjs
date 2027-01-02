'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execGit } = require('../../gsd-core/bin/lib/shell-command-projection.cjs');

const REPOSITORY = 'https://github.com/Envision-Construction/gsd-core';
const STAMP = 'gsd-build.json';

/** Source identity seam: local Git for checkouts, a build stamp for packages. */
function readBuildIdentity(root) {
  if (!fs.existsSync(path.join(root, '.git'))) {
    let build;
    try { build = JSON.parse(fs.readFileSync(path.join(root, 'bin', STAMP), 'utf8')); }
    catch { throw new Error('GSD source identity requires a build stamp. Run npm run build:stamp in the source checkout before packaging.'); }
    if (build.repository !== REPOSITORY || !/^[a-f0-9]{40}$/.test(build.commit)
      || typeof build.buildId !== 'string' || !build.buildId.includes(build.commit)
      || typeof build.version !== 'string' || !build.version.includes('-envsn.')
      || typeof build.development !== 'boolean') {
      throw new Error('Invalid GSD build stamp');
    }
    return build;
  }
  const git = (...args) => {
    const result = execGit(args, { cwd: root, timeout: 10000 });
    if (result.exitCode !== 0) throw new Error(`Cannot identify GSD source: ${result.stderr || 'Git failed'}`);
    return result.stdout.trim();
  };
  const commit = git('rev-parse', '--verify', 'HEAD');
  const tags = git('tag', '--points-at', 'HEAD').split('\n').filter(Boolean).sort();
  const tag = tags.find(value => /-envsn\./.test(value)) || tags[0] || null;
  const { version: packageVersion } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const taggedVersion = tag && tag.replace(/^v/, '');
  const version = tag
    ? (/^\d+\.\d+\.\d+-envsn\.[\w.-]+$/.test(taggedVersion) ? taggedVersion : `${packageVersion}-envsn.1`)
    : `${packageVersion}-envsn.dev.${commit.slice(0, 12)}`;
  return { repository: REPOSITORY, commit, buildId: `${tag || 'development'}@${commit}`, tag, development: tag === null, version };
}

function stampBuildIdentity(root) {
  const build = readBuildIdentity(root);
  fs.writeFileSync(path.join(root, 'bin', STAMP), JSON.stringify(build, null, 2) + '\n');
  return build;
}

if (require.main === module) {
  if (process.argv[2] !== '--stamp') throw new Error('Usage: node bin/lib/install-build.cjs --stamp');
  stampBuildIdentity(path.resolve(__dirname, '..', '..'));
}

module.exports = { readBuildIdentity, stampBuildIdentity };
