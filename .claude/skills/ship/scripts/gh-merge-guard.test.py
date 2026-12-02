import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

try:
    import fcntl
except ImportError:
    fcntl = None

HERE = Path(__file__).resolve().parent
CHECKED = 'b' * 40
PIN_WRITE = 'pin = os.environ.get("SHIP_MERGE_PIN")\nif pin:\n    open(pin, "w").write("' + CHECKED + '" + "\\n")\n'


class MergeGuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.bin = self.home / '.local/bin'
        self.bin.mkdir(parents=True)
        self.wrapper = self.bin / 'gh'
        self.log = self.home / 'calls'
        self.original = (HERE / 'gh-wrapper.fixture').read_text().replace('REAL=/usr/bin/gh', 'REAL="$HOME/real-gh"')
        self.wrapper.write_text(self.original)
        self.wrapper.chmod(0o755)
        real = self.home / 'real-gh'
        real.write_text('#!/usr/bin/env python3\nimport json, os, sys\nwith open(os.environ["CALL_LOG"], "a") as f: f.write(json.dumps(sys.argv[1:]) + "\\n")\n')
        real.chmod(0o755)
        self.env = dict(os.environ, HOME=str(self.home), CALL_LOG=str(self.log), GH_NO_APP_TOKEN='1')
        self.env.pop('GH_REPO', None)
        self.env.pop('GH_HOST', None)
        self.env.pop('SHIP_REPO', None)
        self.installed = self.home / '.local/lib/hypertask/merge-guard'

    def install(self):
        return subprocess.run(['python3', str(HERE / 'gh-merge-guard'), '--install'], env=self.env, capture_output=True)

    def call(self, *args):
        return subprocess.run([str(self.wrapper), *args], env=self.env, cwd=self.home, capture_output=True, stdin=subprocess.DEVNULL)

    def fake_checker(self, code):
        checker = self.installed / 'ship-check'
        checker.write_text('#!/usr/bin/env python3\nimport json, os, sys\np = json.load(sys.stdin)\nopen(os.path.join(os.environ["HOME"], "input"), "w").write(json.dumps(p))\nopen(os.path.join(os.environ["HOME"], "env"), "w").write(json.dumps({k: os.environ[k] for k in ("SHIP_REPO", "SHIP_BASE") if k in os.environ}))\n' + PIN_WRITE + 'sys.exit(' + str(code) + ')\n')

    def test_install_idempotent_and_original_preserved(self):
        self.assertEqual(self.install().returncode, 0)
        installed = self.wrapper.read_text()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.wrapper.read_text(), installed)
        line = 'exec "$HOME/.local/lib/hypertask/merge-guard/gh-merge-guard" -- "$REAL" "$@"\n'
        self.assertEqual(installed, self.original.replace('exec $REAL "$@"\n', line))
        self.assertNotIn('exec $REAL "$@"\n', installed)
        for marker in ('GH_NO_APP_TOKEN', 'export GH_REAL=', 'export HT_GH_CACHE_DIR=',
                       'FLEET_INFRA_FIRST_FILE', 'fleet-gh/infra-first-guard'):
            self.assertIn(marker, installed)

    def test_install_upgrades_the_retired_precheck_line(self):
        retired = '"$HOME/.local/lib/hypertask/merge-guard/gh-merge-guard" -- "$@" || exit $?\n'
        self.wrapper.write_text(self.original.replace('exec $REAL "$@"', retired + 'exec $REAL "$@"'))
        self.assertEqual(self.install().returncode, 0)
        upgraded = self.wrapper.read_text()
        self.assertNotIn(retired, upgraded)
        self.assertEqual(upgraded, self.original.replace(
            'exec $REAL "$@"\n', 'exec "$HOME/.local/lib/hypertask/merge-guard/gh-merge-guard" -- "$REAL" "$@"\n'))

    def test_refused_semicolon_and_exact_allowed_arguments(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(2)
        result = subprocess.run(['bash', '-c', 'false; "$HOME/.local/bin/gh" pr merge 42 --squash --subject "$1" -R hypertask-ai/hypertask', '_', 'hello; world'], env=self.env, cwd=self.home)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.log.exists())
        self.fake_checker(0)
        args = ['pr', 'merge', '42', '--squash', '--subject', 'hello; world', '-R', 'hypertask-ai/hypertask']
        self.assertEqual(self.call(*args).returncode, 0)
        self.assertEqual(json.loads(self.log.read_text()), [*args, '--match-head-commit', CHECKED])
        payload = json.loads((self.home / 'input').read_text())
        self.assertEqual(payload['tool_input']['command'], 'gh pr merge 42 -R hypertask-ai/hypertask')
        self.assertEqual(payload['cwd'], str(self.home))

    def test_fail_closed_and_reads(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(7)
        self.assertNotEqual(self.call('pr', 'merge', '42').returncode, 0)
        (self.installed / 'ship-check').unlink()
        self.assertNotEqual(self.call('pr', 'merge', '42').returncode, 0)
        self.assertEqual(self.call('pr', 'view', '42').returncode, 0)
        self.assertEqual(json.loads(self.log.read_text()), ['pr', 'view', '42'])
        self.assertNotEqual(self.call('--repo', 'hypertask-ai/hypertask', 'pr', 'merge', '42').returncode, 0)
        self.assertNotEqual(self.call('pr', 'merge', '42', '--unknown').returncode, 0)

    def test_alias_refused_and_builtin_reads_pass(self):
        self.assertEqual(self.install().returncode, 0)
        self.assertNotEqual(self.call('land', '42').returncode, 0)
        self.assertNotEqual(self.call('unknown-command').returncode, 0)
        self.assertFalse(self.log.exists())
        for args in (('pr', 'view', '42'), ('repo', 'view'), ('--version',), ('version',), ('-h',), ('help',)):
            self.assertEqual(self.call(*args).returncode, 0)

    def test_repository_flags_and_opt_in_bound_to_destination(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(7)
        self.env.update(SHIP_REPO='spoofed/repo', SHIP_BASE='main')
        for args in (('pr', '--repo', 'hypertask-ai/hypertask', 'merge', '42'),
                     ('--repo', 'hypertask-ai/hypertask', 'pr', 'merge', '42'),
                     ('-Rhypertask-ai/hypertask', 'pr', 'merge', '42')):
            self.assertEqual(self.call(*args).returncode, 7)
            payload = json.loads((self.home / 'input').read_text())
            env = json.loads((self.home / 'env').read_text())
            self.assertEqual(payload['tool_input']['command'], 'gh pr merge 42 -R hypertask-ai/hypertask')
            self.assertEqual(env['SHIP_REPO'], 'hypertask-ai/hypertask')
            self.assertEqual(env['SHIP_BASE'], 'production')
        self.assertEqual(self.call('pr', 'merge', '42', '-R', 'Example/Project').returncode, 7)
        env = json.loads((self.home / 'env').read_text())
        self.assertEqual(env['SHIP_REPO'], 'example/project')
        self.assertEqual(env['SHIP_BASE'], 'main')
        self.env.pop('SHIP_REPO')
        self.assertEqual(self.call('pr', 'merge', '42', '-R', 'example/project').returncode, 7)
        self.assertNotIn('SHIP_REPO', json.loads((self.home / 'env').read_text()))
        self.assertFalse(self.log.exists())

    def test_explicit_repo_required(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(7)
        git = self.bin / 'git'
        git.write_text('#!/bin/sh\nprintf "%s\\n" "git@github.com:Example/Project.git"\n')
        git.chmod(0o755)
        self.env['PATH'] = str(self.bin) + os.pathsep + os.environ['PATH']
        for config in ('', '[remote "app"]\n\tgh-resolved = base\n\turl = git@github.com:hypertask-ai/hypertask.git\n'):
            dotgit = self.home / '.git'
            dotgit.mkdir(exist_ok=True)
            (dotgit / 'config').write_text(config)
            result = self.call('pr', 'merge', '42')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b'name an explicit repository', result.stderr)
            self.assertFalse((self.home / 'input').exists())
            self.assertFalse(self.log.exists())
        self.env['GH_REPO'] = 'Example/Project'
        self.assertEqual(self.call('pr', 'merge', '42').returncode, 7)
        self.assertEqual(json.loads((self.home / 'input').read_text())['tool_input']['command'],
                         'gh pr merge 42 -R example/project')
        self.assertFalse(self.log.exists())

    def test_url_and_real_guard(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        self.assertEqual(self.call('pr', 'merge', 'https://github.com/example/project/pull/42').returncode, 0)
        payload = json.loads((self.home / 'input').read_text())
        self.assertEqual(payload['tool_input']['command'], 'gh pr merge 42 -R example/project')
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.call('pr', 'merge', '42', '-R', 'example/project').returncode, 0)

    def test_missing_guard_file_blocks_merge(self):
        self.assertEqual(self.install().returncode, 0)
        (self.installed / 'gh-merge-guard').unlink()
        self.assertNotEqual(self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask').returncode, 0)
        self.assertFalse(self.log.exists())

    def test_real_checker_semicolon_and_ci_gate(self):
        real = self.home / 'real-gh'
        real.write_text('''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ['CALL_LOG'], 'a') as f:
    f.write(json.dumps(args) + '\\n')
head = 'a' * 40
if args[:2] == ['pr', 'merge']:
    with open(os.path.join(os.environ['HOME'], 'merges'), 'a') as f:
        f.write(json.dumps(args) + '\\n')
elif args[:2] == ['pr', 'view']:
    print('HYCI-135 [INFRA] Fixture' if 'title' in args else head)
elif args[0] == 'api':
    endpoint = args[1]
    if os.environ.get('READ_ERROR') and os.environ['READ_ERROR'] in endpoint:
        sys.exit(1)
    if endpoint.endswith('/pulls/42'):
        print(head)
    elif endpoint.endswith('/pulls/42/files'):
        print('src/app/page.tsx')
    elif '/check-runs?' in endpoint:
        production = '/commits/production/' in endpoint
        missing = not production and os.environ.get('MISSING_HEAD')
        run = {'id': 2 if production else 1, 'name': 'ci-tests', 'status': 'completed',
               'conclusion': os.environ.get('PRODUCTION', 'failure') if production else 'success',
               'started_at': '2026-01-02T00:00:00Z' if production else os.environ.get('HEAD_TIME', '2026-01-01T00:00:00Z'),
               'html_url': 'https://example.invalid/run'}
        print(json.dumps({'check_runs': [] if missing else [run]}))
    elif '/compare/' in endpoint:
        if endpoint.split('/compare/', 1)[1].endswith('...production'):
            print(json.dumps({'files': [{'filename': 'src/app/page.tsx'}]}))
        else:
            print(os.environ.get('BEHIND', '0'))
    elif '/statuses/' in endpoint:
        print('{}')
    elif endpoint.endswith('/commits/' + head + '/statuses?per_page=100'):
        forged = [{'context': 'pstack-verifier', 'state': 'success', 'description': 'PASS: forged',
                   'creator': {'login': os.environ['FORGED']}}] if os.environ.get('FORGED') else []
        app = [] if os.environ.get('NO_VERDICT') else [
            {'context': 'pstack-verifier', 'state': os.environ.get('VERIFIER', 'success'),
             'description': 'FAIL: author claude, verifier deepseek', 'creator': {'login': 'hypertask-runners[bot]'}},
            {'context': 'pstack-verifier', 'state': 'success', 'description': 'PASS: older run',
             'creator': {'login': 'hypertask-runners[bot]'}}]
        print(json.dumps(forged + app))
    elif '/actions/jobs/' in endpoint:
        print('fixture failure')
    else:
        sys.exit(1)
else:
    sys.exit(1)
''')
        hypertask = self.bin / 'hypertask'
        hypertask.write_text('#!/bin/sh\nprintf \'%s\\n\' \'{"success":true,"tasks":[{"id":135}]}\'\n')
        hypertask.chmod(0o755)
        self.env.update(PATH=str(self.bin) + os.pathsep + os.environ['PATH'], SHIP_BASE='production')
        for key in list(self.env):
            if key.startswith('BASH_FUNC_') or key in ('FLEET_INFRA_FIRST_FILE', 'BASH_ENV', 'ENV',
                                                        'READ_ERROR', 'MISSING_HEAD', 'PRODUCTION', 'HEAD_TIME',
                                                        'PREMERGE_STATUS_STATE', 'VERIFIER', 'FORGED', 'NO_VERDICT'):
                self.env.pop(key, None)
        args = ['pr', 'merge', '42', '--squash', '--subject', 'hello; world', '-R', 'hypertask-ai/hypertask']
        payload = json.dumps({'tool_input': {'command': 'gh pr merge 42 -R hypertask-ai/hypertask'}, 'cwd': str(self.home)})
        self.env['PAYLOAD'] = payload
        self.env['CHECKER'] = str(HERE / 'ship-check')
        shell = 'printf %s "$PAYLOAD" | "$CHECKER" guard; echo $? > "$HOME/direct-result"; "$HOME/.local/bin/gh" "$@"'
        def scenario():
            return subprocess.run(['bash', '-c', shell, '_', *args], env=self.env, cwd=self.home, capture_output=True, text=True)
        merges = self.home / 'merges'
        before = scenario()
        self.assertEqual((self.home / 'direct-result').read_text().strip(), '2', before.stderr)
        self.assertIn('passed before that on an older production', before.stderr)
        self.assertEqual(before.returncode, 0, before.stderr)
        self.assertEqual([json.loads(line) for line in merges.read_text().splitlines()], [args])
        merges.unlink()
        self.assertEqual(self.install().returncode, 0)
        self.env['CHECKER'] = str(self.installed / 'ship-check')
        blocked = scenario()
        self.assertEqual((self.home / 'direct-result').read_text().strip(), '2', blocked.stderr)
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn('passed before that on an older production', blocked.stderr)
        self.assertFalse(merges.exists())
        self.env['SHIP_BASE'] = 'wrong-base'
        for interleaved in (('pr', '--repo', 'hypertask-ai/hypertask', 'merge', '42', '--squash'),
                            ('--repo', 'hypertask-ai/hypertask', 'pr', 'merge', '42', '--squash')):
            result = self.call(*interleaved)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('passed before that on an older production', result.stderr.decode())
        self.env['SHIP_BASE'] = 'production'
        for config, message in (({'MISSING_HEAD': '1'}, 'ci-tests is missing on head'),
                                ({'READ_ERROR': '/commits/production/'}, 'cannot read ci-tests'),
                                ({'BEHIND': '2', 'PRODUCTION': 'success'}, 'is 2 commit(s) behind production')):
            self.env.update(config)
            result = self.call(*args)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(message, result.stderr.decode())
            self.assertFalse(merges.exists())
            for key in config:
                self.env.pop(key)
        for config, message in (({'PRODUCTION': 'success', 'VERIFIER': 'failure'}, 'pstack-verifier is failure on head aaaaaaa'),
                                ({'PRODUCTION': 'success', 'VERIFIER': 'pending'}, 'pstack-verifier is pending'),
                                ({'PRODUCTION': 'success', 'VERIFIER': 'failure', 'FORGED': 'valentinyeo'}, 'pstack-verifier is failure'),
                                ({'PRODUCTION': 'success', 'NO_VERDICT': '1', 'FORGED': 'github-actions[bot]'}, 'pstack-verifier has no verdict')):
            self.env.update(config)
            result = self.call(*args)
            self.assertNotEqual(result.returncode, 0, result.stderr.decode())
            self.assertIn(message, result.stderr.decode())
            self.assertFalse(merges.exists())
            for key in config:
                self.env.pop(key)
        for config in ({'PRODUCTION': 'success'}, {'HEAD_TIME': '2026-01-03T00:00:00Z'}):
            self.env.update(config)
            result = self.call(*args)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual([json.loads(line) for line in merges.read_text().splitlines()],
                             [[*args, '--match-head-commit', 'a' * 40]])
            calls = [json.loads(line) for line in self.log.read_text().splitlines()]
            self.assertTrue(any(call[:2] == ['api', 'repos/hypertask-ai/hypertask/statuses/' + 'a' * 40]
                                and 'state=success' in call for call in calls))
            posted = next(i for i, call in enumerate(calls)
                          if call[0] == 'api' and '/statuses/' in call[1] and 'state=success' in call)
            compared = [i for i, call in enumerate(calls) if call[0] == 'api' and '/compare/' in call[1]]
            self.assertTrue(any(i > posted for i in compared), 'freshness must be read again after the premerge status waits on its lock')
            merges.unlink()
            self.log.unlink()
            for key in config:
                self.env.pop(key)

    def pinned_checker(self, head):
        self.fake_checker(0)
        checker = self.installed / 'ship-check'
        checker.write_text(checker.read_text().replace(PIN_WRITE, PIN_WRITE.replace(CHECKED, head)))

    def test_merge_is_pinned_to_the_head_the_guard_read(self):
        self.assertEqual(self.install().returncode, 0)
        self.pinned_checker('c' * 40)
        result = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.log.read_text()),
                         ['pr', 'merge', '42', '-R', 'hypertask-ai/hypertask', '--match-head-commit', 'c' * 40])

    def test_caller_pin_must_match_the_checked_head(self):
        self.assertEqual(self.install().returncode, 0)
        self.pinned_checker('c' * 40)
        refused = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask', '--match-head-commit', 'd' * 40)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('is not the head the guard read', refused.stderr.decode())
        self.assertFalse(self.log.exists())
        accepted = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask', '--match-head-commit=' + 'c' * 40)
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertEqual(json.loads(self.log.read_text()),
                         ['pr', 'merge', '42', '-R', 'hypertask-ai/hypertask', '--match-head-commit=' + 'c' * 40])

    def test_unpinned_guard_refuses_a_hypertask_merge(self):
        self.assertEqual(self.install().returncode, 0)
        (self.installed / 'ship-check').write_text('#!/usr/bin/env python3\nimport sys\nsys.stdin.read()\n')
        refused = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('recorded no head to merge', refused.stderr.decode())
        self.assertFalse(self.log.exists())
        foreign = self.call('pr', 'merge', '42', '-R', 'example/project')
        self.assertEqual(foreign.returncode, 0, foreign.stderr)
        self.assertEqual(json.loads(self.log.read_text()), ['pr', 'merge', '42', '-R', 'example/project'])

    def test_auto_merge_refused(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        result = self.call('pr', 'merge', '42', '--auto', '-R', 'hypertask-ai/hypertask')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('--auto is refused', result.stderr.decode())
        self.assertFalse((self.home / 'input').exists())
        self.assertFalse(self.log.exists())
        self.assertEqual(self.call('pr', 'merge', '42', '--disable-auto', '-R', 'hypertask-ai/hypertask').returncode, 0)
        self.assertEqual(json.loads(self.log.read_text()),
                         ['pr', 'merge', '42', '--disable-auto', '-R', 'hypertask-ai/hypertask', '--match-head-commit', CHECKED])

    def test_admin_merge_refused(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        result = self.call('pr', 'merge', '3751', '--merge', '--admin', '-R', 'hypertask-ai/hypertask')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('--admin is refused', result.stderr.decode())
        self.assertFalse((self.home / 'input').exists())
        self.assertFalse(self.log.exists())
        self.assertEqual(self.call('pr', 'merge', '20', '--admin', '-R', 'valentinyeo/endless-testing').returncode, 0)

    def test_api_merge_refused(self):
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        for args in (('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/merge', '-f', 'merge_method=merge'),
                     ('api', '--method=PUT', '/repos/{owner}/{repo}/pulls/3751/merge'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/%6derge'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/%256derge'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask%2Fpulls%2F3751%2Fmerge'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/merge?foo=1'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/merge#top'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/MERGE/'),
                     ('api', '-X', 'PUT', '//repos/hypertask-ai//hypertask/pulls/3751/./merge'),
                     ('api', '-X', 'PUT', 'repos/hypertask-ai/hypertask/pulls/3751/files/../merge'),
                     ('api', '-X', 'PUT', 'https://api.github.com/repos/hypertask-ai/hypertask/pulls/3751/%6derge'),
                     ('api', '-X', 'POST', 'repos/hypertask-ai/hypertask/merges', '-f', 'base=production', '-f', 'head=abc'),
                     ('api', '-X', 'POST', 'repos/{owner}/{repo}/%6derges', '-f', 'base=production', '-f', 'head=abc'),
                     ('api', '-X', 'POST', 'repos/hypertask-ai/hypertask/merge-upstream', '-f', 'branch=production'),
                     ('api', 'graphql', '-f', 'query=mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }')):
            result = self.call(*args)
            self.assertNotEqual(result.returncode, 0, args)
            self.assertIn('merging through gh api is refused', result.stderr.decode(), args)
        self.assertFalse(self.log.exists())
        for args in (('api', 'repos/hypertask-ai/hypertask/pulls/3751'),
                     ('api', 'repos/hypertask-ai/hypertask/pulls/3751/files'),
                     ('api', 'repos/hypertask-ai/hypertask/pulls?state=closed&q=merge'),
                     ('api', 'https://api.github.com/repos/hypertask-ai/hypertask/commits/production')):
            self.assertEqual(self.call(*args).returncode, 0, args)

    def test_file_backed_api_merge_refused(self):
        self.assertEqual(self.install().returncode, 0)
        mutation = 'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'
        (self.home / 'mutation.graphql').write_text(mutation)
        (self.home / 'auto.graphql').write_text('mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }')
        (self.home / 'payload.json').write_text(json.dumps({'query': mutation}))
        (self.home / 'escaped.json').write_text('{"query": "mutation { merge\\u0050ullRequest(input: {pullRequestId: \\"x\\"}) { clientMutationId } }"}')
        for args in (('api', 'graphql', '--input', 'payload.json'),
                     ('api', 'graphql', '--input=payload.json'),
                     ('api', 'graphql', '--input', 'escaped.json'),
                     ('api', 'graphql', '-F', 'query=@mutation.graphql'),
                     ('api', 'graphql', '-Fquery=@mutation.graphql'),
                     ('api', 'graphql', '--field', 'query=@mutation.graphql'),
                     ('api', 'graphql', '--field=query=@mutation.graphql'),
                     ('api', 'graphql', '-F', 'query=@auto.graphql'),
                     ('api', 'graphql', '-iF', 'query=@mutation.graphql'),
                     ('api', 'graphql', '-iFquery=@mutation.graphql'),
                     ('api', 'graphql', '-F=query=@mutation.graphql'),
                     ('api', 'graphql', '-iF=query=@mutation.graphql'),
                     ('api', 'https://api.github.com/graphql', '-F', 'query=@mutation.graphql')):
            result = self.call(*args)
            self.assertNotEqual(result.returncode, 0, args)
            self.assertIn('merging through gh api is refused', result.stderr.decode(), args)
        for args in (('api', 'graphql', '--input', '-'),
                     ('api', 'graphql', '--input'),
                     ('api', 'graphql', '-F', 'query=@-'),
                     ('api', 'graphql', '-F', 'query=@missing.graphql'),
                     ('api', 'graphql', '--input', 'missing.json'),
                     ('api', 'graphql', '-F', 'query=@/dev/stdin'),
                     ('api', 'graph%71l', '-iF', 'query=@-'),
                     ('api', 'graph%2571l', '-iF', 'query=@-'),
                     ('api', 'https://api.github.com//graphql?x=1', '-F', 'query=@-')):
            result = self.call(*args)
            self.assertNotEqual(result.returncode, 0, args)
            self.assertIn('cannot inspect', result.stderr.decode(), args)
        self.assertFalse(self.log.exists())
        (self.home / 'readonly.graphql').write_text('query { viewer { login } }')
        (self.home / 'readonly.json').write_text(json.dumps({'query': 'query { viewer { login } }'}))
        for args in (('api', 'graphql', '-F', 'query=@readonly.graphql'),
                     ('api', 'graphql', '--input', 'readonly.json'),
                     ('api', 'graphql', '-F', 'owner=hypertask-ai', '-f', 'query=query { viewer { login } }'),
                     ('api', '--method', 'POST', 'repos/hypertask-ai/reviewer/dispatches', '--input', '-'),
                     ('api', '-X', 'POST', 'repos/hypertask-ai/hypertask/issues/1/comments', '-F', 'body=@-')):
            self.assertEqual(self.call(*args).returncode, 0, args)

    def test_concurrent_merges_serialize_on_the_merge_lock(self):
        self.assertEqual(self.install().returncode, 0)
        window = self.home / 'windows'
        (self.installed / 'ship-check').write_text(
            '#!/usr/bin/env python3\nimport os, sys, time\nsys.stdin.read()\n' + PIN_WRITE +
            'open(os.environ["WINDOW_LOG"], "a").write("start\\n")\n'
            'time.sleep(0.6)\nopen(os.environ["WINDOW_LOG"], "a").write("end\\n")\n')
        self.env['WINDOW_LOG'] = str(window)
        first = subprocess.Popen([str(self.wrapper), 'pr', 'merge', '41', '-R', 'hypertask-ai/hypertask'],
                                 env=self.env, cwd=self.home)
        second = subprocess.Popen([str(self.wrapper), 'pr', 'merge', '42', '-R', 'hypertask-ai/hypertask'],
                                  env=self.env, cwd=self.home)
        self.assertEqual(first.wait(), 0)
        self.assertEqual(second.wait(), 0)
        self.assertEqual(window.read_text().split(), ['start', 'end', 'start', 'end'])
        self.assertEqual(len(self.log.read_text().splitlines()), 2)

    def test_merge_lock_is_held_while_the_real_merge_runs(self):
        if fcntl is None:
            self.skipTest('no file locking on this platform')
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        probe = self.home / 'lock-during-merge'
        real = self.home / 'real-gh'
        real.write_text('''#!/usr/bin/env python3
import os, sys, time
import fcntl
lock = os.path.join(os.environ['HOME'], '.local/state/hypertask-merge/hypertask-ai-hypertask.lock')
with open(os.environ['HOME'] + '/lock-during-merge', 'a') as f:
    try:
        fd = os.open(lock, os.O_CREAT | os.O_RDWR, 0o644)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        f.write('free\\n')
        os.close(fd)
    except OSError:
        f.write('held\\n')
    time.sleep(0.3)
    f.write('merged\\n')
''')
        real.chmod(0o755)
        result = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(probe.read_text().split(), ['held', 'merged'])

    def test_merge_lock_timeout_refuses(self):
        if fcntl is None:
            self.skipTest('no file locking on this platform')
        self.assertEqual(self.install().returncode, 0)
        self.fake_checker(0)
        locks = self.home / '.local/state/hypertask-merge'
        locks.mkdir(parents=True)
        held = os.open(locks / 'hypertask-ai-hypertask.lock', os.O_CREAT | os.O_RDWR, 0o644)
        fcntl.flock(held, fcntl.LOCK_EX)
        self.env['SHIP_MERGE_LOCK_TIMEOUT'] = '1'
        try:
            result = self.call('pr', 'merge', '42', '-R', 'hypertask-ai/hypertask')
        finally:
            os.close(held)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'merge lock', result.stderr)
        self.assertFalse((self.home / 'input').exists())
        self.assertFalse(self.log.exists())

    def test_invalid_install_shape_unchanged(self):
        self.wrapper.write_text(self.original.replace('exec $REAL "$@"', 'exec "$REAL" "$@"'))
        before = self.wrapper.read_text()
        self.assertNotEqual(self.install().returncode, 0)
        self.assertEqual(self.wrapper.read_text(), before)
        self.assertFalse(self.installed.exists())


if __name__ == '__main__':
    unittest.main()
