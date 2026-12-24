package resources

import (
	"go/scanner"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Coral's own machines and paths are configuration, never behaviour (design-14170, "Making it generic"):
// a developer who never edits Coral defines their own resources, hosts and refused commands. So the
// code of the resource queue holds no name of Coral's own setup: no machine, no folder, no port.
// A word in a string of that code fails this test; a comment or a test may use them as examples.

// coralOwnNames are the names of one team's setup that no resource-queue code may carry in a string.
var coralOwnNames = regexp.MustCompile(`(?i)mac-heavy|mac-light|\bmini\b|\bepoch\b|\.coral\b|\b8420\b|epoch-go|go-pool|cdp-pool|cloud-pool`)

// resourceCodeGlobs are the non-test Go files of the resource queue, from this package's folder.
var resourceCodeGlobs = []string{
	"*.go",
	"../../pkg/resourcequeue/*.go",
	"../../cmd/coral-board/resource*.go",
	"../../cmd/coral-board/heavy*.go",
	"../server/routes/queueroutes/resources*.go",
}

// pendingGenericFiles are files whose names move to configuration in another task of the same plan; each is
// removed from this list by that task (minmem.go: area 9, task #29237, the veto thresholds).
var pendingGenericFiles = map[string]bool{"minmem.go": true, "policy.go": true} // policy.go: DefaultPolicy keeps the browser pool's 4 GB floor (task #28362) until the Operator edits the policy; #29234 and #29237 landed in separate branches, so v2.2.3 lists it here until that default moves to configuration

func TestNoResourceQueueCodeNamesCoralsOwnMachinesOrPaths(t *testing.T) {
	var found []string
	checked := 0
	for _, g := range resourceCodeGlobs {
		files, err := filepath.Glob(g)
		require.NoError(t, err)
		for _, f := range files {
			if strings.HasSuffix(f, "_test.go") || pendingGenericFiles[filepath.ToSlash(f)] {
				continue
			}
			src, err := os.ReadFile(f)
			require.NoError(t, err)
			checked++
			fset := token.NewFileSet()
			file := fset.AddFile(f, fset.Base(), len(src))
			var s scanner.Scanner
			s.Init(file, src, nil, 0) // comments are skipped
			for {
				pos, tok, lit := s.Scan()
				if tok == token.EOF {
					break
				}
				if (tok == token.STRING || tok == token.CHAR) && coralOwnNames.MatchString(lit) {
					found = append(found, fset.Position(pos).String()+": "+strings.TrimSpace(lit[:min(len(lit), 100)]))
				}
			}
		}
	}
	require.Greater(t, checked, 10, "the glob must find the resource queue's files")
	assert.Empty(t, found, "these strings name Coral's own setup: move each to resource configuration")
}
