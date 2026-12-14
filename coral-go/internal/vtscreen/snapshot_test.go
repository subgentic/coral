package vtscreen

import (
	"regexp"
	"strings"
	"testing"
	"time"
)

// Task #26438 part 2.

func screenOf(cols, rows int, out string) *Screen {
	s := NewScreen(cols, rows)
	s.Write([]byte(out))
	return s
}

// every ESC in a snapshot starts a sequence this package makes: CSI, digits, semicolons, ?, then a letter. Nothing else may carry an ESC or a control byte.
var madeSequences = regexp.MustCompile(`^\x1b\[[0-9;?]*[A-Za-z]`)

func checkMadeHere(t *testing.T, snap []byte) {
	t.Helper()
	s := string(snap)
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == 0x1b:
			if !madeSequences.MatchString(s[i:]) {
				t.Fatalf("an escape that is not one of ours at %d: %q", i, s[max(0, i-10):min(len(s), i+20)])
			}
		case s[i] == '\r' || s[i] == '\n':
		case s[i] < 0x20 || s[i] == 0x7f:
			t.Fatalf("a control byte %#x at %d", s[i], i)
		}
	}
	for _, r := range s {
		if r >= 0x80 && r <= 0x9f || r == 0x2028 || r == 0x2029 {
			t.Fatalf("a C1 or separator character %U in the snapshot", r)
		}
	}
}

func TestSnapshotRepaintsStylesAndTheCursor(t *testing.T) {
	src := screenOf(40, 10, "\x1b[2J\x1b[2;3H\x1b[1;31mred bold\x1b[0m \x1b[38;5;200mpal\x1b[48;2;1;2;3m rgb\x1b[0m\x1b[4;5H\x1b[7mrev\x1b[0m\x1b[6;1Hplain\x1b[?25l")
	snap := src.Snapshot(0)
	checkMadeHere(t, snap)
	dst := NewScreen(40, 10)
	dst.Write(snap)
	if a, b := src.Render(), dst.Render(); a != b {
		t.Fatalf("text differs:\n%s\n---\n%s", a, b)
	}
	if src.t.x != dst.t.x || src.t.y != dst.t.y || dst.t.live.cursorHidden != true {
		t.Fatalf("cursor/mode lost: %d,%d hidden=%v", dst.t.x, dst.t.y, dst.t.live.cursorHidden)
	}
	for y := range src.t.live.styles {
		for x := range src.t.live.styles[y] {
			if src.t.grid[y][x] != ' ' && src.t.live.styles[y][x] != dst.t.live.styles[y][x] {
				t.Fatalf("style of cell %d,%d: %#x vs %#x", x, y, src.t.live.styles[y][x], dst.t.live.styles[y][x])
			}
		}
	}
	if !strings.Contains(string(snap), "\x1b[0;1;31m") {
		t.Fatalf("bold red is rebuilt from its numbers: %q", snap)
	}
}

func TestSnapshotKeepsTheScrolledOffRowsAsText(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 30; i++ {
		b.WriteString("line " + string(rune('a'+i%26)) + "\r\n")
	}
	s := screenOf(20, 5, b.String())
	snap := string(s.Snapshot(10))
	if n := strings.Count(snap, "\r\n"); n < 10+4 {
		t.Fatalf("10 history rows and the screen, got %d line breaks", n)
	}
	if got := len(s.t.live.tail); got != 26 {
		t.Fatalf("rows that scrolled off: %d", got)
	}
}

func TestSnapshotTailIsCapped(t *testing.T) {
	s := NewScreen(120, 10)
	row := strings.Repeat("x", 118) + "\r\n"
	for i := 0; i < 8000; i++ {
		s.Write([]byte(row))
	}
	if n := len(s.t.live.tail); n > TailRows {
		t.Fatalf("%d rows kept, cap %d", n, TailRows)
	}
	if s.t.live.tailBytes > TailBytes {
		t.Fatalf("%d bytes kept, cap %d", s.t.live.tailBytes, TailBytes)
	}
}

func TestScrollRegionInsertDeleteAndEdits(t *testing.T) {
	s := screenOf(10, 6, "\x1b[2J\x1b[1;1Hr1\r\nr2\r\nr3\r\nr4\r\nr5\r\nr6\x1b[2;4r") // region rows 2..4, cursor home
	s.Write([]byte("\x1b[4;1H\n"))                                                    // a line feed at the region's bottom scrolls only the region
	if got := strings.Split(s.Render(), "\n"); got[0] != "r1" || got[1] != "r3" || got[2] != "r4" || got[3] != "" || got[4] != "r5" || got[5] != "r6" {
		t.Fatalf("region scroll: %q", got)
	}
	s.Write([]byte("\x1b[2;1H\x1b[L"))
	if got := strings.Split(s.Render(), "\n"); got[1] != "" || got[2] != "r3" || got[3] != "r4" || got[4] != "r5" {
		t.Fatalf("IL: %q", got)
	}
	s.Write([]byte("\x1b[2;1H\x1b[M"))
	if got := strings.Split(s.Render(), "\n"); got[1] != "r3" || got[2] != "r4" || got[3] != "" {
		t.Fatalf("DL: %q", got)
	}
	e := screenOf(10, 3, "abcdef\x1b[1;3H\x1b[2P")
	if got := strings.Split(e.Render(), "\n")[0]; got != "abef" {
		t.Fatalf("DCH: %q", got)
	}
	e.Write([]byte("\x1b[1;3H\x1b[2@"))
	if got := strings.Split(e.Render(), "\n")[0]; got != "ab  ef" {
		t.Fatalf("ICH: %q", got)
	}
}

