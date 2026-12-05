package background

import (
	"fmt"
	"regexp"
	"strings"
)

// contentTemplateRe matches a template that inserts what an earlier step wrote ({{prev_stdout_content}}, {{step_2_stdout_content}}, {{prev_artifact_content}}).
var contentTemplateRe = regexp.MustCompile(`\{\{\w+_content\}\}`)

// ContentTemplateProblem says why a content template in the shell command cmd could run what an earlier step wrote, or "" when every one of them is safe (#637).
//
// A content template becomes ONE single-quoted shell word (expandShellTemplates). That is plain data only where the shell reads it as an ordinary argument: a bare
// word at the top level of the command. Security reproduced it running as shell code inside double or single quotes (the inserted quotes close and reopen
// them), in a heredoc body and after a # (a newline in the output ends the comment) (#637). So a content template is accepted only when this reader can show it
// is an argument at the top level; everything else is refused, including what the reader does not follow:
//   - in a command holding a carriage return or a NUL byte anywhere (Git's sh on Windows drops them);
//   - inside '…', "…" or $'…';
//   - right after a backslash (any number of them), which could escape the quote Coral puts before the content;
//   - after a backtick, $( , ${ or a heredoc (<<) anywhere earlier in the command: what those hold is read by rules this reader does not follow, so a template
//     after one is refused even where the shell would take it as data;
//   - in a comment;
//   - as the command's name (the first word of a command, after any NAME=value), where the output would name the program that runs;
//   - as an argument of a command that runs its arguments as shell code: eval, ., source, exec, trap, and sh, bash, dash, zsh, ksh or busybox with an option
//     holding c (sh -c).
//
// A program the command runs may still treat an argument as code of its own (python -c, node -e, xargs sh): that is the author's choice, as it is with a file.
func ContentTemplateProblem(cmd string) string {
	locs := contentTemplateRe.FindAllStringIndex(cmd, -1)
	if len(locs) == 0 {
		return ""
	}
	// Git's sh on Windows drops a carriage return and a NUL byte, which this reader counts as part of a word: "x<CR># {{…}}" is a comment to that shell, and
	// a newline in the output then starts a command (#639 review). Refused on every system.
	if strings.ContainsAny(cmd, "\r\x00") {
		name := cmd[locs[0][0]:locs[0][1]]
		return fmt.Sprintf("%s is in a command that holds a carriage return or a NUL byte: a content template is only allowed as a plain argument, in a command with plain line ends (use the file instead, \"$%s\")", name, templateFileEnv(strings.TrimSuffix(name[2:len(name)-2], "_content")))
	}
	r := contentReader{cmd: cmd, cmdStart: true}
	for _, loc := range locs {
		if why := r.advanceTo(loc[0]); why != "" {
			return fmt.Sprintf("%s is %s: a content template is only allowed as a plain argument (use the file instead, \"$%s\")", cmd[loc[0]:loc[1]], why, templateFileEnv(strings.TrimSuffix(cmd[loc[0]+2:loc[1]-2], "_content")))
		}
		r.takeTemplate(loc[1])
	}
	return ""
}

// contentReader reads a command left to right, as far as the next content template, and keeps only what decides whether a template there is a plain argument.
type contentReader struct {
	cmd      string
	i        int
	opaque   string   // the first construct this reader does not follow (a backtick, $(, ${, <<); once seen, every later template is refused
	cmdStart bool     // the next word is a command's name
	inWord   bool     // in the middle of a word
	word     []byte   // the literal text of the word being read (for reserved words, assignments and the command's name)
	args     []string // the words of the current command so far: its name first
	redirect bool     // the next word is the target of a redirection (< > >> 2> <&), not a word of the command
}

// shellRunners take their arguments as shell code; shellNames do with an option holding c.
var (
	shellRunners = map[string]bool{"eval": true, ".": true, "source": true, "exec": true, "trap": true}
	shellNames   = map[string]bool{"sh": true, "bash": true, "dash": true, "zsh": true, "ksh": true, "busybox": true}
	// reservedWords are followed by a command's name.
	reservedWords = map[string]bool{"if": true, "then": true, "else": true, "elif": true, "do": true, "while": true, "until": true, "!": true, "{": true, "time": true}
)

var assignmentRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)

// endWord closes the word being read.
func (r *contentReader) endWord() {
	if !r.inWord {
		return
	}
	w := string(r.word)
	r.inWord, r.word = false, r.word[:0]
	if r.redirect {
		r.redirect = false // a redirection's target: neither the command's name nor an argument
		return
	}
	switch {
	case r.cmdStart && reservedWords[w]:
		// still at a command's name
	case r.cmdStart && assignmentRe.MatchString(w):
		// NAME=value before the command's name
	default:
		r.cmdStart = false
		r.args = append(r.args, w)
	}
}

