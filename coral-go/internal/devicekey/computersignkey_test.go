package devicekey_test

import (
	"crypto/ed25519"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
)

func TestComputerSignKeyIsMadeOnceKeptAndSigns(t *testing.T) {
	dir := t.TempDir()
	a, err := devicekey.LoadOrCreateComputerSignKey(dir)
	require.NoError(t, err)
	assert.Len(t, a.Pub(), ed25519.PublicKeySize)
	assert.Equal(t, devicekey.ComputerSignFingerprint(a.Pub()), a.Fingerprint())
	assert.Regexp(t, `^[A-Za-z0-9_-]{43}$`, a.Fingerprint())
	b, err := devicekey.LoadOrCreateComputerSignKey(dir)
	require.NoError(t, err)
	assert.Equal(t, a.Pub(), b.Pub(), "the same key after a restart")
	other, err := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	require.NoError(t, err)
	assert.NotEqual(t, a.Pub(), other.Pub())

	msg := []byte("a relay text")
	assert.True(t, ed25519.Verify(a.Pub(), msg, b.Sign(msg)), "a reloaded key signs what the first one's public half verifies")
	assert.False(t, ed25519.Verify(other.Pub(), msg, a.Sign(msg)))

	p := a.Pub()
	p[0] ^= 0xff
	assert.NotEqual(t, p, a.Pub(), "Pub hands out a copy")
}

func TestComputerSignKeyIsASeparateKeyFromTheX25519One(t *testing.T) {
	dir := t.TempDir()
	x, err := devicekey.LoadOrCreateComputerKey(dir)
	require.NoError(t, err)
	s, err := devicekey.LoadOrCreateComputerSignKey(dir)
	require.NoError(t, err)
	assert.NotEqual(t, x.Computer(), s.Fingerprint(), "two keys, two ids")
	assert.NotEqual(t, devicekey.ComputerKeyFile, devicekey.ComputerSignKeyFile)
	xb, err := os.ReadFile(filepath.Join(dir, devicekey.ComputerKeyFile))
	require.NoError(t, err)
	sb, err := os.ReadFile(filepath.Join(dir, devicekey.ComputerSignKeyFile))
	require.NoError(t, err)
	assert.NotEqual(t, xb, sb)
}

func TestComputerSignKeyFileIsOwnerOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX mode bits")
	}
	dir := t.TempDir()
	_, err := devicekey.LoadOrCreateComputerSignKey(dir)
	require.NoError(t, err)
	p := filepath.Join(dir, devicekey.ComputerSignKeyFile)
	fi, err := os.Stat(p)
	require.NoError(t, err)
	assert.Equal(t, os.FileMode(0o600), fi.Mode().Perm())
	require.NoError(t, os.Chmod(p, 0o644))
	_, err = devicekey.LoadOrCreateComputerSignKey(dir)
	assert.ErrorIs(t, err, devicekey.ErrComputerSignKeyFile, "a key file others can read is refused, not used")
}

func TestComputerSignKeyRefusesALinkOrAWrongFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks")
	}
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "elsewhere")
	require.NoError(t, os.WriteFile(target, []byte(strings.Repeat("A", 43)+"\n"), 0o600))
	require.NoError(t, os.Symlink(target, filepath.Join(dir, devicekey.ComputerSignKeyFile)))
	_, err := devicekey.LoadOrCreateComputerSignKey(dir)
	assert.ErrorIs(t, err, devicekey.ErrComputerSignKeyFile)

	dir2 := t.TempDir()
	p2 := filepath.Join(dir2, devicekey.ComputerSignKeyFile)
	require.NoError(t, os.WriteFile(p2, []byte("not a key"), 0o600))
	_, err = devicekey.LoadOrCreateComputerSignKey(dir2)
	assert.ErrorIs(t, err, devicekey.ErrComputerSignKeyFile, "a damaged file is never silently replaced: that would change the computer's signing identity")
	assert.NotContains(t, err.Error(), "not a key")
	got, rerr := os.ReadFile(p2)
	require.NoError(t, rerr)
	assert.Equal(t, "not a key", string(got), "left as it was")

	dir3 := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir3, devicekey.ComputerSignKeyFile), []byte(strings.Repeat("A", 44)+"\n"), 0o600))
	_, err = devicekey.LoadOrCreateComputerSignKey(dir3)
	assert.ErrorIs(t, err, devicekey.ErrComputerSignKeyFile, "a wrong length is refused")
}

// #21890: only the key package names the signing key file, and the file's content never reaches status, logs or backups: no other non-test source names the file or its constant.
func TestOnlyTheKeyPackageNamesTheSignKeyFile(t *testing.T) {
	var hits []string
	root := filepath.Join("..", "..")
	require.NoError(t, filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return err
		}
		if strings.Contains(filepath.ToSlash(p), "internal/devicekey/") {
			return nil
		}
		b, _ := os.ReadFile(p)
		if strings.Contains(string(b), devicekey.ComputerSignKeyFile) || strings.Contains(string(b), "ComputerSignKeyFile") {
			hits = append(hits, p)
		}
		return nil
	}))
	assert.Empty(t, hits)
}
