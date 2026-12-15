package sshprov

import (
	"context"
	"strings"
	"testing"
)

func TestWindowsFreeSpaceUsesTheLocalAppDataDriveWithoutPSDrive(t *testing.T) {
	text, err := remoteTextFor(OSWindows, CmdFreeKB)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"[System.IO.Path]::GetPathRoot", "$env:LOCALAPPDATA", "[System.IO.DriveInfo]", "AvailableFreeSpace"} {
		if !strings.Contains(text, want) {
			t.Errorf("free-space probe lacks %s", want)
		}
	}
	for _, no := range []string{"PSDrive.Free", "Win32_LogicalDisk", "'C:'"} {
		if strings.Contains(text, no) {
			t.Errorf("free-space probe uses %s", no)
		}
	}
}

func TestFreeSpaceProbeWithFakeSSHForAdminStandardAndLowDisk(t *testing.T) {
	for _, tc := range []struct {
		name, os, output string
		exit             int
		warn, refuse     bool
		lost             bool // the connection itself failed: a refusal, never a warning to carry on past
	}{
		{name: "admin", os: OSWindows, output: "20921632"},
		{name: "standard user DriveInfo succeeds where PSDrive reports zero", os: OSWindows, output: "20921632"},
		{name: "standard user unknown zero", os: OSWindows, output: "0", warn: true},
		{name: "unreadable output", os: OSWindows, output: "not a size", warn: true},
		{name: "probe fails", os: OSWindows, exit: 1, warn: true},
		{name: "real low disk", os: OSWindows, output: "100", refuse: true},
		{name: "connection lost", os: OSWindows, exit: 255, refuse: true, lost: true},
		{name: "linux low disk", output: "100", refuse: true},
		{name: "linux zero", output: "0", refuse: true},
		{name: "mac free space", os: OSDarwin, output: "20921632"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := Installer{Runner: Runner{SSH: newStandIn(t, "ssh", standCfg{Stdout: tc.output, Exit: tc.exit})}}
			target, _ := ParseTarget("user@box.example.com")
			target.OS = tc.os
			warning, err := in.checkFreeSpace(context.Background(), target)
			if (err != nil) != tc.refuse {
				t.Fatalf("error=%v, want refusal=%v", err, tc.refuse)
			}
			if (warning != "") != tc.warn {
				t.Fatalf("warning=%q, want warning=%v", warning, tc.warn)
			}
			if tc.refuse && !tc.lost && !strings.Contains(err.Error(), "not enough free disk space") {
				t.Fatalf("wrong refusal: %v", err)
			}
		})
	}
}
