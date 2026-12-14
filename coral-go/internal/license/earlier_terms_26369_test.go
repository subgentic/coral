package license

import (
	"os"
	"strings"
	"testing"

	terms "github.com/subgentic/coral/pkg/license"
)

const earlierVersion, earlierDigest = "2026-03-26", "c1997b07a78b0d69b607e66129caeb0738bd73fce178a739d9e3d515b47e13af"

// An install that accepted the earlier terms is never stopped or asked again by an upgrade (task #26369): the launch check finds it accepted and shows nothing.
func TestAnInstallThatAcceptedTheEarlierTermsIsNotAskedAgain(t *testing.T) {
	marker := markerAt(t)
	writeMarker(t, marker, "accepted\nversion="+earlierVersion+"\nsha256="+earlierDigest+"\nsource=dialog\n")
	if !IsEULAAccepted() || !EULAAcceptedLocally() {
		t.Fatal("the earlier acceptance still counts")
	}
	if !CheckAndPromptEULA(func(string) bool { t.Fatal("no prompt"); return false }) {
		t.Fatal("accepted without a prompt")
	}
	if data, _ := os.ReadFile(marker); !strings.Contains(string(data), "version="+earlierVersion) {
		t.Fatalf("the marker keeps the person's own record: %q", data)
	}
	writeMarker(t, marker, "accepted\nversion="+earlierVersion+"\nsha256="+strings.Repeat("0", 64)+"\n")
	if IsEULAAccepted() {
		t.Fatal("the earlier version with another text is not acceptance")
	}
}

// A Hub that has not moved to the new text may still confirm the earlier version: it is recorded as that version, and counts.
func TestHubMayStillConfirmTheEarlierTerms(t *testing.T) {
	marker := markerAt(t)
	require(t, RecordHubTermsAcceptance(earlierVersion))
	data, _ := os.ReadFile(marker)
	if !strings.Contains(string(data), "version="+earlierVersion+"\nsha256="+earlierDigest+"\nsource=hub\n") || !IsEULAAccepted() {
		t.Fatalf("marker = %q", data)
	}
	if RecordHubTermsAcceptance("2025-01-01") == nil {
		t.Fatal("an unlisted version is refused")
	}
}

func TestHubOwnerMayAcceptTheEarlierTermsButNeverDowngradeARecord(t *testing.T) {
	marker := markerAt(t)
	if err := RecordHubOwnerAcceptance(earlierVersion, strings.Repeat("0", 64), "hub-owner"); err == nil {
		t.Fatal("the earlier version with another text is refused")
	}
	require(t, RecordHubOwnerAcceptance(earlierVersion, earlierDigest, "hub-owner"))
	data, _ := os.ReadFile(marker)
	if !strings.Contains(string(data), "version="+earlierVersion+"\n") || !strings.Contains(string(data), "source=hub-owner") || !IsEULAAccepted() {
		t.Fatalf("marker = %q", data)
	}
	// the current terms replace that record
	require(t, RecordHubOwnerAcceptance(EULAVersion, terms.EULADigest(), "hub-owner"))
	data, _ = os.ReadFile(marker)
	if !strings.Contains(string(data), "version="+EULAVersion+"\n") {
		t.Fatalf("the current acceptance is recorded: %q", data)
	}
	// and an older Hub's confirmation afterwards leaves it alone
	require(t, RecordHubOwnerAcceptance(earlierVersion, earlierDigest, "hub-owner"))
	if again, _ := os.ReadFile(marker); string(again) != string(data) {
		t.Fatalf("a current record was replaced by an earlier one: %q", again)
	}
}