func TestReverseIndexAndSavedCursor(t *testing.T) {
	s := screenOf(10, 4, "\x1b[1;1Hone\x1b[2;1Htwo\x1b[1;1H\x1bM")
	if got := strings.Split(s.Render(), "\n"); got[0] != "" || got[1] != "one" || got[2] != "two" {
		t.Fatalf("RI at the top scrolls down: %q", got)
	}
	s.Write([]byte("\x1b[3;4H\x1b7\x1b[1;1H\x1b8X"))
	if got := strings.Split(s.Render(), "\n"); got[2] != "twoX" {
		t.Fatalf("DECSC/DECRC: %q", got)
	}
}

func TestAlternateScreenSnapshotRestoresTheMainOne(t *testing.T) {
	s := screenOf(20, 4, "main text\x1b[?1049h\x1b[2J\x1b[1;1Halt text")
	snap := s.Snapshot(0)
	checkMadeHere(t, snap)
	d := NewScreen(20, 4)
	d.Write(snap)
	if d.t.alt == nil || !strings.HasPrefix(d.Render(), "alt text") {
		t.Fatalf("the alternate screen is shown again: %q", d.Render())
	}
	d.Write([]byte("\x1b[?1049l"))
	if !strings.HasPrefix(d.Render(), "main text") {
		t.Fatalf("leaving it shows the main screen: %q", d.Render())
	}
}

func TestColonAndLongSGRAreSkippedWhole(t *testing.T) {
	s := screenOf(20, 2, "\x1b[38:2::9:9:9mA\x1b[1;2;3;4;5;6;7;8;9;10;11;12;13;14;15;16;17;31mB")
	if p := s.t.live.pen; p != 0 {
		t.Fatalf("a colon SGR or one past 16 values leaves the pen as it was, got %#x", p)
	}
	s.Write([]byte("\x1b[1mC"))
	if s.t.live.pen&attrBold == 0 {
		t.Fatal("an ordinary SGR after them is read")
	}
}

func TestSnapshotNeverCarriesTheOutputThrough(t *testing.T) {
	hostile := "\x1b]0;title\x07\x1b]52;c;ZXZpbA==\x07\x1b]8;;http://x\x07link\x1b]8;;\x07\x1bP1$r\x1b\\\x1b_apc\x1b\\" +
		"\u0085\u009b31m  \x00\x01\x07\x7f \x1b[999999999;9999m\x1b[?9999h\xff\xfe"
	s := screenOf(30, 6, hostile+"\x1b[31mred\x1b[0m")
	checkMadeHere(t, s.Snapshot(100))
}

func TestFloodsStayWithinTheBudgetAndTime(t *testing.T) {
	floods := map[string]string{
		"IL full region":   strings.Repeat("\x1b[9999L", 20000),
		"DL full region":   strings.Repeat("\x1b[9999M", 20000),
		"SU and SD":        strings.Repeat("\x1b[9999S\x1b[9999T", 10000),
		"ICH and DCH":      strings.Repeat("\x1b[9999@\x1b[9999P", 10000),
		"DECSTBM nonsense": strings.Repeat("\x1b[0;0r\x1b[9999;1r\x1b[5;2r\x1b[1;9999r\x1b[;r", 20000),
		"alt flood":        strings.Repeat("\x1b[?1049h\x1b[?1049l", 20000),
		"RI and IND":       strings.Repeat("\x1bM\x1bD\x1bE", 30000),
		"region edge":      "\x1b[2;4r" + strings.Repeat("\x1b[4;1H\n\x1b[2;1H\x1bM", 30000),
	}
	for name, in := range floods {
		s := NewScreen(120, 40)
		start := time.Now()
		for i := 0; i < len(in); i += 32 << 10 {
			s.Write([]byte(in[i:min(len(in), i+32<<10)]))
		}
		if bound := int64(WorkPerByte)*int64(len(in)) + WorkBurst + 1<<20; s.Work() > bound {
			t.Errorf("%s: %d operations for %d bytes, bound %d", name, s.Work(), len(in), bound)
		}
		s.Snapshot(1000)
		if d := time.Since(start); d > 5*time.Second {
			t.Errorf("%s took %v", name, d)
		}
		if recovered.Load() != 0 {
			t.Fatalf("%s: a panic was recovered", name)
		}
	}
}

func TestResizeKeepsStylesAndTheTail(t *testing.T) {
	s := screenOf(20, 4, "a\r\nb\r\nc\r\nd\r\ne\r\n\x1b[31mred")
	s.Resize(30, 6)
	snap := s.Snapshot(10)
	checkMadeHere(t, snap)
	if !strings.Contains(string(snap), "\x1b[0;31m") {
		t.Fatalf("the colour survived the resize: %q", snap)
	}
	if len(s.t.live.tail) == 0 {
		t.Fatal("the tail survived the resize")
	}
}

func FuzzScreenSnapshot(f *testing.F) {
	for _, seed := range []string{
		"\x1b[2J\x1b[1;31mred\x1b[0m\x1b[2;4r\x1b[L\x1b[M\x1b[3@\x1b[2P\x1bM\x1bD\x1b7\x1b8",
		"\x1b[?1049h\x1b[38;5;1m\x1b[48;2;1;2;3mX\x1b[?1049l\x1b[?25l\x1b[?2004h",
		"\x1b[38:2::1:2:3m\x1b]0;x\x07\x1b[9999;9999r",
	} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		before := recovered.Load()
		s := NewScreen(40, 12)
		s.Write(data)
		s.Resize(30, 8)
		s.Write(data)
		checkMadeHere(t, s.Snapshot(50))
		if recovered.Load() != before {
			t.Fatal("a panic was recovered")
		}
	})
}
