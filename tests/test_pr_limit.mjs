// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Arcane Lantern <https://github.com/ArcaneLantern>
//
// Runs the script inside .github/workflows/pr-limit.yml against a made-up GitHub:  node --test tests/test_pr_limit.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const yml = readFileSync(new URL('../.github/workflows/pr-limit.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const script = yml.split('          script: |\n')[1].split('\n').map(l => l.slice(12)).join('\n');
const env = Object.fromEntries([...yml.matchAll(/^ {10}([A-Z_]+): "([^"]*)"/gm)].map(m => [m[1], m[2]]));
const LABEL = env.LABEL;
const NOW = Date.parse('2027-01-20T12:00:00Z');
const ago = days => new Date(NOW - days * 864e5).toISOString();

export async function run({ prs, me, action = 'opened', sender, comments = [], failList, access = 'read', type = 'User' }) {
  Object.assign(process.env, env);
  const AsyncFunction = (async () => {}).constructor;
  const wrote = [];
  const issue = p => ({ number: p.number, state: p.state ?? 'closed', created_at: p.at, user: { login: 'contributor' },
    labels: (p.labels ?? []).map(name => ({ name })), ...(p.issue ? {} : { pull_request: {} }) });
  const api = {
    repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: access } }), listForOrg: () => ['fx3', 'zve1', 'kit'].map(name => ({ name })) },
    issues: {
      listForRepo: ({ repo, creator }) => { if (failList) throw new Error('GitHub is down'); return prs.filter(p => p.repo === repo && (p.user ?? 'contributor').toLowerCase() === creator.toLowerCase()).map(issue); },
      listComments: () => comments,
    },
    pulls: { update: a => wrote.push(['close', a]) },
  };
  for (const n of ['addLabels', 'removeLabel', 'createComment', 'updateComment']) api.issues[n] = a => wrote.push([n, a]);
  const github = { rest: api, paginate: async (f, a) => f(a) };
  const context = { repo: { owner: 'ArcaneLantern', repo: me.repo }, payload: { action, sender: { login: sender ?? me.user ?? 'contributor' },
    pull_request: { number: me.number, created_at: me.at, user: { login: me.user ?? 'contributor', type }, labels: (me.labels ?? []).map(name => ({ name })) } } };
  const core = { info() {}, notice() {} };
  await new AsyncFunction('github', 'context', 'core', script)(github, context, core);
  return wrote;
}
const me = { repo: 'fx3', number: 50, at: ago(0), state: 'open' };
const pr = (repo, number, days, state = 'closed', labels = []) => ({ repo, number, at: ago(days), state, labels });
const closed = w => w.some(x => x[0] === 'close');
const text = w => w.find(x => x[0].endsWith('Comment'))[1].body;

test('the limits are the agreed ones', () => {
  assert.deepEqual([env.MAX_OPEN, env.MAX_NEW], ['2', '4']);
});
test('first and second open one stay, the third goes', async () => {
  assert.equal(closed(await run({ prs: [me], me })), false);
  assert.equal(closed(await run({ prs: [me, pr('zve1', 1, 20, 'open')], me })), false);
  const w = await run({ prs: [me, pr('zve1', 1, 20, 'open'), pr('kit', 2, 30, 'open')], me });
  assert.deepEqual(w.map(x => x[0]), ['close', 'addLabels', 'createComment']);
  assert.equal(w[0][1].state, 'closed');
  assert.match(text(w), /2 open pull requests/);
  assert.doesNotMatch(text(w), /next place/);
});
test('four in 7 days stay, the fifth goes, across repositories', async () => {
  const three = [pr('zve1', 1, 1), pr('kit', 2, 2), pr('fx3', 3, 3)];
  assert.equal(closed(await run({ prs: [me, ...three], me })), false);
  const w = await run({ prs: [me, ...three, pr('zve1', 4, 6)], me });
  assert.equal(closed(w), true);
  assert.match(text(w), /free from 2027-01-21 12:00 UTC/);
  assert.equal(closed(await run({ prs: [me, ...three, pr('zve1', 4, 7.1)], me })), false);
});
test('refused ones and plain issues do not count', async () => {
  const refused = [1, 2, 3, 4, 5].map(n => pr('zve1', n, 1, 'closed', [LABEL]));
  const issues = [6, 7, 8, 9].map(n => ({ ...pr('zve1', n, 1, 'open'), issue: true }));
  assert.equal(closed(await run({ prs: [me, ...refused, ...issues], me })), false);
});
test('five opened in the same second: exactly two stay', async () => {
  const burst = ['fx3', 'fx3', 'zve1', 'zve1', 'kit'].map((repo, i) => pr(repo, i + 1, 0, 'open'));
  const res = await Promise.all(burst.map(p => run({ prs: burst, me: p })));
  assert.equal(res.filter(w => !closed(w)).length, 2);
});
test('the same limit for every contributor, each with a count of their own', async () => {
  const full = [pr('zve1', 1, 1, 'open'), pr('kit', 2, 1, 'open')];
  assert.deepEqual(await run({ prs: full, me: { ...me, user: 'somebody' } }), []);
  const theirs = full.map(p => ({ ...p, user: 'somebody' }));
  assert.equal(closed(await run({ prs: theirs, me: { ...me, user: 'somebody' } })), true);
  assert.equal(closed(await run({ prs: full, me: { ...me, user: 'Contributor' } })), true);
});
test('maintainers and bots have no limit', async () => {
  const full = [pr('zve1', 1, 1, 'open'), pr('kit', 2, 1, 'open')];
  for (const access of ['admin', 'write']) assert.deepEqual(await run({ prs: full, me, access }), []);
  assert.deepEqual(await run({ prs: full, me, type: 'Bot' }), []);
});
test('reopened by the author is checked, by a maintainer is allowed and counts again', async () => {
  const old = { ...me, at: ago(30), labels: [LABEL] };
  const full = [pr('zve1', 1, 1, 'open'), pr('kit', 2, 1, 'open')];
  assert.equal(closed(await run({ prs: [old, ...full], me: old, action: 'reopened' })), true);
  const w = await run({ prs: [old, ...full], me: old, action: 'reopened', sender: 'maintainer' });
  assert.deepEqual(w.map(x => x[0]), ['removeLabel']);
});
test('run again: the comment is changed, not added', async () => {
  const full = [pr('zve1', 1, 1, 'open'), pr('kit', 2, 1, 'open')];
  const comments = [{ id: 9, user: { type: 'Bot' }, body: `<!-- pr-limit ${env.BUILD} -->\nold` }];
  assert.equal((await run({ prs: full, me, comments })).at(-1)[0], 'updateComment');
});
test('GitHub not answering: an error, and nothing is closed', async () => {
  await assert.rejects(run({ prs: [], me, failList: true }), /down/);
});
