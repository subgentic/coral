package main

import (
	"bytes"
	"encoding/binary"
	"go/ast"
	"go/parser"
	"go/token"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeMenuIconTarget struct {
	calls    int
	template []byte
	regular  []byte
}

func (f *fakeMenuIconTarget) SetTemplateIcon(templateIconBytes, regularIconBytes []byte) {
	f.calls++
	f.template = templateIconBytes
	f.regular = regularIconBytes
}

func TestSetMenuIconAppliesEmbeddedBytes(t *testing.T) {
	for _, id := range allMenuIconIDs {
		t.Run(string(id), func(t *testing.T) {
			var target fakeMenuIconTarget
			setMenuIcon(&target, id)
			assert.Equal(t, 1, target.calls)
			assert.NotEmpty(t, target.template)
			assert.Equal(t, target.template, target.regular)
		})
	}

	var target fakeMenuIconTarget
	setMenuIcon(&target, menuIconID("does_not_exist"))
	assert.Zero(t, target.calls, "unknown icon id should not call SetTemplateIcon")
	setMenuIcon(nil, menuIconOpenCoral) // must not panic
}

// TestTrayMenuHasNoNeedsYouAndEveryItemHasAnIcon pins the menu wiring in main.go without
// launching AppKit/systray: no Needs you menu item or click handler, badge count kept on
// the menu bar title, every menu item gets its own embedded icon before Hide()/status.attach().
func TestTrayMenuHasNoNeedsYouAndEveryItemHasAnIcon(t *testing.T) {
	raw, err := os.ReadFile("main.go")
	require.NoError(t, err)
	src := string(raw)

	assert.NotContains(t, src, "mNeedsYou", "Needs you menu item must be removed")
	assert.NotContains(t, src, "Needs you", "Needs you menu label must be removed")
	assert.NotContains(t, src, "/inbox/needs", "Needs you browser click handler must be removed")
	assert.NotContains(t, src, "nativebadge.MenuTitle", "Needs you menu title update must be removed")
	assert.Contains(t, src, "systray.SetTitle(nativebadge.Label(count))", "menu bar badge count must remain")

	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "main.go", raw, 0)
	require.NoError(t, err)

	addLine := map[string]int{}
	iconLine := map[string]int{}
	iconConst := map[string]string{}
	hideLine := map[string]int{}
	attachLine := 0

	ast.Inspect(file, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.AssignStmt:
			if len(node.Lhs) == 1 && len(node.Rhs) == 1 {
				ident, ok1 := node.Lhs[0].(*ast.Ident)
				call, ok2 := node.Rhs[0].(*ast.CallExpr)
				if ok1 && ok2 && isPkgCall(call, "systray", "AddMenuItem") {
					addLine[ident.Name] = fset.Position(call.Pos()).Line
					for _, arg := range call.Args {
						if lit, ok := arg.(*ast.BasicLit); ok {
							assert.NotContains(t, strings.ToLower(lit.Value), "needs you",
								"menu item %s must not mention Needs you", ident.Name)
						}
					}
				}
			}
		case *ast.CallExpr:
			if ident, ok := node.Fun.(*ast.Ident); ok && ident.Name == "setMenuIcon" && len(node.Args) == 2 {
				v, ok1 := node.Args[0].(*ast.Ident)
				c, ok2 := node.Args[1].(*ast.Ident)
				if ok1 && ok2 {
					iconLine[v.Name] = fset.Position(node.Pos()).Line
					iconConst[v.Name] = c.Name
				}
			}
			if sel, ok := node.Fun.(*ast.SelectorExpr); ok {
				if recv, ok := sel.X.(*ast.Ident); ok {
					switch sel.Sel.Name {
					case "Hide":
						line := fset.Position(node.Pos()).Line
						if prev, exists := hideLine[recv.Name]; !exists || line < prev {
							hideLine[recv.Name] = line
						}
					case "attach":
						if recv.Name == "status" {
							attachLine = fset.Position(node.Pos()).Line
						}
					}
				}
			}
		}
		return true
	})

	wantIcons := map[string]string{
		"mReason":      "menuIconStatusWarning",
		"mLog":         "menuIconOpenLog",
		"mRetry":       "menuIconRetry",
		"mOpenApp":     "menuIconOpenCoral",
		"mOpenBrowser": "menuIconOpenBrowser",
		"mUpdate":      "menuIconCheckUpdates",
		"mUpdateAvail": "menuIconUpdateAvailable",
		"mSetupCode":   "menuIconSetupCode",
		"mShutdown":    "menuIconShutdown",
		"mQuit":        "menuIconQuit",
	}

	assert.Equal(t, len(wantIcons), len(addLine), "unexpected number of tray menu items in main.go")
	usedConsts := map[string]string{}
	for varName, line := range addLine {
		wantConst, ok := wantIcons[varName]
		require.True(t, ok, "unexpected menu item %s at line %d (assign an icon and update wantIcons)", varName, line)
		gotLine, hasIcon := iconLine[varName]
		require.True(t, hasIcon, "menu item %s (line %d) has no setMenuIcon call", varName, line)
		assert.Equal(t, wantConst, iconConst[varName], "menu item %s has wrong icon constant", varName)
		assert.Greater(t, gotLine, line, "setMenuIcon(%s) must follow AddMenuItem", varName)
		if prevVar, dup := usedConsts[iconConst[varName]]; dup {
			t.Errorf("icon %s reused by both %s and %s", iconConst[varName], prevVar, varName)
		}
		usedConsts[iconConst[varName]] = varName
		if hl, hidden := hideLine[varName]; hidden {
			assert.Less(t, gotLine, hl, "setMenuIcon(%s) must run before %s.Hide() so Windows does not unhide it", varName, varName)
		}
	}
	require.Greater(t, attachLine, 0, "status.attach call not found in main.go")
	for _, statusVar := range []string{"mReason", "mLog", "mRetry"} {
		assert.Less(t, iconLine[statusVar], attachLine, "setMenuIcon(%s) must run before status.attach()", statusVar)
	}
}

