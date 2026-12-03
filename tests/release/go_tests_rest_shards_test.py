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

class RestShardCoverage(unittest.TestCase):
    def test_matrix_covers_each_package_once_for_each_tag_set(self):
        text = WORKFLOW.read_text()
        shards = re.search(r'        shard: \[([^\]]+)\]', text).group(1).split(', ')
        start = text.index('          root=$(go list -m)')
        end = text.index('          if [ "$SHARD" = tunnel ]', start)
        selector = '\n'.join(line[10:] for line in text[start:end].splitlines())
        selector += '\nprintf "SELECTED:%s\\n" "${pkgs[@]}"\n'
        dedicated = ['internal/server/routes', 'pkg/tunnel', 'internal/background', 'internal/machinelaunch', 'internal/board', 'cmd/coral', 'internal/server', 'internal/store', 'internal/secrets', 'internal/ptymanager', 'internal/startup']
        packages = sorted(dedicated + ['internal/a', 'internal/b', 'internal/c', 'pkg/new', 'pkg/z'])
        with tempfile.TemporaryDirectory() as folder:
            tmp = Path(folder)
            go = tmp / 'go'
            go.write_text('#!/bin/sh\nif [ "$2" = -m ]; then echo fixture; else cat "$PACKAGE_FIXTURE"; fi\n')
            go.chmod(0o700)
            package_file = tmp / 'packages'
            package_file.write_text(''.join('fixture/' + p + '\n' for p in packages))
            for tags in ('', 'dev fts5'):
                selected = []
                for shard in shards:
                    env = dict(os.environ, CORAL_TELEMETRY_DISABLED="1", PATH=str(tmp)+os.pathsep+os.environ['PATH'], PACKAGE_FIXTURE=str(package_file), SHARD=shard, TAGS=tags, ROUTES_PKG=dedicated[0], TUNNEL_PKG=dedicated[1])
                    result = subprocess.run(['bash', '-euo', 'pipefail', '-c', selector], env=env, text=True, capture_output=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    members = [line.removeprefix('SELECTED:./') for line in result.stdout.splitlines() if line.startswith('SELECTED:')]
                    self.assertTrue(members)
                    if not shard.startswith('rest-'):
                        self.assertEqual(len(members), 1)
                    selected.extend(members)
                self.assertEqual(collections.Counter(selected), collections.Counter(packages))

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
                        self.assertEqual(result.stdout.strip(), 'plain:test -count=1 -p 4 -timeout 45m ' + ('-tags dev fts5 ' if tags else '') + './fixture')
                    else:
                        self.assertEqual(result.stdout.strip(), 'sharded')

if __name__ == '__main__':
    unittest.main()
