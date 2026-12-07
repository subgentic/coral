package background

import (
	"fmt"
	"regexp"
)

// contentTemplatePattern matches a template that would insert a step's output: {{prev_stdout_content}}, {{prev_artifact_content}},
// {{step_N_stdout_content}} or any other {{..._content}}.
var contentTemplatePattern = regexp.MustCompile(`\{\{(\w+)_content\}\}`)

// ShellContentTemplateError is why a shell command may not hold a content template, or "" when it holds none (#637). Step output is never pasted
// into a shell command: in quotes, a heredoc, a comment or an arithmetic expansion the shell would run it as code, and no quoting is safe in every
// position. A shell step reads earlier output from the environment instead (CORAL_PREV_STDOUT, CORAL_PREV_ARTIFACT_CONTENT, CORAL_STEP_N_STDOUT ...).
// An agent step's prompt keeps the templates: it is text for the agent, not a command. Saving a workflow and running a shell step both use this.
func ShellContentTemplateError(cmd string) string {
	m := contentTemplatePattern.FindStringSubmatch(cmd)
	if m == nil {
		return ""
	}
	return fmt.Sprintf("%s is not allowed in a shell command: step output is never pasted into a command. Read it from the environment instead: %s", m[0], contentReplacement(m[1]))
}

// contentReplacement is what a shell command uses in place of the content template whose base name (the part before _content) is base.
func contentReplacement(base string) string {
	switch base {
	case "prev_stdout":
		return `cat "$CORAL_PREV_STDOUT"`
	case "prev_stderr":
		return `cat "$CORAL_PREV_STDERR"`
	case "prev_artifact":
		return `"$CORAL_PREV_ARTIFACT_CONTENT", or cat "$CORAL_PREV_ARTIFACT" for an artifact over 64 KiB`
	}
	if m := stepNPattern.FindStringSubmatch(base); m != nil && m[2] == "stdout" {
		return fmt.Sprintf(`cat "$CORAL_STEP_%s_STDOUT"`, m[1])
	}
	return `cat "$CORAL_PREV_STDOUT", "$CORAL_PREV_ARTIFACT_CONTENT" or cat "$CORAL_STEP_N_STDOUT"`
}
