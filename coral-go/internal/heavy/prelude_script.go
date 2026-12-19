package heavy

// MarkEnv names the environment variable that holds the path of a file the script of PreludeScript creates the moment it starts the command: a run that ends without it never started the command.
const MarkEnv = "CORAL_PRELUDE_MARK"

// PreludeScript is one shell script: the box's setup line (the Operator's prelude, #27918), then the command. It runs the prelude once, in the same shell, so what the prelude exports reaches the command.
//
//   - A prelude that falls off its end with status 0, or ends with an explicit `exit 0` (an early `|| exit 0` too), passes: the command runs, with the prelude's exports.
//   - A non-zero last status, or an `exit N` with N > 0, fails: the command is not started and the script exits ExitSetupFailed with a line on stderr.
//   - The check is an EXIT trap, so a prelude that sets its own EXIT trap replaces it: the command then never starts either way, and the caller reads MarkEnv to tell that a run never started the command (and so did not pass).
func PreludeScript(prelude, command string) string {
	const fail = `echo "[heavy] the box's prelude failed: the command was not started and the slot is given back" >&2; exit 122`
	return "__coral_fail() { " + fail + "; }\n" +
		"__coral_cmd() {\n" + command + "\n}\n" +
		"__coral_go() { trap - EXIT; unset -f __coral_fail; unset __coral_rc; if [ -n \"${" + MarkEnv + ":-}\" ]; then : > \"${" + MarkEnv + ":-}\"; unset " + MarkEnv + "; fi; __coral_cmd; exit $?; }\n" +
		"trap '__coral_rc=$?; if [ $__coral_rc -eq 0 ]; then __coral_go; else __coral_fail; fi' EXIT\n" +
		prelude + "\n" +
		"__coral_rc=$?; if [ $__coral_rc -eq 0 ]; then __coral_go; else __coral_fail; fi\n"
}
