"""Exercise the workflow's package selector; every package must run exactly once."""
import collections
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/go-tests.yml'
MODULE = 'github.com/subgentic/coral/'
TAGGED = re.compile(r'^//go:build .*\b(dev|fts5)\b', re.M)
WEBVIEW_ONLY = re.compile(r'^//go:build (?!.*\|\|)(?:.*&& *)?webview\b', re.M)
DECLARED = re.compile(r'^(?:const|var|func|type) +([A-Z]\w*)|^\t([A-Z]\w*)(?: +[\w.]+)? *=', re.M)


def dev_pkgs():
    return re.search(r'      DEV_PKGS: >-\n((?:        .*\n)+)', WORKFLOW.read_text()).group(1).split()


def matrix_shards(tagname):
    text = WORKFLOW.read_text()
    shards = re.search(r'        shard: \[([^\]]+)\]', text).group(1).split(', ')
    excluded = re.findall(r'- \{ tagname: ([\w-]+), shard: ([\w-]+) \}', text)
    return [s for s in shards if (tagname, s) not in excluded]


def changed_by_tags(files):
    """The packages (folders) the dev and fts5 tags change, from {path: source}: they hold a file whose build constraint names
    either tag, or use an exported name such a file declares (config's exported funcs that read one count as such names).
    A package whose non-test files all need the webview tag is left out: go list never lists it on Linux (cmd/coral-app)."""
    code = {p: re.sub(r'(?m)^\s*//(?!go:build).*$', '', t) for p, t in files.items()}
    folder = lambda p: p.rsplit('/', 1)[0]
    tagged = {p for p, t in code.items() if TAGGED.search(t)}
    names = {}
    for p in tagged:
        if not p.endswith('_test.go'):
            for a, b in DECLARED.findall(code[p]):
                names.setdefault(folder(p), set()).add(a or b)
    for pkg, found in names.items():
        for p, t in code.items():
            if folder(p) == pkg and not p.endswith('_test.go'):
                for func, body in re.findall(r'(?ms)^func ([A-Z]\w*)\(.*?\{(.*?)^\}', t):
                    if any(re.search(r'\b%s\b' % n, body) for n in list(found)):
                        found.add(func)
    changed = {folder(p) for p in tagged}
    for pkg, found in names.items():
        use = re.compile(r'\b%s\.(%s)\b' % (pkg.rsplit('/', 1)[-1], '|'.join(sorted(found))))
        changed |= {folder(p) for p, t in code.items() if '"%s%s"' % (MODULE, pkg) in t and use.search(t)}
    sources = {}
    for p, t in code.items():
        if not p.endswith('_test.go'):
            sources.setdefault(folder(p), []).append(t)
    return {pkg for pkg in changed if not (sources.get(pkg) and all(WEBVIEW_ONLY.search(t) for t in sources[pkg]))}


def module_sources():
    base = ROOT / 'coral-go'
    return {f.relative_to(base).as_posix(): f.read_text(errors='replace') for f in base.rglob('*.go') if 'testdata' not in f.parts}


