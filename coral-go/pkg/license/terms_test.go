package license

import (
	"regexp"
	"testing"
)

// The version names exactly this text: change the terms, and this fails until
// EULAVersion is set to the day of the change and the digest below updated.
func TestEULAVersionMatchesText(t *testing.T) {
	const (
		version = "2026-12-14"
		digest  = "5b396897fce317d0622dcd591df51221b837f9135b5697bd6654bc695c11c721"
	)
	if got := EULADigest(); got != digest || EULAVersion != version {
		t.Fatalf("the terms changed (sha256 %s, version %s): set EULAVersion to today's date (YYYY-MM-DD) and update this test's version and digest", got, EULAVersion)
	}
	if !regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`).MatchString(EULAVersion) {
		t.Fatalf("EULAVersion %q is not a date", EULAVersion)
	}
}

// The terms of 2026-03-26 were a paid licence; the free open-source terms replaced them (#26369). Its acceptance carries over, by exactly that version and that text.
func TestEarlierAcceptanceCarriesOverOnlyForTheListedVersionAndText(t *testing.T) {
	const old = "c1997b07a78b0d69b607e66129caeb0738bd73fce178a739d9e3d515b47e13af"
	if !AcceptedEarlier("2026-03-26", old) {
		t.Fatal("the 2026-03-26 terms carry over")
	}
	for name, c := range map[string][2]string{
		"same version, another text": {"2026-03-26", "00"},
		"another version":            {"2025-01-01", old},
		"the current terms":          {EULAVersion, EULADigest()},
		"empty":                      {"", ""},
	} {
		if AcceptedEarlier(c[0], c[1]) {
			t.Errorf("%s: carried over", name)
		}
	}
	if d, ok := AcceptedEarlierVersion("2026-03-26"); !ok || d != old {
		t.Fatalf("AcceptedEarlierVersion = %q %v", d, ok)
	}
	if _, ok := AcceptedEarlierVersion(EULAVersion); ok {
		t.Fatal("the current version is not an earlier one")
	}
}
