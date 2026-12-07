package routes

import "github.com/subgentic/coral/internal/agent"

// This computer's real PATH may hold a folder Windows will not open (an untrusted mount point, such as Codex's junctions: #340). The tests of this package launch agents by their
// bare names and must not depend on that: no PATH folder is untrusted unless a test says so.
func init() {
	agent.UntrustedMountDir = noUntrustedMount
}

// noUntrustedMount is this package's UntrustedMountDir: a test that stands in another answer puts this one back, never Windows' real check (task #24972: a restore to the
// real one, taken before this init ran, made the CLI tests after it in the same process see this computer's Codex junction, on frontier's shards only).
func noUntrustedMount(string) (string, bool) { return "", false }
