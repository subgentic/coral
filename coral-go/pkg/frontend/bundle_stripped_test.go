package frontend

import (
	"bytes"
	"io/fs"
	"reflect"
	"strings"
	"testing"
	"time"
)

// minifiedTree is the static tree as a release embeds it (tools/strip-static, internal/stripstatic): every top-level JS file minified, with the source tree it was
// made from behind SourceFS, as stripstatic's own tree has.
type minifiedTree struct{ src fs.FS }

func (m minifiedTree) SourceFS() fs.FS { return m.src }

func (m minifiedTree) Open(name string) (fs.File, error) {
	if !strings.HasSuffix(name, ".js") || strings.Contains(name, "/") {
		return m.src.Open(name)
	}
	data, err := fs.ReadFile(m.src, name)
	if err != nil {
		return nil, err
	}
	return &minFile{Reader: bytes.NewReader(MinifyAsset(name, data)), name: name}, nil
}

type minFile struct {
	*bytes.Reader
	name string
}

func (f *minFile) Stat() (fs.FileInfo, error) { return minInfo{f}, nil }
func (f *minFile) Close() error               { return nil }

type minInfo struct{ f *minFile }

func (i minInfo) Name() string       { return i.f.name }
func (i minInfo) Size() int64        { return i.f.Size() }
func (i minInfo) Mode() fs.FileMode  { return 0o444 }
func (i minInfo) ModTime() time.Time { return time.Time{} }
func (i minInfo) IsDir() bool        { return false }
func (i minInfo) Sys() any           { return nil }

// A release (stripped) build and a source build start with the same files (task #27737): the split, Home's first-line hints and each page's preloads are read
// from the source, so minifying it changes none of them. A stripped run asked Home for lazy-analytics-automations-docs-inbox-settings-team.js at first paint.
func TestTheSplitIsTheSameForAMinifiedTree(t *testing.T) {
	b, static := realBundle(t)
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	lazy := lazyModules(static, startup)
	src, err := lazyPartition(static, lazy)
	if err != nil {
		t.Fatal(err)
	}
	min := minifiedTree{src: static}
	got, err := lazyPartition(min, lazy)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.groups, src.groups) {
		t.Errorf("the merged files differ in a minified tree:\n got %v\nwant %v", got.groups, src.groups)
	}
	if g, w := homeHints(min, got), homeHints(static, src); !reflect.DeepEqual(g, w) {
		t.Errorf("Home's first-line hints differ in a minified tree:\n got %v\nwant %v", g, w)
	}
	if g, w := pagePreloads(min, got), pagePreloads(static, src); !reflect.DeepEqual(g, w) {
		t.Errorf("the page preloads differ in a minified tree:\n got %v\nwant %v", g, w)
	}
}
