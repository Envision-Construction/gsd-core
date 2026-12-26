'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { cleanup } = require('./helpers.cjs');
const { SEAM_DEFAULT_TIMEOUT_MS } = require('./helpers/timeouts.cjs');

const TOOLS = path.resolve(__dirname, '../gsd-core/bin/gsd-tools.cjs');
const ROLES = ['gsd-executor', 'gsd-code-reviewer'];
const CODEX_DEFAULTS = {
  model_overrides: {
    'gsd-executor': 'codex-test-model',
    'gsd-code-reviewer': 'codex-test-model',
  },
  effort: {
    agent_overrides: {
      'gsd-executor': 'high',
      'gsd-code-reviewer': 'high',
    },
  },
};

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function fixture(t, planningExists, scopedDefaults = CODEX_DEFAULTS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-codex-scoped-roles-'));
  t.after(() => cleanup(root));
  const home = path.join(root, 'home');
  const codexHome = path.join(root, 'custom-codex-home');
  const project = path.join(root, 'project');
  const sharedFile = path.join(home, '.gsd/defaults.json');
  const scopedFile = path.join(codexHome, '.gsd/defaults.json');
  const configFile = path.join(project, '.planning/config.json');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  if (planningExists) fs.mkdirSync(path.dirname(configFile));
  writeJson(sharedFile, {
    model_profile: 'inherit',
    resolve_model_ids: 'omit',
    effort: {
      agent_overrides: {
        'gsd-planner': 'low',
      },
    },
  });
  if (scopedDefaults) writeJson(scopedFile, scopedDefaults);
  return { home, codexHome, project, sharedFile, scopedFile, configFile };
}

function run(f, args, runtime = 'codex', extraEnv = {}) {
  // Fresh child processes avoid module caches and ambient runtime/session state.
  // Do not inherit GSD_HOME or a runtime marker from the developer's shell.
  const env = {
    PATH: process.env.PATH || '',
    HOME: f.home,
    USERPROFILE: f.home,
    CODEX_HOME: f.codexHome,
    GSD_RUNTIME: runtime,
    ...extraEnv,
    GSD_TEST_MODE: '1',
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  const child = spawnSync(process.execPath, args, {
    cwd: f.project,
    env,
    encoding: 'utf8',
    timeout: SEAM_DEFAULT_TIMEOUT_MS,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

function resolveRoles(f, runtime = 'codex') {
  const files = [f.sharedFile, f.scopedFile, f.configFile];
  const before = files.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const planningExists = fs.existsSync(path.dirname(f.configFile));
  const result = Object.fromEntries(ROLES.map(role => {
    const resolved = run(f, [TOOLS, 'resolve-model', role], runtime);
    return [role, { model: resolved.model, effort: resolved.effort }];
  }));
  assert.deepEqual(
    files.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
    before,
    'resolution must preserve defaults and must not create or rewrite project config',
  );
  assert.equal(fs.existsSync(path.dirname(f.configFile)), planningExists);
  return result;
}

for (const planningExists of [false, true]) {
  const state = planningExists ? '.planning exists without config' : 'no .planning';

  test(`Codex scoped role pins override shared inherit/omit defaults: ${state}`, t => {
    const f = fixture(t, planningExists);
    assert.deepEqual(resolveRoles(f), {
      'gsd-executor': { model: 'codex-test-model', effort: 'high' },
      'gsd-code-reviewer': { model: 'codex-test-model', effort: 'high' },
    });
  });

  test(`Codex effort overrides are read rather than coinciding with built-ins: ${state}`, t => {
    const f = fixture(t, planningExists, {
      ...CODEX_DEFAULTS,
      effort: {
        agent_overrides: {
          'gsd-executor': 'medium',
          'gsd-code-reviewer': 'max',
        },
      },
    });
    const resolved = resolveRoles(f);
    assert.deepEqual(ROLES.map(role => resolved[role].effort), ['medium', 'max']);
  });

  test(`existing shared role conflicts stay visible and other roles still get scoped pins: ${state}`, t => {
    const f = fixture(t, planningExists);
    writeJson(f.sharedFile, {
      model_overrides: { 'gsd-executor': 'shared-model' },
      effort: { agent_overrides: { 'gsd-executor': 'low' } },
    });
    assert.deepEqual(resolveRoles(f), {
      'gsd-executor': { model: 'shared-model', effort: 'low' },
      'gsd-code-reviewer': { model: 'codex-test-model', effort: 'high' },
    });
  });

  test(`Codex scoped defaults do not affect Claude role resolution: ${state}`, t => {
    const f = fixture(t, planningExists, null);
    const baseline = resolveRoles(f, 'claude');
    writeJson(f.scopedFile, CODEX_DEFAULTS);
    assert.deepEqual(resolveRoles(f, 'claude'), baseline);
  });
}

test('explicit project role configuration wins over Codex defaults', t => {
  const f = fixture(t, true);
  writeJson(f.configFile, {
    model_overrides: {
      'gsd-executor': 'project-executor-model',
      'gsd-code-reviewer': 'project-reviewer-model',
    },
    effort: {
      agent_overrides: {
        'gsd-executor': 'medium',
        'gsd-code-reviewer': 'low',
      },
    },
  });
  assert.deepEqual(resolveRoles(f), {
    'gsd-executor': { model: 'project-executor-model', effort: 'medium' },
    'gsd-code-reviewer': { model: 'project-reviewer-model', effort: 'low' },
  });
});

function resolution(f, env) {
  const loader = path.join(path.dirname(TOOLS), 'lib/config-loader.cjs');
  return run(f, ['-e', 'console.log(JSON.stringify(require(process.argv[1]).loadConfigResolved(process.cwd(), {persist:false})))', loader], 'codex', env);
}

test('only role settings cross from the native home, with fallback provenance retained', t => {
  const f = fixture(t, true);
  const baseline = resolution(f, { GSD_HOME: path.join(f.home, 'isolated') });
  assert.ok(!baseline.config.model_overrides);
  writeJson(f.scopedFile, { ...CODEX_DEFAULTS, model_profile: 'inherit', commit_docs: !baseline.config.commit_docs });
  const result = resolution(f);
  assert.equal(result.source, 'builtin-defaults');
  assert.equal(result.degraded, false);
  assert.equal(result.config.commit_docs, baseline.config.commit_docs);
  assert.equal(result.config.model_profile, baseline.config.model_profile);
  assert.deepEqual(result.config.model_overrides, CODEX_DEFAULTS.model_overrides);
});

test('a malformed scoped file cannot yield a healthy resolution', t => {
  const f = fixture(t, true);
  fs.writeFileSync(f.scopedFile, '{');
  const result = resolution(f);
  assert.equal(result.degraded, true);
  assert.equal(result.reason, 'config_unparseable');
});

test('malformed shared role settings cannot be bypassed by a planning directory', t => {
  const f = fixture(t, true);
  fs.writeFileSync(f.sharedFile, '{');
  assert.equal(resolution(f).degraded, true);
});

test('a malformed project never picks up healthy Codex defaults', t => {
  const f = fixture(t, true);
  fs.writeFileSync(f.configFile, '{');
  const result = resolution(f);
  assert.equal(result.degraded, true);
  assert.ok(!result.config.model_overrides);
});
