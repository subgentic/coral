package apply

import (
	"os"
	"path/filepath"
	"testing"
)

// A Mac server set up over SSH is a tarball in <home>/.coral-server/<version>/root, not an app bundle: it must offer no self-update (the hub upgrades it; task #23910, Security's MUST 7 of #23896).
func TestMacTarballInstallOffersNoSelfUpdate(t *testing.T) {
	root := filepath.Join(t.TempDir(), ".coral-server", "2.1.27", "root")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(root, "coral-update")
	if err := os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	if app, err := (&Mac{Exe: exe}).Install(); err == nil {
		t.Fatalf("a tarball install was taken for an app bundle: %s", app)
	}
	// even a folder that is named like a bundle but lacks the Contents/MacOS shape is not one
	odd := filepath.Join(t.TempDir(), "Coral.app", "root")
	if err := os.MkdirAll(odd, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(odd, "coral-update"), []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := (&Mac{Exe: filepath.Join(odd, "coral-update")}).Install(); err == nil {
		t.Fatal("a folder named like a bundle without Contents/MacOS was taken for one")
	}
}
