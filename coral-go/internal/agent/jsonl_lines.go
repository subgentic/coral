package agent

import (
	"bufio"
	"io"
)

// maxHistoryLine is the longest transcript line the history indexers read. A longer line is
// skipped, not a reason to stop: one 2 MB tool result used to end the parse at that line and
// store the session with a short message count and a search body that stopped there (#28940).
const maxHistoryLine = 64 << 20

// lineScanner reads a JSONL file line by line like a bufio.Scanner, without its token limit.
type lineScanner struct {
	r    *bufio.Reader
	line []byte
	err  error
}

func newLineScanner(r io.Reader) *lineScanner {
	return &lineScanner{r: bufio.NewReaderSize(r, 64*1024)}
}

// Scan advances to the next line; it is false at the end of the file or on a read error (Err).
func (s *lineScanner) Scan() bool {
	if s.err != nil {
		return false
	}
	s.line = s.line[:0]
	tooLong := false
	for {
		chunk, err := s.r.ReadSlice('\n')
		if !tooLong {
			if len(s.line)+len(chunk) > maxHistoryLine {
				tooLong = true
				s.line = s.line[:0]
			} else {
				s.line = append(s.line, chunk...)
			}
		}
		switch err {
		case nil:
			if tooLong {
				s.line = s.line[:0]
				tooLong = false
				// skipped; read the next line
				continue
			}
			s.line = trimEOL(s.line)
			return true
		case bufio.ErrBufferFull:
			continue
		case io.EOF:
			if tooLong || len(s.line) == 0 {
				return false
			}
			s.line = trimEOL(s.line)
			return true
		default:
			s.err = err
			return false
		}
	}
}

func trimEOL(b []byte) []byte {
	if n := len(b); n > 0 && b[n-1] == '\n' {
		b = b[:n-1]
	}
	if n := len(b); n > 0 && b[n-1] == '\r' {
		b = b[:n-1]
	}
	return b
}

// Bytes is the current line, valid until the next Scan.
func (s *lineScanner) Bytes() []byte { return s.line }

// Text is the current line as a string.
func (s *lineScanner) Text() string { return string(s.line) }

// Err is the read error that ended the scan, if any (not io.EOF).
func (s *lineScanner) Err() error { return s.err }