// endCommand: what follows starts a new command.
func (r *contentReader) endCommand() {
	r.endWord()
	r.cmdStart, r.args, r.redirect = true, r.args[:0], false
}

// runsArgsAsCode says whether the current command runs its arguments as shell code.
func (r *contentReader) runsArgsAsCode() bool {
	if len(r.args) == 0 {
		return false
	}
	name := r.args[0]
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	name = strings.TrimSuffix(strings.ToLower(name), ".exe")
	if shellRunners[name] {
		return true
	}
	if shellNames[name] {
		for _, a := range r.args[1:] {
			if strings.HasPrefix(a, "-") && !strings.HasPrefix(a, "--") && strings.ContainsRune(a, 'c') {
				return true
			}
		}
	}
	return false
}

// advanceTo reads up to byte end (where a template starts) and says why a template there is not a plain argument, or "".
func (r *contentReader) advanceTo(end int) string {
	c := r.cmd
	// Any backslash right before the content: one would escape the quote Coral puts before it, leaving the content bare (#637 review M1); and on Windows Git's
	// sh does not always receive backslashes as written (#639), so an even run is refused too.
	if end > 0 && c[end-1] == '\\' {
		return "right after a backslash"
	}
	for r.i < end {
		ch := c[r.i]
		if r.opaque != "" {
			r.i = end
			break
		}
		switch {
		case ch == '\\':
			if r.i+1 < len(c) && c[r.i+1] == '\n' { // a line continuation
				r.i += 2
				continue
			}
			r.inWord = true
			if r.i+1 < len(c) {
				r.word = append(r.word, c[r.i+1])
			}
			r.i += 2
		case ch == '\'' || (ch == '$' && r.i+1 < len(c) && c[r.i+1] == '\''):
			start := r.i
			if ch == '$' {
				r.i++
			}
			j := r.closeQuote(r.i+1, '\'', ch == '$')
			if j < 0 || j >= end {
				return "inside single quotes"
			}
			r.inWord = true
			r.word = append(r.word, c[start:j+1]...)
			r.i = j + 1
		case ch == '"':
			j := r.closeQuote(r.i+1, '"', true)
			if j < 0 || j >= end {
				return "inside double quotes"
			}
			if s := c[r.i:j]; strings.Contains(s, "`") || strings.Contains(s, "$(") || strings.Contains(s, "${") {
				r.opaque = "a command or variable substitution"
			}
			r.inWord = true
			r.word = append(r.word, c[r.i:j+1]...)
			r.i = j + 1
		case ch == '`':
			r.opaque = "a backtick"
		case ch == '$' && r.i+1 < len(c) && (c[r.i+1] == '(' || c[r.i+1] == '{'):
			r.opaque = "a command or variable substitution"
		case ch == '<' && strings.HasPrefix(c[r.i:], "<<") && !strings.HasPrefix(c[r.i:], "<<<") && (r.i == 0 || c[r.i-1] != '<'):
			r.opaque = "a heredoc"
		case ch == '#' && !r.inWord:
			nl := strings.IndexByte(c[r.i:], '\n')
			if nl < 0 || r.i+nl >= end {
				return "in a comment"
			}
			r.i += nl // the newline ends the command below
		case ch == '&' && r.i > 0 && (c[r.i-1] == '>' || c[r.i-1] == '<'):
			r.i++ // >&2, 2>&1, <&3: a redirection, not the end of the command
		case ch == '\n' || ch == ';' || ch == '&' || ch == '|' || ch == '(' || ch == ')':
			r.endCommand()
			r.i++
		case ch == ' ' || ch == '\t': // (a carriage return is part of a word to sh, not a blank)
			r.endWord()
			r.i++
		case ch == '<' || ch == '>':
			if !r.redirect { // a word glued to the operator is its fd number (2>), not a word of the command
				r.inWord, r.word = false, r.word[:0]
			}
			r.redirect = true
			r.i++
		default:
			r.inWord = true
			r.word = append(r.word, ch)
			r.i++
		}
	}
	if r.opaque != "" {
		return "after " + r.opaque
	}
	if r.redirect {
		return "the target of a redirection"
	}
	if r.cmdStart {
		return "the name of the command that runs" // the template is (part of) the command's name
	}
	if r.runsArgsAsCode() {
		return "an argument of a command that runs its arguments as shell code"
	}
	return ""
}

// takeTemplate reads past a template that was accepted: it is part of an ordinary word.
func (r *contentReader) takeTemplate(end int) {
	r.inWord = true
	r.word = append(r.word, "''"...)
	r.i = end
}

// closeQuote is the index of the quote q that closes one opened before from, or -1; backslash escapes count when escapes is true ("…" and $'…').
func (r *contentReader) closeQuote(from int, q byte, escapes bool) int {
	for j := from; j < len(r.cmd); j++ {
		switch r.cmd[j] {
		case '\\':
			if escapes {
				j++
			}
		case q:
			return j
		}
	}
	return -1
}
