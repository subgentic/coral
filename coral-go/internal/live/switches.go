package live

import (
	"time"

	"github.com/subgentic/coral/internal/settings"
)

// PublicWait is how long the first public link waits after the Hub turned the public switch on (coral-hub's safeguard, v2.2.0). It is enforced here, on this computer's clock.
const PublicWait = 15 * time.Minute

// Switches are Coral Live's two switches, as the settings hold them. Both are off until a person turns them on.
type Switches struct {
	FromHub       bool      // allow_live_from_hub: the Hub's owner may start a link from the Hub
	Public        bool      // allow_public: a link may be public, with its chat
	PublicHubOnAt time.Time // when the Hub last turned Public on; zero when a person did it here, or it is off
	FromHubSrc    string    // "here", or "hub:" and the account's label; "" when never changed
	PublicSrc     string
	HubNotice     string // the last switch the Hub turned off, as stored: "<switch>|<label>|<unix>|<stopped>"; "" when none
	waitUnknown   bool   // the stored time is there but unreadable: the wait is treated as not over
}

// ReadSwitches reads the two switches and the time the Hub last turned the public one on. A stored time that cannot be read counts as a wait that is not over (PublicWaiting).
func ReadSwitches(m map[string]string) Switches {
	s := Switches{
		FromHub:    settings.Bool(m, settings.LiveFromHub),
		Public:     settings.Bool(m, settings.LivePublic),
		FromHubSrc: settings.Raw(m, settings.LiveFromHubSrc),
		PublicSrc:  settings.Raw(m, settings.LivePublicSrc),
		HubNotice:  settings.Raw(m, settings.LiveHubNotice),
	}
	if raw := settings.Raw(m, settings.LivePublicHubOnAt); raw != "" {
		if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			s.PublicHubOnAt = t
		} else {
			s.waitUnknown = true
		}
	}
	return s
}

// PublicWaitUntil is when a public link may first go live: PublicWait after the Hub's switch-on, or the zero time when a person switched it on here (no wait). The stored time is the only input, so a clock
// set back shortens nothing: before the stored time the wait is longer, not shorter. A switch that is off has no answer: a public link is refused for that reason first.
func (s Switches) PublicWaitUntil() time.Time {
	if s.PublicHubOnAt.IsZero() {
		return time.Time{}
	}
	return s.PublicHubOnAt.Add(PublicWait)
}

// PublicWaiting reports whether a public link must still wait at now.
func (s Switches) PublicWaiting(now time.Time) bool {
	if s.waitUnknown {
		return true
	}
	u := s.PublicWaitUntil()
	return !u.IsZero() && now.Before(u)
}
