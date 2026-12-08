package jsonl

import (
	"bytes"
	"context"
	"io"
	"math"
	"os"
)

// ScanFile gives fn every message of a transcript file, oldest first, with its number, reading and parsing one chunk at a time so a very large file is never held whole (#25031). The numbers are the ones a whole read
// gives. It is false when the file was not read to its end: fn stopped it, ctx ended, or the file could not be read.
func ScanFile(ctx context.Context, path, agentType string, fn func(index int, m map[string]any) bool) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	part := transcriptPart{path: path, agentType: agentType, limit: info.Size()}
	ok := streamPart(ctx, part, 0, 0, math.MaxInt, func(i int, m map[string]any) bool { return ctx.Err() == nil && fn(i, m) })
	return ok && ctx.Err() == nil
}

// scanBlock is the bytes MayContain reads at a time.
const scanBlock = 1 << 20

// MayContain says whether every needle (lower-case ASCII, found as it is in the JSON text) is somewhere in the file, ignoring case: when one is not, no message of the file can hold it and there is nothing to parse.
// It answers true when it cannot tell (a read error, ctx ended), so a file is never skipped on a guess.
func MayContain(ctx context.Context, path, agentType string, needles []string) bool {
	if len(needles) == 0 {
		return true
	}
	f, err := openTranscript(path, agentType)
	if err != nil {
		return true
	}
	defer f.Close()
	keep := 0
	missing := make([][]byte, 0, len(needles))
	for _, n := range needles {
		missing = append(missing, []byte(n))
		keep = max(keep, len(n)-1) // a needle may straddle two blocks
	}
	buf := make([]byte, keep+scanBlock)
	held := 0
	for ctx.Err() == nil {
		n, err := f.Read(buf[held:])
		block := buf[held : held+n]
		for i, c := range block {
			if c >= 'A' && c <= 'Z' {
				block[i] = c + 'a' - 'A'
			}
		}
		all := buf[:held+n]
		left := missing[:0]
		for _, needle := range missing {
			if !bytes.Contains(all, needle) {
				left = append(left, needle)
			}
		}
		if missing = left; len(missing) == 0 {
			return true
		}
		if err == io.EOF {
			return false
		}
		if err != nil {
			return true
		}
		held = copy(buf, all[max(len(all)-keep, 0):])
	}
	return true
}
