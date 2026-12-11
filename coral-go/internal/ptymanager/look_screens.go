package ptymanager

import (
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/naming"
)

// lookReuseMax is the longest a screen read for the one look at the start of an automated send is reused: the agent's output log (pipe-pane appends everything the pane prints) has not changed since, so
// the pane has printed nothing, and the screen is the one read then (task #25617: a board nudge held for a prompt or a draft was read again by every pass, to a screen that had not moved). Only the first
// look is reused: the look just before the text and the one just before the Enter always read the pane.
const lookReuseMax = 30 * time.Second

type lookShot struct {
	stamp          string
	plain, styled  string
	plainAt, styAt time.Time // when each was read: the age bound is each screen's own
}

// lookShots keeps each session's last screens read for a look, by session name.
var lookShots = struct {
	sync.Mutex
	m map[string]lookShot
}{m: map[string]lookShot{}}

// lookStamp is the size and modification time of the agent's output log, "" when it cannot be told (no log: every look reads the pane, as before). Read before the screen, so a write between the two shows on the next look.
func lookStamp(agentType, sessionID string) string {
	if agentType == "" || sessionID == "" {
		return ""
	}
	fi, err := os.Stat(naming.LogFile(naming.DefaultLogDir(), agentType, sessionID))
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d:%d", fi.Size(), fi.ModTime().UnixNano())
}

// lookShotFor returns the session's kept screens when they were read for stamp; each is usable (plainOK, styledOK) only while younger than lookReuseMax.
func lookShotFor(name, stamp string, now time.Time) (s lookShot, plainOK, styledOK bool) {
	if stamp == "" {
		return lookShot{}, false, false
	}
	lookShots.Lock()
	defer lookShots.Unlock()
	s, ok := lookShots.m[name]
	if !ok || s.stamp != stamp {
		return lookShot{}, false, false
	}
	fresh := func(at time.Time) bool { return !at.IsZero() && !now.Before(at) && now.Sub(at) < lookReuseMax }
	return s, fresh(s.plainAt), fresh(s.styAt)
}

func noteLookShot(name, stamp string, now time.Time, styled bool, screen string) {
	if stamp == "" {
		return
	}
	lookShots.Lock()
	defer lookShots.Unlock()
	s := lookShots.m[name]
	if s.stamp != stamp {
		s = lookShot{stamp: stamp} // a changed log: the older screens are not this one
	}
	if styled {
		s.styled, s.styAt = screen, now
	} else {
		s.plain, s.plainAt = screen, now
	}
	if len(lookShots.m) > 512 {
		lookShots.m = map[string]lookShot{}
	}
	lookShots.m[name] = s
}

func forgetLookShot(name string) {
	lookShots.Lock()
	delete(lookShots.m, name)
	lookShots.Unlock()
}
