package clihttp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/subgentic/coral/internal/clitext"
)

// MaxReply bounds a reply a command reads.
const MaxReply = 64 << 20

// ReplyError is a successful status whose body did not arrive whole: cut off, over the bound, or not JSON. The server answered, so it has done what was asked.
type ReplyError struct {
	Status int
	Err    error
}

func (e *ReplyError) Error() string {
	return fmt.Sprintf("Error: Coral answered %d, but its reply was cut off or could not be read (%v). The request may already have been done: check before running it again.", e.Status, e.Err)
}

func (e *ReplyError) Unwrap() error { return e.Err }

// ReadJSON reads a JSON reply, at most limit bytes, cleaned as clitext.ReadReply cleans one (raw: as sent). A 2xx body that was cut off, is over the bound or is not JSON is a
// *ReplyError and no bytes. For another status what arrived is returned with no error: the caller reports the status.
func ReadJSON(resp *http.Response, raw bool, limit int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		switch {
		case err != nil:
		case int64(len(b)) > limit:
			err = fmt.Errorf("longer than %d bytes", limit)
		case resp.StatusCode != http.StatusNoContent && !json.Valid(b):
			err = errors.New("not JSON")
		}
		if err != nil {
			return nil, &ReplyError{Status: resp.StatusCode, Err: err}
		}
	}
	if !raw {
		b = clitext.CleanJSON(b)
	}
	return b, nil
}
