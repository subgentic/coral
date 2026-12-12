package devicekey

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io/fs"
	"runtime"

	"github.com/subgentic/coral/internal/safefs"
)

// ComputerSignKeyFile is the name of the one stored per-computer Ed25519 signing key inside the data folder (#21890, slice 1). It is a second key beside the X25519 one: that key only decrypts, this one only signs relays between computers, so neither can be used for the other's job. Only this package names the file (a source scan test holds that): the key is identity only, never in status, logs, backups or Hub messages. Only its public half and the fingerprint of it leave.
const ComputerSignKeyFile = "device-computer-sign.key"

// ErrComputerSignKeyFile is a signing key file Coral will not use: a link, others' access, a wrong size or content. Like the X25519 key it is never repaired by making a new key, because a new key is a new signing identity. The error text never holds file content.
// If the file is lost or damaged, the person moves it away (or deletes it) and restarts Coral: the computer then gets a new signing key, which is a new identity, so it needs a new certificate (the anchor passkey signs it again in the Hub) and, for a computer of another owner, the owner of the receiving computer must grant the new key again. Until then its relays are unsigned.
var ErrComputerSignKeyFile = errors.New("the computer signing key file is not usable")

// ComputerSignKey is this computer's Ed25519 signing key. It holds the 32-byte seed's expanded private key; nothing here writes it out after the first save.
type ComputerSignKey struct{ k ed25519.PrivateKey }

// Pub is the 32 raw bytes of the public key (computer_sign_pk).
func (c *ComputerSignKey) Pub() []byte {
	return append([]byte(nil), c.k.Public().(ed25519.PublicKey)...)
}

// Fingerprint is the base64url SHA-256 of Pub (43 characters): computer_sig_fp, the value a certificate, a grant and a relay signature name.
func (c *ComputerSignKey) Fingerprint() string { return ComputerSignFingerprint(c.Pub()) }

// ComputerSignFingerprint is the base64url SHA-256 of a raw Ed25519 public key.
func ComputerSignFingerprint(pub []byte) string {
	h := sha256.Sum256(pub)
	return b64.EncodeToString(h[:])
}

// Sign signs msg with the key. Slice 1 only holds the key; the relay, certificate and grant texts that call this come in later slices, each under its own domain prefix.
func (c *ComputerSignKey) Sign(msg []byte) []byte { return ed25519.Sign(c.k, msg) }

// LoadOrCreateComputerSignKey reads the signing key from dir, or makes it the first time. The file is 0600, opened through a root (no link out of the folder, one hard link), 43 base64url characters of the seed and a newline.
func LoadOrCreateComputerSignKey(dir string) (*ComputerSignKey, error) {
	root, err := safefs.OpenRoot(dir)
	if err != nil {
		return nil, ErrComputerSignKeyFile
	}
	defer root.Close()
	if _, err := root.Lstat(ComputerSignKeyFile); errors.Is(err, fs.ErrNotExist) {
		seed := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return nil, err
		}
		f, err := root.CreateNew(ComputerSignKeyFile, 0o600)
		if err != nil {
			return nil, ErrComputerSignKeyFile
		}
		_, werr := f.WriteString(b64.EncodeToString(seed) + "\n")
		cerr := f.Close()
		if werr != nil || cerr != nil {
			_ = root.Remove(ComputerSignKeyFile)
			return nil, ErrComputerSignKeyFile
		}
		return &ComputerSignKey{k: ed25519.NewKeyFromSeed(seed)}, nil
	} else if err != nil {
		return nil, ErrComputerSignKeyFile
	}
	f, fi, err := root.Open(ComputerSignKeyFile)
	if err != nil {
		return nil, ErrComputerSignKeyFile
	}
	f.Close()
	if runtime.GOOS != "windows" && fi.Mode().Perm()&0o077 != 0 {
		return nil, ErrComputerSignKeyFile
	}
	raw, err := root.ReadFileOneLink(ComputerSignKeyFile, 128)
	if err != nil {
		return nil, ErrComputerSignKeyFile
	}
	if len(raw) > 0 && raw[len(raw)-1] == '\n' {
		raw = raw[:len(raw)-1]
	}
	seed, ok := fixedB64(string(raw), 43, ed25519.SeedSize)
	if !ok {
		return nil, ErrComputerSignKeyFile
	}
	return &ComputerSignKey{k: ed25519.NewKeyFromSeed(seed)}, nil
}
