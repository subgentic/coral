#!/usr/bin/env python3
"""The pre-tag dry run (#8642) runs exactly the checks release.yml's resolve step runs: every self-test line of that step must be in release-dryrun.yml,
and the dry run may add only the provenance record, the workflow lint and the DevOps tool tests in DRYRUN_ONLY. Run from anywhere: python3 tests/release/release_dryrun_test.py"""
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
WF = os.path.join(ROOT, ".github", "workflows")
# Checks the dry run may run that release.yml's resolve step does not. Any other extra check is a difference.
DRYRUN_ONLY = {
    "tests/release/release_provenance.py": "the provenance record has its own step in release.yml",
    "tests/release/workflows_lint.py": "lints the workflow files before a tag",
    "tests/release/release_dryrun_test.py": "this test",
    # land-main.sh and cask.sh are DevOps tools run before and after a tag (#27008): their tests read
    # origin/main, which a tag build does not check out, so they belong in the dry run only (#27494).
    "tests/release/land_main_test.sh": "tests tools/devops/land-main.sh, which reads origin/main",
    "tests/release/cask_test.sh": "tests tools/devops/cask.sh, which reads origin/main",
    # pin-check.sh and pre-tag-steps.sh are DevOps tools run before a tag (#27534): they check the batch's digest row for the previous tag.
    "tests/release/pin_check_test.sh": "tests tools/devops/pin-check.sh, a pre-tag DevOps tool",
    "tests/release/pre_tag_steps_pin_test.sh": "tests the NO-PIN check of tools/devops/pre-tag-steps.sh, a pre-tag DevOps tool",
}
CHECK = re.compile(r"^\s*(?:bash|python3(?: -I)?) (tests/release/[\w.]+)")


def resolve_checks(text):
    """The tests/release scripts of release.yml's `resolve` and `self-tests` jobs (the jobs before build-linux; the self-tests moved out of resolve in task #27579), except resolve_release.sh
    itself (it needs a tag: the dry run has none)."""
    start = text.index("\n  resolve:")
    end = text.index("\n  build-linux:")
    found = []
    for line in text[start:end].splitlines():
        m = CHECK.match(line)
        if m and not m.group(1).endswith("/resolve_release.sh"):
            found.append(m.group(1))
    return found


def dryrun_checks(text):
    found = []
    for line in text.splitlines():
        m = re.search(r'run_check "[^"]+" (?:bash|python3(?: -I)?) (tests/release/[\w.]+)', line)
        if m:
            found.append(m.group(1))
        elif re.search(r'out=\$\(python3 (tests/release/release_provenance\.py) ', line):
            found.append("tests/release/release_provenance.py")   # the provenance record has its own step: only it gets the token
    return found


def main():
    rel = resolve_checks(open(os.path.join(WF, "release.yml")).read())
    dry = dryrun_checks(open(os.path.join(WF, "release-dryrun.yml")).read())
    bad = []
    for r in rel:
        if r not in dry:
            bad.append(f"release.yml's resolve step runs {r}, the dry run does not")
    for d in dry:
        if d not in rel and d not in DRYRUN_ONLY:
            bad.append(f"the dry run runs {d}, which release.yml's resolve step does not")
    if len(rel) < 15:
        bad.append(f"only {len(rel)} checks found in release.yml's resolve step: the parser is stale")
    for b in bad:
        print("FAIL: " + b)
    print(f"release_dryrun_test: {len(rel)} resolve checks, {len(dry)} in the dry run, {len(bad)} difference(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
