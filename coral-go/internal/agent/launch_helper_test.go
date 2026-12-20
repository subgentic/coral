package agent

import "fmt"

// testLaunchSessionID is the session id buildLaunch gives a Claude start that names none.
const testLaunchSessionID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"

// buildLaunch is LaunchCommand for tests that build a command and inspect it: a failure to
// write the temp files is a broken test machine, not a case under test.
func buildLaunch(ag Agent, p LaunchParams) string {
	if _, claude := ag.(*ClaudeAgent); claude && p.SessionID == "" && p.ResumeSessionID == "" {
		p.SessionID = testLaunchSessionID // a Claude start is refused without one (task #28307); a test about that calls LaunchCommand itself
	}
	cmd, err := ag.LaunchCommand(p)
	if err != nil {
		panic(fmt.Sprintf("LaunchCommand: %v", err))
	}
	return cmd
}

// mustTempFile is writeTempFile for tests that need the file.
func mustTempFile(prefix, id, ext string, content []byte) string {
	p, err := writeTempFile(prefix, id, ext, content)
	if err != nil {
		panic(fmt.Sprintf("writeTempFile: %v", err))
	}
	return p
}
