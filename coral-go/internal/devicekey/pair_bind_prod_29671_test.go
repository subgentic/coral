package devicekey

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29671: the production functions give the vector file's bytes; sizes are refused before a MAC is made; a MAC is read only in canonical base64url.

func TestTheProductionFunctionsGiveTheVectorFilesBytes(t *testing.T) {
	raw, err := os.ReadFile(vectorsFile)
	require.NoError(t, err)
	var f vectorFile
	require.NoError(t, json.Unmarshal(raw, &f))
	n := 0
	for _, c := range f.Cases {
		in := PairBindInput{UserCode: c.Browser.UserCode, PK: unhex(t, c.Browser.PKHex), ComputerPub: unhex(t, c.Browser.ComputerPubHex), Computer: c.Browser.Computer, Link: c.Browser.Link, Person: c.Browser.ExpectedPerson}
		secret := unhex(t, c.Browser.SecretHex)
		if c.Hex.PersonCommit != "" {
			// the stored person is whoever the correct answer committed to: the expected person when it matches, else the other synthetic one
			got, err := PairPersonCommit(secret, in)
			require.NoError(t, err, c.Name)
			if hex.EncodeToString(got) != c.Hex.PersonCommit {
				in.Person = personB
				got, err = PairPersonCommit(secret, in)
				require.NoError(t, err, c.Name)
			}
			assert.Equal(t, c.Hex.PersonCommit, hex.EncodeToString(got), c.Name)
		}
		bm, err := PairBindMAC(secret, in, c.Hex.PersonCommit != "", unhex(t, c.Hex.PersonCommit))
		require.NoError(t, err, c.Name)
		assert.Equal(t, c.Hex.BindMAC, hex.EncodeToString(bm), c.Name)
		n++
	}
	require.NotZero(t, n)
}

func TestASizeIsRefusedBeforeAnyMACAndTheCheckIsWhatKeepsTwoSplitsApart(t *testing.T) {
	secret := fixedBytes("s", 16)
	ok := PairBindInput{UserCode: "AB", PK: append([]byte{4}, fixedBytes("pk", 64)...), ComputerPub: fixedBytes("cp", 32), Computer: "c", Link: "lnk-0123abcd"}
	_, err := PairBindMAC(secret, ok, false, nil)
	require.NoError(t, err)
	// mutation proof: without the fixed sizes, pk 64 + computer_pub 33 and pk 65 + computer_pub 32 are the same bytes in the signed text, so one MAC would stand for two different pairs
	a := ok
	b := ok
	b.PK, b.ComputerPub = ok.PK[:64], append([]byte{ok.PK[64]}, ok.ComputerPub...)
	assert.Equal(t, a.common(), b.common(), "the ambiguity the length check exists to close")
	_, err = PairBindMAC(secret, b, false, nil)
	assert.ErrorIs(t, err, ErrPairBindSize, "so the split with a wrong size is refused before any MAC")
	for name, bad := range map[string]PairBindInput{"pk 64": {UserCode: "A", PK: ok.PK[:64], ComputerPub: ok.ComputerPub}, "pk 66": {UserCode: "A", PK: append(ok.PK[:65:65], 0), ComputerPub: ok.ComputerPub}, "computer_pub 31": {UserCode: "A", PK: ok.PK, ComputerPub: ok.ComputerPub[:31]}} {
		_, err := PairBindMAC(secret, bad, false, nil)
		assert.ErrorIs(t, err, ErrPairBindSize, name)
	}
	_, err = PairBindMAC(secret[:15], ok, false, nil)
	assert.ErrorIs(t, err, ErrPairBindSize, "secret 15")
	for name, person := range map[string]string{"45 chars": personA[:45], "v2": "hub-person-v2-" + personA[14:], "upper": personA[:14] + "00112233445566778899AABBCCDDEEFF", "not hex": personA[:14] + "zz112233445566778899aabbccddeeff"} {
		p := ok
		p.Person = person
		_, err := PairPersonCommit(secret, p)
		assert.ErrorIs(t, err, ErrPairBindSize, name)
	}
	// the bit and the commitment must agree
	_, err = PairBindMAC(secret, ok, true, nil)
	assert.ErrorIs(t, err, ErrPairBindSize)
	_, err = PairBindMAC(secret, ok, false, fixedBytes("c", 32))
	assert.ErrorIs(t, err, ErrPairBindSize)
}

// b64lax is the reader that tolerates trailing bits: what the strict one must not be.
var b64lax = base64.RawURLEncoding

func TestAMACIsReadOnlyInCanonicalBase64url(t *testing.T) {
	m := fixedBytes("mac", 32)
	good := b64.EncodeToString(m)
	got, ok := DecodeCanonicalMAC(good)
	require.True(t, ok)
	assert.Equal(t, m, got)
	// 32 bytes is 43 characters and the last carries 2 unused bits: any other last character with the same top bits decodes to the same bytes in a lax reader
	last := good[len(good)-1]
	alphabet := "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	var nonCanon string
	for i := 0; i < len(alphabet); i++ {
		if alphabet[i] != last && alphabet[i]>>0 != 0 {
			cand := good[:len(good)-1] + string(alphabet[i])
			if lax, err := b64lax.DecodeString(cand); err == nil && string(lax) == string(m) {
				nonCanon = cand
				break
			}
		}
	}
	require.NotEmpty(t, nonCanon, "a non-canonical spelling of the same 32 bytes exists")
	for name, s := range map[string]string{"trailing bits": nonCanon, "padding": good + "=", "line break": good[:10] + "\n" + good[10:], "carriage return": good[:10] + "\r" + good[10:], "standard alphabet": "+" + good[1:], "short": good[:42], "long": good + "A", "empty": "", "space": good + " "} {
		_, ok := DecodeCanonicalMAC(s)
		assert.False(t, ok, name)
	}
}
