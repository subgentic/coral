package sessionstate

import (
	"regexp"
	"strconv"
	"strings"
)

// The classes of a failed turn (task #26726): what kind of error ended it, never the provider's own text (which may quote the prompt, a file or a key). An HTTP status the error names is "http_<status>".
const (
	ErrorContext    = "context"    // the conversation no longer fits the model's context
	ErrorOverloaded = "overloaded" // the provider or the local server is overloaded or down
	ErrorRate       = "rate"       // a rate or usage limit, a quota
	ErrorAuth       = "auth"       // a sign-in, a key, a permission or billing
	ErrorOther      = "other"      // any other error
)

var httpClassR = regexp.MustCompile(`^http_[45][0-9]{2}$`)

// NormalizeErrorClass is class when it is one of the classes, else "" (a class comes from an agent's hook or extension, so anything else is dropped).
func NormalizeErrorClass(class string) string {
	switch class {
	case ErrorContext, ErrorOverloaded, ErrorRate, ErrorAuth, ErrorOther:
		return class
	}
	if httpClassR.MatchString(class) {
		return class
	}
	return ""
}

var (
	contextErrR    = regexp.MustCompile(`context[ _-]?(length|window|size|limit|overflow)|prompt is too long|too many tokens|maximum context|exceeds? (the )?(model'?s? )?(context|max(imum)? (input )?tokens)|exceed_context|context_length_exceeded|n_ctx|request too large for model`)
	overloadedErrR = regexp.MustCompile(`overload|server[ _]error|internal server error|service unavailable|bad gateway|gateway time-?out|temporarily unavailable|connection (refused|reset)|econnrefused|econnreset|upstream`)
	rateErrR       = regexp.MustCompile(`rate[ _-]?limit|too many requests|quota|usage limit|insufficient_quota|limit reached|resource[ _]exhausted`)
	authErrR       = regexp.MustCompile(`auth|unauthori[sz]ed|forbidden|api[ _-]?key|credential|permission denied|billing|log ?in|sign ?in|invalid[ _]token|expired token|token expired`)
	statusErrR     = regexp.MustCompile(`(?:^|[^0-9.])([45][0-9]{2})(?:[^0-9.]|$)`)
)

// ClassifyError reads an error's text (or an error type such as Claude's "rate_limit") as one of the classes: the kind first, then an HTTP status it names, else "other". "" for no text.
func ClassifyError(text string) string {
	t := strings.ToLower(strings.TrimSpace(text))
	if t == "" {
		return ""
	}
	if len(t) > 4096 {
		t = t[:4096]
	}
	switch {
	case contextErrR.MatchString(t):
		return ErrorContext
	case rateErrR.MatchString(t):
		return ErrorRate
	case authErrR.MatchString(t):
		return ErrorAuth
	case overloadedErrR.MatchString(t):
		return ErrorOverloaded
	}
	if m := statusErrR.FindStringSubmatch(t); m != nil {
		switch n, _ := strconv.Atoi(m[1]); {
		case n == 429:
			return ErrorRate
		case n == 401 || n == 403:
			return ErrorAuth
		case n == 413:
			return ErrorContext
		case n == 503 || n == 529:
			return ErrorOverloaded
		default:
			return "http_" + m[1]
		}
	}
	return ErrorOther
}

// ErrorClassWords is a failed turn's class in plain words for the dashboard's row and the Orchestrator's health item (task #26727): "" for none or a class Coral does not know, never the provider's text.
func ErrorClassWords(class string) string {
	switch class {
	case ErrorContext:
		return "context full"
	case ErrorOverloaded:
		return "provider overloaded"
	case ErrorRate:
		return "rate limit"
	case ErrorAuth:
		return "sign-in or key"
	case ErrorOther:
		return "error"
	}
	if strings.HasPrefix(class, "http_") && NormalizeErrorClass(class) == class {
		return "HTTP " + strings.TrimPrefix(class, "http_")
	}
	return ""
}
