package vtscreen

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// Task #26438 part 2 (Security's condition): what the prompt reader sees must not change when the screen learns styles, regions and the rest. Every capture in
// ptymanager/testdata (the Codex review, the Claude trust menu, Agy's menus...) is rendered by Render, RenderStyled and RenderScrollback and a hash of each result
// is kept in testdata/captures.golden, taken with the code as it was before the change. UPDATE_GOLDEN=1 rewrites it (only after a reviewed change of what the reader sees).
func TestCapturesRenderAsBefore(t *testing.T) {
	files, _ := filepath.Glob("../ptymanager/testdata/*")
	sort.Strings(files)
	var lines []string
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, size := range [][2]int{{120, 40}, {80, 24}} {
			for kind, out := range map[string]string{
				"render": Render(data, size[0], size[1]), "styled": RenderStyled(data, size[0], size[1]), "scrollback": RenderScrollback(data, size[0], size[1], 200),
			} {
				sum := sha256.Sum256([]byte(out))
				lines = append(lines, fmt.Sprintf("%s %dx%d %s %s", filepath.Base(f), size[0], size[1], kind, hex.EncodeToString(sum[:8])))
			}
		}
	}
	sort.Strings(lines)
	got := strings.Join(lines, "\n") + "\n"
	if os.Getenv("UPDATE_GOLDEN") != "" {
		if err := os.WriteFile("testdata/captures.golden", []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile("testdata/captures.golden")
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != got {
		t.Fatalf("what the prompt reader sees changed for a capture:\nwant:\n%s\ngot:\n%s", want, got)
	}
}