class RestShardCoverage(unittest.TestCase):
    def test_matrix_covers_each_package_once_for_each_tag_set(self):
        text = WORKFLOW.read_text()
        start = text.index('          root=$(go list -m)')
        end = text.index('          if [ "$SHARD" = tunnel ]', start)
        selector = '\n'.join(line[10:] for line in text[start:end].splitlines())
        selector += '\nprintf "SELECTED:%s\\n" "${pkgs[@]}"\n'
        dedicated = ['internal/server/routes', 'pkg/tunnel', 'internal/background', 'internal/machinelaunch', 'internal/board', 'cmd/coral', 'internal/server', 'internal/store', 'internal/secrets', 'internal/ptymanager', 'internal/startup']
        packages = sorted(set(dedicated + dev_pkgs() + ['internal/a', 'internal/b', 'internal/c', 'pkg/new', 'pkg/z']))
        with tempfile.TemporaryDirectory() as folder:
            tmp = Path(folder)
            go = tmp / 'go'
            go.write_text('#!/bin/sh\nif [ "$2" = -m ]; then echo fixture; else cat "$PACKAGE_FIXTURE"; fi\n')
            go.chmod(0o700)
            package_file = tmp / 'packages'
            package_file.write_text(''.join('fixture/' + p + '\n' for p in packages))
            for tags, tagname, wanted in (('', 'default', packages), ('dev fts5', 'dev-fts5', dev_pkgs())):
                selected = []
                for shard in matrix_shards(tagname):
                    env = dict(os.environ, CORAL_TELEMETRY_DISABLED="1", PATH=str(tmp)+os.pathsep+os.environ['PATH'], PACKAGE_FIXTURE=str(package_file), SHARD=shard, TAGS=tags, ROUTES_PKG=dedicated[0], TUNNEL_PKG=dedicated[1], DEV_PKGS=' '.join(dev_pkgs()))
                    result = subprocess.run(['bash', '-euo', 'pipefail', '-c', selector], env=env, text=True, capture_output=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    members = [line.removeprefix('SELECTED:./') for line in result.stdout.splitlines() if line.startswith('SELECTED:')]
                    self.assertTrue(members)
                    if not shard.startswith('rest-'):
                        self.assertEqual(len(members), 1)
                    selected.extend(members)
                self.assertEqual(collections.Counter(selected), collections.Counter(wanted))

    def test_dev_list_holds_every_package_the_tags_change(self):
        missing = changed_by_tags(module_sources()) - set(dev_pkgs())
        self.assertEqual(missing, set(), 'the dev and fts5 tags change these packages: add them to DEV_PKGS in go-tests.yml')

    def test_the_derivation_sees_a_new_tagged_file_and_a_new_reader(self):
        config = {'internal/config/a_dev.go': '//go:build dev\n\npackage config\n\nconst Loose = true\n',
                  'internal/config/a.go': 'package config\n\nfunc Relaxed() bool {\n\treturn Loose\n}\n'}
        imp = 'import "%sinternal/config"\n' % MODULE
        files = dict(config, **{
            'internal/new/x.go': '//go:build !fts5\n\npackage new\n',
            'internal/reads/x.go': imp + 'var _ = config.Loose\n',
            'internal/calls/x_test.go': imp + 'var _ = config.Relaxed()\n',
            'internal/comment/x.go': imp + '// config.Loose\n',
            'internal/plain/x.go': '//go:build !windows\n\npackage plain\n'})
        self.assertEqual(changed_by_tags(files), {'internal/config', 'internal/new', 'internal/reads', 'internal/calls'})

    def test_the_derivation_skips_a_package_only_the_webview_tag_builds(self):
        imp = 'import "%sinternal/config"\n' % MODULE
        files = {'internal/config/a_dev.go': '//go:build dev\n\npackage config\n\nconst Loose = true\n',
                 'cmd/app/a.go': '//go:build webview\n\npackage main\n' + imp + 'var _ = config.Loose\n',
                 'cmd/app/b.go': '//go:build webview && !darwin\n\npackage main\n',
                 'cmd/app/c_test.go': '//go:build windows\n\npackage main\n',
                 'cmd/half/a.go': '//go:build webview\n\npackage main\n' + imp + 'var _ = config.Loose\n',
                 'cmd/half/b.go': 'package main\n',
                 'cmd/either/a.go': '//go:build webview || linux\n\npackage main\n' + imp + 'var _ = config.Loose\n',
                 'cmd/not/a.go': '//go:build !webview\n\npackage main\n' + imp + 'var _ = config.Loose\n'}
        self.assertEqual(changed_by_tags(files), {'internal/config', 'cmd/half', 'cmd/either', 'cmd/not'})

    def test_tunnel_and_pty_keep_plain_go_test(self):
        text = WORKFLOW.read_text()
        start = text.index('          if [ "$SHARD" = tunnel ]')
        end = text.index('          fi', start) + len('          fi')
        runner = '\n'.join(line[10:] for line in text[start:end].splitlines())
        with tempfile.TemporaryDirectory() as folder:
            tmp = Path(folder)
            (tmp / 'tools').mkdir()
            (tmp / 'tools/test_pkg_sharded.sh').write_text('echo sharded\n')
            go = tmp / 'go'
            go.write_text('#!/bin/sh\nprintf "plain:%s\\n" "$*"\n')
            go.chmod(0o700)
            for tags in ('', 'dev fts5'):
                for shard in ('tunnel', 'ptymanager', 'routes', 'background', 'rest-0'):
                    env = dict(os.environ, CORAL_TELEMETRY_DISABLED="1", PATH=str(tmp)+os.pathsep+os.environ['PATH'], SHARD=shard, TAGS=tags)
                    result = subprocess.run(['bash', '-euo', 'pipefail', '-c', 'nproc() { echo 2; }; pkgs=(./fixture);\n' + runner], cwd=tmp, env=env, text=True, capture_output=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    if shard in ('tunnel', 'ptymanager'):
                        self.assertEqual(result.stdout.strip(), 'plain:test -count=1 -short -p 4 -timeout 45m ' + ('-tags dev fts5 ' if tags else '') + './fixture')
                    else:
                        self.assertEqual(result.stdout.strip(), 'sharded')

if __name__ == '__main__':
    unittest.main()
