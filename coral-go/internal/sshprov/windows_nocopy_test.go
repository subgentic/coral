package sshprov

import (
	"os"
	"regexp"
	"testing"
)

// Task #24280: the data-folder guard in internal/devicekey lists windows.go because it reads a ZIP and names DefaultDataDir. This test is why that is true: the Windows scripts hold no command that copies, moves or
// archives a folder, and the file never names the computer key, so nothing in the Windows install or upgrade can carry the data folder or device-computer.key anywhere.
func TestTheWindowsInstallNeverCopiesTheDataFolder(t *testing.T) {
	b, err := os.ReadFile("windows.go")
	if err != nil {
		t.Fatal(err)
	}
	copiers := regexp.MustCompile(`(?i)\b(copy-item|move-item|compress-archive|robocopy|xcopy)|\bcp -|\bmv -|device-computer|ComputerKeyFile`)
	if m := copiers.FindString(string(b)); m != "" {
		t.Fatalf("windows.go now holds %q: a command that copies, moves or archives a folder, or the key file's name. Keep the data folder and device-computer.key out of it, then update the devicekey guard's reason", m)
	}
}
