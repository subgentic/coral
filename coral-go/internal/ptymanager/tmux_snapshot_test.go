package ptymanager

import "testing"

func TestOnlyColoursKeepsSGRAndBlanksTheRest(t *testing.T) {
	cases := []struct{ in, want string }{
		{"\x1b]8;;http://x\x07link\x1b]8;;\x07", " link "},
		{"\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\", " link "},
		{"\xc2\x9b31m", " 31m"},
		{"\x1b[2J", " "},
		{"\x1b[31mred", "\x1b[31mred"},
		{"\x1b[38:2::1:2:3m\x1b[0m", "\x1b[38:2::1:2:3m\x1b[0m"},
		{"\x1b[?25l\x1b[1;1H", "  "},
		{"\x1b[31 mx", " x"},
		{"a\tb\x00c\x7fd\xe2\x80\xa8e\xffz", "a b c d e z"},
		{"row1\nrow2\n", "row1\nrow2\n"},
		{"\x1b]0;title\nnext", " \nnext"},
		{"\x1bc\x1b", "  "},
		{"é漢字", "é漢字"},
	}
	for _, c := range cases {
		if got := onlyColours(c.in); got != c.want {
			t.Errorf("onlyColours(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}
