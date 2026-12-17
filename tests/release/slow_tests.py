#!/usr/bin/env python3
"""The Go tests that -short skips or makes smaller, per package (#27572): the release gate runs with -short and go-slow.yml runs
these nightly without it. Prints one line per package: "./<package> ^(TestA|TestB)$". A testing.Short() outside a Test function
is an error: no name says which tests the gate then runs less of, so no nightly run would make up for it.
A test that skips under -short with a message starting "runs go list" is a release-safety guard (a fake Sigstore or a test helper
linked into a shipped program): it is not slow, so it stays in the gate without -short. `--guards` prints those, one line a package.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def slow_tests(files, guards=False):
    """({package: [test names]}, [problems]) from {path under coral-go: source} of the test files: the slow ones, or with guards the
    release-safety guards that skip under -short."""
    found, problems = {}, []
    for path, text in sorted(files.items()):
        test = None
        lines = text.splitlines()
        for i, line in enumerate(lines):
            if line.startswith('func '):
                name = re.match(r'func (Test\w*)\(\w+ \*testing\.T\)', line)
                test = name.group(1) if name else None
            if 'testing.Short()' not in line or line.lstrip().startswith('//'):
                continue
            if test is None:
                problems.append('%s:%d: testing.Short() outside a Test function: the nightly run cannot tell which tests it shortens' % (path, i + 1))
            elif ('runs go list' in lines[i + 1]) != guards:
                continue
            else:
                names = found.setdefault(path.rsplit('/', 1)[0], [])
                if test not in names:
                    names.append(test)
    return found, problems


def test_files():
    base = ROOT / 'coral-go'
    return {f.relative_to(base).as_posix(): f.read_text(errors='replace') for f in base.rglob('*_test.go') if 'testdata' not in f.parts}


def main():
    found, problems = slow_tests(test_files(), guards='--guards' in sys.argv)
    if problems or not found:
        print('\n'.join(problems or ['no test skips under -short']), file=sys.stderr)
        return 1
    for package, names in sorted(found.items()):
        print('./%s ^(%s)$' % (package, '|'.join(names)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
