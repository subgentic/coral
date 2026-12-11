package routekit

import (
	"strings"

	"github.com/subgentic/coral/internal/signinguard"
)

// HasSignInLink is signinguard's rule on text, and on the text once more with its percent-escapes decoded: a link carried inside another
// parameter (next=%2F%3Flogin_token%253D...) is escaped twice, and signinguard itself only reads the parameter written plainly or once escaped.
func HasSignInLink(text string) bool {
	return signinguard.Contains(text) || signinguard.Contains(percentDecoded(text))
}

// percentDecoded is text with each %XX escape decoded once; anything else, a stray % included, is kept as it is.
func percentDecoded(text string) string {
	if !strings.Contains(text, "%") {
		return text
	}
	var b strings.Builder
	b.Grow(len(text))
	for i := 0; i < len(text); i++ {
		if text[i] == '%' && i+2 < len(text) && linkHexDigit(text[i+1]) && linkHexDigit(text[i+2]) {
			b.WriteByte(linkHexValue(text[i+1])<<4 | linkHexValue(text[i+2]))
			i += 2
			continue
		}
		b.WriteByte(text[i])
	}
	return b.String()
}

func linkHexDigit(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F'
}

func linkHexValue(c byte) byte {
	switch {
	case '0' <= c && c <= '9':
		return c - '0'
	case 'a' <= c && c <= 'f':
		return c - 'a' + 10
	default:
		return c - 'A' + 10
	}
}
