package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27679: the words of automation job and automation workflow become one request each.
func TestAutomationJobWordsBecomeOneRequest(t *testing.T) {
	m, p, b, err := grantedRequest("team one", "job", []string{"add", "--name", "hourly-build", "--cron", "0 * * * *", "--prompt", "build it", "--disabled"})
	require.NoError(t, err)
	assert.Equal(t, "POST", m)
	assert.Equal(t, "/team%20one/automation-jobs", p)
	assert.Equal(t, map[string]any{"name": "hourly-build", "cron_expr": "0 * * * *", "prompt": "build it", "enabled": false}, b)

	m, p, b, err = grantedRequest("team", "job", []string{"add", "--name", "n", "--cron", "0 * * * *", "--workflow", "7"})
	require.NoError(t, err)
	assert.Equal(t, map[string]any{"name": "n", "cron_expr": "0 * * * *", "workflow_id": int64(7)}, b)

	m, p, b, err = grantedRequest("team", "job", []string{"change", "3", "--cron", "*/10 * * * *", "--enable"})
	require.NoError(t, err)
	assert.Equal(t, "PUT", m)
	assert.Equal(t, "/team/automation-jobs/3", p)
	assert.Equal(t, map[string]any{"cron_expr": "*/10 * * * *", "enabled": true}, b)

	for cmd, want := range map[string][2]string{"list": {"GET", "/team/automation-jobs"}, "show": {"GET", "/team/automation-jobs/3"}, "runs": {"GET", "/team/automation-jobs/3/runs"},
		"toggle": {"POST", "/team/automation-jobs/3/toggle"}, "run": {"POST", "/team/automation-jobs/3/run"}, "delete": {"DELETE", "/team/automation-jobs/3"}} {
		m, p, _, err = grantedRequest("team", "job", []string{cmd, "3"})
		require.NoError(t, err, cmd)
		assert.Equal(t, want, [2]string{m, p}, cmd)
	}
}

func TestAutomationWorkflowFileAndRefusals(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "wf.json")
	require.NoError(t, os.WriteFile(file, []byte(`{"name":"dmg","steps":[]}`), 0o600))
	m, p, b, err := grantedRequest("team", "workflow", []string{"add", "--file", file})
	require.NoError(t, err)
	assert.Equal(t, "POST", m)
	assert.Equal(t, "/team/automation-workflows", p)
	assert.Equal(t, "dmg", b.(map[string]any)["name"])

	for _, args := range [][]string{{}, {"show"}, {"show", "x"}, {"add"}, {"add", "--flags", "x"}, {"toggle", "2"}, {"frobnicate"}, {"change", "2"}} {
		_, _, _, err := grantedRequest("team", "workflow", args)
		assert.Error(t, err, "%v", args)
	}
	_, _, _, err = grantedRequest("team", "job", []string{"add", "--name", "n", "--flags", "--dangerously-skip-permissions"})
	assert.Error(t, err, "a job has no flags option")
}
