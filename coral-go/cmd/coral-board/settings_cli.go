package main

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clierr"
)

// coral-board settings set [--board <project>] <key> <value> (#11450, #28338):
// - Without --board: writes one global Coral setting via PUT /api/settings (Operator only).
// - With --board <project>: writes one per-team board setting via PUT /api/board/{project}/settings (Operator only),
//   e.g. coral-board settings set --board coral-go-team goals_remind_min 30.

func cmdSettings() {
	if err := runSettings(os.Args[2:], os.Stdout); err != nil {
		if _, usage := err.(errLinkUsage); usage {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			if u := commandUsage(os.Args[1], nil); u != "" {
				fmt.Fprintln(os.Stderr, u)
			}
			os.Exit(2)
		}
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

// runSettings does "settings set [--board <project>] <key> <value>" and writes what happened to out.
func runSettings(args []string, out io.Writer) error {
	if len(args) < 1 || args[0] != "set" {
		return errLinkUsage{"settings set [--board <project>] <key> <value> is the only form"}
	}
	var boardName string
	var pos []string
	for i := 1; i < len(args); i++ {
		switch {
		case args[i] == "--board":
			if i+1 >= len(args) || strings.TrimSpace(args[i+1]) == "" {
				return errLinkUsage{"--board requires a team/board name"}
			}
			boardName = strings.TrimSpace(args[i+1])
			i++
		case strings.HasPrefix(args[i], "--board="):
			boardName = strings.TrimSpace(strings.TrimPrefix(args[i], "--board="))
			if boardName == "" {
				return errLinkUsage{"--board requires a team/board name"}
			}
		default:
			pos = append(pos, args[i])
		}
	}
	if len(pos) != 2 {
		return errLinkUsage{"settings set [--board <project>] <key> <value> is the only form"}
	}
	key, value := pos[0], pos[1]
	if boardName != "" {
		typed, err := parseBoardSettingValue(key, value)
		if err != nil {
			return err
		}
		body := map[string]any{"subscriber_id": "Operator", key: typed}
		data, status, err := apiCallRawTimeout(http.MethodPut, "/"+url.PathEscape(boardName)+"/settings", body, 10*1e9)
		if err != nil {
			return err
		}
		if status < 200 || status > 299 {
			return fmt.Errorf("not saved (HTTP %d): %s", status, trimReply(data))
		}
		fmt.Fprintf(out, "Saved %s on %s.\n", key, boardName)
		return nil
	}
	data, status, err := apiCallRawAt("/api", http.MethodPut, "/settings", map[string]any{key: value}, 10*1e9)
	if err != nil {
		return err
	}
	if status < 200 || status > 299 {
		return fmt.Errorf("not saved (HTTP %d): %s", status, trimReply(data))
	}
	fmt.Fprintf(out, "Saved %s.\n", key)
	return nil
}

func parseBoardSettingValue(key, value string) (any, error) {
	switch key {
	case "goals_remind_min":
		n, err := strconv.Atoi(value)
		if err != nil || n < 0 || n > board.MaxGoalsRemindMin {
			return nil, fmt.Errorf("goals_remind_min must be a whole number from 0 (only on goal changes) to %d", board.MaxGoalsRemindMin)
		}
		return n, nil
	case "max_open_goals":
		n, err := strconv.Atoi(value)
		if err != nil || n < 0 || n > board.MaxOpenGoalsCeiling {
			return nil, fmt.Errorf("max_open_goals must be a whole number from 0 to %d", board.MaxOpenGoalsCeiling)
		}
		return n, nil
	case "require_goal", "goal_requests", "goals_need_approval", "tasks_need_approval", "roles_only", "cross_team_messaging", "cross_team_artifacts", "auth_request_notify":
		switch strings.ToLower(strings.TrimSpace(value)) {
		case "true", "on", "1", "yes":
			return true, nil
		case "false", "off", "0", "no":
			return false, nil
		default:
			return nil, fmt.Errorf("%s must be true or false", key)
		}
	default:
		return value, nil
	}
}

// trimReply is a server's refusal as one short line.
func trimReply(b []byte) string {
	s := string(b)
	if len(s) > 300 {
		s = s[:300] + "..."
	}
	return s
}
