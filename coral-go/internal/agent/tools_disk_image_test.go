package agent

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26534: Coral opened from a disk image (/Volumes/Coral 4/Coral.app) must not give its agents a hook path inside it: the volume is ejected one day and every hook then fails with
// "No such file or directory". With the installed app present the agents get its folder; without it, or for a dev or test server, nothing changes.
func fakeVolumes(t *testing.T) (volumes, image, installed string) {
	t.Helper()
	volumes = t.TempDir()
	prev := removableVolumes
	removableVolumes = []string{volumes}
	image = filepath.Join(volumes, "Coral 4", "Coral.app", "Contents", "MacOS")
	installed = filepath.Join(t.TempDir(), "Coral.app", "Contents", "MacOS")
	for _, d := range []string{image, installed} {
		require.NoError(t, os.MkdirAll(d, 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(d, "coral-board"), []byte("#!/bin/sh\n"), 0o755))
	}
	bundleDir.mu.Lock()
	prevBundle := foundMemo{val: bundleDir.val, ok: bundleDir.ok, at: bundleDir.at}
	bundleDir.val, bundleDir.ok, bundleDir.at = image, true, time.Now()
	bundleDir.mu.Unlock()
	t.Cleanup(func() {
		removableVolumes = prev
		bundleDir.mu.Lock()
		bundleDir.val, bundleDir.ok, bundleDir.at = prevBundle.val, prevBundle.ok, prevBundle.at
		bundleDir.mu.Unlock()
	})
	return volumes, image, installed
}

func TestHooksNeverPointIntoADiskImageWhenTheInstalledAppExists(t *testing.T) {
	_, image, installed := fakeVolumes(t)

	dir, source := findCoralTools(toolsKey{fallback: true, installed: installed})
	assert.Equal(t, installed, dir)
	assert.Contains(t, source, "disk image")

	dir, source = findCoralTools(toolsKey{fallback: false, installed: installed})
	assert.Equal(t, image, dir, "a dev or test server runs its own build's tools")
	assert.Equal(t, "this build", source)

	dir, _ = findCoralTools(toolsKey{fallback: true, installed: filepath.Join(t.TempDir(), "nothing")})
	assert.Equal(t, image, dir, "no installed app: the image's tools are all there is")
}

func TestAnInstalledAppOnAVolumeIsNotPreferredToTheImage(t *testing.T) {
	volumes, image, _ := fakeVolumes(t)
	other := filepath.Join(volumes, "Other", "Coral.app", "Contents", "MacOS")
	require.NoError(t, os.MkdirAll(other, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(other, "coral-board"), []byte("x"), 0o755))
	dir, _ := findCoralTools(toolsKey{fallback: true, installed: other})
	assert.Equal(t, image, dir)
}

func TestOnRemovableVolumeNamesVolumesButNotTheStartupDisk(t *testing.T) {
	volumes, image, _ := fakeVolumes(t)
	assert.True(t, OnRemovableVolume(image))
	assert.False(t, OnRemovableVolume(volumes), "the folder of volumes itself")
	assert.False(t, OnRemovableVolume("/Applications/Coral.app/Contents/MacOS"))
	require.NoError(t, os.Symlink("/", filepath.Join(volumes, "Macintosh HD")))
	assert.False(t, OnRemovableVolume(filepath.Join(volumes, "Macintosh HD", "Applications", "Coral.app")), "the startup disk is listed in /Volumes as a link to /")
}
