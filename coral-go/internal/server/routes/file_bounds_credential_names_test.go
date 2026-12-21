package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Credential files the denylist once missed are refused by name, and ordinary neighbours stay readable.
func TestSensitivePathMoreCredentialNames(t *testing.T) {
	for _, p := range []string{"/r/.htpasswd", "/r/service-account.json", "/r/application_default_credentials.json", "/r/.dockerconfigjson",
		"/r/client_secret.json", "/r/firebase-adminsdk.json", "/r/.vault_pass", "/r/vault-password", "/r/terraform.tfstate.backup",
		"/r/token", "/r/.token", "/r/age-key.txt", "/r/wp-config.php", "/r/.sops.yaml", "/r/.secrets"} {
		assert.True(t, sensitivePath(p), p)
	}
	for _, p := range []string{"/r/tokenizer.go", "/r/tokens.md", "/r/service.go", "/r/clients.json", "/r/wp-content/index.php"} {
		assert.False(t, sensitivePath(p), p)
	}
}