func isPkgCall(call *ast.CallExpr, pkg, fn string) bool {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != fn {
		return false
	}
	ident, ok := sel.X.(*ast.Ident)
	return ok && ident.Name == pkg
}

func TestEmbeddedMenuIconPNGs(t *testing.T) {
	seen := map[string]menuIconID{}
	for _, id := range allMenuIconIDs {
		t.Run(string(id), func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("menu_icons", string(id)+".png"))
			require.NoError(t, err)
			img, err := png.Decode(bytes.NewReader(data))
			require.NoError(t, err)

			b := img.Bounds()
			assert.Equal(t, 32, b.Dx(), "template PNG must be 32px wide (2x Retina for 16pt)")
			assert.Equal(t, 32, b.Dy(), "template PNG must be 32px tall (2x Retina for 16pt)")

			opaque, transparent := 0, 0
			for y := b.Min.Y; y < b.Max.Y; y++ {
				for x := b.Min.X; x < b.Max.X; x++ {
					r, g, bl, a := img.At(x, y).RGBA()
					if a == 0 {
						transparent++
						continue
					}
					opaque++
					assert.True(t, r == 0 && g == 0 && bl == 0,
						"pixel (%d,%d) should be monochrome black for macOS template icon (got r=%d g=%d b=%d a=%d)",
						x, y, r, g, bl, a)
				}
			}
			assert.Greater(t, opaque, 40, "icon has too few visible pixels")
			assert.Greater(t, transparent, 400, "icon must have transparent background")

			key := string(data)
			if prev, dup := seen[key]; dup {
				t.Errorf("icon %s has identical PNG bytes to %s", id, prev)
			}
			seen[key] = id
		})
	}
}

func TestEmbeddedMenuIconICOs(t *testing.T) {
	seen := map[string]menuIconID{}
	for _, id := range allMenuIconIDs {
		t.Run(string(id), func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("menu_icons", string(id)+".ico"))
			require.NoError(t, err)
			require.GreaterOrEqual(t, len(data), 6)
			assert.Equal(t, uint16(0), binary.LittleEndian.Uint16(data[0:2]), "ICO reserved field")
			assert.Equal(t, uint16(1), binary.LittleEndian.Uint16(data[2:4]), "ICO type")
			count := int(binary.LittleEndian.Uint16(data[4:6]))
			require.GreaterOrEqual(t, count, 3, "ICO should have 16, 24, 32px entries")

			gotSizes := map[int]bool{}
			for i := 0; i < count; i++ {
				e := data[6+16*i : 22+16*i]
				size := int(e[0])
				gotSizes[size] = true
				length := int(binary.LittleEndian.Uint32(e[8:12]))
				off := int(binary.LittleEndian.Uint32(e[12:16]))
				require.LessOrEqual(t, off+length, len(data), "entry %d runs past EOF", size)
				dib := data[off : off+length]
				require.GreaterOrEqual(t, len(dib), 40)
				assert.Equal(t, uint32(40), binary.LittleEndian.Uint32(dib[0:4]), "%dpx entry must be BMP/DIB", size)
				assert.Equal(t, int32(size), int32(binary.LittleEndian.Uint32(dib[4:8])), "%dpx biWidth", size)
				assert.Equal(t, int32(size*2), int32(binary.LittleEndian.Uint32(dib[8:12])), "%dpx biHeight (XOR+AND)", size)
				assert.Equal(t, uint16(32), binary.LittleEndian.Uint16(dib[14:16]), "%dpx biBitCount", size)
			}
			for _, want := range []int{16, 24, 32} {
				assert.True(t, gotSizes[want], "ICO missing %dpx image", want)
			}

			key := string(data)
			if prev, dup := seen[key]; dup {
				t.Errorf("icon %s has identical ICO bytes to %s", id, prev)
			}
			seen[key] = id
		})
	}
}
